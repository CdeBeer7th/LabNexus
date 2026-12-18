"""Bidirectional mapping between EnzymeML JSON documents and relational rows.

``ingest_document`` decomposes a whole document into
:mod:`labnexus_server.db.models.enzymeml_models` rows; ``project_document``
rebuilds the JSON document from them. The pair must round-trip: whatever shape a
document arrived in (v1 dict-keyed or v2 array-based) is the shape it projects
back to, driven by ``EnzymeMLDocumentModel.source_version``.

Fields this schema does not model are preserved verbatim in each row's ``extra``
JSONB column, so unknown or future spec additions survive a round trip instead
of being silently dropped.
"""

from typing import Any

from labnexus_server.db.models.enzymeml_models import (
    EnzymeMLComplexParticipant,
    EnzymeMLCreator,
    EnzymeMLDocumentModel,
    EnzymeMLEquation,
    EnzymeMLMeasurement,
    EnzymeMLMeasurementData,
    EnzymeMLParameter,
    EnzymeMLReaction,
    EnzymeMLReactionElement,
    EnzymeMLReplicate,
    EnzymeMLSpecies,
    EnzymeMLVariable,
    EnzymeMLVessel,
)

# ── shape detection ─────────────────────────────────────────────────────────

# A `version` string is not a reliable discriminator — the internal format
# carries version "2.0" even for v1-sourced documents. Array-shaped collections
# are the authoritative v2 signal (mirrors `detectEnzymeMLVersion` in the UI).
_V2_ARRAY_KEYS = ("vessels", "small_molecules", "proteins", "complexes")


def detect_version(state: dict[str, Any]) -> str:
    """Return ``"v1"`` or ``"v2"`` for a raw document dict."""
    for key in _V2_ARRAY_KEYS:
        if isinstance(state.get(key), list):
            return "v2"
    for key in ("vessel_dict", "protein_dict", "reactant_dict", "measurement_dict"):
        if isinstance(state.get(key), dict):
            return "v1"
    # Dict-shaped collections without the _dict suffix are still v1.
    for key in (*_V2_ARRAY_KEYS, "reactants", "measurements", "reactions"):
        if isinstance(state.get(key), dict):
            return "v1"
    return "v2"


# Canonical collection name -> the document keys it may appear under, in
# precedence order. Used both to read collections and to remember the spelling.
_COLLECTION_ALIASES: dict[str, tuple[str, ...]] = {
    "creators": ("author", "creators"),
    "vessels": ("vessel_dict", "vessels"),
    "proteins": ("protein_dict", "proteins"),
    "small_molecules": ("small_molecules",),
    "reactants": ("reactant_dict", "reactants"),
    "complexes": ("complex_dict", "complexes"),
    "reactions": ("reaction_dict", "reactions"),
    "measurements": ("measurement_dict", "measurements"),
}


def _pick(state: dict[str, Any], *keys: str) -> tuple[str | None, Any]:
    """Return the first present key and its value, for v1's aliased collections."""
    for key in keys:
        if key in state and state[key] is not None:
            return key, state[key]
    return None, None


# ── small helpers ───────────────────────────────────────────────────────────


def _text(value: Any) -> str | None:
    """Scalar root field as text; None stays None, numbers become their digits."""
    if value is None:
        return None
    if isinstance(value, bool):
        return str(value).lower()
    return str(value)


def _extra(src: dict[str, Any], modelled: set[str]) -> dict[str, Any] | None:
    """Keys present on ``src`` that this schema has no column for."""
    leftovers = {k: v for k, v in src.items() if k not in modelled}
    return leftovers or None


def _emit(base: dict[str, Any], extra: dict[str, Any] | None) -> dict[str, Any]:
    """Drop ``None`` values, then re-attach unmodelled keys."""
    out = {k: v for k, v in base.items() if v is not None}
    if extra:
        out.update(extra)
    return out


def _unit_pair(value: Any, unit_def: Any = None) -> tuple[str | None, Any]:
    """Split a unit field into (display name, lossless UnitDefinition dict).

    A unit arrives either as a plain string ("mmole / l") or as a v2
    ``UnitDefinition`` object; both forms are kept so projection can emit
    whichever the source document used.
    """
    if isinstance(value, dict):
        name = value.get("name") or value.get("id")
        return (str(name) if name is not None else None, value)
    name = str(value) if value is not None else None
    return name, unit_def if isinstance(unit_def, dict) else None


def _unit_out(name: str | None, unit_def: dict[str, Any] | None) -> Any:
    """Rebuild the original unit representation from the stored pair."""
    if unit_def is not None:
        return unit_def
    return name


def _floats(value: Any) -> list[float] | None:
    if not isinstance(value, list):
        return None
    out: list[float] = []
    for item in value:
        if isinstance(item, bool) or not isinstance(item, int | float):
            # Non-numeric points (nulls, strings) are not representable in a
            # float8[]; substitute NaN so index alignment with `time` survives.
            out.append(float("nan"))
        else:
            out.append(float(item))
    return out


def _strs(value: Any) -> list[str] | None:
    if not isinstance(value, list):
        return None
    return [str(v) for v in value]


def _num(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float | str):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


# ── STRENDA provenance extension ────────────────────────────────────────────
#
# The STRENDA Guidelines ask for the provenance of the materials and the
# procedure — how the enzyme was prepared and how pure it and the substrates
# were, how the assay was run, how the data were analysed and how the instrument
# was calibrated. Neither EnzymeML v1 nor v2 has a field for any of it (nor for
# a protein's gene names). LabNexus stores these values in dedicated columns and
# carries them in the projected JSON under one namespaced key, so the editor can
# round-trip them like any other field:
#
#   document root  {"strenda": {"assay_method", "analysis_method",
#                               "instrument_calibration"}}
#   each species   {"strenda": {"gene_names", "preparation", "purity"}}
#
# The key is a LabNexus extension, not EnzymeML: ``strip_strenda_extension``
# removes it before any export or schema validation.

