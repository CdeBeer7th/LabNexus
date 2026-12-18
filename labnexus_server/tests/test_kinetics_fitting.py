"""Tests for the EnzymeML v2 kinetics fitting engine.

The suite is built around a synthetic irreversible Michaelis-Menten document
whose parameters are known exactly, so recovery can be asserted numerically
rather than eyeballed.  Alongside that, each test pins one of the EnzymeML v2
structural traps the engine has to handle: ``kinetic_law.species_id`` not being
a species, mixed unit prefixes between species, optical ``data_type`` values
that need a calibration, and rate laws referencing symbols no longer declared
in the document.
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np
import pytest
from scipy.integrate import solve_ivp

from labnexus_server.kinetics import (
    ExpressionError,
    FitOptions,
    SystemError_,
    UnitError,
    apply_fit,
    build_system,
    compile_expression,
    extract_symbols,
    fit_document,
    parse_unit,
)

TRUE_K_CAT = 0.75
TRUE_K_M = 40.0
ENZYME = 0.05


def _unit(name: str, kind: str, scale: float, exponent: int = 1) -> dict[str, Any]:
    """Build a minimal EnzymeML ``UnitDefinition``."""
    return {
        "id": name,
        "name": name,
        "base_units": [
            {"kind": kind, "exponent": exponent, "multiplier": 1.0, "scale": scale},
        ],
    }


def _concentration_unit(name: str, scale: float) -> dict[str, Any]:
    """Build a ``mol / l``-style unit at the given decimal scale."""
    definition = _unit(name, "mole", scale)
    definition["base_units"].append(
        {"kind": "litre", "exponent": -1, "multiplier": 1.0, "scale": 0.0},
    )
    return definition


UMOL_L = _concentration_unit("umol / l", -6.0)
MMOL_L = _concentration_unit("mmol / l", -3.0)
SECOND = _unit("s", "second", 0.0)


def _simulate_truth(s0: float, times: np.ndarray) -> np.ndarray:
    """Integrate the reference Michaelis-Menten system independently.

    Deliberately written out by hand rather than routed through the engine, so
    a sign or stoichiometry error in the assembler cannot cancel itself out.
    """

    def rhs(_t: float, y: np.ndarray) -> list[float]:
        rate = TRUE_K_CAT * ENZYME * y[0] / (TRUE_K_M + y[0])
        return [-rate, rate]

    solution = solve_ivp(
        rhs,
        (0.0, float(times[-1])),
        [s0, 0.0],
        t_eval=times,
        rtol=1e-10,
        atol=1e-12,
    )
    return np.asarray(solution.y[0])


def make_document(
    substrate_levels: tuple[float, ...] = (5.0, 15.0, 40.0, 90.0, 150.0),
    n_points: int = 12,
    duration: float = 600.0,
    noise: float = 0.0,
    seed: int = 20240921,
) -> dict[str, Any]:
    """Build a synthetic EnzymeML v2 document with a known ground truth."""
    rng = np.random.default_rng(seed)
    times = np.linspace(0.0, duration, n_points)
    measurements = []
    for index, s0 in enumerate(substrate_levels):
        curve = _simulate_truth(s0, times)
        if noise:
            curve = curve + rng.normal(0.0, noise, size=curve.shape)
        measurements.append(
            {
                "id": f"measurement{index}",
                "name": f"well {index}",
                "species_data": [
                    {
                        "species_id": "substrate",
                        "initial": s0,
                        "data": [float(v) for v in curve],
                        "time": [float(t) for t in times],
                        "data_unit": UMOL_L,
                        "time_unit": SECOND,
                        "data_type": "concentration",
                        "is_simulated": False,
                    },
                    {
                        "species_id": "enzyme",
                        "initial": ENZYME,
                        "data": [],
                        "time": [],
                        "data_unit": UMOL_L,
                        "data_type": "concentration",
                        "is_simulated": False,
                    },
                    {
                        "species_id": "product",
                        "initial": 0.0,
                        "data": [],
                        "time": [],
                        "data_unit": UMOL_L,
                        "data_type": "concentration",
                        "is_simulated": False,
                    },
                ],
            },
        )

    return {
        "name": "synthetic michaelis-menten",
        "vessels": [{"id": "v0", "name": "v0", "volume": 1.0, "unit": _unit("l", "litre", 0.0)}],
        "proteins": [{"id": "enzyme", "name": "enzyme", "constant": True, "vessel_id": "v0"}],
        "small_molecules": [
            {"id": "substrate", "name": "substrate", "constant": False, "vessel_id": "v0"},
            {"id": "product", "name": "product", "constant": False, "vessel_id": "v0"},
        ],
        "reactions": [
            {
                "id": "reaction0",
                "name": "turnover",
                "reversible": False,
                "reactants": [{"species_id": "substrate", "stoichiometry": 1.0}],
                "products": [{"species_id": "product", "stoichiometry": 1.0}],
                "kinetic_law": {
                    # NOTE: a label for the rate law, not a species id.
                    "species_id": "turnover_rate",
                    "equation": "k_cat * enzyme * substrate / (K_M + substrate)",
                    "equation_type": "rateLaw",
                },
            },
        ],
        "parameters": [
            {
                "id": "k_cat",
                "name": "k_cat",
                "symbol": "k_cat",
                "initial_value": 0.05,
                "lower_bound": 1e-4,
                "upper_bound": 20.0,
                "constant": True,
            },
            {
                "id": "K_M",
                "name": "K_M",
                "symbol": "K_M",
                "initial_value": 5.0,
                "lower_bound": 1e-3,
                "upper_bound": 1000.0,
                "constant": True,
            },
        ],
        "measurements": measurements,
    }


# --------------------------------------------------------------------------- #
# units
# --------------------------------------------------------------------------- #


def test_parse_unit_computes_scale_factor() -> None:
    """umol/l is 1e-6 of mol/l and mmol/l is 1e-3."""
    assert parse_unit(UMOL_L).factor == pytest.approx(1e-6)
    assert parse_unit(MMOL_L).factor == pytest.approx(1e-3)


def test_unit_conversion_between_prefixes() -> None:
    """Converting mmol/l to umol/l multiplies by 1000."""
    assert parse_unit(MMOL_L).conversion_to(parse_unit(UMOL_L)) == pytest.approx(1000.0)


def test_incompatible_units_are_rejected() -> None:
    """A time unit cannot be converted into a concentration."""
    with pytest.raises(UnitError):
        parse_unit(SECOND).conversion_to(parse_unit(UMOL_L))


def test_missing_unit_is_dimensionless_not_an_error() -> None:
    """An uncurated document still yields a usable unit."""
    assert parse_unit(None).factor == 1.0


# --------------------------------------------------------------------------- #
# expressions
# --------------------------------------------------------------------------- #


def test_extract_symbols_matches_frontend_contract() -> None:
    """Identifier tokens are reported; allow-listed callables are not."""
    assert extract_symbols("k_cat * E * S / (K_M + S)") == {"k_cat", "E", "S", "K_M"}
    assert extract_symbols("exp(-k * t)") == {"k", "t"}


def test_undeclared_symbol_is_rejected() -> None:
    """A rate law referencing a deleted parameter fails loudly."""
    with pytest.raises(ExpressionError, match="undeclared"):
        compile_expression("k_cat * S / (K_M + S)", ["k_cat", "S"])


def test_expression_cannot_invoke_arbitrary_callables() -> None:
    """Names outside the allow-list cannot be called."""
    with pytest.raises(ExpressionError):
        compile_expression("__import__('os').system('echo')", ["S"])
    with pytest.raises(ExpressionError, match="unsupported function"):
        compile_expression("mystery(S)", ["S"])


def test_bare_e_is_a_symbol_not_eulers_number() -> None:
    """A species called ``E`` must not silently become a constant."""
    assert extract_symbols("k * E") == {"k", "E"}


# --------------------------------------------------------------------------- #
# system assembly
# --------------------------------------------------------------------------- #


def test_kinetic_law_species_id_is_not_a_species() -> None:
    """``kinetic_law.species_id`` is a label and must not enter the state vector."""
    system = build_system(make_document())
    assert "turnover_rate" not in system.species_ids
    assert set(system.species_ids) == {"substrate", "product", "enzyme"}


def test_stoichiometry_signs_follow_reactant_product_roles() -> None:
    """Reactants are consumed and products formed at the same rate."""
    system = build_system(make_document())
    state = np.zeros(len(system.species_ids))
    state[system.species_ids.index("substrate")] = 50.0
    state[system.species_ids.index("enzyme")] = ENZYME
    derivative = system.derivatives(0.0, state, np.array([TRUE_K_CAT, TRUE_K_M]))
    d_substrate = derivative[system.species_ids.index("substrate")]
    d_product = derivative[system.species_ids.index("product")]
    expected = TRUE_K_CAT * ENZYME * 50.0 / (TRUE_K_M + 50.0)
    assert d_substrate == pytest.approx(-expected)
    assert d_product == pytest.approx(expected)


def test_constant_species_does_not_change() -> None:
    """A species flagged constant has a zero derivative."""
    system = build_system(make_document())
    state = np.full(len(system.species_ids), 10.0)
    derivative = system.derivatives(0.0, state, np.array([TRUE_K_CAT, TRUE_K_M]))
    assert derivative[system.species_ids.index("enzyme")] == 0.0


def test_mixed_unit_prefixes_are_harmonised() -> None:
    """A species stored in mmol/l is rescaled onto the document-wide unit."""
    document = make_document()
    for measurement in document["measurements"]:
        for entry in measurement["species_data"]:
            if entry["species_id"] == "enzyme":
                entry["data_unit"] = MMOL_L
                entry["initial"] = ENZYME / 1000.0

    system = build_system(document)
    assert system.concentration_unit.name == "umol / l"
    enzyme_initial = system.measurements[0].initial_state[
        system.species_ids.index("enzyme")
    ]
    assert enzyme_initial == pytest.approx(ENZYME)
    assert any("harmonised" in note for note in system.notes)


def test_optical_data_type_is_excluded_with_a_note() -> None:
    """Absorbance needs a calibration and must not be fitted as concentration."""
    document = make_document()
    for measurement in document["measurements"]:
        measurement["species_data"][0]["data_type"] = "absorbance"
    with pytest.raises(SystemError_, match="no fittable observations"):
        build_system(document)


def test_simulated_series_is_not_refitted() -> None:
    """A series flagged is_simulated is excluded from the observations."""
    document = make_document()
    document["measurements"][0]["species_data"][0]["is_simulated"] = True
    system = build_system(document)
    assert len(system.measurements) == len(document["measurements"]) - 1
    assert any("is_simulated" in note for note in system.notes)


def test_document_without_kinetics_is_rejected() -> None:
    """A document with no kinetic law and no ODE cannot be fitted."""
    document = make_document()
    document["reactions"][0].pop("kinetic_law")
    with pytest.raises(SystemError_, match="no integrable kinetics"):
        build_system(document)


def test_ode_equation_overrides_reaction_derived_rhs() -> None:
    """A document-level ``ode`` equation takes precedence for its species."""
    document = make_document()
    document["equations"] = [
        {
            "species_id": "substrate",
            "equation": "-k_cat * substrate",
            "equation_type": "ode",
            "variables": [],
        },
    ]
    system = build_system(document)
    state = np.zeros(len(system.species_ids))
    state[system.species_ids.index("substrate")] = 10.0
    state[system.species_ids.index("enzyme")] = ENZYME
    derivative = system.derivatives(0.0, state, np.array([TRUE_K_CAT, TRUE_K_M]))
    assert derivative[system.species_ids.index("substrate")] == pytest.approx(
        -TRUE_K_CAT * 10.0,
    )
    assert any("takes precedence" in note for note in system.notes)


def test_mismatched_time_and_data_lengths_are_dropped() -> None:
    """A ragged series is excluded rather than silently truncated."""
    document = make_document()
    document["measurements"][0]["species_data"][0]["time"] = [0.0, 1.0]
    system = build_system(document)
    assert any("timepoints but" in note for note in system.notes)


# --------------------------------------------------------------------------- #
# fitting
# --------------------------------------------------------------------------- #


def test_recovers_known_parameters_from_noiseless_data() -> None:
    """The global fit recovers the ground truth to tight tolerance."""
    result, _ = fit_document(make_document())
    assert result.converged
    assert result.values["k_cat"] == pytest.approx(TRUE_K_CAT, rel=1e-3)
    assert result.values["K_M"] == pytest.approx(TRUE_K_M, rel=1e-3)
    assert result.rmse < 1e-3


def test_recovers_parameters_under_noise_with_covering_intervals() -> None:
    """With noise, the truth lies inside the reported 95% intervals."""
    result, _ = fit_document(make_document(noise=0.15))
    assert result.converged
    for symbol, truth in (("k_cat", TRUE_K_CAT), ("K_M", TRUE_K_M)):
        estimate = next(e for e in result.estimates if e.symbol == symbol)
        assert estimate.stderr is not None
        assert estimate.ci_lower is not None
        assert estimate.ci_upper is not None
        assert estimate.ci_lower < truth < estimate.ci_upper


def test_fit_is_insensitive_to_the_unit_a_series_is_stored_in() -> None:
    """Storing the enzyme in mmol/l instead of umol/l must not move the fit."""
    baseline, _ = fit_document(make_document())

    rescaled = make_document()
    for measurement in rescaled["measurements"]:
        for entry in measurement["species_data"]:
            if entry["species_id"] == "enzyme":
                entry["data_unit"] = MMOL_L
                entry["initial"] = ENZYME / 1000.0
    converted, _ = fit_document(rescaled)

    assert converted.values["k_cat"] == pytest.approx(baseline.values["k_cat"], rel=1e-6)
    assert converted.values["K_M"] == pytest.approx(baseline.values["K_M"], rel=1e-6)


def test_input_document_is_not_mutated() -> None:
    """Fitting is pure: the caller's document is untouched."""
    document = make_document()
    before = [dict(p) for p in document["parameters"]]
    fit_document(document)
    assert document["parameters"] == before


