"""Global non-linear least-squares fitting of EnzymeML v2 kinetics.

All measurements in a document are fitted **simultaneously** against one
shared parameter vector, each measurement contributing its own initial
conditions.  That is the right estimator for an enzyme-kinetics dataset: a
plate of 24 wells at different substrate loadings carries one ``k_cat`` and
one ``K_M`` between them, and fitting wells independently would throw away
exactly the information that identifies those parameters.

Two numerical choices are worth stating because they change the answer:

* **Log-space optimisation.**  Kinetic parameters in one document routinely
  span orders of magnitude (the reference ABTS fit has ``K_M`` near 20 and
  ``k_ie`` near 1e-3).  Optimising those on a linear scale gives the
  trust-region a badly conditioned problem and lets a strictly positive rate
  constant wander to zero.  Positive, positively-bounded parameters are
  therefore fitted as ``log`` and reported back on their natural scale, with
  confidence intervals transformed rather than symmetrised.
* **Failed integrations are residuals, not exceptions.**  A stiff parameter
  proposal returns a large finite residual so the optimiser can walk away
  from it, instead of aborting a fit that was otherwise converging.
"""

from __future__ import annotations

import copy
import math
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Literal

import numpy as np
from scipy.optimize import least_squares
from scipy.stats import qmc
from scipy.stats import t as student_t

from .system import KineticSystem, SystemError_, build_system

#: Residual magnitude substituted for a failed integration.  Large enough to
#: be rejected by the optimiser, finite enough not to poison the Jacobian.
_FAILURE_RESIDUAL = 1e6

#: Finite-difference step for the covariance Jacobian, in fit space.  Four
#: orders above the solver's relative tolerance (1e-8), so integration noise
#: contributes ~1e-4 relative error; truncation error of a central difference is
#: O(step^2) ~ 1e-8.
_JACOBIAN_STEP = 1e-4

#: Smallest singular value, relative to the largest, of the column-normalised
#: Jacobian below which the parameters are treated as structurally
#: unidentifiable.  Measured on the synthetic Michaelis-Menten document: two
#: parameters entering only as a product sit at ~5e-7; a design that merely
#: confounds k_cat and K_M (every well far below K_M) at ~5e-4; a well-posed
#: fit at ~0.2.
_RANK_TOLERANCE = 1e-5

#: Pairwise correlation above which the data are said to constrain mainly a
#: combination of two parameters rather than each one.
_CORRELATION_WARNING = 0.99

LogScalePolicy = Literal["auto", "always", "never"]
Weighting = Literal["none", "series_range", "replicate"]


@dataclass
class FitOptions:
    """Tunable knobs for :func:`fit_document`."""

    fit_parameters: list[str] | None = None
    """Parameter symbols to estimate.  ``None`` fits every parameter the
    kinetics actually reference, except those the document marks
    ``fit: false``, which are held at their stored ``value``.  An explicit list
    overrides the flag."""

    log_scale: LogScalePolicy = "auto"
    weighting: Weighting = "none"
    """``none``; ``series_range`` (1 / range of each series); or ``replicate``
    (1 / SD of the replicates in the measurement's ``group_id``, per species,
    see :func:`replicate_sigmas`)."""

    measurement_ids: list[str] | None = None
    """Fit only these measurements (by id). ``None`` uses every measurement."""
    group_ids: list[str] | None = None
    """Fit only measurements in these replicate groups. Combined with
    ``measurement_ids`` as an intersection when both are given."""
    optimiser: str = "trf"
    solver_method: str = "LSODA"
    rtol: float = 1e-8
    atol: float = 1e-10
    max_nfev: int | None = None
    confidence_level: float = 0.95

    n_starts: int = 6
    """Number of starting points for the optimiser.

    Progress-curve fitting is genuinely multi-modal, and a single local
    optimiser can terminate with every convergence criterion satisfied at a
    point far from the optimum.  On a synthetic Michaelis-Menten document
    (truth ``k_cat`` 0.75, ``K_M`` 40), a single start from a stored
    ``initial_value`` of ``k_cat`` 0.05 / ``K_M`` 5 stops at 0.453 / 1.46 with
    SSR 368 against the truth's 1.08.  That is a property of the step sequence
    rather than a barrier in the landscape -- SSR falls monotonically along the
    straight line between those two points -- so it cannot be fixed by
    tightening tolerances.  Additional starts are drawn across the declared
    bounds and the best optimum wins.  ``1`` reproduces plain single-start
    behaviour.
    """

    seed: int = 0
    """Seed for the start-point sampler, so a fit is reproducible."""

    optimum_tolerance: float = 0.01
    """Relative cost gap within which two starts count as the same optimum."""
    bound_tolerance: float = 1e-4
    """Relative distance from a bound at which an estimate is flagged as
    bound-limited."""


