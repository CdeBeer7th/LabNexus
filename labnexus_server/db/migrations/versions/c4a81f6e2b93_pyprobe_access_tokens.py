"""pyProbe access tokens

Revision ID: c4a81f6e2b93
Revises: b7a91c3d5e02
Create Date: 2026-08-29 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c4a81f6e2b93"
down_revision: str | Sequence[str] | None = "b7a91c3d5e02"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create pyprobe_tokens table."""
    op.create_table(
        "pyprobe_tokens",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("token_prefix", sa.String(length=16), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        if_not_exists=True,
    )
    op.create_index(
        "ix_pyprobe_tokens_user_id",
        "pyprobe_tokens",
        ["user_id"],
        unique=False,
        if_not_exists=True,
    )
    op.create_index(
        "ix_pyprobe_tokens_token_hash",
        "pyprobe_tokens",
        ["token_hash"],
        unique=True,
        if_not_exists=True,
    )
    op.create_index(
        "ix_pyprobe_tokens_user_created",
        "pyprobe_tokens",
        ["user_id", "created_at"],
        unique=False,
        if_not_exists=True,
    )


def downgrade() -> None:
    """Drop pyprobe_tokens table."""
    op.drop_index(
        "ix_pyprobe_tokens_user_created",
        table_name="pyprobe_tokens",
        if_exists=True,
    )
    op.drop_index(
        "ix_pyprobe_tokens_token_hash",
        table_name="pyprobe_tokens",
        if_exists=True,
    )
    op.drop_index(
        "ix_pyprobe_tokens_user_id",
        table_name="pyprobe_tokens",
        if_exists=True,
    )
    op.drop_table("pyprobe_tokens", if_exists=True)