def test_writeback_populates_value_and_stderr_only() -> None:
    """Fitted values land in ``value``/``stderr``; curation is preserved."""
    document = make_document(noise=0.1)
    result, fitted = fit_document(document)
    for original, updated in zip(
        document["parameters"],
        fitted["parameters"],
        strict=True,
    ):
        assert updated["value"] == pytest.approx(result.values[original["symbol"]])
        assert updated["stderr"] is not None
        assert updated["initial_value"] == original["initial_value"]
        assert updated["lower_bound"] == original["lower_bound"]


def test_writeback_is_idempotent() -> None:
    """Refitting a written-back document reproduces the same estimates."""
    result_a, fitted = fit_document(make_document(noise=0.1))
    result_b, _ = fit_document(fitted)
    for symbol in result_a.values:
        assert result_b.values[symbol] == pytest.approx(
            result_a.values[symbol],
            rel=1e-3,
        )


def test_unreferenced_parameter_is_held_not_fitted() -> None:
    """A parameter no equation mentions is excluded from the fit."""
    document = make_document()
    document["parameters"].append(
        {
            "id": "orphan",
            "name": "orphan",
            "symbol": "orphan",
            "initial_value": 3.0,
            "value": 3.0,
            "lower_bound": 0.1,
            "upper_bound": 10.0,
            "constant": True,
        },
    )
    result, fitted = fit_document(document)
    assert "orphan" not in result.values
    assert any("not referenced" in note for note in result.notes)
    orphan = next(p for p in fitted["parameters"] if p["id"] == "orphan")
    assert orphan["value"] == 3.0


