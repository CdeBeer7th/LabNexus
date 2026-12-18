"""Batch initial-rate extraction from progress curves.

A multi-substrate initial-rate study turns every well into one number: the
slope of the early, linear part of its progress curve, converted to a rate of
product formation and usually normalised to the amount of enzyme. Done one well
at a time in a popover, the window chosen for each well is never recorded and
two people analysing the same plate get different tables. This module applies
**one window rule to every measurement**, records the window it used per well,
and returns a rate table that the algebraic fitter (:mod:`.rate_fit`) consumes.

Pipeline per measurement
------------------------

1. Pick the observed series (``signal_species``, else the first series with
   data) and convert its time axis to ``time_unit``.
2. Choose the window:

   ``fixed``
       every point with ``t_start <= t <= t_end``.
   ``auto``
       the longest window starting at the earliest admissible point whose
       linear fit has ``R^2 >= r2_threshold`` and at least ``min_points``
       points. If no window from the first point qualifies (a mixing artefact
       or a short lag), up to ``max_start_skip`` leading points are skipped,
       earliest start first. A well where nothing qualifies gets the shortest
       window and is flagged, never silently accepted.

3. Ordinary least-squares slope with its standard error.
4. **Blank subtraction** at slope level: the mean slope of the blank wells
   (``group_id`` starting with ``blank`` by default) is subtracted, and its
   standard error added in quadrature. Blanks themselves use the median
   sample window when the rule finds none, because a flat blank has an R^2
   near zero by construction.
5. **Signal to concentration.** A concentration series only changes unit. An
   absorbance series goes through Beer-Lambert, ``dc/dt = (dA/dt) / (eps l)``,
   then is divided by the **coupling factor**: the moles of reporter turned
   over per mole of the reaction being measured. In the pyrophosphate assay
   of Wessels (2025) each PPi oxidises two NADH, so the factor is 2.
   ``signal_direction="decrease"`` flips the sign for a consumed reporter.
6. **Protein normalisation** (optional): divide by the enzyme concentration
   (a constant, or each well's ``initial`` value of ``protein_id``) to give a
   specific rate, e.g. umol min^-1 mg^-1.

The engine is pure NumPy so it can run under ``run_blocking``.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Literal

import numpy as np

from .unit_strings import unit_definition
from .units import DIMENSIONLESS, Unit, UnitError, parse_unit

WindowMode = Literal["fixed", "auto"]
Direction = Literal["increase", "decrease"]

#: ``data_type`` values Beer-Lambert applies to.
_OPTICAL = frozenset({"absorbance"})
#: ``data_type`` values that already are concentrations.
_CONCENTRATION = frozenset({"concentration", "amount"})


class RateError(ValueError):
    """Raised when the options cannot be applied to the document at all."""


@dataclass
class WindowRule:
    """How to choose the linear window of each progress curve."""

    mode: WindowMode = "auto"
    t_start: float | None = None
    """Fixed mode: window start. Auto mode: ignore points before this time."""
    t_end: float | None = None
    """Fixed mode: window end. Auto mode: never extend past this time."""
    min_points: int = 5
    r2_threshold: float = 0.98
    max_start_skip: int = 3

    def as_dict(self) -> dict[str, Any]:
        """JSON form, echoed into the stored table."""
        return {
            "mode": self.mode,
            "t_start": self.t_start,
            "t_end": self.t_end,
            "min_points": self.min_points,
            "r2_threshold": self.r2_threshold,
            "max_start_skip": self.max_start_skip,
        }


@dataclass
class RateOptions:
    """Options for :func:`extract_initial_rates`."""

    window: WindowRule = field(default_factory=WindowRule)
    signal_species: str | None = None
    measurement_ids: list[str] | None = None
    time_unit: str = "min"

    blanks: Literal["auto", "none"] | list[str] = "auto"
    """``auto``: measurements whose ``group_id`` starts with ``blank``."""

    signal_direction: Direction = "increase"
    extinction_coefficient: float | None = None
    """Molar absorptivity in ``extinction_unit`` (e.g. NADH 6.22 per mM per cm)."""
    extinction_unit: str = "1 / mM / cm"
    path_length_cm: float | None = None
    coupling_factor: float = 1.0
    """Reporter moles per mole of reaction measured (2 for 2 NADH : 1 PPi)."""

    concentration_unit: str = "mM"
    """Unit of the volumetric rate's concentration (rate is per ``time_unit``)."""

    protein_id: str | None = None
    """Normalise by each measurement's ``initial`` value of this species."""
    protein_concentration: float | None = None
    protein_unit: str = "mg / ml"
    specific_rate_unit: str = "umol / min / mg"

    def as_dict(self) -> dict[str, Any]:
        """JSON form, echoed into the stored table."""
        return {
            "window": self.window.as_dict(),
            "signal_species": self.signal_species,
            "measurement_ids": self.measurement_ids,
            "time_unit": self.time_unit,
            "blanks": self.blanks,
            "signal_direction": self.signal_direction,
            "extinction_coefficient": self.extinction_coefficient,
            "extinction_unit": self.extinction_unit,
            "path_length_cm": self.path_length_cm,
            "coupling_factor": self.coupling_factor,
            "concentration_unit": self.concentration_unit,
            "protein_id": self.protein_id,
            "protein_concentration": self.protein_concentration,
            "protein_unit": self.protein_unit,
            "specific_rate_unit": self.specific_rate_unit,
        }


