"""Tests for CAPTCHA re-verification enforcement (web/middleware/reverify.py)."""

from datetime import UTC, datetime, timedelta
from unittest.mock import patch
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request

from labnexus_server.db.models.captcha_models import CaptchaVerification
from labnexus_server.db.models.users import User
from labnexus_server.settings import settings
from labnexus_server.web.middleware import reverify
from labnexus_server.web.middleware.reverify import _enforce_captcha_reverification


def _make_request() -> Request:
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/api/workspaces",
            "headers": [],
            "client": ("127.0.0.1", 12345),
        },
    )


async def _make_user(session: AsyncSession) -> User:
    user = User(
        id=uuid4(),
        email=f"reverify-{uuid4()}@test.com",
        hashed_password="hashed",
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    session.add(user)
    await session.flush()
    return user


async def _reload_flag(session: AsyncSession, user_id) -> bool:
    """Re-read requires_reverification from the DB within the transaction."""
    result = await session.execute(
        select(CaptchaVerification.requires_reverification).where(
            CaptchaVerification.user_id == user_id,
        ),
    )
    return result.scalar_one()


@pytest.mark.anyio
async def test_first_visit_creates_record_and_allows(dbsession) -> None:
    user = await _make_user(dbsession)
    with patch.object(reverify, "get_country", return_value="US"):
        await _enforce_captcha_reverification(_make_request(), user, dbsession)

    result = await dbsession.execute(
        select(CaptchaVerification).where(CaptchaVerification.user_id == user.id),
    )
    record = result.scalar_one()
    assert record.requires_reverification is False
    assert record.request_count == 1


@pytest.mark.anyio
async def test_region_change_sets_flag_and_persists_on_403(dbsession) -> None:
    """Task 8: the reverify flag is written (flushed) before the 403 is raised."""
    user = await _make_user(dbsession)
    now = datetime.now(UTC)
    dbsession.add(
        CaptchaVerification(
            user_id=user.id,
            last_verified_at=now,
            last_ip="203.0.113.1",
            last_country="US",
            request_count=1,
            window_start=now,
            requires_reverification=False,
        ),
    )
    await dbsession.flush()

    with (
        patch.object(reverify, "get_country", return_value="GB"),
        pytest.raises(HTTPException) as exc,
    ):
        await _enforce_captcha_reverification(_make_request(), user, dbsession)

    assert exc.value.status_code == 403
    # The flushed write is visible within the transaction; get_db_session commits
    # it unconditionally in its finally, so it survives the 403 response.
    assert await _reload_flag(dbsession, user.id) is True


@pytest.mark.anyio
async def test_rate_limit_sets_flag_and_403(dbsession) -> None:
    user = await _make_user(dbsession)
    now = datetime.now(UTC)
    with patch.object(settings, "cap_rate_limit_max_requests", 5):
        dbsession.add(
            CaptchaVerification(
                user_id=user.id,
                last_verified_at=now,
                last_ip="203.0.113.1",
                last_country="US",
                request_count=5,
                window_start=now,
                requires_reverification=False,
            ),
        )
        await dbsession.flush()

        with (
            patch.object(reverify, "get_country", return_value="US"),
            pytest.raises(HTTPException) as exc,
        ):
            await _enforce_captcha_reverification(_make_request(), user, dbsession)

    assert exc.value.status_code == 403
    assert await _reload_flag(dbsession, user.id) is True


@pytest.mark.anyio
async def test_already_flagged_returns_403(dbsession) -> None:
    user = await _make_user(dbsession)
    now = datetime.now(UTC)
    dbsession.add(
        CaptchaVerification(
            user_id=user.id,
            last_verified_at=now,
            last_ip="203.0.113.1",
            last_country="US",
            request_count=1,
            window_start=now,
            requires_reverification=True,
        ),
    )
    await dbsession.flush()

    with (
        patch.object(reverify, "get_country", return_value="US"),
        pytest.raises(HTTPException) as exc,
    ):
        await _enforce_captcha_reverification(_make_request(), user, dbsession)
    assert exc.value.status_code == 403


def _make_routed_request(method: str, route_path: str) -> Request:
    """A request whose scope carries the matched route, as FastAPI sets it."""

    class _Route:
        path = route_path

    return Request(
        {
            "type": "http",
            "method": method,
            "path": route_path,
            "headers": [],
            "client": ("127.0.0.1", 12345),
            "route": _Route(),
        },
    )


async def _seed(session: AsyncSession, user: User, count: int) -> None:
    now = datetime.now(UTC)
    session.add(
        CaptchaVerification(
            user_id=user.id,
            last_verified_at=now,
            last_ip="203.0.113.1",
            last_country="US",
            request_count=count,
            window_start=now,
            requires_reverification=False,
        ),
    )
    await session.flush()


async def _reload_count(session: AsyncSession, user_id) -> int:
    result = await session.execute(
        select(CaptchaVerification.request_count).where(
            CaptchaVerification.user_id == user_id,
        ),
    )
    return result.scalar_one()


@pytest.mark.anyio
@pytest.mark.parametrize(
    "route_path",
    ["/api/enzymeml/{file_id}/revision", "/api/messages/unread"],
)
async def test_background_polls_do_not_count(dbsession, route_path) -> None:
    """Timer-driven polls must not exhaust the window (720/h revision poll)."""
    user = await _make_user(dbsession)
    with patch.object(settings, "cap_rate_limit_max_requests", 5):
        await _seed(dbsession, user, 5)
        with patch.object(reverify, "get_country", return_value="US"):
            for _ in range(50):
                await _enforce_captcha_reverification(
                    _make_routed_request("GET", route_path),
                    user,
                    dbsession,
                )
    assert await _reload_count(dbsession, user.id) == 5
    assert await _reload_flag(dbsession, user.id) is False


@pytest.mark.anyio
async def test_background_poll_still_honours_region_check(dbsession) -> None:
    user = await _make_user(dbsession)
    await _seed(dbsession, user, 1)
    with (
        patch.object(reverify, "get_country", return_value="GB"),
        pytest.raises(HTTPException) as exc,
    ):
        await _enforce_captcha_reverification(
            _make_routed_request("GET", "/api/enzymeml/{file_id}/revision"),
            user,
            dbsession,
        )
    assert exc.value.status_code == 403


@pytest.mark.anyio
async def test_user_requests_still_count(dbsession) -> None:
    user = await _make_user(dbsession)
    await _seed(dbsession, user, 1)
    with patch.object(reverify, "get_country", return_value="US"):
        await _enforce_captcha_reverification(
            _make_routed_request("GET", "/api/enzymeml/{file_id}"),
            user,
            dbsession,
        )
    assert await _reload_count(dbsession, user.id) == 2


@pytest.mark.anyio
async def test_window_expiry_resets_count(dbsession) -> None:
    user = await _make_user(dbsession)
    stale = datetime.now(UTC) - timedelta(seconds=settings.cap_rate_limit_window + 1)
    dbsession.add(
        CaptchaVerification(
            user_id=user.id,
            last_verified_at=stale,
            last_ip="203.0.113.1",
            last_country="US",
            request_count=settings.cap_rate_limit_max_requests,
            window_start=stale,
            requires_reverification=False,
        ),
    )
    await dbsession.flush()
    with patch.object(reverify, "get_country", return_value="US"):
        await _enforce_captcha_reverification(_make_request(), user, dbsession)
    assert await _reload_count(dbsession, user.id) == 1
