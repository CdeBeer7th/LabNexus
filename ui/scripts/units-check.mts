// Self-checks for src/lib/units.ts. Run with:
//   node --experimental-strip-types scripts/units-check.mts
// (no test runner is installed in this project; the module is dependency-free
//  and uses only erased `import type`s, so Node can execute it directly).
import {
    SI_PREFIXES,
    UNIT_KIND_LIST,
    parseUnit,
    unitFromString,
    formatBaseUnits,
    formatUnit,
    signatureOf,
    conversionFactor,
    convertValue,
    validateUnitDefinition,
    reconcileUnitDefinition,
    siLabel,
    siFactor,
    checkDataTypeUnit,
    classifySignature,
    UNIT_SUGGESTIONS,
    suggestUnits,
    describeUnitInput,
    beerLambertScaling,
} from "../src/lib/units.ts";
import { formatNumber, formatTick } from "../src/lib/number-format.ts";

let pass = 0;
let fail = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, info?: string) {
    if (cond) pass++;
    else { fail++; failures.push(`${name}${info ? " — " + info : ""}`); }
}
function eq(name: string, actual: unknown, expected: unknown) {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    check(name, a === e, `got ${a}, expected ${e}`);
}
function approx(name: string, actual: number, expected: number, rel = 1e-9) {
    const ok = Number.isFinite(actual) && Math.abs(actual - expected) <= rel * Math.max(1, Math.abs(expected));
    check(name, ok, `got ${actual}, expected ${expected}`);
}
function bu(text: string) { const r = parseUnit(text); if (!r.ok) return { ERR: r.errors }; return r.base_units; }
function throws(name: string, fn: () => unknown) { let t = false; try { fn(); } catch { t = true; } check(name, t, "did not throw"); }

// ── Prefix ladder: every prefix, symbol and word, on litre ────────────────────
for (const p of SI_PREFIXES) {
    eq(`prefix symbol ${p.symbol}L`, bu(`${p.symbol}L`), [{ kind: "litre", exponent: 1, scale: p.exponent }]);
    eq(`prefix word ${p.name}litre`, bu(`${p.name}litre`), [{ kind: "litre", exponent: 1, scale: p.exponent }]);
    eq(`prefix word ${p.name}liter (US)`, bu(`${p.name}liter`), [{ kind: "litre", exponent: 1, scale: p.exponent }]);
    eq(`prefix word ${p.name} litres (space, plural)`, bu(`${p.name} litres`), [{ kind: "litre", exponent: 1, scale: p.exponent }]);
}
eq("yotta..atto span present", SI_PREFIXES.filter((p) => p.exponent <= 24 && p.exponent >= -18).length, 18);

// ── Every EnzymeML kind resolves by its own name ──────────────────────────────
for (const kind of UNIT_KIND_LIST) {
    const r = parseUnit(kind);
    check(`kind word ${kind}`, r.ok && r.base_units.length === 1 && r.base_units[0].kind === kind, JSON.stringify(r.errors));
}

// ── The examples from the brief ───────────────────────────────────────────────
eq("ml", bu("ml"), [{ kind: "litre", exponent: 1, scale: -3 }]);
eq("mL", bu("mL"), [{ kind: "litre", exponent: 1, scale: -3 }]);
eq("millilitre", bu("millilitre"), [{ kind: "litre", exponent: 1, scale: -3 }]);
eq("milliliter", bu("milliliter"), [{ kind: "litre", exponent: 1, scale: -3 }]);
eq("1 ml", bu("1 ml"), [{ kind: "litre", exponent: 1, scale: -3 }]);
eq("litre.10^-3", bu("litre.10^-3"), [{ kind: "litre", exponent: 1, scale: -3 }]);
eq("litre * 10^-3", bu("litre * 10^-3"), [{ kind: "litre", exponent: 1, scale: -3 }]);
eq("1e-3 L", bu("1e-3 L"), [{ kind: "litre", exponent: 1, scale: -3 }]);
eq("0.001 litres", bu("0.001 litres"), [{ kind: "litre", exponent: 1, scale: -3 }]);
eq("g", bu("g"), [{ kind: "gram", exponent: 1 }]);
eq("gram", bu("gram"), [{ kind: "gram", exponent: 1 }]);
eq("gramme (GB)", bu("gramme"), [{ kind: "gram", exponent: 1 }]);
eq("kg → kilogram kind", bu("kg"), [{ kind: "kilogram", exponent: 1 }]);
eq("kilogramme", bu("kilogramme"), [{ kind: "kilogram", exponent: 1 }]);
approx("1 g = kilogram·10^-3", conversionFactor("g", "kg"), 1e-3);
approx("1 ml = litre·10^-3", conversionFactor("ml", "litre"), 1e-3);