@dataclass
class ParameterEstimate:
    """A single fitted parameter with its uncertainty."""

    symbol: str
    name: str
    value: float
    stderr: float | None
    ci_lower: float | None
    ci_upper: float | None
    initial_guess: float
    lower_bound: float | None
    upper_bound: float | None
    log_fitted: bool
    at_bound: str | None
    unit_name: str | None

    def as_dict(self) -> dict[str, Any]:
        """Return a JSON-serialisable mapping of this estimate."""
        return {
            "symbol": self.symbol,
            "name": self.name,
            "value": self.value,
            "stderr": self.stderr,
            "ci_lower": self.ci_lower,
            "ci_upper": self.ci_upper,
            "relative_stderr": (
                abs(self.stderr / self.value)
                if self.stderr is not None and self.value not in (0.0, None)
                else None
            ),
            "initial_guess": self.initial_guess,
            "lower_bound": self.lower_bound,
            "upper_bound": self.upper_bound,
            "log_fitted": self.log_fitted,
            "at_bound": self.at_bound,
            "unit": self.unit_name,
        }


@dataclass
class MeasurementFit:
    """Goodness of fit for one measurement."""

    id: str
    name: str
    n_points: int
    rmse: float
    max_abs_residual: float


@dataclass
class FitResult:
    """The outcome of a global fit."""

    estimates: list[ParameterEstimate]
    converged: bool
    message: str
    n_function_evaluations: int
    n_points: int
    n_parameters: int
    ssr: float
    rmse: float
    r_squared: float
    aic: float
    bic: float
    correlation: list[list[float]]
    correlation_symbols: list[str]
    per_measurement: list[MeasurementFit]
    concentration_unit: str
    time_unit: str
    notes: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    chi2: float | None = None
    """Weighted SSR (equals ``ssr`` when unweighted)."""
    reduced_chi2: float | None = None
    aicc: float | None = None
    weighting: str = "none"
    measurement_ids: list[str] | None = None
    """Measurements the fit used (all when no subset was requested)."""

    @property
    def values(self) -> dict[str, float]:
        """Fitted value per parameter symbol."""
        return {e.symbol: e.value for e in self.estimates}

    def as_dict(self) -> dict[str, Any]:
        """Return a JSON-serialisable mapping of the whole result."""
        return {
            "converged": self.converged,
            "message": self.message,
            "n_function_evaluations": self.n_function_evaluations,
            "n_points": self.n_points,
            "n_parameters": self.n_parameters,
            "ssr": self.ssr,
            "rmse": self.rmse,
            "r_squared": self.r_squared,
            "aic": self.aic,
            "aicc": self.aicc,
            "bic": self.bic,
            "chi2": self.chi2,
            "reduced_chi2": self.reduced_chi2,
            "weighting": self.weighting,
            "measurement_ids": self.measurement_ids,
            "concentration_unit": self.concentration_unit,
            "time_unit": self.time_unit,
            "parameters": [e.as_dict() for e in self.estimates],
            "correlation": {
                "symbols": self.correlation_symbols,
                "matrix": self.correlation,
            },
            "per_measurement": [
                {
                    "id": m.id,
                    "name": m.name,
                    "n_points": m.n_points,
                    "rmse": m.rmse,
                    "max_abs_residual": m.max_abs_residual,
                }
                for m in self.per_measurement
            ],
            "notes": self.notes,
            "warnings": self.warnings,
        }


def _referenced_parameters(system: KineticSystem) -> list[int]:
    """Indices of parameters the assembled kinetics actually depend on.

    A document may carry parameters left over from a deleted equation.  Fitting
    those would add unidentifiable dimensions to the problem, so they are held
    at their stored value instead.
    """
    baseline = _parameter_seed(system)
    reference = _simulate_all(system, baseline)
    referenced: list[int] = []
    for i in range(len(system.parameters)):
        probe = baseline.copy()
        probe[i] = baseline[i] * 1.3 + 1e-6
        perturbed = _simulate_all(system, probe)
        if reference is None or perturbed is None:
            referenced.append(i)
            continue
        if not np.allclose(reference, perturbed, rtol=1e-9, atol=1e-12):
            referenced.append(i)
    return referenced


