"""From a :class:`ProtocolReport` to an EnzymeML v2 document.

* each destination labware becomes a **vessel** (one well of it);
* each liquid becomes a **small molecule** or a **protein**, or is bound to a
  species the target document already has, or is left out;
* each filled well becomes a **measurement**, wells of identical composition
  sharing a ``group_id``.

``MappingOptions.include`` limits the result to some of these.

A protocol knows volumes, not identities or stock concentrations. Where the
user gives a stock concentration, the initial concentration in each well is
``stock * volume / total volume``. Where not, no number is made up: the species
is listed without one and the gap is reported in ``requires_curation``.
"""

from __future__ import annotations

import copy
import re
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

from labnexus_server.opentrons_bridge.report import (
    Labware,
    Plate,
    ProtocolReport,
    Source,
    Well,
)
from labnexus_server.plate_bridge.mapping import CELSIUS_UNIT

MAX_MEASUREMENTS = 1_536

MICROLITRE: dict[str, Any] = {
    "id": "ul",
    "name": "ul",
    "base_units": [{"kind": "litre", "exponent": 1, "multiplier": 1.0, "scale": -6.0}],
}


class ProtocolMappingError(ValueError):
    """The protocol holds nothing that can become a document."""


class SourceBinding(BaseModel):
    """What the user says a source liquid is."""

    key: str
    role: Literal["small_molecule", "protein", "skip"] = "small_molecule"
    name: str | None = Field(default=None, max_length=200)
    #: Use this species of the target document instead of creating one.
    species_id: str | None = Field(default=None, max_length=200)
    stock: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    stock_unit: Literal["mol / l", "mmol / l", "umol / l", "nmol / l", "g / l"] = (
        "mmol / l"
    )


class VesselBinding(BaseModel):
    """What the user says a destination labware is."""

    labware_id: str
    role: Literal["new", "skip"] = "new"
    name: str | None = Field(default=None, max_length=200)
    #: Use this vessel of the target document instead of creating one.
    vessel_id: str | None = Field(default=None, max_length=200)


Part = Literal["vessels", "species", "measurements"]


class MappingOptions(BaseModel):
    """User choices for one conversion."""

    #: What to create. Without ``species``, measurements hold only liquids that
    #: are species of the target document already.
    include: list[Part] = Field(
        default=["vessels", "species", "measurements"], min_length=1, max_length=3
    )
    vessels: list[VesselBinding] = Field(default_factory=list, max_length=200)
    sources: list[SourceBinding] = Field(default_factory=list, max_length=2_000)
    #: Destination labware to convert; all when empty.
    labware_ids: list[str] = Field(default_factory=list, max_length=200)
    document_name: str | None = Field(default=None, max_length=200)


@dataclass
class MappedProtocol:
    """The document and what it could not say."""

    document: dict[str, Any]
    requires_curation: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)


_SCALES = {"mol / l": 0.0, "mmol / l": -3.0, "umol / l": -6.0, "nmol / l": -9.0}


def concentration_unit(name: str) -> dict[str, Any]:
    """EnzymeML ``UnitDefinition`` of a supported stock unit."""
    kind, scale = ("gram", 0.0) if name == "g / l" else ("mole", _SCALES[name])
    return {
        "id": name,
        "name": name,
        "base_units": [
            {"kind": kind, "exponent": 1, "multiplier": 1.0, "scale": scale},
            {"kind": "litre", "exponent": -1, "multiplier": 1.0, "scale": 0.0},
        ],
    }


def _slug(text: str, fallback: str) -> str:
    text = text.replace("µ", "u").replace("μ", "u")
    slug = re.sub(r"\W+", "_", text, flags=re.ASCII).strip("_")[:60]
    if not slug:
        return fallback
    return slug if slug[0].isalpha() else f"{fallback}_{slug}"


def unique_id(base: str, taken: set[str]) -> str:
    """``base``, or ``base_2``, ``base_3``...; the result is added to ``taken``."""
    candidate, n = base, 2
    while candidate in taken:
        candidate, n = f"{base}_{n}", n + 1
    taken.add(candidate)
    return candidate


def _creators(author: str | None) -> tuple[list[dict[str, str]], str | None]:
    """Creators need a full name and a mail address; never invent either."""
    if not author:
        return [], "The protocol names no author; add a creator."
    people = []
    for part in re.split(r"[;,]|\band\b", author):
        match = re.fullmatch(
            r"\s*(?P<name>[^<>()]+?)\s*[<(]\s*(?P<mail>[^\s<>()@]+@[^\s<>()@]+)\s*[>)]\s*",
            part,
        )
        names = match["name"].split() if match else []
        if match and len(names) >= 2:
            people.append(
                {
                    "given_name": " ".join(names[:-1]),
                    "family_name": names[-1],
                    "mail": match["mail"],
                }
            )
    if people:
        return people, None
    return [], (
        f"The protocol author “{author}” has no full name with an email address, "
        "which a creator needs; add one."
    )