// ── Concentrations in every common spelling ───────────────────────────────────
const mM = [{ kind: "mole", exponent: 1, scale: -3 }, { kind: "litre", exponent: -1 }];
for (const t of ["mM", "mmol/L", "mmol / l", "mmole / l", "mmol L-1", "mmol·L⁻¹", "mmol L^-1", "millimolar", "millimole per litre", "millimoles per liter", "mmol per litre", "mmol/l"]) {
    eq(`concentration "${t}"`, bu(t), mM);
}
const uM = [{ kind: "mole", exponent: 1, scale: -6 }, { kind: "litre", exponent: -1 }];
for (const t of ["µM", "μM", "uM", "mcM", "micromolar", "umol/L", "µmol/L", "micromole per litre"]) eq(`micro "${t}"`, bu(t), uM);
eq("nM", bu("nM"), [{ kind: "mole", exponent: 1, scale: -9 }, { kind: "litre", exponent: -1 }]);
eq("mg/mL", bu("mg/mL"), [{ kind: "gram", exponent: 1, scale: -3 }, { kind: "litre", exponent: -1, scale: -3 }]);
eq("µg/(mL·min)", bu("µg/(mL·min)"), [{ kind: "gram", exponent: 1, scale: -6 }, { kind: "litre", exponent: -1, scale: -3 }, { kind: "second", exponent: -1, multiplier: 60 }]);
eq("mg/mL/min (double slash)", bu("mg/mL/min"), [{ kind: "gram", exponent: 1, scale: -3 }, { kind: "litre", exponent: -1, scale: -3 }, { kind: "second", exponent: -1, multiplier: 60 }]);
check("double slash warns", parseUnit("mg/mL/min").warnings.length > 0);

// ── Time and rates ────────────────────────────────────────────────────────────
for (const t of ["s-1", "1/s", "s^-1", "s⁻¹", "per second", "1 / s", "/s"]) eq(`rate "${t}"`, bu(t), [{ kind: "second", exponent: -1 }]);
eq("min", bu("min"), [{ kind: "second", exponent: 1, multiplier: 60 }]);
eq("minutes", bu("minutes"), [{ kind: "second", exponent: 1, multiplier: 60 }]);
eq("h", bu("h"), [{ kind: "second", exponent: 1, multiplier: 3600 }]);
eq("hours", bu("hours"), [{ kind: "second", exponent: 1, multiplier: 3600 }]);
eq("min-1", bu("min-1"), [{ kind: "second", exponent: -1, multiplier: 60 }]);
eq("rpm", bu("rpm"), [{ kind: "second", exponent: -1, multiplier: 60 }]);
approx("min → s", conversionFactor("min", "s"), 60);
approx("2 h → min", convertValue(2, "h", "min"), 120);
approx("1/min → 1/s", conversionFactor("min-1", "s-1"), 1 / 60);
approx("ms → s", conversionFactor("ms", "s"), 1e-3);
approx("Ms → s (megasecond is legal)", conversionFactor("Ms", "s"), 1e6);

