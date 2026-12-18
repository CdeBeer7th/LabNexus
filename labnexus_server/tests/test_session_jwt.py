"""Tests for MFAAwareJWTStrategy (db/models/users.py): the session-JWT layer that
gates login on token expiry and, for MFA-enabled users, on a second factor having
been verified when the token was minted.
"""

import time
from uuid import uuid4

import jwt
import pytest
from fastapi_users.db import SQLAlchemyUserDatabase

from labnexus_server.db.models.users import (
    MFA_AUTHENTICATED_CLAIM,
    OAuthAccount,
    User,
    UserManager,
    get_jwt_strategy,
)
from labnexus_server.settings import settings


async def _make_user(dbsession, **overrides) -> User:
    defaults = dict(
        id=uuid4(),
        email=f"session-jwt-{uuid4()}@test.com",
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
async def test_read_token_accepts_valid_token_for_non_mfa_user(dbsession) -> None:
    user = await _make_user(dbsession)
    user_db = SQLAlchemyUserDatabase(dbsession, User, OAuthAccount)
    user_manager = UserManager(user_db)
    strategy = get_jwt_strategy()

    token = await strategy.write_token(user)
    resolved = await strategy.read_token(token, user_manager)

    assert resolved is not None
    assert resolved.id == user.id


@pytest.mark.anyio
async def test_read_token_rejects_non_mfa_session_for_mfa_enabled_user(
    dbsession,
) -> None:
    """A token minted without mfa_authenticated=True must be rejected for any
    user with a second factor enabled — this is what makes MFA non-circumventable
    via routes (legacy fastapi-users login, OAuth callbacks) that don't stamp the
    claim, per the MFAAwareJWTStrategy docstring.
    """
    user = await _make_user(dbsession, totp_enabled=True)
    user_db = SQLAlchemyUserDatabase(dbsession, User, OAuthAccount)
    user_manager = UserManager(user_db)
    strategy = get_jwt_strategy()

    token = await strategy.write_token(user)  # mfa_authenticated defaults to False
    resolved = await strategy.read_token(token, user_manager)

    assert resolved is None


@pytest.mark.anyio
async def test_read_token_accepts_mfa_authenticated_session(dbsession) -> None:
    user = await _make_user(dbsession, email_otp_enabled=True)
    user_db = SQLAlchemyUserDatabase(dbsession, User, OAuthAccount)
    user_manager = UserManager(user_db)
    strategy = get_jwt_strategy()

    token = await strategy.write_token(user, mfa_authenticated=True)
    resolved = await strategy.read_token(token, user_manager)

    assert resolved is not None
    assert resolved.id == user.id


@pytest.mark.anyio
async def test_read_token_rejects_expired_token(dbsession) -> None:
    user = await _make_user(dbsession)
    user_db = SQLAlchemyUserDatabase(dbsession, User, OAuthAccount)
    user_manager = UserManager(user_db)
    strategy = get_jwt_strategy()

    expired_token = jwt.encode(
        {
            "sub": str(user.id),
            "aud": strategy.token_audience,
            MFA_AUTHENTICATED_CLAIM: True,
            "exp": int(time.time()) - 1,
        },
        settings.users_secret,
        algorithm="HS256",
    )

    resolved = await strategy.read_token(expired_token, user_manager)

    assert resolved is None


@pytest.mark.anyio
async def test_read_token_rejects_none_and_garbage_tokens(dbsession) -> None:
    user_db = SQLAlchemyUserDatabase(dbsession, User, OAuthAccount)
    user_manager = UserManager(user_db)
    strategy = get_jwt_strategy()

    assert await strategy.read_token(None, user_manager) is None
    assert await strategy.read_token("not-a-jwt", user_manager) is None


@pytest.mark.anyio
async def test_read_token_ignoring_mfa_resolves_non_mfa_session(
    dbsession,
) -> None:
    """This is what the OAuth MFA gate (`/auth/oauth/mfa-check`) relies on:
    a token minted by an OAuth callback (no mfa_authenticated claim) must
    still resolve to its user here, even though plain read_token rejects it
    for an MFA-enabled account.
    """
    user = await _make_user(dbsession, totp_enabled=True)
    user_db = SQLAlchemyUserDatabase(dbsession, User, OAuthAccount)
    user_manager = UserManager(user_db)
    strategy = get_jwt_strategy()

    token = await strategy.write_token(user)  # mfa_authenticated defaults to False

    assert await strategy.read_token(token, user_manager) is None
    resolved = await strategy.read_token_ignoring_mfa(token, user_manager)
    assert resolved is not None
    assert resolved.id == user.id


@pytest.mark.anyio
async def test_read_token_ignoring_mfa_rejects_none_and_garbage_tokens(
    dbsession,
) -> None:
    user_db = SQLAlchemyUserDatabase(dbsession, User, OAuthAccount)
    user_manager = UserManager(user_db)
    strategy = get_jwt_strategy()

    assert await strategy.read_token_ignoring_mfa(None, user_manager) is None
    assert await strategy.read_token_ignoring_mfa("not-a-jwt", user_manager) is None
