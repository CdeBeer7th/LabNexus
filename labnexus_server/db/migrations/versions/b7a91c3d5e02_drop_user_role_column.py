"""drop the self-assignable user.role column

Revision ID: b7a91c3d5e02
Revises: a26f60e26101
Create Date: 2026-08-23 00:00:00.000000

``role`` was a privilege-bearing string that ``UserUpdate`` exposed on the
public ``PATCH /users/me`` route, letting any authenticated user promote
themselves by sending ``{"role": "admin"}``. Admin authorization now rests
solely on ``is_superuser``, so the column is redundant and is dropped.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "b7a91c3d5e02"
down_revision: str | Sequence[str] | None = "a26f60e26101"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _user_table_exists() -> bool:
    """Return True when the ``user`` table is present.

    Databases adopted from the old ``create_all()`` path are stamped just before
    this revision, and may or may not still carry the column, so both this and
    the table check have to tolerate either state.
    """
    return sa.inspect(op.get_bind()).has_table("user")


def _has_role_column() -> bool:
    """Return True when the live ``user`` table still carries ``role``."""
    if not _user_table_exists():
        return False
    inspector = sa.inspect(op.get_bind())
    return "role" in {col["name"] for col in inspector.get_columns("user")}


def upgrade() -> None:
    """Promote any lingering role='admin' account, then drop the column."""
    if not _has_role_column():
        return

    # Don't lock out an account whose only admin grant was the role string.
    op.execute(
        sa.text(
            'UPDATE "user" SET is_superuser = true '
            "WHERE role = 'admin' AND is_superuser = false"
        )
    )
    op.drop_column("user", "role")


def downgrade() -> None:
    """Recreate the column and backfill it from ``is_superuser``."""
    if not _user_table_exists() or _has_role_column():
        return

    op.add_column("user", sa.Column("role", sa.String(length=50), nullable=True))
    op.execute(sa.text("UPDATE \"user\" SET role = 'admin' WHERE is_superuser = true"))
