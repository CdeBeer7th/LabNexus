import uuid
from datetime import datetime
from enum import StrEnum
from typing import TYPE_CHECKING

from sqlalchemy import Boolean, DateTime, Enum, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from labnexus_server.db.base import Base

if TYPE_CHECKING:
    from labnexus_server.db.models.users import User


class OTPPurpose(StrEnum):
    """Purpose discriminator for email OTP records."""

    login = "login"
    mfa_challenge = "mfa_challenge"
    mfa_setup = "mfa_setup"
    mfa_disable = "mfa_disable"


class EmailOTPRecord(Base):
    """Single-use, time-limited email OTP code."""

    __tablename__ = "email_otp_records"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    code_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
    )
    used: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    purpose: Mapped[OTPPurpose] = mapped_column(
        Enum(OTPPurpose, name="otppurpose"),
        nullable=False,
    )

    user: Mapped["User"] = relationship("User")
