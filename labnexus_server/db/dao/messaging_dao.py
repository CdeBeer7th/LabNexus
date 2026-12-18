"""Data access for direct messaging: invites, contacts, threads."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from fastapi import Depends
from sqlalchemy import and_, delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.dependencies import get_db_session
from labnexus_server.db.models.messaging_models import (
    Contact,
    ContactInvite,
    DirectMessage,
)
from labnexus_server.db.models.users import User

MAX_MESSAGE_LENGTH = 4000


def normalise_email(email: str) -> str:
    return email.strip().lower()


def _person(user: User) -> dict[str, Any]:
    """The public shape of a person in messaging: id, a display name, email."""
    return {
        "id": str(user.id),
        "display_name": user.display_name or user.email.split("@")[0],
        "email": user.email,
    }


class MessagingDAO:
    def __init__(self, session: AsyncSession = Depends(get_db_session)) -> None:
        self.session = session

    # ── invites ─────────────────────────────────────────────────────────────

    async def invite(self, sender: User, email: str) -> None:
        """Record a friend request to an address.

        Deliberately never looks the address up: the same work happens whether
        or not it belongs to an account, so neither the response nor the
        timing reveals which addresses are registered. A request to oneself
        or to an existing contact is silently ignored.
        """
        to_email = normalise_email(email)
        if not to_email or to_email == normalise_email(sender.email):
            return
        existing = await self.session.execute(
            select(ContactInvite).where(
                ContactInvite.from_user_id == sender.id,
                ContactInvite.to_email == to_email,
            )
        )
        invite = existing.scalar_one_or_none()
        if invite is None:
            self.session.add(
                ContactInvite(
                    id=uuid.uuid4(), from_user_id=sender.id, to_email=to_email
                )
            )
        elif invite.status == "declined":
            # A declined request may be renewed; an accepted or pending one stands.
            invite.status = "pending"
            invite.created_at = datetime.now(UTC)
            invite.responded_at = None
        await self.session.flush()

    async def incoming_invites(self, user: User) -> list[dict[str, Any]]:
        rows = await self.session.execute(
            select(ContactInvite, User)
            .join(User, User.id == ContactInvite.from_user_id)  # type: ignore[arg-type]
            .where(
                ContactInvite.to_email == normalise_email(user.email),
                ContactInvite.status == "pending",
            )
            .order_by(ContactInvite.created_at.desc())
        )
        return [
            {
                "id": str(inv.id),
                "from": _person(sender),
                "created_at": inv.created_at.isoformat(),
            }
            for inv, sender in rows.unique().all()
        ]

    async def outgoing_invites(self, user: User) -> list[dict[str, Any]]:
        """Pending requests the user sent — by address only, existence unknown."""
        rows = await self.session.execute(
            select(ContactInvite)
            .where(
                ContactInvite.from_user_id == user.id, ContactInvite.status == "pending"
            )
            .order_by(ContactInvite.created_at.desc())
        )
        return [
            {
                "id": str(inv.id),
                "to_email": inv.to_email,
                "created_at": inv.created_at.isoformat(),
            }
            for inv in rows.scalars().all()
        ]

    async def respond(self, user: User, invite_id: UUID, accept: bool) -> UUID | None:
        """Accept or decline an invite addressed to the user.

        Returns the sender id on accept, otherwise ``None``.
        """
        row = await self.session.execute(
            select(ContactInvite).where(
                ContactInvite.id == invite_id,
                ContactInvite.to_email == normalise_email(user.email),
                ContactInvite.status == "pending",
            )
        )
        invite = row.scalar_one_or_none()
        if invite is None:
            return None
        invite.status = "accepted" if accept else "declined"
        invite.responded_at = datetime.now(UTC)
        if accept:
            await self._link(invite.from_user_id, user.id)
        await self.session.flush()
        return invite.from_user_id if accept else None

    async def cancel_invite(self, user: User, invite_id: UUID) -> bool:
        result = await self.session.execute(
            delete(ContactInvite).where(
                ContactInvite.id == invite_id,
                ContactInvite.from_user_id == user.id,
                ContactInvite.status == "pending",
            )
        )
        await self.session.flush()
        return (result.rowcount or 0) > 0  # type: ignore[attr-defined]

    # ── contacts ────────────────────────────────────────────────────────────

    async def _link(self, a: UUID, b: UUID) -> None:
        for user_id, other in ((a, b), (b, a)):
            exists = await self.session.execute(
                select(Contact.id).where(
                    Contact.user_id == user_id, Contact.contact_user_id == other
                )
            )
            if exists.scalar_one_or_none() is None:
                self.session.add(
                    Contact(id=uuid.uuid4(), user_id=user_id, contact_user_id=other)
                )

    async def are_contacts(self, a: UUID, b: UUID) -> bool:
        row = await self.session.execute(
            select(Contact.id).where(Contact.user_id == a, Contact.contact_user_id == b)
        )
        return row.scalar_one_or_none() is not None

    async def contacts(self, user: User) -> list[dict[str, Any]]:
        unread = (
            select(DirectMessage.sender_id, func.count().label("n"))
            .where(
                DirectMessage.recipient_id == user.id, DirectMessage.read_at.is_(None)
            )
            .group_by(DirectMessage.sender_id)
            .subquery()
        )
        last = (
            select(
                func.greatest(
                    DirectMessage.sender_id, DirectMessage.recipient_id
                ).label("hi"),
                func.least(DirectMessage.sender_id, DirectMessage.recipient_id).label(
                    "lo"
                ),
                func.max(DirectMessage.created_at).label("at"),
            )
            .where(
                or_(
                    DirectMessage.sender_id == user.id,
                    DirectMessage.recipient_id == user.id,
                )
            )
            .group_by("hi", "lo")
            .subquery()
        )
        rows = await self.session.execute(
            select(User, unread.c.n, last.c.at)
            .join(Contact, Contact.contact_user_id == User.id)
            .outerjoin(unread, unread.c.sender_id == User.id)
            .outerjoin(
                last,
                and_(
                    last.c.hi == func.greatest(User.id, user.id),
                    last.c.lo == func.least(User.id, user.id),
                ),
            )
            .where(Contact.user_id == user.id)
            .order_by(last.c.at.desc().nulls_last(), User.display_name)
        )
        return [
            {
                **_person(other),
                "unread": int(n or 0),
                "last_message_at": at.isoformat() if at else None,
            }
            for other, n, at in rows.unique().all()
        ]

    async def remove_contact(self, user: User, other_id: UUID) -> bool:
        result = await self.session.execute(
            delete(Contact).where(
                or_(
                    and_(
                        Contact.user_id == user.id, Contact.contact_user_id == other_id
                    ),
                    and_(
                        Contact.user_id == other_id, Contact.contact_user_id == user.id
                    ),
                )
            )
        )
        # Let either side invite again later.
        await self.session.execute(
            delete(ContactInvite).where(
                or_(
                    ContactInvite.from_user_id == user.id,
                    ContactInvite.from_user_id == other_id,
                ),
                ContactInvite.status == "accepted",
            )
        )
        await self.session.flush()
        return (result.rowcount or 0) > 0  # type: ignore[attr-defined]

    async def get_user(self, user_id: UUID) -> User | None:
        row = await self.session.execute(
            select(User).where(User.id == user_id)  # type: ignore[arg-type]
        )
        return row.unique().scalar_one_or_none()

    # ── messages ────────────────────────────────────────────────────────────

    @staticmethod
    def render(message: DirectMessage) -> dict[str, Any]:
        return {
            "id": str(message.id),
            "sender_id": str(message.sender_id),
            "recipient_id": str(message.recipient_id),
            "body": message.body,
            "created_at": message.created_at.isoformat(),
            "read_at": message.read_at.isoformat() if message.read_at else None,
        }

    async def send(self, sender: User, recipient_id: UUID, body: str) -> DirectMessage:
        text = body.strip()
        if not text:
            raise ValueError("Message is empty.")
        if len(text) > MAX_MESSAGE_LENGTH:
            raise ValueError(f"Message exceeds {MAX_MESSAGE_LENGTH} characters.")
        if not await self.are_contacts(sender.id, recipient_id):
            raise PermissionError("You can only message accepted contacts.")
        message = DirectMessage(
            id=uuid.uuid4(), sender_id=sender.id, recipient_id=recipient_id, body=text
        )
        self.session.add(message)
        await self.session.flush()
        return message

    async def thread(
        self, user: User, other_id: UUID, *, before: datetime | None, limit: int
    ) -> list[dict[str, Any]]:
        """Newest ``limit`` messages between the two, oldest first."""
        query = select(DirectMessage).where(
            or_(
                and_(
                    DirectMessage.sender_id == user.id,
                    DirectMessage.recipient_id == other_id,
                ),
                and_(
                    DirectMessage.sender_id == other_id,
                    DirectMessage.recipient_id == user.id,
                ),
            )
        )
        if before is not None:
            query = query.where(DirectMessage.created_at < before)
        rows = await self.session.execute(
            query.order_by(DirectMessage.created_at.desc()).limit(limit)
        )
        messages = list(rows.scalars().all())
        messages.reverse()
        return [self.render(m) for m in messages]

    async def mark_read(self, user: User, other_id: UUID) -> int:
        result = await self.session.execute(
            update(DirectMessage)
            .where(
                DirectMessage.recipient_id == user.id,
                DirectMessage.sender_id == other_id,
                DirectMessage.read_at.is_(None),
            )
            .values(read_at=datetime.now(UTC))
        )
        await self.session.flush()
        return result.rowcount or 0  # type: ignore[attr-defined]

    async def unread_total(self, user: User) -> int:
        row = await self.session.execute(
            select(func.count()).where(
                DirectMessage.recipient_id == user.id, DirectMessage.read_at.is_(None)
            )
        )
        return int(row.scalar_one() or 0)
