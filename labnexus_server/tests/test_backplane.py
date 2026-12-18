"""Cross-worker WebSocket fan-out through the backplane."""

import asyncio
from typing import Any
from uuid import uuid4

import pytest

from labnexus_server.communication.backplane import LocalBackplane, OnMessage
from labnexus_server.communication.websockets import ConnectionManager


class FakeBus:
    """One shared bus, one FakeBackplane per 'worker' — publish reaches all others."""

    def __init__(self) -> None:
        self.subscribers: list[tuple[str, OnMessage]] = []
        self.presence: LocalBackplane = LocalBackplane()


class FakeBackplane:
    """In-memory stand-in for the Valkey backplane, sharing presence via the bus."""

    def __init__(self, bus: FakeBus, worker_id: str) -> None:
        self.bus = bus
        self.worker_id = worker_id
        self.published: list[tuple[str, dict[str, Any]]] = []

    async def start(self, on_message: OnMessage) -> None:
        self.bus.subscribers.append((self.worker_id, on_message))

    async def stop(self) -> None:
        return None

    async def publish(self, channel: str, message: dict[str, Any]) -> None:
        self.published.append((channel, message))
        for worker_id, handler in self.bus.subscribers:
            if worker_id != self.worker_id:  # a worker skips its own echo
                await handler(channel, {"origin": self.worker_id, **message})

    async def add_member(self, group: str, member: str, ttl: int) -> int:
        return await self.bus.presence.add_member(group, member, ttl)

    async def touch_members(self, memberships: list[tuple[str, str]], ttl: int) -> None:
        await self.bus.presence.touch_members(memberships, ttl)

    async def remove_member(self, group: str, member: str, ttl: int) -> int:
        return await self.bus.presence.remove_member(group, member, ttl)

    async def count_members(self, group: str, ttl: int) -> int:
        return await self.bus.presence.count_members(group, ttl)

    async def incr(self, key: str, ttl: int) -> int:
        return await self.bus.presence.incr(key, ttl)


class FakeSocket:
    """Records what a client would have received."""

    def __init__(self) -> None:
        self.received: list[dict[str, Any]] = []
        self.accepted = False

    async def accept(self) -> None:
        self.accepted = True

    async def send_json(self, message: dict[str, Any]) -> None:
        self.received.append(message)


async def _manager(bus: FakeBus, worker: str) -> ConnectionManager:
    m = ConnectionManager(FakeBackplane(bus, worker), worker_id=worker)
    await m._backplane.start(m._on_remote)  # what `start()` does, minus the heartbeat
    return m


@pytest.mark.anyio
async def test_edit_on_one_worker_reaches_a_viewer_on_another() -> None:
    """The exact failure the backplane exists to prevent."""
    bus = FakeBus()
    worker_a, worker_b = await _manager(bus, "A"), await _manager(bus, "B")
    file_id, alice, bob = uuid4(), uuid4(), uuid4()
    sock_a, sock_b = FakeSocket(), FakeSocket()
    await worker_a.connect(sock_a, alice, file_id)  # type: ignore[arg-type]
    key_b = await worker_b.connect(sock_b, bob, file_id)  # type: ignore[arg-type]

    # Presence is global: each worker sees two viewers, not one.
    assert await worker_a.count_viewers(file_id) == 2
    assert await worker_b.count_viewers(file_id) == 2

    await worker_a.broadcast({"status": "update", "revision": 7}, file_id)
    assert sock_a.received == [{"status": "update", "revision": 7}]
    assert sock_b.received == [{"status": "update", "revision": 7}]

    # Leaving on one worker is visible from the other.
    await worker_b.disconnect(key_b, file_id)
    assert await worker_a.count_viewers(file_id) == 1


@pytest.mark.anyio
async def test_broadcast_skips_the_excluded_socket_on_every_worker() -> None:
    """An editor's own change comes back as an ack, not a broadcast — but the
    same person's *other* tab, on any worker, must still receive it."""
    bus = FakeBus()
    worker_a, worker_b = await _manager(bus, "A"), await _manager(bus, "B")
    file_id, alice = uuid4(), uuid4()
    author, same_worker_tab, other_worker_tab = FakeSocket(), FakeSocket(), FakeSocket()
    author_key = await worker_a.connect(author, alice, file_id)  # type: ignore[arg-type]
    await worker_a.connect(same_worker_tab, alice, file_id)  # type: ignore[arg-type]
    await worker_b.connect(other_worker_tab, alice, file_id)  # type: ignore[arg-type]

    await worker_a.broadcast(
        {"status": "update", "revision": 4}, file_id, exclude=author_key
    )
    assert author.received == []
    assert same_worker_tab.received == [{"status": "update", "revision": 4}]
    assert other_worker_tab.received == [{"status": "update", "revision": 4}]


