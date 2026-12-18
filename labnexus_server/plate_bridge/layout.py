"""Plate design import: per-well concentrations, replicate groups and blanks.

A plate reader records *where* and *how much*, never *what was in the well*.
The experimental design -- which substrate concentrations went into which
well, how much enzyme, which wells are replicates of one condition and which
are blanks -- lives in the operator's layout sheet or liquid-handler protocol.
Without it every well needs its initial conditions typed in by hand, which on a
multi-substrate initial-rate study is hundreds of numbers.

This module reads that design and applies it to an EnzymeML v2 document whose
measurements are wells (the shape :func:`~.mapping.to_enzymeml_v2` emits).

Layout CSV
----------

One row per well. Recognised columns, case-insensitive:

``well``
    Well location (``A1`` or ``A01``). Required.
``group`` / ``group_id`` / ``replicate``
    Replicate group. Wells sharing a value are replicates of one condition and
    get the same ``Measurement.group_id``. Leave the column out (or a cell
    empty) to have wells with identical role and concentrations grouped
    automatically.
``role``
    ``sample`` (default), ``blank`` or ``control``. A blank with no group is
    put in group ``blank``; every blank group id starts with ``blank`` so the
    rate extraction can find them without extra configuration.
``<species> [<unit>]``
    Any other column is a species concentration, the unit in square brackets
    (``CTP [mM]``, ``PPan [mmol / l]``). Prefix the species with ``protein:``
    for an enzyme (``protein:CoaBC [mg / ml]``) so a missing species is
    created as a protein rather than a small molecule.

Lines starting with ``#`` are comments, except ``# key: value`` lines, which
are kept as protocol metadata (instrument, operator, plate id, ...).

The same structure is accepted as JSON::

    {"wells": [{"well": "A1", "group": "g1", "role": "sample",
                "concentrations": {"CTP": {"value": 0.035, "unit": "mM"}},
                "proteins": ["CoaBC"]}],
     "metadata": {"plate": "PPCS-1"}}

Liquid-handler protocols
------------------------

Opentrons OT-2 protocols are Python files. They are never executed here:
:func:`ot2_protocol_variables` reads top-level literal assignments
(``CTP_CONCENTRATIONS = [0.035, 0.07, ...]``) with :mod:`ast` and returns them
as provenance. How those variables map onto wells is protocol-specific code,
so the well map itself still comes from the layout CSV; the variables are
recorded next to it so the design can be checked against the protocol that
ran.
"""

from __future__ import annotations

import ast
import copy
import csv
import io
import re
from dataclasses import dataclass, field
from typing import Any, Literal

from labnexus_server.kinetics.unit_strings import unit_definition
from labnexus_server.kinetics.units import UnitError, parse_unit

Role = Literal["sample", "blank", "control"]

_ROLES: frozenset[str] = frozenset({"sample", "blank", "control"})
_WELL_COLUMNS = ("well", "location", "position")
_GROUP_COLUMNS = ("group", "group_id", "replicate", "replicate_group")
_ROLE_COLUMNS = ("role", "type", "well_type")
_SPECIES_HEADER = re.compile(r"^\s*(?P<id>[^\[\]]+?)\s*(?:\[(?P<unit>[^\]]*)\])?\s*$")
_WELL = re.compile(r"^\s*([A-Za-z]{1,2})\s*0*(\d{1,3})\s*$")

#: ``data_type`` values whose ``data_unit`` is a concentration, so a layout
#: concentration can be stored as the series' ``initial`` without a unit clash.
_CONCENTRATION_TYPES = frozenset({"concentration", "amount"})


class LayoutError(ValueError):
    """Raised when a layout file cannot be read."""


def normalise_well(location: str) -> str:
    """Return a canonical well name: ``a01`` / ``A 1`` / ``A1`` all give ``A1``.

    Locations that do not look like a plate well are returned stripped, so a
    non-standard label still matches itself.
    """
    match = _WELL.match(location or "")
    if match is None:
        return (location or "").strip()
    return f"{match.group(1).upper()}{int(match.group(2))}"


