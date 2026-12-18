"""Integration tests for POST /auth/oauth/mfa-check (mfa_views.py).

Covers the OAuth MFA gap: get_oauth_router's callback mints a session cookie
via write_token(user) with no mfa_authenticated claim, so MFAAwareJWTStrategy
rejects it outright for MFA-enabled users. This endpoint reads that same
cookie (ignoring the MFA claim, purely to identify the user) and hands back a
challenge_token through the same shape /auth/login uses, so the frontend can
route into the existing MFA challenge UI instead of a silent, unexplained 401.
"""

from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.dao.email_otp_dao import EmailOTPDAO
from labnexus_server.db.models.mfa_models import OTPPurpose
from labnexus_server.db.models.users import User, get_jwt_strategy

_AUTH_COOKIE_NAME = "fastapiusersauth"
_URL = "/auth/oauth/mfa-check"


async def _make_user(dbsession: AsyncSession, **overrides) -> User:
    defaults = dict(
        id=uuid4(),
        email=f"oauth-mfa-{uuid4()}@test.com",
        hashed_password="hashed",
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    defaults.update(overrides)
    user = User(**defaults)
    dbsession.add(user)
    await dbsession.flush()
    return user


@pytest.mark.anyio
async def test_no_cookie_returns_401(client: AsyncClient) -> None:
    response = await client.post(_URL)
    assert response.status_code == 401
    assert response.json()["detail"] == "INVALID_SESSION"


@pytest.mark.anyio
async def test_garbage_cookie_returns_401(client: AsyncClient) -> None:
    client.cookies.set(_AUTH_COOKIE_NAME, "not-a-real-jwt")
    response = await client.post(_URL)
    assert response.status_code == 401


@pytest.mark.anyio
async def test_non_mfa_user_reports_not_required(
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    """An OAuth cookie for an account with no second factor is already a
    valid session — nothing for this endpoint to gate.
    """
    user = await _make_user(dbsession)
    token = await get_jwt_strategy().write_token(user)
    client.cookies.set(_AUTH_COOKIE_NAME, token)

    response = await client.post(_URL)

    assert response.status_code == 200
    body = response.json()
    assert body["mfa_required"] is False
    assert body["challenge_token"] is None


@pytest.mark.anyio
async def test_mfa_enabled_user_gets_challenge_token(
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    """The scenario this endpoint exists for: an OAuth callback minted a
    cookie with no mfa_authenticated claim for a TOTP-enabled account —
    current_active_user would 401 on it forever, so this must instead surface
    a usable challenge_token + methods.
    """
    user = await _make_user(dbsession, totp_enabled=True)
    token = await get_jwt_strategy().write_token(user)  # no mfa_authenticated
    client.cookies.set(_AUTH_COOKIE_NAME, token)

    response = await client.post(_URL)

    assert response.status_code == 200
    body = response.json()
    assert body["mfa_required"] is True
    assert body["methods"] == ["totp"]
    assert body["email"] == user.email
    assert isinstance(body["challenge_token"], str) and body["challenge_token"]


@pytest.mark.anyio
async def test_challenge_token_completes_login(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    """The challenge_token this endpoint issues must be a real, working
    challenge token — i.e. this endpoint actually unblocks OAuth+MFA login
    end to end via the same /auth/mfa/challenge step password login uses.
    """
    user = await _make_user(dbsession, email_otp_enabled=True)
    token = await get_jwt_strategy().write_token(user)
    client.cookies.set(_AUTH_COOKIE_NAME, token)

    check_response = await client.post(_URL)
    challenge_token = check_response.json()["challenge_token"]

    otp_dao = EmailOTPDAO(dbsession)
    code = await otp_dao.create_otp(user.id, OTPPurpose.mfa_challenge)

    verify_response = await client.post(
        "/auth/mfa/challenge",
        json={"challenge_token": challenge_token, "code": code, "method": "email_otp"},
    )
    assert verify_response.status_code == 200
    assert verify_response.json()["mfa_required"] is False