@dataclass
class LinearFit:
    """An ordinary least-squares line through part of a progress curve."""

    slope: float
    intercept: float
    slope_stderr: float | None
    r_squared: float | None
    n_points: int
    t_start: float
    t_end: float


@dataclass
class RateRow:
    """One measurement's initial rate."""

    measurement_id: str
    name: str
    group_id: str | None
    is_blank: bool
    species_id: str
    data_type: str
    window: LinearFit | None
    blank_corrected_slope: float | None
    rate: float | None
    rate_stderr: float | None
    specific_rate: float | None
    specific_rate_stderr: float | None
    concentrations: dict[str, dict[str, Any]]
    flags: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        """JSON form of the row."""
        window = self.window
        return {
            "measurement_id": self.measurement_id,
            "name": self.name,
            "group_id": self.group_id,
            "is_blank": self.is_blank,
            "species_id": self.species_id,
            "data_type": self.data_type,
            "window": (
                {
                    "t_start": window.t_start,
                    "t_end": window.t_end,
                    "n_points": window.n_points,
                    "slope": window.slope,
                    "slope_stderr": window.slope_stderr,
                    "intercept": window.intercept,
                    "r_squared": window.r_squared,
                }
                if window
                else None
            ),
            "blank_corrected_slope": self.blank_corrected_slope,
            "rate": self.rate,
            "rate_stderr": self.rate_stderr,
            "specific_rate": self.specific_rate,
            "specific_rate_stderr": self.specific_rate_stderr,
            "concentrations": self.concentrations,
            "flags": self.flags,
        }


@dataclass
class RateTable:
    """The rate table plus the rule that produced it."""

    rows: list[RateRow]
    options: RateOptions
    time_unit: str
    signal_unit: str
    rate_unit: str
    specific_rate_unit: str | None
    blank_slope: float | None
    blank_slope_stderr: float | None
    blank_ids: list[str]
    notes: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        """JSON form, as stored and returned by the API."""
        return {
            "options": self.options.as_dict(),
            "time_unit": self.time_unit,
            "signal_unit": self.signal_unit,
            "rate_unit": self.rate_unit,
            "specific_rate_unit": self.specific_rate_unit,
            "blank_slope": self.blank_slope,
            "blank_slope_stderr": self.blank_slope_stderr,
            "blank_ids": self.blank_ids,
            "rows": [row.as_dict() for row in self.rows],
            "notes": self.notes,
            "warnings": self.warnings,
        }


def linear_fit(t: np.ndarray, y: np.ndarray) -> LinearFit:
    """Ordinary least squares ``y = slope t + intercept`` with the slope's SE."""
    n = int(t.size)
    t_mean, y_mean = float(t.mean()), float(y.mean())
    sxx = float(np.sum((t - t_mean) ** 2))
    if n < 2 or sxx == 0:
        return LinearFit(0.0, y_mean, None, None, n, float(t[0]), float(t[-1]))
    slope = float(np.sum((t - t_mean) * (y - y_mean)) / sxx)
    intercept = y_mean - slope * t_mean
    residuals = y - (slope * t + intercept)
    ssr = float(np.sum(residuals**2))
    sst = float(np.sum((y - y_mean) ** 2))
    r2 = 1.0 - ssr / sst if sst > 0 else None
    stderr = math.sqrt(ssr / (n - 2) / sxx) if n > 2 else None
    return LinearFit(slope, intercept, stderr, r2, n, float(t[0]), float(t[-1]))


