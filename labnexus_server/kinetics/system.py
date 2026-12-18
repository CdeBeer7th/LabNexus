"""Assembly of an integrable ODE system from an EnzymeML v2 document.

The central job of this module is a step EnzymeML leaves implicit.  A v2
document describes kinetics as reactions that each carry a ``kinetic_law``
(a rate expression) plus stoichiometric ``reactants``/``products``, and
separately as an optional document-level ``equations`` list.  Neither is an
ODE system: the system has to be assembled as

    d[S]/dt = sum over reactions of (stoichiometric coefficient of S) * rate

with reactants contributing negatively and products positively, and with
document-level ``ode`` equations overriding the reaction-derived right-hand
side for their target species.

Three details in the v2 model are easy to get wrong and are handled
explicitly here:

* ``kinetic_law.species_id`` is **not** a species.  In the reference ABTS
  document it holds ``"slac_oxidation"`` -- a label for the rate law itself.
  Treating it as a species silently invents a state variable.
* There is no foreign key between ``equations``, ``parameters`` and a
  reaction's embedded ``kinetic_law``; association is by string match on
  symbol/id.  Resolution order is therefore explicit and reported.
* Species units are per-measurement and mixed, so everything is converted to
  one document-wide concentration scale before integration.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

import numpy as np
from scipy.integrate import solve_ivp

from .expressions import ExpressionError, compile_expression
from .units import DIMENSIONLESS, Unit, common_unit, parse_unit

#: ``data_type`` values the engine can compare directly against a simulated
#: state.  Optical readouts (absorbance, fluorescence, transmittance) need an
#: extinction coefficient or standard curve to become concentrations, which is
#: a calibration step this engine deliberately does not guess at.
_FITTABLE_DATA_TYPES = frozenset({"concentration", "amount", "conversion", "turnover"})

#: Names bound to the integration variable inside rate expressions.
_TIME_NAMES = ("t", "time")


class SystemError_(ValueError):
    """Raised when a document cannot be turned into an integrable ODE system."""


@dataclass
class SpeciesSpec:
    """A species that participates in the kinetic system."""

    id: str
    name: str
    constant: bool
    unit: Unit
    conversion: float = 1.0
    """Factor converting the document's stored values onto the system unit."""


@dataclass
class ParameterSpec:
    """A document ``Parameter`` as seen by the fitting engine."""

    id: str
    symbol: str
    name: str
    initial_value: float | None = None
    value: float | None = None
    lower_bound: float | None = None
    upper_bound: float | None = None
    unit_name: str | None = None
    fit: bool = True
    """EnzymeML ``Parameter.fit``. Only an explicit ``false`` holds the
    parameter: PyEnzyme defaults the field to ``True`` and treats a missing
    value the same way."""


@dataclass
class Observation:
    """One measured series within a measurement."""

    species_id: str
    species_index: int
    times: np.ndarray
    values: np.ndarray
    data_type: str
    unit_name: str


@dataclass
class MeasurementSpec:
    """Initial conditions plus observed series for a single measurement."""

    id: str
    name: str
    initial_state: np.ndarray
    observations: list[Observation]
    group_id: str | None = None
    """Replicate group (``Measurement.group_id``), used for replicate weighting."""

    @property
    def n_points(self) -> int:
        """Total number of observed data points across all series."""
        return int(sum(o.values.size for o in self.observations))


