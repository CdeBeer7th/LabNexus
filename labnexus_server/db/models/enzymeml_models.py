"""Relational decomposition of EnzymeML v1/v2 documents.

These tables replace the opaque ``updated_annotation_state`` JSON blob on
:class:`~labnexus_server.db.models.file_meta_models.FileDataStoreModel` as the
*source of truth* for document contents. The blob is retained on the file row
purely as a derived read cache (see ``EnzymeMLDocumentModel.revision``); it is
rewritten from these rows on every mutation so existing whole-document readers
(export, download, WebSocket broadcast) keep working unchanged.

Two modelling decisions worth stating up front, because they are deliberate:

* **Unit definitions are stored as JSONB value objects, not a table.** EnzymeML
  v2 embeds ``UnitDefinition`` inline at each use site — there is no top-level
  ``unit_definitions`` collection on ``EnzymeMLDocument`` to reference — so a
  unit table would add a join to nearly every read while buying no integrity
  that the embedded object doesn't already have.
* **Bulk numeric series are ``float8[]`` columns, not one row per point.** A
  measurement's ``data``/``time`` arrays are always read and written as a whole
  and are never queried element-wise. Storing a row per point would multiply
  row counts by ~10^3-10^4 per document and dominate every read.

Structure is normalised; bulk scalars are not.
"""

import uuid
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from labnexus_server.db.base import Base


def _utcnow() -> datetime:
    return datetime.now(UTC)


class EnzymeMLDocumentModel(Base):
    """Document-level metadata; the root every other table hangs off."""

    __tablename__ = "eml_documents"
    __table_args__ = (
        UniqueConstraint("file_id", name="uq_eml_documents_file_id"),
        Index("ix_eml_documents_workspace", "workspace_id"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    file_id: Mapped[UUID] = mapped_column(
        ForeignKey("file_data_store.id", ondelete="CASCADE"),
        index=True,
    )
    workspace_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE"),
        nullable=True,
    )

    # "v1" or "v2" — determines the shape the projection layer emits.
    source_version: Mapped[str] = mapped_column(String(8), default="v2")

    name: Mapped[str | None] = mapped_column(String(500))
    version: Mapped[str | None] = mapped_column(String(50))
    description: Mapped[str | None] = mapped_column(Text())
    created: Mapped[str | None] = mapped_column(String(100))
    modified: Mapped[str | None] = mapped_column(String(100))

    # v1-only document metadata, kept so v1 round-trips losslessly.
    pubmedid: Mapped[str | None] = mapped_column(String(200))
    doi: Mapped[str | None] = mapped_column(String(200))
    url: Mapped[str | None] = mapped_column(String(500))

    doc_references: Mapped[list[str] | None] = mapped_column(ARRAY(String))

    # STRENDA provenance that EnzymeML (v1 and v2) has no field for. Carried in
    # the projected JSON under the LabNexus-only ``strenda`` key and stripped
    # from every export, because no EnzymeML reader would understand it — see
    # ``enzymeml_mapping.strip_strenda_extension``.
    strenda_assay_method: Mapped[str | None] = mapped_column(Text())
    strenda_analysis_method: Mapped[str | None] = mapped_column(Text())
    strenda_instrument_calibration: Mapped[str | None] = mapped_column(Text())

    # Fields present in the source document that this schema does not model.
    # Preserved verbatim so projection is lossless even for unknown extensions.
    extra: Mapped[dict[str, Any] | None] = mapped_column(JSONB)

    # Monotonic revision counter, bumped on every mutation. Doubles as the
    # optimistic-concurrency token for granular writes and as the changelog key.
    revision: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow
    )

    creators: Mapped[list["EnzymeMLCreator"]] = relationship(
        back_populates="document",
        cascade="all, delete-orphan",
        order_by="EnzymeMLCreator.position",
    )
    vessels: Mapped[list["EnzymeMLVessel"]] = relationship(
        back_populates="document",
        cascade="all, delete-orphan",
        order_by="EnzymeMLVessel.position",
    )
    species: Mapped[list["EnzymeMLSpecies"]] = relationship(
        back_populates="document",
        cascade="all, delete-orphan",
        order_by="EnzymeMLSpecies.position",
    )
    reactions: Mapped[list["EnzymeMLReaction"]] = relationship(
        back_populates="document",
        cascade="all, delete-orphan",
        order_by="EnzymeMLReaction.position",
    )
    equations: Mapped[list["EnzymeMLEquation"]] = relationship(
        back_populates="document",
        cascade="all, delete-orphan",
        order_by="EnzymeMLEquation.position",
    )
    parameters: Mapped[list["EnzymeMLParameter"]] = relationship(
        back_populates="document",
        cascade="all, delete-orphan",
        order_by="EnzymeMLParameter.position",
    )
    measurements: Mapped[list["EnzymeMLMeasurement"]] = relationship(
        back_populates="document",
        cascade="all, delete-orphan",
        order_by="EnzymeMLMeasurement.position",
    )