STRENDA_KEY = "strenda"
STRENDA_DOCUMENT_FIELDS: tuple[str, ...] = (
    "assay_method",
    "analysis_method",
    "instrument_calibration",
)
STRENDA_SPECIES_FIELDS: tuple[str, ...] = ("gene_names", "preparation", "purity")

# Where a `strenda` object's unmodelled sub-keys are parked in `extra`.
_STRENDA_REST = "__strenda_extra"


def _clean_text(value: Any) -> str | None:
    """Trimmed text, or None when blank or absent."""
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def _clean_names(value: Any) -> list[str] | None:
    """A list of trimmed, non-empty, de-duplicated names; a string splits on commas."""
    if isinstance(value, str):
        value = value.split(",")
    if not isinstance(value, list):
        return None
    out: list[str] = []
    for item in value:
        text = _clean_text(item)
        if text and text not in out:
            out.append(text)
    return out or None


def _strenda_split(
    item: dict[str, Any], fields: tuple[str, ...]
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Split ``item['strenda']`` into (modelled values, entries for ``extra``).

    A well-formed object yields its known sub-keys; any others are kept under
    ``_STRENDA_REST`` so they survive a round trip. Anything that is not an
    object is not ours to interpret and is kept verbatim under the key itself.
    """
    raw = item.get(STRENDA_KEY)
    if raw is None:
        return {}, {}
    if not isinstance(raw, dict):
        return {}, {STRENDA_KEY: raw}
    known = {k: raw.get(k) for k in fields}
    rest = {k: v for k, v in raw.items() if k not in fields}
    return known, ({_STRENDA_REST: rest} if rest else {})


def _strenda_out(values: dict[str, Any], rest: Any) -> dict[str, Any] | None:
    """The ``strenda`` object to project, or None when it would be empty."""
    out = {k: v for k, v in values.items() if v not in (None, "", [])}
    if isinstance(rest, dict) and rest:
        out = {**rest, **out}
    return out or None


def set_document_strenda(doc: EnzymeMLDocumentModel, value: Any) -> bool:
    """Replace the document's STRENDA provenance; return whether it changed.

    ``value`` is the whole ``strenda`` object (a missing sub-key clears that
    field); ``None`` clears all of them.
    """
    raw = value if isinstance(value, dict) else {}
    new = {f: _clean_text(raw.get(f)) for f in STRENDA_DOCUMENT_FIELDS}
    changed = False
    for field, text in new.items():
        attr = f"strenda_{field}"
        if getattr(doc, attr) != text:
            setattr(doc, attr, text)
            changed = True
    return changed


def document_strenda(doc: EnzymeMLDocumentModel) -> dict[str, Any] | None:
    """The document's projected ``strenda`` object, or None when empty."""
    return _strenda_out(
        {f: getattr(doc, f"strenda_{f}") for f in STRENDA_DOCUMENT_FIELDS},
        (doc.extra or {}).get(_STRENDA_REST),
    )


def strip_strenda_extension(state: dict[str, Any]) -> dict[str, Any]:
    """A copy of ``state`` without the LabNexus ``strenda`` extension.

    Applied before every export and every EnzymeML schema validation: the
    values are not part of either EnzymeML version, so an exported document
    must not carry them (and the strict v2 JSON Schema would reject them).
    Only the document root and the species collections can carry the key.
    """
    out = {k: v for k, v in state.items() if k != STRENDA_KEY}
    for _, keys in _SPECIES_SOURCES:
        for key in keys:
            coll = out.get(key)
            if isinstance(coll, list):
                out[key] = [
                    {k: v for k, v in item.items() if k != STRENDA_KEY}
                    if isinstance(item, dict)
                    else item
                    for item in coll
                ]
            elif isinstance(coll, dict):
                out[key] = {
                    name: (
                        {k: v for k, v in item.items() if k != STRENDA_KEY}
                        if isinstance(item, dict)
                        else item
                    )
                    for name, item in coll.items()
                }
    return out


# ── modelled-field whitelists (drive the `extra` split) ─────────────────────

_DOC_KEYS = {
    "name",
    "version",
    "description",
    "created",
    "modified",
    "pubmedid",
    "doi",
    "url",
    "references",
    "creators",
    "author",
    "vessels",
    "vessel_dict",
    "proteins",
    "protein_dict",
    "small_molecules",
    "reactants",
    "reactant_dict",
    "complexes",
    "complex_dict",
    "reactions",
    "reaction_dict",
    "measurements",
    "measurement_dict",
    "equations",
    "parameters",
    STRENDA_KEY,
}
_CREATOR_KEYS = {"id", "given_name", "family_name", "mail", "anonymity", "uri"}
_VESSEL_KEYS = {
    "id",
    "name",
    "volume",
    "unit",
    "unit_def",
    "constant",
    "meta_id",
    "uri",
    "creator_id",
}
_SPECIES_KEYS = {
    "id",
    "name",
    "constant",
    "vessel_id",
    "sequence",
    "ecnumber",
    "organism",
    "organism_tax_id",
    "uniprotid",
    "canonical_smiles",
    "smiles",
    "inchi",
    "inchikey",
    "chebi_id",
    "synonymous_names",
    "init_conc",
    "unit",
    "unit_def",
    "boundary",
    "ontology",
    "molecular_mass",
    "reaction_role",
    "lightPathLength",
    "extinctionCoefficient",
    "meta_id",
    "uri",
    "creator_id",
    "references",
    "participants",
    STRENDA_KEY,
}
_REACTION_KEYS = {
    "id",
    "name",
    "reversible",
    "temperature",
    "temperature_unit",
    "ph",
    "ontology",
    "meta_id",
    "uri",
    "creator_id",
    "educts",
    "reactants",
    "products",
    "modifiers",
    "model",
    "kinetic_law",
}
_EQUATION_KEYS = {
    "species_id",
    "equation",
    "equation_type",
    "variables",
    "name",
    "ontology",
    "parameters",
}
_PARAMETER_KEYS = {
    "id",
    "name",
    "symbol",
    "value",
    "unit",
    "unit_def",
    "initial_value",
    "upper_bound",
    "lower_bound",
    "upper",
    "lower",
    "fit",
    "stderr",
    "stdev",
    "constant",
    "is_global",
    "ontology",
}
_MEASUREMENT_KEYS = {
    "id",
    "name",
    "group_id",
    "ph",
    "temperature",
    "temperature_unit",
    "temperature_unit_def",
    "global_time",
    "global_time_unit",
    "species_data",
    "species_dict",
    "uri",
    "creator_id",
}
_MDATA_KEYS = {
    "species_id",
    "protein_id",
    "reactant_id",
    # `measurement_id` is deliberately absent: it is redundant with the parent
    # row, so letting it fall through to `extra` round-trips it for free.
    "prepared",
    "initial",
    "init_conc",
    "data_unit",
    "data_unit_def",
    "time_unit",
    "time_unit_def",
    "unit",
    "unit_def",
    "data_type",
    "is_simulated",
    "data",
    "time",
    "replicates",
    "lightPathLength",
    "extinctionCoefficient",
}
_REPLICATE_KEYS = {
    "id",
    "species_id",
    "measurement_id",
    "data_type",
    "data_unit",
    "data_unit_def",
    "time_unit",
    "time_unit_def",
    "is_calculated",
    "uri",
    "creator_id",
    "data",
    "time",
}


# ── ingestion: JSON document -> rows ────────────────────────────────────────


def ingest_document(
    doc: EnzymeMLDocumentModel,
    state: dict[str, Any],
    *,
    source_version: str | None = None,
) -> None:
    """Populate ``doc`` and replace all of its child collections from ``state``.

    The caller is responsible for flushing; this only mutates the ORM graph.
    Existing children are cleared via ``delete-orphan`` cascade.
    """
    version = source_version or detect_version(state)
    doc.source_version = version

    # PyEnzyme 1.x writes some of these as numbers (`version: 2`,
    # `pubmedid: 12345`); the columns are text, so coerce rather than let the
    # driver reject the row. `_root_out` turns a numeric v1 `version` back.
    doc.name = _text(state.get("name"))
    doc.version = _text(state.get("version"))
    doc.description = _text(state.get("description"))
    doc.created = _text(state.get("created"))
    doc.modified = _text(state.get("modified"))
    doc.pubmedid = _text(state.get("pubmedid"))
    doc.doi = _text(state.get("doi"))
    doc.url = _text(state.get("url"))
    doc.doc_references = _strs(state.get("references"))

    # v1 spells its collections several ways (`vessel_dict` vs `vessels`, ...).
    # Record which spelling this document used so projection writes it back
    # under the same key rather than normalising it out from under the caller.
    source_keys: dict[str, str] = {}
    for canonical, aliases in _COLLECTION_ALIASES.items():
        found, _ = _pick(state, *aliases)
        if found is not None:
            source_keys[canonical] = found
    extra = _extra(state, _DOC_KEYS) or {}
    if source_keys:
        extra["__keys"] = source_keys
    strenda, strenda_rest = _strenda_split(state, STRENDA_DOCUMENT_FIELDS)
    set_document_strenda(doc, strenda)
    extra.update(strenda_rest)
    doc.extra = extra or None

    doc.creators = _ingest_creators(state, version)
    doc.vessels = _ingest_vessels(state, version)
    doc.species = _ingest_species(state, version)
    doc.reactions = _ingest_reactions(state, version)
    doc.measurements = _ingest_measurements(state, version)

    # Reaction-scoped equations/parameters live in the same tables as their
    # document-level counterparts, so they must also hang off the document for
    # `document_id` to be populated on flush. They are told apart on projection
    # by a non-null `reaction_id`.
    equations = _ingest_equations(state)
    parameters = _ingest_parameters(state)
    for reaction in doc.reactions:
        if reaction.kinetic_law is not None:
            equations.append(reaction.kinetic_law)
        parameters.extend(reaction.parameters)
    doc.equations = equations
    doc.parameters = parameters


def _iter_collection(value: Any) -> list[tuple[str | None, dict[str, Any]]]:
    """Normalise a v1 dict-keyed or v2 list collection into (key, item) pairs."""
    if isinstance(value, list):
        return [(None, item) for item in value if isinstance(item, dict)]
    if isinstance(value, dict):
        return [(k, v) for k, v in value.items() if isinstance(v, dict)]
    return []


def _ingest_creators(state: dict[str, Any], version: str) -> list[EnzymeMLCreator]:
    _, raw = _pick(state, *_COLLECTION_ALIASES["creators"])
    return [
        _creator_row(item, pos, dict_key)
        for pos, (dict_key, item) in enumerate(_iter_collection(raw))
    ]


def _creator_row(
    item: dict[str, Any], pos: int, dict_key: str | None = None
) -> EnzymeMLCreator:
    extra = _extra(item, _CREATOR_KEYS)
    # v2 `Creator` has no id field at all; only echo one back if the source
    # actually carried it (or supplied it as the dict key, as v1 does).
    if item.get("id") is None and dict_key is None:
        extra = {**(extra or {}), "__synthetic_id": True}
    return EnzymeMLCreator(
        eml_id=str(item.get("id") or dict_key or f"creator_{pos}"),
        position=pos,
        given_name=item.get("given_name"),
        family_name=item.get("family_name"),
        mail=item.get("mail"),
        anonymity=item.get("anonymity"),
        uri=_strs(item.get("uri")),
        extra=extra,
    )


def _ingest_vessels(state: dict[str, Any], version: str) -> list[EnzymeMLVessel]:
    _, raw = _pick(state, *_COLLECTION_ALIASES["vessels"])
    return [
        _vessel_row(item, pos, dict_key)
        for pos, (dict_key, item) in enumerate(_iter_collection(raw))
    ]


def _vessel_row(
    item: dict[str, Any], pos: int, dict_key: str | None = None
) -> EnzymeMLVessel:
    unit_name, unit_def = _unit_pair(item.get("unit"), item.get("unit_def"))
    return EnzymeMLVessel(
        eml_id=str(item.get("id") or dict_key or f"v{pos}"),
        position=pos,
        name=item.get("name"),
        volume=_num(item.get("volume")),
        unit_name=unit_name,
        unit_def=unit_def,
        constant=item.get("constant"),
        meta_id=item.get("meta_id"),
        uri=item.get("uri"),
        creator_id=item.get("creator_id"),
        extra=_extra(item, _VESSEL_KEYS),
    )


# Which document key each species kind is read from / written back to.
_SPECIES_SOURCES: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("protein", ("protein_dict", "proteins")),
    ("small_molecule", ("small_molecules",)),
    ("reactant", ("reactant_dict", "reactants")),
    ("complex", ("complex_dict", "complexes")),
)


