"""Stored kinetic analyses (rate tables, fits, comparisons, profiles).

Revision ID: b9d4e1a7c3f2
Revises: a4c7e2f19b60
Create Date: 2026-11-22 01:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "b9d4e1a7c3f2"
down_revision: str | Sequence[str] | None = "a4c7e2f19b60"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create ``kinetic_analyses``."""
    op.create_table(
        "kinetic_analyses",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("file_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(length=32), nullable=False),
        sa.Column("label", sa.String(length=200), nullable=True),
        sa.Column(
            "parameters", postgresql.JSONB(astext_type=sa.Text()), nullable=False
        ),
        sa.Column("result", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("document_revision", sa.Integer(), nullable=True),
        sa.Column("source_analysis_id", sa.Uuid(), nullable=True),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["file_id"], ["file_data_store.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["source_analysis_id"], ["kinetic_analyses.id"], ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(["created_by"], ["user.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        if_not_exists=True,
    )
    op.create_index(
        "ix_kinetic_analyses_file_id",
        "kinetic_analyses",
        ["file_id"],
        if_not_exists=True,
    )
    op.create_index(
        "ix_kinetic_analyses_file_kind",
        "kinetic_analyses",
        ["file_id", "kind"],
        if_not_exists=True,
    )


def downgrade() -> None:
    """Drop ``kinetic_analyses``."""
    op.drop_index("ix_kinetic_analyses_file_kind", table_name="kinetic_analyses")
    op.drop_index("ix_kinetic_analyses_file_id", table_name="kinetic_analyses")
    op.drop_table("kinetic_analyses")
