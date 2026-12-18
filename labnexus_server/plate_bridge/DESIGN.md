# labnexus_plate_bridge

The missing forward conversion: `UnifiedPlateReaderOutput` → EnzymeML v2, plus
the round-trip conformance suite that pins it against real vendor exports.

Nothing in `labnexus_server` converted parsed plate data into EnzymeML
`Measurement` / `MeasurementData` — no source file contained both
`UnifiedPlateReaderOutput` and `species_data`. The upload path parsed, stored and
rendered instrument data, and a spectrometer-*link* record associated a file with
a document, but the measurement series never entered the document, so no
kinetics could be fitted from an upload.

```python
from labnexus_plate_parsers import SpectrometerModel, parse
from labnexus_plate_bridge import Calibration, to_enzymeml_v2

parsed = parse(SpectrometerModel.tecanSpark, data, "NAD1.xlsx")
result = to_enzymeml_v2(parsed)

result.document            # EnzymeML v2 document (plain dict, ready for Pydantic)
result.requires_curation   # what the instrument could not tell you — always read this
result.refusals            # groups deliberately not mapped, with reasons
result.notes               # reductions applied (temperature trace → scalar, etc.)
result.lossless            # every readable point emitted or explicitly dropped
```

## Mapping model

**One well → one `Measurement`.** A `MeasurementGroup` is one observable (a
wavelength, or a vendor label like `OD700` / `mScarlet`), so a group contributes
**one `MeasurementData` per well**. Two labels over 96 wells give 96 measurements
each holding 2 series — not 192 measurements. Measurements are keyed by well
location, which makes the mapper insensitive to the fact that parsers disagree
about what a group means (Spark: one group, 20 series; Multiskan SkyHigh: eight
groups of one series each).

## Two things the instrument cannot tell you

**Identity.** A plate reader records where and how much, never what. No parsed
group carries a chemical identity; the best available hint is the detector
wavelength or the vendor's label string, and on the Tecan Spark exports there is
no hint at all (`observable_key` falls back to `absorbance_group0`). The mapper
synthesises an id, names the species `"… (identity not curated)"`, and records
the gap in `requires_curation`. Bind real identities explicitly:

```python
key = observable_key(parsed.measurement_groups[0], 0)
result = to_enzymeml_v2(parsed, species_map={key: "NADH"})
```

**Concentration.** Absorbance is not a concentration, so series are emitted with
`data_type="absorbance"` and the kinetics engine refuses them:

> no fittable observations: every measurement lacks a time series with a
> `data_type` in `['amount', 'concentration', 'conversion', 'turnover']`

Cross that line deliberately, with a calibration you measured:

```python
micromolar = {"id": "umol / l", "name": "umol / l", "base_units": [
    {"kind": "mole",  "exponent":  1, "multiplier": 1.0, "scale": -6.0},
    {"kind": "litre", "exponent": -1, "multiplier": 1.0, "scale":  0.0}]}

result = to_enzymeml_v2(parsed, calibrations={
    key: Calibration(species_id="NADH", slope=3.421e-3, unit=micromolar)})
# -> data_type "concentration", unit umol / l
```

`slope` is signal per concentration unit (`signal = slope·c + intercept`). Derive
it from a standard curve on your own plates — a Beer-Lambert estimate needs the
well path length, which depends on fill volume and is not in the export.

## Plate design (`layout.py`)

The instrument also cannot tell you what was **in** each well. `apply_layout`
adds it from a plate design:

- **Layout CSV**: columns `well`, optional `group` and `role`
  (`sample`/`blank`/`standard`), then one column per species as
  `<species> [unit]`; a `protein:` prefix marks a protein. `# key: value` lines
  are metadata. Wells with identical designs are auto-grouped (`group_id`);
  blank groups start with `blank`.
- **OT-2 protocol**: top-level literals are read with `ast.literal_eval` and
  `transfer`/`distribute` calls are resolved statically — the script is never
  executed. Transfers plus stock concentrations and a final volume give
  per-well concentrations; anything unresolvable is reported, not guessed.
- **File name**: `concentration_from_filename("Run1_CTP_1mM.xlsx", "CTP")` for
  exports that carry a plate-wide constant only in the name.

Concentrations go into each species' `initial`/`prepared`; optical series are
left untouched (an absorbance series gets no mM initial). Missing species are
created and flagged for curation.

## Hand-edited exports: broken provenance

A SkanIt workbook whose "Absorbance results" sheet was overwritten by hand (in
the Wessels data set, 85 of 103 exports) still parses: the parser falls back to
the untouched "Raw data" sheets and records
`custom_info["provenance"] = {"status": "hand_edited", ...}`. The mapper carries
that into `MappingResult.provenance`, sets `hand_edited_source` in the audit,
and adds a `broken provenance: ...` entry to `requires_curation`. The UI shows
it as a warning (`HandEditedNotice`). The numbers are recovered, but who
changed what, and why, is not in the file — which is the point of flagging it.

## Deliberate refusals

The mapper fails loudly rather than inventing structure:

| Situation | Behaviour |
|---|---|
| Domain is an iteration index, not elapsed time | `MappingError` — mapping it to `time` would fabricate a time course |
| `measurement_type` is turbidity | group refused; EnzymeML's `DataTypes` has no turbidity member and relabelling it absorbance would be wrong |
| Temperature group | folded into `Measurement.temperature` as the mean of the trace, reported in `notes` |
| Null readings | dropped with their timepoints and counted in `points_dropped` |
| Well volume unknown | `0.0` placeholder flagged in `requires_curation`, never an invented number |

## Conformance suite

```bash
git submodule update --init vendor/labnexus_plate_parsers
pytest labnexus_plate_bridge/tests/ -q      # 61 passed, 1 xfailed
```

Parametrised per export so a regression names the instrument. Eleven checks per
file: `parse`, `schema_version`, `alignment`, `well_coverage`, `map`,
`enzymeml_valid`, `numeric_fidelity`, `time_monotonic`, `json_roundtrip`,
`remap_idempotent`, `lossless`.

`numeric_fidelity` is the one that earns its keep: it asserts every parsed
`(well, observable, time, value)` reaches the document as an exactly equal
float, which is what catches a unit rescale, a transposed plate map, or an
off-by-one time axis. Known gaps are pinned as their own tests asserting the
*error* rather than being skipped, because the dangerous failure mode is a parse
that succeeds with wrong numbers.

`test_version_pattern_is_satisfiable` is a tripwire on a defect that has been
fixed: the document `version` pattern in `files/specs/enzymeml-v2.json` had been
JSON-encoded twice, demanding literal quote characters inside the value, so no
version string could match and every document failed soft validation. The specs
are generated upstream by `mdmodels` and vendored into the repo, so a
re-vendored spec could reintroduce it silently.
