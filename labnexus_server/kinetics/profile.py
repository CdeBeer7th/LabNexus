"""Profile-likelihood identifiability analysis.

The Jacobian-based standard errors the fitters report are a local, quadratic
approximation. They say nothing reliable when the cost surface is flat in one
direction or bends away from a quadratic, which is exactly when an estimate
cannot be trusted. The profile likelihood (Raue et al. 2009, Bioinformatics
25:1923) asks the question directly: step one parameter across a range, refit
every other parameter at each step, and watch how much worse the best fit
gets.

For each parameter the profile gives

* the curve ``chi2(theta_i) / chi2_0`` (``SSR/SSR0`` when unweighted), the plot
  Wessels (2025) reports;
* a confidence interval where the curve crosses the likelihood-ratio
  threshold;
* a verdict:

  ``identifiable``
      the profile crosses the threshold on both sides;
  ``practically_non_identifiable``
      it rises but stays below the threshold on at least one side within the
      scanned range -- more or better data would pin it down;
  ``structurally_non_identifiable``
      it is flat: the model can trade this parameter against others at no
      cost whatever the data, so no experiment of this design can determine
      it.

Threshold
---------

With known measurement errors (weighted fit, chi^2 in absolute units) the
interval is ``chi2 - chi2_0 <= q`` with ``q`` the ``level`` quantile of
chi^2 with one degree of freedom (3.84 at 95 %). With the noise level estimated
from the residuals (unweighted, or weights only relative) the likelihood ratio
is ``n ln(chi2 / chi2_0) <= q``, i.e. ``chi2 / chi2_0 <= exp(q / n)``. Both are
reported; ``threshold_mode`` picks which one decides the interval.
"""

from __future__ import annotations

import copy
import math
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Literal

import numpy as np
from scipy.stats import chi2 as chi2_dist

ThresholdMode = Literal["likelihood_ratio", "absolute"]
Verdict = Literal[
    "identifiable",
    "practically_non_identifiable",
    "structurally_non_identifiable",
]

#: Relative change of chi^2 across the whole scanned range below which a
#: profile is called flat (structurally non-identifiable).
_FLAT_TOLERANCE = 1e-4


@dataclass
class ProfileOptions:
    """How to scan one parameter."""

    n_points: int = 31
    span_decades: float = 1.5
    """Positive parameters: scan ``estimate * 10**[-span, +span]`` (log grid)."""
    span_stderr: float = 10.0
    """Other parameters: scan ``estimate +/- span_stderr * stderr`` (linear)."""
    lower: float | None = None
    upper: float | None = None
    level: float = 0.95
    threshold_mode: ThresholdMode = "likelihood_ratio"
    refine_steps: int = 12
    """Bisection refits used to place each confidence bound."""


@dataclass
class ProfilePoint:
    """One step of a profile."""

    value: float
    chi2: float | None
    ratio: float | None
    others: dict[str, float]


@dataclass
class ParameterProfile:
    """The profile of one parameter."""

    symbol: str
    estimate: float
    chi2_0: float
    n_points_data: int
    threshold_ratio: float
    threshold_delta_chi2: float
    threshold_mode: ThresholdMode
    points: list[ProfilePoint]
    ci_lower: float | None
    ci_upper: float | None
    verdict: Verdict
    scanned: tuple[float, float]
    notes: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        """JSON form."""
        return {
            "symbol": self.symbol,
            "estimate": self.estimate,
            "chi2_0": self.chi2_0,
            "n_points_data": self.n_points_data,
            "threshold_ratio": self.threshold_ratio,
            "threshold_delta_chi2": self.threshold_delta_chi2,
            "threshold_mode": self.threshold_mode,
            "ci_lower": self.ci_lower,
            "ci_upper": self.ci_upper,
            "verdict": self.verdict,
            "scanned": list(self.scanned),
            "points": [
                {"value": p.value, "chi2": p.chi2, "ratio": p.ratio, "others": p.others}
                for p in self.points
            ],
            "notes": self.notes,
        }


Refit = Callable[[str, float, dict[str, float]], tuple[float, dict[str, float]] | None]
"""``refit(symbol, value, warm_start) -> (chi2, fitted others)`` or ``None``."""


