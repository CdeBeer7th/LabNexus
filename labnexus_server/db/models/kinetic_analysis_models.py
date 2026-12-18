"""Stored kinetic analyses: rate tables, fits, comparisons, profiles.

An analysis is a *derived* artefact of an EnzymeML document -- an initial-rate
table computed with a stated window rule, a set of candidate rate-law fits, a
likelihood profile -- kept so that the numbers a thesis or paper reports can be
traced back to the exact options and document revision that produced them.

These rows are deliberately **not** part of the EnzymeML document. EnzymeML v2
has no field for an initial-rate table, a model comparison or a profile, and
squeezing them into ``parameters[]`` or a namespaced extension would put
LabNexus-only structure into every export. What *does* have an EnzymeML home
goes there instead: per-well initial concentrations, ``group_id``, fitted
parameter values and standard errors, simulated series (``is_simulated``).
"""

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import DateTime, ForeignKey, Index, Integer, String
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from labnexus_server.db.base import Base


def _now() -> datetime:
    return datetime.now(UTC)


class KineticAnalysisModel(Base):
    """One stored analysis of one document."""

    __tablename__ = "kinetic_analyses"
    __table_args__ = (Index("ix_kinetic_analyses_file_kind", "file_id", "kind"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    file_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("file_data_store.id", ondelete="CASCADE"), index=True
    )
    # layout | initial_rates | rate_fit | model_comparison | profile |
    # simulation | transform | progress_fit
    kind: Mapped[str] = mapped_column(String(32))
    label: Mapped[str | None] = mapped_column(String(200), nullable=True)
    # The request options, verbatim, so the analysis can be re-run.
    parameters: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    result: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    # Document revision the analysis read; a later edit makes it stale.
    document_revision: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Another analysis this one was computed from (a fit from a rate table).
    source_analysis_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("kinetic_analyses.id", ondelete="SET NULL"), nullable=True
    )
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