@dataclass
class KineticSystem:
    """An integrable ODE system derived from an EnzymeML v2 document."""

    species: list[SpeciesSpec]
    parameters: list[ParameterSpec]
    measurements: list[MeasurementSpec]
    concentration_unit: Unit
    time_unit: Unit
    notes: list[str] = field(default_factory=list)
    _rhs_terms: list[tuple[int, float, Any]] = field(default_factory=list, repr=False)
    _ode_overrides: dict[int, Any] = field(default_factory=dict, repr=False)
    _driven: set[int] = field(default_factory=set, repr=False)

    @property
    def species_ids(self) -> list[str]:
        """State-variable species ids, in state-vector order."""
        return [s.id for s in self.species]

    @property
    def parameter_symbols(self) -> list[str]:
        """Fittable parameter symbols, in parameter-vector order."""
        return [p.symbol for p in self.parameters]

    @property
    def n_points(self) -> int:
        """Total observed data points across every measurement."""
        return int(sum(m.n_points for m in self.measurements))

    def derivatives(self, t: float, y: np.ndarray, theta: np.ndarray) -> np.ndarray:
        """Evaluate the right-hand side of the ODE system.

        Args:
            t: Current time, on the system time unit.
            y: Current state vector, on the system concentration unit.
            theta: Parameter vector, ordered as :attr:`parameters`.

        Returns:
            The derivative vector ``dy/dt``.
        """
        args = (t, *(float(v) for v in y), *(float(v) for v in theta))
        dydt = np.zeros_like(y, dtype=float)

        for index, coefficient, rate_func in self._rhs_terms:
            rate = rate_func(*args)
            dydt[index] += coefficient * float(rate)

        for index, ode_func in self._ode_overrides.items():
            dydt[index] = float(ode_func(*args))

        for i, spec in enumerate(self.species):
            if spec.constant:
                dydt[i] = 0.0

        return np.nan_to_num(dydt, nan=0.0, posinf=0.0, neginf=0.0)

    def simulate(
        self,
        theta: Sequence[float],
        initial_state: np.ndarray,
        t_eval: np.ndarray,
        *,
        rtol: float = 1e-8,
        atol: float = 1e-10,
        method: str = "LSODA",
    ) -> np.ndarray | None:
        """Integrate the system over a set of evaluation times.

        Args:
            theta: Parameter vector.
            initial_state: State vector at ``t_eval[0]``.
            t_eval: Strictly increasing evaluation times, on the system time
                unit.
            rtol: Relative solver tolerance.
            atol: Absolute solver tolerance.
            method: A :func:`scipy.integrate.solve_ivp` method name.

        Returns:
            An ``(len(t_eval), n_species)`` array of states, or ``None`` if the
            integration failed.  Returning ``None`` rather than raising lets the
            optimiser treat a stiff excursion as a bad parameter proposal
            instead of aborting the whole fit.
        """
        theta_array = np.asarray(theta, dtype=float)
        t_span = (float(t_eval[0]), float(t_eval[-1]))
        if t_span[0] == t_span[1]:
            return np.tile(initial_state, (len(t_eval), 1))

        try:
            solution = solve_ivp(
                self.derivatives,
                t_span,
                np.asarray(initial_state, dtype=float),
                t_eval=np.asarray(t_eval, dtype=float),
                args=(theta_array,),
                method=method,
                rtol=rtol,
                atol=atol,
            )
        except (ValueError, ArithmeticError, RuntimeError):
            return None

        if not solution.success or solution.y.shape[1] != len(t_eval):
            return None
        result: np.ndarray = solution.y.T
        if not np.all(np.isfinite(result)):
            return None
        return result