@pytest.mark.anyio
async def test_second_tab_of_one_user_keeps_the_first_alive() -> None:
    """React StrictMode (and plain multi-tab use) opens and closes sockets of
    the same person in quick succession; closing one must not unregister
    another, and the person counts once.
    """
    bus = FakeBus()
    worker = await _manager(bus, "A")
    file_id, alice = uuid4(), uuid4()
    tab1, tab2 = FakeSocket(), FakeSocket()
    k1 = await worker.connect(tab1, alice, file_id)  # type: ignore[arg-type]
    await worker.connect(tab2, alice, file_id)  # type: ignore[arg-type]
    assert await worker.count_viewers(file_id) == 1  # one person, two tabs

    await worker.disconnect(k1, file_id)
    assert await worker.count_viewers(file_id) == 1  # still present via tab2
    await worker.broadcast({"status": "update", "revision": 3}, file_id)
    assert tab1.received == []
    assert tab2.received == [{"status": "update", "revision": 3}]


@pytest.mark.anyio
async def test_user_channel_fans_out_to_every_tab_on_every_worker() -> None:
    bus = FakeBus()
    worker_a, worker_b = await _manager(bus, "A"), await _manager(bus, "B")
    user = uuid4()
    tab1, tab2, other = FakeSocket(), FakeSocket(), FakeSocket()
    k1 = await worker_a.connect_user(tab1, user)  # type: ignore[arg-type]
    await worker_b.connect_user(tab2, user)  # type: ignore[arg-type]
    await worker_b.connect_user(other, uuid4())  # type: ignore[arg-type]
    assert await worker_a.user_is_online(user)

    await worker_b.notify_user(user, {"type": "message", "text": "hi"})
    assert tab1.received == [{"type": "message", "text": "hi"}]
    assert tab2.received == [{"type": "message", "text": "hi"}]
    assert other.received == []

    await worker_a.disconnect_user(user, k1)
    assert await worker_a.user_is_online(user)  # tab2 is still there


@pytest.mark.anyio
async def test_local_backplane_presence_expires_and_counters_roll() -> None:
    bp = LocalBackplane()
    assert await bp.add_member("g", "m1", ttl=60) == 1
    assert await bp.add_member("g", "m2", ttl=60) == 2
    assert await bp.remove_member("g", "m1", ttl=60) == 1
    # A member that is never touched again falls out after the TTL.
    bp._groups["g"]["m2"] -= 61
    assert await bp.count_members("g", ttl=60) == 0
    assert await bp.incr("k", ttl=60) == 1
    assert await bp.incr("k", ttl=60) == 2
    await asyncio.sleep(0)


class FlakyBackplane(FakeBackplane):
    """Presence calls fail (e.g. Valkey restarting); publish still works."""

    async def add_member(self, group: str, member: str, ttl: int) -> int:
        raise ConnectionError("Connection closed by server.")

    async def remove_member(self, group: str, member: str, ttl: int) -> int:
        raise ConnectionError("Connection closed by server.")

    async def count_members(self, group: str, ttl: int) -> int:
        raise ConnectionError("Connection closed by server.")


@pytest.mark.anyio
async def test_presence_outage_does_not_break_sockets() -> None:
    """A stale backplane connection must not fail the handshake; local
    delivery and the local viewer count carry on."""
    bus = FakeBus()
    worker = ConnectionManager(FlakyBackplane(bus, "A"), worker_id="A")
    file_id, alice, bob = uuid4(), uuid4(), uuid4()
    s1, s2 = FakeSocket(), FakeSocket()
    k1 = await worker.connect(s1, alice, file_id)  # type: ignore[arg-type]
    await worker.connect(s2, bob, file_id)  # type: ignore[arg-type]
    assert await worker.count_viewers(file_id) == 2  # falls back to local sockets
    await worker.broadcast({"status": "update"}, file_id)
    assert s1.received == [{"status": "update"}]
    assert s2.received == [{"status": "update"}]
    await worker.disconnect(k1, file_id)
    assert await worker.count_viewers(file_id) == 1
