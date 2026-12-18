"""Add MFA support: TOTP fields on user, email_otp_records table

Revision ID: a4e9c2f1d8b7
Revises: d8f3a1b92c47
Create Date: 2026-06-19 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "a4e9c2f1d8b7"
down_revision: str | Sequence[str] | None = "d8f3a1b92c47"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add TOTP / email-OTP MFA columns and supporting table.

    All operations use IF NOT EXISTS / exception handling so the migration is
    idempotent — safe to run even after create_all() has partially created
    objects on a first app startup before this migration was applied.

    Note: asyncpg's extended query protocol cannot parse/prepare
    CREATE TYPE IF NOT EXISTS (syntax error), so we use a PL/pgSQL DO block
    with exception handling as the portable workaround.
    """
    # Use a DO block because asyncpg cannot PREPARE 'CREATE TYPE IF NOT EXISTS'
    # (PostgreSQL extended-protocol parse limitation specific to that statement).
    op.execute(
        sa.text("""
DO $$
BEGIN
    CREATE TYPE otppurpose AS ENUM
        ('login', 'mfa_challenge', 'mfa_setup', 'mfa_disable');
EXCEPTION WHEN duplicate_object THEN NULL;
END;
$$""")
    )

    op.add_column(
        "user",
        sa.Column("totp_secret", sa.String(64), nullable=True),
        if_not_exists=True,
    )
    op.add_column(
        "user",
        sa.Column(
            "totp_enabled",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
        if_not_exists=True,
    )
    op.add_column(
        "user",
        sa.Column("totp_backup_codes", sa.JSON(), nullable=True),
        if_not_exists=True,
    )
    op.add_column(
        "user",
        sa.Column(
            "email_otp_enabled",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
        if_not_exists=True,
    )

    # create_type=False: the type is guaranteed to exist after the DO block above.
    op.create_table(
        "email_otp_records",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("code_hash", sa.String(64), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column(
            "purpose",
            # Must use postgresql.ENUM (not sa.Enum) so that create_type=False
            # is actually respected — sa.Enum silently ignores the parameter.
            postgresql.ENUM(
                "login",
                "mfa_challenge",
                "mfa_setup",
                "mfa_disable",
                name="otppurpose",
                create_type=False,
            ),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        if_not_exists=True,
    )
    op.create_index(
        "ix_email_otp_records_user_id",
        "email_otp_records",
        ["user_id"],
        if_not_exists=True,
    )
    op.create_index(
        "ix_email_otp_records_user_purpose_used",
        "email_otp_records",
        ["user_id", "purpose", "used"],
        if_not_exists=True,
    )


def downgrade() -> None:
    """Remove MFA columns and table."""
    op.drop_index("ix_email_otp_records_user_purpose_used", "email_otp_records")
    op.drop_index("ix_email_otp_records_user_id", "email_otp_records")
    op.drop_table("email_otp_records")
    op.execute(sa.text("DROP TYPE IF EXISTS otppurpose"))
    op.drop_column("user", "email_otp_enabled")
    op.drop_column("user", "totp_backup_codes")
    op.drop_column("user", "totp_enabled")
    op.drop_column("user", "totp_secret")
