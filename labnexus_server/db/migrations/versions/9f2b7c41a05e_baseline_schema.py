"""baseline: the schema that predates the alembic chain

Revision ID: 9f2b7c41a05e
Revises:
Create Date: 2026-08-23 00:00:00.000000

Every migration after this one assumed these tables already existed, because the
schema was originally provisioned by ``meta.create_all()`` at app startup rather
than by Alembic. That made ``alembic upgrade head`` unusable on an empty
database -- the first migration to touch ``containers``/``user``/``workspaces``
failed with UndefinedTable. This revision supplies that missing starting point.

It is a *historical* snapshot, not the current schema: it deliberately includes
``user.role`` (dropped later by ``b7a91c3d5e02``) and omits the MFA columns
(added later by ``a4e9c2f1d8b7``) and the indexes created by ``f1e348bc1b6d``,
so the rest of the chain replays onto it exactly as it did originally.

Databases provisioned by the old ``create_all()`` path already have these
tables; for them this revision is a no-op (see the guard in ``upgrade``).
"""

from collections.abc import Sequence

import fastapi_users_db_sqlalchemy
import sqlalchemy as sa
from alembic import op
from sqlalchemy import String, Uuid
from sqlalchemy.dialects import postgresql

revision: str = "9f2b7c41a05e"
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _already_provisioned() -> bool:
    """Return True when this database predates the Alembic chain.

    ``create_all()`` provisioned the whole schema atomically, so the presence of
    ``user`` is a reliable proxy for "all baseline tables are already here".
    """
    return sa.inspect(op.get_bind()).has_table("user")


