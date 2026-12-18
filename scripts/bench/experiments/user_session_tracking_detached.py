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
_PENDING: set[asyncio.Task] = set()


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

        # EXPERIMENT (scripts/bench): do not hold the response while waiting
        # for a second pooled connection. The request's own session commits
        # only after the response is sent, so awaiting another connection here
        # deadlocks a worker once >= pool_size+max_overflow requests are in
        # flight. Record the visit in a detached task instead.
        async def _record() -> None:
            try:
                async with session_factory() as session:
                    dao = UserSessionDAO(session)
                    await dao.record_visit(user_id, request)
                    await session.commit()
            except Exception as exc:
                logger.debug("User session tracking skipped: {}", exc)

        task = asyncio.create_task(_record())
        _PENDING.add(task)
        task.add_done_callback(_PENDING.discard)
        return response