@dataclass
class WellDesign:
    """What went into one well."""

    well: str
    role: Role = "sample"
    group_id: str | None = None
    concentrations: dict[str, tuple[float, str]] = field(default_factory=dict)
    """Species id -> (value, unit text)."""


@dataclass
class PlateLayout:
    """A parsed plate design."""

    wells: dict[str, WellDesign]
    proteins: set[str] = field(default_factory=set)
    """Species ids declared as proteins (``protein:`` prefix)."""
    metadata: dict[str, Any] = field(default_factory=dict)
    notes: list[str] = field(default_factory=list)

    @property
    def species(self) -> list[str]:
        """Every species id the layout assigns a concentration to."""
        seen: dict[str, None] = {}
        for design in self.wells.values():
            for species_id in design.concentrations:
                seen.setdefault(species_id, None)
        return list(seen)

    def as_dict(self) -> dict[str, Any]:
        """JSON-serialisable form, the same shape :func:`parse_layout_json` reads."""
        return {
            "wells": [
                {
                    "well": d.well,
                    "role": d.role,
                    "group": d.group_id,
                    "concentrations": {
                        k: {"value": v, "unit": u}
                        for k, (v, u) in d.concentrations.items()
                    },
                }
                for d in self.wells.values()
            ],
            "proteins": sorted(self.proteins),
            "metadata": self.metadata,
            "notes": self.notes,
        }


def _pick(columns: dict[str, str], names: tuple[str, ...]) -> str | None:
    for name in names:
        if name in columns:
            return columns[name]
    return None


def _role(value: str | None, well: str) -> Role:
    text = (value or "sample").strip().lower() or "sample"
    if text in ("buffer", "background", "blank_well", "no_enzyme"):
        text = "blank"
    if text not in _ROLES:
        msg = f"well {well}: role {value!r} is not one of {sorted(_ROLES)}"
        raise LayoutError(msg)
    return text  # type: ignore[return-value]


def _check_unit(unit: str, header: str) -> None:
    try:
        parse_unit(unit_definition(unit))
    except UnitError as exc:
        msg = f"column {header!r}: {exc}"
        raise LayoutError(msg) from exc


def parse_layout_csv(text: str) -> PlateLayout:
    """Parse a layout CSV (see module docstring for the format).

    Raises:
        LayoutError: On a missing ``well`` column, a duplicate well, an unknown
            role, a non-numeric concentration or an unreadable unit.
    """
    metadata: dict[str, Any] = {}
    body: list[str] = []
    for line in (text or "").splitlines():
        stripped = line.strip()
        if stripped.startswith("#"):
            content = stripped.lstrip("#").strip()
            if ":" in content:
                key, value = content.split(":", 1)
                metadata[key.strip()] = value.strip()
            continue
        if stripped:
            body.append(line)
    if not body:
        msg = "layout is empty"
        raise LayoutError(msg)

    sample = "\n".join(body[:5])
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t")
    except csv.Error:
        dialect = csv.excel
    reader = csv.reader(io.StringIO("\n".join(body)), dialect)
    header = [h.strip() for h in next(reader)]
    lower = {h.lower(): h for h in header}

    well_col = _pick(lower, _WELL_COLUMNS)
    if well_col is None:
        msg = f"layout needs a 'well' column; found {header}"
        raise LayoutError(msg)
    group_col = _pick(lower, _GROUP_COLUMNS)
    role_col = _pick(lower, _ROLE_COLUMNS)
    reserved = {well_col, group_col, role_col}

    species_columns: list[tuple[str, str, str, bool]] = []
    proteins: set[str] = set()
    for column in header:
        if column in reserved or not column:
            continue
        match = _SPECIES_HEADER.match(column)
        if match is None:
            msg = f"cannot read column header {column!r}"
            raise LayoutError(msg)
        species_id = match.group("id").strip()
        is_protein = species_id.lower().startswith("protein:")
        if is_protein:
            species_id = species_id.split(":", 1)[1].strip()
            proteins.add(species_id)
        unit = (match.group("unit") or "").strip()
        if not unit:
            msg = (
                f"column {column!r} has no unit; write it as '{species_id} [mM]' so "
                "the concentration is not ambiguous"
            )
            raise LayoutError(msg)
        _check_unit(unit, column)
        species_columns.append((column, species_id, unit, is_protein))

    index = {h: i for i, h in enumerate(header)}
    rows: list[dict[str, Any]] = []
    for line_no, row in enumerate(reader, start=2):
        if not any(cell.strip() for cell in row):
            continue
        cells = {h: (row[i].strip() if i < len(row) else "") for h, i in index.items()}
        concentrations: dict[str, dict[str, Any]] = {}
        for column, species_id, unit, _ in species_columns:
            raw = cells.get(column, "")
            if raw == "":
                continue
            try:
                number = float(raw)
            except ValueError as exc:
                msg = f"row {line_no}, column {column!r}: {raw!r} is not a number"
                raise LayoutError(msg) from exc
            concentrations[species_id] = {"value": number, "unit": unit}
        rows.append(
            {
                "well": cells[well_col],
                "group": cells.get(group_col) if group_col else None,
                "role": cells.get(role_col) if role_col else None,
                "concentrations": concentrations,
            },
        )
    return _build({"wells": rows, "proteins": sorted(proteins), "metadata": metadata})


