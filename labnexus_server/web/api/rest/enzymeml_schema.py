"""DTOs for the granular EnzymeML CRUD endpoints.

Every entity DTO sets ``extra="allow"``. That is deliberate rather than lax:
v1 documents carry fields v2 dropped (and vice versa), and the relational layer
round-trips unmodelled keys through each row's ``extra`` column. Rejecting
unknown fields here would silently amputate exactly the data that mapping goes
out of its way to preserve. The fields that *are* declared get real validation —
types, bounds, and required-ness.
"""

from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

# Identifiers are referenced across the document by string key, so they must be
# non-empty and free of whitespace that would break reference matching.
EmlId = Annotated[str, Field(min_length=1, max_length=100, pattern=r"^\S+$")]


class _Entity(BaseModel):
    model_config = ConfigDict(extra="allow", populate_by_name=True)


class BaseUnitDTO(_Entity):
    kind: str
    exponent: int = 1
    multiplier: float | None = None
    scale: float | None = None


class UnitDefinitionDTO(_Entity):
    id: str | None = None
    name: str | None = None
    base_units: list[BaseUnitDTO] = Field(default_factory=list)


# A unit arrives either as a display string or a full v2 UnitDefinition.
UnitField = UnitDefinitionDTO | str | None


class CreatorDTO(_Entity):
    id: str | None = None
    given_name: str | None = None
    family_name: str | None = None
    mail: str | None = None


class VesselDTO(_Entity):
    id: EmlId
    name: str | None = None
    volume: float | None = Field(default=None, ge=0)
    unit: UnitField = None
    constant: bool | None = None


class _SpeciesBase(_Entity):
    id: EmlId
    name: str | None = None
    constant: bool | None = None
    vessel_id: str | None = None


class ProteinDTO(_SpeciesBase):
    sequence: str | None = None
    ecnumber: str | None = None
    organism: str | None = None
    organism_tax_id: str | None = None
    references: list[str] = Field(default_factory=list)


class SmallMoleculeDTO(_SpeciesBase):
    canonical_smiles: str | None = None
    inchi: str | None = None
    inchikey: str | None = None
    synonymous_names: list[str] = Field(default_factory=list)
    references: list[str] = Field(default_factory=list)


class ReactantDTO(_SpeciesBase):
    """v1-only species kind; v2 documents use :class:`SmallMoleculeDTO`."""

    smiles: str | None = None
    inchi: str | None = None
    chebi_id: str | None = None
    init_conc: float | None = None
    unit: UnitField = None


class ComplexDTO(_SpeciesBase):
    participants: list[str] = Field(default_factory=list)


class ReactionElementDTO(_Entity):
    species_id: EmlId
    stoichiometry: float | None = None


class ModifierElementDTO(_Entity):
    species_id: EmlId
    role: str | None = None


class VariableDTO(_Entity):
    id: str | None = None
    name: str | None = None
    symbol: str | None = None


class EquationDTO(_Entity):
    species_id: EmlId
    equation: str | None = None
    equation_type: (
        Literal["assignment", "initialAssignment", "ode", "rateLaw"] | None
    ) = None
    variables: list[VariableDTO] = Field(default_factory=list)


class ReactionDTO(_Entity):
    id: EmlId
    name: str | None = None
    reversible: bool | None = None
    kinetic_law: EquationDTO | None = None
    reactants: list[ReactionElementDTO] = Field(default_factory=list)
    products: list[ReactionElementDTO] = Field(default_factory=list)
    modifiers: list[ModifierElementDTO] = Field(default_factory=list)


class ParameterDTO(_Entity):
    id: EmlId
    name: str | None = None
    symbol: str | None = None
    value: float | None = None
    unit: UnitField = None
    initial_value: float | None = None
    upper_bound: float | None = None
    lower_bound: float | None = None
    fit: bool | None = None
    stderr: float | None = Field(default=None, ge=0)
    constant: bool | None = None

    @field_validator("upper_bound")
    @classmethod
    def _bounds_ordered(cls, upper: float | None, info: Any) -> float | None:
        lower = info.data.get("lower_bound")
        if upper is not None and lower is not None and upper < lower:
            raise ValueError("upper_bound must be greater than or equal to lower_bound")
        return upper


class MeasurementDataDTO(_Entity):
    species_id: EmlId
    prepared: float | None = None
    initial: float | None = None
    data_unit: UnitField = None
    time_unit: UnitField = None
    data: list[float] = Field(default_factory=list)
    time: list[float] = Field(default_factory=list)
    data_type: str | None = None
    is_simulated: bool | None = None

    @field_validator("time")
    @classmethod
    def _series_aligned(cls, time: list[float], info: Any) -> list[float]:
        data = info.data.get("data")
        # A measurement is (time, value) pairs; mismatched lengths would silently
        # misalign every point downstream, so reject rather than truncate.
        if data and time and len(data) != len(time):
            raise ValueError(
                f"data and time must have the same length (got {len(data)} and "
                f"{len(time)})"
            )
        return time


class MeasurementDTO(_Entity):
    id: EmlId
    name: str | None = None
    group_id: str | None = None
    ph: float | None = Field(default=None, ge=0, le=14)
    temperature: float | None = None
    temperature_unit: UnitField = None
    species_data: list[MeasurementDataDTO] = Field(default_factory=list)