def _description(report: ProtocolReport) -> str:
    facts = [
        f"Opentrons {report.robot or ''} protocol “{report.name}”".replace("  ", " "),
        f"API level {report.api_level}" if report.api_level else None,
        f"author {report.author}" if report.author else None,
        "pipettes " + ", ".join(p.name for p in report.pipettes)
        if report.pipettes
        else None,
    ]
    line = "Liquid handling: " + "; ".join(f for f in facts if f) + "."
    return f"{report.description}\n\n{line}" if report.description else line


def map_protocol(
    report: ProtocolReport,
    options: MappingOptions,
    *,
    references: list[str] | None = None,
    known_species: dict[str, str] | None = None,
    known_vessels: dict[str, str] | None = None,
) -> MappedProtocol:
    """Build a self-contained EnzymeML v2 document from the report.

    ``known_species`` and ``known_vessels`` (id -> name) are those of the document
    this will be merged into. A liquid or labware with the name of one of them
    uses it, and a binding to any other id is refused.
    """
    known_species, known_vessels = known_species or {}, known_vessels or {}
    plates = [
        p
        for p in report.plates
        if not options.labware_ids or p.labware_id in options.labware_ids
    ]
    if not plates:
        msg = (
            "The simulated protocol leaves no liquid in any destination labware, so "
            "there are no wells to turn into measurements."
        )
        raise ProtocolMappingError(msg)
    count = sum(len(p.wells) for p in plates)
    if "measurements" in options.include and count > MAX_MEASUREMENTS:
        msg = (
            f"{count} wells are filled; at most {MAX_MEASUREMENTS} can be added at "
            "once. Select fewer destination plates."
        )
        raise ProtocolMappingError(msg)

    curation: list[str] = []
    notes: list[str] = []
    used = {k for p in plates for w in p.wells.values() for k in w.contents}
    sources = [s for s in report.sources if s.key in used]
    bindings = {b.key: b for b in options.sources}
    labware = {x.id: x for x in report.labware}

    vessel_ids, vessels = _vessels(plates, options, labware, known_vessels)
    if vessels:
        notes.append(
            "Vessel volumes are the capacity of one well, not the filled volume."
        )
    if len(set(vessel_ids.values())) > 1 and "species" in options.include:
        notes.append(
            "A species in several vessels is assigned to the first; EnzymeML allows "
            "one vessel per species."
        )
    homes = {
        key: vessel_ids[plate.labware_id]
        for plate in reversed(plates)
        if plate.labware_id in vessel_ids
        for well in plate.wells.values()
        for key in well.contents
    }
    species_ids, small_molecules, proteins = _species(
        sources,
        bindings,
        homes,
        known_species,
        curation,
        create="species" in options.include,
    )

    measurements: list[dict[str, Any]] = []
    if "measurements" in options.include:
        measurements = _add_measurements(
            plates,
            sources,
            bindings,
            species_ids=species_ids,
            vessel_ids=vessel_ids,
            labware=labware,
            curation=curation,
            notes=notes,
        )
    if not (vessels or small_molecules or proteins or measurements):
        msg = (
            "There is nothing to add: everything selected is left out or already in "
            "the document."
        )
        raise ProtocolMappingError(msg)
    creators, missing = _creators(report.author)
    if missing:
        curation.append(missing)

    document = {
        "name": options.document_name or report.name,
        "version": "2.0",
        "description": _description(report),
        "created": datetime.now(UTC).isoformat(timespec="seconds"),
        "creators": creators,
        "vessels": vessels,
        "proteins": proteins,
        "complexes": [],
        "small_molecules": small_molecules,
        "reactions": [],
        "measurements": measurements,
        "equations": [],
        "parameters": [],
        "references": references or [],
    }
    return MappedProtocol(document, curation, notes)


def _vessels(
    plates: list[Plate],
    options: MappingOptions,
    labware: dict[str, Labware],
    known: dict[str, str],
) -> tuple[dict[str, str], list[dict[str, Any]]]:
    """(vessel id per labware, vessels to create)."""
    bindings = {b.labware_id: b for b in options.vessels}
    by_name: dict[str, list[str]] = {}
    for vid, name in known.items():
        by_name.setdefault(name.casefold(), []).append(vid)
    taken = set(known)
    ids: dict[str, str] = {}
    created = []
    for plate in plates:
        item = labware[plate.labware_id]
        binding = bindings.get(item.id) or VesselBinding(labware_id=item.id)
        if binding.vessel_id:
            if binding.vessel_id not in known:
                msg = f"Vessel “{binding.vessel_id}” is not in the target document."
                raise ProtocolMappingError(msg)
            ids[item.id] = binding.vessel_id
            continue
        if binding.role == "skip":
            continue
        name = (binding.name or "").strip() or default_vessel_name(item)
        if same := by_name.get(name.casefold()):
            # Two plates of one protocol are never the same vessel.
            ids[item.id] = same.pop(0)
            continue
        if "vessels" not in options.include:
            continue
        ids[item.id] = vid = unique_id(_slug(name, "vessel"), taken)
        created.append(
            {
                "id": vid,
                "name": name,
                "volume": item.well_capacity or 0.0,
                "unit": MICROLITRE,
                "constant": True,
            }
        )
    return ids, created


