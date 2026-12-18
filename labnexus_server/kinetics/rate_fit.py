"""Algebraic (initial-rate) global fitting and model comparison.

The ODE engine in :mod:`.fitting` fits progress curves. Many studies instead
reduce every well to an initial rate first (:mod:`.rates`) and fit a rate law
``v = f([S1], [S2], ...; theta)`` to the whole rate table at once. That is the
analysis Wessels (2025) used to discriminate PPCS mechanisms, and it is a
different estimator from progress-curve fitting of the same law: it uses only
the early slope of each well, so product inhibition and enzyme decay cannot
bias it, at the cost of discarding the rest of the curve.

What this module does
---------------------

* :func:`fit_rate_law` -- non-linear least squares of one rate law against a
  rate table, multi-start, positive parameters in log space, standard errors
  from the Jacobian.
* :func:`compare_models` -- several candidate laws on the same rows, one table
  of SSR, chi^2, reduced chi^2, AIC, AICc, BIC, parameter count, delta-AICc and
  Akaike weight, with every individual fit kept.
* :data:`RATE_LAW_TEMPLATES` -- textbook forms to start from. They are generic
  (rapid-equilibrium random, ordered sequential, ping-pong...) and must be
  checked against the exact equations a study used before claiming a
  reproduction.

Statistics follow lmfit's conventions, so numbers can be compared with
notebooks that used it: with residuals ``r_i = (model_i - v_i) * w_i``,
``chi2 = sum r_i^2``, ``reduced chi2 = chi2 / (n - p)``,
``AIC = n ln(chi2 / n) + 2p``, ``BIC = n ln(chi2 / n) + p ln n`` and
``AICc = AIC + 2p(p + 1) / (n - p - 1)``. The parameter covariance is
``(J^T J)^-1`` scaled by the reduced chi^2 (lmfit's ``scale_covar=True``).

Weighting
---------

``none``
    ``w_i = 1``; chi^2 equals the SSR.
``stderr``
    ``w_i = 1 / se_i`` from each row's rate standard error (the slope error
    propagated by :mod:`.rates`).
``replicate``
    ``w_i = 1 / s_g``, the standard deviation of the rates in the row's
    replicate group (``group_id``). Groups with a single member take the
    pooled within-group SD. A floor of 10 % of the median SD stops a group of
    near-identical replicates from dominating the fit.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Literal

import numpy as np
from scipy.optimize import least_squares
from scipy.stats import qmc
from scipy.stats import t as student_t

from .expressions import ExpressionError, compile_expression, extract_symbols
from .unit_strings import unit_definition
from .units import UnitError, parse_unit

RateWeighting = Literal["none", "stderr", "replicate"]
RateField = Literal["rate", "specific_rate"]

#: Generic rate-law forms. ``A``, ``B``, ``C`` are substrate placeholders: bind
#: them to species with :attr:`RateModel.variables`.
RATE_LAW_TEMPLATES: dict[str, dict[str, Any]] = {
    "michaelis_menten": {
        "expression": "Vmax*A/(Km_A + A)",
        "description": "Irreversible single-substrate Michaelis-Menten.",
    },
    "substrate_inhibition": {
        "expression": "Vmax*A/(Km_A + A + A**2/Ki_A)",
        "description": "Michaelis-Menten with uncompetitive substrate inhibition.",
    },
    "bi_random_independent": {
        "expression": "Vmax*A*B/((Km_A + A)*(Km_B + B))",
        "description": (
            "Two-substrate rapid-equilibrium random order with independent binding."
        ),
    },
    "bi_ordered_sequential": {
        "expression": "Vmax*A*B/(Ki_A*Km_B + Km_B*A + Km_A*B + A*B)",
        "description": "Two-substrate compulsory-order ternary complex (A binds first).",
    },
    "bi_ping_pong": {
        "expression": "Vmax*A*B/(Km_B*A + Km_A*B + A*B)",
        "description": "Two-substrate ping-pong (substituted enzyme).",
    },
    "ter_random_independent": {
        "expression": "Vmax*A*B*C/((Km_A + A)*(Km_B + B)*(Km_C + C))",
        "description": (
            "Three-substrate rapid-equilibrium random order with independent binding."
        ),
    },
}


class RateFitError(ValueError):
    """Raised when a rate law cannot be fitted to the given rows."""


@dataclass
class ParameterGuess:
    """Starting value, bounds and whether to estimate one parameter."""

    symbol: str
    initial: float | None = None
    lower: float | None = 0.0
    upper: float | None = None
    vary: bool = True


@dataclass
class RateModel:
    """A candidate rate law."""

    name: str
    expression: str
    variables: dict[str, str] = field(default_factory=dict)
    """Expression symbol -> species id in the rate table. Symbols that already
    equal a species id need no entry."""
    parameters: list[ParameterGuess] = field(default_factory=list)
    """Guesses for parameters; undeclared parameters start at 1, bounded below
    by 0."""

    @classmethod
    def from_template(
        cls, template: str, variables: dict[str, str], name: str | None = None
    ) -> RateModel:
        """Build a model from :data:`RATE_LAW_TEMPLATES`."""
        if template not in RATE_LAW_TEMPLATES:
            msg = f"unknown template {template!r}; known: {sorted(RATE_LAW_TEMPLATES)}"
            raise RateFitError(msg)
        return cls(
            name=name or template,
            expression=RATE_LAW_TEMPLATES[template]["expression"],
            variables=dict(variables),
        )


@dataclass
class RateFitOptions:
    """Options shared by every fit in one call."""

    rate_field: RateField = "specific_rate"
    concentration_unit: str = "mM"
    weighting: RateWeighting = "none"
    group_ids: list[str] | None = None
    measurement_ids: list[str] | None = None
    n_starts: int = 8
    seed: int = 0
    confidence_level: float = 0.95
    include_blanks: bool = False


@dataclass
class RateEstimate:
    """One fitted parameter."""

    symbol: str
    value: float
    stderr: float | None
    ci_lower: float | None
    ci_upper: float | None
    initial: float
    lower: float | None
    upper: float | None
    vary: bool
    at_bound: str | None

    def as_dict(self) -> dict[str, Any]:
        """JSON form."""
        return {
            "symbol": self.symbol,
            "value": self.value,
            "stderr": self.stderr,
            "relative_stderr": (
                abs(self.stderr / self.value)
                if self.stderr is not None and self.value
                else None
            ),
            "ci_lower": self.ci_lower,
            "ci_upper": self.ci_upper,
            "initial": self.initial,
            "lower": self.lower,
            "upper": self.upper,
            "vary": self.vary,
            "at_bound": self.at_bound,
        }


@dataclass
class RateFitResult:
    """One rate law fitted to one set of rows."""

    model: RateModel
    estimates: list[RateEstimate]
    converged: bool
    message: str
    n_points: int
    n_parameters: int
    ssr: float
    chi2: float
    reduced_chi2: float | None
    aic: float | None
    aicc: float | None
    bic: float | None
    r_squared: float | None
    correlation: list[list[float]]
    weighting: RateWeighting
    rows: list[dict[str, Any]]
    notes: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    @property
    def values(self) -> dict[str, float]:
        """Fitted value per symbol, held parameters included."""
        return {e.symbol: e.value for e in self.estimates}

    def as_dict(self) -> dict[str, Any]:
        """JSON form."""
        return {
            "model": {
                "name": self.model.name,
                "expression": self.model.expression,
                "variables": self.model.variables,
            },
            "parameters": [e.as_dict() for e in self.estimates],
            "converged": self.converged,
            "message": self.message,
            "n_points": self.n_points,
            "n_parameters": self.n_parameters,
            "ssr": self.ssr,
            "chi2": self.chi2,
            "reduced_chi2": self.reduced_chi2,
            "aic": self.aic,
            "aicc": self.aicc,
            "bic": self.bic,
            "r_squared": self.r_squared,
            "correlation": {
                "symbols": [e.symbol for e in self.estimates if e.vary],
                "matrix": self.correlation,
            },
            "weighting": self.weighting,
            "rows": self.rows,
            "notes": self.notes,
            "warnings": self.warnings,
        }


# ── data preparation ────────────────────────────────────────────────────────


@dataclass
class _Data:
    x: dict[str, np.ndarray]
    y: np.ndarray
    sigma: np.ndarray
    ids: list[str]
    groups: list[str | None]
    notes: list[str]


def _prepare(
    rows: list[dict[str, Any]],
    model: RateModel,
    options: RateFitOptions,
) -> tuple[_Data, list[str], list[str]]:
    """Extract x, y and weights for the symbols the model needs."""
    try:
        symbols = extract_symbols(model.expression)
    except ExpressionError as exc:
        raise RateFitError(str(exc)) from exc

    species_in_rows: set[str] = set()
    for row in rows:
        species_in_rows.update((row.get("concentrations") or {}).keys())
    variable_map = {s: model.variables.get(s, s) for s in symbols}
    variables = sorted(s for s in symbols if variable_map[s] in species_in_rows)
    declared = {p.symbol for p in model.parameters}
    unbound = [s for s in model.variables if s not in symbols]
    if unbound:
        msg = (
            f"model {model.name!r}: variables {unbound} do not appear in the expression"
        )
        raise RateFitError(msg)
    missing = [s for s in model.variables if model.variables[s] not in species_in_rows]
    if missing:
        msg = (
            f"model {model.name!r}: species {[model.variables[s] for s in missing]} "
            f"have no concentrations in the rate table (known: {sorted(species_in_rows)})"
        )
        raise RateFitError(msg)
    parameters = sorted(s for s in symbols if s not in variables)
    parameters = [p.symbol for p in model.parameters if p.symbol in parameters] + [
        s for s in parameters if s not in declared
    ]
    if not parameters:
        msg = f"model {model.name!r} has no parameters to fit"
        raise RateFitError(msg)

    target = parse_unit(unit_definition(options.concentration_unit))
    notes: list[str] = []
    x: dict[str, list[float]] = {v: [] for v in variables}
    y: list[float] = []
    se: list[float | None] = []
    ids: list[str] = []
    groups: list[str | None] = []
    skipped: dict[str, int] = {}
    wanted_groups = set(options.group_ids) if options.group_ids is not None else None
    wanted_ids = (
        set(options.measurement_ids) if options.measurement_ids is not None else None
    )
    for row in rows:
        if row.get("is_blank") and not options.include_blanks:
            continue
        if wanted_groups is not None and row.get("group_id") not in wanted_groups:
            continue
        if wanted_ids is not None and row.get("measurement_id") not in wanted_ids:
            continue
        value = row.get(options.rate_field)
        if value is None or not math.isfinite(float(value)):
            skipped["no rate"] = skipped.get("no rate", 0) + 1
            continue
        concentrations = row.get("concentrations") or {}
        point: dict[str, float] = {}
        for variable in variables:
            entry = concentrations.get(variable_map[variable])
            if entry is None or entry.get("value") is None:
                break
            amount = float(entry["value"])
            definition = entry.get("unit_definition") or (
                unit_definition(entry["unit"]) if entry.get("unit") else None
            )
            if definition:
                try:
                    amount *= parse_unit(definition).conversion_to(target)
                except UnitError as exc:
                    msg = f"concentration of {variable_map[variable]!r}: {exc}"
                    raise RateFitError(msg) from exc
            point[variable] = amount
        else:
            for variable in variables:
                x[variable].append(point[variable])
            y.append(float(value))
            stderr_key = f"{options.rate_field}_stderr"
            se.append(row.get(stderr_key))
            ids.append(str(row.get("measurement_id")))
            groups.append(row.get("group_id"))
            continue
        skipped["missing concentration"] = skipped.get("missing concentration", 0) + 1
    for reason, count in skipped.items():
        notes.append(f"{count} row(s) excluded: {reason}")
    if len(y) <= len(parameters):
        msg = (
            f"model {model.name!r}: {len(y)} usable row(s) for {len(parameters)} "
            "parameter(s); need more rows than parameters"
        )
        raise RateFitError(msg)

    y_arr = np.asarray(y, dtype=float)
    sigma = _sigmas(y_arr, se, groups, options.weighting, notes)
    data = _Data(
        x={k: np.asarray(v, dtype=float) for k, v in x.items()},
        y=y_arr,
        sigma=sigma,
        ids=ids,
        groups=groups,
        notes=notes,
    )
    return data, variables, parameters


def _sigmas(
    y: np.ndarray,
    stderr: list[float | None],
    groups: list[str | None],
    weighting: RateWeighting,
    notes: list[str],
) -> np.ndarray:
    if weighting == "none":
        return np.ones_like(y)
    if weighting == "stderr":
        values = np.asarray(
            [s if s is not None and s > 0 else np.nan for s in stderr], dtype=float
        )
        if np.all(np.isnan(values)):
            msg = "weighting 'stderr' needs rate standard errors in the rows"
            raise RateFitError(msg)
        floor = 0.1 * float(np.nanmedian(values))
        filled = np.where(np.isnan(values), np.nanmedian(values), values)
        return np.maximum(filled, floor)
    # replicate
    by_group: dict[str, list[int]] = {}
    for index, group in enumerate(groups):
        if group is not None:
            by_group.setdefault(str(group), []).append(index)
    sds: dict[str, float] = {}
    deviations: list[float] = []
    dof = 0
    for group, members in by_group.items():
        if len(members) < 2:
            continue
        values = y[members]
        sds[group] = float(np.std(values, ddof=1))
        deviations.extend((values - values.mean()) ** 2)
        dof += len(members) - 1
    if not sds:
        msg = (
            "weighting 'replicate' needs replicate groups (group_id) with at least "
            "two members"
        )
        raise RateFitError(msg)
    pooled = (
        math.sqrt(sum(deviations) / dof)
        if dof
        else float(np.median(list(sds.values())))
    )
    floor = 0.1 * float(np.median(list(sds.values())))
    sigma = np.full_like(y, pooled)
    for group, members in by_group.items():
        if group in sds:
            sigma[members] = max(sds[group], floor, 1e-300)
    singles = sum(1 for g in groups if g is None or str(g) not in sds)
    notes.append(
        f"replicate weighting from {len(sds)} group(s); pooled SD {pooled:.4g} used "
        f"for {singles} row(s) without replicates; SD floor {floor:.4g}",
    )
    return np.maximum(sigma, max(floor, 1e-300))


# ── fitting ─────────────────────────────────────────────────────────────────


def fit_rate_law(
    rows: list[dict[str, Any]],
    model: RateModel,
    options: RateFitOptions | None = None,
    *,
    fixed: dict[str, float] | None = None,
    start: dict[str, float] | None = None,
) -> RateFitResult:
    """Fit one rate law to the rows of a rate table.

    Args:
        rows: Rate-table rows (``RateTable.as_dict()["rows"]`` or the same shape:
            ``concentrations``, the rate field, its ``_stderr``, ``group_id``).
        model: The rate law.
        options: Shared options.
        fixed: Parameters held at the given values for this fit (used by the
            profile likelihood); they override ``vary`` in the model.
        start: Override starting values (warm start).

    Raises:
        RateFitError: When the model or the rows cannot be used.
    """
    options = options or RateFitOptions()
    fixed = fixed or {}
    data, variables, symbols = _prepare(rows, model, options)
    try:
        func = compile_expression(
            model.expression, [*variables, *symbols], context=f"rate law {model.name!r}"
        )
    except ExpressionError as exc:
        raise RateFitError(str(exc)) from exc

    guesses = {p.symbol: p for p in model.parameters}
    specs = [guesses.get(s, ParameterGuess(symbol=s)) for s in symbols]
    held = {s.symbol for s in specs if not s.vary} | set(fixed)
    theta = np.array(
        [
            fixed.get(
                s.symbol,
                (start or {}).get(
                    s.symbol, s.initial if s.initial is not None else 1.0
                ),
            )
            for s in specs
        ],
        dtype=float,
    )
    free = [i for i, s in enumerate(specs) if s.symbol not in held]
    if not free:
        msg = f"model {model.name!r}: every parameter is held"
        raise RateFitError(msg)
    lower = np.array(
        [-np.inf if specs[i].lower is None else specs[i].lower for i in free],
        dtype=float,
    )
    upper = np.array(
        [np.inf if specs[i].upper is None else specs[i].upper for i in free],
        dtype=float,
    )
    use_log = [bool(lower[k] >= 0 and theta[free[k]] > 0) for k in range(len(free))]

    def to_fit(values: np.ndarray) -> np.ndarray:
        return np.array(
            [math.log(v) if lg else v for v, lg in zip(values, use_log, strict=True)]
        )

    def from_fit(values: np.ndarray) -> np.ndarray:
        return np.array(
            [
                math.exp(min(v, 700.0)) if lg else v
                for v, lg in zip(values, use_log, strict=True)
            ]
        )

    lo = np.array(
        [
            (math.log(lower[k]) if lower[k] > 0 else -np.inf)
            if use_log[k]
            else lower[k]
            for k in range(len(free))
        ]
    )
    hi = np.array(
        [
            (math.log(upper[k]) if np.isfinite(upper[k]) else np.inf)
            if use_log[k]
            else upper[k]
            for k in range(len(free))
        ]
    )
    x0 = np.clip(to_fit(np.maximum(theta[free], 1e-300)), lo + 1e-9, hi - 1e-9)
    columns = [data.x[v] for v in variables]

    def predict(full: np.ndarray) -> np.ndarray:
        out = func(*columns, *full)
        return np.broadcast_to(np.asarray(out, dtype=float), data.y.shape)

    def residual(z: np.ndarray) -> np.ndarray:
        full = theta.copy()
        full[free] = from_fit(z)
        with np.errstate(all="ignore"):
            r = (predict(full) - data.y) / data.sigma
        return np.clip(np.where(np.isfinite(r), r, 1e6), -1e6, 1e6)

    starts = [x0]
    if options.n_starts > 1:
        window = 2.0 * math.log(10.0)
        low = np.where(np.isfinite(lo), lo, x0 - window)
        high = np.where(np.isfinite(hi), hi, x0 + window)
        sampler = qmc.LatinHypercube(d=len(free), seed=options.seed)
        starts.extend(
            low + row * (high - low) for row in sampler.random(options.n_starts - 1)
        )
    solutions = []
    warnings: list[str] = []
    for z in starts:
        try:
            solutions.append(
                least_squares(residual, z, bounds=(lo, hi), method="trf", x_scale="jac")
            )
        except (ValueError, ArithmeticError) as exc:
            warnings.append(f"a start failed ({exc})")
    if not solutions:
        msg = f"model {model.name!r}: every optimiser start failed"
        raise RateFitError(msg)
    best = min(solutions, key=lambda s: float(s.cost))
    full = theta.copy()
    full[free] = from_fit(best.x)

    predicted = predict(full)
    raw = predicted - data.y
    weighted = raw / data.sigma
    n, p = int(data.y.size), len(free)
    ssr = float(np.sum(raw**2))
    chi2 = float(np.sum(weighted**2))
    dof = n - p
    reduced = chi2 / dof if dof > 0 else None
    aic = n * math.log(chi2 / n) + 2 * p if chi2 > 0 else None
    bic = n * math.log(chi2 / n) + p * math.log(n) if chi2 > 0 else None
    aicc = (
        aic + 2 * p * (p + 1) / (n - p - 1)
        if aic is not None and n - p - 1 > 0
        else None
    )
    sst = float(np.sum((data.y - data.y.mean()) ** 2))
    r2 = 1.0 - ssr / sst if sst > 0 else None

    # Covariance in natural space from the analytic-model Jacobian.
    jac = _jacobian(
        lambda v: (predict(_put(theta, free, v)) - data.y) / data.sigma, full[free]
    )
    stderr, correlation = _covariance(jac, reduced)
    if stderr is None:
        warnings.append(
            "the Jacobian is (near-)singular: the data do not determine every parameter "
            "separately, so no standard errors are reported. Profile the parameters to "
            "see which ones",
        )
    critical = float(student_t.ppf(0.5 + options.confidence_level / 2, max(dof, 1)))
    estimates: list[RateEstimate] = []
    k = 0
    for i, spec in enumerate(specs):
        vary = i in free
        value = float(full[i])
        se = ci_lo = ci_hi = None
        at_bound = None
        if vary:
            if stderr is not None:
                se = float(stderr[k])
                if use_log[k] and value > 0:
                    # Log-normal interval: cannot cross zero for a positive parameter.
                    rel = se / value
                    ci_lo = value * math.exp(max(-critical * rel, -700.0))
                    ci_hi = value * math.exp(min(critical * rel, 700.0))
                else:
                    ci_lo, ci_hi = value - critical * se, value + critical * se
            span = 1e-6 * max(abs(value), 1e-12)
            if spec.lower is not None and abs(value - spec.lower) <= span:
                at_bound = "lower"
            elif spec.upper is not None and abs(spec.upper - value) <= span:
                at_bound = "upper"
            if at_bound:
                warnings.append(f"{spec.symbol} converged onto its {at_bound} bound")
            k += 1
        estimates.append(
            RateEstimate(
                symbol=spec.symbol,
                value=value,
                stderr=se,
                ci_lower=ci_lo,
                ci_upper=ci_hi,
                initial=float(theta[i]),
                lower=spec.lower,
                upper=spec.upper,
                vary=vary,
                at_bound=at_bound,
            )
        )
    if stderr is not None:
        varied = [e.symbol for e in estimates if e.vary]
        for a in range(len(varied)):
            for b in range(a + 1, len(varied)):
                if abs(correlation[a][b]) > 0.99:
                    warnings.append(
                        f"{varied[a]} and {varied[b]} are strongly correlated "
                        f"(r = {correlation[a][b]:+.4f})",
                    )

    out_rows = [
        {
            "measurement_id": data.ids[i],
            "group_id": data.groups[i],
            **{variable: float(data.x[variable][i]) for variable in variables},
            "observed": float(data.y[i]),
            "predicted": float(predicted[i]),
            "residual": float(raw[i]),
            "sigma": float(data.sigma[i]),
        }
        for i in range(n)
    ]
    notes = list(data.notes)
    if held:
        notes.append(
            "held: "
            + ", ".join(f"{s} = {full[symbols.index(s)]:.6g}" for s in sorted(held))
        )
    return RateFitResult(
        model=model,
        estimates=estimates,
        converged=bool(best.success),
        message=str(best.message),
        n_points=n,
        n_parameters=p,
        ssr=ssr,
        chi2=chi2,
        reduced_chi2=reduced,
        aic=aic,
        aicc=aicc,
        bic=bic,
        r_squared=r2,
        correlation=correlation,
        weighting=options.weighting,
        rows=out_rows,
        notes=notes,
        warnings=warnings,
    )


def _put(theta: np.ndarray, free: list[int], values: np.ndarray) -> np.ndarray:
    full = theta.copy()
    full[free] = values
    return full


def _jacobian(func: Any, x: np.ndarray) -> np.ndarray:
    """Central-difference Jacobian with a relative step."""
    columns = []
    for i in range(x.size):
        step = 1e-6 * max(abs(x[i]), 1e-12)
        up, down = x.copy(), x.copy()
        up[i] += step
        down[i] -= step
        columns.append((func(up) - func(down)) / (2 * step))
    return np.column_stack(columns)


def _covariance(
    jac: np.ndarray, reduced_chi2: float | None
) -> tuple[np.ndarray | None, list[list[float]]]:
    p = jac.shape[1]
    empty = [[float("nan")] * p for _ in range(p)]
    if reduced_chi2 is None or not np.all(np.isfinite(jac)):
        return None, empty
    norms = np.linalg.norm(jac, axis=0)
    if np.any(norms == 0):
        return None, empty
    scaled = jac / norms
    _, singular, right = np.linalg.svd(scaled, full_matrices=False)
    if singular[-1] <= 1e-10 * singular[0]:
        return None, empty
    covariance = (right.T / singular**2) @ right / np.outer(norms, norms) * reduced_chi2
    diagonal = np.diag(covariance)
    if np.any(diagonal <= 0):
        return None, empty
    stderr = np.sqrt(diagonal)
    correlation = covariance / np.outer(stderr, stderr)
    return stderr, [[float(v) for v in row] for row in correlation]


# ── model comparison ────────────────────────────────────────────────────────


@dataclass
class ModelComparison:
    """Several rate laws fitted to the same rows."""

    fits: list[RateFitResult]
    failures: list[dict[str, str]]
    criterion: str
    notes: list[str] = field(default_factory=list)

    def table(self) -> list[dict[str, Any]]:
        """One row per successful fit, best (lowest criterion) first."""
        scored = [f for f in self.fits if getattr(f, self.criterion) is not None]
        scored.sort(key=lambda f: getattr(f, self.criterion))
        if not scored:
            return []
        best = getattr(scored[0], self.criterion)
        deltas = [getattr(f, self.criterion) - best for f in scored]
        weights = np.exp(-0.5 * np.asarray(deltas))
        weights = weights / weights.sum()
        return [
            {
                "rank": rank + 1,
                "model": fit.model.name,
                "n_parameters": fit.n_parameters,
                "n_points": fit.n_points,
                "ssr": fit.ssr,
                "chi2": fit.chi2,
                "reduced_chi2": fit.reduced_chi2,
                "aic": fit.aic,
                "aicc": fit.aicc,
                "bic": fit.bic,
                f"delta_{self.criterion}": float(delta),
                "akaike_weight": float(weight),
                "converged": fit.converged,
                "warnings": len(fit.warnings),
            }
            for rank, (fit, delta, weight) in enumerate(
                zip(scored, deltas, weights, strict=True)
            )
        ]

    def as_dict(self) -> dict[str, Any]:
        """JSON form: the ranking table plus every fit in full."""
        return {
            "criterion": self.criterion,
            "table": self.table(),
            "fits": [f.as_dict() for f in self.fits],
            "failures": self.failures,
            "notes": self.notes,
        }


def compare_models(
    rows: list[dict[str, Any]],
    models: list[RateModel],
    options: RateFitOptions | None = None,
    *,
    criterion: Literal["aicc", "aic", "bic"] = "aicc",
) -> ModelComparison:
    """Fit every model to the same rows and rank them.

    AICc is the default criterion because rate tables are small (tens of rows)
    relative to the parameter counts of multi-substrate laws, where plain AIC
    under-penalises the extra parameters. Akaike weights are computed from the
    chosen criterion. A model that fails to fit is reported, not dropped.
    """
    options = options or RateFitOptions()
    fits: list[RateFitResult] = []
    failures: list[dict[str, str]] = []
    for model in models:
        try:
            fits.append(fit_rate_law(rows, model, options))
        except RateFitError as exc:
            failures.append({"model": model.name, "error": str(exc)})
    notes = []
    counts = {f.n_points for f in fits}
    if len(counts) > 1:
        notes.append(
            f"models were fitted to different numbers of rows {sorted(counts)} (a model "
            "omitting a species keeps rows another drops); information criteria are "
            "only comparable on identical data",
        )
    return ModelComparison(
        fits=fits, failures=failures, criterion=criterion, notes=notes
    )


def rate_model_from_dict(payload: dict[str, Any]) -> RateModel:
    """Build a :class:`RateModel` from its JSON form (API requests)."""
    expression = payload.get("expression")
    template = payload.get("template")
    if not expression and template:
        if template not in RATE_LAW_TEMPLATES:
            msg = f"unknown template {template!r}; known: {sorted(RATE_LAW_TEMPLATES)}"
            raise RateFitError(msg)
        expression = RATE_LAW_TEMPLATES[template]["expression"]
    if not expression:
        msg = "a model needs an 'expression' or a 'template'"
        raise RateFitError(msg)
    return RateModel(
        name=str(payload.get("name") or template or "model"),
        expression=str(expression),
        variables=dict(payload.get("variables") or {}),
        parameters=[
            ParameterGuess(
                symbol=str(p["symbol"]),
                initial=p.get("initial"),
                lower=p.get("lower", 0.0),
                upper=p.get("upper"),
                vary=bool(p.get("vary", True)),
            )
            for p in payload.get("parameters") or []
        ],
    )


__all__ = [
    "RATE_LAW_TEMPLATES",
    "ModelComparison",
    "ParameterGuess",
    "RateEstimate",
    "RateFitError",
    "RateFitOptions",
    "RateFitResult",
    "RateModel",
    "compare_models",
    "fit_rate_law",
    "rate_model_from_dict",
]