def _ingest_species(state: dict[str, Any], version: str) -> list[EnzymeMLSpecies]:
    rows: list[EnzymeMLSpecies] = []
    position = 0
    for species_type, keys in _SPECIES_SOURCES:
        _, raw = _pick(state, *keys)
        # In v2 `reactants` on a *reaction* is a participant list, never a
        # species collection; only accept the document-level dict/list form.
        if species_type == "reactant" and version == "v2" and isinstance(raw, list):
            continue
        for dict_key, item in _iter_collection(raw):
            rows.append(_species_row(item, position, species_type, dict_key))
            position += 1
    return rows


def _species_row(
    item: dict[str, Any],
    pos: int,
    species_type: str,
    dict_key: str | None = None,
) -> EnzymeMLSpecies:
    unit_name, unit_def = _unit_pair(item.get("unit"), item.get("unit_def"))
    row = EnzymeMLSpecies(
        eml_id=str(item.get("id") or dict_key or f"s{pos}"),
        position=pos,
        species_type=species_type,
        name=item.get("name"),
        constant=item.get("constant"),
        vessel_id=item.get("vessel_id"),
        sequence=item.get("sequence"),
        ecnumber=item.get("ecnumber"),
        organism=item.get("organism"),
        organism_tax_id=item.get("organism_tax_id"),
        uniprotid=item.get("uniprotid"),
        canonical_smiles=item.get("canonical_smiles") or item.get("smiles"),
        inchi=item.get("inchi"),
        inchikey=item.get("inchikey"),
        chebi_id=item.get("chebi_id"),
        synonymous_names=_strs(item.get("synonymous_names")),
        init_conc=_num(item.get("init_conc")),
        unit_name=unit_name,
        unit_def=unit_def,
        boundary=item.get("boundary"),
        ontology=item.get("ontology"),
        molecular_mass=_num(item.get("molecular_mass")),
        reaction_role=item.get("reaction_role"),
        light_path_length=_num(item.get("lightPathLength")),
        extinction_coefficient=_num(item.get("extinctionCoefficient")),
        meta_id=item.get("meta_id"),
        uri=item.get("uri"),
        creator_id=item.get("creator_id"),
        species_references=_strs(item.get("references")),
        extra=_extra(item, _SPECIES_KEYS),
    )
    strenda, strenda_rest = _strenda_split(item, STRENDA_SPECIES_FIELDS)
    row.strenda_gene_names = _clean_names(strenda.get("gene_names"))
    row.strenda_preparation = _clean_text(strenda.get("preparation"))
    row.strenda_purity = _clean_text(strenda.get("purity"))
    if strenda_rest:
        row.extra = {**(row.extra or {}), **strenda_rest}
    # `smiles` (v1) and `canonical_smiles` (v2) map to one column; record which
    # spelling the source used so projection round-trips.
    if "smiles" in item and "canonical_smiles" not in item:
        row.extra = {**(row.extra or {}), "__smiles_key": "smiles"}
    participants = item.get("participants")
    row.participants = (
        [
            EnzymeMLComplexParticipant(position=idx, participant_eml_id=str(pid))
            for idx, pid in enumerate(participants)
        ]
        if isinstance(participants, list)
        else []
    )
    return row