def parse_layout_json(payload: dict[str, Any]) -> PlateLayout:
    """Parse the JSON layout form (see module docstring)."""
    if not isinstance(payload, dict) or not isinstance(payload.get("wells"), list):
        msg = "layout JSON needs a 'wells' list"
        raise LayoutError(msg)
    for row in payload["wells"]:
        for species_id, entry in (row.get("concentrations") or {}).items():
            unit = entry.get("unit") if isinstance(entry, dict) else None
            if not unit:
                msg = f"well {row.get('well')}: concentration of {species_id!r} has no unit"
                raise LayoutError(msg)
            _check_unit(str(unit), species_id)
    return _build(payload)


def _build(payload: dict[str, Any]) -> PlateLayout:
    wells: dict[str, WellDesign] = {}
    proteins = set(payload.get("proteins") or [])
    for row in payload["wells"]:
        raw_well = str(row.get("well") or "").strip()
        if not raw_well:
            msg = "a layout row has no well"
            raise LayoutError(msg)
        well = normalise_well(raw_well)
        if well in wells:
            msg = f"well {well} appears twice in the layout"
            raise LayoutError(msg)
        proteins.update(row.get("proteins") or [])
        concentrations: dict[str, tuple[float, str]] = {}
        for species_id, entry in (row.get("concentrations") or {}).items():
            try:
                concentrations[str(species_id)] = (
                    float(entry["value"]),
                    str(entry["unit"]),
                )
            except (KeyError, TypeError, ValueError) as exc:
                msg = f"well {well}: concentration of {species_id!r} is unreadable"
                raise LayoutError(msg) from exc
        group = row.get("group") or row.get("group_id")
        wells[well] = WellDesign(
            well=well,
            role=_role(row.get("role"), well),
            group_id=str(group).strip() if group not in (None, "") else None,
            concentrations=concentrations,
        )
    if not wells:
        msg = "layout has no wells"
        raise LayoutError(msg)

    layout = PlateLayout(
        wells=wells,
        proteins=proteins,
        metadata=dict(payload.get("metadata") or {}),
    )
    _assign_groups(layout)
    return layout


