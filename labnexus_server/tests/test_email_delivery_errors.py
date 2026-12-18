"""Unit tests for safe 503 reporting on email delivery failures."""

import re
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException

from labnexus_server.communication.mail import EmailSender
from labnexus_server.db.models.mfa_models import OTPPurpose
from labnexus_server.db.models.users import User
from labnexus_server.web.api.rest.schema import WorkspaceShareDTO
from labnexus_server.web.api.rest.views import share_workspace_token_via_email
from labnexus_server.web.api.users.mfa_views import (
    _issue_and_send_otp_email,
    send_enable_email_otp_code,
)


@pytest.fixture
def anyio_backend() -> str:
    """Restrict anyio to asyncio when running with --noconftest."""
    return "asyncio"


def _make_user(email: str = "user@test.com") -> User:
    return User(
        id=uuid4(),
        email=email,
        hashed_password="hashed",  # noqa: S106
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )


@pytest.mark.anyio
async def test_issue_and_send_otp_email_raises_503_and_skips_persist_on_failure() -> (
    None
):
    """Failed OTP delivery returns 503 and does not persist/invalidate OTPs."""
    user = _make_user()
    otp_dao = AsyncMock()
    email_sender = AsyncMock()
    email_sender.send_email = AsyncMock(return_value=False)

    with pytest.raises(HTTPException) as exc_info:
        await _issue_and_send_otp_email(
            user,
            OTPPurpose.mfa_challenge,
            otp_dao,
            email_sender,
        )

    assert exc_info.value.status_code == 503
    assert (
        exc_info.value.detail
        == "Unable to send verification email. Please try again later."
    )
    otp_dao.create_otp.assert_not_awaited()


@pytest.mark.anyio
async def test_issue_and_send_otp_email_persists_exact_sent_code_on_success() -> None:
    """Successful OTP delivery persists the exact code sent in the email."""
    user = _make_user()
    otp_dao = AsyncMock()
    email_sender = AsyncMock()
    email_sender.send_email = AsyncMock(return_value=True)

    await _issue_and_send_otp_email(
        user,
        OTPPurpose.mfa_setup,
        otp_dao,
        email_sender,
    )

    email_sender.send_email.assert_awaited_once()
    sent_body = email_sender.send_email.await_args.kwargs["body"]
    match = re.search(r"\b(\d{6})\b", sent_body)
    assert match is not None
    sent_code = match.group(1)

    otp_dao.create_otp.assert_awaited_once_with(
        user.id,
        OTPPurpose.mfa_setup,
        code=sent_code,
    )


@pytest.mark.anyio
async def test_mfa_endpoint_raises_503_when_otp_email_fails() -> None:
    """MFA OTP send endpoints surface 503 when email delivery fails."""
    user = _make_user()
    otp_dao = AsyncMock()
    email_sender = AsyncMock()
    email_sender.send_email = AsyncMock(return_value=False)

    with pytest.raises(HTTPException) as exc_info:
        await send_enable_email_otp_code(
            user=user,
            otp_dao=otp_dao,
            email_sender=email_sender,
        )

    assert exc_info.value.status_code == 503
    otp_dao.create_otp.assert_not_awaited()


@pytest.mark.anyio
async def test_workspace_share_raises_503_before_token_when_email_unconfigured() -> (
    None
):
    """Workspace share returns 503 before minting a token if mail is unconfigured."""
    user = _make_user("owner@test.com")
    workspace_dao = AsyncMock()
    workspace_dao.is_already_shared = AsyncMock(return_value=None)
    workspace_dao.generate_share_token = AsyncMock()
    payload = WorkspaceShareDTO(
        recipient_email="invitee@test.com",
        workspace_id=uuid4(),
        view_acccess=True,
        edit_access=False,
    )

    with (
        patch(
            "labnexus_server.web.api.rest.views.require_workspace_owner",
            new=AsyncMock(),
        ),
        pytest.raises(HTTPException) as exc_info,
    ):
        await share_workspace_token_via_email(
            payload=payload,
            workspace_dao=workspace_dao,
            user=user,
            email_sender=None,
        )

    assert exc_info.value.status_code == 503
    assert exc_info.value.detail == "Email service is not configured."
    workspace_dao.generate_share_token.assert_not_awaited()


@pytest.mark.anyio
@pytest.mark.parametrize(
    "send_result",
    [False, OSError("smtp relay unreachable")],
)
async def test_workspace_share_raises_generic_503_on_send_failure(
    send_result: bool | Exception,
) -> None:
    """Workspace share returns generic 503 when sending fails or raises."""
    user = _make_user("owner@test.com")
    workspace_dao = AsyncMock()
    workspace_dao.is_already_shared = AsyncMock(return_value=None)
    workspace_dao.generate_share_token = AsyncMock(return_value="share-token")
    email_sender = AsyncMock()
    if isinstance(send_result, Exception):
        email_sender.send_email = AsyncMock(side_effect=send_result)
    else:
        email_sender.send_email = AsyncMock(return_value=send_result)
    payload = WorkspaceShareDTO(
        recipient_email="invitee@test.com",
        workspace_id=uuid4(),
        view_acccess=True,
        edit_access=False,
    )

    with (
        patch(
            "labnexus_server.web.api.rest.views.require_workspace_owner",
            new=AsyncMock(),
        ),
        pytest.raises(HTTPException) as exc_info,
    ):
        await share_workspace_token_via_email(
            payload=payload,
            workspace_dao=workspace_dao,
            user=user,
            email_sender=email_sender,
        )

    assert exc_info.value.status_code == 503
    assert exc_info.value.detail == "Unable to send email. Please try again later."


@pytest.mark.anyio
async def test_email_sender_returns_false_on_oserror() -> None:
    """EmailSender returns False cleanly on socket/network OSError."""
    sender = EmailSender(smtp_server="mail.invalid", smtp_port=587)
    with patch(
        "labnexus_server.communication.mail.smtplib.SMTP",
        side_effect=TimeoutError("timed out"),
    ):
        ok = await sender.send_email(
            sender="noreply@test.com",
            recipients=["user@test.com"],
            subject="Test",
            body="Hello",
        )
    assert ok is False
