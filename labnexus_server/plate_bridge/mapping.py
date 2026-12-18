"""Forward mapping from ``UnifiedPlateReaderOutput`` to an EnzymeML v2 document.

This is the step the platform is missing. Uploads are parsed to
``UnifiedPlateReaderOutput`` and stored beside the raw bytes, and a
spectrometer-*link* record associates a parsed file with an EnzymeML document,
but nothing converts the well series into EnzymeML ``Measurement`` /
``MeasurementData``. Without that conversion the instrument data and the
experimental document stay in separate worlds and no kinetics can be fitted
from an upload.

Mapping model
-------------

A microplate well is one reaction vessel, so **one well becomes one EnzymeML
``Measurement``**. A ``MeasurementGroup`` is one *observable* (a wavelength, a
label such as ``OD700`` or ``mScarlet``), so a group contributes **one
``MeasurementData`` entry per well**. A file with two labels over 96 wells
therefore yields 96 measurements each holding 2 series -- not 192 measurements.

What the instrument cannot tell you
-----------------------------------

A plate reader reports *where* and *how much*, never *what*. No parsed group
carries a chemical identity: identity has to come from the wavelength, the
vendor's label string, or the operator. This module therefore synthesises a
species id from the label/wavelength and records it in
:attr:`MappingResult.requires_curation` rather than pretending the identity is
known. Pass ``species_map`` to bind observables to real species ids.

Likewise absorbance is not a concentration. Series are emitted with
``data_type="absorbance"`` unless a :class:`Calibration` is supplied, and the
kinetics engine deliberately refuses to fit an uncalibrated optical series
rather than treating AU as µM.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from labnexus_plate_parsers import (
    MeasurementGroup,
    MeasurementType,
    UnifiedPlateReaderOutput,
)

#: EnzymeML ``UnitDefinition`` for seconds.
SECOND_UNIT: dict[str, Any] = {
    "id": "s",
    "name": "s",
    "base_units": [{"kind": "second", "exponent": 1, "multiplier": 1.0, "scale": 0.0}],
}

#: EnzymeML ``UnitDefinition`` for a unitless optical reading (AU, RFU).
DIMENSIONLESS_UNIT: dict[str, Any] = {
    "id": "dimensionless",
    "name": "dimensionless",
    "base_units": [
        {"kind": "dimensionless", "exponent": 1, "multiplier": 1.0, "scale": 0.0},
    ],
}

#: EnzymeML ``UnitDefinition`` for degrees Celsius.  ``celsius`` is a member of
#: the v2 ``UnitType`` enum, so the trace does not need converting to kelvin.
CELSIUS_UNIT: dict[str, Any] = {
    "id": "C",
    "name": "C",
    "base_units": [{"kind": "celsius", "exponent": 1, "multiplier": 1.0, "scale": 0.0}],
}

#: Domain units accepted as a real elapsed-time axis.
_TIME_UNITS = {
    "s", "sec", "second", "seconds",
    "min", "minute", "minutes",
    "h", "hour", "hours",
}

#: Seconds per unit of the accepted time units.
_TO_SECONDS = {
    "s": 1.0, "sec": 1.0, "second": 1.0, "seconds": 1.0,
    "min": 60.0, "minute": 60.0, "minutes": 60.0,
    "h": 3600.0, "hour": 3600.0, "hours": 3600.0,
}

#: ``data_type`` emitted per instrument measurement type.  EnzymeML v2's
#: ``DataTypes`` enum has no turbidity member, so turbidity groups are refused
#: rather than relabelled as absorbance -- they are a different observable.
_DATA_TYPE = {
    MeasurementType.ULTRAVIOLET_ABSORBANCE: "absorbance",
    MeasurementType.FLUORESCENCE: "fluorescence",
    MeasurementType.LUMINESCENCE: "fluorescence",
}


class MappingError(ValueError):
    """Raised when a parsed output cannot be mapped to EnzymeML v2 at all."""


@dataclass(frozen=True)
class Calibration:
    """A linear optical calibration: ``signal = slope * concentration + intercept``.

    Supplying one turns an optical series into a ``concentration`` series, which
    is what the kinetics engine needs. Without it the series stays as recorded.
    """

    species_id: str
    slope: float
    unit: dict[str, Any]
    intercept: float = 0.0

    def to_concentration(self, signal: float) -> float:
        """Convert one signal reading to a concentration."""
        return (signal - self.intercept) / self.slope


@dataclass
class MappingResult:
    """An EnzymeML v2 document plus an audit trail of what the mapping did."""

    document: dict[str, Any]
    notes: list[str] = field(default_factory=list)
    refusals: list[str] = field(default_factory=list)
    """Groups deliberately not mapped, each with the reason."""
    requires_curation: list[str] = field(default_factory=list)
    """Facts the instrument could not supply and a human must fill in."""
    points_in: int = 0
    points_out: int = 0
    points_dropped: int = 0
    provenance: dict[str, Any] | None = None
    """Set when the parser found the source file edited by hand (see
    ``custom_info["provenance"]``): the readings were recovered, but the file is
    no longer the instrument's primary record."""

    @property
    def lossless(self) -> bool:
        """Whether every readable data point reached the document."""
        return self.points_in == self.points_out + self.points_dropped

    def as_dict(self) -> dict[str, Any]:
        """Return a JSON-serialisable summary, excluding the document itself."""
        return {
            "notes": self.notes,
            "refusals": self.refusals,
            "requires_curation": self.requires_curation,
            "points_in": self.points_in,
            "points_out": self.points_out,
            "points_dropped": self.points_dropped,
            "lossless": self.lossless,
            "provenance": self.provenance,
            "hand_edited_source": bool(
                self.provenance and self.provenance.get("status") == "hand_edited"
            ),
        }