_ELEMENT_SOURCES: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("reactant", ("educts", "reactants")),
    ("product", ("products",)),
    ("modifier", ("modifiers",)),
)


def _ingest_reactions(state: dict[str, Any], version: str) -> list[EnzymeMLReaction]:
    _, raw = _pick(state, *_COLLECTION_ALIASES["reactions"])
    return [
        _reaction_row(item, pos, version, dict_key)
        for pos, (dict_key, item) in enumerate(_iter_collection(raw))
    ]


def _reaction_row(
    item: dict[str, Any],
    pos: int,
    version: str,
    dict_key: str | None = None,
) -> EnzymeMLReaction:
    row = EnzymeMLReaction(
        eml_id=str(item.get("id") or dict_key or f"r{pos}"),
        position=pos,
        name=item.get("name"),
        reversible=item.get("reversible"),
        temperature=_num(item.get("temperature")),
        temperature_unit=item.get("temperature_unit"),
        ph=_num(item.get("ph")),
        ontology=item.get("ontology"),
        meta_id=item.get("meta_id"),
        uri=item.get("uri"),
        creator_id=item.get("creator_id"),
        extra=_extra(item, _REACTION_KEYS),
    )
    # Record which spelling of the reactant list the source used: v1 says
    # `educts`, v2 says `reactants`.
    if "educts" in item:
        row.extra = {**(row.extra or {}), "__reactant_key": "educts"}

    elements: list[EnzymeMLReactionElement] = []
    for role, keys in _ELEMENT_SOURCES:
        _, seq = _pick(item, *keys)
        if not isinstance(seq, list):
            continue
        for idx, el in enumerate(seq):
            if not isinstance(el, dict):
                continue
            elements.append(
                EnzymeMLReactionElement(
                    position=idx,
                    role=role,
                    species_eml_id=str(el.get("species_id") or ""),
                    stoichiometry=_num(el.get("stoichiometry")),
                    constant=el.get("constant"),
                    ontology=el.get("ontology"),
                    modifier_role=el.get("role"),
                )
            )
    row.elements = elements

    law = item.get("kinetic_law") if version == "v2" else item.get("model")
    row.kinetic_law = _equation_row(law, 0) if isinstance(law, dict) else None
    # v1 nests kinetic parameters inside the model; hoist them into
    # `eml_parameters` scoped to this reaction.
    law_params = law.get("parameters") if isinstance(law, dict) else None
    row.parameters = (
        [
            _parameter_row(p, idx)
            for idx, p in enumerate(law_params)
            if isinstance(p, dict)
        ]
        if isinstance(law_params, list)
        else []
    )
    return row


