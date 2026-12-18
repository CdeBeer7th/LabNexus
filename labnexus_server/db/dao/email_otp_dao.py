"""DAO for email OTP records."""

import hashlib
import secrets
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.dependencies import get_db_session
from labnexus_server.db.models.mfa_models import EmailOTPRecord, OTPPurpose

OTP_EXPIRY_SECONDS = 600  # 10 minutes


def _hash_code(code: str) -> str:
    return hashlib.sha256(code.encode()).hexdigest()


def generate_otp_code() -> str:
    """Generate a cryptographically random 6-digit OTP code."""
    return f"{secrets.randbelow(1_000_000):06d}"


_generate_code = generate_otp_code


class EmailOTPDAO:
    """Persistence layer for email OTP codes."""

    def __init__(self, session: AsyncSession = Depends(get_db_session)) -> None:
        self.session = session

    async def create_otp(
        self,
        user_id: uuid.UUID,
        purpose: OTPPurpose,
        *,
        code: str | None = None,
    ) -> str:
        """Invalidate prior unused codes for this user+purpose, create a new one."""
        result = await self.session.execute(
            select(EmailOTPRecord).where(
                EmailOTPRecord.user_id == user_id,
                EmailOTPRecord.purpose == purpose,
                EmailOTPRecord.used.is_(False),
            )
        )
        for old in result.scalars().all():
            old.used = True
        await self.session.flush()

        if code is None:
            code = generate_otp_code()
        record = EmailOTPRecord(
            user_id=user_id,
            code_hash=_hash_code(code),
            expires_at=datetime.now(UTC) + timedelta(seconds=OTP_EXPIRY_SECONDS),
            used=False,
            purpose=purpose,
        )
        self.session.add(record)
        await self.session.flush()
        return code

    async def verify_and_consume(
        self,
        user_id: uuid.UUID,
        code: str,
        purpose: OTPPurpose,
    ) -> bool:
        """Return True and mark used if valid, unexpired, and unused. Never raises."""
        code_hash = _hash_code(code)
        result = await self.session.execute(
            select(EmailOTPRecord).where(
                EmailOTPRecord.user_id == user_id,
                EmailOTPRecord.code_hash == code_hash,
                EmailOTPRecord.purpose == purpose,
                EmailOTPRecord.used.is_(False),
            )
        )
        record = result.scalar_one_or_none()
        if record is None:
            return False
        expires = record.expires_at
        if expires.tzinfo is None:
            expires = expires.replace(tzinfo=UTC)
        if datetime.now(UTC) > expires:
            return False
        record.used = True
        await self.session.flush()
        return True

    async def purge_expired(self) -> int:
        """Delete all expired records. Returns count removed."""
        result = await self.session.execute(
            select(EmailOTPRecord).where(
                EmailOTPRecord.expires_at < datetime.now(UTC),
            )
        )
        records = result.scalars().all()
        for r in records:
            await self.session.delete(r)
        await self.session.flush()
        return len(records)