// ── Derived laboratory units ──────────────────────────────────────────────────
eq("kDa", bu("kDa"), [{ kind: "gram", exponent: 1, scale: 3 }, { kind: "mole", exponent: -1 }]);
eq("kilodalton", bu("kilodalton"), [{ kind: "gram", exponent: 1, scale: 3 }, { kind: "mole", exponent: -1 }]);
approx("kDa → g/mol", conversionFactor("kDa", "g/mol"), 1000);
eq("U", bu("U"), [{ kind: "mole", exponent: 1, scale: -6 }, { kind: "second", exponent: -1, multiplier: 60 }]);
approx("U → µmol/min", conversionFactor("U", "µmol/min"), 1);
approx("U → kat", conversionFactor("U", "kat"), 1e-6 / 60);
approx("kat → mol/s", conversionFactor("kat", "mol/s"), 1);
approx("U/mg → µmol/(min·mg)", conversionFactor("U/mg", "µmol/(min·mg)"), 1);
eq("bar", bu("bar"), [{ kind: "pascal", exponent: 1, scale: 5 }]);
approx("atm → Pa", conversionFactor("atm", "Pa"), 101325);
approx("mbar → Pa", conversionFactor("mbar", "Pa"), 100);
eq("%", bu("%"), [{ kind: "dimensionless", exponent: 1, scale: -2 }]);
eq("percent", bu("percent"), [{ kind: "dimensionless", exponent: 1, scale: -2 }]);
eq("ppm", bu("ppm"), [{ kind: "dimensionless", exponent: 1, scale: -6 }]);
approx("% → fraction", conversionFactor("%", "dimensionless"), 0.01);
eq("Å", bu("Å"), [{ kind: "metre", exponent: 1, scale: -10 }]);
eq("angstrom", bu("angstrom"), [{ kind: "metre", exponent: 1, scale: -10 }]);
eq("nm", bu("nm"), [{ kind: "metre", exponent: 1, scale: -9 }]);
eq("cm3", bu("cm3"), [{ kind: "metre", exponent: 3, scale: -2 }]);
eq("cm^3", bu("cm^3"), [{ kind: "metre", exponent: 3, scale: -2 }]);
approx("cm³ → mL", conversionFactor("cm³", "mL"), 1);
approx("mL/L cancels to 10^-3", siFactor("mL/L"), 1e-3);
eq("mL/L base units", bu("mL/L"), [{ kind: "dimensionless", exponent: 1, scale: -3 }]);
eq("mM^2", bu("mM^2"), [{ kind: "mole", exponent: 2, scale: -3 }, { kind: "litre", exponent: -2 }]);
approx("mM² → M²", conversionFactor("mM^2", "M^2"), 1e-6);

eq("% (w/v)", bu("% (w/v)"), [{ kind: "gram", exponent: 1, scale: 1 }, { kind: "litre", exponent: -1 }]);
approx("1 % (w/v) → g/L", conversionFactor("% (w/v)", "g/L"), 10);
approx("%w/v → mM (MW 180)", convertValue(1, "%w/v", "mM", { molecularWeight: 180 }), 10000 / 180);
eq("% (v/v)", bu("% (v/v)"), [{ kind: "dimensionless", exponent: 1, scale: -2 }]);

// ── Temperature ───────────────────────────────────────────────────────────────
for (const t of ["°C", "degC", "deg C", "℃", "celsius", "Celsius", "degrees celsius", "centigrade"]) eq(`temperature "${t}"`, bu(t), [{ kind: "celsius", exponent: 1 }]);
for (const t of ["K", "kelvin", "degK"]) eq(`temperature "${t}"`, bu(t), [{ kind: "kelvin", exponent: 1 }]);
approx("25 °C → K", convertValue(25, "°C", "K"), 298.15);
approx("298.15 K → °C", convertValue(298.15, "K", "°C"), 25);
approx("mK → K", conversionFactor("mK", "K"), 1e-3);

// ── Pseudo-dimensions ─────────────────────────────────────────────────────────
check("AU tagged", signatureOf("AU").dims.absorbance === 1);
check("a.u. tagged", signatureOf("a.u.").dims.absorbance === 1);
check("RFU tagged", signatureOf("RFU").dims.fluorescence === 1);
check("%T tagged", signatureOf("%T").dims.transmittance === 1 && signatureOf("%T").factor === 0.01);
throws("AU ↔ RFU incompatible", () => conversionFactor("AU", "RFU"));
approx("mAU → AU", conversionFactor("mAU", "AU"), 1e-3);
check("AU via definition name only", signatureOf({ name: "AU", base_units: [{ kind: "dimensionless", exponent: 1 }] }).dims.absorbance === 1);

