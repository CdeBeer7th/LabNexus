"""Drop the dormant first-generation experimental schema.

Removes the tables behind the deleted ``db/models/experimental_models.py``
(``change_log``, ``labware_store``, ``containers``, ``vessels``, ``compounds``,
``measurement_time_series``, ``concentration_time_series``,
``enzyme_markup_metadata``) and the ``file_data_store.time_series_id`` FK that
pointed into them. No code path ever read or wrote these tables; EnzymeML
documents live in the ``eml_*`` tables. Not to be confused with
``eml_change_log``, which is live.

The downgrade recreates them empty, exactly as the baseline (plus the indexes
added in ``f1e348bc1b6d``) left them; any rows are not restored.

Revision ID: 3b8e5d1f7c20
Revises: e7c2d4a91f30
Create Date: 2026-11-09 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "3b8e5d1f7c20"
down_revision: str | Sequence[str] | None = "e7c2d4a91f30"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Drop the experimental tables and the FK column into them."""
    # Dropping the column drops its FK constraint with it.
    op.drop_column("file_data_store", "time_series_id")
    # Children before parents.
    op.drop_table("compounds")
    op.drop_table("vessels")
    op.drop_table("containers")
    op.drop_table("change_log")
    op.drop_table("concentration_time_series")
    op.drop_table("measurement_time_series")
    op.drop_table("labware_store")
    op.drop_table("enzyme_markup_metadata")