def _assign_groups(layout: PlateLayout) -> None:
    """Give every ungrouped well a group id; identical designs share one.

    Two wells with the same role and the same concentration of every species
    are replicates of one condition by construction, which is the grouping an
    operator would type in by hand.
    """
    ungrouped = [d for d in layout.wells.values() if d.group_id is None]
    if not ungrouped:
        return
    by_signature: dict[tuple[Any, ...], str] = {}
    counter = {"sample": 0, "blank": 0, "control": 0}
    for design in ungrouped:
        signature = (
            design.role,
            tuple(sorted((k, v, u) for k, (v, u) in design.concentrations.items())),
        )
        if signature not in by_signature:
            counter[design.role] += 1
            prefix = {"sample": "g", "blank": "blank", "control": "control"}[
                design.role
            ]
            by_signature[signature] = (
                "blank"
                if design.role == "blank" and counter["blank"] == 1
                else f"{prefix}{counter[design.role]}"
            )
        design.group_id = by_signature[signature]
    layout.notes.append(
        f"{len(ungrouped)} well(s) had no replicate group; wells with identical role "
        f"and concentrations were grouped automatically into {len(set(by_signature.values()))} "
        "group(s)",
    )
    for design in layout.wells.values():
        if design.role == "blank" and not str(design.group_id).startswith("blank"):
            design.group_id = f"blank_{design.group_id}"


def ot2_protocol_variables(source: str) -> dict[str, Any]:
    """Read top-level literal assignments from an Opentrons protocol, safely.

    The file is parsed, never executed: only assignments whose right-hand side
    is a literal (numbers, strings, lists, dicts, tuples) are returned, so a
    protocol cannot run code on the server. ``metadata`` and ``requirements``
    dicts, which every OT-2 protocol declares, come back as-is.

    Raises:
        LayoutError: If the source is not valid Python.
    """
    try:
        tree = ast.parse(source or "")
    except SyntaxError as exc:
        msg = f"protocol is not valid Python: {exc}"
        raise LayoutError(msg) from exc
    variables: dict[str, Any] = {}
    for node in tree.body:
        targets: list[ast.expr] = []
        value: ast.expr | None = None
        if isinstance(node, ast.Assign):
            targets, value = node.targets, node.value
        elif isinstance(node, ast.AnnAssign) and node.value is not None:
            targets, value = [node.target], node.value
        if value is None:
            continue
        try:
            literal = ast.literal_eval(value)
        except (ValueError, TypeError, SyntaxError, MemoryError, RecursionError):
            continue
        for target in targets:
            if isinstance(target, ast.Name):
                variables[target.id] = literal
    return variables


@dataclass
class Transfer:
    """One liquid transfer a protocol performs into a destination well."""

    well: str
    source: str
    volume_ul: float
    line: int


def ot2_transfers(source: str) -> tuple[list[Transfer], list[str]]:
    """Statically extract ``transfer``/``distribute`` calls from an OT-2 protocol.

    The protocol is parsed, never executed. Recognised patterns, which cover
    hand-written protocols such as the Wessels (2025) substrate scripts::

        Ppan1 = source['A1']                       # a named source tube
        Ppan1_CTP1 = [destination['A2']]           # a named destination (list ok)
        p300.transfer(30, Ppan1, Ppan1_CTP1, ...)  # 30 uL of Ppan1 into A2

    Volume, source and destination may be positional or keywords
    (``volume=``, ``source=``, ``dest=``). A destination given inline
    (``destination['B3']``) works too. Anything computed at run time -- loops,
    arithmetic on well names, ``.wells()[i]`` -- cannot be resolved statically
    and is reported in the second return value rather than guessed.

    Returns:
        ``(transfers, unresolved)``: the transfers in source order, and one
        message per call that could not be resolved.

    Raises:
        LayoutError: If the source is not valid Python.
    """
    try:
        tree = ast.parse(source or "")
    except SyntaxError as exc:
        msg = f"protocol is not valid Python: {exc}"
        raise LayoutError(msg) from exc

    def well_names(node: ast.AST | None) -> list[str] | None:
        if isinstance(node, ast.Subscript):
            key = node.slice
            if isinstance(key, ast.Constant) and isinstance(key.value, str):
                return [normalise_well(key.value)]
            return None
        if isinstance(node, ast.List | ast.Tuple):
            names: list[str] = []
            for element in node.elts:
                resolved = well_names(element)
                if resolved is None:
                    return None
                names.extend(resolved)
            return names
        if isinstance(node, ast.Name):
            return wells_of.get(node.id)
        return None

    wells_of: dict[str, list[str]] = {}
    transfers: list[Transfer] = []
    unresolved: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and len(node.targets) == 1:
            target = node.targets[0]
            if isinstance(target, ast.Name):
                resolved = well_names(node.value)
                if resolved is not None:
                    wells_of[target.id] = resolved
    for node in ast.walk(tree):
        if not (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr in ("transfer", "distribute")
        ):
            continue
        args = list(node.args)
        keywords = {k.arg: k.value for k in node.keywords if k.arg}
        volume_node = keywords.get("volume", args[0] if args else None)
        source_node = keywords.get("source", args[1] if len(args) > 1 else None)
        dest_node = keywords.get("dest", args[2] if len(args) > 2 else None)
        try:
            volume = (
                float(ast.literal_eval(volume_node))
                if volume_node is not None
                else None
            )
        except (ValueError, TypeError, SyntaxError):
            volume = None
        source_label = source_node.id if isinstance(source_node, ast.Name) else None
        if source_label is None and source_node is not None:
            names = well_names(source_node)
            source_label = names[0] if names and len(names) == 1 else None
        destinations = well_names(dest_node)
        if volume is None or source_label is None or not destinations:
            unresolved.append(
                f"line {node.lineno}: {node.func.attr}() call could not be resolved "
                "statically (computed volume, source or destination)",
            )
            continue
        for well in destinations:
            transfers.append(
                Transfer(
                    well=well, source=source_label, volume_ul=volume, line=node.lineno
                ),
            )
    return transfers, unresolved


