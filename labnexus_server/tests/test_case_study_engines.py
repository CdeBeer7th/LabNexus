"""Engines added for the thesis case studies (no database needed).

Ground truth is synthetic and known exactly: plates whose wells follow a
straight line with a chosen slope, rate tables generated from a chosen rate
law, ODE documents integrated with chosen parameters. Each test pins one of
the gaps G1-G10 from the case-study outline.
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np
import pytest

from labnexus_server.kinetics.fitting import (
    FitOptions,
    fit_document,
    select_measurements,
)
from labnexus_server.kinetics.profile import (
    ProfileOptions,
    profile_document_fit,
    profile_rate_fit,
)
from labnexus_server.kinetics.rate_fit import (
    RateFitError,
    RateFitOptions,
    RateModel,
    compare_models,
    fit_rate_law,
    rate_model_from_dict,
)
from labnexus_server.kinetics.rates import (
    RateError,
    RateOptions,
    WindowRule,
    choose_window,
    extract_initial_rates,
)
from labnexus_server.kinetics.simulate import (
    Condition,
    SimulationOptions,
    conditions_from_measurements,
    simulate_document,
)
from labnexus_server.kinetics.system import SystemError_
from labnexus_server.kinetics.tabular import (
    SpeciesColumn,
    TableImportError,
    TableMapping,
    import_table,
    read_table,
)
from labnexus_server.kinetics.transforms import TransformError, apply_transforms
from labnexus_server.kinetics.unit_strings import unit_definition
from labnexus_server.kinetics.units import UnitError, parse_unit
from labnexus_server.plate_bridge.layout import (
    LayoutError,
    apply_layout,
    concentration_from_filename,
    layout_from_transfers,
    normalise_well,
    ot2_protocol_variables,
    ot2_transfers,
    parse_layout_csv,
    parse_layout_json,
    with_constants,
)

SECOND = unit_definition("s")
MINUTE = unit_definition("min")
MM = unit_definition("mM")
AU = unit_definition("dimensionless")


# ── unit strings ─────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("text", "other", "factor"),
    [
        ("mM", "umol / l", 1000.0),
        ("mmol / l", "mM", 1.0),
        ("min", "s", 60.0),
        ("mg / ml", "g / l", 1.0),
        ("umol / min / mg", "mol / s / g", 1e-6 / 60 / 1e-3),
        ("1 / mM / cm", "1 / M / cm", 1000.0),
    ],
)
def test_unit_strings_convert(text: str, other: str, factor: float) -> None:
    a, b = parse_unit(unit_definition(text)), parse_unit(unit_definition(other))
    assert a.conversion_to(b) == pytest.approx(factor)


def test_unit_strings_reject_unknown_terms() -> None:
    with pytest.raises(UnitError):
        unit_definition("furlongs / fortnight")


# ── G2: plate design ─────────────────────────────────────────────────────────


def _plate_document(wells: list[str], slopes: dict[str, float]) -> dict[str, Any]:
    """Wells read every 6 s for 5 min; absorbance falls linearly per well."""
    times = [6.0 * i for i in range(51)]
    return {
        "name": "Run1_CTP_1mM.xlsx",
        "version": "2.0",
        "vessels": [
            {
                "id": "plate",
                "name": "plate",
                "volume": 150,
                "unit": AU,
                "constant": True,
            }
        ],
        "small_molecules": [
            {"id": "NADH", "name": "NADH", "constant": False, "vessel_id": "plate"}
        ],
        "proteins": [],
        "reactions": [],
        "parameters": [],
        "measurements": [
            {
                "id": f"well_{w}",
                "name": w,
                "species_data": [
                    {
                        "species_id": "NADH",
                        "data": [1.2 + slopes[w] * t / 60.0 for t in times],
                        "time": times,
                        "data_unit": AU,
                        "time_unit": SECOND,
                        "data_type": "absorbance",
                        "is_simulated": False,
                    },
                ],
            }
            for w in wells
        ],
    }


LAYOUT_CSV = """# plate: PPCS-1
# operator: test
well,group,role,PPan [mM],Cys [mM],protein:CoaBC [mg / ml]
A01,,sample,0.37,1,0.05
B1,,sample,0.37,1,0.05
C1,,sample,0.18,1,0.05
D1,,blank,0,1,0
"""


def test_layout_csv_parses_groups_roles_and_units() -> None:
    layout = parse_layout_csv(LAYOUT_CSV)
    assert layout.metadata == {"plate": "PPCS-1", "operator": "test"}
    assert set(layout.wells) == {"A1", "B1", "C1", "D1"}
    assert layout.wells["A1"].group_id == layout.wells["B1"].group_id
    assert layout.wells["A1"].group_id != layout.wells["C1"].group_id
    assert layout.wells["D1"].role == "blank"
    assert layout.wells["D1"].group_id.startswith("blank")
    assert layout.proteins == {"CoaBC"}
    assert layout.wells["A1"].concentrations["PPan"] == (0.37, "mM")


@pytest.mark.parametrize(
    ("csv", "message"),
    [
        ("group,PPan [mM]\ng1,1\n", "well"),
        ("well,PPan\nA1,1\n", "no unit"),
        ("well,PPan [mM]\nA1,abc\n", "not a number"),
        ("well,PPan [mM]\nA1,1\nA01,2\n", "twice"),
        ("well,role,PPan [mM]\nA1,mystery,1\n", "role"),
    ],
)
def test_layout_csv_refuses_ambiguity(csv: str, message: str) -> None:
    with pytest.raises(LayoutError, match=message):
        parse_layout_csv(csv)


def test_apply_layout_sets_initials_groups_and_species() -> None:
    document = _plate_document(
        ["A1", "B1", "C1", "D1"], dict.fromkeys(["A1", "B1", "C1", "D1"], -0.05)
    )
    result = apply_layout(document, parse_layout_csv(LAYOUT_CSV))
    assert document["measurements"][0].get("group_id") is None, "input must not change"
    by_id = {m["id"]: m for m in result.document["measurements"]}
    a1 = {e["species_id"]: e for e in by_id["well_A1"]["species_data"]}
    assert a1["PPan"]["initial"] == 0.37
    assert a1["PPan"]["data"] == []
    assert a1["CoaBC"]["initial"] == 0.05
    assert by_id["well_A1"]["group_id"] == by_id["well_B1"]["group_id"]
    assert result.blank_measurements == ["well_D1"]
    assert sorted(result.created_species) == ["CoaBC", "Cys", "PPan"]
    assert any(p["id"] == "CoaBC" for p in result.document["proteins"])
    # The observed absorbance series keeps its unit and gets no mM initial.
    assert "initial" not in a1["NADH"]


def test_layout_json_round_trips() -> None:
    layout = parse_layout_csv(LAYOUT_CSV)
    again = parse_layout_json(layout.as_dict())
    assert {w: d.concentrations for w, d in again.wells.items()} == {
        w: d.concentrations for w, d in layout.wells.items()
    }


OT2_PROTOCOL = """
from opentrons import protocol_api
metadata = {'protocolName': 'Characterisation of CoaB', 'apiLevel': '2.10'}
VOLUME = 30
def run(protocol: protocol_api.ProtocolContext):
    source = protocol.load_labware('tuberack', 8)
    destination = protocol.load_labware('plate', 2)
    Ppan1 = source['A1']
    Ppan2 = source['A2']
    Ppan1_CTP1 = [destination['A2']]
    Ppan2_CTP1 = [destination['B2']]
    p300 = protocol.load_instrument('p300', mount='left')
    p300.transfer(30, Ppan1, Ppan1_CTP1, new_tip='never')
    p300.transfer(volume=15, source=Ppan2, dest=destination['B02'])
    p300.transfer(15, Ppan2, Ppan2_CTP1)
    for well in destination.wells()[:3]:
        p300.transfer(10, Ppan1, well)
    import os
    os.system('rm -rf /')