def test_bound_limited_estimate_is_flagged() -> None:
    """An upper bound below the truth produces a warning, not a silent answer."""
    document = make_document()
    document["parameters"][0]["upper_bound"] = TRUE_K_CAT / 4.0
    result, _ = fit_document(document)
    estimate = next(e for e in result.estimates if e.symbol == "k_cat")
    assert estimate.at_bound == "upper"
    assert any("bound-limited" in w for w in result.warnings)


def test_requesting_an_absent_parameter_raises() -> None:
    """A typo in ``fit_parameters`` is reported rather than ignored."""
    with pytest.raises(ValueError, match="not present"):
        fit_document(make_document(), FitOptions(fit_parameters=["k_cat", "nope"]))


def test_subset_fitting_holds_the_rest_fixed() -> None:
    """Only the requested parameters move."""
    document = make_document()
    document["parameters"][1]["initial_value"] = TRUE_K_M
    result, _ = fit_document(document, FitOptions(fit_parameters=["k_cat"]))
    assert set(result.values) == {"k_cat"}
    assert result.values["k_cat"] == pytest.approx(TRUE_K_CAT, rel=1e-2)


def test_linear_scale_option_reaches_the_same_optimum() -> None:
    """Log-space optimisation is a conditioning choice, not a different model."""
    log_fit, _ = fit_document(make_document(), FitOptions(log_scale="always"))
    linear_fit, _ = fit_document(make_document(), FitOptions(log_scale="never"))
    assert linear_fit.values["k_cat"] == pytest.approx(
        log_fit.values["k_cat"],
        rel=1e-3,
    )
    assert any(e.log_fitted for e in log_fit.estimates)
    assert not any(e.log_fitted for e in linear_fit.estimates)


