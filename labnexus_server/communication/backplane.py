"""Cross-worker message backplane for WebSocket fan-out and shared counters.

Gunicorn pre-fork workers are separate processes, so an in-memory
``ConnectionManager`` only knows the sockets its own process accepted. With
more than one worker, two collaborators on the same document usually land on
different workers and would never see each other's edits. The backplane fixes
that: every worker publishes document events to a shared channel and every
worker subscribes, delivering to the sockets it owns.

Two implementations:

* :class:`LocalBackplane` — single-process, no dependencies. ``publish`` is a
  no-op (the manager already delivered locally) and membership lives in
  dicts. Used when ``LABNEXUS_SERVER_REDIS_URL`` is unset — which the startup
  guard only allows with ``workers_count == 1``.
* :class:`ValkeyBackplane` — Redis-protocol pub/sub (Valkey in compose). One
  pattern subscription per worker, presence in sorted sets keyed by a
  heartbeat timestamp so a crashed worker's viewers expire on their own, and
  ``INCR``-with-TTL counters for shared rate limits.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import time
import uuid
from collections.abc import Awaitable, Callable
from typing import Any, Protocol

from loguru import logger

OnMessage = Callable[[str, dict[str, Any]], Awaitable[None]]

CHANNEL_PREFIX = "lnx:"

# Identifies this process in published messages so a worker can skip the
# echo of its own broadcasts (it already delivered them locally).
WORKER_ID = uuid.uuid4().hex


class Backplane(Protocol):
    """What the connection manager needs from a backplane."""

    async def start(self, on_message: OnMessage) -> None: ...
    async def stop(self) -> None: ...
    async def publish(self, channel: str, message: dict[str, Any]) -> None: ...
    async def add_member(self, group: str, member: str, ttl: int) -> int: ...
    async def touch_members(
        self, memberships: list[tuple[str, str]], ttl: int
    ) -> None: ...
    async def remove_member(self, group: str, member: str, ttl: int) -> int: ...
    async def count_members(self, group: str, ttl: int) -> int: ...
    async def incr(self, key: str, ttl: int) -> int: ...


class LocalBackplane:
    """Single-process backplane: membership in memory, publishing a no-op."""

    def __init__(self) -> None:
        self._groups: dict[str, dict[str, float]] = {}
        self._counters: dict[str, tuple[int, float]] = {}

    async def start(self, on_message: OnMessage) -> None:
        return None

    async def stop(self) -> None:
        return None

    async def publish(self, channel: str, message: dict[str, Any]) -> None:
        return None

    def _live(self, group: str, ttl: int) -> dict[str, float]:
        now = time.monotonic()
        members = self._groups.get(group, {})
        live = {m: t for m, t in members.items() if now - t <= ttl}
        if live:
            self._groups[group] = live
        else:
            self._groups.pop(group, None)
        return live

    async def add_member(self, group: str, member: str, ttl: int) -> int:
        live = self._live(group, ttl)
        live[member] = time.monotonic()
        self._groups[group] = live
        return len(live)

    async def touch_members(self, memberships: list[tuple[str, str]], ttl: int) -> None:
        now = time.monotonic()
        for group, member in memberships:
            self._groups.setdefault(group, {})[member] = now

    async def remove_member(self, group: str, member: str, ttl: int) -> int:
        live = self._live(group, ttl)
        live.pop(member, None)
        if live:
            self._groups[group] = live
        else:
            self._groups.pop(group, None)
        return len(live)

    async def count_members(self, group: str, ttl: int) -> int:
        return len(self._live(group, ttl))

    async def incr(self, key: str, ttl: int) -> int:
        now = time.monotonic()
        count, expires = self._counters.get(key, (0, now + ttl))
        if now > expires:
            count, expires = 0, now + ttl
        count += 1
        self._counters[key] = (count, expires)
        return count


class ValkeyBackplane:
    """Redis-protocol backplane (Valkey in compose)."""

    def __init__(self, url: str) -> None:
        # Imported lazily so the single-worker path needs no redis client.
        import redis.asyncio as redis_asyncio  # noqa: PLC0415
        from redis import exceptions as redis_exceptions  # noqa: PLC0415
        from redis.asyncio.retry import Retry  # noqa: PLC0415
        from redis.backoff import ExponentialBackoff  # noqa: PLC0415

        # A Valkey restart leaves stale pooled connections behind; retrying
        # on connection errors transparently reconnects instead of failing the
        # first command (and with it, the socket handshake) after a restart.
        self._redis = redis_asyncio.from_url(
            url,
            decode_responses=True,
            retry=Retry(ExponentialBackoff(cap=1.0, base=0.05), 3),
            retry_on_error=[
                redis_exceptions.ConnectionError,
                redis_exceptions.TimeoutError,
            ],
            health_check_interval=15,
        )
        self._pubsub = self._redis.pubsub()
        self._task: asyncio.Task[None] | None = None
        self._on_message: OnMessage | None = None

    async def start(self, on_message: OnMessage) -> None:
        self._on_message = on_message
        await self._redis.ping()
        await self._pubsub.psubscribe(f"{CHANNEL_PREFIX}*")
        self._task = asyncio.create_task(self._reader(), name="backplane-reader")
        logger.info("Backplane connected (worker {})", WORKER_ID[:8])

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await self._task
            self._task = None
        try:
            await self._pubsub.aclose()
            await self._redis.aclose()
        except Exception as exc:
            logger.debug("Backplane close: {}", exc)

    async def _reader(self) -> None:
        while True:
            try:
                raw = await self._pubsub.get_message(
                    ignore_subscribe_messages=True, timeout=1.0
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("Backplane read failed, retrying: {}", exc)
                await asyncio.sleep(1.0)
                continue
            if raw is None or self._on_message is None:
                continue
            try:
                channel = str(raw["channel"]).removeprefix(CHANNEL_PREFIX)
                payload = json.loads(raw["data"])
            except (KeyError, TypeError, ValueError):
                continue
            if not isinstance(payload, dict) or payload.get("origin") == WORKER_ID:
                continue
            try:
                await self._on_message(channel, payload)
            except Exception as exc:
                logger.warning("Backplane handler failed on {}: {}", channel, exc)

    async def publish(self, channel: str, message: dict[str, Any]) -> None:
        payload = {"origin": WORKER_ID, **message}
        await self._redis.publish(f"{CHANNEL_PREFIX}{channel}", json.dumps(payload))

    @staticmethod
    def _key(group: str) -> str:
        return f"{CHANNEL_PREFIX}presence:{group}"

    async def add_member(self, group: str, member: str, ttl: int) -> int:
        key = self._key(group)
        now = time.time()
        async with self._redis.pipeline(transaction=True) as pipe:
            pipe.zadd(key, {member: now})
            pipe.zremrangebyscore(key, "-inf", now - ttl)
            pipe.zcard(key)
            pipe.expire(key, ttl * 2)
            _, _, count, _ = await pipe.execute()
        return int(count)

    async def touch_members(self, memberships: list[tuple[str, str]], ttl: int) -> None:
        if not memberships:
            return
        now = time.time()
        async with self._redis.pipeline(transaction=False) as pipe:
            for group, member in memberships:
                pipe.zadd(self._key(group), {member: now})
                pipe.expire(self._key(group), ttl * 2)
            await pipe.execute()

    async def remove_member(self, group: str, member: str, ttl: int) -> int:
        key = self._key(group)
        now = time.time()
        async with self._redis.pipeline(transaction=True) as pipe:
            pipe.zrem(key, member)
            pipe.zremrangebyscore(key, "-inf", now - ttl)
            pipe.zcard(key)
            _, _, count = await pipe.execute()
        return int(count)

    async def count_members(self, group: str, ttl: int) -> int:
        key = self._key(group)
        now = time.time()
        async with self._redis.pipeline(transaction=True) as pipe:
            pipe.zremrangebyscore(key, "-inf", now - ttl)
            pipe.zcard(key)
            _, count = await pipe.execute()
        return int(count)

    async def incr(self, key: str, ttl: int) -> int:
        full = f"{CHANNEL_PREFIX}counter:{key}"
        async with self._redis.pipeline(transaction=True) as pipe:
            pipe.incr(full)
            pipe.expire(full, ttl, nx=True)
            count, _ = await pipe.execute()
        return int(count)


def build_backplane(redis_url: str | None) -> Backplane:
    """The backplane for this deployment: Valkey when configured, else local."""
    if redis_url:
        return ValkeyBackplane(redis_url)
    return LocalBackplane()
