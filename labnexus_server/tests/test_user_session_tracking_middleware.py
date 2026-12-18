"""UserSessionTrackingMiddleware must never hold a response for a DB connection.

Regression for a worker deadlock under concurrency: the middleware awaited a
second pooled connection after ``call_next`` while the request's own session
(committed only after the response is sent) still held the first. With
pool_size + max_overflow requests in flight every connection sat "idle in
transaction" until the 30 s pool timeout, and all of them failed with 500.
"""

# ruff: noqa: SLF001
import asyncio
from collections.abc import Iterator
from types import SimpleNamespace
from typing import Self
from unittest.mock import patch
from uuid import uuid4

import jwt
import pytest
from starlette.requests import Request
from starlette.responses import PlainTextResponse

from labnexus_server.settings import settings
from labnexus_server.web.middleware import user_session_tracking as ust

SECRET = "test-secret-for-session-tracking-middleware-0123456789"  # noqa: S105


class _BlockingFactory:
    """Session factory whose sessions block until released (an exhausted pool)."""

    def __init__(self) -> None:
        self.release = asyncio.Event()
        self.opened = 0

    def __call__(self) -> Self:
        return self

    async def __aenter__(self) -> Self:
        self.opened += 1
        await self.release.wait()
        return self

    async def __aexit__(self, *exc: object) -> None:
        return None

    async def commit(self) -> None:
        return None


def _request(factory: _BlockingFactory, user_id: object) -> Request:
    token = jwt.encode({"sub": str(user_id)}, SECRET, algorithm="HS256")
    scope = {
        "type": "http",
        "method": "GET",
        "path": "/api/workspaces/",
        "headers": [(b"authorization", f"Bearer {token}".encode())],
        "client": ("127.0.0.1", 1),
        "app": SimpleNamespace(state=SimpleNamespace(db_session_factory=factory)),
    }
    return Request(scope)


async def _call_next(_: Request) -> PlainTextResponse:
    return PlainTextResponse("ok")


@pytest.fixture
def _middleware() -> Iterator[ust.UserSessionTrackingMiddleware]:
    async def noop_record_visit(self: object, user_id: object, request: object) -> None:
        return None

    with (
        patch.object(settings, "users_secret", SECRET),
        patch.object(ust.UserSessionDAO, "record_visit", noop_record_visit),
    ):
        yield ust.UserSessionTrackingMiddleware(app=_call_next)
    for task in list(ust._pending_tasks):
        task.cancel()


@pytest.mark.anyio
async def test_response_does_not_wait_for_a_connection(
    _middleware: ust.UserSessionTrackingMiddleware,
) -> None:
    """The response returns while the visit write is still waiting for a session."""
    factory = _BlockingFactory()
    response = await asyncio.wait_for(
        _middleware.dispatch(_request(factory, uuid4()), _call_next),
        timeout=1,
    )
    assert response.status_code == 200
    await asyncio.sleep(0)
    assert factory.opened == 1  # the visit write is pending, not abandoned

    factory.release.set()
    await asyncio.gather(*ust._pending_tasks)
    assert not ust._pending_tasks
    assert not ust._pending_users


@pytest.mark.anyio
async def test_visit_writes_coalesce_per_user_and_are_capped(
    _middleware: ust.UserSessionTrackingMiddleware,
) -> None:
    """One pending write per user, and never more than the per-worker cap."""
    factory = _BlockingFactory()
    same_user = uuid4()
    for _ in range(5):
        await _middleware.dispatch(_request(factory, same_user), _call_next)
    assert len(ust._pending_tasks) == 1

    for _ in range(3 * ust.MAX_PENDING_VISIT_WRITES):
        await _middleware.dispatch(_request(factory, uuid4()), _call_next)
    assert len(ust._pending_tasks) == ust.MAX_PENDING_VISIT_WRITES

    factory.release.set()
    await asyncio.gather(*ust._pending_tasks)
    assert not ust._pending_users