"""


def test_ot2_protocol_is_read_statically_never_executed() -> None:
    transfers, unresolved = ot2_transfers(OT2_PROTOCOL)
    assert [(t.well, t.source, t.volume_ul) for t in transfers] == [
        ("A2", "Ppan1", 30.0),
        ("B2", "Ppan2", 15.0),
        ("B2", "Ppan2", 15.0),
    ]
    assert len(unresolved) == 1  # the loop over destination.wells()
    variables = ot2_protocol_variables(OT2_PROTOCOL)
    assert variables["VOLUME"] == 30
    assert variables["metadata"]["protocolName"] == "Characterisation of CoaB"


def test_transfers_become_final_concentrations() -> None:
    transfers, _ = ot2_transfers(OT2_PROTOCOL)
    layout = layout_from_transfers(
        transfers, {"Ppan1": ("PPan", 1.5, "mM"), "Ppan2": ("PPan", 0.5, "mM")}, 150.0
    )
    assert layout.wells["A2"].concentrations["PPan"] == (pytest.approx(0.3), "mM")
    # Two 15 uL transfers of 0.5 mM into 150 uL add up.
    assert layout.wells["B2"].concentrations["PPan"] == (pytest.approx(0.1), "mM")
    with pytest.raises(LayoutError):
        layout_from_transfers(transfers, {}, 0.0)


@pytest.mark.parametrize(
    ("name", "species", "expected"),
    [
        ("Run1-CTP_0_0312.xlsx", "CTP", (0.0312, "mM")),
        ("Run1_CTP_3 mM.xlsx", "CTP", (3.0, "mM")),
        ("Run2-ATP_0_5.xlsx", "ATP", (0.5, "mM")),
        ("Run3-Cys_0_01mM.xlsx", "cys", (0.01, "mM")),
        ("Run1_CTP_250uM.xlsx", "CTP", (250.0, "uM")),
        ("Run1-Cys_0_01mM.xlsx", "PPan", None),
    ],
)
def test_concentration_from_filename(name: str, species: str, expected: Any) -> None:
    assert concentration_from_filename(name, species) == expected


def test_with_constants_fills_every_well_without_overriding_layout() -> None:
    layout = with_constants(
        parse_layout_csv(LAYOUT_CSV),
        ["A1", "E1"],
        {"PPan": (9.0, "mM"), "CTP": (1.0, "mM")},
    )
    assert layout.wells["A1"].concentrations["PPan"] == (0.37, "mM")
    assert layout.wells["A1"].concentrations["CTP"] == (1.0, "mM")
    assert layout.wells["E1"].concentrations == {
        "PPan": (9.0, "mM"),
        "CTP": (1.0, "mM"),
    }
    assert normalise_well(" b 07 ") == "B7"


# ── G3: initial rates ────────────────────────────────────────────────────────


def _designed_plate() -> dict[str, Any]:
    slopes = {"A1": -0.06, "B1": -0.05, "C1": -0.03, "D1": -0.002}
    document = _plate_document(list(slopes), slopes)
    return apply_layout(document, parse_layout_csv(LAYOUT_CSV)).document


def test_rates_apply_one_rule_blank_beer_lambert_coupling_and_protein() -> None:
    table = extract_initial_rates(
        _designed_plate(),
        RateOptions(
            window=WindowRule(mode="fixed", t_start=0, t_end=2),
            signal_species="NADH",
            signal_direction="decrease",
            extinction_coefficient=6.22,
            path_length_cm=0.35,
            coupling_factor=2,
            protein_id="CoaBC",
        ),
    )
    rows = {r.measurement_id: r for r in table.rows}
    assert table.blank_ids == ["well_D1"]
    assert table.blank_slope == pytest.approx(-0.002)
    eps_l = 6.22 * 0.35
    expected = (0.06 - 0.002) / eps_l / 2  # mM/min of PPi
    assert rows["well_A1"].rate == pytest.approx(expected)
    assert rows["well_A1"].window.n_points == 21
    assert rows["well_A1"].window.t_end == pytest.approx(2.0)
    # mM/min / (mg/ml) = umol/min/mg
    assert rows["well_A1"].specific_rate == pytest.approx(expected / 0.05)
    assert rows["well_A1"].concentrations["PPan"]["value"] == 0.37
    assert table.rate_unit == "mM / min"


def test_auto_window_finds_the_linear_phase_and_flags_failures() -> None:
    t = np.linspace(0, 10, 101)
    curve = 1.0 - 0.1 * t
    curve[t > 4] = 1.0 - 0.4 - 0.01 * (t[t > 4] - 4)  # bends at t = 4
    fit, flags = choose_window(t, curve, WindowRule(mode="auto", r2_threshold=0.999))
    assert fit is not None and not flags
    assert fit.slope == pytest.approx(-0.1, rel=0.05)
    assert fit.t_end <= 4.6
    noisy = np.random.default_rng(1).normal(0, 1, t.size)
    fit, flags = choose_window(t, noisy, WindowRule(mode="auto", r2_threshold=0.99))
    assert flags and "no window" in flags[0]


def test_rates_refuse_absorbance_without_beer_lambert() -> None:
    with pytest.raises(RateError, match="Beer-Lambert"):
        extract_initial_rates(_designed_plate(), RateOptions(signal_species="NADH"))


# ── G4 / G5 / G6: rate-law fitting ───────────────────────────────────────────


def _rate_rows(noise: float = 0.0, seed: int = 0) -> list[dict[str, Any]]:
    """A 3-substrate random-order design, rates from the true law."""
    rng = np.random.default_rng(seed)
    rows = []
    vmax, ka, kb, kc = 10.0, 0.08, 0.34, 0.016
    n = 0
    for a in (0.023, 0.046, 0.093, 0.18, 0.37):
        for b in (0.035, 0.1, 0.3, 1.0, 3.0):
            for c in (0.005, 0.05, 1.0):
                v = vmax * a * b * c / ((ka + a) * (kb + b) * (kc + c))
                for replicate in range(2):
                    n += 1
                    rows.append(
                        {
                            "measurement_id": f"m{n}",
                            "group_id": f"g_{a}_{b}_{c}",
                            "specific_rate": v * (1 + noise * rng.normal()),
                            "concentrations": {
                                "PPan": {"value": a, "unit": "mM"},
                                "CTP": {"value": b * 1000, "unit": "uM"},
                                "Cys": {"value": c, "unit": "mM"},
                            },
                        }
                    )
    return rows


RANDOM = RateModel.from_template(
    "ter_random_independent", {"A": "PPan", "B": "CTP", "C": "Cys"}, "random"
)


def test_rate_fit_recovers_truth_and_converts_units() -> None:
    fit = fit_rate_law(_rate_rows(), RANDOM)
    values = fit.values
    assert values["Vmax"] == pytest.approx(10.0, rel=1e-6)
    assert values["Km_A"] == pytest.approx(0.08, rel=1e-6)
    assert values["Km_B"] == pytest.approx(0.34, rel=1e-6)  # CTP given in uM
    assert values["Km_C"] == pytest.approx(0.016, rel=1e-6)
    assert fit.n_points == 150 and fit.n_parameters == 4


def test_information_criteria_follow_lmfit_conventions() -> None:
    fit = fit_rate_law(_rate_rows(noise=0.03, seed=2), RANDOM)
    n, p = fit.n_points, fit.n_parameters
    assert fit.chi2 == pytest.approx(fit.ssr)  # unweighted
    assert fit.reduced_chi2 == pytest.approx(fit.chi2 / (n - p))
    assert fit.aic == pytest.approx(n * math.log(fit.chi2 / n) + 2 * p)
    assert fit.bic == pytest.approx(n * math.log(fit.chi2 / n) + p * math.log(n))
    assert fit.aicc == pytest.approx(fit.aic + 2 * p * (p + 1) / (n - p - 1))
    assert all(e.stderr is not None for e in fit.estimates)


def test_model_comparison_ranks_the_true_law_first_and_keeps_every_fit() -> None:
    rows = _rate_rows(noise=0.03, seed=3)
    pingpong = rate_model_from_dict(
        {
            "name": "pingpong",
            "expression": "Vmax*A*B*C/(Kb*A*C + Ka*B*C + Kc*A*B + A*B*C)",
            "variables": {"A": "PPan", "B": "CTP", "C": "Cys"},
        }
    )
    broken = RateModel("broken", "Vmax*X/(K + X)", {"X": "nonexistent"})
    comparison = compare_models(rows, [pingpong, RANDOM, broken])
    table = comparison.table()
    assert table[0]["model"] == "random"
    assert table[0]["akaike_weight"] > 0.99
    assert len(comparison.fits) == 2
    assert comparison.failures[0]["model"] == "broken"


def test_replicate_and_stderr_weighting() -> None:
    rows = _rate_rows(noise=0.05, seed=4)
    fit = fit_rate_law(rows, RANDOM, RateFitOptions(weighting="replicate"))
    assert fit.weighting == "replicate"
    assert fit.chi2 != pytest.approx(fit.ssr)
    assert fit.values["Vmax"] == pytest.approx(10.0, rel=0.1)
    with pytest.raises(RateFitError, match="standard errors"):
        fit_rate_law(rows, RANDOM, RateFitOptions(weighting="stderr"))


def test_rate_fit_subset_by_group() -> None:
    rows = _rate_rows()
    groups = sorted({r["group_id"] for r in rows})[:10]
    fit = fit_rate_law(rows, RANDOM, RateFitOptions(group_ids=groups, n_starts=2))
    assert fit.n_points == 20


def test_profile_flags_identifiable_practical_and_structural() -> None:
    rows = _rate_rows(noise=0.02, seed=5)
    fit = fit_rate_law(rows, RANDOM)
    profiles = {
        p.symbol: p for p in profile_rate_fit(rows, RANDOM, fit, RateFitOptions())
    }
    assert all(p.verdict == "identifiable" for p in profiles.values())
    vmax = profiles["Vmax"]
    assert vmax.ci_lower < vmax.estimate < vmax.ci_upper
    assert vmax.estimate == pytest.approx(10.0, rel=0.05)

    # A product of two parameters: only their product is determined.
    product = RateModel("product", "f*Vmax*A/(Km + A)", {"A": "PPan"})
    single = [r for r in rows if r["concentrations"]["Cys"]["value"] == 1.0]
    fit = fit_rate_law(single, product)
    verdicts = {
        p.symbol: p.verdict
        for p in profile_rate_fit(single, product, fit, RateFitOptions(), symbols=["f"])
    }
    assert verdicts["f"] == "structurally_non_identifiable"

    # An inhibition constant far above every concentration: bounded on one side.
    weak = RateModel("weak", "Vmax*A/(Km + A*(1 + A/Ki))", {"A": "PPan"})
    rows_mm = [
        {
            "measurement_id": str(i),
            "specific_rate": 5
            * a
            / (0.1 + a)
            * (1 + 0.02 * np.random.default_rng(i).normal()),
            "concentrations": {"PPan": {"value": a, "unit": "mM"}},
        }
        for i, a in enumerate(np.geomspace(0.01, 1, 30))
    ]
    fit = fit_rate_law(rows_mm, weak)
    profile = profile_rate_fit(rows_mm, weak, fit, RateFitOptions(), symbols=["Ki"])[0]
    assert profile.verdict == "practically_non_identifiable"
    assert profile.ci_upper is None


# ── G7 / G9 / G10: ODE documents ─────────────────────────────────────────────


def _mm_document(groups: bool = True) -> dict[str, Any]:
    """Michaelis-Menten S -> P with two replicates per starting concentration."""
    base = {
        "name": "mm",
        "version": "2.0",
        "vessels": [
            {
                "id": "v",
                "name": "v",
                "volume": 1,
                "unit": unit_definition("ml"),
                "constant": True,
            }
        ],
        "small_molecules": [
            {"id": "S", "name": "S", "constant": False, "vessel_id": "v"},
            {"id": "P", "name": "P", "constant": False, "vessel_id": "v"},
        ],
        "proteins": [{"id": "E", "name": "E", "constant": True, "vessel_id": "v"}],
        "reactions": [
            {
                "id": "r1",
                "name": "r1",
                "reversible": False,
                "kinetic_law": {"species_id": "v_r1", "equation": "kcat*E*S/(Km + S)"},
                "reactants": [{"species_id": "S", "stoichiometry": 1}],
                "products": [{"species_id": "P", "stoichiometry": 1}],
            }
        ],
        "parameters": [
            {
                "id": "kcat",
                "name": "kcat",
                "symbol": "kcat",
                "value": 0.75,
                "initial_value": 0.5,
                "lower_bound": 1e-3,
                "upper_bound": 100,
            },
            {
                "id": "Km",
                "name": "Km",
                "symbol": "Km",
                "value": 40.0,
                "initial_value": 20,
                "lower_bound": 1e-2,
                "upper_bound": 1e4,
            },
        ],
        "measurements": [],
    }
    conditions = [
        Condition(
            initial={"S": s0, "E": 0.05},
            times=list(np.linspace(0, 600, 31)),
            name=f"S{s0}_{r}",
            group_id=f"S{s0}" if groups else None,
            unit="mM",
            time_unit="s",
        )
        for s0 in (20.0, 60.0, 150.0)
        for r in range(2)
    ]
    simulated = simulate_document(
        base, conditions, SimulationOptions(noise="additive", noise_level=0.2, seed=11)
    )
    for measurement in simulated.measurements:
        for entry in measurement["species_data"]:
            entry["is_simulated"] = False  # treat as observed for the fit
        measurement["species_data"].append(
            {
                "species_id": "E",
                "initial": 0.05,
                "data_unit": entry["data_unit"],
                "data": [],
                "time": [],
            }
        )
    base["measurements"] = simulated.measurements
    return base


def test_simulation_is_reproducible_and_flagged() -> None:
    doc = _mm_document()
    one = simulate_document(
        doc,
        conditions_from_measurements(doc),
        SimulationOptions(noise="multiplicative", noise_level=0.02, seed=3),
    )
    two = simulate_document(
        doc,
        conditions_from_measurements(doc),
        SimulationOptions(noise="multiplicative", noise_level=0.02, seed=3),
    )
    assert one.measurements == two.measurements
    assert all(e["is_simulated"] for m in one.measurements for e in m["species_data"])
    assert one.measurements[0]["name"].endswith("(simulated)")
    with pytest.raises(SystemError_, match="not in the document"):
        simulate_document(
            doc,
            conditions_from_measurements(doc),
            SimulationOptions(parameters={"nope": 1}),
        )


def test_simulated_measurement_records_every_initial_value_and_refits() -> None:
    """A simulation records the initial value of every species.

    Species not emitted as series (enzyme, co-substrates) still get an
    initial value, so the simulated measurement can be refitted as it stands.
    """
    doc = _mm_document()
    doc["measurements"] = []
    for parameter in doc["parameters"]:
        parameter.pop("value")  # fit from initial_value; simulate from overrides
    result = simulate_document(
        doc,
        [
            Condition(
                initial={"S": s0, "E": 0.05},
                times=list(np.linspace(0, 600, 31)),
                unit="mM",
                time_unit="s",
            )
            for s0 in (20.0, 60.0, 150.0)
        ],
        SimulationOptions(species=["S"], parameters={"kcat": 0.75, "Km": 40.0}),
    )
    assert result.concentration_unit == "mM"
    first = result.measurements[0]["species_data"]
    enzyme = next(e for e in first if e["species_id"] == "E")
    assert enzyme["initial"] == pytest.approx(0.05) and enzyme["data"] == []
    for measurement in result.measurements:
        for entry in measurement["species_data"]:
            entry["is_simulated"] = False
    doc["measurements"] = result.measurements
    fit, _ = fit_document(doc, FitOptions(n_starts=4, seed=1))
    assert not any("initial values assumed 0" in n for n in fit.notes)
    values = {e.symbol: e.value for e in fit.estimates}
    assert values["kcat"] == pytest.approx(0.75, rel=1e-3)
    assert values["Km"] == pytest.approx(40.0, rel=1e-3)


def test_profile_of_the_only_free_parameter() -> None:
    """A profile of the only free parameter places its interval.

    With every other parameter held (fit: false) there is nothing to
    re-optimise at each step; the profile still evaluates the SSR there
    instead of failing every step.
    """
    doc = _mm_document()
    for parameter in doc["parameters"]:
        if parameter["symbol"] == "Km":
            parameter["fit"] = False
    result, _ = fit_document(doc, FitOptions(n_starts=2, seed=1))
    assert [e.symbol for e in result.estimates] == ["kcat"]
    (profile,) = profile_document_fit(
        doc,
        result,
        FitOptions(n_starts=2, seed=1),
        profile_options=ProfileOptions(n_points=11, span_decades=0.5),
    )
    assert profile.verdict == "identifiable"
    assert profile.ci_lower < 0.75 < profile.ci_upper


def test_fit_subset_and_replicate_weighting() -> None:
    doc = _mm_document()
    subset, note = select_measurements(doc, None, ["S20.0"])
    assert len(subset["measurements"]) == 2 and "2 of 6" in note
    result, fitted = fit_document(
        doc, FitOptions(group_ids=["S60.0", "S150.0"], n_starts=2)
    )
    assert len(result.measurement_ids) == 4
    assert len(fitted["measurements"]) == 6, "write-back keeps every measurement"
    weighted, _ = fit_document(doc, FitOptions(weighting="replicate", n_starts=2))
    assert weighted.values["kcat"] == pytest.approx(0.75, rel=0.1)
    assert weighted.chi2 != pytest.approx(weighted.ssr)
    assert any("replicate weighting" in n for n in weighted.notes)
    with pytest.raises(SystemError_, match="replicate"):
        fit_document(
            _mm_document(groups=False), FitOptions(weighting="replicate", n_starts=1)
        )
    with pytest.raises(SystemError_, match="groups not in"):
        fit_document(doc, FitOptions(group_ids=["missing"]))


# ── G8: transforms ───────────────────────────────────────────────────────────


def test_transforms_are_ordered_scoped_and_recorded() -> None:
    doc = _mm_document()
    result = apply_transforms(
        doc,
        [
            {"op": "time_offset", "value": 0.5, "unit": "min"},
            {"op": "trim", "t_max": 300, "group_ids": ["S20.0"]},
            {"op": "time_zero", "measurement_ids": [doc["measurements"][0]["id"]]},
            {"op": "time_scale", "value": 0.05, "species_ids": ["S"]},
        ],
    )
    first = result.document["measurements"][0]["species_data"][0]
    assert first["time"][0] == 0.0
    assert max(first["time"]) == pytest.approx(
        (290 - 30) * 0.05
    )  # 20 s grid, +30 s, cut at 300
    untouched = result.document["measurements"][2]["species_data"][0]
    assert untouched["time"][0] == pytest.approx(30 * 0.05)
    assert result.steps[1]["points_removed"] > 0
    assert doc["measurements"][0]["species_data"][0]["time"][0] == 0.0, (
        "input unchanged"
    )
    with pytest.raises(TransformError):
        apply_transforms(doc, [{"op": "explode"}])
    with pytest.raises(TransformError, match="must be numbers"):
        apply_transforms(doc, [{"op": "time_offset", "value": "thirty"}])
    with pytest.raises(TransformError, match="matches no series"):
        apply_transforms(doc, [{"op": "time_zero", "group_ids": ["none"]}])


# ── G1: tabular import ───────────────────────────────────────────────────────


def test_wide_table_one_measurement_per_column() -> None:
    content = b"Time_min,A01,B01\n0,0.826,0.795\n0,0.823,0.782\n0.1167,0.826,0.774\n"
    rows = read_table(content, "Run1-ATP_0_031mM.csv")
    imported = import_table(
        rows, TableMapping(time_column="Time_min", time_unit="min", species_id="NADH")
    )
    assert [m["name"] for m in imported.measurements] == ["A01", "B01"]
    series = imported.measurements[0]["species_data"][0]
    assert series["time"] == [0.0, 0.1167]
    assert series["data_type"] == "absorbance"
    assert any("repeated time" in n for n in imported.notes)
    assert "not an instrument export" in imported.requires_curation[0]


def test_long_table_split_by_experiment() -> None:
    content = (
        b"exp;student;t;3PG;2PG;PEP\n"
        b"e1;A;0;10;0;0\ne1;A;60;8;1.5;0.5\ne2;B;0;5;0;0\ne2;B;60;4;0.6;0.4\n"
    )
    imported = import_table(
        read_table(content, "nmr.csv"),
        TableMapping(
            time_column="t",
            columns_are="species",
            measurement_column="exp",
            group_column="student",
            species_columns=[
                SpeciesColumn(c, c.lower()) for c in ("3PG", "2PG", "PEP")
            ],
        ),
    )
    assert [m["name"] for m in imported.measurements] == ["e1", "e2"]
    assert imported.measurements[1]["group_id"] == "B"
    assert imported.measurements[0]["species_data"][0]["initial"] == 10.0
    with pytest.raises(TableImportError, match="not found"):
        import_table(
            read_table(content, "nmr.csv"),
            TableMapping(time_column="time", species_id="x"),
        )