def test_correlation_matrix_is_symmetric_with_unit_diagonal() -> None:
    """The reported correlation matrix is well formed."""
    result, _ = fit_document(make_document(noise=0.1))
    matrix = np.asarray(result.correlation)
    assert matrix.shape == (2, 2)
    assert np.allclose(np.diag(matrix), 1.0)
    assert np.allclose(matrix, matrix.T)
    assert np.all(np.abs(matrix) <= 1.0 + 1e-9)


def test_goodness_of_fit_statistics_are_consistent() -> None:
    """RMSE, SSR and AIC agree with their definitions."""
    result, _ = fit_document(make_document(noise=0.1))
    assert result.rmse == pytest.approx(math.sqrt(result.ssr / result.n_points))
    expected_aic = result.n_points * math.log(
        result.ssr / result.n_points,
    ) + 2 * result.n_parameters
    assert result.aic == pytest.approx(expected_aic)
    assert sum(m.n_points for m in result.per_measurement) == result.n_points


def test_apply_fit_can_be_called_independently() -> None:
    """``apply_fit`` is usable on its own for a stored result."""
    document = make_document()
    result, _ = fit_document(document)
    written = apply_fit(document, result)
    assert written is not document
    assert written["parameters"][0]["value"] == pytest.approx(result.values["k_cat"])