def _collect_species(document: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Index every species-like entry in a document by id."""
    species: dict[str, dict[str, Any]] = {}
    for key in ("small_molecules", "proteins", "complexes"):
        for entry in document.get(key) or []:
            species_id = entry.get("id")
            if species_id:
                species[str(species_id)] = entry
    return species


def _species_units(
    document: dict[str, Any],
    species_ids: set[str],
) -> tuple[dict[str, list[Unit]], list[str]]:
    """Gather the units each species is expressed in across all measurements."""
    per_species: dict[str, list[Unit]] = {sid: [] for sid in species_ids}
    notes: list[str] = []
    for measurement in document.get("measurements") or []:
        for entry in measurement.get("species_data") or []:
            species_id = str(entry.get("species_id") or "")
            if species_id not in per_species:
                notes.append(
                    f"measurement {measurement.get('id')!r}: species_data references "
                    f"unknown species {species_id!r}; ignored",
                )
                continue
            unit = parse_unit(entry.get("data_unit"))
            if unit is not DIMENSIONLESS:
                per_species[species_id].append(unit)
    return per_species, notes


def _resolve_time_unit(document: dict[str, Any]) -> tuple[Unit, list[str]]:
    """Choose a document-wide time unit."""
    units: list[Unit] = []
    for measurement in document.get("measurements") or []:
        for entry in measurement.get("species_data") or []:
            if entry.get("time"):
                unit = parse_unit(entry.get("time_unit"))
                if unit is not DIMENSIONLESS:
                    units.append(unit)
    if not units:
        return DIMENSIONLESS, ["no time units declared; times taken as-is"]
    chosen = common_unit(units)
    distinct = {u.name for u in units}
    notes = []
    if len(distinct) > 1:
        notes.append(
            f"mixed time units {sorted(distinct)}; harmonised to {chosen.name!r}",
        )
    return chosen, notes


def build_system(
    document: dict[str, Any], *, require_observations: bool = True
) -> KineticSystem:
    """Assemble a :class:`KineticSystem` from an EnzymeML v2 document mapping.

    Args:
        document: The document as a plain mapping (parsed EnzymeML v2 JSON).
        require_observations: Raise when no measurement can be fitted. Forward
            simulation passes ``False``: it needs the model, not data.

    Returns:
        The assembled system, with unit harmonisation applied and any
        non-fatal observations recorded in :attr:`KineticSystem.notes`.

    Raises:
        SystemError_: If the document declares no usable reactions or ODEs, no
            fittable parameters, or no observations the engine can compare
            against a simulated state.
        ExpressionError: If a rate law or equation is unparseable or references
            an undeclared symbol.
    """
    notes: list[str] = []
    species_entries = _collect_species(document)
    if not species_entries:
        msg = "document declares no small_molecules, proteins or complexes"
        raise SystemError_(msg)

    equations = document.get("equations") or []
    assignment_targets = {
        str(eq.get("species_id"))
        for eq in equations
        if eq.get("equation_type") in {"assignment", "initialAssignment"}
    }
    if assignment_targets:
        notes.append(
            "assignment-type equations are not yet integrated into the state "
            f"vector; targets {sorted(assignment_targets)} left as parameters "
            "of the initial condition",
        )

    # --- unit harmonisation -------------------------------------------------
    per_species_units, unit_notes = _species_units(document, set(species_entries))
    notes.extend(unit_notes)
    declared = [u for units in per_species_units.values() for u in units]
    if declared:
        concentration_unit = common_unit(declared)
        distinct = {u.name for u in declared}
        if len(distinct) > 1:
            notes.append(
                f"mixed species units {sorted(distinct)}; harmonised to "
                f"{concentration_unit.name!r} (fitted parameters are on this scale)",
            )
    else:
        concentration_unit = DIMENSIONLESS
        notes.append("no species units declared; values taken as-is")

    time_unit, time_notes = _resolve_time_unit(document)
    notes.extend(time_notes)

    species: list[SpeciesSpec] = []
    for species_id, entry in species_entries.items():
        units = per_species_units.get(species_id) or []
        own_unit = units[0] if units else concentration_unit
        if len({u.name for u in units}) > 1:
            notes.append(
                f"species {species_id!r} uses more than one unit across "
                f"measurements ({sorted({u.name for u in units})}); each series "
                "converted individually",
            )
        conversion = (
            own_unit.conversion_to(concentration_unit)
            if units and concentration_unit is not DIMENSIONLESS
            else 1.0
        )
        species.append(
            SpeciesSpec(
                id=species_id,
                name=str(entry.get("name") or species_id),
                constant=bool(entry.get("constant")),
                unit=own_unit,
                conversion=conversion,
            ),
        )
    species_index = {s.id: i for i, s in enumerate(species)}

    # --- parameters ---------------------------------------------------------
    parameters: list[ParameterSpec] = []
    for entry in document.get("parameters") or []:
        symbol = str(entry.get("symbol") or entry.get("id") or "")
        if not symbol:
            notes.append("parameter without symbol or id skipped")
            continue
        unit = entry.get("unit") or {}
        parameters.append(
            ParameterSpec(
                id=str(entry.get("id") or symbol),
                symbol=symbol,
                name=str(entry.get("name") or symbol),
                initial_value=_as_float(entry.get("initial_value")),
                value=_as_float(entry.get("value")),
                lower_bound=_as_float(entry.get("lower_bound")),
                upper_bound=_as_float(entry.get("upper_bound")),
                unit_name=str(unit.get("name")) if unit.get("name") else None,
                fit=entry.get("fit") is not False,
            ),
        )
    if not parameters:
        msg = "document declares no parameters to fit"
        raise SystemError_(msg)

    argument_names = [
        *_TIME_NAMES,
        *[s.id for s in species],
        *[p.symbol for p in parameters],
    ]
    # Parameter ids are accepted as aliases so that a kinetic law written
    # against `id` still resolves when `symbol` differs.
    alias_names = [p.id for p in parameters if p.id != p.symbol]
    argument_names.extend(alias_names)

    n_species = len(species)
    alias_positions = [i for i, p in enumerate(parameters) if p.id != p.symbol]

    def _compile(equation: str, context: str) -> Any:
        """Compile one equation into a callable taking ``(t, *state, *theta)``."""
        compiled = compile_expression(equation, argument_names, context=context)

        def call(t: float, *rest: float) -> Any:
            state_values = rest[:n_species]
            parameter_values = rest[n_species:]
            alias_values = [parameter_values[i] for i in alias_positions]
            # argument_names order: t, time, species..., symbols..., id aliases...
            return compiled(t, t, *state_values, *parameter_values, *alias_values)

        return call

    # --- reaction-derived right-hand side -----------------------------------
    rhs_terms: list[tuple[int, float, Any]] = []
    driven: set[int] = set()
    for reaction in document.get("reactions") or []:
        reaction_id = str(reaction.get("id") or "<unnamed>")
        law = reaction.get("kinetic_law")
        if not law or not law.get("equation"):
            notes.append(
                f"reaction {reaction_id!r} has no kinetic_law; it contributes "
                "no rate and its species are left undriven",
            )
            continue
        rate_func = _compile(
            str(law["equation"]),
            f"kinetic law of reaction {reaction_id!r}",
        )
        # NOTE: law["species_id"] is a label for the rate law, not a species.
        for role, sign in (("reactants", -1.0), ("products", +1.0)):
            for element in reaction.get(role) or []:
                element_id = str(element.get("species_id") or "")
                if element_id not in species_index:
                    notes.append(
                        f"reaction {reaction_id!r} {role} references unknown "
                        f"species {element_id!r}; ignored",
                    )
                    continue
                stoichiometry = _as_float(element.get("stoichiometry"))
                coefficient = sign * (1.0 if stoichiometry is None else stoichiometry)
                index = species_index[element_id]
                rhs_terms.append((index, coefficient, rate_func))
                driven.add(index)

    # --- document-level ODE overrides ---------------------------------------
    ode_overrides: dict[int, Any] = {}
    for equation in equations:
        if equation.get("equation_type") != "ode":
            continue
        target = str(equation.get("species_id") or "")
        if target not in species_index:
            notes.append(
                f"ode equation targets unknown species {target!r}; ignored",
            )
            continue
        index = species_index[target]
        ode_overrides[index] = _compile(
            str(equation.get("equation") or ""),
            f"ode equation for species {target!r}",
        )
        driven.add(index)
        if any(i == index for i, _, _ in rhs_terms):
            notes.append(
                f"species {target!r} has both reaction-derived terms and an "
                "explicit ode equation; the ode equation takes precedence",
            )

    if not rhs_terms and not ode_overrides:
        msg = (
            "no integrable kinetics found: the document has no reaction with a "
            "kinetic_law and no ode-type equation"
        )
        raise SystemError_(msg)

    # --- measurements -------------------------------------------------------
    measurements, measurement_notes = _build_measurements(
        document,
        species,
        species_index,
        concentration_unit,
        time_unit,
    )
    notes.extend(measurement_notes)
    if not measurements and require_observations:
        msg = (
            "no fittable observations: every measurement lacks a time series "
            f"with a data_type in {sorted(_FITTABLE_DATA_TYPES)}"
        )
        raise SystemError_(msg)

    return KineticSystem(
        species=species,
        parameters=parameters,
        measurements=measurements,
        concentration_unit=concentration_unit,
        time_unit=time_unit,
        notes=notes,
        _rhs_terms=rhs_terms,
        _ode_overrides=ode_overrides,
        _driven=driven,
    )


def _build_measurements(
    document: dict[str, Any],
    species: list[SpeciesSpec],
    species_index: dict[str, int],
    concentration_unit: Unit,
    time_unit: Unit,
) -> tuple[list[MeasurementSpec], list[str]]:
    """Build per-measurement initial conditions and observation series."""
    notes: list[str] = []
    specs: list[MeasurementSpec] = []

    for measurement in document.get("measurements") or []:
        measurement_id = str(measurement.get("id") or f"measurement{len(specs)}")
        initial_state = np.zeros(len(species), dtype=float)
        seen: set[int] = set()
        observations: list[Observation] = []

        for entry in measurement.get("species_data") or []:
            species_id = str(entry.get("species_id") or "")
            if species_id not in species_index:
                continue
            index = species_index[species_id]
            entry_unit = parse_unit(entry.get("data_unit"))
            factor = (
                entry_unit.conversion_to(concentration_unit)
                if entry_unit is not DIMENSIONLESS
                and concentration_unit is not DIMENSIONLESS
                else 1.0
            )

            initial = _as_float(entry.get("initial"))
            if initial is None:
                initial = _as_float(entry.get("prepared"))
            data = entry.get("data") or []
            times = entry.get("time") or []

            if initial is None and data:
                initial = _as_float(data[0])
                notes.append(
                    f"measurement {measurement_id!r}: species {species_id!r} has "
                    "no initial value; first data point used",
                )
            if initial is None:
                notes.append(
                    f"measurement {measurement_id!r}: species {species_id!r} has "
                    "no initial or prepared value; assumed 0",
                )
                initial = 0.0

            initial_state[index] = initial * factor
            seen.add(index)

            if not data or not times:
                continue
            if bool(entry.get("is_simulated")):
                notes.append(
                    f"measurement {measurement_id!r}: species {species_id!r} series "
                    "is flagged is_simulated and was excluded from the fit",
                )
                continue

            data_type = str(entry.get("data_type") or "")
            if data_type not in _FITTABLE_DATA_TYPES:
                notes.append(
                    f"measurement {measurement_id!r}: species {species_id!r} carries "
                    f"data_type {data_type!r}, which needs a calibration to become a "
                    "concentration; series excluded from the fit",
                )
                continue

            time_entry_unit = parse_unit(entry.get("time_unit"))
            time_factor = (
                time_entry_unit.conversion_to(time_unit)
                if time_entry_unit is not DIMENSIONLESS and time_unit is not DIMENSIONLESS
                else 1.0
            )
            t_array = np.asarray([_as_float(v) for v in times], dtype=float) * time_factor
            y_array = np.asarray([_as_float(v) for v in data], dtype=float) * factor

            if t_array.size != y_array.size:
                notes.append(
                    f"measurement {measurement_id!r}: species {species_id!r} has "
                    f"{t_array.size} timepoints but {y_array.size} data points; "
                    "series excluded",
                )
                continue

            finite = np.isfinite(t_array) & np.isfinite(y_array)
            if finite.sum() < 2:
                notes.append(
                    f"measurement {measurement_id!r}: species {species_id!r} has "
                    "fewer than two finite points; series excluded",
                )
                continue
            if finite.sum() != finite.size:
                notes.append(
                    f"measurement {measurement_id!r}: species {species_id!r} has "
                    f"{int(finite.size - finite.sum())} non-finite point(s), dropped",
                )

            order = np.argsort(t_array[finite])
            observations.append(
                Observation(
                    species_id=species_id,
                    species_index=index,
                    times=t_array[finite][order],
                    values=y_array[finite][order],
                    data_type=data_type,
                    unit_name=entry_unit.name,
                ),
            )

        missing = [s.id for i, s in enumerate(species) if i not in seen]
        if missing:
            notes.append(
                f"measurement {measurement_id!r}: no species_data for "
                f"{missing}; initial values assumed 0",
            )

        if observations:
            specs.append(
                MeasurementSpec(
                    id=measurement_id,
                    name=str(measurement.get("name") or measurement_id),
                    initial_state=initial_state,
                    observations=observations,
                    group_id=(
                        str(measurement["group_id"])
                        if measurement.get("group_id") not in (None, "")
                        else None
                    ),
                ),
            )

    return specs, notes


def _as_float(value: Any) -> float | None:
    """Coerce a JSON scalar to float, returning None for null/non-numeric."""
    if value is None or isinstance(value, bool):
        return None
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if np.isfinite(result) else None


__all__ = [
    "ExpressionError",
    "KineticSystem",
    "MeasurementSpec",
    "Observation",
    "ParameterSpec",
    "SpeciesSpec",
    "SystemError_",
    "build_system",
]