def _slug(text: str) -> str:
    """Reduce a label to a safe EnzymeML identifier."""
    cleaned = re.sub(r"[^0-9a-zA-Z]+", "_", text).strip("_")
    return cleaned or "observable"


def observable_key(group: MeasurementGroup, index: int) -> str:
    """Derive a stable identifier for what a measurement group observes.

    Preference order is the vendor's own label (``OD700``, ``mScarlet``,
    ``Label1``), then the measurement type with its detector wavelength, then
    the group's position. The wavelength is included because two groups in one
    file routinely differ only by it.

    Args:
        group: The measurement group.
        index: Its position in ``measurement_groups``, used as a last resort.

    Returns:
        An identifier suitable for use as a species id after slugging.
    """
    if group.analytical_method_identifier:
        return _slug(group.analytical_method_identifier)
    kind = group.device_control.measurement_type.value
    wavelength = group.device_control.detector_wavelength
    if wavelength is not None:
        return _slug(f"{kind}_{wavelength.value:g}{wavelength.unit}")
    return _slug(f"{kind}_group{index}")


def _time_axis(group: MeasurementGroup) -> tuple[list[float], dict[str, Any]] | None:
    """Return the group's time axis in seconds, or ``None`` if it has none."""
    domain = group.domain
    if domain is None:
        return None
    unit = (domain.unit or "").strip().lower()
    if unit not in _TIME_UNITS:
        return None
    factor = _TO_SECONDS[unit]
    return [float(v) * factor for v in domain.values], SECOND_UNIT


