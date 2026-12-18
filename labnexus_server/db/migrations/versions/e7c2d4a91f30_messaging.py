"""Direct messaging: invites, contacts, messages.

Revision ID: e7c2d4a91f30
Revises: c4a81f6e2b93
Create Date: 2026-09-14 06:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "e7c2d4a91f30"
down_revision: str | Sequence[str] | None = "c4a81f6e2b93"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the messaging tables."""
    op.create_table(
        "messaging_invites",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("from_user_id", sa.Uuid(), nullable=False),
        sa.Column("to_email", sa.String(length=320), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("responded_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["from_user_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "from_user_id", "to_email", name="uq_messaging_invite_pair"
        ),
        if_not_exists=True,
    )
    op.create_index(
        "ix_messaging_invites_from_user_id",
        "messaging_invites",
        ["from_user_id"],
        if_not_exists=True,
    )
    op.create_index(
        "ix_messaging_invites_to_email_status",
        "messaging_invites",
        ["to_email", "status"],
        if_not_exists=True,
    )

    op.create_table(
        "messaging_contacts",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("contact_user_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["contact_user_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id", "contact_user_id", name="uq_messaging_contact_pair"
        ),
        if_not_exists=True,
    )
    op.create_index(
        "ix_messaging_contacts_user_id",
        "messaging_contacts",
        ["user_id"],
        if_not_exists=True,
    )
    op.create_index(
        "ix_messaging_contacts_contact_user_id",
        "messaging_contacts",
        ["contact_user_id"],
        if_not_exists=True,
    )

    op.create_table(
        "messaging_messages",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("sender_id", sa.Uuid(), nullable=False),
        sa.Column("recipient_id", sa.Uuid(), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["sender_id"], ["user.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["recipient_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        if_not_exists=True,
    )
    op.create_index(
        "ix_messaging_messages_sender_id",
        "messaging_messages",
        ["sender_id"],
        if_not_exists=True,
    )
    op.create_index(
        "ix_messaging_messages_recipient_id",
        "messaging_messages",
        ["recipient_id"],
        if_not_exists=True,
    )
    op.create_index(
        "ix_messaging_messages_pair_created",
        "messaging_messages",
        ["sender_id", "recipient_id", "created_at"],
        if_not_exists=True,
    )
    op.create_index(
        "ix_messaging_messages_unread",
        "messaging_messages",
        ["recipient_id", "read_at"],
        if_not_exists=True,
    )


def downgrade() -> None:
    """Drop the messaging tables."""
    for name, table in (
        ("ix_messaging_messages_unread", "messaging_messages"),
        ("ix_messaging_messages_pair_created", "messaging_messages"),
        ("ix_messaging_messages_recipient_id", "messaging_messages"),
        ("ix_messaging_messages_sender_id", "messaging_messages"),
        ("ix_messaging_contacts_contact_user_id", "messaging_contacts"),
        ("ix_messaging_contacts_user_id", "messaging_contacts"),
        ("ix_messaging_invites_to_email_status", "messaging_invites"),
        ("ix_messaging_invites_from_user_id", "messaging_invites"),
    ):
        op.drop_index(name, table_name=table, if_exists=True)
    op.drop_table("messaging_messages", if_exists=True)
    op.drop_table("messaging_contacts", if_exists=True)
    op.drop_table("messaging_invites", if_exists=True)