def _parameter_seed(system: KineticSystem) -> np.ndarray:
    """Starting values for every document parameter, on the natural scale."""
    seed = np.zeros(len(system.parameters), dtype=float)
    for i, spec in enumerate(system.parameters):
        candidate = spec.initial_value
        if candidate is None:
            candidate = spec.value
        if candidate is None:
            low, high = spec.lower_bound, spec.upper_bound
            if low is not None and high is not None:
                candidate = math.sqrt(low * high) if low > 0 else 0.5 * (low + high)
            else:
                candidate = 1.0
        seed[i] = float(candidate)
    return seed


def _simulate_all(system: KineticSystem, theta: np.ndarray) -> np.ndarray | None:
    """Concatenate simulated observations for all measurements, or None."""
    chunks: list[np.ndarray] = []
    for measurement in system.measurements:
        times = np.unique(
            np.concatenate([o.times for o in measurement.observations]),
        )
        t_eval = times if times[0] == 0.0 else np.concatenate([[times[0]], times])
        t_eval = np.unique(t_eval)
        states = system.simulate(
            theta,
            measurement.initial_state,
            t_eval,
            rtol=1e-6,
            atol=1e-9,
        )
        if states is None:
            return None
        for observation in measurement.observations:
            positions = np.searchsorted(t_eval, observation.times)
            chunks.append(states[positions, observation.species_index])
    return np.concatenate(chunks) if chunks else None