// ── Lexical heuristics ────────────────────────────────────────────────────────
const ML = parseUnit("ML");
check("ML parses strictly as megalitre", ML.ok && ML.base_units[0].scale === 6);
check("ML warns about mL", ML.warnings.some((w) => /millilitre|mL/.test(w)));
const MOL = parseUnit("MOL");
check("MOL case-folds to mol with warning", MOL.ok && MOL.base_units[0].kind === "mole" && MOL.warnings.length > 0);
check("sec accepted", parseUnit("sec").ok);
check("liters accepted", parseUnit("liters").ok);
check("unknown unit rejected", !parseUnit("foobar").ok);
check("empty rejected", !parseUnit("").ok);
check("zero exponent rejected", !parseUnit("s^0").ok);
check("negative numeric rejected", !parseUnit("-2 L").ok);
eq("Mg strict is megagram", bu("Mg"), [{ kind: "gram", exponent: 1, scale: 6 }]);
eq("mg strict is milligram", bu("mg"), [{ kind: "gram", exponent: 1, scale: -3 }]);
eq("cd is candela not centi-day", bu("cd"), [{ kind: "candela", exponent: 1 }]);
eq("Pa is pascal", bu("Pa"), [{ kind: "pascal", exponent: 1 }]);
eq("dm is decimetre", bu("dm"), [{ kind: "metre", exponent: 1, scale: -1 }]);
eq("d is day", bu("d"), [{ kind: "second", exponent: 1, multiplier: 86400 }]);
eq("hL is hectolitre", bu("hL"), [{ kind: "litre", exponent: 1, scale: 2 }]);
eq("mmHg", bu("mmHg"), [{ kind: "pascal", exponent: 1, multiplier: 133.322368 }]);
check("kkg rejected (kilogram takes no prefix)", !parseUnit("kkg").ok);

// ── Formatting round-trips ────────────────────────────────────────────────────
eq("format symbol mM", formatBaseUnits(mM), "mmol/L");
eq("format compact mM", formatBaseUnits(mM, { style: "compact" }), "mM");
eq("format pyenzyme mM", formatBaseUnits(mM, { style: "pyenzyme" }), "mmol / l");
eq("format pyenzyme-v1 mM", formatBaseUnits(mM, { style: "pyenzyme-v1" }), "mmole / l");
eq("format words GB", formatBaseUnits(mM, { style: "words" }), "millimole per litre");
eq("format words US", formatBaseUnits(mM, { style: "words", locale: "en-US" }), "millimole per liter");
eq("format 1/s symbol", formatUnit("1/s"), "s⁻¹");
eq("format 1/s pyenzyme", formatUnit("1/s", { style: "pyenzyme" }), "1 / s");
eq("format min", formatUnit("min"), "min");
eq("format U/mg", formatUnit("U/mg"), "µmol/(min·mg)");
eq("format °C", formatUnit("celsius"), "°C");
eq("format %", formatUnit("percent"), "%");
eq("format kDa", formatUnit("kDa"), "kg/mol");
eq("format mL", formatUnit("millilitre"), "mL");
eq("format cm³", formatUnit("cm3"), "cm³");
eq("format words µg/(mL·min)", formatUnit("µg/(mL·min)", { style: "words" }), "microgram per millilitre per minute");
for (const t of ["mmol/L", "µg/(mL·min)", "s⁻¹", "kg/mol", "mL", "cm³", "%", "K", "°C", "mM²/s"]) {
    const once = formatUnit(t);
    eq(`format is a fixed point for "${t}"`, formatUnit(once), once);
    approx(`round trip factor "${t}"`, siFactor(once), siFactor(t));
}

// ── SI labels ─────────────────────────────────────────────────────────────────
eq("siLabel mM", siLabel("mM"), "mol/m³");
eq("siLabel mg/mL", siLabel("mg/mL"), "kg/m³");
eq("siLabel min", siLabel("min"), "s");
eq("siLabel AU", siLabel("AU"), "AU");
approx("siFactor mM = 1 mol/m³", siFactor("mM"), 1);
approx("siFactor mg/mL = 1 kg/m³", siFactor("mg/mL"), 1);

