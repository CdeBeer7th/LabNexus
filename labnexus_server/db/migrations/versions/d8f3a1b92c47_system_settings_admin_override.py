"""system settings admin override flag

Revision ID: d8f3a1b92c47
Revises: c7d2e4f81a93
Create Date: 2026-06-15 15:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "d8f3a1b92c47"
down_revision: str | Sequence[str] | None = "c7d2e4f81a93"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Track whether anonymous access was set via the admin panel."""
    op.add_column(
        "system_settings",
        sa.Column(
            "anonymous_access_set_by_admin",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
    )


def downgrade() -> None:
    """Remove admin override tracking column."""
    op.drop_column("system_settings", "anonymous_access_set_by_admin")
