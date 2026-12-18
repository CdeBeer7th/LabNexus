# labnexus_kinetics

Kinetic parameter estimation for EnzymeML v2 documents. Reads a document,
assembles the ODE system its reactions imply, fits the document's parameters to
every measurement simultaneously, and writes estimates plus standard errors back
into `parameters[]`.

```python
import json
from labnexus_kinetics import FitOptions, fit_document, format_report

document = json.load(open("abts_reaction.json"))
result, fitted = fit_document(document, FitOptions(n_starts=12, seed=7))

print(format_report(result))          # Markdown: estimates, CIs, correlations, warnings
result.as_dict()                      # JSON-serialisable, ready for an API response
json.dump(fitted, open("out.json", "w"))
```

`fit_document` does not mutate its input; `fitted` is a deep copy.

## Dependencies

NumPy, SciPy, SymPy. Nothing else — all three are pure-wheel installs.

**Not** PySCeS, COPASI or Catalax. PyEnzyme's thin layers wrap those, which is
the right call in a notebook and the wrong one inside a gunicorn worker: each
drags a heavyweight, partly non-Python toolchain into the image, and PySCeS
writes model files to disk at import time. This engine stays in-process.

## What it handles

The ODE system is **derived**, because EnzymeML v2 does not store one. A v2
document gives reactions with stoichiometry and an embedded `kinetic_law`, plus
an optional document-level `equations[]` list. The system is assembled as

```
d[S]/dt = Σ_reactions (stoichiometric coefficient of S) × rate
```

with reactants negative and products positive, and `ode`-type equations in
`equations[]` overriding the reaction-derived right-hand side for their target
species.

Four v2 details that are easy to get wrong, and what the engine does:

| Detail | Handling |
|---|---|
| `kinetic_law.species_id` is a *label*, not a species (it is `"slac_oxidation"` in the reference ABTS document) | Never enters the state vector; asserted in `test_kinetic_law_species_id_is_not_a_species` |
| Species units are per-measurement and mixed (`buffer` in mmol/l, `abts` in µmol/l in one document) | Everything converted to the finest declared unit before integration; the choice is reported, and fitted parameters are on that scale |
| No foreign key links `equations`, `parameters` and a reaction's `kinetic_law` — association is string match on symbol/id | Resolution order is explicit; an unresolvable symbol raises rather than silently dropping a term |
| Optical `data_type` (`absorbance`, `fluorescence`, `transmittance`) is not a concentration | Excluded from the fit with a note naming the species; the engine does not invent an extinction coefficient |

Parameters the assembled kinetics do not reference are held at their stored
value rather than fitted, so a leftover parameter from a deleted equation cannot
add an unidentifiable dimension to the problem. Parameters the document marks
`fit: false` are known values: they stay in the model, held at their stored
`value` (falling back to `initial_value`), and are neither estimated nor written
back. Only an explicit `false` holds a parameter; a missing flag means fit, as
in PyEnzyme. An explicit `FitOptions.fit_parameters` list overrides the flag.

## Numerical choices that change the answer

**Multi-start is on by default (`n_starts=6`).** Progress-curve fitting is
multi-modal, and a single local optimiser can report convergence at a point far
from the optimum. On a synthetic document with known truth (`k_cat` 0.75,
`K_M` 40), a single start from the document's own stored `initial_value`
(`k_cat` 0.05, `K_M` 5) terminates with both `ftol` and `xtol` satisfied at
`k_cat` 0.453, `K_M` 1.46 — SSR 368, where the truth sits at SSR 1.08. The
trust-region step sequence, not a barrier in the landscape, is what strands it:
SSR decreases monotonically (2337 → 1.08) along the straight line from that
initial guess to the truth, so no worse-fitting region separates them. Why the
trajectory leaves that corridor is not established here; multi-start makes it
moot. On the real ABTS document, 12 starts agree to four significant figures
while the worst start sits 64× higher in cost, confirming the landscape is
genuinely multi-modal.

**Positive parameters are fitted in log space** when bounds span more than two
decades. Confidence intervals are transformed rather than symmetrised, so they
cannot cross zero; point standard errors use the delta method.

**A failed integration returns a large finite residual**, not an exception, so a
stiff proposal is rejected by the optimiser instead of aborting the fit.

**Standard errors** come from `s²(JᵀJ)⁻¹` with `s² = SSR/(n−p)`, inverted through
an SVD so a rank-deficient Jacobian is *detected* — in that case the engine
reports no standard errors and warns that two parameters trade off, rather than
printing a confident number.

The Jacobian used here is **not** the optimiser's. `least_squares` takes forward
differences with a step near √ε ≈ 1.5e-8, the same size as the solver's relative
tolerance (1e-8), so integration noise swamps the difference. It steers the
optimiser fine, but it hid exact dependence: `f·k_cat` (two parameters entering
only as a product) measured a normalised singular-value ratio of 2e-3 and
printed ±94 % errors, and on a design confounding `k_cat` and `K_M` it understated
the error ~6-fold (±81 % against ±510 %). The covariance is therefore computed
from a central-difference Jacobian recomputed once at the solution with a step
of 1e-4 in fit space (one-sided at a bound; the optimiser's Jacobian is the
fallback if a probe fails to integrate).

Identifiability is judged on the **column-normalised** Jacobian, so parameter
units do not matter, at two levels:

| Normalised `σ_min/σ_max` | Case (synthetic MM document) | Behaviour |
|---|---|---|
| ~0.2 | well-posed `k_cat`, `K_M` | errors reported, no warning |
| ~5e-4, `|r|` → 1 | all wells far below `K_M` | errors reported (large), *strongly correlated* warning when `|r| > 0.99` |
| ~5e-7 | `f·k_cat` | below `_RANK_TOLERANCE` (1e-5): no errors, *rank-deficient* warning |

Both warnings point at `fit: false`: holding one parameter of the pair at a
known value is what removes the ambiguity.

## Diagnostics the report surfaces

- Per-parameter estimate, standard error, relative error, 95% CI, and whether it
  was fitted on a log scale.
- **Bound-limited flag** — a parameter that converged onto a bound is flagged and
  warned about, because that estimate is set by the bound, not by the data.
- **Multiple-optima warning** — if two starts land within 1% of the best cost at
  different parameter values, the data do not separate them and the reported
  errors describe only the winning basin.
- Parameter correlation matrix.
- Per-measurement RMSE, which is the diagnostic to read on a multi-well fit:
  pooled R² is inflated whenever wells start at different concentrations,
  because between-well variance dominates the total sum of squares.

## Case-study modules

Added for the thesis case studies (initial-rate kinetics on plates, model
selection, identifiability). Each returns a JSON-serialisable record of what
it did; the API (`web/api/kinetics/analysis_views.py`) stores that record in
`kinetic_analyses` beside the document revision it read or wrote, because
EnzymeML has no field for a rate table, a fit comparison or a profile.

| Module | Does | Notes |
|---|---|---|
| `unit_strings.py` | `"mM"`, `"umol / min / mg"`, `"1 / mM / cm"` → EnzymeML `UnitDefinition` | SI prefixes, M = mol/l, min/h, U |
| `rates.py` | One initial rate per measurement under **one** window rule (`fixed`, or `auto`: longest leading window with R² ≥ threshold) | Blank slope subtracted (SEM in quadrature); Beer-Lambert with ε, path length and a stoichiometric coupling factor (2 NADH : 1 PPi); protein normalisation to a specific rate. Each row keeps its window, R² and flags. Absorbance without ε and l is refused |
| `rate_fit.py` | Algebraic rate laws fitted globally to a rate table; templates for MM, substrate inhibition, bi-substrate random / ordered / ping-pong, ter random | Multi-start; weighting `none`, `stderr` or `replicate` (by `group_id`). `compare_models` ranks by AICc/AIC/BIC with Δ and Akaike weights and keeps every fit |
| `profile.py` | Profile likelihood per parameter, for rate-law and ODE fits | Threshold from χ²₁(level): likelihood-ratio form `SSR/SSR₀ ≤ exp(q/n)` or absolute `Δχ² ≤ q`; bisection places each crossing. Verdict: identifiable, practically non-identifiable (one side open), structurally non-identifiable (flat) |
| `simulate.py` | Forward simulation of the document's model for given or measured initial conditions | Output is new measurements with `is_simulated: true` (the DAO keys series by species, so a simulated overlay cannot share a measurement with the data). Optional seeded noise |
| `transforms.py` | Ordered `time_offset`, `time_zero`, `time_scale`, `trim`, `value_offset`, `value_scale`, scoped by measurement / group / species | Input never modified; every step's parameters, scope and effect returned as provenance |
| `tabular.py` | Generic CSV/XLSX time-course import (wide plate table or one column per species) | Every import is flagged in `requires_curation` as having no instrument provenance |

`fitting.py` gained `measurement_ids` / `group_ids` (fit a subset; the
write-back still covers the whole document), `weighting="replicate"` (σ per
time point from replicates sharing a `group_id`, pooled fallback, 10 % floor),
and a weighted χ² used for AIC, AICc, BIC and the covariance.

### Statistics conventions

Same as lmfit, so numbers can be compared with notebooks that use it:
`χ² = Σ(w·r)²`, reduced `χ² / (n − p)`, `AIC = n ln(χ²/n) + 2p`,
`BIC = n ln(χ²/n) + p ln n`, `AICc = AIC + 2p(p+1)/(n − p − 1)`; the covariance
is scaled by the reduced χ².

## Not implemented

- `assignment` / `initialAssignment` equations are parsed and reported but not
  integrated into the state vector.
- The ODE fit itself does not convert absorbance to concentration (see the
  table above). The initial-rate path (`rates.py`) does, with an explicit
  extinction coefficient, path length and coupling factor that are recorded
  with the rate table.
- Profile likelihood re-optimises the other parameters at every grid point
  with a single start from the neighbouring optimum; a multi-modal surface can
  still hide a second basin.
- v1 documents are not read directly; convert to v2 first.

## Tests

```bash
pytest labnexus_kinetics/tests/test_kinetics.py
```

31 tests. Ground truth is a synthetic Michaelis-Menten document integrated
independently by hand in the test file, so a sign or stoichiometry error in the
assembler cannot cancel itself out. Coverage includes unit conversion and
rejection of incompatible dimensions, sandboxing of the expression parser
(`__import__` and unknown callables are rejected; a species named `E` stays a
symbol and does not become Euler's number), stoichiometric signs, constant
species, ODE override precedence, unit-invariance of the fit, purity of the
input document, write-back idempotency, and the bound-limited flag.
