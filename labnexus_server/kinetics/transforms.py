"""Time-series transforms with provenance.

Raw time courses rarely go into a fit untouched. The reaction was started
before the first read (plate transfer, NMR shimming: a *dead time*), the first
recorded point is declared ``t = 0``, the time axis is multiplied by the
protein concentration to compare lysates (Heusdens 2025), or the tail past
substrate exhaustion is trimmed. Done in a notebook, these steps are invisible
in the deposited data. Here every transform is an explicit, ordered operation
whose parameters, scope and effect are returned as a provenance record, which
the API stores beside the document revision it produced.

Operations (``op``):

``time_offset``   ``t <- t + value``                (dead-time correction: +30 s)
``time_zero``     ``t <- t - t[0]``                 (first point becomes t = 0)
``time_scale``    ``t <- t * value``                (e.g. x protein concentration)
``trim``          keep ``t_min <= t <= t_max``
``value_offset``  ``y <- y + value``
``value_scale``   ``y <- y * value``

``value`` / ``t_min`` / ``t_max`` for time operations are in ``unit`` (default:
each series' own ``time_unit``). Scope with ``measurement_ids``, ``group_ids``
and ``species_ids`` (all optional; omitted means every one). The input is never
modified.
"""

from __future__ import annotations

import copy
from dataclasses import dataclass, field
from typing import Any

from .unit_strings import unit_definition
from .units import DIMENSIONLESS, UnitError, parse_unit

_OPS = frozenset(
    {"time_offset", "time_zero", "time_scale", "trim", "value_offset", "value_scale"}
)


class TransformError(ValueError):
    """Raised for an unknown operation or missing argument."""


@dataclass
class TransformResult:
    """Transformed document plus the provenance of every step."""

    document: dict[str, Any]
    steps: list[dict[str, Any]]
    changed_measurements: list[str]
    notes: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        """JSON form, excluding the document."""
        return {
            "steps": self.steps,
            "changed_measurements": self.changed_measurements,
            "notes": self.notes,
        }


def _factor(entry: dict[str, Any], unit: str | None) -> float:
    """Factor converting a value in ``unit`` into the series' own time unit."""
    if not unit:
        return 1.0
    series_unit = parse_unit(entry.get("time_unit"))
    if series_unit is DIMENSIONLESS:
        return 1.0
    try:
        return parse_unit(unit_definition(unit)).conversion_to(series_unit)
    except UnitError as exc:
        msg = f"unit {unit!r}: {exc}"
        raise TransformError(msg) from exc


def apply_transforms(
    document: dict[str, Any], operations: list[dict[str, Any]]
) -> TransformResult:
    """Apply ``operations`` in order; see the module docstring.

    Raises:
        TransformError: On an unknown op, a missing ``value``, or a scope that
            matches nothing.
    """
    updated = copy.deepcopy(document)
    steps: list[dict[str, Any]] = []
    changed: set[str] = set()
    notes: list[str] = []

    for number, operation in enumerate(operations, start=1):
        op = operation.get("op")
        if op not in _OPS:
            msg = f"step {number}: unknown op {op!r}; known: {sorted(_OPS)}"
            raise TransformError(msg)
        value = operation.get("value")
        if (
            op in ("time_offset", "time_scale", "value_offset", "value_scale")
            and value is None
        ):
            msg = f"step {number}: {op} needs a 'value'"
            raise TransformError(msg)
        if (
            op == "trim"
            and operation.get("t_min") is None
            and operation.get("t_max") is None
        ):
            msg = f"step {number}: trim needs t_min and/or t_max"
            raise TransformError(msg)
        try:
            amount = float(value) if value is not None else 0.0
            t_min = operation.get("t_min")
            t_max = operation.get("t_max")
            low_value = float(t_min) if t_min is not None else None
            high_value = float(t_max) if t_max is not None else None
        except (TypeError, ValueError) as exc:
            msg = f"step {number}: value, t_min and t_max must be numbers"
            raise TransformError(msg) from exc
        measurement_ids = operation.get("measurement_ids")
        group_ids = operation.get("group_ids")
        species_ids = operation.get("species_ids")

        touched_series = 0
        points_removed = 0
        touched: list[str] = []
        for measurement in updated.get("measurements") or []:
            mid = str(measurement.get("id"))
            if measurement_ids is not None and mid not in measurement_ids:
                continue
            if (
                group_ids is not None
                and str(measurement.get("group_id")) not in group_ids
            ):
                continue
            hit = False
            for entry in measurement.get("species_data") or []:
                if (
                    species_ids is not None
                    and entry.get("species_id") not in species_ids
                ):
                    continue
                times = [float(t) for t in entry.get("time") or []]
                data = [float(v) for v in entry.get("data") or []]
                if not times:
                    continue
                unit = operation.get("unit")
                if op == "time_offset":
                    shift = amount * _factor(entry, unit)
                    times = [t + shift for t in times]
                elif op == "time_zero":
                    first = min(times)
                    times = [t - first for t in times]
                elif op == "time_scale":
                    times = [t * amount for t in times]
                elif op == "trim":
                    factor = _factor(entry, unit)
                    low = low_value * factor if low_value is not None else float("-inf")
                    high = (
                        high_value * factor if high_value is not None else float("inf")
                    )
                    keep = [i for i, t in enumerate(times) if low <= t <= high]
                    points_removed += len(times) - len(keep)
                    times = [times[i] for i in keep]
                    data = [data[i] for i in keep] if data else data
                elif op == "value_offset":
                    data = [v + amount for v in data]
                elif op == "value_scale":
                    data = [v * amount for v in data]
                entry["time"] = times
                entry["data"] = data
                touched_series += 1
                hit = True
            if hit:
                touched.append(mid)
                changed.add(mid)
        if not touched:
            msg = f"step {number} ({op}): the scope matches no series"
            raise TransformError(msg)
        record = {
            "step": number,
            **{k: v for k, v in operation.items() if v is not None},
            "series": touched_series,
            "measurements": touched,
        }
        if op == "trim":
            record["points_removed"] = points_removed
        if op == "time_scale":
            notes.append(
                f"step {number}: time was multiplied by {value}; the stored time_unit "
                "label is unchanged, so the axis now reads in "
                "(time unit x scaling quantity). Fitted rate constants are per scaled "
                "time",
            )
        steps.append(record)

    return TransformResult(
        document=updated,
        steps=steps,
        changed_measurements=sorted(changed),
        notes=notes,
    )


__all__ = ["TransformError", "TransformResult", "apply_transforms"]
