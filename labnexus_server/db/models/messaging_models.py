"""Direct messaging: contact invites by email, accepted contacts, messages.

Enumeration guard: an invite is stored by *address*, never resolved to a user
at invite time. Whether or not the address belongs to an account, the sender
gets the same answer and sees the same "pending" row. The recipient side is
resolved lazily — a user sees the invites addressed to their own email — so an
address that registers later still finds its invitations waiting.
"""

import uuid
from datetime import UTC, datetime

from sqlalchemy import DateTime, ForeignKey, Index, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from labnexus_server.db.base import Base


def _now() -> datetime:
    return datetime.now(UTC)


class ContactInvite(Base):
    """A friend request addressed to an email, from a user."""

    __tablename__ = "messaging_invites"
    __table_args__ = (
        UniqueConstraint("from_user_id", "to_email", name="uq_messaging_invite_pair"),
        Index("ix_messaging_invites_to_email_status", "to_email", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    from_user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), index=True
    )
    # Lower-cased, trimmed. Never used to look a user up at invite time.
    to_email: Mapped[str] = mapped_column(String(320))
    # pending | accepted | declined
    status: Mapped[str] = mapped_column(String(16), default="pending")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    responded_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class Contact(Base):
    """An accepted contact; stored symmetrically (one row per direction)."""

    __tablename__ = "messaging_contacts"
    __table_args__ = (
        UniqueConstraint(
            "user_id", "contact_user_id", name="uq_messaging_contact_pair"
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), index=True
    )
    contact_user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class DirectMessage(Base):
    """One message between two contacts."""

    __tablename__ = "messaging_messages"
    __table_args__ = (
        Index(
            "ix_messaging_messages_pair_created",
            "sender_id",
            "recipient_id",
            "created_at",
        ),
        Index("ix_messaging_messages_unread", "recipient_id", "read_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    sender_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), index=True
    )
    recipient_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), index=True
    )
    body: Mapped[str] = mapped_column(Text())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    read_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
