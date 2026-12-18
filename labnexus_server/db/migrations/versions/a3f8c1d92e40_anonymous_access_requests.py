"""anonymous access requests

Revision ID: a3f8c1d92e40
Revises: e5ca56f39b52
Create Date: 2026-06-15 12:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "a3f8c1d92e40"
down_revision: str | Sequence[str] | None = "e5ca56f39b52"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create anonymous_access_requests table."""
    op.create_table(
        "anonymous_access_requests",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("client_ip", sa.String(length=45), nullable=False),
        sa.Column("country_code", sa.String(length=2), nullable=True),
        sa.Column("country_name", sa.String(length=100), nullable=True),
        sa.Column("city", sa.String(length=100), nullable=True),
        sa.Column("region", sa.String(length=100), nullable=True),
        sa.Column("user_agent", sa.Text(), nullable=True),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("access_token_hash", sa.String(length=64), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reviewed_by_id", sa.Uuid(), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["reviewed_by_id"], ["user.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        if_not_exists=True,
    )
    op.create_index(
        "ix_anonymous_access_requests_client_ip",
        "anonymous_access_requests",
        ["client_ip"],
        unique=False,
        if_not_exists=True,
    )
    op.create_index(
        "ix_anonymous_access_requests_status",
        "anonymous_access_requests",
        ["status"],
        unique=False,
        if_not_exists=True,
    )


def downgrade() -> None:
    """Drop anonymous_access_requests table."""
    op.drop_index(
        "ix_anonymous_access_requests_status",
        table_name="anonymous_access_requests",
        if_exists=True,
    )
    op.drop_index(
        "ix_anonymous_access_requests_client_ip",
        table_name="anonymous_access_requests",
        if_exists=True,
    )
    op.drop_table("anonymous_access_requests", if_exists=True)
