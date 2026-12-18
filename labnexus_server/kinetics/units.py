"""Unit harmonisation for EnzymeML v2 ``UnitDefinition`` objects.

EnzymeML v2 carries units in SBML style: a ``UnitDefinition`` is a list of
``BaseUnit`` entries, each ``{kind, exponent, multiplier, scale}``.  The
numeric factor of a base unit relative to its SI base is
``multiplier * 10**scale``, and the factor of the whole definition is the
product of those factors raised to their exponents.

Harmonisation matters because a single EnzymeML document routinely mixes
prefixes across species -- the reference ABTS document holds ``buffer`` in
``mmol / l`` while ``abts`` is in ``umol / l``.  Feeding those numbers into
one ODE system unconverted is a silent three-orders-of-magnitude error that
no schema validation can catch, so the fitting engine converts every series
to a common scale before assembling the system and converts back on the way
out.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

# Base-unit kinds that measure the same physical dimension are grouped so that
# dimensional compatibility can be checked without a full unit algebra.
_DIMENSION_OF_KIND: dict[str, str] = {
    "mole": "amount",
    "item": "amount",
    "gram": "mass",
    "kilogram": "mass",
    "litre": "volume",
    "metre": "length",
    "second": "time",
    "kelvin": "temperature",
    "dimensionless": "dimensionless",
}


class UnitError(ValueError):
    """Raised when a unit definition is malformed or dimensionally incompatible."""


@dataclass(frozen=True)
class Dimension:
    """A dimensional signature: exponent per physical dimension.

    Two units are interconvertible if and only if their signatures are equal.
    """

    exponents: tuple[tuple[str, float], ...]

    @property
    def is_dimensionless(self) -> bool:
        """Whether every dimensional exponent is zero."""
        return all(e == 0 for _, e in self.exponents)

    def __str__(self) -> str:
        """Render as a compact ``amount^1.time^-1`` style string."""
        parts = [f"{d}^{e:g}" for d, e in self.exponents if e != 0]
        return ".".join(parts) if parts else "dimensionless"


@dataclass(frozen=True)
class Unit:
    """A parsed EnzymeML unit: a scale factor plus a dimensional signature.

    ``factor`` converts a value expressed in this unit to the corresponding
    SI-base combination (mole, litre, second, ...).  A value ``x`` in this unit
    equals ``x * factor`` in base units.
    """

    name: str
    factor: float
    dimension: Dimension

    def conversion_to(self, other: Unit) -> float:
        """Return the multiplicative factor converting a value from self to other.

        Args:
            other: Target unit.

        Returns:
            The factor ``f`` such that ``value_in_other == value_in_self * f``.

        Raises:
            UnitError: If the two units measure different dimensions.
        """
        if self.dimension != other.dimension:
            msg = (
                f"cannot convert {self.name!r} ({self.dimension}) to "
                f"{other.name!r} ({other.dimension}): different dimensions"
            )
            raise UnitError(msg)
        return self.factor / other.factor


#: A unitless quantity, used when a document omits the unit entirely.
DIMENSIONLESS = Unit(
    name="dimensionless",
    factor=1.0,
    dimension=Dimension(exponents=(("dimensionless", 0.0),)),
)


def parse_unit(definition: dict[str, Any] | None) -> Unit:
    """Parse an EnzymeML v2 ``UnitDefinition`` mapping into a :class:`Unit`.

    Args:
        definition: The ``UnitDefinition`` mapping, or ``None``.

    Returns:
        The parsed unit.  ``None`` and an empty ``base_units`` list both yield
        :data:`DIMENSIONLESS`, which lets the engine keep working on documents
        whose units were never curated rather than refusing to fit them.

    Raises:
        UnitError: If a base unit carries an unknown ``kind`` or a
            non-numeric ``multiplier``/``scale``/``exponent``.
    """
    if not definition:
        return DIMENSIONLESS

    base_units = definition.get("base_units") or []
    name = str(definition.get("name") or definition.get("id") or "dimensionless")
    if not base_units:
        return Unit(name=name, factor=1.0, dimension=DIMENSIONLESS.dimension)

    factor = 1.0
    accumulated: dict[str, float] = {}
    for base in base_units:
        kind = str(base.get("kind", "")).lower()
        if kind not in _DIMENSION_OF_KIND:
            msg = f"unit {name!r}: unknown base-unit kind {kind!r}"
            raise UnitError(msg)
        try:
            exponent = float(base.get("exponent", 1) or 0)
            multiplier = float(base.get("multiplier", 1.0) or 1.0)
            scale = float(base.get("scale", 0.0) or 0.0)
        except (TypeError, ValueError) as exc:
            msg = f"unit {name!r}: non-numeric base-unit field ({exc})"
            raise UnitError(msg) from exc

        # kilogram is the SI base for mass but EnzymeML writes gram with a
        # scale; normalise both onto gram so signatures compare equal.
        if kind == "kilogram":
            multiplier *= 1000.0
            kind = "gram"

        factor *= (multiplier * 10.0**scale) ** exponent
        dimension = _DIMENSION_OF_KIND[kind]
        accumulated[dimension] = accumulated.get(dimension, 0.0) + exponent

    signature = Dimension(exponents=tuple(sorted(accumulated.items())))
    return Unit(name=name, factor=factor, dimension=signature)


def common_unit(units: list[Unit]) -> Unit:
    """Choose a shared unit for a group of dimensionally compatible units.

    The unit with the smallest scale factor wins, i.e. the finest of the
    supplied units.  Converting coarse series onto a fine scale multiplies by a
    factor above one and cannot underflow the observations, whereas the reverse
    choice would push small concentrations toward zero.

    Args:
        units: Units to reconcile.  Must be non-empty.

    Returns:
        The selected unit.

    Raises:
        UnitError: If the list is empty or the units are not all
            dimensionally compatible.
    """
    if not units:
        msg = "common_unit() requires at least one unit"
        raise UnitError(msg)

    reference = units[0]
    for unit in units[1:]:
        if unit.dimension != reference.dimension:
            msg = (
                f"incompatible units in one system: {reference.name!r} "
                f"({reference.dimension}) vs {unit.name!r} ({unit.dimension})"
            )
            raise UnitError(msg)
    return min(units, key=lambda u: u.factor)