def _equation_row(item: dict[str, Any], pos: int) -> EnzymeMLEquation:
    eq = EnzymeMLEquation(
        position=pos,
        species_eml_id=item.get("species_id"),
        equation=item.get("equation"),
        equation_type=item.get("equation_type"),
        name=item.get("name"),
        ontology=item.get("ontology"),
        extra=_extra(item, _EQUATION_KEYS),
    )
    variables = item.get("variables")
    eq.variables = (
        [
            EnzymeMLVariable(
                position=idx,
                eml_id=v.get("id"),
                name=v.get("name"),
                symbol=v.get("symbol"),
            )
            for idx, v in enumerate(variables)
            if isinstance(v, dict)
        ]
        if isinstance(variables, list)
        else []
    )
    return eq


def _ingest_equations(state: dict[str, Any]) -> list[EnzymeMLEquation]:
    raw = state.get("equations")
    return [
        _equation_row(item, pos) for pos, (_, item) in enumerate(_iter_collection(raw))
    ]


def _parameter_row(item: dict[str, Any], pos: int) -> EnzymeMLParameter:
    unit_name, unit_def = _unit_pair(item.get("unit"), item.get("unit_def"))
    # v1 kinetic parameters spell the bounds/error differently and carry no id.
    marks: dict[str, Any] = {}
    if "upper" in item and "upper_bound" not in item:
        marks["__upper_key"] = "upper"
    if "lower" in item and "lower_bound" not in item:
        marks["__lower_key"] = "lower"
    if "stdev" in item and "stderr" not in item:
        marks["__stderr_key"] = "stdev"
    if item.get("id") is None:
        marks["__synthetic_id"] = True
    extra = _extra(item, _PARAMETER_KEYS)
    if marks:
        extra = {**(extra or {}), **marks}
    return EnzymeMLParameter(
        position=pos,
        eml_id=item.get("id") or item.get("name"),
        name=item.get("name"),
        symbol=item.get("symbol"),
        value=_num(item.get("value")),
        unit_name=unit_name,
        unit_def=unit_def,
        initial_value=_num(item.get("initial_value")),
        upper_bound=_num(
            item.get("upper_bound") if "upper_bound" in item else item.get("upper")
        ),
        lower_bound=_num(
            item.get("lower_bound") if "lower_bound" in item else item.get("lower")
        ),
        fit=item.get("fit"),
        stderr=_num(item.get("stderr") if "stderr" in item else item.get("stdev")),
        constant=item.get("constant"),
        is_global=item.get("is_global"),
        ontology=item.get("ontology"),
        extra=extra,
    )


def _ingest_parameters(state: dict[str, Any]) -> list[EnzymeMLParameter]:
    raw = state.get("parameters")
    return [
        _parameter_row(item, pos) for pos, (_, item) in enumerate(_iter_collection(raw))
    ]


def _ingest_measurements(
    state: dict[str, Any], version: str
) -> list[EnzymeMLMeasurement]:
    _, raw = _pick(state, *_COLLECTION_ALIASES["measurements"])
    return [
        _measurement_row(item, pos, version, dict_key)
        for pos, (dict_key, item) in enumerate(_iter_collection(raw))
    ]


def _measurement_row(
    item: dict[str, Any],
    pos: int,
    version: str,
    dict_key: str | None = None,
) -> EnzymeMLMeasurement:
    t_name, t_def = _unit_pair(
        item.get("temperature_unit"), item.get("temperature_unit_def")
    )
    row = EnzymeMLMeasurement(
        eml_id=str(item.get("id") or dict_key or f"m{pos}"),
        position=pos,
        name=item.get("name"),
        group_id=item.get("group_id"),
        ph=_num(item.get("ph")),
        temperature=_num(item.get("temperature")),
        temperature_unit_name=t_name,
        temperature_unit_def=t_def,
        global_time=_floats(item.get("global_time")),
        global_time_unit=item.get("global_time_unit"),
        uri=item.get("uri"),
        creator_id=item.get("creator_id"),
        extra=_extra(item, _MEASUREMENT_KEYS),
    )
    row.species_data = _ingest_measurement_data(item, version)
    return row


def _ingest_measurement_data(
    item: dict[str, Any], version: str
) -> list[EnzymeMLMeasurementData]:
    rows: list[EnzymeMLMeasurementData] = []

    if version == "v1":
        species_dict = item.get("species_dict")
        if isinstance(species_dict, dict):
            for bucket in ("proteins", "reactants"):
                for key, entry in _iter_collection(species_dict.get(bucket)):
                    rows.append(_mdata_row(entry, len(rows), bucket, key))
            return rows

    for key, entry in _iter_collection(item.get("species_data")):
        rows.append(_mdata_row(entry, len(rows), None, key))
    return rows