// ── Conversions with molecular weight ─────────────────────────────────────────
approx("1 M → g/L (MW 180)", convertValue(1, "M", "g/L", { molecularWeight: 180 }), 180);
approx("180 g/L → mM (MW 180)", convertValue(180, "g/L", "mM", { molecularWeight: 180 }), 1000);
approx("1 mg/mL → µM (MW 50000)", convertValue(1, "mg/mL", "µM", { molecularWeight: 50000 }), 20);
throws("g/L → mM without MW throws", () => convertValue(1, "g/L", "mM"));
throws("mM → s throws", () => convertValue(1, "mM", "s"));
approx("1 mM → µM", convertValue(1, "mM", "µM"), 1000);
approx("1 mg/mL → g/L", convertValue(1, "mg/mL", "g/L"), 1);
approx("1 mmol/L → mol/mL", convertValue(1, "mmol/L", "mol/mL"), 1e-6);

// ── Validation of definitions ─────────────────────────────────────────────────
eq("valid match", validateUnitDefinition({ name: "mM", base_units: mM }).nameStatus, "match");
eq("match across spellings", validateUnitDefinition({ name: "millimoles per liter", base_units: mM }).nameStatus, "match");
const sm = validateUnitDefinition({ name: "mM", base_units: [{ kind: "mole", exponent: 1 }, { kind: "litre", exponent: -1 }] });
eq("scale mismatch", sm.nameStatus, "scale-mismatch");
approx("scale mismatch ratio", sm.factorRatio!, 1e-3);
check("scale mismatch message", sm.errors[0].includes("10^-3"));
eq("dimension mismatch", validateUnitDefinition({ name: "mM", base_units: [{ kind: "second", exponent: -1 }] }).nameStatus, "dimension-mismatch");
eq("unparsed name is a warning not an error", validateUnitDefinition({ name: "foo", base_units: mM }).valid, true);
eq("missing name suggests one", validateUnitDefinition({ base_units: mM }).suggestedName, "mM");
eq("no base units but parsable name offers them", validateUnitDefinition({ name: "µg/mL" }).baseUnitsFromName, [{ kind: "gram", exponent: 1, scale: -6 }, { kind: "litre", exponent: -1, scale: -3 }]);
check("zero exponent invalid", !validateUnitDefinition({ name: "s", base_units: [{ kind: "second", exponent: 0 }] }).valid);
check("unknown kind invalid", !validateUnitDefinition({ base_units: [{ kind: "furlong", exponent: 1 }] }).valid);
check("kg with scale warns", validateUnitDefinition({ base_units: [{ kind: "kilogram", exponent: 1, scale: -3 }] }).warnings.length > 0);
eq("reconcile fills base units", reconcileUnitDefinition({ name: "mg/mL" }).base_units, [{ kind: "gram", exponent: 1, scale: -3 }, { kind: "litre", exponent: -1, scale: -3 }]);
eq("reconcile fills name", reconcileUnitDefinition({ base_units: mM }).name, "mM");
eq("unitFromString keeps text", unitFromString("mmole / l"), { name: "mmole / l", base_units: mM });
eq("unitFromString unknown keeps name only", unitFromString("widgets"), { name: "widgets" });

