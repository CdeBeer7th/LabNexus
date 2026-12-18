"""Middleware that records authenticated user session fingerprints."""

import asyncio
import uuid
from collections.abc import Callable

import jwt
from loguru import logger
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import Response

from labnexus_server.db.dao.user_session_dao import UserSessionDAO
from labnexus_server.settings import settings

AUTH_COOKIE_NAME = "fastapiusersauth"
_SKIP_PREFIXES = ("/staticz", "/devdocs", "/api/openapi.json")
# Timer polls the UI fires every few seconds per open tab. Recording a "visit"
# for each is a DB write with no information in it, on the same database the
# live-sync path is waiting on.
_SKIP_EXACT = frozenset({"/api/messages/unread"})
_SKIP_SUFFIXES = ("/revision",)

# Per worker. Below the default pool (5 + 10 overflow) so visit writes can
# never take every connection from the requests themselves.
MAX_PENDING_VISIT_WRITES = 4
_pending_tasks: set[asyncio.Task[None]] = set()
_pending_users: set[uuid.UUID] = set()


def _extract_user_id(request: Request) -> uuid.UUID | None:
    """Decode a fastapi-users JWT from cookie or Authorization header."""
    if not settings.users_secret:
        return None

    token = request.cookies.get(AUTH_COOKIE_NAME)
    if not token:
        auth_header = request.headers.get("authorization", "")
        if auth_header.lower().startswith("bearer "):
            token = auth_header[7:].strip()

    if not token:
        return None

    try:
        payload = jwt.decode(
            token,
            settings.users_secret,
            algorithms=["HS256"],
            options={"verify_aud": False},
        )
        subject = payload.get("sub")
        if subject is None:
            return None
        return uuid.UUID(str(subject))
    except Exception:
        return None


class UserSessionTrackingMiddleware(BaseHTTPMiddleware):
    """Persist IP, user-agent, and geolocation for authenticated requests."""

    async def dispatch(
        self,
        request: Request,
        call_next: RequestResponseEndpoint,
    ) -> Response:
        response = await call_next(request)

        if response.status_code >= 500:
            return response

        path = request.url.path
        if any(path.startswith(prefix) for prefix in _SKIP_PREFIXES):
            return response
        if path in _SKIP_EXACT or (
            path.startswith("/api/enzymeml/") and path.endswith(_SKIP_SUFFIXES)
        ):
            return response

        user_id = _extract_user_id(request)
        if user_id is None:
            return response

        session_factory: Callable | None = getattr(
            request.app.state,
            "db_session_factory",
            None,
        )
        if session_factory is None:
            return response

        # Never wait for a pooled connection here. The request's own session
        # (get_db_session) commits and returns its connection only after this
        # response has been sent, so awaiting a second connection before
        # returning deadlocked a worker once pool_size + max_overflow requests
        # were in flight: every connection sat "idle in transaction" behind a
        # request waiting for one more, until the 30 s pool timeout turned them
        # all into 500s. The visit is best-effort telemetry, so it is written
        # in a detached task, coalesced per user and capped per worker.
        _schedule_visit(session_factory, user_id, request)
        return response


async def _record_visit(
    session_factory: Callable,
    user_id: uuid.UUID,
    request: Request,
) -> None:
    try:
        async with session_factory() as session:
            dao = UserSessionDAO(session)
            await dao.record_visit(user_id, request)
            await session.commit()
    except Exception as exc:
        logger.debug("User session tracking skipped: {}", exc)


def _schedule_visit(
    session_factory: Callable,
    user_id: uuid.UUID,
    request: Request,
) -> None:
    """Start a detached visit write unless one is already pending.

    A write already queued for the same user will record the same visit (the
    DAO refreshes ``last_seen_at`` on the latest row), and beyond
    ``MAX_PENDING_VISIT_WRITES`` the worker is under enough load that adding
    telemetry writes would only compete with real requests for connections.
    """
    if user_id in _pending_users or len(_pending_tasks) >= MAX_PENDING_VISIT_WRITES:
        return
    _pending_users.add(user_id)
    task = asyncio.create_task(_record_visit(session_factory, user_id, request))
    # The event loop holds only weak references to tasks. The callback runs
    # even for a task cancelled before it started, unlike a finally block.
    _pending_tasks.add(task)

    def _done(t: asyncio.Task[None]) -> None:
        _pending_tasks.discard(t)
        _pending_users.discard(user_id)

    task.add_done_callback(_done)