def layout_from_transfers(
    transfers: list[Transfer],
    stocks: dict[str, tuple[str, float, str]],
    final_volume_ul: float,
    *,
    base: PlateLayout | None = None,
) -> PlateLayout:
    """Turn protocol transfers into per-well final concentrations.

    Each transfer of ``v`` uL from a stock at concentration ``c`` into a well of
    final volume ``V`` contributes ``c * v / V``. Contributions of one species
    from several transfers add up.

    Args:
        transfers: From :func:`ot2_transfers`.
        stocks: Source label -> ``(species_id, stock concentration, unit)``. A
            protocol names tubes, not chemicals, and never records the stock
            concentrations, so these come from the operator. Sources not listed
            are reported in ``notes`` and ignored (e.g. a buffer top-up).
        final_volume_ul: Reaction volume per well, in uL.
        base: Optional layout (roles, groups, constant species) to merge into;
            transfer-derived concentrations override its values.

    Raises:
        LayoutError: If ``final_volume_ul`` is not positive.
    """
    if final_volume_ul <= 0:
        msg = "final well volume must be positive"
        raise LayoutError(msg)
    layout = copy.deepcopy(base) if base is not None else PlateLayout(wells={})
    totals: dict[str, dict[str, tuple[float, str]]] = {}
    unknown: set[str] = set()
    for transfer in transfers:
        stock = stocks.get(transfer.source)
        if stock is None:
            unknown.add(transfer.source)
            continue
        species_id, concentration, unit = stock
        well_totals = totals.setdefault(transfer.well, {})
        previous, _ = well_totals.get(species_id, (0.0, unit))
        well_totals[species_id] = (
            previous + concentration * transfer.volume_ul / final_volume_ul,
            unit,
        )
    for well, concentrations in totals.items():
        design = layout.wells.setdefault(well, WellDesign(well=well))
        design.concentrations.update(concentrations)
    if unknown:
        layout.notes.append(
            f"no stock concentration given for protocol source(s) {sorted(unknown)}; "
            "their transfers were not converted to concentrations",
        )
    layout.notes.append(
        f"{len(totals)} well concentration set(s) derived from {len(transfers)} "
        f"protocol transfer(s) at a final volume of {final_volume_ul:g} uL",
    )
    # Wells new to the layout have no group yet; identical designs share one.
    _assign_groups(layout)
    return layout


_FILENAME_VALUE = re.compile(
    r"(?P<int>\d+)(?:[_.,](?P<frac>\d+))?\s*(?P<unit>[munp\u00b5]?M)?(?![A-Za-z0-9])",
)


