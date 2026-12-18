"""Generic tabular time-course import (CSV / XLSX) with column mapping.

Instrument-agnostic: a table with a time column and one or more value columns
becomes EnzymeML v2 measurements. Two shapes are supported, chosen by
``columns_are``:

``measurements``
    Every value column is one measurement of one species (a plate exported as
    ``Time_min | A01 | B01 | ...``). The column header becomes the measurement
    name; ``species_id``, ``data_type`` and ``unit`` apply to all of them.
``species``
    Every mapped column is one species (``time | 3PG | 2PG | PEP``). Rows are
    split into measurements by ``measurement_column`` when given (a long table
    of many experiments), else the whole table is one measurement.
    ``group_column`` sets ``group_id``.

A table typed or reworked by hand is not an instrument record: every import is
flagged in ``requires_curation`` as having no instrument provenance, so the
document says where its numbers came from. Nothing NMR-specific happens here;
an integrated-concentration table from any technique is just a table.
"""

from __future__ import annotations

import csv
import io
import math
import re
from dataclasses import dataclass, field
from typing import Any, Literal

from .unit_strings import unit_definition
from .units import UnitError

ColumnsAre = Literal["measurements", "species"]

_DATA_TYPES = frozenset(
    {
        "absorbance",
        "amount",
        "concentration",
        "conversion",
        "fluorescence",
        "peakarea",
        "transmittance",
        "turnover",
        "yield",
    }
)


class TableImportError(ValueError):
    """Raised when a table or its mapping cannot be used."""


@dataclass
class SpeciesColumn:
    """How one value column maps onto a species series."""

    column: str
    species_id: str
    unit: str = "mM"
    data_type: str = "concentration"


@dataclass
class TableMapping:
    """Column mapping for :func:`import_table`."""

    time_column: str
    time_unit: str = "s"
    columns_are: ColumnsAre = "measurements"
    # columns_are = "measurements"
    species_id: str | None = None
    unit: str = "dimensionless"
    data_type: str = "absorbance"
    value_columns: list[str] | None = None
    """Restrict to these columns (default: every column except the time,
    measurement and group columns)."""
    # columns_are = "species"
    species_columns: list[SpeciesColumn] = field(default_factory=list)
    measurement_column: str | None = None
    group_column: str | None = None
    sheet: str | None = None
    id_prefix: str = "tbl"


@dataclass
class TableImport:
    """Measurements built from a table, plus an audit."""

    measurements: list[dict[str, Any]]
    species: list[str]
    notes: list[str] = field(default_factory=list)
    requires_curation: list[str] = field(default_factory=list)
    rows_read: int = 0

    def as_dict(self) -> dict[str, Any]:
        """JSON form, excluding the measurements."""
        return {
            "measurement_count": len(self.measurements),
            "species": self.species,
            "rows_read": self.rows_read,
            "notes": self.notes,
            "requires_curation": self.requires_curation,
        }


def read_table(
    content: bytes, file_name: str, sheet: str | None = None
) -> list[list[Any]]:
    """Read a CSV/TSV or XLSX file into rows of cells (header first).

    Raises:
        TableImportError: On an unreadable file or a missing sheet.
    """
    lower = file_name.lower()
    if lower.endswith((".xlsx", ".xlsm")):
        import openpyxl

        try:
            workbook = openpyxl.load_workbook(
                io.BytesIO(content), read_only=True, data_only=True
            )
        except Exception as exc:
            msg = f"cannot open workbook: {exc}"
            raise TableImportError(msg) from exc
        if sheet is not None and sheet not in workbook.sheetnames:
            msg = f"sheet {sheet!r} not found; sheets: {workbook.sheetnames}"
            raise TableImportError(msg)
        worksheet = workbook[sheet] if sheet else workbook[workbook.sheetnames[0]]
        rows = [list(r) for r in worksheet.iter_rows(values_only=True)]
        workbook.close()
    else:
        try:
            text = content.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = content.decode("latin-1")
        try:
            dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t")
        except csv.Error:
            dialect = csv.excel
        rows = [list(r) for r in csv.reader(io.StringIO(text), dialect)]
    rows = [r for r in rows if any(c not in (None, "") for c in r)]
    if len(rows) < 2:
        msg = "the table needs a header row and at least one data row"
        raise TableImportError(msg)
    return rows


def _number(cell: Any) -> float | None:
    if cell is None or cell == "":
        return None
    if isinstance(cell, bool):
        return None
    try:
        value = (
            float(str(cell).strip().replace(",", "."))
            if isinstance(cell, str)
            else float(cell)
        )
    except ValueError:
        return None
    return value if math.isfinite(value) else None


def _slug(text: str) -> str:
    return re.sub(r"[^0-9A-Za-z]+", "_", str(text)).strip("_") or "m"


def _unit(text: str) -> dict[str, Any]:
    try:
        return unit_definition(text)
    except UnitError as exc:
        msg = f"unit {text!r}: {exc}"
        raise TableImportError(msg) from exc


