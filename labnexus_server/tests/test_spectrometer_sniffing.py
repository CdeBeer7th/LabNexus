"""Content-based instrument identification for spectrometer uploads.

``SpectrometerModel`` arrives from the caller and the registry cannot check it:
all six xlsx-capable models advertise the same ``('*.xlsx', '*.xls')`` patterns.
These tests pin the markers against the real exports in ``files/readers`` so a
parser change upstream cannot silently break identification.

The case worth knowing about is ``sparkcontrol_megellan_highthroughput.xlsx``:
its name says SparkControl, its content is a Magellan grid export, and it parses
only as ``tecanMagellan``. Name-based dispatch gets that file wrong.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from labnexus_plate_parsers import SpectrometerModel as Model

from labnexus_server.plate_bridge.sniffing import sniff_model


def _readers_dir() -> Path:
    """Locate ``files/readers``, skipping if the sample exports are absent."""
    for candidate in [Path.cwd(), *Path(__file__).resolve().parents]:
        if (candidate / "files" / "readers").is_dir():
            return candidate / "files" / "readers"
    pytest.skip("files/readers not found; sample instrument exports unavailable")
    raise AssertionError  # unreachable


READERS = _readers_dir()

#: Expected identification for every sample export.
EXPECTED: dict[str, Model] = {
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


def _read(name: str) -> tuple[bytes, str]:
    """Read one sample export, skipping if it is missing."""
    path = READERS / name
    if not path.is_file():
        pytest.skip(f"{name} not present")
    return path.read_bytes(), path.name


@pytest.mark.parametrize(("name", "expected"), sorted(EXPECTED.items()))
def test_every_sample_export_is_identified(name: str, expected: Model) -> None:
    """Each real export is identified from content, with strong confidence."""
    data, file_name = _read(name)
    result = sniff_model(data, file_name)
    assert result.model is expected, f"{name}: {result.evidence}"
    assert result.confidence == "strong"
    assert result.evidence
    assert result.agrees_with(expected)


def test_mislabelled_file_is_identified_by_content_not_name() -> None:
    """A file named for one instrument but exported by another is caught."""
    data, file_name = _read("megellan/sparkcontrol_megellan_highthroughput.xlsx")
    result = sniff_model(data, file_name)
    assert "sparkcontrol" in file_name.lower()
    assert result.model is Model.tecanMagellan
    assert not result.agrees_with(Model.tecanSparkControl)


def test_spark_aliases_are_treated_as_equivalent() -> None:
    """The two Spark entries share a parser, so neither contradicts the other."""
    data, file_name = _read("tecan_spark/NAD1.xlsx")
    result = sniff_model(data, file_name)
    assert result.model is Model.tecanSpark
    assert result.agrees_with(Model.tecanSparkControl)
    assert result.agrees_with(Model.tecanSpark)


def test_wrong_model_for_a_recognised_file_is_reported() -> None:
    """A submitted model contradicted by a strong marker does not agree."""
    data, file_name = _read("BioTek_Epoch2.xlsx")
    result = sniff_model(data, file_name)
    assert not result.agrees_with(Model.multiSkanSkyHigh)


def test_unrecognised_content_never_contradicts_the_caller() -> None:
    """Absence of evidence is not evidence of a mismatch.

    The sniffer advises; it must not be able to reject a valid export from an
    instrument whose markers were never catalogued here.
    """
    result = sniff_model(b"not a spreadsheet at all", "mystery.xlsx")
    assert result.model is None
    assert result.confidence == "unknown"
    assert all(result.agrees_with(model) for model in Model)


def test_unknown_extension_yields_no_candidates() -> None:
    """An extension no parser accepts reports no candidates."""
    result = sniff_model(b"whatever", "notes.docx")
    assert result.model is None
    assert result.candidates == []


def test_text_exports_are_discriminated() -> None:
    """The two ``.txt`` formats are told apart by their header lines."""
    spectramax, name_a = _read("spectra_max_190.txt")
    multiskan, name_b = _read("multiskan_spectrum_1500.txt")
    assert sniff_model(spectramax, name_a).model is Model.spectraMax190
    assert sniff_model(multiskan, name_b).model is Model.multiskanSpectrum1500


def test_latin1_export_does_not_raise_on_decode() -> None:
    """SoftMax Pro writes Latin-1; a strict UTF-8 decode would raise on it."""
    data, file_name = _read("spectra_max_190.txt")
    assert b"\xa1" in data or b"\xb0" in data, "expected a non-UTF-8 byte in this export"
    assert sniff_model(data, file_name).model is Model.spectraMax190