def downgrade() -> None:
    """Recreate the experimental tables (empty) and the FK column."""
    op.create_table(
        "enzyme_markup_metadata",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("collaborators", sa.String(length=200), nullable=False),
        sa.Column("description", sa.String(length=200), nullable=False),
        sa.Column("version", sa.String(length=200), nullable=False),
        sa.Column("history", sa.String(length=200), nullable=False),
        sa.Column("comments", sa.String(length=200), nullable=False),
        sa.Column("enzyme", sa.String(length=200), nullable=False),
        sa.Column("experimentals", sa.String(length=200), nullable=False),
        sa.Column("measurements", sa.String(length=200), nullable=False),
        sa.Column("kinetic_model", sa.String(length=200), nullable=False),
        sa.Column("units", sa.String(length=200), nullable=False),
        sa.Column("references", sa.String(length=200), nullable=False),
        sa.Column("document", sa.JSON(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_table(
        "labware_store",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=True),
        sa.Column("api_name", sa.String(length=200), nullable=True),
        sa.Column("source_url", sa.String(length=200), nullable=True),
        sa.Column("accessed", sa.String(length=200), nullable=True),
        sa.Column("well_count", sa.Integer(), nullable=True),
        sa.Column("category", sa.String(length=200), nullable=True),
        sa.Column("max_volume", sa.String(length=200), nullable=True),
        sa.Column("well_shape", sa.String(length=200), nullable=True),
        sa.Column("length", sa.Float(), nullable=True),
        sa.Column("width", sa.Float(), nullable=True),
        sa.Column("height", sa.Float(), nullable=True),
        sa.Column("depth", sa.Float(), nullable=True),
        sa.Column("diameter", sa.Float(), nullable=True),
        sa.Column("x_size", sa.Float(), nullable=True),
        sa.Column("y_size", sa.Float(), nullable=True),
        sa.Column("x_offset", sa.Float(), nullable=True),
        sa.Column("y_offset", sa.Float(), nullable=True),
        sa.Column("x_spacing", sa.Float(), nullable=True),
        sa.Column("y_spacing", sa.Float(), nullable=True),
        sa.Column("manufacturer_catalog_number", sa.String(length=200), nullable=True),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_table(
        "measurement_time_series",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("measurement_date", sa.String(length=200), nullable=False),
        sa.Column("time", sa.Float(), nullable=False),
        sa.Column("time_unit", sa.String(length=200), nullable=False),
        sa.Column("measured_absorbance", sa.Float(), nullable=False),
        sa.Column("wavelength", sa.Float(), nullable=False),
        sa.Column("comment", sa.String(length=200), nullable=False),
        sa.Column("comment_time", sa.String(length=200), nullable=False),
        sa.Column("comment_user", sa.String(length=200), nullable=False),
        sa.Column("instrument_type", sa.String(length=200), nullable=False),
        sa.Column("instrument_name", sa.String(length=200), nullable=False),
        sa.Column("reaction", sa.String(length=200), nullable=False),
        sa.Column("adduct", sa.String(length=200), nullable=False),
        sa.Column("temperature", sa.Float(), nullable=False),
        sa.Column("ph", sa.Float(), nullable=False),
        sa.ForeignKeyConstraint(["workspace_id"], ["workspaces.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_measurement_time_series_workspace_id"),
        "measurement_time_series",
        ["workspace_id"],
        unique=False,
    )
    op.create_table(
        "concentration_time_series",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("time", sa.Float(), nullable=True),
        sa.Column("adduct", sa.String(length=200), nullable=True),
        sa.Column("adduct_concentration", sa.Float(), nullable=True),
        sa.Column("enzyme", sa.String(length=200), nullable=True),
        sa.Column("enzyme_concentration", sa.Float(), nullable=True),
        sa.Column("wavelength", sa.Float(), nullable=True),
        sa.Column("pathlength", sa.Float(), nullable=True),
        sa.Column("description", sa.String(length=200), nullable=True),
        sa.Column("reaction", sa.String(length=200), nullable=True),
        sa.Column("substrate", sa.String(length=200), nullable=True),
        sa.Column("temperature", sa.Float(), nullable=True),
        sa.Column("ph", sa.Float(), nullable=True),
        sa.Column("measurement_id", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(["measurement_id"], ["measurement_time_series.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_table(
        "change_log",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("time", sa.String(length=200), nullable=False),
        sa.Column("container_temperature", sa.Float(), nullable=False),
        sa.Column("container_temp_change", sa.Float(), nullable=False),
        sa.Column("vessel_temperature", sa.Float(), nullable=False),
        sa.Column("vessel_temp_change", sa.Float(), nullable=False),
        sa.Column("description", sa.String(length=200), nullable=False),
        sa.ForeignKeyConstraint(["workspace_id"], ["workspaces.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_table(
        "containers",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("is_labware", sa.Boolean(), nullable=False),
        sa.Column("description", sa.String(length=200), nullable=False),
        sa.Column("geometry", sa.String(length=200), nullable=False),
        sa.Column("maximum_volume", sa.Float(), nullable=False),
        sa.Column("current_volume", sa.Float(), nullable=False),
        sa.Column("change_id", sa.Uuid(), nullable=False),
        sa.Column("material", sa.String(length=200), nullable=False),
        sa.Column("current_temperature", sa.Float(), nullable=False),
        sa.ForeignKeyConstraint(["change_id"], ["change_log.id"]),
        sa.ForeignKeyConstraint(["workspace_id"], ["workspaces.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_containers_workspace_id"),
        "containers",
        ["workspace_id"],
        unique=False,
    )
    op.create_table(
        "vessels",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("container_id", sa.Uuid(), nullable=False),
        sa.Column("reaction", sa.String(length=200), nullable=False),
        sa.Column("enzyme", sa.String(length=200), nullable=False),
        sa.Column("substrate", sa.String(length=200), nullable=False),
        sa.Column("product", sa.String(length=200), nullable=False),
        sa.Column("current_temperature", sa.Float(), nullable=False),
        sa.Column("compound_name", sa.String(length=200), nullable=False),
        sa.Column("volume", sa.Float(), nullable=False),
        sa.ForeignKeyConstraint(["container_id"], ["containers.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_table(
        "compounds",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("phase", sa.String(length=200), nullable=False),
        sa.Column("vessel_ids", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("concentration", sa.Float(), nullable=True),
        sa.Column("mass", sa.Float(), nullable=True),
        sa.Column("volume", sa.Float(), nullable=True),
        sa.Column("molecular_formula", sa.String(length=200), nullable=True),
        sa.Column("density", sa.Float(), nullable=True),
        sa.Column("temperature", sa.Float(), nullable=True),
        sa.ForeignKeyConstraint(["vessel_ids"], ["vessels.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.add_column(
        "file_data_store",
        sa.Column("time_series_id", sa.Integer(), nullable=True),
    )
    op.create_foreign_key(
        "file_data_store_time_series_id_fkey",
        "file_data_store",
        "measurement_time_series",
        ["time_series_id"],
        ["id"],
    )
