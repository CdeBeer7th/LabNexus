"""Database model for CAPTCHA verification state tracking."""

import uuid
from datetime import UTC, datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from labnexus_server.db.base import Base


class CaptchaVerification(Base):
    """Tracks per-user CAPTCHA verification state, IP history, and request counts."""

    __tablename__ = "captcha_verification"

    id: Mapped[uuid.UUID] = mapped_column(
        primary_key=True,
        default=uuid.uuid4,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"),
        unique=True,
        index=True,
    )
    last_verified_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
    )
    last_ip: Mapped[str] = mapped_column(String(45), default="")
    last_country: Mapped[str | None] = mapped_column(String(2), nullable=True)
    request_count: Mapped[int] = mapped_column(Integer, default=0)
    window_start: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
    )
    requires_reverification: Mapped[bool] = mapped_column(Boolean, default=False)
