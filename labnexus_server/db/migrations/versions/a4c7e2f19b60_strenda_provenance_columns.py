"""Store STRENDA provenance that EnzymeML has no field for.

Adds nullable text columns for the material- and procedure-provenance items of
the STRENDA Guidelines that neither EnzymeML v1 nor v2 can represent:

* ``eml_documents``: assay method, method of data analysis, instrument
  calibration;
* ``eml_species``: gene names (proteins), preparation and purification
  (proteins), purity (every species kind).

The values are a LabNexus extension: they surface in the projected document
under the ``strenda`` key and are stripped from every export. Existing rows
are unaffected (all columns default to NULL).

Revision ID: a4c7e2f19b60
Revises: 3b8e5d1f7c20
Create Date: 2026-11-12 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "a4c7e2f19b60"
down_revision: str | Sequence[str] | None = "3b8e5d1f7c20"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_DOCUMENT_COLUMNS = (
    "strenda_assay_method",
    "strenda_analysis_method",
    "strenda_instrument_calibration",
)
_SPECIES_TEXT_COLUMNS = ("strenda_preparation", "strenda_purity")


def upgrade() -> None:
    for name in _DOCUMENT_COLUMNS:
        op.add_column("eml_documents", sa.Column(name, sa.Text(), nullable=True))
    op.add_column(
        "eml_species",
        sa.Column(
            "strenda_gene_names",
            postgresql.ARRAY(sa.String()),
            nullable=True,
        ),
    )
    for name in _SPECIES_TEXT_COLUMNS:
        op.add_column("eml_species", sa.Column(name, sa.Text(), nullable=True))


def downgrade() -> None:
    for name in reversed(_SPECIES_TEXT_COLUMNS):
        op.drop_column("eml_species", name)
    op.drop_column("eml_species", "strenda_gene_names")
    for name in reversed(_DOCUMENT_COLUMNS):
        op.drop_column("eml_documents", name)
