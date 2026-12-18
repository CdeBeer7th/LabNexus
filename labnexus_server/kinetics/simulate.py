"""Forward simulation of a document's kinetic model.

Integrates the ODE system a v2 document implies (the same assembly the fitter
uses, :func:`~.system.build_system`) for given initial conditions and returns
EnzymeML measurements whose series are flagged ``is_simulated: true``. Two
uses from the case studies:

* **Prediction overlays**: simulate every existing measurement from its own
  initial conditions with the fitted parameters, to plot model against data.
* **Synthetic-data experiments** -- Wessels (2025) generated synthetic
  CoaBC-PPAT time courses with PySCeS, with 2 % multiplicative Gaussian noise,
  to test whether kcat2 and Km,PPanCys could be recovered. ``noise`` does
  exactly that, reproducibly (``seed``).

Simulated series land in **new** measurements, never next to an observed
series of the same species: EnzymeML addresses a ``MeasurementData`` entry by
its ``species_id``, so a second entry for the same species in one measurement
would be ambiguous for every later edit. The fitter already ignores
``is_simulated`` series, so a simulated measurement cannot leak into a fit.
"""

from __future__ import annotations

import copy
from dataclasses import dataclass, field
from typing import Any, Literal

import numpy as np

from .system import SystemError_, build_system
from .unit_strings import unit_definition
from .units import DIMENSIONLESS, UnitError, parse_unit

NoiseKind = Literal["none", "multiplicative", "additive"]


@dataclass
class Condition:
    """One simulated experiment."""

    initial: dict[str, float]
    """Species id -> initial concentration in ``unit``; unlisted species are 0."""
    times: list[float]
    """Output times in ``time_unit``; the integration starts at ``times[0]``."""
    name: str | None = None
    unit: str | None = None
    """Concentration unit of ``initial`` (default: the system's unit)."""
    time_unit: str | None = None
    group_id: str | None = None


@dataclass
class SimulationOptions:
    """Options for :func:`simulate_document`."""

    parameters: dict[str, float] = field(default_factory=dict)
    """Override parameter values by symbol (default: stored ``value``, else
    ``initial_value``)."""
    noise: NoiseKind = "none"
    noise_level: float = 0.0
    """``multiplicative``: relative SD (0.02 = 2 %). ``additive``: absolute SD
    in the output concentration unit."""
    seed: int = 0
    species: list[str] | None = None
    """Species to emit; default every non-constant species in the system."""
    id_prefix: str = "sim"


@dataclass
class SimulationResult:
    """New measurements plus what went into them."""

    measurements: list[dict[str, Any]]
    parameters: dict[str, float]
    concentration_unit: str
    time_unit: str
    notes: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        """JSON form (the measurements are included)."""
        return {
            "measurements": self.measurements,
            "parameters": self.parameters,
            "concentration_unit": self.concentration_unit,
            "time_unit": self.time_unit,
            "notes": self.notes,
        }


def _unit_dict(document: dict[str, Any], name: str) -> dict[str, Any]:
    """The document's own ``UnitDefinition`` named ``name``, else a built one."""
    for measurement in document.get("measurements") or []:
        for entry in measurement.get("species_data") or []:
            for key in ("data_unit", "time_unit"):
                unit = entry.get(key)
                if isinstance(unit, dict) and unit.get("name") == name:
                    return copy.deepcopy(unit)
    try:
        return unit_definition(name)
    except UnitError:
        return {"id": name, "name": name, "base_units": []}