// ── Data type ⇄ unit conventions ─────────────────────────────────────────────
eq("class mM", classifySignature(signatureOf("mM")), "amount-concentration");
eq("class mg/mL", classifySignature(signatureOf("mg/mL")), "mass-concentration");
eq("class AU", classifySignature(signatureOf("AU")), "absorbance");
eq("class RFU", classifySignature(signatureOf("RFU")), "fluorescence");
eq("class AU·s", classifySignature(signatureOf("AU*s")), "signal-time");
eq("class %", classifySignature(signatureOf("%")), "dimensionless");
eq("class 1/s", classifySignature(signatureOf("1/s")), "rate");
eq("class µmol", classifySignature(signatureOf("µmol")), "amount");
eq("class mL", classifySignature(signatureOf("mL")), "volume");
eq("concentration in mM ok", checkDataTypeUnit("concentration", "mM").status, "ok");
eq("concentration in mg/mL ok (with MW note)", checkDataTypeUnit("concentration", "mg/mL").status, "ok");
check("mass concentration carries MW note", checkDataTypeUnit("concentration", "mg/mL").guidance.some((g) => /molecular weight/.test(g)));
eq("concentration in AU warns", checkDataTypeUnit("concentration", "AU").status, "warning");
check("AU→concentration guides Beer–Lambert and standard curve", (() => { const g = checkDataTypeUnit("concentration", "AU").guidance.join(" "); return /Beer–Lambert/.test(g) && /Standard curve/.test(g) && /Convert tool/.test(g); })());
check("RFU→concentration guides standard curve (gain)", /gain/.test(checkDataTypeUnit("concentration", "RFU").guidance.join(" ")));
check("%T→concentration guides −log10", /log₁₀/.test(checkDataTypeUnit("concentration", "%T").guidance.join(" ")));
eq("absorbance in mM warns", checkDataTypeUnit("absorbance", "mM").status, "warning");
check("absorbance in mM suggests type change", /set the data type to concentration/i.test(checkDataTypeUnit("absorbance", "mM").guidance[0]));
eq("absorbance in AU ok", checkDataTypeUnit("absorbance", "AU").status, "ok");
eq("absorbance in dimensionless ok", checkDataTypeUnit("absorbance", { base_units: [{ kind: "dimensionless", exponent: 1 }] }).status, "ok");
eq("absorbance in RFU warns", checkDataTypeUnit("absorbance", "RFU").status, "warning");
eq("fluorescence in RFU ok", checkDataTypeUnit("fluorescence", "RFU").status, "ok");
eq("amount in µmol ok", checkDataTypeUnit("amount", "µmol").status, "ok");
eq("amount in mM warns", checkDataTypeUnit("amount", "mM").status, "warning");
check("amount in mM guides n = c × V", /n = c × V/.test(checkDataTypeUnit("amount", "mM").guidance[0]));
eq("conversion in % ok", checkDataTypeUnit("conversion", "%").status, "ok");
eq("conversion in mM warns", checkDataTypeUnit("conversion", "mM").status, "warning");
check("conversion guides (c₀ − c)/c₀", /c₀ − c/.test(checkDataTypeUnit("conversion", "mM").guidance[0]));
eq("yield in dimensionless ok", checkDataTypeUnit("yield", "dimensionless").status, "ok");
eq("turnover in 1/s ok", checkDataTypeUnit("turnover", "s-1").status, "ok");
eq("turnover in min-1 ok", checkDataTypeUnit("turnover", "min-1").status, "ok");
eq("turnover in mM warns", checkDataTypeUnit("turnover", "mM").status, "warning");
eq("peakarea in AU·s ok", checkDataTypeUnit("peakarea", "AU*s").status, "ok");
eq("peakarea in mM warns", checkDataTypeUnit("peakarea", "mM").status, "warning");
eq("legacy 'conc' normalised", checkDataTypeUnit("conc", "mM").status, "ok");
eq("legacy 'abs' normalised", checkDataTypeUnit("abs", "AU").status, "ok");
eq("unknown unit → unknown", checkDataTypeUnit("concentration", "widgets").status, "unknown");
eq("missing unit → missing", checkDataTypeUnit("concentration", "").status, "missing");
eq("missing type → missing", checkDataTypeUnit(undefined, "mM").status, "missing");
eq("unit definition object accepted", checkDataTypeUnit("concentration", { name: "mmol / l" }).status, "ok");
eq("unit definition with base units, no name", checkDataTypeUnit("concentration", { base_units: [{ kind: "mole", exponent: 1, scale: -3 }, { kind: "litre", exponent: -1 }] }).status, "ok");

// ── Picker suggestions ───────────────────────────────────────────────────────
for (const [cls, list] of Object.entries(UNIT_SUGGESTIONS)) {
    for (const u of list ?? []) {
        check(`suggestion "${u}" parses`, parseUnit(u).ok, JSON.stringify(parseUnit(u).errors));
        eq(`suggestion "${u}" is ${cls}`, classifySignature(signatureOf(u)), cls);
    }
}
check("mM suggests µM", suggestUnits("mM").compatible.includes("µM"));
check("mM offers mg/mL via MW", suggestUnits("mM").withMolecularWeight.includes("mg/mL"));
check("AU suggests no concentrations", !suggestUnits("AU").compatible.includes("mM"));
check("unreadable reference suggests everything", suggestUnits("widgets").compatible.length > 20);
check("describeUnitInput ok", describeUnitInput("mmol/L").ok && describeUnitInput("mmol/L").dimensions === "mol/m³");
check("describeUnitInput error", !describeUnitInput("furlongs").ok);