def choose_window(
    t: np.ndarray, y: np.ndarray, rule: WindowRule
) -> tuple[LinearFit | None, list[str]]:
    """Apply a window rule to one progress curve; returns the fit and flags."""
    flags: list[str] = []
    mask = np.ones(t.size, dtype=bool)
    if rule.t_start is not None:
        mask &= t >= rule.t_start - 1e-12
    if rule.t_end is not None:
        mask &= t <= rule.t_end + 1e-12
    t_in, y_in = t[mask], y[mask]

    if rule.mode == "fixed":
        if t_in.size < 2:
            return None, ["fewer than two points inside the fixed window"]
        fit = linear_fit(t_in, y_in)
        if fit.r_squared is not None and fit.r_squared < rule.r2_threshold:
            flags.append(f"R2 {fit.r_squared:.4f} below threshold {rule.r2_threshold}")
        return fit, flags

    min_points = max(int(rule.min_points), 3)
    if t_in.size < min_points:
        return None, [f"fewer than {min_points} points available"]
    for skip in range(max(int(rule.max_start_skip), 0) + 1):
        best: LinearFit | None = None
        for end in range(skip + min_points, t_in.size + 1):
            fit = linear_fit(t_in[skip:end], y_in[skip:end])
            if fit.r_squared is not None and fit.r_squared >= rule.r2_threshold:
                best = fit
        if best is not None:
            if skip:
                flags.append(f"first {skip} point(s) skipped to reach the R2 threshold")
            return best, flags
        if skip + min_points >= t_in.size:
            break
    fit = linear_fit(t_in[:min_points], y_in[:min_points])
    flags.append(
        f"no window reached R2 >= {rule.r2_threshold}; the first {min_points} points "
        "were used and the rate should be checked",
    )
    return fit, flags


def _as_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) else None


def _unit(text: str) -> Unit:
    try:
        return parse_unit(unit_definition(text))
    except UnitError as exc:
        msg = f"unit {text!r}: {exc}"
        raise RateError(msg) from exc


def _pick_series(
    measurement: dict[str, Any], species: str | None
) -> dict[str, Any] | None:
    for entry in measurement.get("species_data") or []:
        if entry.get("is_simulated"):
            continue
        if species is not None and entry.get("species_id") != species:
            continue
        if entry.get("data") and entry.get("time"):
            return entry
    return None


def _concentrations(
    measurement: dict[str, Any], skip: str
) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for entry in measurement.get("species_data") or []:
        species_id = str(entry.get("species_id") or "")
        if not species_id:
            continue
        if species_id == skip and str(entry.get("data_type")) not in _CONCENTRATION:
            continue
        initial = _as_float(entry.get("initial"))
        if initial is None:
            continue
        unit = entry.get("data_unit") or {}
        out[species_id] = {
            "value": initial,
            "unit": unit.get("name") if isinstance(unit, dict) else None,
            "unit_definition": unit if isinstance(unit, dict) else None,
        }
    return out