def default_vessel_name(item: Labware) -> str:
    """The label given in the protocol, its variable, or the labware type."""
    return item.label or item.variable or item.name


def _listed(names: list[str], limit: int) -> str:
    return ", ".join(names[:limit]) + ("…" if len(names) > limit else "")


def _known_species_id(
    binding: SourceBinding,
    name: str,
    known_species: dict[str, str],
    by_name: dict[str, str],
) -> str | None:
    """The target document's species that a source is bound to or named after."""
    if not binding.species_id:
        return by_name.get(name.casefold())
    if binding.species_id not in known_species:
        msg = f"Species “{binding.species_id}” is not in the target document."
        raise ProtocolMappingError(msg)
    return binding.species_id


def _species(
    sources: list[Source],
    bindings: dict[str, SourceBinding],
    homes: dict[str, str],
    known_species: dict[str, str],
    curation: list[str],
    *,
    create: bool,
) -> tuple[dict[str, str], list[dict[str, Any]], list[dict[str, Any]]]:
    """Species per source; two sources given the same name are one species.

    ``homes`` is the vessel each source goes into, where there is one. Without
    ``create``, only sources that are known species get an id.
    """
    ids: dict[str, str] = {}
    by_name: dict[tuple[str, str], str] = {}
    existing = {name.casefold(): sid for sid, name in known_species.items() if name}
    taken = set(known_species)
    small_molecules: list[dict[str, Any]] = []
    proteins: list[dict[str, Any]] = []
    unidentified = []
    for source in sources:
        binding = bindings.get(source.key) or SourceBinding(key=source.key)
        if binding.role == "skip":
            continue
        given = (binding.name or "").strip()
        name = given or source.suggested_name or source.name
        if known := _known_species_id(binding, name, known_species, existing):
            ids[source.key] = known
            continue
        if not create:
            continue
        group = (binding.role, name.casefold())
        if group in by_name:
            ids[source.key] = by_name[group]
            continue
        sid = unique_id(_slug(name, "s"), taken)
        ids[source.key] = by_name[group] = sid
        if not (source.declared or given or source.variable):
            unidentified.append(name)
        species = {"id": sid, "name": name, "constant": False}
        if source.key in homes:
            species["vessel_id"] = homes[source.key]
        if binding.role == "protein":
            proteins.append({**species, "constant": True})
        else:
            small_molecules.append(species)
    if unidentified:
        curation.append(
            f"{len(unidentified)} liquid(s) are known only by position ("
            f"{_listed(unidentified, 6)}); say what they are."
        )
    return ids, small_molecules, proteins


def _add_measurements(
    plates: list[Plate],
    sources: list[Source],
    bindings: dict[str, SourceBinding],
    *,
    species_ids: dict[str, str],
    vessel_ids: dict[str, str],
    labware: dict[str, Labware],
    curation: list[str],
    notes: list[str],
) -> list[dict[str, Any]]:
    """The measurements, with their gaps added to ``curation`` and ``notes``."""
    measurements, mixed_units = _measurements(
        plates,
        sources,
        bindings,
        species_ids=species_ids,
        vessel_ids=vessel_ids,
        labware=labware,
    )
    no_stock = [
        s.suggested_name or s.name
        for s in sources
        if s.key in species_ids
        and (s.key not in bindings or bindings[s.key].stock is None)
    ]
    if no_stock:
        curation.append(
            f"No stock concentration given for {_listed(no_stock, 10)}; the initial "
            "concentrations are missing."
        )
    if mixed_units:
        notes.append(mixed_units)
    curation.append(
        "A protocol has no readings, reactions or pH; link the plate-reader file and "
        "add the reaction."
    )
    return measurements


