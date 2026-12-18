"""system settings and user session records

Revision ID: c7d2e4f81a93
Revises: a3f8c1d92e40
Create Date: 2026-06-15 14:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c7d2e4f81a93"
down_revision: str | Sequence[str] | None = "a3f8c1d92e40"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create system_settings and user_session_records tables."""
    op.create_table(
        "system_settings",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("anonymous_access_enabled", sa.Boolean(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        if_not_exists=True,
    )
    op.create_table(
        "user_session_records",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("client_ip", sa.String(length=45), nullable=False),
        sa.Column("country_code", sa.String(length=2), nullable=True),
        sa.Column("country_name", sa.String(length=100), nullable=True),
        sa.Column("city", sa.String(length=100), nullable=True),
        sa.Column("region", sa.String(length=100), nullable=True),
        sa.Column("user_agent", sa.Text(), nullable=True),
        sa.Column("first_seen_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        if_not_exists=True,
    )
    op.create_index(
        "ix_user_session_records_user_id",
        "user_session_records",
        ["user_id"],
        if_not_exists=True,
    )
    op.create_index(
        "ix_user_session_records_user_last_seen",
        "user_session_records",
        ["user_id", "last_seen_at"],
        if_not_exists=True,
    )


def downgrade() -> None:
    """Drop system_settings and user_session_records tables."""
    op.drop_index(
        "ix_user_session_records_user_last_seen",
        table_name="user_session_records",
        if_exists=True,
    )
    op.drop_index(
        "ix_user_session_records_user_id",
        table_name="user_session_records",
        if_exists=True,
    )
    op.drop_table("user_session_records", if_exists=True)
    op.drop_table("system_settings", if_exists=True)
