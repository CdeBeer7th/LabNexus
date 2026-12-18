"""add spectrometer_measurement_links

Revision ID: 59679e2c1d3b
Revises: a4e9c2f1d8b7
Create Date: 2026-06-26 05:28:57.904107

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "59679e2c1d3b"
down_revision: str | Sequence[str] | None = "a4e9c2f1d8b7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.drop_index(
        op.f("ix_email_otp_records_user_purpose_used"), table_name="email_otp_records"
    )
    op.create_table(
        "spectrometer_measurement_links",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("spectrometer_file_id", sa.UUID(), nullable=False),
        sa.Column("omex_file_id", sa.UUID(), nullable=False),
        sa.Column("well_mapping", sa.String(), nullable=True),
        sa.Column("group_index", sa.Integer(), nullable=True),
        sa.Column("label", sa.String(length=500), nullable=True),
        sa.Column("created_at", sa.String(length=200), nullable=False),
        sa.ForeignKeyConstraint(
            ["omex_file_id"], ["file_data_store.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["spectrometer_file_id"], ["file_data_store.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_spectrometer_measurement_links_omex_file_id"),
        "spectrometer_measurement_links",
        ["omex_file_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_spectrometer_measurement_links_spectrometer_file_id"),
        "spectrometer_measurement_links",
        ["spectrometer_file_id"],
        unique=False,
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index(
        op.f("ix_spectrometer_measurement_links_spectrometer_file_id"),
        table_name="spectrometer_measurement_links",
    )
    op.drop_index(
        op.f("ix_spectrometer_measurement_links_omex_file_id"),
        table_name="spectrometer_measurement_links",
    )
    op.drop_table("spectrometer_measurement_links")
    op.create_index(
        op.f("ix_email_otp_records_user_purpose_used"),
        "email_otp_records",
        ["user_id", "purpose", "used"],
        unique=False,
    )
