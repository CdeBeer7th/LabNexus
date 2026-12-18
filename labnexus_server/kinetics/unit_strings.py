"""Build EnzymeML v2 ``UnitDefinition`` objects from short unit strings.

Layout files, tabular imports and rate tables name their units as text
(``"mmol / l"``, ``"mg / ml"``, ``"umol / min / mg"``).  EnzymeML stores units as
SBML-style ``base_units`` lists, which are easy to get subtly wrong by hand (a
missing ``exponent: -1`` on the litre term silently changes the dimension).
This module is the one place the backend turns text into that structure.

Grammar, deliberately small::

    unit    := term (("/" | "*" | " ") term)*
    term    := prefix? base ("^" signed_int)?

A term after ``/`` gets its exponent negated (``a / b / c`` = ``a b^-1 c^-1``,
the usual lab reading of ``umol / min / mg``).  ``M`` is molar (mol/l), ``min``
and ``h`` are seconds with a multiplier, and ``%`` / ``dimensionless`` give an
empty dimension.  Anything else raises :class:`UnitError` rather than guessing.
"""

from __future__ import annotations

import re
from typing import Any

from .units import UnitError

#: SI prefixes as decimal exponents.  ``u`` and ``µ``/``μ`` all mean micro.
_PREFIXES: dict[str, int] = {
    "Y": 24,
    "Z": 21,
    "E": 18,
    "P": 15,
    "T": 12,
    "G": 9,
    "M": 6,
    "k": 3,
    "h": 2,
    "da": 1,
    "d": -1,
    "c": -2,
    "m": -3,
    "u": -6,
    "µ": -6,
    "μ": -6,
    "n": -9,
    "p": -12,
    "f": -15,
    "a": -18,
    "z": -21,
    "y": -24,
}

#: Base symbols: ``(kind, multiplier)`` lists, each entry one base unit.
_BASES: dict[str, list[tuple[str, float, int]]] = {
    "mol": [("mole", 1.0, 1)],
    "g": [("gram", 1.0, 1)],
    "l": [("litre", 1.0, 1)],
    "L": [("litre", 1.0, 1)],
    "s": [("second", 1.0, 1)],
    "sec": [("second", 1.0, 1)],
    "min": [("second", 60.0, 1)],
    "h": [("second", 3600.0, 1)],
    "hr": [("second", 3600.0, 1)],
    "K": [("kelvin", 1.0, 1)],
    "C": [("celsius", 1.0, 1)],
    "M": [("mole", 1.0, 1), ("litre", 1.0, -1)],
    "m": [("metre", 1.0, 1)],
    "U": [("mole", 1.0, 1), ("second", 60.0, -1)],
}

#: Strings that mean "no unit".
_DIMENSIONLESS_NAMES = frozenset({"", "dimensionless", "1", "%", "au", "AU", "a.u."})

_TERM = re.compile(r"^(?P<body>[A-Za-zµμ]+)(?:\^(?P<exp>[+-]?\d+))?$")


def _split_term(body: str) -> tuple[int, list[tuple[str, float, int]]]:
    """Split ``body`` into a prefix exponent and a base, preferring no prefix.

    ``min`` must not read as milli-inch and ``mol`` not as milli-ol, so an exact
    base match wins before any prefix is tried; ``m`` alone is the metre.
    """
    if body in _BASES:
        return 0, _BASES[body]
    for prefix in sorted(_PREFIXES, key=len, reverse=True):
        if body.startswith(prefix) and body[len(prefix) :] in _BASES:
            return _PREFIXES[prefix], _BASES[body[len(prefix) :]]
    msg = f"unknown unit term {body!r}"
    raise UnitError(msg)


def unit_definition(name: str) -> dict[str, Any]:
    """Return an EnzymeML v2 ``UnitDefinition`` mapping for a unit string.

    Args:
        name: Unit text such as ``"mmol / l"``, ``"mM"``, ``"mg/ml"``, ``"min"``
            or ``"umol / min / mg"``.

    Returns:
        ``{"id", "name", "base_units"}`` with one base-unit entry per term.
        Repeated kinds are kept as separate entries, which the kinetics unit
        parser sums.

    Raises:
        UnitError: If a term is not recognised.
    """
    text = (name or "").strip()
    if text in _DIMENSIONLESS_NAMES:
        return {
            "id": text or "dimensionless",
            "name": text or "dimensionless",
            "base_units": [
                {
                    "kind": "dimensionless",
                    "exponent": 1,
                    "multiplier": 1.0,
                    "scale": 0.0,
                },
            ],
        }

    tokens = re.findall(r"/|\*|[^\s/*]+", text)
    base_units: list[dict[str, Any]] = []
    sign = 1
    for token in tokens:
        if token == "/":
            sign = -1
            continue
        if token == "*":
            sign = 1
            continue
        if token == "1":
            # Leading "1" in "1 / mM / cm": a placeholder numerator.
            continue
        match = _TERM.match(token)
        if match is None:
            msg = f"unit {text!r}: cannot read term {token!r}"
            raise UnitError(msg)
        exponent = int(match.group("exp") or 1) * sign
        scale, parts = _split_term(match.group("body"))
        for index, (kind, multiplier, part_exponent) in enumerate(parts):
            base_units.append(
                {
                    "kind": kind,
                    "exponent": part_exponent * exponent,
                    "multiplier": multiplier,
                    # The prefix belongs to the first component only: mM is
                    # (milli-mole) per litre, not milli-(mole per litre) twice.
                    "scale": float(scale) if index == 0 else 0.0,
                },
            )
    if not base_units:
        if text.replace(" ", "") in ("1", "1/1"):
            return unit_definition("dimensionless")
        msg = f"unit {text!r} has no terms"
        raise UnitError(msg)
    return {"id": text, "name": text, "base_units": base_units}


__all__ = ["unit_definition"]