def concentration_from_filename(
    file_name: str,
    species_id: str,
    *,
    default_unit: str = "mM",
) -> tuple[float, str] | None:
    """Read ``<species>_<value><unit>`` from a file name.

    Plate exports are often named after the condition they hold, with the
    decimal point written as ``_`` because file systems dislike dots:
    ``Run1-CTP_0_0312.xlsx`` is CTP 0.0312 mM, ``Run1_CTP_3 mM.xlsx`` 3 mM and
    ``Run2-ATP_0_5.xlsx`` 0.5 (``default_unit``). Matching is case-insensitive
    on the species id.

    Returns:
        ``(value, unit)``, or ``None`` if the species is not named in the file
        name.
    """
    stem = file_name.rsplit("/", 1)[-1].rsplit(".", 1)[0]
    match = re.search(
        rf"(?:^|[^A-Za-z0-9]){re.escape(species_id)}[\s_-]*",
        stem,
        flags=re.IGNORECASE,
    )
    if match is None:
        return None
    value = _FILENAME_VALUE.match(stem[match.end() :])
    if value is None:
        return None
    number = float(f"{value.group('int')}.{value.group('frac') or '0'}")
    unit = value.group("unit") or default_unit
    return number, unit.replace("\u00b5", "u")


@dataclass
class LayoutResult:
    """A document with a layout applied, plus what the application did."""

    document: dict[str, Any]
    matched_wells: list[str]
    unmatched_layout_wells: list[str]
    measurements_without_design: list[str]
    blank_measurements: list[str]
    created_species: list[str]
    notes: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        """JSON-serialisable summary, excluding the document."""
        return {
            "matched_wells": self.matched_wells,
            "unmatched_layout_wells": self.unmatched_layout_wells,
            "measurements_without_design": self.measurements_without_design,
            "blank_measurements": self.blank_measurements,
            "created_species": self.created_species,
            "notes": self.notes,
        }


def _measurement_well(measurement: dict[str, Any]) -> str:
    """The well a measurement represents: its name, else its ``well_`` id."""
    name = str(measurement.get("name") or "")
    if name:
        return normalise_well(name)
    ident = str(measurement.get("id") or "")
    return normalise_well(ident.removeprefix("well_"))


