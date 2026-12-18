"""Plate design request model shared by the mapping and layout endpoints."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field

from labnexus_server.plate_bridge.layout import (
    LayoutError,
    PlateLayout,
    concentration_from_filename,
    layout_from_transfers,
    ot2_protocol_variables,
    ot2_transfers,
    parse_layout_csv,
    parse_layout_json,
    with_constants,
)


class Stock(BaseModel):
    """A protocol source tube."""

    species_id: str
    concentration: float
    unit: str = "mM"


class FileNameConcentration(BaseModel):
    """A species whose plate-wide concentration is in the file name."""

    species_id: str
    default_unit: str = "mM"


class PlateDesign(BaseModel):
    """Plate design sources; any combination, merged in this order:
    layout (CSV or JSON) <- OT-2 transfers <- file-name and other constants.
    """

    layout_csv: str | None = None
    layout: dict[str, Any] | None = None
    ot2_protocol: str | None = None
    ot2_stocks: dict[str, Stock] = Field(default_factory=dict)
    final_volume_ul: float | None = None
    file_name: str | None = None
    """Source file name to read concentrations from (default: document name)."""
    file_name_concentrations: list[FileNameConcentration] = Field(default_factory=list)
    constants: dict[str, Stock] = Field(default_factory=dict)
    """Plate-wide concentrations by species id (``concentration`` + ``unit``)."""
    proteins: list[str] = Field(default_factory=list)


def build_layout(
    request: PlateDesign, wells: list[str], default_file_name: str | None
) -> tuple[PlateLayout, dict[str, Any]]:
    """Merge every design source in a :class:`PlateDesign` into one layout."""
    layout: PlateLayout | None = None
    provenance: dict[str, Any] = {}
    if request.layout_csv:
        layout = parse_layout_csv(request.layout_csv)
        provenance["layout"] = "csv"
    elif request.layout:
        layout = parse_layout_json(request.layout)
        provenance["layout"] = "json"
    if request.ot2_protocol:
        transfers, unresolved = ot2_transfers(request.ot2_protocol)
        provenance["ot2_variables"] = ot2_protocol_variables(request.ot2_protocol)
        provenance["ot2_transfers"] = [t.__dict__ for t in transfers]
        provenance["ot2_unresolved"] = unresolved
        if not request.final_volume_ul:
            msg = "final_volume_ul is required to turn protocol transfers into concentrations"
            raise LayoutError(msg)
        layout = layout_from_transfers(
            transfers,
            {
                k: (s.species_id, s.concentration, s.unit)
                for k, s in request.ot2_stocks.items()
            },
            request.final_volume_ul,
            base=layout,
        )
        if unresolved:
            layout.notes.extend(unresolved)
    constants = {k: (s.concentration, s.unit) for k, s in request.constants.items()}
    name = request.file_name or default_file_name or ""
    for entry in request.file_name_concentrations:
        found = concentration_from_filename(
            name, entry.species_id, default_unit=entry.default_unit
        )
        if found is None:
            msg = f"file name {name!r} does not name a concentration of {entry.species_id!r}"
            raise LayoutError(msg)
        constants[entry.species_id] = found
        provenance.setdefault("file_name", name)
    if constants:
        layout = with_constants(layout, wells, constants)
    if layout is None:
        msg = "no design given: pass layout_csv, layout, ot2_protocol or constants"
        raise LayoutError(msg)
    layout.proteins.update(request.proteins)
    return layout, provenance


__all__ = ["FileNameConcentration", "PlateDesign", "Stock", "build_layout"]