def fit_document(
    document: dict[str, Any],
    options: FitOptions | None = None,
) -> tuple[FitResult, dict[str, Any]]:
    """Globally fit the kinetic parameters of an EnzymeML v2 document.

    Args:
        document: The document as a plain mapping (parsed EnzymeML v2 JSON).
            It is not modified.
        options: Fitting options; defaults are used when omitted.

    Returns:
        A ``(result, updated_document)`` pair.  ``updated_document`` is a deep
        copy with fitted ``value`` and ``stderr`` written into
        ``parameters[]``.

    Raises:
        SystemError_: If the document cannot be assembled into an ODE system.
        ExpressionError: If a rate law is unparseable or references an
            undeclared symbol.
        ValueError: If no parameter remains to fit after filtering.
    """
    options = options or FitOptions()
    original_document = document
    document, subset_note = select_measurements(
        document, options.measurement_ids, options.group_ids
    )
    system = build_system(document)

    # Parameters the document marks ``fit: false`` are known values: they stay
    # in the model, held at their stored value, and are not estimated.  An
    # explicit ``fit_parameters`` list is a deliberate override and wins.
    fixed: list[int] = []
    if options.fit_parameters is None:
        candidates = _referenced_parameters(system)
        if not candidates:
            candidates = list(range(len(system.parameters)))
        fixed = [i for i in candidates if not system.parameters[i].fit]
        indices = [i for i in candidates if system.parameters[i].fit]
        if not indices:
            symbols = [system.parameters[i].symbol for i in fixed]
            msg = (
                f"every parameter the kinetics reference is marked fit: false "
                f"({symbols}); mark at least one for fitting"
            )
            raise SystemError_(msg)
    else:
        wanted = set(options.fit_parameters)
        indices = [
            i
            for i, p in enumerate(system.parameters)
            if p.symbol in wanted or p.id in wanted
        ]
        missing = wanted - {system.parameters[i].symbol for i in indices}
        if missing:
            msg = f"requested parameters not present in document: {sorted(missing)}"
            raise ValueError(msg)
        # Every referenced parameter left out of the explicit list is held, and
        # a held parameter is a known quantity: it takes its stored ``value``
        # below, exactly as a ``fit: false`` parameter does. (Holding it at its
        # ``initial_value`` -- a starting guess -- made every profile-likelihood
        # refit of a document with ``fit: false`` parameters use the wrong
        # model whenever the two differed.)
        fixed = [i for i in _referenced_parameters(system) if i not in indices]
    if not indices:
        msg = "no parameters left to fit"
        raise ValueError(msg)

    notes = list(system.notes)
    if subset_note:
        notes.insert(0, subset_note)
    warnings: list[str] = []

    seed = _parameter_seed(system)
    # A held parameter is a known quantity, so it takes its stored ``value``;
    # ``initial_value`` is only a starting guess for an estimate.
    for i in fixed:
        if system.parameters[i].value is not None:
            seed[i] = system.parameters[i].value
    if fixed:
        held_at = ", ".join(
            f"{system.parameters[i].symbol} = {seed[i]:.6g}" for i in fixed
        )
        reason = (
            "marked fit: false"
            if options.fit_parameters is None
            else "not in the requested fit_parameters"
        )
        notes.append(f"held at stored values because {reason}: {held_at}")
    unreferenced = [
        system.parameters[i].symbol
        for i in range(len(system.parameters))
        if i not in indices and i not in fixed
    ]
    if unreferenced:
        notes.append(
            f"parameters {unreferenced} are not referenced by the assembled "
            "kinetics and were held at their stored values",
        )
    specs = [system.parameters[i] for i in indices]

    # --- decide the fitting scale per parameter -----------------------------
    use_log: list[bool] = []
    for spec, start in zip(specs, seed[indices], strict=True):
        low, high = spec.lower_bound, spec.upper_bound
        if options.log_scale == "never":
            use_log.append(False)
            continue
        positive = start > 0 and (low is None or low > 0)
        if options.log_scale == "always":
            use_log.append(positive)
            continue
        wide = low is not None and high is not None and low > 0 and high / low > 100.0
        use_log.append(bool(positive and (wide or high is None)))

    def to_fit_space(values: np.ndarray) -> np.ndarray:
        return np.array(
            [math.log(v) if lg else v for v, lg in zip(values, use_log, strict=True)],
            dtype=float,
        )

    def from_fit_space(values: np.ndarray) -> np.ndarray:
        return np.array(
            [math.exp(v) if lg else v for v, lg in zip(values, use_log, strict=True)],
            dtype=float,
        )

    lower = np.array(
        [-np.inf if s.lower_bound is None else s.lower_bound for s in specs],
        dtype=float,
    )
    upper = np.array(
        [np.inf if s.upper_bound is None else s.upper_bound for s in specs],
        dtype=float,
    )
    start_natural = np.clip(
        seed[indices],
        np.where(np.isfinite(lower), lower * (1 + 1e-9) + 1e-300, -np.inf),
        np.where(np.isfinite(upper), upper * (1 - 1e-9), np.inf),
    )

    x0 = to_fit_space(start_natural)
    lo_fit = np.array(
        [
            (math.log(lower[i]) if lower[i] > 0 else -np.inf)
            if use_log[i]
            else lower[i]
            for i in range(len(specs))
        ],
        dtype=float,
    )
    hi_fit = np.array(
        [
            (math.log(upper[i]) if np.isfinite(upper[i]) else np.inf)
            if use_log[i]
            else upper[i]
            for i in range(len(specs))
        ],
        dtype=float,
    )
    x0 = np.clip(x0, lo_fit + 1e-12, hi_fit - 1e-12)

    # --- observations and weights -------------------------------------------
    observed = np.concatenate(
        [o.values for m in system.measurements for o in m.observations],
    )
    if options.weighting == "series_range":
        weights_list: list[np.ndarray] = []
        for measurement in system.measurements:
            for observation in measurement.observations:
                spread = float(
                    np.ptp(observation.values)
                    or np.max(np.abs(observation.values))
                    or 1.0,
                )
                weights_list.append(np.full(observation.values.size, 1.0 / spread))
        weights = np.concatenate(weights_list)
    elif options.weighting == "replicate":
        sigmas, weight_note = replicate_sigmas(system)
        notes.append(weight_note)
        weights = np.concatenate(
            [
                np.full(o.values.size, 1.0 / sigmas[(m.id, o.species_id)])
                for m in system.measurements
                for o in m.observations
            ],
        )
    else:
        weights = np.ones_like(observed)

    theta_full = seed.copy()

    def residual(x: np.ndarray) -> np.ndarray:
        theta_full[indices] = from_fit_space(x)
        simulated = _simulate_all(system, theta_full)
        if simulated is None:
            return np.full(observed.size, _FAILURE_RESIDUAL)
        return (simulated - observed) * weights

    starts = _start_points(x0, lo_fit, hi_fit, options)
    solutions = []
    for start in starts:
        try:
            solutions.append(
                least_squares(
                    residual,
                    start,
                    bounds=(lo_fit, hi_fit),
                    method=options.optimiser,
                    x_scale="jac",
                    max_nfev=options.max_nfev,
                ),
            )
        except (ValueError, ArithmeticError) as exc:  # noqa: PERF203
            warnings.append(f"a start point failed to optimise and was skipped ({exc})")

    if not solutions:
        msg = "every optimiser start failed"
        raise RuntimeError(msg)

    solution = min(solutions, key=lambda s: float(s.cost))
    best_cost = float(solution.cost)

    # A second basin that fits essentially as well means the data do not
    # distinguish two parameter sets -- worth saying out loud, because the
    # reported standard errors describe only the basin that won.
    distinct = 0
    for candidate in solutions:
        if candidate is solution:
            continue
        close_cost = abs(
            float(candidate.cost) - best_cost
        ) <= options.optimum_tolerance * max(
            best_cost,
            1e-30,
        )
        if close_cost and not np.allclose(candidate.x, solution.x, rtol=0.05):
            distinct += 1
    if distinct:
        warnings.append(
            f"{distinct + 1} distinct parameter sets fit these data within "
            f"{options.optimum_tolerance:.0%} of the best cost; the reported "
            "estimate is one of several optima and the data do not separate them",
        )
    if len(solutions) > 1:
        spread = max(float(s.cost) for s in solutions) / max(best_cost, 1e-30)
        notes.append(
            f"{len(solutions)} optimiser starts; best cost {best_cost:.6g}, "
            f"worst {spread:.3g}x higher",
        )

    fitted_natural = from_fit_space(solution.x)
    theta_full[indices] = fitted_natural

    # --- goodness of fit ----------------------------------------------------
    simulated = _simulate_all(system, theta_full)
    if simulated is None:
        warnings.append(
            "the final parameter vector does not integrate; reported statistics "
            "come from the optimiser's last successful residual",
        )
        residuals = solution.fun / np.where(weights == 0, 1.0, weights)
        simulated = observed + residuals
    residuals = simulated - observed

    n_points = int(observed.size)
    n_parameters = len(specs)
    degrees_of_freedom = max(n_points - n_parameters, 1)
    ssr = float(np.sum(residuals**2))
    rmse = float(math.sqrt(ssr / n_points))
    total_ss = float(np.sum((observed - observed.mean()) ** 2))
    r_squared = float(1.0 - ssr / total_ss) if total_ss > 0 else float("nan")
    # chi2 is the weighted SSR (equal to the SSR when unweighted). It is the
    # objective the optimiser minimised, so it is also what the information
    # criteria and the covariance scale must use.
    chi2 = float(np.sum((residuals * weights) ** 2))
    reduced_chi2 = chi2 / degrees_of_freedom
    aic = (
        float(n_points * math.log(chi2 / n_points) + 2 * n_parameters)
        if chi2 > 0
        else -np.inf
    )
    bic = (
        float(n_points * math.log(chi2 / n_points) + n_parameters * math.log(n_points))
        if chi2 > 0
        else -np.inf
    )
    aicc = (
        aic + 2 * n_parameters * (n_parameters + 1) / (n_points - n_parameters - 1)
        if n_points - n_parameters - 1 > 0 and math.isfinite(aic)
        else None
    )

    # --- uncertainty from the Jacobian --------------------------------------
    # The optimiser's own Jacobian is a forward difference with a step near
    # sqrt(machine eps), the same size as the ODE solver's error, so solver
    # noise masks how dependent its columns are.  It steers the optimiser well
    # enough, but the covariance needs it accurate: recompute it once here.
    jacobian = _central_jacobian(residual, solution.x, lo_fit, hi_fit, use_log)
    theta_full[indices] = fitted_natural  # the probes above moved it
    if jacobian is None:
        jacobian = np.asarray(solution.jac, dtype=float)
    stderr_fit, correlation = _covariance(jacobian, chi2, degrees_of_freedom)
    if stderr_fit is None:
        warnings.append(
            "the Jacobian is rank-deficient at the solution: standard errors and "
            "correlations are not identifiable, which usually means two "
            "parameters trade off against each other in these data; holding one "
            "at a known value (fit: false) removes the ambiguity",
        )
    else:
        for a in range(len(specs)):
            for b in range(a + 1, len(specs)):
                r = correlation[a][b]
                if abs(r) > _CORRELATION_WARNING:
                    warnings.append(
                        f"{specs[a].symbol} and {specs[b].symbol} are strongly "
                        f"correlated (r = {r:+.4f}): these data constrain mainly a "
                        "combination of the two, so each is individually poorly "
                        "determined. Measurements that separate them, or holding "
                        "one at a known value (fit: false), would help",
                    )

    critical = float(
        student_t.ppf(0.5 + options.confidence_level / 2, degrees_of_freedom)
    )
    estimates: list[ParameterEstimate] = []
    for k, spec in enumerate(specs):
        value = float(fitted_natural[k])
        if stderr_fit is None:
            stderr = ci_lower = ci_upper = None
        elif use_log[k]:
            # Delta method for the point standard error; the interval itself is
            # transformed rather than symmetrised, so it cannot cross zero.
            stderr = float(value * stderr_fit[k])
            ci_lower = _safe_exp(solution.x[k] - critical * stderr_fit[k])
            ci_upper = _safe_exp(solution.x[k] + critical * stderr_fit[k])
        else:
            stderr = float(stderr_fit[k])
            ci_lower = float(value - critical * stderr)
            ci_upper = float(value + critical * stderr)

        at_bound = None
        span = (
            abs(hi_fit[k] - lo_fit[k])
            if np.isfinite(hi_fit[k]) and np.isfinite(lo_fit[k])
            else 1.0
        )
        if (
            np.isfinite(lo_fit[k])
            and abs(solution.x[k] - lo_fit[k]) <= options.bound_tolerance * span
        ):
            at_bound = "lower"
        elif (
            np.isfinite(hi_fit[k])
            and abs(hi_fit[k] - solution.x[k]) <= options.bound_tolerance * span
        ):
            at_bound = "upper"
        if at_bound:
            warnings.append(
                f"{spec.symbol} converged onto its {at_bound} bound "
                f"({spec.lower_bound if at_bound == 'lower' else spec.upper_bound}); "
                "the estimate is bound-limited, not data-determined",
            )

        estimates.append(
            ParameterEstimate(
                symbol=spec.symbol,
                name=spec.name,
                value=value,
                stderr=stderr,
                ci_lower=ci_lower,
                ci_upper=ci_upper,
                initial_guess=float(start_natural[k]),
                lower_bound=spec.lower_bound,
                upper_bound=spec.upper_bound,
                log_fitted=use_log[k],
                at_bound=at_bound,
                unit_name=spec.unit_name,
            ),
        )

    # --- per-measurement breakdown ------------------------------------------
    per_measurement: list[MeasurementFit] = []
    cursor = 0
    for measurement in system.measurements:
        size = measurement.n_points
        chunk = residuals[cursor : cursor + size]
        cursor += size
        per_measurement.append(
            MeasurementFit(
                id=measurement.id,
                name=measurement.name,
                n_points=size,
                rmse=float(math.sqrt(float(np.mean(chunk**2)))),
                max_abs_residual=float(np.max(np.abs(chunk))),
            ),
        )

    result = FitResult(
        estimates=estimates,
        converged=bool(solution.success),
        message=str(solution.message),
        n_function_evaluations=int(solution.nfev),
        n_points=n_points,
        n_parameters=n_parameters,
        ssr=ssr,
        rmse=rmse,
        r_squared=r_squared,
        aic=aic,
        bic=bic,
        correlation=correlation,
        correlation_symbols=[s.symbol for s in specs],
        per_measurement=per_measurement,
        concentration_unit=system.concentration_unit.name,
        time_unit=system.time_unit.name,
        notes=notes,
        warnings=warnings,
        chi2=chi2,
        reduced_chi2=reduced_chi2,
        aicc=aicc,
        weighting=options.weighting,
        measurement_ids=[m.id for m in system.measurements],
    )
    return result, apply_fit(original_document, result)