class EnzymeMLCreator(Base):
    """Document author. v1 calls these ``author``; v2 ``creators``."""

    __tablename__ = "eml_creators"
    __table_args__ = (
        UniqueConstraint(
            "document_id",
            "eml_id",
            name="uq_eml_creators_doc_eml_id",
            deferrable=True,
            initially="DEFERRED",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    document_id: Mapped[UUID] = mapped_column(
        ForeignKey("eml_documents.id", ondelete="CASCADE"), index=True
    )
    # Natural key as it appears in the document ("a0", "creator_1", ...).
    eml_id: Mapped[str] = mapped_column(String(100))
    position: Mapped[int] = mapped_column(Integer, default=0)

    given_name: Mapped[str | None] = mapped_column(String(200))
    family_name: Mapped[str | None] = mapped_column(String(200))
    mail: Mapped[str | None] = mapped_column(String(320))
    # v1 extras
    anonymity: Mapped[bool | None] = mapped_column(Boolean)
    uri: Mapped[list[str] | None] = mapped_column(ARRAY(String))
    extra: Mapped[dict[str, Any] | None] = mapped_column(JSONB)

    document: Mapped["EnzymeMLDocumentModel"] = relationship(back_populates="creators")


class EnzymeMLVessel(Base):
    __tablename__ = "eml_vessels"
    __table_args__ = (
        UniqueConstraint(
            "document_id",
            "eml_id",
            name="uq_eml_vessels_doc_eml_id",
            deferrable=True,
            initially="DEFERRED",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    document_id: Mapped[UUID] = mapped_column(
        ForeignKey("eml_documents.id", ondelete="CASCADE"), index=True
    )
    eml_id: Mapped[str] = mapped_column(String(100))
    position: Mapped[int] = mapped_column(Integer, default=0)

    name: Mapped[str | None] = mapped_column(String(500))
    volume: Mapped[float | None] = mapped_column(Float)
    # Display/serialisation form of the unit ("ml", "mmole / l", ...).
    unit_name: Mapped[str | None] = mapped_column(String(200))
    # Lossless v2 UnitDefinition (id/name/base_units) as a value object.
    unit_def: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    constant: Mapped[bool | None] = mapped_column(Boolean)

    meta_id: Mapped[str | None] = mapped_column(String(100))
    uri: Mapped[str | None] = mapped_column(String(500))
    creator_id: Mapped[str | None] = mapped_column(String(100))
    extra: Mapped[dict[str, Any] | None] = mapped_column(JSONB)

    document: Mapped["EnzymeMLDocumentModel"] = relationship(back_populates="vessels")


class EnzymeMLSpecies(Base):
    """Proteins, small molecules/reactants and complexes in one table.

    Single-table inheritance keyed by ``species_type``. Measurements, reactions
    and equations all reference "a species" without caring which kind it is, so
    one table gives those references a single real foreign-key target instead of
    three nullable ones.
    """

    __tablename__ = "eml_species"
    __table_args__ = (
        UniqueConstraint(
            "document_id",
            "eml_id",
            name="uq_eml_species_doc_eml_id",
            deferrable=True,
            initially="DEFERRED",
        ),
        Index("ix_eml_species_doc_type", "document_id", "species_type"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    document_id: Mapped[UUID] = mapped_column(
        ForeignKey("eml_documents.id", ondelete="CASCADE"), index=True
    )
    eml_id: Mapped[str] = mapped_column(String(100))
    position: Mapped[int] = mapped_column(Integer, default=0)

    # "protein" | "small_molecule" | "reactant" | "complex"
    species_type: Mapped[str] = mapped_column(String(30))

    name: Mapped[str | None] = mapped_column(String(500))
    constant: Mapped[bool | None] = mapped_column(Boolean)
    vessel_id: Mapped[str | None] = mapped_column(String(100))

    # Protein-specific
    sequence: Mapped[str | None] = mapped_column(Text())
    ecnumber: Mapped[str | None] = mapped_column(String(100))
    organism: Mapped[str | None] = mapped_column(String(500))
    organism_tax_id: Mapped[str | None] = mapped_column(String(100))
    uniprotid: Mapped[str | None] = mapped_column(String(100))

    # Small molecule / reactant specific
    canonical_smiles: Mapped[str | None] = mapped_column(Text())
    inchi: Mapped[str | None] = mapped_column(Text())
    inchikey: Mapped[str | None] = mapped_column(String(200))
    chebi_id: Mapped[str | None] = mapped_column(String(100))
    synonymous_names: Mapped[list[str] | None] = mapped_column(ARRAY(String))

    # v1 extras shared across species kinds
    init_conc: Mapped[float | None] = mapped_column(Float)
    unit_name: Mapped[str | None] = mapped_column(String(200))
    unit_def: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    boundary: Mapped[bool | None] = mapped_column(Boolean)
    ontology: Mapped[str | None] = mapped_column(String(200))
    molecular_mass: Mapped[float | None] = mapped_column(Float)
    reaction_role: Mapped[str | None] = mapped_column(String(100))
    light_path_length: Mapped[float | None] = mapped_column(Float)
    extinction_coefficient: Mapped[float | None] = mapped_column(Float)

    meta_id: Mapped[str | None] = mapped_column(String(100))
    uri: Mapped[str | None] = mapped_column(String(500))
    creator_id: Mapped[str | None] = mapped_column(String(100))
    species_references: Mapped[list[str] | None] = mapped_column(ARRAY(String))

    # STRENDA provenance with no EnzymeML field (LabNexus extension, never
    # exported; see the matching columns on ``EnzymeMLDocumentModel``). Gene
    # names and preparation apply to proteins, purity to every species kind.
    strenda_gene_names: Mapped[list[str] | None] = mapped_column(ARRAY(String))
    strenda_preparation: Mapped[str | None] = mapped_column(Text())
    strenda_purity: Mapped[str | None] = mapped_column(Text())

    extra: Mapped[dict[str, Any] | None] = mapped_column(JSONB)

    document: Mapped["EnzymeMLDocumentModel"] = relationship(back_populates="species")
    participants: Mapped[list["EnzymeMLComplexParticipant"]] = relationship(
        back_populates="complex_species",
        cascade="all, delete-orphan",
        order_by="EnzymeMLComplexParticipant.position",
    )


class EnzymeMLComplexParticipant(Base):
    """Member species of a complex (``Complex.participants``)."""

    __tablename__ = "eml_complex_participants"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    complex_id: Mapped[UUID] = mapped_column(
        ForeignKey("eml_species.id", ondelete="CASCADE"), index=True
    )
    position: Mapped[int] = mapped_column(Integer, default=0)
    participant_eml_id: Mapped[str] = mapped_column(String(100))

    complex_species: Mapped["EnzymeMLSpecies"] = relationship(
        back_populates="participants"
    )


class EnzymeMLReaction(Base):
    __tablename__ = "eml_reactions"
    __table_args__ = (
        UniqueConstraint(
            "document_id",
            "eml_id",
            name="uq_eml_reactions_doc_eml_id",
            deferrable=True,
            initially="DEFERRED",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    document_id: Mapped[UUID] = mapped_column(
        ForeignKey("eml_documents.id", ondelete="CASCADE"), index=True
    )
    eml_id: Mapped[str] = mapped_column(String(100))
    position: Mapped[int] = mapped_column(Integer, default=0)

    name: Mapped[str | None] = mapped_column(String(500))
    reversible: Mapped[bool | None] = mapped_column(Boolean)

    # v1 carries reaction conditions; v2 moves these onto Measurement.
    temperature: Mapped[float | None] = mapped_column(Float)
    temperature_unit: Mapped[str | None] = mapped_column(String(200))
    ph: Mapped[float | None] = mapped_column(Float)
    ontology: Mapped[str | None] = mapped_column(String(200))
    meta_id: Mapped[str | None] = mapped_column(String(100))
    uri: Mapped[str | None] = mapped_column(String(500))
    creator_id: Mapped[str | None] = mapped_column(String(100))
    extra: Mapped[dict[str, Any] | None] = mapped_column(JSONB)

    document: Mapped["EnzymeMLDocumentModel"] = relationship(back_populates="reactions")
    elements: Mapped[list["EnzymeMLReactionElement"]] = relationship(
        back_populates="reaction",
        cascade="all, delete-orphan",
        order_by="EnzymeMLReactionElement.position",
    )
    kinetic_law: Mapped["EnzymeMLEquation | None"] = relationship(
        back_populates="reaction",
        cascade="all, delete-orphan",
        uselist=False,
    )
    # v1 scopes kinetic parameters to the reaction's model; v2 hoists them to
    # the document. Both land in `eml_parameters`, distinguished by reaction_id.
    parameters: Mapped[list["EnzymeMLParameter"]] = relationship(
        back_populates="reaction",
        cascade="all, delete-orphan",
        order_by="EnzymeMLParameter.position",
    )


class EnzymeMLReactionElement(Base):
    """A species' participation in a reaction.

    Reactants, products and modifiers share one table with a ``role``
    discriminator — they differ only in which list they serialise into, and
    keeping them together makes "every species used by this reaction" a single
    indexed scan.
    """

    __tablename__ = "eml_reaction_elements"
    __table_args__ = (Index("ix_eml_reaction_elements_role", "reaction_id", "role"),)

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    reaction_id: Mapped[UUID] = mapped_column(
        ForeignKey("eml_reactions.id", ondelete="CASCADE"), index=True
    )
    position: Mapped[int] = mapped_column(Integer, default=0)

    # "reactant" | "product" | "modifier"
    role: Mapped[str] = mapped_column(String(20))
    species_eml_id: Mapped[str] = mapped_column(String(100))
    stoichiometry: Mapped[float | None] = mapped_column(Float)
    constant: Mapped[bool | None] = mapped_column(Boolean)
    ontology: Mapped[str | None] = mapped_column(String(200))
    # v2 ModifierRole ("catalyst", "inhibitor", ...) when role == "modifier".
    modifier_role: Mapped[str | None] = mapped_column(String(50))

    reaction: Mapped["EnzymeMLReaction"] = relationship(back_populates="elements")


class EnzymeMLEquation(Base):
    """A v2 ``Equation`` or a v1 reaction ``KineticModel``.

    ``reaction_id`` is set only for kinetic laws attached to a reaction;
    document-level equations leave it null.
    """

    __tablename__ = "eml_equations"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    document_id: Mapped[UUID] = mapped_column(
        ForeignKey("eml_documents.id", ondelete="CASCADE"), index=True
    )
    reaction_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("eml_reactions.id", ondelete="CASCADE"), index=True, nullable=True
    )
    position: Mapped[int] = mapped_column(Integer, default=0)

    species_eml_id: Mapped[str | None] = mapped_column(String(100), index=True)
    equation: Mapped[str | None] = mapped_column(Text())
    # "assignment" | "initialAssignment" | "ode" | "rateLaw"
    equation_type: Mapped[str | None] = mapped_column(String(50))
    name: Mapped[str | None] = mapped_column(String(500))
    ontology: Mapped[str | None] = mapped_column(String(200))
    extra: Mapped[dict[str, Any] | None] = mapped_column(JSONB)

    document: Mapped["EnzymeMLDocumentModel"] = relationship(back_populates="equations")
    reaction: Mapped["EnzymeMLReaction | None"] = relationship(
        back_populates="kinetic_law"
    )
    variables: Mapped[list["EnzymeMLVariable"]] = relationship(
        back_populates="equation",
        cascade="all, delete-orphan",
        order_by="EnzymeMLVariable.position",
    )


class EnzymeMLVariable(Base):
    __tablename__ = "eml_variables"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    equation_id: Mapped[UUID] = mapped_column(
        ForeignKey("eml_equations.id", ondelete="CASCADE"), index=True
    )
    position: Mapped[int] = mapped_column(Integer, default=0)

    eml_id: Mapped[str | None] = mapped_column(String(100))
    name: Mapped[str | None] = mapped_column(String(500))
    symbol: Mapped[str | None] = mapped_column(String(200))

    equation: Mapped["EnzymeMLEquation"] = relationship(back_populates="variables")


class EnzymeMLParameter(Base):
    """Document-level v2 ``Parameter``, or a v1 reaction-scoped kinetic parameter."""

    __tablename__ = "eml_parameters"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    document_id: Mapped[UUID] = mapped_column(
        ForeignKey("eml_documents.id", ondelete="CASCADE"), index=True
    )
    reaction_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("eml_reactions.id", ondelete="CASCADE"), index=True, nullable=True
    )
    position: Mapped[int] = mapped_column(Integer, default=0)

    eml_id: Mapped[str | None] = mapped_column(String(100), index=True)
    name: Mapped[str | None] = mapped_column(String(500))
    symbol: Mapped[str | None] = mapped_column(String(200))
    value: Mapped[float | None] = mapped_column(Float)
    unit_name: Mapped[str | None] = mapped_column(String(200))
    unit_def: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    initial_value: Mapped[float | None] = mapped_column(Float)
    upper_bound: Mapped[float | None] = mapped_column(Float)
    lower_bound: Mapped[float | None] = mapped_column(Float)
    fit: Mapped[bool | None] = mapped_column(Boolean)
    stderr: Mapped[float | None] = mapped_column(Float)
    constant: Mapped[bool | None] = mapped_column(Boolean)
    is_global: Mapped[bool | None] = mapped_column(Boolean)
    ontology: Mapped[str | None] = mapped_column(String(200))
    extra: Mapped[dict[str, Any] | None] = mapped_column(JSONB)

    document: Mapped["EnzymeMLDocumentModel"] = relationship(
        back_populates="parameters"
    )
    reaction: Mapped["EnzymeMLReaction | None"] = relationship(
        back_populates="parameters"
    )


class EnzymeMLMeasurement(Base):
    __tablename__ = "eml_measurements"
    __table_args__ = (
        UniqueConstraint(
            "document_id",
            "eml_id",
            name="uq_eml_measurements_doc_eml_id",
            deferrable=True,
            initially="DEFERRED",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    document_id: Mapped[UUID] = mapped_column(
        ForeignKey("eml_documents.id", ondelete="CASCADE"), index=True
    )
    eml_id: Mapped[str] = mapped_column(String(100))
    position: Mapped[int] = mapped_column(Integer, default=0)

    name: Mapped[str | None] = mapped_column(String(500))
    group_id: Mapped[str | None] = mapped_column(String(100))
    ph: Mapped[float | None] = mapped_column(Float)
    temperature: Mapped[float | None] = mapped_column(Float)
    temperature_unit_name: Mapped[str | None] = mapped_column(String(200))
    temperature_unit_def: Mapped[dict[str, Any] | None] = mapped_column(JSONB)

    # v1 keeps a measurement-wide time vector alongside per-replicate series.
    global_time: Mapped[list[float] | None] = mapped_column(ARRAY(Float))
    global_time_unit: Mapped[str | None] = mapped_column(String(200))

    uri: Mapped[str | None] = mapped_column(String(500))
    creator_id: Mapped[str | None] = mapped_column(String(100))
    extra: Mapped[dict[str, Any] | None] = mapped_column(JSONB)

    document: Mapped["EnzymeMLDocumentModel"] = relationship(
        back_populates="measurements"
    )
    species_data: Mapped[list["EnzymeMLMeasurementData"]] = relationship(
        back_populates="measurement",
        cascade="all, delete-orphan",
        order_by="EnzymeMLMeasurementData.position",
    )


class EnzymeMLMeasurementData(Base):
    """Per-species data within a measurement.

    ``data``/``time`` are ``float8[]`` — see the module docstring for why the
    series are not split into per-point rows.
    """

    __tablename__ = "eml_measurement_data"
    __table_args__ = (
        Index("ix_eml_measurement_data_species", "measurement_id", "species_eml_id"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    measurement_id: Mapped[UUID] = mapped_column(
        ForeignKey("eml_measurements.id", ondelete="CASCADE"), index=True
    )
    position: Mapped[int] = mapped_column(Integer, default=0)

    species_eml_id: Mapped[str] = mapped_column(String(100))
    # v1 distinguishes protein vs reactant buckets in `species_dict`.
    species_bucket: Mapped[str | None] = mapped_column(String(20))

    prepared: Mapped[float | None] = mapped_column(Float)
    initial: Mapped[float | None] = mapped_column(Float)
    data_unit_name: Mapped[str | None] = mapped_column(String(200))
    data_unit_def: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    time_unit_name: Mapped[str | None] = mapped_column(String(200))
    time_unit_def: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    data_type: Mapped[str | None] = mapped_column(String(50))
    is_simulated: Mapped[bool | None] = mapped_column(Boolean)

    data: Mapped[list[float] | None] = mapped_column(ARRAY(Float))
    time: Mapped[list[float] | None] = mapped_column(ARRAY(Float))

    light_path_length: Mapped[float | None] = mapped_column(Float)
    extinction_coefficient: Mapped[float | None] = mapped_column(Float)
    extra: Mapped[dict[str, Any] | None] = mapped_column(JSONB)

    measurement: Mapped["EnzymeMLMeasurement"] = relationship(
        back_populates="species_data"
    )
    replicates: Mapped[list["EnzymeMLReplicate"]] = relationship(
        back_populates="measurement_data",
        cascade="all, delete-orphan",
        order_by="EnzymeMLReplicate.position",
    )


class EnzymeMLReplicate(Base):
    """v1 replicate series. v2 folds a single series onto MeasurementData."""

    __tablename__ = "eml_replicates"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    measurement_data_id: Mapped[UUID] = mapped_column(
        ForeignKey("eml_measurement_data.id", ondelete="CASCADE"), index=True
    )
    position: Mapped[int] = mapped_column(Integer, default=0)

    eml_id: Mapped[str | None] = mapped_column(String(100))
    species_eml_id: Mapped[str | None] = mapped_column(String(100))
    measurement_eml_id: Mapped[str | None] = mapped_column(String(100))
    data_type: Mapped[str | None] = mapped_column(String(50))
    data_unit_name: Mapped[str | None] = mapped_column(String(200))
    data_unit_def: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    time_unit_name: Mapped[str | None] = mapped_column(String(200))
    time_unit_def: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    is_calculated: Mapped[bool | None] = mapped_column(Boolean)
    uri: Mapped[str | None] = mapped_column(String(500))
    creator_id: Mapped[str | None] = mapped_column(String(100))

    data: Mapped[list[float] | None] = mapped_column(ARRAY(Float))
    time: Mapped[list[float] | None] = mapped_column(ARRAY(Float))
    extra: Mapped[dict[str, Any] | None] = mapped_column(JSONB)

    measurement_data: Mapped["EnzymeMLMeasurementData"] = relationship(
        back_populates="replicates"
    )


class EnzymeMLChangeLog(Base):
    """Append-only record of every mutation applied to a document.

    One row per logical change, carrying the affected entity's full ``before``
    and ``after`` state. That pair is what makes both features work off the same
    data: undo re-applies ``before`` for the newest revision, and restoring to
    revision *N* walks every row newer than *N* backwards doing the same.

    Rows are never mutated or deleted except by document cascade — a restore
    appends new entries rather than rewriting history.
    """

    __tablename__ = "eml_change_log"
    __table_args__ = (
        UniqueConstraint(
            "document_id", "revision", "seq", name="uq_eml_change_log_doc_rev_seq"
        ),
        Index("ix_eml_change_log_doc_rev", "document_id", "revision"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    document_id: Mapped[UUID] = mapped_column(
        ForeignKey("eml_documents.id", ondelete="CASCADE"), index=True
    )

    # Revision the document moved *to* when this change was applied.
    revision: Mapped[int] = mapped_column(Integer)
    # Order within a revision when one request changes several entities.
    seq: Mapped[int] = mapped_column(Integer, default=0)

    # "create" | "update" | "delete" | "replace" | "restore"
    operation: Mapped[str] = mapped_column(String(20))
    # "document" | "vessel" | "species" | "reaction" | "equation" |
    # "parameter" | "measurement" | "measurement_data" | ...
    entity_type: Mapped[str] = mapped_column(String(50))
    # Natural key of the affected entity within the document.
    entity_eml_id: Mapped[str | None] = mapped_column(String(100))
    # Parent natural key (e.g. measurement id for measurement_data).
    parent_eml_id: Mapped[str | None] = mapped_column(String(100))

    before: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    after: Mapped[dict[str, Any] | None] = mapped_column(JSONB)

    # Human-readable one-liner for the history UI.
    summary: Mapped[str | None] = mapped_column(String(500))

    user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("user.id", ondelete="SET NULL"), nullable=True, index=True
    )
    user_label: Mapped[str | None] = mapped_column(String(320))

    # Set when this entry was produced by undoing/restoring another revision.
    reverts_revision: Mapped[int | None] = mapped_column(Integer)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, index=True
    )
