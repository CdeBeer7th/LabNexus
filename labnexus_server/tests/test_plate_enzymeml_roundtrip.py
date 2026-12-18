"""Round-trip conformance suite over the real vendor exports in ``files/readers``.

Parametrised per file so a regression names the instrument that broke rather
than turning the whole suite red. Files are located relative to the repository
root; if ``files/readers`` is absent the suite skips rather than fails, so a
checkout without the sample data still runs green.

Two schema tests exist deliberately:

* :func:`test_document_validates_against_shipped_schema` proves the mapper
  emits EnzymeML v2 that passes the very schema the frontend compiles into AJV,
  so soft and hard validation agree.
* :func:`test_version_pattern_is_satisfiable` guards the specific defect that
  used to make that impossible: the document ``version`` pattern had been
  JSON-encoded twice, demanding literal quote characters inside the value, so
  no version string could satisfy it and every document failed soft validation.
  The specs are generated upstream by ``mdmodels`` and vendored here, so a
  re-vendored spec could reintroduce it silently -- this test is the tripwire.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest
from jsonschema import Draft202012Validator
from labnexus_plate_parsers import SpectrometerModel as Model
from labnexus_plate_parsers import parse

from labnexus_server.plate_bridge import (
    Calibration,
    MappingError,
    check_file,
    observable_key,
    to_enzymeml_v2,
)


def _repository_root() -> Path:
    """Walk upward looking for the checkout that holds ``files/readers``."""
    for candidate in [Path.cwd(), *Path(__file__).resolve().parents]:
        if (candidate / "files" / "readers").is_dir():
            return candidate
    pytest.skip("files/readers not found; sample instrument exports unavailable")
    raise AssertionError  # unreachable, keeps type checkers happy


ROOT = _repository_root()
READERS = ROOT / "files" / "readers"
SPEC_PATH = ROOT / "files" / "specs" / "enzymeml-v2.json"

#: Intended instrument per sample export.
#:
#: NOTE ``sparkcontrol_megellan_highthroughput.xlsx``: the name says
#: SparkControl but the content is a Magellan grid-format export (it carries the
#: ``<>`` marker in the first rows). It parses only as ``tecanMagellan``. Every
#: supported xlsx model advertises the same ``*.xlsx`` pattern, so the registry
#: cannot disambiguate and the caller's ``model`` choice is authoritative.
CASES: dict[str, Model] = {
    "BioTek_Epoch2.xlsx": Model.biotekEpoch2,
    "megellan/magellan_processedmaybe.xlsx": Model.tecanMagellan,
    "megellan/SLA01P01_assay.xlsx": Model.tecanMagellan,
    "megellan/SLA01P01_ELISA.xlsx": Model.tecanMagellan,
    "megellan/SLA01P01_OD.xlsx": Model.tecanMagellan,
    "megellan/sparkcontrol_megellan_highthroughput.xlsx": Model.tecanMagellan,
    "miltiskan_skyhigh/Francel-A6-F6 @ 340 2024-02-21 15-19-14.xlsx": Model.multiSkanSkyHigh,
    "miltiskan_skyhigh/Francel_A2-F2 @ 340 2024-02-21 11-37-35.xlsx": Model.multiSkanSkyHigh,
    "miltiskan_skyhigh/Multiskan Sky.xlsx": Model.multiSkanSkyHigh,
    "multiskan_spectrum_1500.txt": Model.multiskanSpectrum1500,
    "sample_spectrostar_nano.xlsx": Model.spectroStarNano,
    "spectra_max_190.txt": Model.spectraMax190,
    "tecan_spark/NAD1.xlsx": Model.tecanSpark,
    "tecan_spark/NAD2.xlsx": Model.tecanSpark,
    "tecan_spark/NAD3.xlsx": Model.tecanSpark,
    "tecan_spark/NAD4.xlsx": Model.tecanSpark,
    "tecan_spark/NAD5.xlsx": Model.tecanSpark,
    "tecan_spark/NAD6.xlsx": Model.tecanSpark,
    "tecan_spark/NAD7.xlsx": Model.tecanSpark,
    "tecan_spark/tekan_spark.xlsx": Model.tecanSpark,
}

#: Exports that cannot currently be parsed, with the reason.
KNOWN_PARSE_GAPS: dict[str, str] = {
    "megellan/magellan_processedmaybe.xlsx": (
        "third Magellan layout: wells as rows, timepoints as columns, with neither "
        "the 'Well positions' header of the long format nor the '<>' marker of the "
        "grid format"
    ),
}

#: Exports that parse but cannot be mapped, with the reason.
KNOWN_MAPPING_GAPS: dict[str, str] = {
    "multiskan_spectrum_1500.txt": (
        "domain is an iteration index, not an elapsed-time axis; EnzymeML "
        "MeasurementData.time would have to be fabricated"
    ),
}

MAPPABLE = [
    name
    for name in CASES
    if name not in KNOWN_PARSE_GAPS and name not in KNOWN_MAPPING_GAPS
]


@pytest.fixture(scope="session")
def shipped_schema() -> dict[str, Any]:
    """The cached v2 JSON-Schema the frontend serves to AJV."""
    if not SPEC_PATH.is_file():
        pytest.skip(f"{SPEC_PATH} not found")
    return json.loads(SPEC_PATH.read_text(encoding="utf-8"))


@pytest.fixture(scope="session")
def shipped_validator(shipped_schema: dict[str, Any]) -> Draft202012Validator:
    """Validator built from the schema exactly as shipped."""
    return Draft202012Validator(shipped_schema)


def _read(name: str) -> tuple[bytes, str]:
    """Read one sample export, skipping if it is missing."""
    path = READERS / name
    if not path.is_file():
        pytest.skip(f"{name} not present")
    return path.read_bytes(), path.name


@pytest.mark.parametrize("name", list(KNOWN_PARSE_GAPS))
def test_known_parse_gap_still_fails_with_a_clear_error(name: str) -> None:
    """An unsupported layout raises a descriptive error, not a silent mis-parse.

    Pinning this matters: the dangerous outcome is not a raise but a parse that
    succeeds and returns the wrong numbers.
    """
    data, file_name = _read(name)
    with pytest.raises(ValueError, match="Magellan|header|column"):
        parse(CASES[name], data, file_name)


@pytest.mark.parametrize("name", list(KNOWN_MAPPING_GAPS))
def test_known_mapping_gap_is_refused_not_fabricated(name: str) -> None:
    """A non-time domain is refused rather than mapped onto a time axis."""
    data, file_name = _read(name)
    parsed = parse(CASES[name], data, file_name)
    with pytest.raises(MappingError, match="fabricate a time course"):
        to_enzymeml_v2(parsed, document_name=file_name)


@pytest.mark.parametrize("name", MAPPABLE)
def test_full_conformance_sequence(
    name: str,
    shipped_validator: Draft202012Validator,
) -> None:
    """Every check passes for every mappable export."""
    data, file_name = _read(name)
    report = check_file(data, file_name, CASES[name], shipped_validator, label=name)
    failures = {
        outcome.name: outcome.detail
        for outcome in report.outcomes
        if outcome.passed is False
    }
    assert not failures, f"{name}: {failures}"


@pytest.mark.parametrize("name", MAPPABLE)
def test_numeric_fidelity_is_exact(name: str) -> None:
    """Every parsed reading reaches the document as an exactly equal float.

    Run independently of the check sequence so a fidelity regression is its own
    test failure -- this is the check that catches a unit rescale, a transposed
    plate map, or an off-by-one time axis.
    """
    data, file_name = _read(name)
    parsed = parse(CASES[name], data, file_name)
    result = to_enzymeml_v2(parsed, document_name=file_name)

    expected: set[tuple[str, float, float]] = set()
    for index, group in enumerate(parsed.measurement_groups):
        if group.device_control.measurement_type.value == "temperature":
            continue
        key = observable_key(group, index)
        if group.domain is None:
            for series in group.series:
                if series.value is not None:
                    expected.add((f"{series.location}|{key}", 0.0, float(series.value)))
            continue
        if (group.domain.unit or "").lower() not in {"s", "min", "h"}:
            continue
        for series in group.series:
            for time, value in zip(
                group.domain.values,
                series.values or [],
                strict=False,
            ):
                if value is not None:
                    expected.add((f"{series.location}|{key}", float(time), float(value)))

    actual = {
        (f"{m['name']}|{e['species_id']}", float(t), float(d))
        for m in result.document["measurements"]
        for e in m["species_data"]
        for t, d in zip(e["time"], e["data"], strict=True)
    }
    assert actual == expected, (
        f"{name}: {len(expected - actual)} point(s) lost, "
        f"{len(actual - expected)} unexpected"
    )


@pytest.mark.parametrize("name", MAPPABLE)
def test_document_validates_against_shipped_schema(
    name: str,
    shipped_validator: Draft202012Validator,
) -> None:
    """The mapper emits EnzymeML v2 the frontend's own schema accepts."""
    data, file_name = _read(name)
    result = to_enzymeml_v2(parse(CASES[name], data, file_name), document_name=file_name)
    errors = [
        f"{list(e.path)}: {e.message}"
        for e in shipped_validator.iter_errors(result.document)
    ]
    assert not errors, f"{name}: {errors[:3]}"


