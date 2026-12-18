"""WebSocket connection registry with cross-worker fan-out.

Each gunicorn worker owns the sockets it accepted; the backplane
(``communication/backplane.py``) carries broadcasts and presence between
workers so collaborators on different workers still see each other. Two
kinds of channel exist:

* ``doc:<file_id>`` — collaborative editing of one EnzymeML document.
* ``user:<user_id>`` — notifications addressed to a person (messaging).

Every socket gets its own connection key, so several tabs of one person all
receive broadcasts and closing one never unregisters another. Presence is
tracked per *person* per worker (``<worker>:<user_id>``), so viewer counts
stay "how many people", not "how many tabs".
"""

from __future__ import annotations

import asyncio
import contextlib
import uuid
from functools import lru_cache
from typing import Any
from uuid import UUID

from fastapi import WebSocket
from loguru import logger
from starlette.websockets import WebSocketDisconnect

from labnexus_server.communication.backplane import (
    WORKER_ID,
    Backplane,
    LocalBackplane,
)

PRESENCE_TTL = 45  # seconds; refreshed by the heartbeat at a third of that


def doc_channel(file_id: UUID | str) -> str:
    return f"doc:{file_id}"


def user_channel(user_id: UUID | str) -> str:
    return f"user:{user_id}"


class ConnectionManager:
    """Local sockets per channel, plus a backplane for the other workers."""

    def __init__(
        self, backplane: Backplane | None = None, worker_id: str = WORKER_ID
    ) -> None:
        # Presence members and connection keys are prefixed with the worker id
        # so two workers never collide on the same person.
        self.worker_id = worker_id
        # {channel: {connection_key: (presence_member, WebSocket)}}
        self._local: dict[str, dict[str, tuple[str, WebSocket]]] = {}
        self._backplane: Backplane = backplane or LocalBackplane()
        self._heartbeat: asyncio.Task[None] | None = None
        self.presence_ttl = PRESENCE_TTL

    # ── lifecycle ───────────────────────────────────────────────────────────

    def set_backplane(self, backplane: Backplane) -> None:
        self._backplane = backplane

    async def start(self) -> None:
        await self._backplane.start(self._on_remote)
        if self._heartbeat is None:
            self._heartbeat = asyncio.create_task(
                self._heartbeat_loop(), name="presence-heartbeat"
            )

    async def stop(self) -> None:
        if self._heartbeat is not None:
            self._heartbeat.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await self._heartbeat
            self._heartbeat = None
        await self._backplane.stop()

    async def _heartbeat_loop(self) -> None:
        interval = max(1, self.presence_ttl // 3)
        while True:
            await asyncio.sleep(interval)
            memberships = sorted(
                {
                    (channel, member)
                    for channel, conns in self._local.items()
                    for member, _ in conns.values()
                }
            )
            try:
                await self._backplane.touch_members(memberships, self.presence_ttl)
            except Exception as exc:
                logger.warning("Presence heartbeat failed: {}", exc)

    # ── generic core ────────────────────────────────────────────────────────

    async def _register(self, channel: str, member: str, websocket: WebSocket) -> str:
        """Track one socket; returns its connection key."""
        key = f"{self.worker_id}:{uuid.uuid4().hex}"
        self._local.setdefault(channel, {})[key] = (member, websocket)
        # Presence is best-effort: a backplane hiccup must not fail the socket.
        # The heartbeat re-adds the member on its next pass anyway.
        try:
            await self._backplane.add_member(channel, member, self.presence_ttl)
        except Exception as exc:
            logger.warning("Presence add failed on {}: {}", channel, exc)
        return key

    async def _unregister(self, channel: str, key: str) -> None:
        conns = self._local.get(channel)
        if conns is None:
            return
        entry = conns.pop(key, None)
        if not conns:
            self._local.pop(channel, None)
        if entry is None:
            return
        member = entry[0]
        # The person is still present while any other tab of theirs is open here.
        if any(m == member for m, _ in conns.values()):
            return
        try:
            await self._backplane.remove_member(channel, member, self.presence_ttl)
        except Exception as exc:
            # The entry expires after presence_ttl without a heartbeat anyway.
            logger.warning("Presence remove failed on {}: {}", channel, exc)

    async def _deliver_local(
        self, channel: str, message: dict[str, Any], exclude: str | None = None
    ) -> None:
        conns = self._local.get(channel)
        if not conns:
            return
        dead: list[str] = []
        for key, (_, websocket) in list(conns.items()):
            if key == exclude:
                continue
            try:
                await websocket.send_json(message)
            except (WebSocketDisconnect, Exception):
                dead.append(key)
        for key in dead:
            await self._unregister(channel, key)

    async def _publish(
        self, channel: str, message: dict[str, Any], exclude: str | None = None
    ) -> None:
        envelope: dict[str, Any] = {"message": message}
        if exclude is not None:
            envelope["exclude"] = exclude
        try:
            await self._backplane.publish(channel, envelope)
        except Exception as exc:
            logger.warning("Backplane publish failed on {}: {}", channel, exc)

    async def _on_remote(self, channel: str, payload: dict[str, Any]) -> None:
        message = payload.get("message")
        exclude = payload.get("exclude")
        if isinstance(message, dict):
            await self._deliver_local(
                channel, message, exclude if isinstance(exclude, str) else None
            )

    async def count(self, channel: str) -> int:
        """Members across all workers (presence entries within the TTL)."""
        try:
            return await self._backplane.count_members(channel, self.presence_ttl)
        except Exception as exc:
            logger.warning("Presence count failed on {}: {}", channel, exc)
            return len(self._local.get(channel, {}))

    async def incr(self, key: str, ttl: int) -> int:
        """Shared counter with expiry (rate limits that hold across workers)."""
        return await self._backplane.incr(key, ttl)

    # ── document channels (collaborative editing) ───────────────────────────

    async def connect(self, websocket: WebSocket, user_id: UUID, file_id: UUID) -> str:
        """Accept a document socket; returns the key to pass to ``disconnect``."""
        await websocket.accept()
        return await self._register(
            doc_channel(file_id), f"{self.worker_id}:{user_id}", websocket
        )

    async def disconnect(self, key: str, file_id: UUID) -> None:
        await self._unregister(doc_channel(file_id), key)

    async def count_viewers(self, file_id: UUID) -> int:
        return await self.count(doc_channel(file_id))

    async def broadcast(
        self, message: dict[str, Any], file_id: UUID, *, exclude: str | None = None
    ) -> None:
        """Send to every viewer of a document, on this worker and the others.

        ``exclude`` is a connection key (globally unique: it carries the worker
        id) whose socket is skipped wherever it lives — the editor that made a
        change already has it, and is answered with an ack instead.
        """
        channel = doc_channel(file_id)
        await self._deliver_local(channel, message, exclude)
        await self._publish(channel, message, exclude)

    # ── user channels (notifications, messaging) ────────────────────────────

    async def connect_user(self, websocket: WebSocket, user_id: UUID) -> str:
        """Accept a notification socket; returns the key for ``disconnect_user``."""
        await websocket.accept()
        return await self._register(
            user_channel(user_id), f"{self.worker_id}:{user_id}", websocket
        )

    async def disconnect_user(self, user_id: UUID, key: str) -> None:
        await self._unregister(user_channel(user_id), key)

    async def notify_user(self, user_id: UUID, message: dict[str, Any]) -> None:
        """Deliver to every open tab of one user, on any worker."""
        channel = user_channel(user_id)
        await self._deliver_local(channel, message)
        await self._publish(channel, message)

    async def user_is_online(self, user_id: UUID) -> bool:
        return await self.count(user_channel(user_id)) > 0


@lru_cache
def get_connection_manager() -> ConnectionManager:
    """Cached singleton ConnectionManager instance (one per worker process)."""
    return ConnectionManager()