def extract_initial_rates(
    document: dict[str, Any], options: RateOptions | None = None
) -> RateTable:
    """Extract one initial rate per measurement with a single window rule.

    Raises:
        RateError: If an absorbance series is to be converted without an
            extinction coefficient and path length, if units are unreadable, or
            if nothing in the document has a usable series.
    """
    options = options or RateOptions()
    notes: list[str] = []
    warnings: list[str] = []
    time_target = _unit(options.time_unit)
    concentration_target = _unit(options.concentration_unit)

    measurements = list(document.get("measurements") or [])
    if options.measurement_ids is not None:
        wanted = set(options.measurement_ids)
        measurements = [m for m in measurements if str(m.get("id")) in wanted]
        missing = wanted - {str(m.get("id")) for m in measurements}
        if missing:
            notes.append(
                f"requested measurements not in the document: {sorted(missing)}"
            )

    if options.blanks == "auto":
        blank_ids = {
            str(m.get("id"))
            for m in measurements
            if str(m.get("group_id") or "").lower().startswith("blank")
        }
    elif options.blanks == "none":
        blank_ids = set()
    else:
        blank_ids = set(options.blanks)

    # --- windows and raw slopes --------------------------------------------
    rows: list[RateRow] = []
    signal_units: set[str] = set()
    data_types: set[str] = set()
    curves: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    for measurement in measurements:
        measurement_id = str(measurement.get("id"))
        entry = _pick_series(measurement, options.signal_species)
        if entry is None:
            notes.append(
                f"measurement {measurement_id!r} has no "
                f"{options.signal_species or 'observed'} series; skipped",
            )
            continue
        time_unit = parse_unit(entry.get("time_unit"))
        factor = (
            time_unit.conversion_to(time_target)
            if time_unit is not DIMENSIONLESS
            else 1.0
        )
        t = np.asarray([_as_float(v) for v in entry["time"]], dtype=float) * factor
        y = np.asarray([_as_float(v) for v in entry["data"]], dtype=float)
        finite = np.isfinite(t) & np.isfinite(y)
        order = np.argsort(t[finite])
        t, y = t[finite][order], y[finite][order]
        curves[measurement_id] = (t, y)
        is_blank = measurement_id in blank_ids
        rule = options.window
        fit, flags = choose_window(t, y, rule)
        unit = entry.get("data_unit") or {}
        signal_units.add(str(unit.get("name") if isinstance(unit, dict) else "") or "")
        data_type = str(entry.get("data_type") or "concentration")
        data_types.add(data_type)
        rows.append(
            RateRow(
                measurement_id=measurement_id,
                name=str(measurement.get("name") or measurement_id),
                group_id=measurement.get("group_id"),
                is_blank=is_blank,
                species_id=str(entry.get("species_id")),
                data_type=data_type,
                window=fit,
                blank_corrected_slope=None,
                rate=None,
                rate_stderr=None,
                specific_rate=None,
                specific_rate_stderr=None,
                concentrations=_concentrations(
                    measurement, str(entry.get("species_id"))
                ),
                flags=flags,
            ),
        )
    if not rows:
        msg = "no measurement has a usable time series for initial-rate extraction"
        raise RateError(msg)
    if len(data_types) > 1:
        msg = (
            f"the selected series mix data types {sorted(data_types)}; pick one species"
        )
        raise RateError(msg)
    if len(signal_units) > 1:
        warnings.append(
            f"series are recorded in different units {sorted(signal_units)}"
        )
    data_type = data_types.pop()

    # Blanks: a flat line has R^2 ~ 0, so a blank the rule rejects takes the
    # median sample window instead of the shortest one.
    sample_windows = [r.window for r in rows if not r.is_blank and r.window]
    if sample_windows:
        median_start = float(np.median([w.t_start for w in sample_windows]))
        median_end = float(np.median([w.t_end for w in sample_windows]))
        for row in rows:
            if row.is_blank and any("R2" in f for f in row.flags):
                t, y = curves[row.measurement_id]
                fixed = WindowRule(mode="fixed", t_start=median_start, t_end=median_end)
                fit, _ = choose_window(t, y, fixed)
                if fit is not None:
                    row.window = fit
                    row.flags = [
                        f"blank: median sample window {median_start:g}-{median_end:g} "
                        f"{options.time_unit} used (a flat blank never meets an R2 rule)",
                    ]

    blank_slopes = [r.window.slope for r in rows if r.is_blank and r.window]
    blank_slope = float(np.mean(blank_slopes)) if blank_slopes else None
    blank_sem = (
        float(np.std(blank_slopes, ddof=1) / math.sqrt(len(blank_slopes)))
        if len(blank_slopes) > 1
        else None
    )
    if blank_ids and not blank_slopes:
        warnings.append("blank wells were requested but none has a usable series")
    if blank_slope is not None:
        notes.append(
            f"mean blank slope {blank_slope:.6g} per {options.time_unit} from "
            f"{len(blank_slopes)} blank(s) subtracted from every slope",
        )

    # --- signal -> concentration rate ---------------------------------------
    sign = -1.0 if options.signal_direction == "decrease" else 1.0
    if options.coupling_factor <= 0:
        msg = "coupling_factor must be positive"
        raise RateError(msg)
    if data_type in _OPTICAL:
        if not options.extinction_coefficient or not options.path_length_cm:
            msg = (
                "absorbance series need extinction_coefficient and path_length_cm to "
                "become concentration rates (Beer-Lambert)"
            )
            raise RateError(msg)
        # eps [1/(conc*cm)] * l [cm] gives absorbance per unit concentration.
        eps_unit = _unit(options.extinction_unit)
        per_concentration = _unit(f"1 / {options.concentration_unit} / cm")
        eps = options.extinction_coefficient * eps_unit.conversion_to(per_concentration)
        signal_to_concentration = 1.0 / (eps * options.path_length_cm)
        signal_unit = "absorbance"
        notes.append(
            f"Beer-Lambert: rate = slope / ({eps:g} per {options.concentration_unit} per "
            f"cm x {options.path_length_cm:g} cm) / coupling factor "
            f"{options.coupling_factor:g}",
        )
    elif data_type in _CONCENTRATION:
        units = {r.measurement_id: _series_unit(document, r) for r in rows}
        first = next(iter(units.values()))
        try:
            signal_to_concentration = first.conversion_to(concentration_target)
        except UnitError as exc:
            msg = f"series unit cannot be expressed in {options.concentration_unit}: {exc}"
            raise RateError(msg) from exc
        signal_unit = first.name
        if options.coupling_factor != 1.0:
            notes.append(f"coupling factor {options.coupling_factor:g} applied")
    else:
        msg = (
            f"data_type {data_type!r} has no defined conversion to a concentration; "
            "supply a calibrated concentration series"
        )
        raise RateError(msg)
    scale = sign * signal_to_concentration / options.coupling_factor

    rate_unit = f"{options.concentration_unit} / {options.time_unit}"
    specific_unit = None
    specific_factor = None
    if options.protein_id or options.protein_concentration:
        specific_unit = options.specific_rate_unit
        # rate [conc/time] / protein [mass/volume] -> requested specific unit.
        base = _unit(rate_unit)
        protein = _unit(options.protein_unit)
        target = _unit(options.specific_rate_unit)
        if _nonzero(target.dimension) != _nonzero(_divide(base, protein)):
            msg = (
                f"specific_rate_unit {options.specific_rate_unit!r} is not "
                f"({rate_unit}) / ({options.protein_unit})"
            )
            raise RateError(msg)
        specific_factor = base.factor / protein.factor / target.factor

    for row in rows:
        if row.window is None:
            continue
        slope = row.window.slope - (blank_slope or 0.0)
        row.blank_corrected_slope = slope
        variance = (row.window.slope_stderr or 0.0) ** 2 + (blank_sem or 0.0) ** 2
        stderr = math.sqrt(variance) if row.window.slope_stderr is not None else None
        row.rate = slope * scale
        row.rate_stderr = abs(stderr * scale) if stderr is not None else None
        if specific_factor is None or row.is_blank:
            continue
        amount: float | None = options.protein_concentration
        if options.protein_id:
            entry = row.concentrations.get(options.protein_id)
            amount = entry["value"] if entry else None
            if entry and entry.get("unit_definition") and amount is not None:
                try:
                    amount = amount * parse_unit(
                        entry["unit_definition"]
                    ).conversion_to(
                        _unit(options.protein_unit),
                    )
                except UnitError:
                    row.flags.append("protein concentration unit not convertible")
                    amount = None
        if not amount:
            row.flags.append("no protein concentration: specific rate not computed")
            continue
        row.specific_rate = row.rate * specific_factor / amount
        row.specific_rate_stderr = (
            row.rate_stderr * specific_factor / amount
            if row.rate_stderr is not None
            else None
        )

    flagged = [r.measurement_id for r in rows if r.flags and not r.is_blank]
    if flagged:
        warnings.append(
            f"{len(flagged)} measurement(s) need a look (window rule not met or data "
            f"missing): {flagged[:10]}",
        )

    return RateTable(
        rows=rows,
        options=options,
        time_unit=options.time_unit,
        signal_unit=signal_unit,
        rate_unit=rate_unit,
        specific_rate_unit=specific_unit,
        blank_slope=blank_slope,
        blank_slope_stderr=blank_sem,
        blank_ids=sorted(blank_ids),
        notes=notes,
        warnings=warnings,
    )


def _divide(a: Unit, b: Unit) -> Any:
    """Dimension of ``a / b``."""
    from .units import Dimension

    exps: dict[str, float] = dict(a.dimension.exponents)
    for kind, exponent in b.dimension.exponents:
        exps[kind] = exps.get(kind, 0.0) - exponent
    return Dimension(exponents=tuple(sorted((k, v) for k, v in exps.items() if v != 0)))


def _nonzero(dimension: Any) -> tuple[tuple[str, float], ...]:
    """A dimension's signature without zero or dimensionless entries."""
    return tuple(
        sorted(
            (k, v) for k, v in dimension.exponents if v != 0 and k != "dimensionless"
        )
    )


def _series_unit(document: dict[str, Any], row: RateRow) -> Unit:
    for measurement in document.get("measurements") or []:
        if str(measurement.get("id")) != row.measurement_id:
            continue
        for entry in measurement.get("species_data") or []:
            if entry.get("species_id") == row.species_id:
                return parse_unit(entry.get("data_unit"))
    return DIMENSIONLESS


__all__ = [
    "LinearFit",
    "RateError",
    "RateOptions",
    "RateRow",
    "RateTable",
    "WindowRule",
    "choose_window",
    "extract_initial_rates",
    "linear_fit",
]