// ── Beer–Lambert unit algebra ─────────────────────────────────────────────────
// NADH: ε340 = 6220 M⁻¹cm⁻¹, ℓ = 1 cm, A = 0.622 → 100 µM.
{
    const s = beerLambertScaling({ direction: "absorbanceToConcentration", epsilon: 6220, epsilonUnit: "M-1 cm-1", pathLength: 1, pathLengthUnit: "cm", targetUnit: "µM" });
    approx("A→c µM", 0.622 * s.factor, 100);
    approx("A→c via normalised ε and ℓ(cm)", 0.622 / (s.normalizedEpsilon * s.pathLengthCm), 100);
    const mmEps = beerLambertScaling({ direction: "absorbanceToConcentration", epsilon: 6.22, epsilonUnit: "mM-1 cm-1", pathLength: 10, pathLengthUnit: "mm", targetUnit: "mM" });
    approx("A→c mM⁻¹cm⁻¹ with ℓ in mm", 0.622 * mmEps.factor, 0.1);
    const mass = beerLambertScaling({ direction: "absorbanceToConcentration", epsilon: 1, epsilonUnit: "L g-1 cm-1", pathLength: 1, pathLengthUnit: "cm", targetUnit: "mg/mL" });
    approx("A280 mass ε → mg/mL", 1 * mass.factor, 1);
    const back = beerLambertScaling({ direction: "concentrationToAbsorbance", epsilon: 6220, epsilonUnit: "M-1 cm-1", pathLength: 1, pathLengthUnit: "cm", seriesUnit: "µM" });
    approx("c→A µM", 100 * back.factor, 0.622);
    approx("c→A via normalised ε", 100 * back.normalizedEpsilon * back.pathLengthCm, 0.622);
    throws("ε in wrong dimension throws", () => beerLambertScaling({ direction: "absorbanceToConcentration", epsilon: 1, epsilonUnit: "cm", pathLength: 1, pathLengthUnit: "cm", targetUnit: "M" }));
    throws("ℓ not a length throws", () => beerLambertScaling({ direction: "absorbanceToConcentration", epsilon: 1, epsilonUnit: "M-1 cm-1", pathLength: 1, pathLengthUnit: "s", targetUnit: "M" }));
    throws("molar ε to mass target without MW throws", () => beerLambertScaling({ direction: "absorbanceToConcentration", epsilon: 1, epsilonUnit: "M-1 cm-1", pathLength: 1, pathLengthUnit: "cm", targetUnit: "mg/mL" }));
}

// ── Number formatting ────────────────────────────────────────────────────────
eq("fmt tiny", formatNumber(1.23456e-6), "1.235×10⁻⁶");
eq("fmt tiny compact", formatNumber(0.000123, { notation: "compact" }), "1.23e-4");
eq("fmt small fixed", formatNumber(0.012345), "0.01235");
eq("fmt mid", formatNumber(12345.678), "12350");
eq("fmt large", formatNumber(123456), "1.235×10⁵");
eq("fmt zero", formatNumber(0), "0");
eq("fmt NaN", formatNumber(Number.NaN), "—");
eq("fmt carry into large", formatNumber(99999.9), "1×10⁵");
eq("tick 0.25 spacing", formatTick(1.25, 0.25), "1.25");
eq("tick tiny spacing distinct", [formatTick(1.2e-5, 2.5e-7), formatTick(1.225e-5, 2.5e-7)], ["1.200e-5", "1.225e-5"]);
eq("tick zero", formatTick(1e-22, 1e-6), "0");
eq("tick large", formatTick(1.2e7, 1e6), "1.2e7");

console.log(`${pass} passed, ${fail} failed`);
if (fail) { console.log("FAILURES:\n  " + failures.join("\n  ")); process.exit(1); }
