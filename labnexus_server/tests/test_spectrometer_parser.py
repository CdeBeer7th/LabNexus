from io import BytesIO

import openpyxl
import pytest

from labnexus_server.web.api.spectrometers.multiskansky_structured_parse import (
    parse_multiskan_file,
)
from labnexus_server.web.api.spectrometers.structured_schema import MeasurementType


def _build_multiskan_workbook(
    *,
    wells: tuple[str, ...] = ("A1", "A2"),
    n_readings: int = 3,
    include_time_base_row: bool = True,
) -> BytesIO:
    """Build a minimal, real xlsx workbook matching the 4-sheet shape
    parse_multiskan_file expects (see the module docstring): "General
    information" (kv pairs in cols C/D), "Plate layout" (marked-well grid),
    "Run log" (start time + optional temperature trace), and "Absorbance
    results" (a value block followed by a per-well time block).
    """
    wb = openpyxl.Workbook()

    info_ws = wb.active
    info_ws.title = "General information"
    info_rows = [
        ("Serial number", "SN12345"),
        ("Wavelength(s) [nm]", "340"),
        ("Version", "1.2.3"),
        ("Name", "Multiskan Sky"),
        ("Firmware version", "2.0"),
        ("Measurement type", "Kinetic"),
        ("Assay type", "Absorbance"),
        ("Set temperature", "37 C"),
        ("Plate template", "96 well plate"),
    ]
    for i, (key, val) in enumerate(info_rows, start=1):
        info_ws.cell(i, 3, key)
        info_ws.cell(i, 4, val)

    plate_ws = wb.create_sheet("Plate layout")
    # Row 1: blank row-label header cell, then column numbers 1..len(wells).
    plate_ws.cell(1, 1, None)
    for col_idx in range(1, len(wells) + 1):
        plate_ws.cell(1, col_idx + 1, col_idx)
    # Row 2: single row "A", marking every well as read.
    plate_ws.cell(2, 1, "A")
    for col_idx in range(1, len(wells) + 1):
        plate_ws.cell(2, col_idx + 1, "X")

    run_log_ws = wb.create_sheet("Run log")
    run_log_ws.cell(1, 1, "Start time")
    run_log_ws.cell(1, 3, 45000.5)  # arbitrary Excel serial datetime

    results_ws = wb.create_sheet("Absorbance results")
    # Value block.
    results_ws.cell(1, 1, "Reading")
    for i, well in enumerate(wells):
        results_ws.cell(1, i + 2, well)
    for r in range(n_readings):
        results_ws.cell(r + 2, 1, r + 1)
        for i in range(len(wells)):
            results_ws.cell(r + 2, i + 2, 0.1 * (r + 1) + 0.05 * i)
    # One blank separator row, then the time block header.
    time_header_row = n_readings + 3
    results_ws.cell(time_header_row, 1, "Reading")
    for i, well in enumerate(wells):
        results_ws.cell(time_header_row, i + 2, "Times [s]")
    for r in range(n_readings):
        row = time_header_row + 1 + r
        results_ws.cell(row, 1, r + 1)
        for i in range(len(wells)):
            results_ws.cell(row, i + 2, float(r) + 0.43 * i)
    if include_time_base_row:
        time_base_row = time_header_row + 1 + n_readings
        results_ws.cell(time_base_row, 1, "Time base [s]")
        for i in range(len(wells)):
            results_ws.cell(time_base_row, i + 2, 60)

    buf = BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf


def test_parse_multiskan_file_round_trip() -> None:
    """A real, minimal xlsx workbook (built via openpyxl, not mocked) parses
    into one MeasurementGroup per well, with metadata pulled from the
    'General information' key/value sheet.
    """
    wb_bytes = _build_multiskan_workbook(wells=("A1", "A2"), n_readings=3)

    result = parse_multiskan_file(wb_bytes, "report.xlsx")

    assert result.metadata.device.equipment_serial_number == "SN12345"
    assert result.metadata.file.file_name == "report.xlsx"
    # well_count prefers the "Plate layout" grid extent (1 row x 2 cols here)
    # over the free-text "Plate template" field ("96 well plate") — the two
    # disagreeing is exactly the mismatch case the parser surfaces below.
    assert result.metadata.experiment.well_count == 2
    assert result.metadata.experiment.plate_layout_rows == 1
    assert result.metadata.experiment.plate_layout_columns == 2
    assert result.metadata.custom_info["well_count_mismatch_grid_vs_template"] == {
        "from_plate_layout_grid": 2,
        "from_plate_template_text": 96,
    }

    assert len(result.measurement_groups) == 2
    locations = {g.series[0].location for g in result.measurement_groups}
    assert locations == {"A1", "A2"}
    for group in result.measurement_groups:
        assert (
            group.device_control.measurement_type
            == MeasurementType.ULTRAVIOLET_ABSORBANCE
        )
        assert len(group.series[0].values) == 3
        assert len(group.domain.values) == 3


def test_parse_multiskan_file_well_specific_time_offsets_preserved() -> None:
    """Each well keeps its own true elapsed-time domain (a fixed per-well scan
    offset) rather than being collapsed onto one shared axis across wells.
    """
    wb_bytes = _build_multiskan_workbook(wells=("A1", "A2"), n_readings=3)

    result = parse_multiskan_file(wb_bytes, "report.xlsx")

    by_well = {g.series[0].location: g.domain.values for g in result.measurement_groups}
    assert by_well["A1"] == [0.0, 1.0, 2.0]
    assert by_well["A2"] == [0.43, 1.43, 2.43]


def test_parse_multiskan_file_missing_time_base_row_raises() -> None:
    """Error path: if the sanity-check 'Time base [s]' row isn't where
    expected, the parser must raise rather than silently mis-locate data.
    """
    wb_bytes = _build_multiskan_workbook(include_time_base_row=False)

    with pytest.raises(ValueError, match="Time base"):
        parse_multiskan_file(wb_bytes, "report.xlsx")


def test_parse_multiskan_file_missing_time_block_raises() -> None:
    """Error path: a workbook with only the value block (no second 'Reading'
    header for the per-well time axis) must raise, not silently proceed.
    """
    wb = openpyxl.Workbook()
    info_ws = wb.active
    info_ws.title = "General information"
    info_ws.cell(1, 3, "Serial number")
    info_ws.cell(1, 4, "SN1")

    plate_ws = wb.create_sheet("Plate layout")
    plate_ws.cell(1, 2, 1)
    plate_ws.cell(2, 1, "A")
    plate_ws.cell(2, 2, "X")

    wb.create_sheet("Run log")

    results_ws = wb.create_sheet("Absorbance results")
    results_ws.cell(1, 1, "Reading")
    results_ws.cell(1, 2, "A1")
    results_ws.cell(2, 1, 1)
    results_ws.cell(2, 2, 0.1)

    buf = BytesIO()
    wb.save(buf)
    buf.seek(0)

    with pytest.raises(ValueError, match="Reading / Times"):
        parse_multiskan_file(buf, "report.xlsx")