def simulate_document(
    document: dict[str, Any],
    conditions: list[Condition],
    options: SimulationOptions | None = None,
) -> SimulationResult:
    """Simulate a v2 document's model for each condition.

    Raises:
        SystemError_: If the document has no integrable model, a species or
            parameter override is unknown, or an integration fails.
    """
    options = options or SimulationOptions()
    system = build_system(document, require_observations=False)
    notes: list[str] = []

    theta = np.zeros(len(system.parameters))
    used: dict[str, float] = {}
    for i, spec in enumerate(system.parameters):
        value = options.parameters.get(spec.symbol)
        if value is None:
            value = spec.value if spec.value is not None else spec.initial_value
        if value is None:
            msg = f"parameter {spec.symbol!r} has no value; pass it in parameters"
            raise SystemError_(msg)
        theta[i] = float(value)
        used[spec.symbol] = float(value)
    unknown = set(options.parameters) - set(used)
    if unknown:
        msg = f"parameter overrides not in the document: {sorted(unknown)}"
        raise SystemError_(msg)

    index = {s.id: i for i, s in enumerate(system.species)}
    emit = options.species or [s.id for s in system.species if not s.constant]
    missing = [s for s in emit if s not in index]
    if missing:
        msg = f"species not in the model: {missing}"
        raise SystemError_(msg)

    conc_unit = system.concentration_unit
    time_unit = system.time_unit
    conc_def = _unit_dict(document, conc_unit.name)
    time_def = _unit_dict(document, time_unit.name)
    rng = np.random.default_rng(options.seed)

    measurements: list[dict[str, Any]] = []
    reported_conc, reported_time = conc_unit.name, time_unit.name
    for number, condition in enumerate(conditions, start=1):
        # A document with no measurements has no units to harmonise to; the
        # condition's own units then label the output as given.
        out_conc, out_time = conc_def, time_def
        factor = 1.0
        if condition.unit:
            if conc_unit is DIMENSIONLESS:
                out_conc = unit_definition(condition.unit)
            else:
                factor = parse_unit(unit_definition(condition.unit)).conversion_to(
                    conc_unit
                )
        t_factor = 1.0
        if condition.time_unit:
            if time_unit is DIMENSIONLESS:
                out_time = unit_definition(condition.time_unit)
            else:
                t_factor = parse_unit(
                    unit_definition(condition.time_unit)
                ).conversion_to(time_unit)
        state = np.zeros(len(system.species))
        for species_id, value in condition.initial.items():
            if species_id not in index:
                msg = f"condition {number}: species {species_id!r} not in the model"
                raise SystemError_(msg)
            state[index[species_id]] = float(value) * factor
        times = np.unique(np.asarray(condition.times, dtype=float) * t_factor)
        if times.size < 2:
            msg = f"condition {number}: need at least two output times"
            raise SystemError_(msg)
        states = system.simulate(theta, state, times)
        if states is None:
            msg = f"condition {number}: integration failed for these parameters"
            raise SystemError_(msg)

        species_data = []
        for species_id in emit:
            values = states[:, index[species_id]].copy()
            if options.noise == "multiplicative" and options.noise_level > 0:
                values = values * (
                    1.0 + rng.normal(0.0, options.noise_level, values.size)
                )
            elif options.noise == "additive" and options.noise_level > 0:
                values = values + rng.normal(0.0, options.noise_level, values.size)
            species_data.append(
                {
                    "species_id": species_id,
                    "initial": float(state[index[species_id]]),
                    "prepared": float(state[index[species_id]]),
                    "data": [float(v) for v in values],
                    "time": [float(t) for t in times],
                    "data_unit": copy.deepcopy(out_conc),
                    "time_unit": copy.deepcopy(out_time),
                    "data_type": "concentration",
                    "is_simulated": True,
                },
            )
        # Record the initial value of every species that was not emitted as a
        # series (constants such as enzyme concentrations, and species left
        # out by ``options.species``). Without them the measurement does not
        # describe the experiment it simulates: refitting it, or reading it
        # back, would start those species at 0.
        emitted = set(emit)
        for spec in system.species:
            if spec.id in emitted:
                continue
            value = float(state[index[spec.id]])
            species_data.append(
                {
                    "species_id": spec.id,
                    "initial": value,
                    "prepared": value,
                    "data": [],
                    "time": [],
                    "data_unit": copy.deepcopy(out_conc),
                    "time_unit": copy.deepcopy(out_time),
                    "data_type": "concentration",
                    "is_simulated": True,
                },
            )
        reported_conc = str(out_conc.get("name") or conc_unit.name)
        reported_time = str(out_time.get("name") or time_unit.name)
        name = condition.name or f"Simulation {number}"
        measurements.append(
            {
                "id": f"{options.id_prefix}_{number}",
                "name": name,
                "group_id": condition.group_id,
                "species_data": species_data,
            },
        )

    if options.noise != "none" and options.noise_level > 0:
        notes.append(
            f"{options.noise} Gaussian noise, SD {options.noise_level:g}, seed {options.seed}",
        )
    notes.append(
        "parameters: " + ", ".join(f"{k} = {v:.6g}" for k, v in sorted(used.items()))
    )
    return SimulationResult(
        measurements=measurements,
        parameters=used,
        concentration_unit=reported_conc,
        time_unit=reported_time,
        notes=notes,
    )


def conditions_from_measurements(
    document: dict[str, Any], measurement_ids: list[str] | None = None
) -> list[Condition]:
    """One condition per existing measurement: its initial values and times.

    The basis of a prediction overlay: each simulated measurement mirrors an
    observed one and is named ``"<name> (simulated)"``.
    """
    system = build_system(document)
    conditions: list[Condition] = []
    wanted = set(measurement_ids) if measurement_ids is not None else None
    for measurement in system.measurements:
        if wanted is not None and measurement.id not in wanted:
            continue
        times = np.unique(np.concatenate([o.times for o in measurement.observations]))
        conditions.append(
            Condition(
                initial={
                    s.id: float(measurement.initial_state[i])
                    for i, s in enumerate(system.species)
                },
                times=[float(t) for t in times],
                name=f"{measurement.name} (simulated)",
                group_id=measurement.group_id,
            ),
        )
    return conditions


__all__ = [
    "Condition",
    "SimulationOptions",
    "SimulationResult",
    "conditions_from_measurements",
    "simulate_document",
]