def select_measurements(
    document: dict[str, Any],
    measurement_ids: list[str] | None,
    group_ids: list[str] | None,
) -> tuple[dict[str, Any], str | None]:
    """Restrict a document to a subset of its measurements.

    Used to fit one replicate group, one operator's series or one fold of a
    cross-validation split. Returns the (shallow-copied) document and a note,
    or the document unchanged and ``None`` when no filter is given.

    Raises:
        SystemError_: If the filter names measurements or groups that do not
            exist, or selects nothing.
    """
    if measurement_ids is None and group_ids is None:
        return document, None
    measurements = list(document.get("measurements") or [])
    kept = measurements
    if measurement_ids is not None:
        wanted = set(measurement_ids)
        unknown = wanted - {str(m.get("id")) for m in measurements}
        if unknown:
            msg = f"measurements not in the document: {sorted(unknown)}"
            raise SystemError_(msg)
        kept = [m for m in kept if str(m.get("id")) in wanted]
    if group_ids is not None:
        groups = set(group_ids)
        unknown = groups - {str(m.get("group_id")) for m in measurements}
        if unknown:
            msg = f"replicate groups not in the document: {sorted(unknown)}"
            raise SystemError_(msg)
        kept = [m for m in kept if str(m.get("group_id")) in groups]
    if not kept:
        msg = "the measurement filter selects no measurements"
        raise SystemError_(msg)
    subset = {**document, "measurements": kept}
    note = f"fitted a subset: {len(kept)} of {len(measurements)} measurement(s)" + (
        f", groups {sorted(set(group_ids))}" if group_ids else ""
    )
    return subset, note