def _mdata_row(
    entry: dict[str, Any],
    pos: int,
    bucket: str | None = None,
    key: str | None = None,
) -> EnzymeMLMeasurementData:
    species_id = (
        entry.get("species_id")
        or entry.get("protein_id")
        or entry.get("reactant_id")
        or key
        or ""
    )
    d_name, d_def = _unit_pair(
        entry.get("data_unit") if "data_unit" in entry else entry.get("unit"),
        entry.get("data_unit_def") or entry.get("unit_def"),
    )
    t_name, t_def = _unit_pair(entry.get("time_unit"), entry.get("time_unit_def"))
    row = EnzymeMLMeasurementData(
        position=pos,
        species_eml_id=str(species_id),
        species_bucket=bucket,
        prepared=_num(entry.get("prepared")),
        initial=_num(
            entry.get("initial") if "initial" in entry else entry.get("init_conc")
        ),
        data_unit_name=d_name,
        data_unit_def=d_def,
        time_unit_name=t_name,
        time_unit_def=t_def,
        data_type=entry.get("data_type"),
        is_simulated=entry.get("is_simulated"),
        data=_floats(entry.get("data")),
        time=_floats(entry.get("time")),
        light_path_length=_num(entry.get("lightPathLength")),
        extinction_coefficient=_num(entry.get("extinctionCoefficient")),
        extra=_extra(entry, _MDATA_KEYS),
    )
    # v1 spells the concentration `init_conc`, the unit `unit`, and the species
    # reference `protein_id`/`reactant_id`; remember which so the projection
    # writes the same spelling back.
    marks: dict[str, Any] = {}
    if "init_conc" in entry and "initial" not in entry:
        marks["__initial_key"] = "init_conc"
    if "unit" in entry and "data_unit" not in entry:
        marks["__data_unit_key"] = "unit"
    if "species_id" not in entry:
        for alias in ("protein_id", "reactant_id"):
            if alias in entry:
                marks["__species_key"] = alias
                break
    if marks:
        row.extra = {**(row.extra or {}), **marks}

    # Always assign, even when empty: leaving a relationship untouched marks it
    # "not loaded", and reading it back after a flush would trigger a lazy load
    # that async SQLAlchemy cannot service.
    replicates = entry.get("replicates")
    row.replicates = (
        [
            _replicate_row(rep, idx)
            for idx, rep in enumerate(replicates)
            if isinstance(rep, dict)
        ]
        if isinstance(replicates, list)
        else []
    )
    return row


def _replicate_row(rep: dict[str, Any], idx: int) -> EnzymeMLReplicate:
    d_name, d_def = _unit_pair(rep.get("data_unit"), rep.get("data_unit_def"))
    t_name, t_def = _unit_pair(rep.get("time_unit"), rep.get("time_unit_def"))
    return EnzymeMLReplicate(
        position=idx,
        eml_id=rep.get("id"),
        species_eml_id=rep.get("species_id"),
        measurement_eml_id=rep.get("measurement_id"),
        data_type=rep.get("data_type"),
        data_unit_name=d_name,
        data_unit_def=d_def,
        time_unit_name=t_name,
        time_unit_def=t_def,
        is_calculated=rep.get("is_calculated"),
        uri=rep.get("uri"),
        creator_id=rep.get("creator_id"),
        data=_floats(rep.get("data")),
        time=_floats(rep.get("time")),
        extra=_extra(rep, _REPLICATE_KEYS),
    )


# ── projection: rows -> JSON document ───────────────────────────────────────


def project_document(doc: EnzymeMLDocumentModel) -> dict[str, Any]:
    """Rebuild the JSON document. All child collections must be eager-loaded."""
    v1 = doc.source_version == "v1"

    extra = dict(doc.extra or {})
    source_keys: dict[str, str] = extra.pop("__keys", {}) or {}

    def key_for(canonical: str) -> str:
        """The document key this collection should serialise under."""
        aliases = _COLLECTION_ALIASES[canonical]
        return source_keys.get(canonical, aliases[0] if v1 else aliases[-1])

    def pack(
        canonical: str, rows: list[Any], render: Any, *, always: bool = False
    ) -> None:
        if not rows and not always:
            return
        out[key_for(canonical)] = (
            {r.eml_id: render(r) for r in rows} if v1 else [render(r) for r in rows]
        )

    # v1 (PyEnzyme 1.x) declares `version` as an integer; hand it back as one.
    version: Any = doc.version
    if v1 and isinstance(version, str) and version.isdigit():
        version = int(version)
    out: dict[str, Any] = _emit(
        {
            "name": doc.name,
            "version": version,
            "description": doc.description,
            "created": doc.created,
            "modified": doc.modified,
            "pubmedid": doc.pubmedid,
            "doi": doc.doi,
            "url": doc.url,
            "references": doc.doc_references,
            STRENDA_KEY: document_strenda(doc),
        },
        {k: v for k, v in extra.items() if k != _STRENDA_REST} or None,
    )

    pack("creators", list(doc.creators), _creator_out, always=not v1)
    pack("vessels", list(doc.vessels), _vessel_out, always=not v1)

    by_type: dict[str, list[EnzymeMLSpecies]] = {}
    for sp in doc.species:
        by_type.setdefault(sp.species_type, []).append(sp)
    for species_type, canonical in (
        ("protein", "proteins"),
        ("small_molecule", "small_molecules"),
        ("reactant", "reactants"),
        ("complex", "complexes"),
    ):
        rows = by_type.get(species_type, [])
        # v2 always carries its species arrays, even when empty — but never a
        # document-level `reactants`, which is a v1-only spelling.
        always = not v1 and species_type != "reactant"
        pack(canonical, rows, _species_out, always=always)

    pack(
        "reactions",
        list(doc.reactions),
        lambda r: _reaction_out(r, v1),
        always=not v1,
    )
    pack(
        "measurements",
        list(doc.measurements),
        lambda m: _measurement_out(m, v1),
        always=not v1,
    )

    # Equations and parameters scoped to a reaction serialise inside that
    # reaction's kinetic law, so they must not also appear at document level.
    # Identity, not `reaction_id`, is the reliable test: the FK is only
    # populated on flush, so a freshly-ingested in-memory graph has it unset.
    reaction_scoped: set[int] = set()
    for reaction in doc.reactions:
        if reaction.kinetic_law is not None:
            reaction_scoped.add(id(reaction.kinetic_law))
        reaction_scoped.update(id(p) for p in reaction.parameters)

    doc_equations = [
        e
        for e in doc.equations
        if e.reaction_id is None and id(e) not in reaction_scoped
    ]
    doc_parameters = [
        p
        for p in doc.parameters
        if p.reaction_id is None and id(p) not in reaction_scoped
    ]
    if doc_equations or not v1:
        out["equations"] = [_equation_out(e) for e in doc_equations]
    if doc_parameters or not v1:
        out["parameters"] = [_parameter_out(p) for p in doc_parameters]

    return out