def _series(
    times: list[float | None], values: list[float | None], notes: list[str], label: str
) -> tuple[list[float], list[float]]:
    """Pair, drop blanks, sort, and drop repeated time points (first kept)."""
    pairs = [
        (t, v)
        for t, v in zip(times, values, strict=False)
        if t is not None and v is not None
    ]
    pairs.sort(key=lambda p: p[0])
    out_t: list[float] = []
    out_v: list[float] = []
    repeats = 0
    for t, v in pairs:
        if out_t and t == out_t[-1]:
            repeats += 1
            continue
        out_t.append(t)
        out_v.append(v)
    if repeats:
        notes.append(
            f"{label}: {repeats} repeated time point(s) dropped (first value kept)"
        )
    return out_t, out_v


def import_table(rows: list[list[Any]], mapping: TableMapping) -> TableImport:
    """Build EnzymeML measurements from table rows (see module docstring).

    Raises:
        TableImportError: On a missing column, unknown data type or unit, or a
            table with nothing to import.
    """
    header = [str(h).strip() if h is not None else "" for h in rows[0]]
    body = rows[1:]
    index = {h: i for i, h in enumerate(header) if h}

    def column(name: str | None) -> int | None:
        if name is None:
            return None
        if name not in index:
            msg = f"column {name!r} not found; columns: {[h for h in header if h]}"
            raise TableImportError(msg)
        return index[name]

    time_index = column(mapping.time_column)
    measurement_index = column(mapping.measurement_column)
    group_index = column(mapping.group_column)
    time_def = _unit(mapping.time_unit)
    notes: list[str] = []
    curation = [
        "imported from a table, not an instrument export: there is no instrument "
        "provenance for these numbers (who produced the table, from which raw files, "
        "with which processing). Link or upload the raw data if it exists",
    ]

    def cell(row: list[Any], i: int | None) -> Any:
        return row[i] if i is not None and i < len(row) else None

    measurements: list[dict[str, Any]] = []
    species_used: list[str] = []

    if mapping.columns_are == "measurements":
        if not mapping.species_id:
            msg = "columns_are='measurements' needs species_id"
            raise TableImportError(msg)
        if mapping.data_type not in _DATA_TYPES:
            msg = f"unknown data_type {mapping.data_type!r}"
            raise TableImportError(msg)
        data_def = _unit(mapping.unit)
        reserved = {
            mapping.time_column,
            mapping.measurement_column,
            mapping.group_column,
        }
        names = mapping.value_columns or [h for h in header if h and h not in reserved]
        times = [_number(cell(r, time_index)) for r in body]
        for name in names:
            i = column(name)
            t, v = _series(times, [_number(cell(r, i)) for r in body], notes, name)
            if not t:
                notes.append(f"column {name!r} has no numeric values; skipped")
                continue
            measurements.append(
                {
                    "id": f"{mapping.id_prefix}_{_slug(name)}",
                    "name": name,
                    "species_data": [
                        {
                            "species_id": mapping.species_id,
                            "data": v,
                            "time": t,
                            "data_unit": data_def,
                            "time_unit": time_def,
                            "data_type": mapping.data_type,
                            "is_simulated": False,
                        },
                    ],
                },
            )
        species_used = [mapping.species_id]
    else:
        if not mapping.species_columns:
            msg = "columns_are='species' needs species_columns"
            raise TableImportError(msg)
        for spec in mapping.species_columns:
            if spec.data_type not in _DATA_TYPES:
                msg = f"unknown data_type {spec.data_type!r} for {spec.column!r}"
                raise TableImportError(msg)
        blocks: dict[str, list[list[Any]]] = {}
        groups: dict[str, Any] = {}
        for row in body:
            key = (
                str(cell(row, measurement_index))
                if measurement_index is not None
                else "1"
            )
            if key in ("None", ""):
                continue
            blocks.setdefault(key, []).append(row)
            if group_index is not None and cell(row, group_index) not in (None, ""):
                groups.setdefault(key, str(cell(row, group_index)))
        for key, block in blocks.items():
            times = [_number(cell(r, time_index)) for r in block]
            entries = []
            for spec in mapping.species_columns:
                i = column(spec.column)
                t, v = _series(
                    times,
                    [_number(cell(r, i)) for r in block],
                    notes,
                    f"{key}/{spec.column}",
                )
                if not t:
                    continue
                entries.append(
                    {
                        "species_id": spec.species_id,
                        "initial": v[0]
                        if spec.data_type in ("concentration", "amount")
                        else None,
                        "data": v,
                        "time": t,
                        "data_unit": _unit(spec.unit),
                        "time_unit": time_def,
                        "data_type": spec.data_type,
                        "is_simulated": False,
                    },
                )
            if not entries:
                continue
            name = key if measurement_index is not None else "Imported table"
            measurements.append(
                {
                    "id": f"{mapping.id_prefix}_{_slug(name)}",
                    "name": name,
                    "group_id": groups.get(key),
                    "species_data": entries,
                },
            )
        species_used = [s.species_id for s in mapping.species_columns]
        if any(
            s.data_type in ("concentration", "amount") for s in mapping.species_columns
        ):
            notes.append(
                "each series' initial value was set to its first data point; set the "
                "prepared concentrations if they are known",
            )

    if not measurements:
        msg = "nothing to import: no column produced a numeric series"
        raise TableImportError(msg)
    return TableImport(
        measurements=measurements,
        species=species_used,
        notes=notes,
        requires_curation=curation,
        rows_read=len(body),
    )


__all__ = [
    "SpeciesColumn",
    "TableImport",
    "TableImportError",
    "TableMapping",
    "import_table",
    "read_table",
]
