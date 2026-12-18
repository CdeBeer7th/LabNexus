"""Tests for registration verification email delivery."""

from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from starlette.requests import Request

from labnexus_server.db.models.users import User, UserManager


def _request() -> Request:
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/auth/register",
        "headers": [],
    }
    return Request(scope)


@pytest.mark.anyio
async def test_on_after_register_sends_verification_email() -> None:
    user = User(
        id=uuid4(),
        email="new-user@test.com",
        hashed_password="hashed",
        is_active=True,
        is_superuser=False,
        is_verified=False,
    )
    user_db = AsyncMock()
    manager = UserManager(user_db)
    manager.request_verify = AsyncMock()

    email_sender = AsyncMock()
    email_sender.verify_email = AsyncMock(return_value=True)

    request = _request()

    with patch(
        "labnexus_server.db.models.users.get_email_sender",
        return_value=email_sender,
    ):
        await manager.on_after_register(user, request)

    manager.request_verify.assert_awaited_once_with(user, request)
    user_db.delete.assert_not_awaited()


@pytest.mark.anyio
async def test_on_after_register_deletes_user_on_invalid_mailbox() -> None:
    user = User(
        id=uuid4(),
        email="bad-user@test.com",
        hashed_password="hashed",
        is_active=True,
        is_superuser=False,
        is_verified=False,
    )
    user_db = AsyncMock()
    manager = UserManager(user_db)
    manager.request_verify = AsyncMock()

    email_sender = AsyncMock()
    email_sender.verify_email = AsyncMock(return_value=False)

    with patch(
        "labnexus_server.db.models.users.get_email_sender",
        return_value=email_sender,
    ):
        await manager.on_after_register(user, _request())

    user_db.delete.assert_awaited_once_with(user)
    manager.request_verify.assert_not_awaited()


@pytest.mark.anyio
async def test_on_after_register_skips_verification_for_already_verified_user() -> (
    None
):
    """OAuth signups with is_verified=True skip SMTP probe and verify mail."""
    user = User(
        id=uuid4(),
        email="oauth-user@test.com",
        hashed_password="hashed",  # noqa: S106
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    user_db = AsyncMock()
    manager = UserManager(user_db)
    manager.request_verify = AsyncMock()

    email_sender = AsyncMock()
    email_sender.verify_email = AsyncMock(return_value=False)

    with patch(
        "labnexus_server.db.models.users.get_email_sender",
        return_value=email_sender,
    ):
        await manager.on_after_register(user, _request())

    email_sender.verify_email.assert_not_awaited()
    manager.request_verify.assert_not_awaited()
    user_db.delete.assert_not_awaited()