def _creator_out(c: EnzymeMLCreator) -> dict[str, Any]:
    extra = dict(c.extra or {})
    synthetic = extra.pop("__synthetic_id", False)
    return _emit(
        {
            "id": None if synthetic else c.eml_id,
            "given_name": c.given_name,
            "family_name": c.family_name,
            "mail": c.mail,
            "anonymity": c.anonymity,
            "uri": c.uri,
        },
        extra or None,
    )


def _vessel_out(v: EnzymeMLVessel) -> dict[str, Any]:
    return _emit(
        {
            "id": v.eml_id,
            "name": v.name,
            "volume": v.volume,
            "unit": _unit_out(v.unit_name, v.unit_def),
            "constant": v.constant,
            "meta_id": v.meta_id,
            "uri": v.uri,
            "creator_id": v.creator_id,
        },
        v.extra,
    )


def _species_out(s: EnzymeMLSpecies) -> dict[str, Any]:
    extra = dict(s.extra or {})
    smiles_key = extra.pop("__smiles_key", "canonical_smiles")
    strenda_rest = extra.pop(_STRENDA_REST, None)
    base: dict[str, Any] = {
        "id": s.eml_id,
        "name": s.name,
        "constant": s.constant,
        "vessel_id": s.vessel_id,
        "sequence": s.sequence,
        "ecnumber": s.ecnumber,
        "organism": s.organism,
        "organism_tax_id": s.organism_tax_id,
        "uniprotid": s.uniprotid,
        smiles_key: s.canonical_smiles,
        "inchi": s.inchi,
        "inchikey": s.inchikey,
        "chebi_id": s.chebi_id,
        "synonymous_names": s.synonymous_names,
        "init_conc": s.init_conc,
        "unit": _unit_out(s.unit_name, s.unit_def),
        "boundary": s.boundary,
        "ontology": s.ontology,
        "molecular_mass": s.molecular_mass,
        "reaction_role": s.reaction_role,
        "lightPathLength": s.light_path_length,
        "extinctionCoefficient": s.extinction_coefficient,
        "meta_id": s.meta_id,
        "uri": s.uri,
        "creator_id": s.creator_id,
        "references": s.species_references,
        STRENDA_KEY: _strenda_out(
            {
                "gene_names": s.strenda_gene_names,
                "preparation": s.strenda_preparation,
                "purity": s.strenda_purity,
            },
            strenda_rest,
        ),
    }
    if s.species_type == "complex":
        base["participants"] = [p.participant_eml_id for p in s.participants]
    return _emit(base, extra or None)


def _reaction_out(r: EnzymeMLReaction, v1: bool) -> dict[str, Any]:
    extra = dict(r.extra or {})
    reactant_key = extra.pop("__reactant_key", "reactants")
    buckets: dict[str, list[dict[str, Any]]] = {
        reactant_key: [],
        "products": [],
        "modifiers": [],
    }
    role_to_key = {
        "reactant": reactant_key,
        "product": "products",
        "modifier": "modifiers",
    }
    for el in r.elements:
        buckets[role_to_key[el.role]].append(
            _emit(
                {
                    "species_id": el.species_eml_id,
                    "stoichiometry": el.stoichiometry,
                    "constant": el.constant,
                    "ontology": el.ontology,
                    "role": el.modifier_role,
                },
                None,
            )
        )

    base: dict[str, Any] = {
        "id": r.eml_id,
        "name": r.name,
        "reversible": r.reversible,
        "temperature": r.temperature,
        "temperature_unit": r.temperature_unit,
        "ph": r.ph,
        "ontology": r.ontology,
        "meta_id": r.meta_id,
        "uri": r.uri,
        "creator_id": r.creator_id,
    }
    out = _emit(base, extra or None)
    out.update(buckets)
    if r.kinetic_law is not None:
        law = _equation_out(r.kinetic_law)
        if r.parameters:
            law["parameters"] = [_parameter_out(p) for p in r.parameters]
        out["model" if v1 else "kinetic_law"] = law
    return out


def _equation_out(e: EnzymeMLEquation) -> dict[str, Any]:
    out = _emit(
        {
            "species_id": e.species_eml_id,
            "equation": e.equation,
            "equation_type": e.equation_type,
            "name": e.name,
            "ontology": e.ontology,
        },
        e.extra,
    )
    out["variables"] = [
        _emit({"id": v.eml_id, "name": v.name, "symbol": v.symbol}, None)
        for v in e.variables
    ]
    return out


def _parameter_out(p: EnzymeMLParameter) -> dict[str, Any]:
    extra = dict(p.extra or {})
    synthetic = extra.pop("__synthetic_id", False)
    upper_key = extra.pop("__upper_key", "upper_bound")
    lower_key = extra.pop("__lower_key", "lower_bound")
    stderr_key = extra.pop("__stderr_key", "stderr")
    return _emit(
        {
            "id": None if synthetic else p.eml_id,
            "name": p.name,
            "symbol": p.symbol,
            "value": p.value,
            "unit": _unit_out(p.unit_name, p.unit_def),
            "initial_value": p.initial_value,
            upper_key: p.upper_bound,
            lower_key: p.lower_bound,
            "fit": p.fit,
            stderr_key: p.stderr,
            "constant": p.constant,
            "is_global": p.is_global,
            "ontology": p.ontology,
        },
        extra or None,
    )