def to_enzymeml_v2(
    output: UnifiedPlateReaderOutput,
    *,
    species_map: dict[str, str] | None = None,
    calibrations: dict[str, Calibration] | None = None,
    document_name: str | None = None,
    well_volume: tuple[float, dict[str, Any]] | None = None,
    version: str = "2.0",
) -> MappingResult:
    """Map a parsed plate-reader output onto an EnzymeML v2 document.

    Args:
        output: The parsed instrument output.
        species_map: Maps an :func:`observable_key` to a curated species id. Any
            observable not present here gets a synthesised id, recorded in
            ``requires_curation``.
        calibrations: Maps an observable key to a :class:`Calibration`; the
            mapped series is emitted as ``concentration`` instead of the raw
            optical ``data_type``.
        document_name: Document name; defaults to the source file name.
        well_volume: ``(value, UnitDefinition)`` for a single well. Plate-reader
            exports do not carry it, but EnzymeML requires a vessel volume, so
            when omitted the vessel is emitted with volume ``0.0`` and flagged
            in ``requires_curation`` -- a detectable placeholder rather than an
            invented number.
        version: Document version string.

    Returns:
        The document plus an audit trail of notes, refusals and curation gaps.

    Raises:
        MappingError: If no group in the output can be mapped.
    """
    species_map = species_map or {}
    calibrations = calibrations or {}
    notes: list[str] = []
    refusals: list[str] = []
    curation: list[str] = []
    points_in = 0
    points_out = 0
    points_dropped = 0

    metadata = output.metadata
    source_name = metadata.file.file_name or "plate reader upload"
    provenance = (metadata.custom_info or {}).get("provenance")
    if provenance and provenance.get("status") == "hand_edited":
        edited = ", ".join(provenance.get("edited_sheets") or []) or "a results sheet"
        recovered = ", ".join(provenance.get("data_recovered_from") or []) or "raw data"
        curation.append(
            f"broken provenance: the source file was edited by hand ({edited} no "
            f"longer has the instrument's layout). Readings were recovered from "
            f"{recovered}, but the file is not the instrument's primary record and "
            "nothing in it records who changed what. Upload the original export if "
            "it still exists",
        )

    # --- instrument-level temperature traces --------------------------------
    # EnzymeML's Measurement.temperature is a scalar, so a recorded trace is
    # reduced to its mean.  The reduction is reported rather than silent.
    temperatures: list[float] = []
    for group in output.measurement_groups:
        if group.device_control.measurement_type is MeasurementType.TEMPERATURE:
            for series in group.series:
                temperatures.extend(
                    float(v) for v in (series.values or []) if v is not None
                )
        for auxiliary in group.auxiliary:
            if "temp" in auxiliary.name.lower():
                temperatures.extend(
                    float(v) for v in auxiliary.values if v is not None
                )
    mean_temperature = sum(temperatures) / len(temperatures) if temperatures else None
    if mean_temperature is not None:
        notes.append(
            f"temperature recorded as a trace over {len(temperatures)} points; "
            "EnzymeML stores a scalar per measurement, so the mean "
            f"({mean_temperature:.2f} C) was used and the trace is not preserved",
        )

    # --- wells -> measurements ----------------------------------------------
    wells: dict[str, dict[str, Any]] = {}
    species_used: dict[str, str] = {}
    endpoint_groups: list[str] = []

    for index, group in enumerate(output.measurement_groups):
        kind = group.device_control.measurement_type
        key = observable_key(group, index)

        if kind is MeasurementType.TEMPERATURE:
            refusals.append(
                f"group {index} ({key}): temperature is an environmental trace, not a "
                "species; folded into Measurement.temperature instead of species_data",
            )
            continue

        data_type = _DATA_TYPE.get(kind)
        if data_type is None:
            refusals.append(
                f"group {index} ({key}): measurement_type {kind.value!r} has no "
                "EnzymeML data_type equivalent",
            )
            continue

        axis = _time_axis(group)
        if axis is None and group.domain is not None:
            refusals.append(
                f"group {index} ({key}): domain is {group.domain.name!r} in "
                f"{group.domain.unit!r}, which is not an elapsed-time axis; mapping "
                "it onto MeasurementData.time would fabricate a time course, so the "
                "group was skipped",
            )
            continue

        calibration = calibrations.get(key)
        species_id = calibration.species_id if calibration else species_map.get(key, key)
        if calibration is None and key not in species_map:
            curation.append(
                f"species identity of observable {key!r} is unknown: the instrument "
                "reports signal and location only",
            )
        species_used[species_id] = key

        if calibration is not None:
            emitted_type = "concentration"
            emitted_unit = calibration.unit
        else:
            emitted_type = data_type
            emitted_unit = DIMENSIONLESS_UNIT
            curation.append(
                f"observable {key!r} is optical ({data_type}); supply a Calibration to "
                "obtain concentrations, as the kinetics engine will not fit "
                "uncalibrated signal",
            )

        if axis is None:
            endpoint_groups.append(key)

        for series in group.series:
            location = series.location
            if axis is None:
                if series.value is None:
                    continue
                points_in += 1
                raw_values = [float(series.value)]
                times = [0.0]
                time_unit = SECOND_UNIT
            else:
                times_all, time_unit = axis
                raw = series.values or []
                points_in += len(raw)
                pairs = [
                    (t, float(val))
                    for t, val in zip(times_all, raw, strict=False)
                    if val is not None
                ]
                points_dropped += len(raw) - len(pairs)
                if not pairs:
                    continue
                times = [t for t, _ in pairs]
                raw_values = [val for _, val in pairs]

            values = (
                [calibration.to_concentration(val) for val in raw_values]
                if calibration is not None
                else raw_values
            )
            points_out += len(values)

            measurement = wells.setdefault(
                location,
                {
                    "id": f"well_{_slug(location)}",
                    "name": location,
                    "species_data": [],
                },
            )
            entry: dict[str, Any] = {
                "species_id": species_id,
                "data": values,
                "time": times,
                "data_unit": emitted_unit,
                "time_unit": time_unit,
                "data_type": emitted_type,
                "is_simulated": False,
            }
            if series.group_identifier:
                measurement["group_id"] = series.group_identifier
            measurement["species_data"].append(entry)
            if mean_temperature is not None:
                measurement["temperature"] = mean_temperature
                measurement["temperature_unit"] = CELSIUS_UNIT

    if not wells:
        detail = "; ".join(refusals) or "no measurement groups present"
        msg = f"nothing in this output maps to EnzymeML v2 ({detail})"
        raise MappingError(msg)

    if endpoint_groups:
        notes.append(
            f"endpoint observable(s) {sorted(set(endpoint_groups))} have no time axis; "
            "each well stored as a single point at t=0",
        )

    has_groups = any(
        series.group_identifier
        for group in output.measurement_groups
        for series in group.series
    )
    if not has_groups:
        curation.append(
            "no replicate structure: the export carries no group identifier per well, "
            "so Measurement.group_id is unset and replicates cannot be pooled",
        )

    # --- vessel -------------------------------------------------------------
    if well_volume is not None:
        volume, volume_unit = well_volume
    else:
        volume, volume_unit = 0.0, DIMENSIONLESS_UNIT
        curation.append(
            "well volume is unknown: plate-reader exports do not record it, so the "
            "vessel volume is a 0.0 placeholder and must be curated",
        )

    created = metadata.experiment.measurement_time or datetime.now().astimezone()
    if not metadata.experiment.measurement_time:
        curation.append(
            "export carries no measurement timestamp; document 'created' is the "
            "import time",
        )
    if points_dropped:
        notes.append(
            f"{points_dropped} null reading(s) dropped along with their timepoints; "
            "EnzymeML data arrays cannot hold nulls",
        )

    document: dict[str, Any] = {
        "name": document_name or source_name,
        "version": version,
        "created": created.isoformat(),
        "creators": [],
        "vessels": [
            {
                "id": "plate",
                "name": metadata.experiment.container_type or "microplate",
                "volume": volume,
                "unit": volume_unit,
                "constant": True,
            },
        ],
        "proteins": [],
        "small_molecules": [
            {
                "id": species_id,
                "name": key if species_id != key else f"{key} (identity not curated)",
                "constant": False,
                "vessel_id": "plate",
            }
            for species_id, key in sorted(species_used.items())
        ],
        "complexes": [],
        "reactions": [],
        "equations": [],
        "parameters": [],
        "measurements": [wells[location] for location in sorted(wells)],
    }

    return MappingResult(
        document=document,
        notes=notes,
        refusals=refusals,
        requires_curation=sorted(set(curation)),
        points_in=points_in,
        points_out=points_out,
        points_dropped=points_dropped,
        provenance=provenance,
    )


__all__ = [
    "CELSIUS_UNIT",
    "DIMENSIONLESS_UNIT",
    "SECOND_UNIT",
    "Calibration",
    "MappingError",
    "MappingResult",
    "observable_key",
    "to_enzymeml_v2",
]
