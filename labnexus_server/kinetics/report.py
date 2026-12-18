"""Human-readable rendering of a :class:`~labnexus_kinetics.fitting.FitResult`."""

from __future__ import annotations

import math

from .fitting import FitResult


def _format_number(value: float | None, digits: int = 4) -> str:
    """Format a float for a report table, or ``-`` when absent."""
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return "-"
    if value == 0:
        return "0"
    magnitude = abs(value)
    if magnitude >= 1e4 or magnitude < 1e-3:
        return f"{value:.{digits}e}"
    return f"{value:.{digits}g}"


def format_report(result: FitResult, *, title: str = "Kinetic fit") -> str:
    """Render a fit result as a Markdown report.

    Args:
        result: The fit to render.
        title: Heading text.

    Returns:
        A Markdown string covering parameter estimates with uncertainties,
        goodness-of-fit statistics, the parameter correlation matrix, the
        worst-fitting measurements, and every note and warning the engine
        raised.
    """
    lines: list[str] = [f"# {title}", ""]

    status = "converged" if result.converged else "did NOT converge"
    lines += [
        f"Global fit of {result.n_parameters} parameter(s) to "
        f"{result.n_points} observations across "
        f"{len(result.per_measurement)} measurement(s) - {status}.",
        "",
        f"- Optimiser message: {result.message}",
        f"- Residual evaluations: {result.n_function_evaluations}",
        f"- Concentration scale: `{result.concentration_unit}`; "
        f"time scale: `{result.time_unit}`",
        "",
        "## Parameter estimates",
        "",
        "| Parameter | Estimate | Std. error | Rel. error | 95% CI | Scale | Flag |",
        "|---|---|---|---|---|---|---|",
    ]

    for estimate in result.estimates:
        relative = (
            f"{abs(estimate.stderr / estimate.value) * 100:.1f}%"
            if estimate.stderr is not None and estimate.value != 0
            else "-"
        )
        interval = (
            f"{_format_number(estimate.ci_lower)} - {_format_number(estimate.ci_upper)}"
            if estimate.ci_lower is not None
            else "-"
        )
        lines.append(
            f"| `{estimate.symbol}` | {_format_number(estimate.value)} | "
            f"{_format_number(estimate.stderr)} | {relative} | {interval} | "
            f"{'log' if estimate.log_fitted else 'linear'} | "
            f"{estimate.at_bound or ''} |",
        )

    lines += [
        "",
        "## Goodness of fit",
        "",
        "| Statistic | Value |",
        "|---|---|",
        f"| SSR | {_format_number(result.ssr)} |",
        f"| RMSE | {_format_number(result.rmse)} |",
        f"| R-squared | {_format_number(result.r_squared)} |",
        f"| AIC | {_format_number(result.aic)} |",
        f"| BIC | {_format_number(result.bic)} |",
        "",
    ]

    if result.correlation_symbols and not math.isnan(result.correlation[0][0]):
        lines += [
            "## Parameter correlation",
            "",
            "| | " + " | ".join(f"`{s}`" for s in result.correlation_symbols) + " |",
            "|---" * (len(result.correlation_symbols) + 1) + "|",
        ]
        for symbol, row in zip(
            result.correlation_symbols,
            result.correlation,
            strict=True,
        ):
            lines.append(
                f"| `{symbol}` | " + " | ".join(f"{v:+.3f}" for v in row) + " |",
            )
        lines.append("")

    worst = sorted(result.per_measurement, key=lambda m: m.rmse, reverse=True)[:5]
    if worst:
        lines += [
            "## Worst-fitting measurements",
            "",
            "| Measurement | Points | RMSE | Max abs. residual |",
            "|---|---|---|---|",
        ]
        lines += [
            f"| {m.name} | {m.n_points} | {_format_number(m.rmse)} | "
            f"{_format_number(m.max_abs_residual)} |"
            for m in worst
        ]
        lines.append("")

    if result.warnings:
        lines += ["## Warnings", ""]
        lines += [f"- {w}" for w in result.warnings]
        lines.append("")

    if result.notes:
        lines += ["## Document notes", ""]
        lines += [f"- {n}" for n in result.notes]
        lines.append("")

    return "\n".join(lines)


__all__ = ["format_report"]