# --------------------------------------------------------------------------- #
# Parameter.fit — holding known parameters
# --------------------------------------------------------------------------- #


def _parameter(document: dict[str, Any], symbol: str) -> dict[str, Any]:
    return next(p for p in document["parameters"] if p["symbol"] == symbol)


def test_fit_false_holds_the_parameter_at_its_stored_value() -> None:
    """A ``fit: false`` parameter is used at ``value``, not estimated or written."""
    document = make_document(noise=0.1)
    k_cat = _parameter(document, "k_cat")
    k_cat.update(fit=False, value=TRUE_K_CAT)  # initial_value stays at 0.05

    result, fitted = fit_document(document)

    assert [e.symbol for e in result.estimates] == ["K_M"]
    assert result.n_parameters == 1
    # Held at value (0.75), not initial_value (0.05): only then is K_M right.
    assert result.values["K_M"] == pytest.approx(TRUE_K_M, rel=0.02)
    assert any("marked fit: false" in note and "k_cat" in note for note in result.notes)
    assert _parameter(fitted, "k_cat") == k_cat


def test_fit_false_falls_back_to_initial_value_without_a_value() -> None:
    """With no stored ``value``, a held parameter uses ``initial_value``."""
    document = make_document()
    _parameter(document, "k_cat").update(fit=False, initial_value=TRUE_K_CAT)
    result, _ = fit_document(document)
    assert result.values["K_M"] == pytest.approx(TRUE_K_M, rel=1e-3)