def _measurement_out(m: EnzymeMLMeasurement, v1: bool) -> dict[str, Any]:
    base: dict[str, Any] = {
        "id": m.eml_id,
        "name": m.name,
        "group_id": m.group_id,
        "ph": m.ph,
        "temperature": m.temperature,
        "temperature_unit": _unit_out(m.temperature_unit_name, m.temperature_unit_def),
        "global_time": m.global_time,
        "global_time_unit": m.global_time_unit,
        "uri": m.uri,
        "creator_id": m.creator_id,
    }
    out = _emit(base, m.extra)

    if v1:
        species_dict: dict[str, dict[str, Any]] = {"proteins": {}, "reactants": {}}
        for md in m.species_data:
            bucket = md.species_bucket or "reactants"
            species_dict.setdefault(bucket, {})[md.species_eml_id] = _mdata_out(
                md, True
            )
        out["species_dict"] = species_dict
    else:
        out["species_data"] = [_mdata_out(md, False) for md in m.species_data]
    return out


def _mdata_out(md: EnzymeMLMeasurementData, v1: bool) -> dict[str, Any]:
    extra = dict(md.extra or {})
    initial_key = extra.pop("__initial_key", "initial")
    data_unit_key = extra.pop("__data_unit_key", "data_unit")
    species_key = extra.pop("__species_key", "species_id")

    base: dict[str, Any] = {
        species_key: md.species_eml_id,
        "prepared": md.prepared,
        initial_key: md.initial,
        data_unit_key: _unit_out(md.data_unit_name, md.data_unit_def),
        "time_unit": _unit_out(md.time_unit_name, md.time_unit_def),
        "data_type": md.data_type,
        "is_simulated": md.is_simulated,
        "data": md.data,
        "time": md.time,
        "lightPathLength": md.light_path_length,
        "extinctionCoefficient": md.extinction_coefficient,
    }
    out = _emit(base, extra or None)
    if v1 or md.replicates:
        out["replicates"] = [_replicate_out(r) for r in md.replicates]
    return out


def _replicate_out(r: EnzymeMLReplicate) -> dict[str, Any]:
    return _emit(
        {
            "id": r.eml_id,
            "species_id": r.species_eml_id,
            "measurement_id": r.measurement_eml_id,
            "data_type": r.data_type,
            "data_unit": _unit_out(r.data_unit_name, r.data_unit_def),
            "time_unit": _unit_out(r.time_unit_name, r.time_unit_def),
            "is_calculated": r.is_calculated,
            "uri": r.uri,
            "creator_id": r.creator_id,
            "data": r.data,
            "time": r.time,
        },
        r.extra,
    )


# ── entity registry (drives granular CRUD) ──────────────────────────────────


class EntitySpec:
    """How one addressable entity type is built, rendered and located.

    Granular CRUD is generic over this: the DAO never special-cases an entity
    type, it looks one up here and calls ``build``/``render``.
    """

    __slots__ = ("build", "collection", "name", "parent", "render")

    def __init__(
        self,
        name: str,
        collection: str,
        build: Any,
        render: Any,
        parent: str | None = None,
    ) -> None:
        self.name = name
        # Attribute on the owning row holding this entity's siblings.
        self.collection = collection
        self.build = build
        self.render = render
        # Entity type of the owner, or None when owned by the document.
        self.parent = parent


def _species_spec(species_type: str) -> EntitySpec:
    return EntitySpec(
        name=species_type,
        collection="species",
        build=lambda payload, pos: _species_row(payload, pos, species_type),
        render=_species_out,
    )


ENTITY_SPECS: dict[str, EntitySpec] = {
    "creator": EntitySpec("creator", "creators", _creator_row, _creator_out),
    "vessel": EntitySpec("vessel", "vessels", _vessel_row, _vessel_out),
    "protein": _species_spec("protein"),
    "small_molecule": _species_spec("small_molecule"),
    "reactant": _species_spec("reactant"),
    "complex": _species_spec("complex"),
    "reaction": EntitySpec(
        "reaction",
        "reactions",
        lambda payload, pos: _reaction_row(payload, pos, "v2"),
        lambda row: _reaction_out(row, False),
    ),
    "equation": EntitySpec("equation", "equations", _equation_row, _equation_out),
    "parameter": EntitySpec("parameter", "parameters", _parameter_row, _parameter_out),
    "measurement": EntitySpec(
        "measurement",
        "measurements",
        lambda payload, pos: _measurement_row(payload, pos, "v2"),
        lambda row: _measurement_out(row, False),
    ),
    "measurement_data": EntitySpec(
        "measurement_data",
        "species_data",
        _mdata_row,
        lambda row: _mdata_out(row, False),
        parent="measurement",
    ),
}

# Species share one table, so a lookup by entity type needs the discriminator.
SPECIES_TYPES = frozenset({"protein", "small_molecule", "reactant", "complex"})


def entity_spec(entity_type: str) -> EntitySpec:
    """Look up an entity spec, raising ``KeyError`` for unknown types."""
    return ENTITY_SPECS[entity_type]


def natural_key(entity_type: str, row: Any) -> str | None:
    """The document-scoped identifier used to address ``row`` in the API."""
    if entity_type == "equation":
        return row.species_eml_id
    if entity_type == "measurement_data":
        return row.species_eml_id
    return getattr(row, "eml_id", None)


# Entity types addressed by their `species_id` rather than an `id` field.
_SPECIES_KEYED = frozenset({"equation", "measurement_data"})


def key_field(entity_type: str) -> str:
    """Name of the payload field carrying this entity type's natural key."""
    return "species_id" if entity_type in _SPECIES_KEYED else "id"