def test_version_pattern_is_satisfiable(shipped_schema: dict[str, Any]) -> None:
    """The document ``version`` pattern must accept an actual version string.

    Regression guard. The vendored spec once carried
    ``'"^(\\d+)\\.\\d+$"'`` -- the regex JSON-encoded twice -- which demands
    literal quote characters inside the value, so no version string matched and
    every document failed soft validation in the frontend.
    """
    pattern = shipped_schema["properties"]["version"]["pattern"]
    assert '"' not in pattern, (
        f"version pattern {pattern!r} contains literal quote characters; it was "
        "probably JSON-encoded twice and can never match"
    )
    assert re.match(pattern, "2.0"), f"version pattern {pattern!r} rejects '2.0'"


def test_one_well_becomes_one_measurement() -> None:
    """Two labels over one plate yield one measurement per well, not per series."""
    data, file_name = _read("megellan/sparkcontrol_megellan_highthroughput.xlsx")
    parsed = parse(Model.tecanMagellan, data, file_name)
    result = to_enzymeml_v2(parsed, document_name=file_name)

    wells = {s.location for g in parsed.measurement_groups for s in g.series}
    assert len(parsed.measurement_groups) == 2
    assert len(result.document["measurements"]) == len(wells)
    assert all(
        len(m["species_data"]) == 2 for m in result.document["measurements"]
    ), "each well should carry one series per label"