def upgrade() -> None:
    """Create the pre-Alembic schema, unless create_all() already did."""
    if _already_provisioned():
        return

    op.create_table(
        "dummy_model",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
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
        "user",
        sa.Column("display_name", sa.String(length=255), nullable=True),
        sa.Column("organization", sa.String(length=255), nullable=True),
        sa.Column("id", fastapi_users_db_sqlalchemy.generics.GUID(), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column("hashed_password", sa.String(length=1024), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("is_superuser", sa.Boolean(), nullable=False),
        sa.Column("is_verified", sa.Boolean(), nullable=False),
        sa.Column("role", sa.String(length=50), nullable=True),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_user_email"), "user", ["email"], unique=True)
    op.create_table(
        "captcha_verification",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "user_id", fastapi_users_db_sqlalchemy.generics.GUID(), nullable=False
        ),
        sa.Column("last_verified_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_ip", sa.String(length=45), nullable=False),
        sa.Column("last_country", sa.String(length=2), nullable=True),
        sa.Column("request_count", sa.Integer(), nullable=False),
        sa.Column("window_start", sa.DateTime(timezone=True), nullable=False),
        sa.Column("requires_reverification", sa.Boolean(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_captcha_verification_user_id"),
        "captcha_verification",
        ["user_id"],
        unique=True,
    )
    op.create_table(
        "oauth_account",
        sa.Column("access_token", sa.String(length=2048), nullable=False),
        sa.Column("expires_at", sa.BigInteger(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("id", fastapi_users_db_sqlalchemy.generics.GUID(), nullable=False),
        sa.Column(
            "user_id", fastapi_users_db_sqlalchemy.generics.GUID(), nullable=False
        ),
        sa.Column("oauth_name", sa.String(length=100), nullable=False),
        sa.Column("refresh_token", sa.String(length=1024), nullable=True),
        sa.Column("account_id", sa.String(length=320), nullable=False),
        sa.Column("account_email", sa.String(length=320), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="cascade"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_oauth_account_account_id"),
        "oauth_account",
        ["account_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_oauth_account_oauth_name"),
        "oauth_account",
        ["oauth_name"],
        unique=False,
    )
    op.create_table(
        "workspaces",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("last_updated", sa.String(length=200), nullable=True),
        sa.Column("name", sa.String(length=200), nullable=True),
        sa.Column(
            "user_id", fastapi_users_db_sqlalchemy.generics.GUID(), nullable=False
        ),
        sa.Column("user_view_access", postgresql.ARRAY(Uuid()), nullable=True),
        sa.Column("user_view_emails", postgresql.ARRAY(String()), nullable=True),
        sa.Column("user_edit_access", postgresql.ARRAY(Uuid()), nullable=True),
        sa.Column("user_edit_emails", postgresql.ARRAY(String()), nullable=True),
        sa.Column("access_token_view", postgresql.ARRAY(String()), nullable=True),
        sa.Column("token_view_emails", postgresql.ARRAY(String()), nullable=True),
        sa.Column("access_token_edit", postgresql.ARRAY(String()), nullable=True),
        sa.Column("token_edit_emails", postgresql.ARRAY(String()), nullable=True),
        sa.Column("token_created_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("token_expiration", sa.DateTime(timezone=True), nullable=True),
        sa.Column("workspace_updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["user.id"],
        ),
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
        sa.ForeignKeyConstraint(
            ["workspace_id"],
            ["workspaces.id"],
        ),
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
        sa.ForeignKeyConstraint(
            ["workspace_id"],
            ["workspaces.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_table(
        "workspace_share_tokens",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("recipient_email", sa.String(length=320), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("salt", sa.String(length=32), nullable=False),
        sa.Column("permission_level", sa.String(length=10), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["workspace_id"], ["workspaces.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_workspace_share_tokens_recipient_email"),
        "workspace_share_tokens",
        ["recipient_email"],
        unique=False,
    )
    op.create_index(
        op.f("ix_workspace_share_tokens_token_hash"),
        "workspace_share_tokens",
        ["token_hash"],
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
        sa.ForeignKeyConstraint(
            ["measurement_id"],
            ["measurement_time_series.id"],
        ),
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
        sa.ForeignKeyConstraint(
            ["change_id"],
            ["change_log.id"],
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id"],
            ["workspaces.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_table(
        "file_data_store",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("uploaded_date", sa.String(length=200), nullable=False),
        sa.Column("last_modified", sa.String(length=200), nullable=False),
        sa.Column("file_name", sa.String(length=200), nullable=False),
        sa.Column("spec_type", sa.String(length=200), nullable=True),
        sa.Column("file_type", sa.String(length=50), nullable=False),
        sa.Column("file_size", sa.Float(), nullable=False),
        sa.Column(
            "user_id", fastapi_users_db_sqlalchemy.generics.GUID(), nullable=False
        ),
        sa.Column("xml_string", sa.String(), nullable=True),
        sa.Column("json_string", sa.String(), nullable=True),
        sa.Column("file_content", sa.LargeBinary(), nullable=True),
        sa.Column("original_state", sa.String(), nullable=True),
        sa.Column("annotation_state", sa.String(), nullable=True),
        sa.Column("updated_annotation_state", sa.String(), nullable=True),
        sa.Column("time_series_id", sa.Integer(), nullable=True),
        sa.Column("workspace_id", sa.Uuid(), nullable=True),
        sa.Column("parent_state_file_id", sa.Integer(), nullable=True),
        sa.ForeignKeyConstraint(
            ["time_series_id"],
            ["measurement_time_series.id"],
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["user.id"],
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id"], ["workspaces.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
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
        sa.ForeignKeyConstraint(
            ["container_id"],
            ["containers.id"],
        ),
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
        sa.ForeignKeyConstraint(
            ["vessel_ids"],
            ["vessels.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )


def downgrade() -> None:
    """Drop the baseline schema."""
    # Legacy table, not in the ORM; earlier downgrades re-create it and it
    # carries an FK to "user", which would block the drops below.
    op.drop_table("page_cache", if_exists=True)
    op.drop_table("compounds")
    op.drop_table("vessels")
    op.drop_table("file_data_store")
    op.drop_table("containers")
    op.drop_table("concentration_time_series")
    op.drop_table("workspace_share_tokens")
    op.drop_table("measurement_time_series")
    op.drop_table("change_log")
    op.drop_table("workspaces")
    op.drop_table("oauth_account")
    op.drop_table("captcha_verification")
    op.drop_table("user")
    op.drop_table("labware_store")
    op.drop_table("enzyme_markup_metadata")
    op.drop_table("dummy_model")
