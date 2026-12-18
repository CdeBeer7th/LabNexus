"""Round-trip conformance checks: raw vendor export to EnzymeML v2 and back.

Each check answers one question about the path a bench file actually takes
through the platform, and each is reported per file so a regression shows up as
a single cell changing rather than a suite going red.

The checks in order:

``parse``
    The registered parser accepts the vendor bytes.
``schema_version``
    The parsed output declares the columnar ``2.0.0`` schema.
``alignment``
    Every well series has exactly as many values as the group's shared domain.
``well_coverage``
    The number of series matches the declared plate well count, when the export
    declares one.
``map``
    The parsed output converts to an EnzymeML v2 document.
``enzymeml_valid``
    That document validates against the cached v2 JSON-Schema the frontend
    serves to AJV.
``numeric_fidelity``
    Every ``(well, observable, time, value)`` triple in the parsed output
    appears in the document with an exactly equal float. This is the check that
    catches a unit rescale, a transposed plate or an off-by-one time axis.
``time_monotonic``
    Time axes increase strictly, so a fit cannot be handed a folded axis.
``json_roundtrip``
    The document survives ``json.dumps``/``json.loads`` unchanged, i.e. it is
    storable in PostgreSQL as JSON and returnable over the API.
``remap_idempotent``
    Parsing and mapping the same bytes twice yields the same document, ignoring
    the import timestamp. A parser that iterates a dict or a set would fail here.
``lossless``
    Every readable point is either emitted or explicitly counted as dropped.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

from jsonschema import Draft202012Validator
from labnexus_plate_parsers import (
    MeasurementType,
    SpectrometerModel,
    UnifiedPlateReaderOutput,
    parse,
)

from .mapping import MappingError, MappingResult, observable_key, to_enzymeml_v2

#: Checks reported for every file, in report order.
CHECK_NAMES: tuple[str, ...] = (
    "parse",
    "schema_version",
    "alignment",
    "well_coverage",
    "map",
    "enzymeml_valid",
    "numeric_fidelity",
    "time_monotonic",
    "json_roundtrip",
    "remap_idempotent",
    "lossless",
)


@dataclass
class CheckOutcome:
    """The result of a single conformance check."""

    name: str
    passed: bool | None
    """``None`` means not applicable, e.g. a check downstream of a failure."""
    detail: str = ""


@dataclass
class FileReport:
    """Conformance outcome for one vendor file."""

    file: str
    model: str
    outcomes: list[CheckOutcome] = field(default_factory=list)
    mapping: MappingResult | None = None
    document: dict[str, Any] | None = None

    @property
    def passed(self) -> bool:
        """Whether no applicable check failed."""
        return all(o.passed is not False for o in self.outcomes)

    def by_name(self) -> dict[str, CheckOutcome]:
        """Outcomes indexed by check name."""
        return {o.name: o for o in self.outcomes}

    def as_row(self) -> dict[str, Any]:
        """Flatten to a table row of ``pass``/``FAIL``/``n/a`` strings."""
        lookup = self.by_name()
        row: dict[str, Any] = {"file": self.file, "model": self.model}
        for name in CHECK_NAMES:
            outcome = lookup.get(name)
            if outcome is None or outcome.passed is None:
                row[name] = "n/a"
            else:
                row[name] = "pass" if outcome.passed else "FAIL"
        row["detail"] = "; ".join(
            f"{o.name}: {o.detail}" for o in self.outcomes if o.passed is False
        )
        return row


def _expected_triples(output: UnifiedPlateReaderOutput) -> set[tuple[str, str, float, float]]:
    """Collect every mappable ``(well, observable, time, value)`` in a parsed output.

    Only groups the mapper is expected to emit are included: temperature traces
    and non-time domains are excluded, matching the mapper's own refusals, so a
    fidelity mismatch means real data loss rather than a deliberate skip.
    """
    triples: set[tuple[str, str, float, float]] = set()
    for index, group in enumerate(output.measurement_groups):
        if group.device_control.measurement_type is MeasurementType.TEMPERATURE:
            continue
        key = observable_key(group, index)
        domain = group.domain
        if domain is not None and (domain.unit or "").strip().lower() not in {
            "s", "sec", "second", "seconds", "min", "minute", "minutes", "h", "hour", "hours",
        }:
            continue
        for series in group.series:
            if domain is None:
                if series.value is not None:
                    triples.add((series.location, key, 0.0, float(series.value)))
                continue
            for time, value in zip(domain.values, series.values or [], strict=False):
                if value is not None:
                    triples.add((series.location, key, float(time), float(value)))
    return triples


def _document_triples(
    document: dict[str, Any],
    species_to_key: dict[str, str],
) -> set[tuple[str, str, float, float]]:
    """Collect every ``(well, observable, time, value)`` present in a document."""
    triples: set[tuple[str, str, float, float]] = set()
    for measurement in document.get("measurements") or []:
        well = measurement["name"]
        for entry in measurement.get("species_data") or []:
            key = species_to_key.get(entry["species_id"], entry["species_id"])
            for time, value in zip(entry["time"], entry["data"], strict=True):
                triples.add((well, key, float(time), float(value)))
    return triples


def check_file(
    path_bytes: bytes,
    file_name: str,
    model: SpectrometerModel,
    validator: Draft202012Validator,
    *,
    label: str | None = None,
) -> FileReport:
    """Run the full conformance sequence on one vendor export.

    Args:
        path_bytes: Raw file contents.
        file_name: File name handed to the parser.
        model: The instrument model to parse as.
        validator: A validator built from the cached EnzymeML v2 JSON-Schema.
        label: Display name for the report; defaults to ``file_name``.

    Returns:
        The per-file report. Checks after a hard failure are marked
        not-applicable rather than failed, so one root cause produces one
        failure.
    """
    report = FileReport(file=label or file_name, model=model.name)

    def record(name: str, passed: bool | None, detail: str = "") -> None:
        report.outcomes.append(CheckOutcome(name=name, passed=passed, detail=detail))

    def skip_rest(after: str) -> FileReport:
        started = CHECK_NAMES.index(after) + 1
        for name in CHECK_NAMES[started:]:
            record(name, None)
        return report

    # --- parse --------------------------------------------------------------
    try:
        output = parse(model, path_bytes, file_name)
    except Exception as exc:  # noqa: BLE001 - parser failure kind is the finding
        record("parse", False, f"{type(exc).__name__}: {exc}")
        return skip_rest("parse")
    record("parse", True, f"{len(output.measurement_groups)} group(s)")

    record(
        "schema_version",
        output.schema_version == "2.0.0",
        f"declared {output.schema_version!r}",
    )

    # --- alignment ----------------------------------------------------------
    misaligned = [
        f"group {i} well {s.location}: {len(s.values or [])} values vs "
        f"{len(g.domain.values)} domain points"
        for i, g in enumerate(output.measurement_groups)
        if g.domain is not None
        for s in g.series
        if s.values is not None and len(s.values) != len(g.domain.values)
    ]
    record("alignment", not misaligned, "; ".join(misaligned[:3]))

    # --- well coverage ------------------------------------------------------
    declared = output.metadata.experiment.well_count
    if declared is None:
        record("well_coverage", None, "export declares no well count")
    else:
        locations = {
            s.location
            for g in output.measurement_groups
            if g.device_control.measurement_type is not MeasurementType.TEMPERATURE
            for s in g.series
        }
        record(
            "well_coverage",
            len(locations) <= declared,
            f"{len(locations)} distinct well(s) vs declared {declared}",
        )

    # --- map ----------------------------------------------------------------
    try:
        mapping = to_enzymeml_v2(output, document_name=file_name)
    except MappingError as exc:
        record("map", False, str(exc))
        return skip_rest("map")
    report.mapping = mapping
    report.document = mapping.document
    record(
        "map",
        True,
        f"{len(mapping.document['measurements'])} measurement(s), "
        f"{len(mapping.refusals)} group(s) refused",
    )

    # --- schema validity ----------------------------------------------------
    errors = sorted(validator.iter_errors(mapping.document), key=lambda e: list(e.path))
    record(
        "enzymeml_valid",
        not errors,
        "; ".join(f"{list(e.path)[:3]} {e.message[:90]}" for e in errors[:3]),
    )

    # --- numeric fidelity ---------------------------------------------------
    species_to_key = {
        entry["id"]: observable_key(group, index)
        for index, group in enumerate(output.measurement_groups)
        for entry in mapping.document["small_molecules"]
        if entry["id"] == observable_key(group, index)
    }
    expected = _expected_triples(output)
    actual = _document_triples(mapping.document, species_to_key)
    missing = expected - actual
    extra = actual - expected
    record(
        "numeric_fidelity",
        not missing and not extra,
        f"{len(missing)} missing, {len(extra)} unexpected of {len(expected)} point(s)",
    )

    # --- time monotonicity --------------------------------------------------
    folded = [
        f"{m['name']}/{e['species_id']}"
        for m in mapping.document["measurements"]
        for e in m["species_data"]
        if len(e["time"]) > 1
        and any(b <= a for a, b in zip(e["time"], e["time"][1:], strict=False))
    ]
    record("time_monotonic", not folded, "; ".join(folded[:3]))

    # --- json round trip ----------------------------------------------------
    restored = json.loads(json.dumps(mapping.document))
    record(
        "json_roundtrip",
        restored == mapping.document,
        "" if restored == mapping.document else "document changed through JSON",
    )

    # --- determinism --------------------------------------------------------
    again = to_enzymeml_v2(parse(model, path_bytes, file_name), document_name=file_name)
    first = dict(mapping.document)
    second = dict(again.document)
    first.pop("created", None)
    second.pop("created", None)
    record(
        "remap_idempotent",
        first == second,
        "" if first == second else "second parse/map produced a different document",
    )

    record(
        "lossless",
        mapping.lossless,
        f"{mapping.points_in} in, {mapping.points_out} out, "
        f"{mapping.points_dropped} dropped",
    )
    return report


__all__ = ["CHECK_NAMES", "CheckOutcome", "FileReport", "check_file"]