def replicate_sigmas(system: KineticSystem) -> tuple[dict[tuple[str, str], float], str]:
    """Per-(measurement, species) noise level from replicate scatter.

    Replicates in one ``group_id`` are separate time courses of the same
    condition. Plate wells are read sequentially, so replicate time axes are
    offset by fractions of a second and rarely coincide; each replicate is
    therefore linearly interpolated onto the first replicate's time points
    (within the overlapping range), and the group's SD is the root-mean
    across-replicate variance on that grid. Measurements without replicates
    take the pooled SD of their species; an SD floor of 10 % of the median
    group SD stops near-identical replicates from dominating.

    Raises:
        SystemError_: If no group has two or more replicates.
    """
    by_group: dict[tuple[str, str], list[Any]] = {}
    for measurement in system.measurements:
        if measurement.group_id is None:
            continue
        for observation in measurement.observations:
            key = (measurement.group_id, observation.species_id)
            by_group.setdefault(key, []).append(observation)

    group_sd: dict[tuple[str, str], float] = {}
    for key, series in by_group.items():
        if len(series) < 2:
            continue
        grid = series[0].times
        low = max(float(s.times[0]) for s in series)
        high = min(float(s.times[-1]) for s in series)
        grid = grid[(grid >= low) & (grid <= high)]
        if grid.size < 2:
            continue
        stacked = np.vstack([np.interp(grid, s.times, s.values) for s in series])
        variance = np.var(stacked, axis=0, ddof=1)
        group_sd[key] = float(math.sqrt(float(np.mean(variance))))
    if not group_sd:
        msg = (
            "replicate weighting needs at least one replicate group (Measurement."
            "group_id) with two or more measurements of the same species"
        )
        raise SystemError_(msg)

    per_species: dict[str, list[float]] = {}
    for (_, species), sd in group_sd.items():
        per_species.setdefault(species, []).append(sd)
    pooled = {
        species: float(math.sqrt(np.mean(np.square(values))))
        for species, values in per_species.items()
    }
    floor = 0.1 * float(np.median(list(group_sd.values())))
    floor = floor if floor > 0 else 1e-12
    overall = float(np.median(list(pooled.values())))

    sigmas: dict[tuple[str, str], float] = {}
    fallback = 0
    for measurement in system.measurements:
        for observation in measurement.observations:
            key = (str(measurement.group_id), observation.species_id)
            sd = group_sd.get(key) if measurement.group_id is not None else None
            if sd is None:
                fallback += 1
                sd = pooled.get(observation.species_id, overall)
            sigmas[(measurement.id, observation.species_id)] = max(sd, floor)
    note = (
        f"replicate weighting: SD from {len(group_sd)} replicate group(s); "
        f"{fallback} series without replicates use the pooled SD of their species; "
        f"SD floor {floor:.4g}"
    )
    return sigmas, note