def _well_entries(
    state: Well,
    order: list[str],
    bindings: dict[str, SourceBinding],
    species_ids: dict[str, str],
    mixed_units: set[str],
) -> list[dict[str, Any]]:
    """Species data of one well.

    One entry per species even when several sources hold the same one. Species
    whose stocks have different units are added to ``mixed_units``.
    """
    entries: dict[str, dict[str, Any]] = {}
    incomplete: set[str] = set()
    for key in order:
        amount = state.contents.get(key)
        if not amount:
            continue
        sid = species_ids[key]
        entry = entries.setdefault(sid, {"species_id": sid})
        binding = bindings.get(key)
        if binding is None or binding.stock is None:
            incomplete.add(sid)
            continue
        unit = concentration_unit(binding.stock_unit)
        if entry.get("data_unit", unit) != unit:
            mixed_units.add(sid)
            incomplete.add(sid)
            continue
        entry["data_unit"] = unit
        entry["data_type"] = "concentration"
        entry["initial"] = (
            entry.get("initial", 0.0) + binding.stock * amount / state.volume
        )
    for sid in incomplete:
        entries[sid] = {"species_id": sid}
    for entry in entries.values():
        if "initial" in entry:
            entry["initial"] = float(f"{entry['initial']:.6g}")
    return list(entries.values())


def _measurements(
    plates: list[Plate],
    sources: list[Source],
    bindings: dict[str, SourceBinding],
    *,
    species_ids: dict[str, str],
    vessel_ids: dict[str, str],
    labware: dict[str, Labware],
) -> tuple[list[dict[str, Any]], str | None]:
    order = [s.key for s in sources if s.key in species_ids]
    groups: dict[tuple[Any, ...], str] = {}
    mixed_units: set[str] = set()
    out = []
    prefixes: set[str] = set()
    for plate in plates:
        item = labware[plate.labware_id]
        title = default_vessel_name(item)
        prefix = unique_id(
            vessel_ids.get(plate.labware_id) or _slug(title, "plate"), prefixes
        )
        for well, state in plate.wells.items():
            entries = _well_entries(state, order, bindings, species_ids, mixed_units)
            if not entries:
                continue
            signature = (
                plate.labware_id,
                tuple(sorted((k, round(v, 1)) for k, v in state.contents.items())),
            )
            group = groups.setdefault(signature, f"{prefix}_mix_{len(groups) + 1}")
            measurement: dict[str, Any] = {
                "id": f"{prefix}_{well}",
                "name": f"{title} {well}" if len(plates) > 1 else well,
                "group_id": group,
                "species_data": entries,
            }
            if item.temperature is not None:
                measurement["temperature"] = item.temperature
                measurement["temperature_unit"] = CELSIUS_UNIT
            out.append(measurement)
    if not out:
        msg = (
            "No liquid is a species of the document, so there are no measurements to "
            "add. Add species as well, or choose existing ones."
        )
        raise ProtocolMappingError(msg)
    note = (
        f"{', '.join(sorted(mixed_units))}: stocks are given in different units, so no "
        "initial concentration was calculated."
        if mixed_units
        else None
    )
    return out, note


# ── adding to an existing document ──────────────────────────────────────────


@dataclass
class MergeSummary:
    """The merged document, and what is new in it."""

    document: dict[str, Any]
    vessels: list[str]
    species: list[str]
    measurements: int


_SPECIES_COLLECTIONS = ("small_molecules", "proteins", "complexes")


def merge_into(current: dict[str, Any], mapped: dict[str, Any]) -> MergeSummary:
    """Add a mapped protocol to a v2 document without changing what it has.

    ``mapped`` must come from :func:`map_protocol` with this document's species and
    vessels, which settles what is reused and which ids are free. Measurements
    that clash get a new id, so importing twice cannot overwrite the first import.
    """
    merged = copy.deepcopy(current)
    mapped = copy.deepcopy(mapped)
    for collection in (*_SPECIES_COLLECTIONS, "vessels", "measurements"):
        merged[collection] = merged.get(collection) or []

    for collection in (*_SPECIES_COLLECTIONS, "vessels"):
        merged[collection].extend(mapped.get(collection) or [])
    new_species = [
        species["id"]
        for collection in _SPECIES_COLLECTIONS
        for species in mapped.get(collection) or []
    ]

    taken = {str(m.get("id")) for m in merged["measurements"]}
    group_taken = {str(m.get("group_id")) for m in merged["measurements"]}
    groups: dict[str, str] = {}
    for measurement in mapped["measurements"]:
        measurement["id"] = unique_id(measurement["id"], taken)
        group = measurement["group_id"]
        if group not in groups:
            groups[group] = unique_id(group, group_taken)
        measurement["group_id"] = groups[group]
        merged["measurements"].append(measurement)

    references = merged.get("references") or []
    merged["references"] = [
        *references,
        *(r for r in mapped.get("references") or [] if r not in references),
    ]
    return MergeSummary(
        merged,
        [v["id"] for v in mapped["vessels"]],
        new_species,
        len(mapped["measurements"]),
    )