def profile_parameter(
    symbol: str,
    estimate: float,
    stderr: float | None,
    chi2_0: float,
    n_data: int,
    best: dict[str, float],
    refit: Refit,
    options: ProfileOptions | None = None,
) -> ParameterProfile:
    """Profile one parameter with a caller-supplied refit.

    The scan walks outwards from the estimate in both directions, each step
    warm-started from its neighbour, which keeps the refits on the same branch
    of the cost surface instead of jumping between optima.
    """
    options = options or ProfileOptions()
    q = float(chi2_dist.ppf(options.level, 1))
    threshold_ratio = math.exp(q / max(n_data, 1))
    notes: list[str] = []

    if estimate > 0 and (options.lower is None or options.lower > 0):
        low = options.lower or estimate * 10 ** (-options.span_decades)
        high = options.upper or estimate * 10**options.span_decades
        half = max(options.n_points // 2, 2)
        down = np.geomspace(estimate, low, half + 1)[1:]
        up = np.geomspace(estimate, high, half + 1)[1:]
    else:
        width = (stderr or abs(estimate) or 1.0) * options.span_stderr
        low = options.lower if options.lower is not None else estimate - width
        high = options.upper if options.upper is not None else estimate + width
        half = max(options.n_points // 2, 2)
        down = np.linspace(estimate, low, half + 1)[1:]
        up = np.linspace(estimate, high, half + 1)[1:]

    centre = ProfilePoint(estimate, chi2_0, 1.0, dict(best))
    points_down: list[ProfilePoint] = []
    points_up: list[ProfilePoint] = []
    for grid, sink in ((down, points_down), (up, points_up)):
        warm = dict(best)
        for value in grid:
            outcome = refit(symbol, float(value), warm)
            if outcome is None:
                sink.append(ProfilePoint(float(value), None, None, {}))
                continue
            chi2, others = outcome
            warm = dict(others)
            ratio = chi2 / chi2_0 if chi2_0 > 0 else None
            sink.append(ProfilePoint(float(value), chi2, ratio, others))
    points = [*reversed(points_down), centre, *points_up]

    def crossing(side: list[ProfilePoint]) -> float | None:
        previous = centre
        for point in side:
            if point.chi2 is None:
                continue
            if _exceeds(point, chi2_0, q, threshold_ratio, options.threshold_mode):
                return refine(previous, point)
            previous = point
        return None

    def refine(inside: ProfilePoint, outside: ProfilePoint) -> float:
        """Bisect between the last step inside and the first step outside.

        A grid coarse enough to scan two decades in a few dozen refits is far
        too coarse to place the crossing by linear interpolation of a
        curve that is quadratic near the optimum, so the crossing is narrowed
        down with extra refits, warm-started from the inside step.
        """
        for _ in range(options.refine_steps):
            if inside.value > 0 and outside.value > 0:
                middle = math.sqrt(inside.value * outside.value)
            else:
                middle = 0.5 * (inside.value + outside.value)
            outcome = refit(symbol, middle, inside.others or dict(best))
            if outcome is None:
                break
            chi2, others = outcome
            point = ProfilePoint(
                middle, chi2, chi2 / chi2_0 if chi2_0 > 0 else None, others
            )
            refined.append(point)
            if _exceeds(point, chi2_0, q, threshold_ratio, options.threshold_mode):
                outside = point
            else:
                inside = point
        return _interpolate(
            inside, outside, chi2_0, q, threshold_ratio, options.threshold_mode
        )

    refined: list[ProfilePoint] = []

    if all(p.chi2 is None for p in (*points_down, *points_up)):
        msg = f"every profile step of {symbol!r} failed to refit"
        raise ValueError(msg)

    ci_lower = crossing(points_down)
    ci_upper = crossing(points_up)
    points = sorted([*points, *refined], key=lambda p: p.value)
    finite = [p.chi2 for p in points if p.chi2 is not None]
    spread = (max(finite) - min(finite)) / max(chi2_0, 1e-300) if finite else 0.0
    if spread < _FLAT_TOLERANCE:
        verdict: Verdict = "structurally_non_identifiable"
        notes.append(
            f"profile is flat: chi2 changes by {spread:.2e} (relative) across the "
            "scanned range",
        )
    elif ci_lower is not None and ci_upper is not None:
        verdict = "identifiable"
    else:
        verdict = "practically_non_identifiable"
        open_sides = [
            side
            for side, ci in (("lower", ci_lower), ("upper", ci_upper))
            if ci is None
        ]
        notes.append(
            f"the threshold is not reached on the {' and '.join(open_sides)} side "
            f"within [{float(low):.4g}, {float(high):.4g}]",
        )
    failed = sum(1 for p in points if p.chi2 is None)
    if failed:
        notes.append(f"{failed} profile step(s) failed to refit and were skipped")

    return ParameterProfile(
        symbol=symbol,
        estimate=estimate,
        chi2_0=chi2_0,
        n_points_data=n_data,
        threshold_ratio=threshold_ratio,
        threshold_delta_chi2=q,
        threshold_mode=options.threshold_mode,
        points=points,
        ci_lower=ci_lower,
        ci_upper=ci_upper,
        verdict=verdict,
        scanned=(float(low), float(high)),
        notes=notes,
    )


def _exceeds(
    point: ProfilePoint, chi2_0: float, q: float, ratio: float, mode: ThresholdMode
) -> bool:
    assert point.chi2 is not None
    if mode == "absolute":
        return point.chi2 - chi2_0 > q
    return point.chi2 > chi2_0 * ratio


def _interpolate(
    a: ProfilePoint,
    b: ProfilePoint,
    chi2_0: float,
    q: float,
    ratio: float,
    mode: ThresholdMode,
) -> float:
    """Linear interpolation of the crossing between two profile steps."""
    target = chi2_0 + q if mode == "absolute" else chi2_0 * ratio
    assert a.chi2 is not None and b.chi2 is not None
    if b.chi2 == a.chi2:
        return b.value
    fraction = (target - a.chi2) / (b.chi2 - a.chi2)
    return a.value + fraction * (b.value - a.value)


# ── adapters ────────────────────────────────────────────────────────────────


def profile_rate_fit(
    rows: list[dict[str, Any]],
    model: Any,
    fit: Any,
    options: Any = None,
    *,
    symbols: list[str] | None = None,
    profile_options: ProfileOptions | None = None,
) -> list[ParameterProfile]:
    """Profile the parameters of a :func:`~.rate_fit.fit_rate_law` result."""
    from .rate_fit import RateFitError, fit_rate_law

    profile_options = profile_options or ProfileOptions()
    targets = symbols or [e.symbol for e in fit.estimates if e.vary]
    by_symbol = {e.symbol: e for e in fit.estimates}
    profiles: list[ParameterProfile] = []
    for symbol in targets:
        estimate = by_symbol[symbol]

        def refit(
            name: str, value: float, warm: dict[str, float]
        ) -> tuple[float, dict[str, float]] | None:
            local = copy.copy(options)
            if local is not None:
                local.n_starts = 1
            try:
                result = fit_rate_law(
                    rows, model, local, fixed={name: value}, start=warm
                )
            except RateFitError:
                return None
            return result.chi2, {e.symbol: e.value for e in result.estimates}

        profiles.append(
            profile_parameter(
                symbol,
                estimate.value,
                estimate.stderr,
                fit.chi2,
                fit.n_points,
                fit.values,
                refit,
                profile_options,
            )
        )
    return profiles


def profile_document_fit(
    document: dict[str, Any],
    result: Any,
    fit_options: Any = None,
    *,
    symbols: list[str] | None = None,
    profile_options: ProfileOptions | None = None,
) -> list[ParameterProfile]:
    """Profile the parameters of an ODE :func:`~.fitting.fit_document` result.

    Each step holds the profiled parameter (``fit: false`` at the step value)
    and refits the rest from the previous step's estimates with a single
    start. A progress-curve refit integrates the model many times, so this is
    the expensive analysis in the package: budget roughly ``n_points`` fits per
    parameter.
    """
    from .fitting import FitOptions, fit_document

    profile_options = profile_options or ProfileOptions()
    base = fit_options or FitOptions()
    fitted_symbols = [e.symbol for e in result.estimates]
    targets = symbols or fitted_symbols

    profiles: list[ParameterProfile] = []
    for symbol in targets:
        estimate = next(e for e in result.estimates if e.symbol == symbol)

        def refit(
            name: str, value: float, warm: dict[str, float]
        ) -> tuple[float, dict[str, float]] | None:
            trial = copy.deepcopy(document)
            for parameter in trial.get("parameters") or []:
                key = str(parameter.get("symbol") or parameter.get("id"))
                if key == name:
                    parameter["value"] = value
                    parameter["initial_value"] = value
                elif key in warm:
                    parameter["initial_value"] = warm[key]
            options = copy.copy(base)
            options.n_starts = 1
            options.fit_parameters = [s for s in fitted_symbols if s != name]
            if not options.fit_parameters:
                # Profiling the only free parameter: there is nothing to
                # re-optimise, only the SSR at this value to evaluate. The
                # engine needs at least one free parameter, so the profiled one
                # is "fitted" inside a band of relative width 1e-9 around the
                # step value, which returns the SSR at that value.
                for parameter in trial.get("parameters") or []:
                    key = str(parameter.get("symbol") or parameter.get("id"))
                    if key == name:
                        band = max(abs(value) * 1e-9, 1e-15)
                        parameter["lower_bound"] = value - band
                        parameter["upper_bound"] = value + band
                        parameter.pop("fit", None)
                options.fit_parameters = [name]
                options.log_scale = "never"
            try:
                step, _ = fit_document(trial, options)
            except (ValueError, RuntimeError, ArithmeticError):
                return None
            return step.ssr, {e.symbol: e.value for e in step.estimates}

        profiles.append(
            profile_parameter(
                symbol,
                estimate.value,
                estimate.stderr,
                result.ssr,
                result.n_points,
                result.values,
                refit,
                profile_options,
            )
        )
    return profiles


__all__ = [
    "ParameterProfile",
    "ProfileOptions",
    "ProfilePoint",
    "profile_document_fit",
    "profile_parameter",
    "profile_rate_fit",
]