def _start_points(
    x0: np.ndarray,
    lower: np.ndarray,
    upper: np.ndarray,
    options: FitOptions,
) -> list[np.ndarray]:
    """Build optimiser start points in fit space.

    The document's own values are always tried first, so a well-curated
    ``initial_value`` keeps its privileged position.  Remaining starts are a
    Latin-hypercube sample across the declared bounds, which covers the space
    more evenly than independent uniform draws at these small sample sizes.
    Parameters with an infinite bound get a finite search window two decades
    either side of the supplied start.

    Args:
        x0: The document-derived start, in fit space.
        lower: Lower bounds in fit space (may be ``-inf``).
        upper: Upper bounds in fit space (may be ``+inf``).
        options: Fitting options supplying ``n_starts`` and ``seed``.

    Returns:
        A list of start vectors, the first being ``x0``.
    """
    starts = [x0]
    extra = max(int(options.n_starts) - 1, 0)
    if extra == 0:
        return starts

    window = 2.0 * math.log(10.0)
    search_low = np.where(np.isfinite(lower), lower, x0 - window)
    search_high = np.where(np.isfinite(upper), upper, x0 + window)
    # Keep the sample away from the exact bound, where the trust region has no
    # room to move on the first step.
    span = search_high - search_low
    search_low = search_low + 0.02 * span
    search_high = search_high - 0.02 * span

    sampler = qmc.LatinHypercube(d=x0.size, seed=options.seed)
    samples = sampler.random(n=extra)
    for row in samples:
        starts.append(search_low + row * (search_high - search_low))
    return starts


