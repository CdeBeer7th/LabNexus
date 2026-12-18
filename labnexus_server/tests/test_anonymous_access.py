"""Tests for anonymous access approval workflow."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from labnexus_server.db.dao.anonymous_access_dao import (
    AnonymousAccessDAO,
    hash_anonymous_token,
)
from labnexus_server.db.models.users import User
from labnexus_server.web.middleware.geoip import GeoLocation


async def _seed_admin(dbsession) -> User:
    admin = User(
        id=uuid4(),
        email=f"admin-{uuid4()}@test.com",
        hashed_password="hashed",
        is_active=True,
        is_superuser=True,
        is_verified=True,
    )
    dbsession.add(admin)
    await dbsession.flush()
    return admin


@pytest.mark.anyio
async def test_anonymous_access_request_and_activate(dbsession) -> None:
    dao = AnonymousAccessDAO(dbsession)
    geo = GeoLocation(
        ip="203.0.113.10",
        country_code="US",
        country_name="United States",
        city="Boston",
        region="Massachusetts",
    )

    record = await dao.create_request(
        client_ip="203.0.113.10",
        geo=geo,
        user_agent="TestAgent/1.0",
    )
    assert record.status == "pending"

    admin = await _seed_admin(dbsession)
    approved = await dao.approve(record.id, admin.id)
    assert approved.status == "approved"
    assert approved.access_token_hash is None

    activated, raw_token = await dao.activate(record.id, "203.0.113.10")
    assert activated.access_token_hash == hash_anonymous_token(raw_token)

    grant = await dao.find_valid_grant(raw_token=raw_token, client_ip="203.0.113.10")
    assert grant is not None
    assert grant.id == record.id


@pytest.mark.anyio
async def test_activate_rejects_ip_mismatch(dbsession) -> None:
    dao = AnonymousAccessDAO(dbsession)
    geo = GeoLocation(ip="198.51.100.1", country_code="DE", country_name="Germany")
    record = await dao.create_request(
        client_ip="198.51.100.1",
        geo=geo,
        user_agent=None,
    )
    admin = await _seed_admin(dbsession)
    await dao.approve(record.id, admin.id)

    with pytest.raises(ValueError, match="IP mismatch"):
        await dao.activate(record.id, "198.51.100.99")


@pytest.mark.anyio
async def test_find_valid_grant_rejects_expired_grant(dbsession) -> None:
    """Anonymous grants are gated by their own DB-backed `expires_at`, entirely
    independent of the user session-JWT strategy (see test_session_jwt.py) — an
    anonymous grant expiring must not depend on, or interact with, JWT/MFA logic.
    """
    dao = AnonymousAccessDAO(dbsession)
    geo = GeoLocation(
        ip="203.0.113.20", country_code="US", country_name="United States"
    )
    record = await dao.create_request(
        client_ip="203.0.113.20",
        geo=geo,
        user_agent="TestAgent/1.0",
    )
    admin = await _seed_admin(dbsession)
    await dao.approve(record.id, admin.id)
    activated, raw_token = await dao.activate(record.id, "203.0.113.20")

    # Force the grant into the past instead of waiting out a real TTL.
    activated.expires_at = datetime.now(UTC) - timedelta(seconds=1)
    await dbsession.flush()

    grant = await dao.find_valid_grant(raw_token=raw_token, client_ip="203.0.113.20")
    assert grant is None


@pytest.mark.anyio
async def test_deny_anonymous_request(dbsession) -> None:
    dao = AnonymousAccessDAO(dbsession)
    geo = GeoLocation(ip="192.0.2.1")
    record = await dao.create_request(client_ip="192.0.2.1", geo=geo, user_agent=None)
    admin = await _seed_admin(dbsession)
    denied = await dao.deny(record.id, admin.id)
    assert denied.status == "denied"