# Entity type -> DTO used to validate an incoming payload. Keys match
# ``labnexus_server.db.enzymeml_mapping.ENTITY_SPECS``.
ENTITY_DTOS: dict[str, type[_Entity]] = {
    "creator": CreatorDTO,
    "vessel": VesselDTO,
    "protein": ProteinDTO,
    "small_molecule": SmallMoleculeDTO,
    "reactant": ReactantDTO,
    "complex": ComplexDTO,
    "reaction": ReactionDTO,
    "equation": EquationDTO,
    "parameter": ParameterDTO,
    "measurement": MeasurementDTO,
    "measurement_data": MeasurementDataDTO,
}


# ── responses ───────────────────────────────────────────────────────────────


class DocumentResponse(BaseModel):
    file_id: str
    revision: int
    source_version: str
    document: dict[str, Any]


class StrendaDocumentProvenance(BaseModel):
    """STRENDA provenance with no EnzymeML field (LabNexus extension).

    Stored in LabNexus and shown in the editor, but stripped from every export
    because neither EnzymeML version can represent it.
    """

    model_config = ConfigDict(extra="forbid")

    assay_method: str | None = Field(default=None, max_length=20000)
    analysis_method: str | None = Field(default=None, max_length=20000)
    instrument_calibration: str | None = Field(default=None, max_length=20000)


# Root-level document metadata, editable through PATCH /enzymeml/{id}/document.
# `modified` is deliberately absent: the server stamps it on every mutation.
# `references` is the v2 field (publications, databases, arbitrary web links
# — LabNexus also records linked plate-reader data files there); `pubmedid`,
# `doi` and `url` are the v1 root fields and are preserved for v1 documents.
class DocumentMetadataPatch(BaseModel):
    """Root-level document fields a client may change; unknown keys are rejected."""

    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, max_length=500)
    version: str | None = Field(default=None, max_length=50)
    description: str | None = None
    created: str | None = Field(default=None, max_length=100)
    pubmedid: str | None = Field(default=None, max_length=200)
    doi: str | None = Field(default=None, max_length=200)
    url: str | None = Field(default=None, max_length=500)
    references: list[str] | None = None
    # Replaces the whole object; null clears every field.
    strenda: StrendaDocumentProvenance | None = None

    @field_validator("name")
    @classmethod
    def _name_not_blank(cls, value: str | None) -> str | None:
        """A name may be cleared with null but never set to whitespace."""
        if value is not None and not value.strip():
            raise ValueError("Document name cannot be blank.")
        return value.strip() if value is not None else None

    @field_validator("references")
    @classmethod
    def _references_clean(cls, value: list[str] | None) -> list[str] | None:
        """Trim, drop blanks and duplicates, and cap the length of each entry."""
        if value is None:
            return None
        cleaned: list[str] = []
        for raw in value:
            if not isinstance(raw, str):
                raise ValueError("References must be strings.")
            ref = raw.strip()
            if not ref:
                raise ValueError("References cannot be blank.")
            if len(ref) > 2000:
                raise ValueError("A reference cannot exceed 2000 characters.")
            if ref not in cleaned:
                cleaned.append(ref)
        return cleaned


class DocumentMetadataResponse(BaseModel):
    """The document's root metadata after an update, with the new revision."""

    file_id: str
    revision: int
    source_version: str
    metadata: dict[str, Any]


class RevisionResponse(BaseModel):
    file_id: str
    revision: int


class EntityListResponse(BaseModel):
    entity_type: str
    revision: int
    entities: list[dict[str, Any]]


class EntityResponse(BaseModel):
    entity_type: str
    entity_id: str | None = None
    revision: int
    entity: dict[str, Any] | None = None


class ChangeEntryResponse(BaseModel):
    id: str
    revision: int
    seq: int
    operation: str
    entity_type: str
    entity_id: str | None = None
    parent_id: str | None = None
    summary: str | None = None
    user_id: str | None = None
    user_label: str | None = None
    reverts_revision: int | None = None
    created_at: str


class ChangeLogResponse(BaseModel):
    file_id: str
    revision: int
    # False when the newest revision is the import itself: there is nothing
    # to revert, and the UI should not offer to.
    can_undo: bool = False
    total: int
    entries: list[ChangeEntryResponse]


class BatchOperation(BaseModel):
    """One entity operation inside a batch (see ``BatchRequest``)."""

    op: Literal["create", "update", "delete"]
    # An entity type, or "document" for a root-metadata patch.
    entity_type: str
    entity_id: str | None = None
    parent_id: str | None = None
    payload: dict[str, Any] | None = None


class BatchRequest(BaseModel):
    """Several operations applied atomically as one revision.

    The canvas diffs an edit into entity operations; sending them together
    means one round trip, one broadcast and — because they share a revision —
    one history entry that ``undo`` reverts as a whole.
    """

    operations: list[BatchOperation] = Field(min_length=1, max_length=100)


class BatchResponse(BaseModel):
    file_id: str
    revision: int
    # The server-stamped modification time, so the client can mirror it.
    modified: str | None = None
    applied: int


class RestoreResponse(BaseModel):
    file_id: str
    revision: int
    restored_to: int
    document: dict[str, Any]
