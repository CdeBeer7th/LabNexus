"""Long-lived personal access tokens for the pyProbe bench client.

pyProbe runs unattended next to an instrument, so it cannot complete the
cookie + CAPTCHA + MFA login the browser uses. Instead the user mints a token
here, drops it into the bench client's config, and pyProbe exchanges
``email + token`` for a short-lived session JWT on each run.

Only the HMAC of the token is stored; the raw value is shown once at creation
and is unrecoverable afterwards.
"""

import uuid
from datetime import UTC, datetime
from typing import TYPE_CHECKING

from sqlalchemy import DateTime, ForeignKey, Index, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from labnexus_server.db.base import Base

if TYPE_CHECKING:
    from labnexus_server.db.models.users import User


class PyProbeToken(Base):
    """A named, expiring API token that authenticates one pyProbe install."""

    __tablename__ = "pyprobe_tokens"
    # Backs the "my tokens, newest first" listing in the settings UI.
    __table_args__ = (Index("ix_pyprobe_tokens_user_created", "user_id", "created_at"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    # User-supplied label ("Bench 3 SpectraMax") so a token can be identified
    # for revocation without ever showing its value again.
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    # HMAC-SHA256 hex digest of the raw token. Unique so a lookup by digest
    # cannot be ambiguous, and indexed because that lookup is the hot path.
    token_hash: Mapped[str] = mapped_column(
        String(64),
        nullable=False,
        unique=True,
        index=True,
    )
    # Leading characters of the raw token, kept purely so the UI can show
    # "lnxp_a1b2c3…" next to the name. Not enough to reconstruct the secret.
    token_prefix: Mapped[str] = mapped_column(String(16), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        nullable=False,
    )
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
    )
    last_used_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    user: Mapped["User"] = relationship("User", back_populates="pyprobe_tokens")