def _central_jacobian(
    residual: Callable[[np.ndarray], np.ndarray],
    x: np.ndarray,
    lower: np.ndarray,
    upper: np.ndarray,
    use_log: list[bool],
) -> np.ndarray | None:
    """Jacobian of ``residual`` at ``x`` by central differences.

    The step is :data:`_JACOBIAN_STEP` -- absolute for log-fitted parameters
    (a relative change of the parameter itself), relative for the others -- far
    enough above the solver tolerance that integration noise does not dominate
    the difference.  At a bound the difference is taken one-sided.

    Returns:
        The Jacobian, or ``None`` if any probe failed to integrate, in which
        case the caller falls back to the optimiser's Jacobian.
    """
    centre = residual(x)
    if np.any(centre == _FAILURE_RESIDUAL):
        return None
    columns: list[np.ndarray] = []
    for i in range(x.size):
        step = _JACOBIAN_STEP if use_log[i] else _JACOBIAN_STEP * max(abs(x[i]), 1e-12)
        up, down = x.copy(), x.copy()
        up[i] += step
        down[i] -= step
        can_up, can_down = up[i] <= upper[i], down[i] >= lower[i]
        if can_up and can_down:
            r_up, r_down, span = residual(up), residual(down), 2 * step
        elif can_up:
            r_up, r_down, span = residual(up), centre, step
        elif can_down:
            r_up, r_down, span = centre, residual(down), step
        else:
            return None
        if np.any(r_up == _FAILURE_RESIDUAL) or np.any(r_down == _FAILURE_RESIDUAL):
            return None
        columns.append((r_up - r_down) / span)
    return np.column_stack(columns)


def _covariance(
    jacobian: np.ndarray,
    ssr: float,
    degrees_of_freedom: int,
) -> tuple[np.ndarray | None, list[list[float]]]:
    """Standard errors and a correlation matrix from the solution Jacobian.

    The parameter covariance is estimated as ``s^2 (J'J)^-1`` with
    ``s^2 = SSR / (n - p)``, inverted through an SVD so that a rank-deficient
    Jacobian is detected rather than silently producing garbage.

    The rank test runs on the column-normalised Jacobian, so it does not depend
    on the units or magnitudes of the parameters, and uses
    :data:`_RANK_TOLERANCE` rather than machine precision: the Jacobian of an
    ODE fit is only as exact as the integration, so two parameters that enter
    the model only as a product never look *exactly* dependent.
    """
    n_parameters = jacobian.shape[1]
    empty = [[float("nan")] * n_parameters for _ in range(n_parameters)]
    norms = np.linalg.norm(jacobian, axis=0)
    if np.any(~np.isfinite(norms)) or np.any(norms == 0):
        # A parameter that does not move the residuals at all is unidentifiable.
        return None, empty
    scaled = jacobian / norms
    try:
        _, singular_values, right = np.linalg.svd(scaled, full_matrices=False)
    except np.linalg.LinAlgError:
        return None, empty

    if singular_values.size < n_parameters or (
        singular_values[-1] <= _RANK_TOLERANCE * singular_values[0]
    ):
        return None, empty

    variance = ssr / degrees_of_freedom
    # Covariance of the scaled problem, mapped back: C = D^-1 (Js'Js)^-1 D^-1.
    scaled_covariance = (right.T / singular_values**2) @ right
    covariance = variance * scaled_covariance / np.outer(norms, norms)
    diagonal = np.diag(covariance)
    if np.any(diagonal <= 0):
        return None, empty

    stderr = np.sqrt(diagonal)
    outer = np.outer(stderr, stderr)
    correlation = covariance / outer
    return stderr, [[float(v) for v in row] for row in correlation]


def _safe_exp(value: float) -> float:
    """``exp`` that saturates to infinity instead of raising.

    A poorly determined log-fitted parameter can have an interval whose upper
    end is beyond the float range; that is an honest "unbounded", not an error.
    """
    try:
        return math.exp(value)
    except OverflowError:
        return math.inf


def apply_fit(document: dict[str, Any], result: FitResult) -> dict[str, Any]:
    """Return a copy of a document with fitted values written into parameters.

    Only ``value`` and ``stderr`` are touched; ``initial_value`` and the bounds
    are left as the user curated them so that a refit starts from the same
    place.

    Args:
        document: The original document mapping.
        result: The fit whose estimates should be written back.

    Returns:
        A deep copy of ``document`` with updated ``parameters[]``.
    """
    updated = copy.deepcopy(document)
    by_symbol = {e.symbol: e for e in result.estimates}
    for entry in updated.get("parameters") or []:
        symbol = str(entry.get("symbol") or entry.get("id") or "")
        estimate = by_symbol.get(symbol)
        if estimate is None:
            continue
        entry["value"] = estimate.value
        entry["stderr"] = estimate.stderr
    return updated


__all__ = [
    "replicate_sigmas",
    "select_measurements",
    "FitOptions",
    "FitResult",
    "MeasurementFit",
    "ParameterEstimate",
    "apply_fit",
    "fit_document",
]