def test_identity_gap_is_reported_not_invented() -> None:
    """Uncurated species identities are flagged for the operator."""
    data, file_name = _read("tecan_spark/NAD1.xlsx")
    result = to_enzymeml_v2(parse(Model.tecanSpark, data, file_name))
    assert any("identity" in item for item in result.requires_curation)
    assert any("optical" in item for item in result.requires_curation)
    assert "(identity not curated)" in result.document["small_molecules"][0]["name"]


def test_species_map_binds_a_curated_identity() -> None:
    """Supplying a species map replaces the synthesised id and clears the flag."""
    data, file_name = _read("tecan_spark/NAD1.xlsx")
    parsed = parse(Model.tecanSpark, data, file_name)
    key = observable_key(parsed.measurement_groups[0], 0)
    result = to_enzymeml_v2(parsed, species_map={key: "NADH"})
    assert result.document["small_molecules"][0]["id"] == "NADH"
    assert not any("identity" in item for item in result.requires_curation)


def test_calibration_converts_absorbance_to_concentration() -> None:
    """A calibration changes both the data_type and the emitted unit."""
    data, file_name = _read("tecan_spark/NAD1.xlsx")
    parsed = parse(Model.tecanSpark, data, file_name)
    key = observable_key(parsed.measurement_groups[0], 0)
    micromolar = {
        "id": "umol / l",
        "name": "umol / l",
        "base_units": [
            {"kind": "mole", "exponent": 1, "multiplier": 1.0, "scale": -6.0},
            {"kind": "litre", "exponent": -1, "multiplier": 1.0, "scale": 0.0},
        ],
    }
    calibration = Calibration(species_id="NADH", slope=3.421e-3, unit=micromolar)

    raw = to_enzymeml_v2(parsed, document_name=file_name)
    calibrated = to_enzymeml_v2(
        parsed,
        document_name=file_name,
        calibrations={key: calibration},
    )

    raw_entry = raw.document["measurements"][0]["species_data"][0]
    cal_entry = calibrated.document["measurements"][0]["species_data"][0]
    assert raw_entry["data_type"] == "absorbance"
    assert cal_entry["data_type"] == "concentration"
    assert cal_entry["data_unit"]["name"] == "umol / l"
    assert cal_entry["data"][0] == pytest.approx(raw_entry["data"][0] / 3.421e-3)


def test_temperature_group_is_not_emitted_as_a_species() -> None:
    """A temperature trace becomes Measurement.temperature, not species_data."""
    data, file_name = _read("miltiskan_skyhigh/Multiskan Sky.xlsx")
    parsed = parse(Model.multiSkanSkyHigh, data, file_name)
    result = to_enzymeml_v2(parsed, document_name=file_name)

    species_ids = {s["id"] for s in result.document["small_molecules"]}
    assert not any("temperature" in sid for sid in species_ids)
    assert any("temperature" in r for r in result.refusals)
    assert result.document["measurements"][0]["temperature"] is not None
    assert result.document["measurements"][0]["temperature_unit"]["name"] == "C"


def test_hand_edited_export_is_flagged_as_broken_provenance() -> None:
    """A SkanIt workbook whose results sheet was overwritten by hand still maps,
    but the audit says the chain of provenance is broken (parser fallback)."""
    fixture = (
        ROOT / "vendor" / "labnexus_plate_parsers" / "tests" / "fixtures"
        / "multiskansky_reworked_wessels.xlsx"
    )
    if not fixture.is_file():
        pytest.skip("plate-parsers submodule not checked out")
    parsed = parse(Model.multiSkanSkyHigh, fixture.read_bytes(), fixture.name)
    result = to_enzymeml_v2(parsed)
    audit = result.as_dict()
    assert audit["hand_edited_source"] is True
    assert audit["provenance"]["status"] == "hand_edited"
    assert any(c.startswith("broken provenance") for c in result.requires_curation)
    assert result.document["measurements"], "the raw data is still recovered"

    clean = to_enzymeml_v2(parse(Model.multiSkanSkyHigh, (fixture.parent / "multiskansky.xlsx").read_bytes(), "multiskansky.xlsx"))
    assert clean.as_dict()["hand_edited_source"] is False
