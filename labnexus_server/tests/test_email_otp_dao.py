"""Unit tests for EmailOTPDAO — requires DB via dbsession fixture."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.dao.email_otp_dao import EmailOTPDAO, _hash_code
from labnexus_server.db.models.mfa_models import EmailOTPRecord, OTPPurpose


async def _make_user(session: AsyncSession) -> uuid.UUID:
    """Insert a minimal user row and return its ID."""
    from fastapi_users.password import PasswordHelper

    from labnexus_server.db.models.users import User

    user = User(
        id=uuid.uuid4(),
        email=f"test_{uuid.uuid4().hex[:8]}@example.com",
        hashed_password=PasswordHelper().hash("testpassword"),
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    session.add(user)
    await session.flush()
    return user.id


@pytest.mark.anyio
async def test_create_and_verify_otp(dbsession: AsyncSession) -> None:
    user_id = await _make_user(dbsession)
    dao = EmailOTPDAO(session=dbsession)
    code = await dao.create_otp(user_id, OTPPurpose.login)
    assert len(code) == 6 and code.isdigit()

    valid = await dao.verify_and_consume(user_id, code, OTPPurpose.login)
    assert valid is True


@pytest.mark.anyio
async def test_create_otp_invalidates_previous(dbsession: AsyncSession) -> None:
    user_id = await _make_user(dbsession)
    dao = EmailOTPDAO(session=dbsession)

    code1 = await dao.create_otp(user_id, OTPPurpose.login)
    code2 = await dao.create_otp(user_id, OTPPurpose.login)

    # code1 should now be invalidated
    valid1 = await dao.verify_and_consume(user_id, code1, OTPPurpose.login)
    assert valid1 is False

    # code2 should still work
    valid2 = await dao.verify_and_consume(user_id, code2, OTPPurpose.login)
    assert valid2 is True


@pytest.mark.anyio
async def test_verify_otp_used_twice_fails(dbsession: AsyncSession) -> None:
    user_id = await _make_user(dbsession)
    dao = EmailOTPDAO(session=dbsession)
    code = await dao.create_otp(user_id, OTPPurpose.login)

    assert await dao.verify_and_consume(user_id, code, OTPPurpose.login) is True
    assert await dao.verify_and_consume(user_id, code, OTPPurpose.login) is False


@pytest.mark.anyio
async def test_verify_wrong_code_fails(dbsession: AsyncSession) -> None:
    user_id = await _make_user(dbsession)
    dao = EmailOTPDAO(session=dbsession)
    await dao.create_otp(user_id, OTPPurpose.login)

    valid = await dao.verify_and_consume(user_id, "000000", OTPPurpose.login)
    assert valid is False


@pytest.mark.anyio
async def test_verify_wrong_purpose_fails(dbsession: AsyncSession) -> None:
    user_id = await _make_user(dbsession)
    dao = EmailOTPDAO(session=dbsession)
    code = await dao.create_otp(user_id, OTPPurpose.login)

    # Try with a different purpose
    valid = await dao.verify_and_consume(user_id, code, OTPPurpose.mfa_setup)
    assert valid is False

    # Original purpose still works (not consumed)
    valid2 = await dao.verify_and_consume(user_id, code, OTPPurpose.login)
    assert valid2 is True


@pytest.mark.anyio
async def test_verify_expired_otp_fails(dbsession: AsyncSession) -> None:
    user_id = await _make_user(dbsession)
    dao = EmailOTPDAO(session=dbsession)
    code = await dao.create_otp(user_id, OTPPurpose.login)

    # Backdate the expiry
    await dbsession.execute(
        update(EmailOTPRecord)
        .where(
            EmailOTPRecord.user_id == user_id,
            EmailOTPRecord.code_hash == _hash_code(code),
        )
        .values(expires_at=datetime.now(UTC) - timedelta(seconds=1))
    )
    await dbsession.flush()

    valid = await dao.verify_and_consume(user_id, code, OTPPurpose.login)
    assert valid is False


@pytest.mark.anyio
async def test_different_purposes_independent(dbsession: AsyncSession) -> None:
    """Creating OTP for one purpose should not invalidate another purpose's OTPs."""
    user_id = await _make_user(dbsession)
    dao = EmailOTPDAO(session=dbsession)

    login_code = await dao.create_otp(user_id, OTPPurpose.login)
    setup_code = await dao.create_otp(user_id, OTPPurpose.mfa_setup)

    # Both should still work
    assert await dao.verify_and_consume(user_id, login_code, OTPPurpose.login) is True
    assert (
        await dao.verify_and_consume(user_id, setup_code, OTPPurpose.mfa_setup) is True
    )
