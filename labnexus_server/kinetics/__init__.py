"""Kinetic parameter estimation for EnzymeML v2 documents.

A self-contained global fitting engine: it reads an EnzymeML v2 document,
assembles the ODE system implied by its reactions and rate laws, fits the
document's parameters to every measurement simultaneously, and writes the
estimates and their standard errors back into ``parameters[]``.

The engine depends only on NumPy, SciPy and SymPy -- deliberately not on
PySCeS, COPASI or Catalax.  PyEnzyme's thin layers wrap those simulators,
which is the right choice in a notebook but a poor one inside a FastAPI
worker: each pulls a heavyweight, partly non-Python toolchain into the
container image, and PySCeS writes model files to disk at import time.  Using
SciPy directly keeps the fit in-process and deployable.

Typical use:

    >>> import json
    >>> from labnexus_kinetics import fit_document, format_report
    >>> document = json.load(open("abts_reaction.json"))
    >>> result, fitted = fit_document(document)
    >>> print(format_report(result))
    >>> json.dump(fitted, open("abts_fitted.json", "w"))

``fit_document`` never mutates its input; ``fitted`` is a deep copy carrying
the new ``value``/``stderr`` fields.
"""

from __future__ import annotations

from .expressions import ExpressionError, compile_expression, extract_symbols
from .fitting import (
    FitOptions,
    FitResult,
    MeasurementFit,
    ParameterEstimate,
    apply_fit,
    fit_document,
)
from .report import format_report
from .system import (
    KineticSystem,
    MeasurementSpec,
    Observation,
    ParameterSpec,
    SpeciesSpec,
    SystemError_,
    build_system,
)
from .units import DIMENSIONLESS, Dimension, Unit, UnitError, common_unit, parse_unit

__version__ = "0.1.0"

__all__ = [
    "DIMENSIONLESS",
    "Dimension",
    "ExpressionError",
    "FitOptions",
    "FitResult",
    "KineticSystem",
    "MeasurementFit",
    "MeasurementSpec",
    "Observation",
    "ParameterEstimate",
    "ParameterSpec",
    "SpeciesSpec",
    "SystemError_",
    "Unit",
    "UnitError",
    "__version__",
    "apply_fit",
    "build_system",
    "common_unit",
    "compile_expression",
    "extract_symbols",
    "fit_document",
    "format_report",
    "parse_unit",
]
