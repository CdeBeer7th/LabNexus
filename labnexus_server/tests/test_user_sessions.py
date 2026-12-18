"""Tests for user session history and runtime settings."""

from unittest.mock import patch
from uuid import uuid4

import pytest
from starlette.requests import Request

from labnexus_server.db.dao.system_settings_dao import SystemSettingsDAO
from labnexus_server.db.dao.user_session_dao import UserSessionDAO
from labnexus_server.db.models.users import User
from labnexus_server.settings import settings


def _make_request(
    *,
    ip: str = "203.0.113.5",
    user_agent: str = "TestBrowser/1.0",
) -> Request:
    scope = {
        "type": "http",
        "method": "GET",
        "path": "/api/workspaces",
        "headers": [
            (b"x-forwarded-for", ip.encode()),
            (b"user-agent", user_agent.encode()),
        ],
        "client": ("127.0.0.1", 12345),
    }
    return Request(scope)


@pytest.fixture
def _trust_forwarded():
    """Simulate running behind one trusted proxy so X-Forwarded-For is honored.

    get_client_ip fails closed by default (ignores forwarding headers), so these
    per-IP session tests must opt into a trusted-proxy hop to exercise the
    forwarded client IP the way a real deployment behind Traefik does.
    """
    with patch.object(settings, "trusted_proxy_count", 1):
        yield


@pytest.mark.anyio
async def test_system_settings_defaults_from_env(dbsession) -> None:
    dao = SystemSettingsDAO(dbsession)
    with patch.object(settings, "anonymous_access_enabled", False):
        row = await dao.sync_anonymous_access_from_env()
    assert row.anonymous_access_enabled is False

    updated = await dao.set_anonymous_access_enabled(True, by_admin=True)
    assert updated.anonymous_access_enabled is True
    assert updated.anonymous_access_set_by_admin is True

    with patch.object(settings, "anonymous_access_enabled", False):
        unchanged = await dao.sync_anonymous_access_from_env()
    assert unchanged.anonymous_access_enabled is True


@pytest.mark.anyio
async def test_user_session_dedupes_same_ip_and_user_agent(
    dbsession,
    _trust_forwarded,
) -> None:
    user = User(
        id=uuid4(),
        email=f"sessions-{uuid4()}@test.com",
        hashed_password="hashed",
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    dbsession.add(user)
    await dbsession.flush()

    dao = UserSessionDAO(dbsession)
    request = _make_request()

    first = await dao.record_visit(user.id, request)
    second = await dao.record_visit(user.id, request)

    assert first.id == second.id
    records = await dao.list_for_user(user.id)
    assert len(records) == 1


@pytest.mark.anyio
async def test_user_session_creates_new_row_for_new_ip(
    dbsession,
    _trust_forwarded,
) -> None:
    user = User(
        id=uuid4(),
        email=f"sessions-{uuid4()}@test.com",
        hashed_password="hashed",
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    dbsession.add(user)
    await dbsession.flush()

    dao = UserSessionDAO(dbsession)
    await dao.record_visit(user.id, _make_request(ip="203.0.113.5"))
    await dao.record_visit(user.id, _make_request(ip="198.51.100.20"))

    records = await dao.list_for_user(user.id)
    assert len(records) == 2