def apply_layout(document: dict[str, Any], layout: PlateLayout) -> LayoutResult:
    """Apply a plate design to a v2 document whose measurements are wells.

    For every measurement whose well appears in the layout:

    * ``group_id`` is set to the well's replicate group;
    * each species concentration becomes that species' ``initial`` (and
      ``prepared``) value -- on the existing ``MeasurementData`` entry when its
      unit is a concentration, or on a new data-less entry otherwise;
    * species the document does not declare are added (proteins for
      ``protein:`` columns, small molecules otherwise), flagged in ``notes``
      because only their id is known.

    An observed optical series (e.g. NADH at 340 nm, stored as absorbance) keeps
    its unit: its initial concentration is *not* written onto it, because one
    ``MeasurementData`` has one ``data_unit`` and an mM value on an absorbance
    entry would be read as absorbance. The skip is reported.

    The input is not modified.
    """
    updated = copy.deepcopy(document)
    notes = list(layout.notes)
    matched: list[str] = []
    no_design: list[str] = []
    blanks: list[str] = []
    seen_wells: set[str] = set()
    skipped_optical: set[str] = set()

    vessel_id = None
    vessels = updated.get("vessels") or []
    if vessels:
        vessel_id = vessels[0].get("id")

    for measurement in updated.get("measurements") or []:
        well = _measurement_well(measurement)
        design = layout.wells.get(well)
        if design is None:
            no_design.append(str(measurement.get("id")))
            continue
        seen_wells.add(well)
        matched.append(well)
        measurement["group_id"] = design.group_id
        if design.role == "blank":
            blanks.append(str(measurement.get("id")))

        entries = measurement.setdefault("species_data", [])
        by_species = {str(e.get("species_id")): e for e in entries}
        for species_id, (value, unit) in design.concentrations.items():
            definition = unit_definition(unit)
            entry = by_species.get(species_id)
            if entry is None:
                entries.append(
                    {
                        "species_id": species_id,
                        "initial": value,
                        "prepared": value,
                        "data_unit": definition,
                        "data_type": "concentration",
                        "data": [],
                        "time": [],
                        "is_simulated": False,
                    },
                )
                continue
            if (
                str(entry.get("data_type") or "concentration")
                not in _CONCENTRATION_TYPES
            ):
                skipped_optical.add(species_id)
                continue
            try:
                factor = parse_unit(definition).conversion_to(
                    parse_unit(entry.get("data_unit") or definition),
                )
            except UnitError:
                skipped_optical.add(species_id)
                continue
            entry["initial"] = value * factor
            entry["prepared"] = value * factor

    if skipped_optical:
        notes.append(
            f"initial concentration not written onto the observed series of "
            f"{sorted(skipped_optical)}: those series are stored in a signal unit "
            "(e.g. absorbance), and one MeasurementData has one unit. The layout "
            "value is kept in the layout record; the rate extraction reads it from "
            "there",
        )

    declared = {
        str(s.get("id"))
        for key in ("small_molecules", "proteins", "complexes")
        for s in (updated.get(key) or [])
    }
    created: list[str] = []
    for species_id in layout.species:
        if species_id in declared:
            continue
        is_protein = species_id in layout.proteins
        new_species: dict[str, Any] = {
            "id": species_id,
            "name": species_id,
            "constant": is_protein,
            "vessel_id": vessel_id,
        }
        if is_protein:
            new_species["references"] = []
        updated.setdefault("proteins" if is_protein else "small_molecules", []).append(
            new_species
        )
        created.append(species_id)
    if created:
        notes.append(
            f"species {created} were named in the layout but not declared in the "
            "document; added with their id as name. Curate their identity "
            "(ChEBI/UniProt) before deposition",
        )

    unmatched = sorted(set(layout.wells) - seen_wells)
    if unmatched:
        notes.append(
            f"{len(unmatched)} layout well(s) have no measurement in the document "
            f"(e.g. {unmatched[:5]}): the plate export did not contain them",
        )
    if no_design:
        notes.append(
            f"{len(no_design)} measurement(s) have no row in the layout and were left "
            "unchanged",
        )

    return LayoutResult(
        document=updated,
        matched_wells=matched,
        unmatched_layout_wells=unmatched,
        measurements_without_design=no_design,
        blank_measurements=blanks,
        created_species=created,
        notes=notes,
    )


def with_constants(
    layout: PlateLayout | None,
    wells: list[str],
    constants: dict[str, tuple[float, str]],
) -> PlateLayout:
    """Add plate-wide concentrations (e.g. read from the file name) to a layout.

    Every listed well gets each constant unless the layout already gives that
    species a value for the well. With no layout, one is created holding just
    the constants, so ``Run1_CTP_1mM.xlsx`` alone still yields CTP = 1 mM in
    every well.
    """
    result = copy.deepcopy(layout) if layout is not None else PlateLayout(wells={})
    for raw in wells:
        well = normalise_well(raw)
        design = result.wells.setdefault(well, WellDesign(well=well))
        for species_id, value in constants.items():
            design.concentrations.setdefault(species_id, value)
    if constants:
        result.notes.append(
            f"plate-wide concentration(s) applied to {len(wells)} well(s): "
            + ", ".join(f"{k} = {v:g} {u}" for k, (v, u) in constants.items()),
        )
    # Regroup only wells that never had a group; explicit groups stand.
    _assign_groups(result)
    return result


__all__ = [
    "LayoutError",
    "LayoutResult",
    "PlateLayout",
    "Transfer",
    "WellDesign",
    "apply_layout",
    "concentration_from_filename",
    "layout_from_transfers",
    "normalise_well",
    "ot2_protocol_variables",
    "ot2_transfers",
    "parse_layout_csv",
    "parse_layout_json",
    "with_constants",
]
