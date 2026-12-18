"""Safe parsing and compilation of EnzymeML rate-law / equation strings.

EnzymeML stores kinetics as plain-text right-hand sides (``"k_cat * slac *
abts / (K_M + abts)"``).  Evaluating those with :func:`eval` would hand
arbitrary code execution to anyone who can upload a document, so this module
parses them with SymPy against an explicit allow-list of callables and then
rejects any free symbol that does not resolve to a declared species,
parameter or assignment target.

That rejection is the useful part: an unresolvable symbol almost always means
the document is malformed -- a parameter that was deleted while a kinetic law
still referenced it, or a typo in a species id.  Failing loudly here turns a
silent mis-fit into a validation error.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Sequence
from typing import Any

import numpy as np
import sympy as sp
from sympy.parsing.sympy_parser import parse_expr, standard_transformations

#: Callables and constants a rate law may reference.  Deliberately small:
#: enzyme kinetics needs powers, exponentials and the occasional saturating
#: helper, and every addition here widens what an uploaded document can invoke.
_ALLOWED_FUNCTIONS: dict[str, Any] = {
    "exp": sp.exp,
    "log": sp.log,
    "ln": sp.log,
    "log10": lambda x: sp.log(x, 10),
    "sqrt": sp.sqrt,
    "abs": sp.Abs,
    "Abs": sp.Abs,
    "sin": sp.sin,
    "cos": sp.cos,
    "tan": sp.tan,
    "tanh": sp.tanh,
    "Max": sp.Max,
    "Min": sp.Min,
    "pi": sp.pi,
}


class ExpressionError(ValueError):
    """Raised when an equation string cannot be parsed or references unknown names."""


def extract_symbols(equation: str) -> set[str]:
    """Return the identifier tokens a right-hand side references.

    This mirrors the frontend's ``extractEquationSymbols`` so that server-side
    validation and the editor agree on what counts as a variable.

    Args:
        equation: The right-hand-side expression text.

    Returns:
        The set of free symbol names, excluding allow-listed function and
        constant names.

    Raises:
        ExpressionError: If the expression is not syntactically parseable.
    """
    expr = _parse(equation)
    return {str(s) for s in expr.free_symbols}


def _parse(equation: str) -> sp.Expr:
    """Parse an expression string into a SymPy expression.

    Args:
        equation: The right-hand-side expression text.

    Returns:
        The parsed expression.

    Raises:
        ExpressionError: If the text is empty or cannot be parsed.
    """
    text = (equation or "").strip()
    if not text:
        msg = "empty equation string"
        raise ExpressionError(msg)

    # An explicit global_dict keeps SymPy from resolving bare names against its
    # own namespace: `E`, `I`, `beta`, `gamma`, `lambda` and friends would
    # otherwise silently become mathematical constants or special functions
    # instead of the document's own symbols.  The constructors below are the
    # ones SymPy's own tokenizer transformations emit (`auto_symbol` rewrites a
    # bare name to `Symbol('name')`), so they must be present even though a
    # document can never name them directly.
    global_dict: dict[str, Any] = {
        **_ALLOWED_FUNCTIONS,
        "Symbol": sp.Symbol,
        "Integer": sp.Integer,
        "Float": sp.Float,
        "Rational": sp.Rational,
        "Function": sp.Function,
    }
    try:
        expr = parse_expr(
            text,
            global_dict=global_dict,
            transformations=standard_transformations,
            evaluate=True,
        )
    except (SyntaxError, TypeError, AttributeError, sp.SympifyError) as exc:
        msg = f"cannot parse equation {text!r}: {exc}"
        raise ExpressionError(msg) from exc

    if not isinstance(expr, sp.Expr):
        msg = f"equation {text!r} did not parse to a scalar expression"
        raise ExpressionError(msg)

    # `auto_symbol` turns an unknown name followed by "(" into an undefined
    # function rather than a symbol, which would otherwise slip past the
    # free-symbol check below and fail much later inside lambdify.
    undefined = sorted(
        {f.func.__name__ for f in expr.atoms(sp.core.function.AppliedUndef)},
    )
    if undefined:
        msg = (
            f"equation {text!r} calls unsupported function(s) {undefined}; "
            f"allowed functions are {sorted(_ALLOWED_FUNCTIONS)}"
        )
        raise ExpressionError(msg)
    return expr


def compile_expression(
    equation: str,
    argument_names: Sequence[str],
    *,
    context: str = "equation",
) -> Callable[..., Any]:
    """Compile an equation string into a NumPy-backed callable.

    Args:
        equation: The right-hand-side expression text.
        argument_names: Names the expression may reference, in the positional
            order the returned callable expects them.
        context: Label used in error messages to identify the offending
            equation (e.g. ``"kinetic law of reaction0"``).

    Returns:
        A callable accepting ``len(argument_names)`` positional floats (or
        arrays) and returning the evaluated expression.

    Raises:
        ExpressionError: If parsing fails or the expression references a name
            that is not in ``argument_names``.
    """
    expr = _parse(equation)
    known = set(argument_names)
    unknown = sorted(str(s) for s in expr.free_symbols if str(s) not in known)
    if unknown:
        msg = (
            f"{context}: equation {equation!r} references undeclared "
            f"symbol(s) {unknown}; declared names are {sorted(known)}"
        )
        raise ExpressionError(msg)

    symbols = [sp.Symbol(name) for name in argument_names]
    try:
        func = sp.lambdify(symbols, expr, modules=["numpy"])
    except (TypeError, NameError, SyntaxError) as exc:
        msg = f"{context}: cannot compile equation {equation!r}: {exc}"
        raise ExpressionError(msg) from exc

    def evaluate(*args: Any) -> Any:
        """Evaluate the compiled expression, mapping numeric failures to NaN."""
        with np.errstate(divide="ignore", invalid="ignore", over="ignore"):
            try:
                return func(*args)
            except (ZeroDivisionError, FloatingPointError, ValueError):
                return np.nan

    evaluate.__doc__ = f"Compiled EnzymeML expression: {equation}"
    return evaluate


def describe_unknown_symbols(
    equation: str,
    declared: Iterable[str],
) -> list[str]:
    """Return referenced symbols that are not declared, without raising.

    Useful for validation endpoints that want to report every problem in a
    document rather than aborting on the first one.

    Args:
        equation: The right-hand-side expression text.
        declared: Names considered resolvable.

    Returns:
        Sorted list of unresolved symbol names.  An unparseable expression
        yields an empty list, since the parse failure is reported separately.
    """
    try:
        referenced = extract_symbols(equation)
    except ExpressionError:
        return []
    return sorted(referenced - set(declared))