@pytest.mark.parametrize("flag", [True, None, "absent"])
def test_only_an_explicit_false_holds_a_parameter(flag: object) -> None:
    """PyEnzyme defaults ``fit`` to True; missing or null means estimate it."""
    document = make_document()
    k_cat = _parameter(document, "k_cat")
    if flag != "absent":
        k_cat["fit"] = flag
    result, _ = fit_document(document)
    assert {e.symbol for e in result.estimates} == {"k_cat", "K_M"}


def test_every_referenced_parameter_held_is_refused() -> None:
    """Nothing left to estimate is a user error (422), not a crash."""
    document = make_document()
    for parameter in document["parameters"]:
        parameter["fit"] = False
    with pytest.raises(SystemError_, match="marked fit: false"):
        fit_document(document)


def test_explicit_fit_parameters_override_the_flag() -> None:
    """A caller naming the parameters to fit is a deliberate override."""
    document = make_document()
    _parameter(document, "k_cat")["fit"] = False
    result, _ = fit_document(document, FitOptions(fit_parameters=["k_cat", "K_M"]))
    assert result.values["k_cat"] == pytest.approx(TRUE_K_CAT, rel=1e-3)


def test_holding_one_factor_resolves_a_product_the_data_cannot_split() -> None:
    """``f * k_cat`` is only identifiable as a product until ``f`` is known."""
    document = make_document(noise=0.1)
    document["reactions"][0]["kinetic_law"]["equation"] = (
        "f * k_cat * enzyme * substrate / (K_M + substrate)"
    )
    document["parameters"].append(
        {
            "id": "f",
            "name": "f",
            "symbol": "f",
            "value": 1.0,
            "initial_value": 3.0,
            "lower_bound": 0.01,
            "upper_bound": 100.0,
            "constant": True,
            "fit": False,
        },
    )
    result, _ = fit_document(document)
    assert result.values["k_cat"] == pytest.approx(TRUE_K_CAT, rel=0.02)
    assert not any("distinct parameter sets" in w for w in result.warnings)


# --------------------------------------------------------------------------- #
# identifiability diagnostics
# --------------------------------------------------------------------------- #


def _with_product_parameter(document: dict[str, Any]) -> dict[str, Any]:
    """Make ``f`` enter the rate law only as the product ``f * k_cat``."""
    document["reactions"][0]["kinetic_law"]["equation"] = (
        "f * k_cat * enzyme * substrate / (K_M + substrate)"
    )
    document["parameters"].append(
        {
            "id": "f",
            "name": "f",
            "symbol": "f",
            "initial_value": 1.0,
            "lower_bound": 0.01,
            "upper_bound": 100.0,
            "constant": True,
        },
    )
    return document


def test_structurally_unidentifiable_product_is_reported_without_errors() -> None:
    """``f * k_cat`` cannot be split: no standard errors, an explicit warning.

    With the optimiser's forward-difference Jacobian, solver noise kept the two
    columns from looking dependent and confident-looking errors were printed.
    """
    result, _ = fit_document(_with_product_parameter(make_document(noise=0.3)))
    assert all(e.stderr is None and e.ci_upper is None for e in result.estimates)
    assert any("rank-deficient" in w for w in result.warnings)
    # The product itself is still recovered.
    product = result.values["f"] * result.values["k_cat"]
    assert product == pytest.approx(TRUE_K_CAT, rel=0.02)


def test_practically_unidentifiable_pair_keeps_errors_and_warns() -> None:
    """Every well far below K_M shows only k_cat/K_M: large errors plus a warning."""
    document = make_document(substrate_levels=(0.5, 1.0, 2.0), noise=0.01)
    result, _ = fit_document(document)
    k_cat = next(e for e in result.estimates if e.symbol == "k_cat")
    assert k_cat.stderr is not None
    assert k_cat.stderr > k_cat.value  # honest: the value is barely constrained
    assert any("strongly correlated" in w and "k_cat" in w for w in result.warnings)


def test_well_posed_fit_raises_no_identifiability_warning() -> None:
    """The diagnostics must not cry wolf on a well-designed experiment."""
    result, _ = fit_document(make_document(noise=0.3))
    assert not any(
        "rank-deficient" in w or "strongly correlated" in w for w in result.warnings
    ), "a well-designed experiment must not be flagged"
