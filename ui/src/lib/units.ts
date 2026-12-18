// src/lib/units.ts
//
// One rigorous home for everything "unit" in the frontend:
//
//   • the SI prefix ladder (quecto … quetta, including yotta … atto),
//   • every EnzymeML v2 `UnitType` kind with its symbol(s), British and
//     American spellings, plurals and its SI dimension vector,
//   • the derived laboratory units that are not kinds of their own (molar,
//     minute, hour, dalton, enzyme unit, bar, %, ppm, AU, RFU, …),
//   • a parser that turns a display string such as "mmol/L", "millilitre",
//     "litre.10^-3", "µg mL⁻¹ min⁻¹" or "per second" into EnzymeML base units,
//   • formatters that go the other way in several conventions,
//   • dimensional signatures, compatibility checks and value conversion
//     (including amount ⇄ mass via a molecular weight and °C ⇄ K offsets),
//   • validation of a UnitDefinition's display name against its base units.
//
// It is dependency-free and uses only erased `import type`s, so the same file
// runs under `node --experimental-strip-types` (see scripts/units-check.mts).
//
// EnzymeML semantics recap — a base unit contributes
//     (multiplier · 10^scale · kind) ^ exponent
// so "mM²" is { mole, exponent 2, scale -3 }: the scale is applied *before*
// the exponent. Every routine below respects that.

import type { BaseUnit, UnitDefinition, UnitType } from "@/types/enzymeml";

// ─── Dimensions ──────────────────────────────────────────────────────────────

/** The seven SI base dimensions plus pseudo-dimensions that must never be
 *  silently inter-converted (an absorbance is not a fluorescence). */
export type DimensionKey =
    | "length"
    | "mass"
    | "time"
    | "current"
    | "temperature"
    | "amount"
    | "luminosity"
    | "item"
    | "absorbance"
    | "fluorescence"
    | "transmittance";

export type Dimensions = Partial<Record<DimensionKey, number>>;

const SI_DIMENSION_ORDER: readonly DimensionKey[] = [
    "amount",
    "mass",
    "length",
    "time",
    "current",
    "temperature",
    "luminosity",
    "item",
    "absorbance",
    "fluorescence",
    "transmittance",
];

const SI_DIMENSION_SYMBOL: Record<DimensionKey, string> = {
    length: "m",
    mass: "kg",
    time: "s",
    current: "A",
    temperature: "K",
    amount: "mol",
    luminosity: "cd",
    item: "item",
    absorbance: "AU",
    fluorescence: "RFU",
    transmittance: "%T",
};

// ─── SI prefixes ─────────────────────────────────────────────────────────────

export interface SiPrefix {
    name: string;
    symbol: string;
    exponent: number;
    /** Accepted alternative spellings (words) and symbols. */
    aliases: readonly string[];
}

export const SI_PREFIXES: readonly SiPrefix[] = [
    { name: "quetta", symbol: "Q", exponent: 30, aliases: [] },
    { name: "ronna", symbol: "R", exponent: 27, aliases: [] },
    { name: "yotta", symbol: "Y", exponent: 24, aliases: [] },
    { name: "zetta", symbol: "Z", exponent: 21, aliases: [] },
    { name: "exa", symbol: "E", exponent: 18, aliases: [] },
    { name: "peta", symbol: "P", exponent: 15, aliases: [] },
    { name: "tera", symbol: "T", exponent: 12, aliases: [] },
    { name: "giga", symbol: "G", exponent: 9, aliases: [] },
    { name: "mega", symbol: "M", exponent: 6, aliases: [] },
    { name: "kilo", symbol: "k", exponent: 3, aliases: [] },
    { name: "hecto", symbol: "h", exponent: 2, aliases: [] },
    { name: "deca", symbol: "da", exponent: 1, aliases: ["deka", "dk"] },
    { name: "deci", symbol: "d", exponent: -1, aliases: [] },
    { name: "centi", symbol: "c", exponent: -2, aliases: [] },
    { name: "milli", symbol: "m", exponent: -3, aliases: [] },
    // µ (U+00B5 micro sign) is canonical; μ (U+03BC Greek mu) is folded to it
    // during normalisation. "u" is the ASCII stand-in, "mc" the pharmacy one.
    { name: "micro", symbol: "µ", exponent: -6, aliases: ["u", "mc"] },
    { name: "nano", symbol: "n", exponent: -9, aliases: [] },
    { name: "pico", symbol: "p", exponent: -12, aliases: [] },
    { name: "femto", symbol: "f", exponent: -15, aliases: [] },
    { name: "atto", symbol: "a", exponent: -18, aliases: [] },
    { name: "zepto", symbol: "z", exponent: -21, aliases: [] },
    { name: "yocto", symbol: "y", exponent: -24, aliases: [] },
    { name: "ronto", symbol: "r", exponent: -27, aliases: [] },
    { name: "quecto", symbol: "q", exponent: -30, aliases: [] },
];

const PREFIX_BY_EXPONENT = new Map<number, SiPrefix>(
    SI_PREFIXES.map((p) => [p.exponent, p]),
);

/** Word prefixes (case-insensitive), longest first so "deca" beats "deci"
 *  … and both beat nothing. */
const PREFIX_WORDS: readonly { word: string; prefix: SiPrefix }[] = SI_PREFIXES.flatMap(
    (p) => [{ word: p.name, prefix: p }, ...p.aliases.filter((a) => a.length > 2).map((a) => ({ word: a, prefix: p }))],
).sort((a, b) => b.word.length - a.word.length);

/** Symbol prefixes (case-sensitive), longest first so "da" beats "d". */
const PREFIX_SYMBOLS: readonly { symbol: string; prefix: SiPrefix }[] = SI_PREFIXES.flatMap(
    (p) => [{ symbol: p.symbol, prefix: p }, ...p.aliases.filter((a) => a.length <= 2).map((a) => ({ symbol: a, prefix: p }))],
).sort((a, b) => b.symbol.length - a.symbol.length);

// ─── Unit kinds (EnzymeML `UnitType`) ────────────────────────────────────────

export interface UnitKindSpec {
    kind: UnitType;
    /** Preferred symbol for output. */
    symbol: string;
    /** All accepted symbols (case-sensitive match). */
    symbols: readonly string[];
    /** All accepted words (case-insensitive). British and American spellings
     *  and plurals are listed explicitly rather than derived, so that a
     *  lookup never accepts a word that is not really in use. */
    names: readonly string[];
    dims: Dimensions;
    /** Factor to the coherent SI unit of the same dimensions. */
    siFactor: number;
    /** Additive offset to the coherent SI unit (only °C → K). */
    offset?: number;
    /** Whether an SI prefix may be attached (kg and NA may not). */
    prefixable: boolean;
    /** Names in British / American English for the `words` formatter. */
    word: { gb: string; us: string };
}

const K: Record<UnitType, UnitKindSpec> = {
    ampere: { kind: "ampere", symbol: "A", symbols: ["A"], names: ["ampere", "amperes", "amp", "amps"], dims: { current: 1 }, siFactor: 1, prefixable: true, word: { gb: "ampere", us: "ampere" } },
    avogadro: { kind: "avogadro", symbol: "NA", symbols: ["NA", "N_A"], names: ["avogadro", "avogadros", "avogadro number", "avogadro constant"], dims: { amount: -1 }, siFactor: 6.02214076e23, prefixable: false, word: { gb: "avogadro", us: "avogadro" } },
    becquerel: { kind: "becquerel", symbol: "Bq", symbols: ["Bq"], names: ["becquerel", "becquerels"], dims: { time: -1 }, siFactor: 1, prefixable: true, word: { gb: "becquerel", us: "becquerel" } },
    candela: { kind: "candela", symbol: "cd", symbols: ["cd"], names: ["candela", "candelas"], dims: { luminosity: 1 }, siFactor: 1, prefixable: true, word: { gb: "candela", us: "candela" } },
    celsius: { kind: "celsius", symbol: "°C", symbols: ["°C", "degC", "℃", "C"], names: ["celsius", "centigrade", "degree celsius", "degrees celsius", "deg celsius"], dims: { temperature: 1 }, siFactor: 1, offset: 273.15, prefixable: false, word: { gb: "degree Celsius", us: "degree Celsius" } },
    coulomb: { kind: "coulomb", symbol: "C", symbols: ["C"], names: ["coulomb", "coulombs"], dims: { current: 1, time: 1 }, siFactor: 1, prefixable: true, word: { gb: "coulomb", us: "coulomb" } },
    dimensionless: { kind: "dimensionless", symbol: "", symbols: [], names: ["dimensionless", "unitless", "none", "no unit", "ratio"], dims: {}, siFactor: 1, prefixable: false, word: { gb: "dimensionless", us: "dimensionless" } },
    farad: { kind: "farad", symbol: "F", symbols: ["F"], names: ["farad", "farads"], dims: { mass: -1, length: -2, time: 4, current: 2 }, siFactor: 1, prefixable: true, word: { gb: "farad", us: "farad" } },
    gram: { kind: "gram", symbol: "g", symbols: ["g"], names: ["gram", "grams", "gramme", "grammes"], dims: { mass: 1 }, siFactor: 1e-3, prefixable: true, word: { gb: "gram", us: "gram" } },
    gray: { kind: "gray", symbol: "Gy", symbols: ["Gy"], names: ["gray", "grays"], dims: { length: 2, time: -2 }, siFactor: 1, prefixable: true, word: { gb: "gray", us: "gray" } },
    henry: { kind: "henry", symbol: "H", symbols: ["H"], names: ["henry", "henries", "henrys"], dims: { mass: 1, length: 2, time: -2, current: -2 }, siFactor: 1, prefixable: true, word: { gb: "henry", us: "henry" } },
    hertz: { kind: "hertz", symbol: "Hz", symbols: ["Hz"], names: ["hertz"], dims: { time: -1 }, siFactor: 1, prefixable: true, word: { gb: "hertz", us: "hertz" } },
    item: { kind: "item", symbol: "item", symbols: ["item", "items"], names: ["item", "items", "count", "counts", "entity", "entities"], dims: { item: 1 }, siFactor: 1, prefixable: false, word: { gb: "item", us: "item" } },
    joule: { kind: "joule", symbol: "J", symbols: ["J"], names: ["joule", "joules"], dims: { mass: 1, length: 2, time: -2 }, siFactor: 1, prefixable: true, word: { gb: "joule", us: "joule" } },
    katal: { kind: "katal", symbol: "kat", symbols: ["kat"], names: ["katal", "katals"], dims: { amount: 1, time: -1 }, siFactor: 1, prefixable: true, word: { gb: "katal", us: "katal" } },
    kelvin: { kind: "kelvin", symbol: "K", symbols: ["K", "degK"], names: ["kelvin", "kelvins", "degree kelvin", "degrees kelvin"], dims: { temperature: 1 }, siFactor: 1, prefixable: true, word: { gb: "kelvin", us: "kelvin" } },
    kilogram: { kind: "kilogram", symbol: "kg", symbols: ["kg"], names: ["kilogram", "kilograms", "kilogramme", "kilogrammes"], dims: { mass: 1 }, siFactor: 1, prefixable: false, word: { gb: "kilogram", us: "kilogram" } },
    litre: { kind: "litre", symbol: "L", symbols: ["L", "l"], names: ["litre", "litres", "liter", "liters"], dims: { length: 3 }, siFactor: 1e-3, prefixable: true, word: { gb: "litre", us: "liter" } },
    lumen: { kind: "lumen", symbol: "lm", symbols: ["lm"], names: ["lumen", "lumens"], dims: { luminosity: 1 }, siFactor: 1, prefixable: true, word: { gb: "lumen", us: "lumen" } },
    lux: { kind: "lux", symbol: "lx", symbols: ["lx"], names: ["lux"], dims: { luminosity: 1, length: -2 }, siFactor: 1, prefixable: true, word: { gb: "lux", us: "lux" } },
    metre: { kind: "metre", symbol: "m", symbols: ["m"], names: ["metre", "metres", "meter", "meters"], dims: { length: 1 }, siFactor: 1, prefixable: true, word: { gb: "metre", us: "meter" } },
    mole: { kind: "mole", symbol: "mol", symbols: ["mol"], names: ["mole", "moles"], dims: { amount: 1 }, siFactor: 1, prefixable: true, word: { gb: "mole", us: "mole" } },
    newton: { kind: "newton", symbol: "N", symbols: ["N"], names: ["newton", "newtons"], dims: { mass: 1, length: 1, time: -2 }, siFactor: 1, prefixable: true, word: { gb: "newton", us: "newton" } },
    ohm: { kind: "ohm", symbol: "Ω", symbols: ["Ω", "ohm"], names: ["ohm", "ohms"], dims: { mass: 1, length: 2, time: -3, current: -2 }, siFactor: 1, prefixable: true, word: { gb: "ohm", us: "ohm" } },
    pascal: { kind: "pascal", symbol: "Pa", symbols: ["Pa"], names: ["pascal", "pascals"], dims: { mass: 1, length: -1, time: -2 }, siFactor: 1, prefixable: true, word: { gb: "pascal", us: "pascal" } },
    radian: { kind: "radian", symbol: "rad", symbols: ["rad"], names: ["radian", "radians"], dims: {}, siFactor: 1, prefixable: true, word: { gb: "radian", us: "radian" } },
    second: { kind: "second", symbol: "s", symbols: ["s", "sec", "secs"], names: ["second", "seconds"], dims: { time: 1 }, siFactor: 1, prefixable: true, word: { gb: "second", us: "second" } },
    siemens: { kind: "siemens", symbol: "S", symbols: ["S"], names: ["siemens", "mho", "mhos"], dims: { mass: -1, length: -2, time: 3, current: 2 }, siFactor: 1, prefixable: true, word: { gb: "siemens", us: "siemens" } },
    sievert: { kind: "sievert", symbol: "Sv", symbols: ["Sv"], names: ["sievert", "sieverts"], dims: { length: 2, time: -2 }, siFactor: 1, prefixable: true, word: { gb: "sievert", us: "sievert" } },
    steradian: { kind: "steradian", symbol: "sr", symbols: ["sr"], names: ["steradian", "steradians"], dims: {}, siFactor: 1, prefixable: true, word: { gb: "steradian", us: "steradian" } },
    tesla: { kind: "tesla", symbol: "T", symbols: ["T"], names: ["tesla", "teslas"], dims: { mass: 1, time: -2, current: -1 }, siFactor: 1, prefixable: true, word: { gb: "tesla", us: "tesla" } },
    volt: { kind: "volt", symbol: "V", symbols: ["V"], names: ["volt", "volts"], dims: { mass: 1, length: 2, time: -3, current: -1 }, siFactor: 1, prefixable: true, word: { gb: "volt", us: "volt" } },
    watt: { kind: "watt", symbol: "W", symbols: ["W"], names: ["watt", "watts"], dims: { mass: 1, length: 2, time: -3 }, siFactor: 1, prefixable: true, word: { gb: "watt", us: "watt" } },
    weber: { kind: "weber", symbol: "Wb", symbols: ["Wb"], names: ["weber", "webers"], dims: { mass: 1, length: 2, time: -2, current: -1 }, siFactor: 1, prefixable: true, word: { gb: "weber", us: "weber" } },
};

export const UNIT_KINDS: Readonly<Record<UnitType, UnitKindSpec>> = K;
export const UNIT_KIND_LIST: readonly UnitType[] = Object.keys(K) as UnitType[];

export function isUnitType(kind: string): kind is UnitType {
    return Object.prototype.hasOwnProperty.call(K, kind);
}

// ─── Derived units (not EnzymeML kinds; expand to base units) ────────────────

export interface DerivedUnitSpec {
    /** Case-sensitive symbols. */
    symbols: readonly string[];
    /** Case-insensitive words, incl. plurals / spellings. */
    names: readonly string[];
    /** Expansion. A prefix (if allowed) is applied to `base_units[prefixTarget]`. */
    base_units: readonly BaseUnit[];
    prefixable: boolean;
    prefixTarget?: number;
    /** Pseudo-dimension the unit carries (AU, RFU, %T). */
    tag?: DimensionKey;
    word: { gb: string; us: string };
}

const D: readonly DerivedUnitSpec[] = [
    { symbols: ["M"], names: ["molar"], base_units: [{ kind: "mole", exponent: 1 }, { kind: "litre", exponent: -1 }], prefixable: true, prefixTarget: 0, word: { gb: "molar", us: "molar" } },
    { symbols: ["min", "mins"], names: ["minute", "minutes"], base_units: [{ kind: "second", exponent: 1, multiplier: 60 }], prefixable: false, word: { gb: "minute", us: "minute" } },
    { symbols: ["h", "hr", "hrs"], names: ["hour", "hours"], base_units: [{ kind: "second", exponent: 1, multiplier: 3600 }], prefixable: false, word: { gb: "hour", us: "hour" } },
    { symbols: ["d"], names: ["day", "days"], base_units: [{ kind: "second", exponent: 1, multiplier: 86400 }], prefixable: false, word: { gb: "day", us: "day" } },
    { symbols: ["Da"], names: ["dalton", "daltons"], base_units: [{ kind: "gram", exponent: 1 }, { kind: "mole", exponent: -1 }], prefixable: true, prefixTarget: 0, word: { gb: "dalton", us: "dalton" } },
    // Enzyme unit: 1 U = 1 µmol/min.
    { symbols: ["U", "IU"], names: ["enzyme unit", "enzyme units", "international unit", "international units"], base_units: [{ kind: "mole", exponent: 1, scale: -6 }, { kind: "second", exponent: -1, multiplier: 60 }], prefixable: true, prefixTarget: 0, word: { gb: "enzyme unit", us: "enzyme unit" } },
    { symbols: ["bar"], names: ["bar", "bars"], base_units: [{ kind: "pascal", exponent: 1, scale: 5 }], prefixable: true, prefixTarget: 0, word: { gb: "bar", us: "bar" } },
    { symbols: ["atm"], names: ["atmosphere", "atmospheres"], base_units: [{ kind: "pascal", exponent: 1, multiplier: 101325 }], prefixable: false, word: { gb: "atmosphere", us: "atmosphere" } },
    { symbols: ["Torr", "mmHg"], names: ["torr"], base_units: [{ kind: "pascal", exponent: 1, multiplier: 133.322368 }], prefixable: false, word: { gb: "torr", us: "torr" } },
    { symbols: ["cal"], names: ["calorie", "calories"], base_units: [{ kind: "joule", exponent: 1, multiplier: 4.184 }], prefixable: true, prefixTarget: 0, word: { gb: "calorie", us: "calorie" } },
    { symbols: ["t"], names: ["tonne", "tonnes", "metric ton", "metric tons"], base_units: [{ kind: "kilogram", exponent: 1, scale: 3 }], prefixable: false, word: { gb: "tonne", us: "metric ton" } },
    { symbols: ["Å"], names: ["angstrom", "angstroms", "ångström", "ångströms"], base_units: [{ kind: "metre", exponent: 1, scale: -10 }], prefixable: false, word: { gb: "ångström", us: "angstrom" } },
    { symbols: ["cc"], names: ["cubic centimetre", "cubic centimeter", "cubic centimetres", "cubic centimeters"], base_units: [{ kind: "metre", exponent: 3, scale: -2 }], prefixable: false, word: { gb: "cubic centimetre", us: "cubic centimeter" } },
    { symbols: ["rpm"], names: ["revolutions per minute"], base_units: [{ kind: "second", exponent: -1, multiplier: 60 }], prefixable: false, word: { gb: "revolutions per minute", us: "revolutions per minute" } },
    { symbols: ["%"], names: ["percent", "per cent", "percentage"], base_units: [{ kind: "dimensionless", exponent: 1, scale: -2 }], prefixable: false, word: { gb: "percent", us: "percent" } },
    // Mass/volume percent: 1 % (w/v) = 1 g per 100 mL = 10 g/L. Volume percent is a plain ratio.
    { symbols: ["%wv"], names: ["percent w/v", "percent weight per volume", "percent mass per volume"], base_units: [{ kind: "gram", exponent: 1, scale: 1 }, { kind: "litre", exponent: -1 }], prefixable: false, word: { gb: "percent (w/v)", us: "percent (w/v)" } },
    { symbols: ["%vv"], names: ["percent v/v", "percent volume per volume"], base_units: [{ kind: "dimensionless", exponent: 1, scale: -2 }], prefixable: false, word: { gb: "percent (v/v)", us: "percent (v/v)" } },
    { symbols: ["%ww"], names: ["percent w/w", "percent weight per weight"], base_units: [{ kind: "dimensionless", exponent: 1, scale: -2 }], prefixable: false, word: { gb: "percent (w/w)", us: "percent (w/w)" } },
    { symbols: ["‰"], names: ["permille", "per mille", "promille"], base_units: [{ kind: "dimensionless", exponent: 1, scale: -3 }], prefixable: false, word: { gb: "per mille", us: "per mille" } },
    { symbols: ["ppm"], names: ["parts per million"], base_units: [{ kind: "dimensionless", exponent: 1, scale: -6 }], prefixable: false, word: { gb: "parts per million", us: "parts per million" } },
    { symbols: ["ppb"], names: ["parts per billion"], base_units: [{ kind: "dimensionless", exponent: 1, scale: -9 }], prefixable: false, word: { gb: "parts per billion", us: "parts per billion" } },
    { symbols: ["ppt"], names: ["parts per trillion"], base_units: [{ kind: "dimensionless", exponent: 1, scale: -12 }], prefixable: false, word: { gb: "parts per trillion", us: "parts per trillion" } },
    { symbols: ["AU", "OD", "Abs", "abs"], names: ["absorbance", "absorbance unit", "absorbance units", "optical density", "arbitrary unit", "arbitrary units"], base_units: [{ kind: "dimensionless", exponent: 1 }], prefixable: true, prefixTarget: 0, tag: "absorbance", word: { gb: "absorbance unit", us: "absorbance unit" } },
    { symbols: ["RFU"], names: ["fluorescence", "relative fluorescence unit", "relative fluorescence units", "fluorescence unit", "fluorescence units"], base_units: [{ kind: "dimensionless", exponent: 1 }], prefixable: true, prefixTarget: 0, tag: "fluorescence", word: { gb: "relative fluorescence unit", us: "relative fluorescence unit" } },
    { symbols: ["%T"], names: ["transmittance", "percent transmittance"], base_units: [{ kind: "dimensionless", exponent: 1, scale: -2 }], prefixable: false, tag: "transmittance", word: { gb: "percent transmittance", us: "percent transmittance" } },
];

export const DERIVED_UNITS: readonly DerivedUnitSpec[] = D;

// ─── Lookup tables ───────────────────────────────────────────────────────────

interface Resolved {
    base_units: BaseUnit[];
    prefixable: boolean;
    prefixTarget: number;
    tag?: DimensionKey;
    /** For the "did you mean" heuristics. */
    label: string;
}

const SYMBOL_TABLE = new Map<string, Resolved>();
const NAME_TABLE = new Map<string, Resolved>();

for (const spec of Object.values(K)) {
    const r: Resolved = {
        base_units: [{ kind: spec.kind, exponent: 1 }],
        prefixable: spec.prefixable,
        prefixTarget: 0,
        label: spec.kind,
    };
    for (const s of spec.symbols) if (!SYMBOL_TABLE.has(s)) SYMBOL_TABLE.set(s, r);
    for (const n of spec.names) NAME_TABLE.set(n.toLowerCase(), r);
    NAME_TABLE.set(spec.kind.toLowerCase(), r);
}
for (const spec of D) {
    const r: Resolved = {
        base_units: spec.base_units.map((b) => ({ ...b })),
        prefixable: spec.prefixable,
        prefixTarget: spec.prefixTarget ?? 0,
        tag: spec.tag,
        label: spec.symbols[0] ?? spec.names[0],
    };
    for (const s of spec.symbols) if (!SYMBOL_TABLE.has(s)) SYMBOL_TABLE.set(s, r);
    for (const n of spec.names) if (!NAME_TABLE.has(n.toLowerCase())) NAME_TABLE.set(n.toLowerCase(), r);
}

/** Multi-word names ("degrees celsius", "parts per million"), longest first,
 *  so they can be glued into one token before the term split. */
const MULTIWORD_NAMES: readonly string[] = [...NAME_TABLE.keys()]
    .filter((n) => n.includes(" "))
    .sort((a, b) => b.length - a.length);
const PREFIX_WORD_RE = new RegExp(
    `\\b(${SI_PREFIXES.flatMap((p) => [p.name, ...p.aliases.filter((a) => a.length > 2)]).join("|")})\\s+(?=[A-Za-z])`,
    "gi",
);

/** Case-folded symbol table for the lenient fallback ("ML" → "mL" etc.). */
const SYMBOL_TABLE_CI = new Map<string, { symbol: string; resolved: Resolved }>();
for (const [sym, resolved] of SYMBOL_TABLE) {
    const key = sym.toLowerCase();
    if (!SYMBOL_TABLE_CI.has(key)) SYMBOL_TABLE_CI.set(key, { symbol: sym, resolved });
}

// ─── Parsing ─────────────────────────────────────────────────────────────────

export interface UnitParseResult {
    ok: boolean;
    /** Canonical base units (merged, ordered), when `ok`. */
    base_units: BaseUnit[];
    /** Pseudo-dimensions detected from tokens such as AU / RFU / %T. */
    tags: DimensionKey[];
    errors: string[];
    warnings: string[];
    /** The normalised text that was parsed. */
    normalized: string;
}

const SUPERSCRIPTS: Record<string, string> = {
    "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9", "⁻": "-", "⁺": "+",
};

/** Bring the many ways people write units onto one grammar. */
export function normalizeUnitText(input: string): string {
    let s = input.normalize("NFC").trim();
    s = s.replace(/\u00A0/g, " ");
    s = s.replace(/μ/g, "µ"); // Greek mu → micro sign
    s = s.replace(/ℓ/g, "L"); // script ℓ
    s = s.replace(/[−‐‑‒–]/g, "-"); // unicode minus / dashes
    s = s.replace(/℃/g, "°C");
    s = s.replace(/\bdeg(?:rees?)?\.?\s*c\b/gi, "degC");
    s = s.replace(/\bdeg(?:rees?)?\.?\s*k\b/gi, "degK");
    s = s.replace(/\ba\.\s*u\.?/gi, "AU");
    // "% (w/v)", "%w/v", "% v/v" → single tokens before the slash split.
    s = s.replace(/%\s*\(?\s*([wv])\s*\/\s*([wv])\s*\)?/gi, (_m, a: string, b: string) => `%${a.toLowerCase()}${b.toLowerCase()}`);
    s = s.replace(/[·⋅∙×•]/g, "*");
    s = s.replace(/\*\*/g, "^");
    s = s.replace(/\bper\b/gi, "/");
    s = s.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+/g, (m) => "^" + [...m].map((c) => SUPERSCRIPTS[c] ?? c).join(""));
    s = s.replace(/\s+/g, " ");
    // "degrees celsius" → "degrees_celsius", "parts per million" → one token.
    for (const name of MULTIWORD_NAMES) {
        const re = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+")}\\b`, "gi");
        s = s.replace(re, name.replace(/ /g, "_"));
    }
    // "micro litres" → "microlitres".
    s = s.replace(PREFIX_WORD_RE, "$1");
    return s;
}

interface Term {
    text: string;
    exponentSign: 1 | -1;
}

function splitTerms(text: string, sign: 1 | -1, out: Term[]): void {
    // Parentheses are grouping only; "mg/(mL*min)" and "(mg/mL)/min" both
    // flatten correctly under the "everything after a slash divides" rule.
    const flat = text.replace(/[()]/g, " ");
    // Split on '*', whitespace, and dots that are not decimal points.
    const parts = flat
        .split(/\s*\*\s*|\s+|(?<=[^\d\s])\.(?=[^\d\s])|(?<=\d)\.(?=[A-Za-zµ%°‰Ω])|(?<=[A-Za-zµ%°‰Ω])\.(?=\d)/)
        .map((p) => p.trim())
        .filter(Boolean);
    for (const p of parts) out.push({ text: p, exponentSign: sign });
}

const NUMERIC_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const POW10_RE = /^10\s*\^\s*([+-]?\d+)$/;
const UNIT_TERM_RE = /^([A-Za-zµ°%‰ΩÅ][A-Za-zµ°%‰ΩÅ_ ]*?)\s*(?:\^\s*([+-]?\d+)|(-?\d+))?$/;

interface ResolvedToken {
    resolved: Resolved;
    scaleShift: number;
    warnings: string[];
}

function stripPlural(word: string): string[] {
    const out = [word];
    if (word.endsWith("ies")) out.push(word.slice(0, -3) + "y");
    if (word.endsWith("es")) out.push(word.slice(0, -2));
    if (word.endsWith("s")) out.push(word.slice(0, -1));
    return out;
}

function lookupName(word: string): Resolved | null {
    for (const w of stripPlural(word.toLowerCase().replace(/_/g, " "))) {
        const hit = NAME_TABLE.get(w);
        if (hit) return hit;
    }
    return null;
}

/** Resolve one unit token (no exponent) into base units plus a prefix shift. */
function resolveToken(tok: string): ResolvedToken | null {
    const warnings: string[] = [];

    // 1. Exact symbol (case-sensitive): "mol", "L", "min", "M", "AU".
    const exact = SYMBOL_TABLE.get(tok);
    if (exact) return { resolved: exact, scaleShift: 0, warnings };

    // 2. Word (case-insensitive, plurals): "litre", "liters", "molar".
    const word = lookupName(tok);
    if (word) return { resolved: word, scaleShift: 0, warnings };

    // 3. Prefix word + word: "millilitre", "micro liter", "kilo dalton".
    const lower = tok.toLowerCase().replace(/[\s_-]+/g, "");
    for (const { word: pw, prefix } of PREFIX_WORDS) {
        if (!lower.startsWith(pw) || lower.length === pw.length) continue;
        const rest = lower.slice(pw.length);
        const hit = lookupName(rest);
        if (hit && hit.prefixable) return { resolved: hit, scaleShift: prefix.exponent, warnings };
    }

    // 4. Prefix symbol + word: "mmole", "µmole", "umoles" (PyEnzyme v1 style).
    for (const { symbol: ps, prefix } of PREFIX_SYMBOLS) {
        if (!tok.startsWith(ps) || tok.length - ps.length < 3) continue;
        const hit = lookupName(tok.slice(ps.length));
        if (hit && hit.prefixable) return { resolved: hit, scaleShift: prefix.exponent, warnings };
    }

    // 5. Prefix symbol + symbol (case-sensitive): "mL", "µM", "kDa", "mmol".
    const strict = resolvePrefixedSymbol(tok, false);
    if (strict) {
        // "ML", "GL", "Mg" are legal SI (mega-litre, giga-litre, mega-gram) but
        // in a laboratory context they are almost always a capitalisation
        // slip for milli-/micro-. Parse strictly, but say so.
        if (strict.scaleShift >= 6) {
            const lenient = resolvePrefixedSymbol(tok[0].toLowerCase() + tok.slice(1), false);
            if (lenient && lenient.resolved === strict.resolved && lenient.scaleShift < 0) {
                warnings.push(
                    `"${tok}" was read as ${prefixName(strict.scaleShift)}${strict.resolved.label} (×10^${strict.scaleShift}). ` +
                        `If you meant ${prefixName(lenient.scaleShift)}${strict.resolved.label}, write "${tok[0].toLowerCase() + tok.slice(1)}".`,
                );
            }
        }
        return { ...strict, warnings };
    }

    // 6. Case-folded symbol: "ML" when no strict reading exists, "MOL", "Ml".
    const ci = SYMBOL_TABLE_CI.get(tok.toLowerCase());
    if (ci) {
        warnings.push(`"${tok}" was read as "${ci.symbol}" (symbols are case-sensitive).`);
        return { resolved: ci.resolved, scaleShift: 0, warnings };
    }

    // 7. Case-folded prefix + symbol.
    const loose = resolvePrefixedSymbol(tok, true);
    if (loose) {
        warnings.push(`"${tok}" was read as ${prefixName(loose.scaleShift)}${loose.resolved.label} (symbols are case-sensitive).`);
        return { ...loose, warnings };
    }

    return null;
}

function prefixName(exponent: number): string {
    return PREFIX_BY_EXPONENT.get(exponent)?.name ?? `10^${exponent} `;
}

function resolvePrefixedSymbol(tok: string, caseInsensitive: boolean): { resolved: Resolved; scaleShift: number } | null {
    const candidates: { resolved: Resolved; scaleShift: number; unitLen: number }[] = [];
    for (const { symbol: ps, prefix } of PREFIX_SYMBOLS) {
        const matches = caseInsensitive
            ? tok.toLowerCase().startsWith(ps.toLowerCase())
            : tok.startsWith(ps);
        if (!matches || tok.length === ps.length) continue;
        const rest = tok.slice(ps.length);
        let hit: Resolved | undefined;
        if (caseInsensitive) hit = SYMBOL_TABLE_CI.get(rest.toLowerCase())?.resolved;
        else hit = SYMBOL_TABLE.get(rest);
        if (hit && hit.prefixable) candidates.push({ resolved: hit, scaleShift: prefix.exponent, unitLen: rest.length });
    }
    if (candidates.length === 0) return null;
    // Longest unit symbol wins ("mmol" → milli+mol rather than nothing).
    candidates.sort((a, b) => b.unitLen - a.unitLen);
    return { resolved: candidates[0].resolved, scaleShift: candidates[0].scaleShift };
}

function isNearlyInteger(x: number, eps = 1e-9): boolean {
    return Math.abs(x - Math.round(x)) < eps;
}

/**
 * Merge base units of the same kind, keeping EnzymeML semantics exact:
 * (m1·10^s1)^e1 · (m2·10^s2)^e2 = (m·10^s)^(e1+e2). A pure numeric leftover
 * (e.g. "mL/L" = 10⁻³) is returned separately so the caller can place it.
 */
export function mergeBaseUnits(units: readonly BaseUnit[]): { base_units: BaseUnit[]; leftoverLog10: number } {
    const order: UnitType[] = [];
    const acc = new Map<UnitType, { exponent: number; log10: number; first: BaseUnit; count: number }>();
    for (const bu of units) {
        const kind = bu.kind as UnitType;
        const e = bu.exponent ?? 1;
        const mult = bu.multiplier ?? 1;
        const scale = bu.scale ?? 0;
        const log10 = e * (Math.log10(mult) + scale);
        const cur = acc.get(kind);
        if (cur) {
            cur.exponent += e;
            cur.log10 += log10;
            cur.count += 1;
        } else {
            order.push(kind);
            acc.set(kind, { exponent: e, log10, first: bu, count: 1 });
        }
    }
    let leftover = 0;
    const out: BaseUnit[] = [];
    for (const kind of order) {
        const { exponent, log10, first, count } = acc.get(kind)!;
        if (exponent === 0) {
            leftover += log10;
            continue;
        }
        if (count === 1) {
            // Untouched: keep the author's scale/multiplier split verbatim.
            const bu: BaseUnit = { kind, exponent };
            if (first.scale) bu.scale = first.scale;
            if (first.multiplier != null && first.multiplier !== 1) bu.multiplier = first.multiplier;
            out.push(bu);
            continue;
        }
        out.push(withLog10PerUnit({ kind, exponent }, log10 / exponent));
    }
    return { base_units: out, leftoverLog10: leftover };
}

/** Set scale/multiplier so that (multiplier·10^scale) = 10^perUnit. A power
 *  of ten becomes a scale (an SI prefix); anything else a plain multiplier. */
function withLog10PerUnit(bu: BaseUnit, perUnit: number): BaseUnit {
    const next: BaseUnit = { kind: bu.kind, exponent: bu.exponent };
    if (Math.abs(perUnit) < 1e-12) return next;
    if (isNearlyInteger(perUnit)) next.scale = Math.round(perUnit);
    else next.multiplier = Number((10 ** perUnit).toPrecision(12));
    return next;
}

/** Positive exponents first, then negative, stable within each group. */
export function orderBaseUnits(units: readonly BaseUnit[]): BaseUnit[] {
    const pos = units.filter((b) => (b.exponent ?? 1) > 0);
    const neg = units.filter((b) => (b.exponent ?? 1) < 0);
    return [...pos, ...neg];
}

function applyLog10Factor(units: BaseUnit[], log10: number): BaseUnit[] {
    if (Math.abs(log10) < 1e-12) return units;
    if (units.length === 0) {
        const bu: BaseUnit = { kind: "dimensionless", exponent: 1 };
        if (isNearlyInteger(log10)) bu.scale = Math.round(log10);
        else bu.multiplier = Number((10 ** log10).toPrecision(12));
        return [bu];
    }
    // Prefer a unit with exponent ±1 so the factor becomes a plain scale.
    const idx = (() => {
        const i1 = units.findIndex((b) => b.exponent === 1);
        if (i1 >= 0) return i1;
        const iN = units.findIndex((b) => Math.abs(b.exponent ?? 1) === 1);
        return iN >= 0 ? iN : 0;
    })();
    const target = units[idx];
    const e = target.exponent ?? 1;
    const perUnit = log10 / e + (target.scale ?? 0) + Math.log10(target.multiplier ?? 1);
    const next = units.slice();
    next[idx] = withLog10PerUnit(target, perUnit);
    return next;
}

/**
 * Parse a unit string into EnzymeML base units.
 *
 * Grammar (after normalisation): `numerator [/ denominator]*`, terms
 * separated by `*`, `·`, whitespace or a non-decimal `.`; each term is a
 * number (`1`, `10^-3`, `1e-3`, `0.001`), or a unit with an optional
 * exponent (`s-1`, `s^-1`, `s⁻¹`, `cm3`, `L^-1`). Units are looked up as
 * symbols (case-sensitive), words (case-insensitive, plurals, British and
 * American spellings), and prefix + unit in both forms.
 */
export function parseUnit(input: string): UnitParseResult {
    const errors: string[] = [];
    const warnings: string[] = [];
    const normalized = normalizeUnitText(input ?? "");
    if (!normalized) {
        return { ok: false, base_units: [], tags: [], errors: ["Empty unit."], warnings, normalized };
    }
    if (normalized === "1") {
        return { ok: true, base_units: [{ kind: "dimensionless", exponent: 1 }], tags: [], errors, warnings, normalized };
    }

    const slashParts = normalized.split("/");
    if (slashParts.length > 2) {
        warnings.push(`Several "/" were read as ${slashParts[0].trim()} / (${slashParts.slice(1).map((p) => p.trim()).join(" · ")}).`);
    }
    const terms: Term[] = [];
    splitTerms(slashParts[0], 1, terms);
    for (const part of slashParts.slice(1)) splitTerms(part, -1, terms);

    const collected: BaseUnit[] = [];
    const tags = new Set<DimensionKey>();
    let numericLog10 = 0;

    for (const term of terms) {
        const t = term.text;
        const pow = POW10_RE.exec(t);
        if (pow) {
            numericLog10 += term.exponentSign * parseInt(pow[1], 10);
            continue;
        }
        if (NUMERIC_RE.test(t)) {
            const v = Number(t);
            if (!(v > 0)) {
                errors.push(`Numeric factor "${t}" must be positive.`);
                continue;
            }
            numericLog10 += term.exponentSign * Math.log10(v);
            continue;
        }
        const m = UNIT_TERM_RE.exec(t);
        if (!m) {
            errors.push(`Cannot read "${t}" as a unit.`);
            continue;
        }
        const name = m[1].trim();
        const expText = m[2] ?? m[3];
        let exponent = expText === undefined ? 1 : parseInt(expText, 10);
        if (!Number.isFinite(exponent) || exponent === 0) {
            errors.push(`Exponent of "${t}" must be a non-zero integer.`);
            continue;
        }
        exponent *= term.exponentSign;
        const hit = resolveToken(name);
        if (!hit) {
            errors.push(`Unknown unit "${name}".`);
            continue;
        }
        warnings.push(...hit.warnings);
        if (hit.resolved.tag) tags.add(hit.resolved.tag);
        hit.resolved.base_units.forEach((bu, i) => {
            const next: BaseUnit = { kind: bu.kind, exponent: (bu.exponent ?? 1) * exponent };
            const scale = (bu.scale ?? 0) + (i === hit.resolved.prefixTarget ? hit.scaleShift : 0);
            if (scale !== 0) next.scale = scale;
            if (bu.multiplier != null && bu.multiplier !== 1) next.multiplier = bu.multiplier;
            collected.push(next);
        });
    }

    if (errors.length > 0) {
        return { ok: false, base_units: [], tags: [...tags], errors, warnings, normalized };
    }

    const merged = mergeBaseUnits(collected);
    let base_units = orderBaseUnits(merged.base_units);
    base_units = applyLog10Factor(base_units, merged.leftoverLog10 + numericLog10);
    if (base_units.length === 0) base_units = [{ kind: "dimensionless", exponent: 1 }];
    return { ok: true, base_units, tags: [...tags], errors, warnings, normalized };
}

/** Parse leniently into a UnitDefinition: base units when the text is
 *  understood, otherwise just the name (never throws, never loses the text). */
export function unitFromString(text: string): UnitDefinition {
    const name = (text ?? "").trim();
    if (!name) return { name: "" };
    const parsed = parseUnit(name);
    return parsed.ok ? { name, base_units: parsed.base_units } : { name };
}

// ─── Formatting ──────────────────────────────────────────────────────────────

export type UnitFormatStyle =
    /** "mmol/L", "µg/(mL·min)", "s⁻¹" — unicode superscripts, one slash. */
    | "symbol"
    /** Like "symbol" but collapses mol/L into molar: "mM", "µM". */
    | "compact"
    /** PyEnzyme v2 naming: "mmol / l", "1 / s". */
    | "pyenzyme"
    /** PyEnzyme v1 naming: "mmole / l". */
    | "pyenzyme-v1"
    /** Words: "millimole per litre" (en-GB) / "millimole per liter" (en-US). */
    | "words";

export interface UnitFormatOptions {
    style?: UnitFormatStyle;
    locale?: "en-GB" | "en-US";
}

const SUPER: Record<string, string> = { "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", "-": "⁻" };
export function toSuperscript(n: number): string {
    return String(n).split("").map((c) => SUPER[c] ?? c).join("");
}

interface Piece {
    text: string; // without exponent
    exponent: number;
}

/** Reverse aliases: (kind, multiplier, scale) → derived symbol / word. */
function derivedSymbolFor(bu: BaseUnit, style: UnitFormatStyle, locale: "en-GB" | "en-US"): string | null {
    const mult = bu.multiplier ?? 1;
    const scale = bu.scale ?? 0;
    for (const d of D) {
        if (d.base_units.length !== 1 || d.tag) continue;
        const b = d.base_units[0];
        if (b.kind !== bu.kind || (b.exponent ?? 1) !== 1) continue;
        if ((b.multiplier ?? 1) !== mult) continue;
        if ((b.scale ?? 0) !== scale) continue;
        if (style === "words") return locale === "en-US" ? d.word.us : d.word.gb;
        return d.symbols[0] ?? d.names[0];
    }
    return null;
}

function kindText(kind: UnitType, style: UnitFormatStyle, locale: "en-GB" | "en-US"): string {
    const spec = K[kind];
    if (!spec) return kind;
    if (style === "words") return locale === "en-US" ? spec.word.us : spec.word.gb;
    if (style === "pyenzyme" || style === "pyenzyme-v1") {
        if (kind === "litre") return "l";
        if (kind === "mole") return style === "pyenzyme-v1" ? "mole" : "mol";
        if (kind === "celsius") return "C";
        return spec.symbol || "dimensionless";
    }
    return spec.symbol;
}

function pieceFor(bu: BaseUnit, style: UnitFormatStyle, locale: "en-GB" | "en-US"): Piece {
    const exponent = bu.exponent ?? 1;
    const kind = bu.kind as UnitType;
    const derived = derivedSymbolFor(bu, style, locale);
    if (derived !== null) return { text: derived, exponent };
    const scale = bu.scale ?? 0;
    const mult = bu.multiplier ?? 1;
    const spec = K[kind];
    let text = kindText(kind, style, locale);
    let leftover = "";
    if (scale !== 0) {
        const p = PREFIX_BY_EXPONENT.get(scale);
        if (p && spec?.prefixable) {
            text = (style === "words" ? p.name : p.symbol) + text;
        } else if (kind === "dimensionless" && spec) {
            text = `10^${scale}`;
        } else {
            leftover += `10^${scale}`;
        }
    }
    if (mult !== 1) leftover = `${mult}${leftover ? "×" + leftover : ""}`;
    if (leftover) text = `${leftover}${text ? "×" + text : ""}`;
    return { text, exponent };
}

function collapseMolar(units: readonly BaseUnit[]): BaseUnit[] | null {
    // n·(10^s mol) / (L) with matching exponents → n·(10^s M)
    const mol = units.find((b) => b.kind === "mole" && (b.exponent ?? 1) > 0 && (b.multiplier ?? 1) === 1);
    const lit = units.find((b) => b.kind === "litre" && (b.exponent ?? 1) === -(mol?.exponent ?? 0) && !b.scale && (b.multiplier ?? 1) === 1);
    if (!mol || !lit) return null;
    const rest = units.filter((b) => b !== mol && b !== lit);
    return [{ kind: "molar" as UnitType, exponent: mol.exponent, ...(mol.scale ? { scale: mol.scale } : {}) }, ...rest];
}

/** Format base units into a display string. */
export function formatBaseUnits(units: readonly BaseUnit[], options: UnitFormatOptions = {}): string {
    const style = options.style ?? "symbol";
    const locale = options.locale ?? "en-GB";
    if (!units || units.length === 0) return "";
    let list: readonly BaseUnit[] = orderBaseUnits(units);
    if (style === "compact") list = collapseMolar(list) ?? list;

    const pieces = list.map((bu) => {
        if ((bu.kind as string) === "molar") {
            const p = bu.scale ? PREFIX_BY_EXPONENT.get(bu.scale) : undefined;
            return { text: `${p ? p.symbol : bu.scale ? `10^${bu.scale}×` : ""}M`, exponent: bu.exponent ?? 1 };
        }
        return pieceFor(bu, style, locale);
    });
    const num = pieces.filter((p) => p.exponent > 0);
    const den = pieces.filter((p) => p.exponent < 0);

    const isDimensionlessOnly = list.every((b) => b.kind === "dimensionless");
    if (isDimensionlessOnly) {
        const p = pieces[0];
        if (!p.text) return style === "words" ? "dimensionless" : "dimensionless";
        return p.text; // "%", "ppm", "10^-3"
    }

    if (style === "words") {
        const w = (p: Piece) => {
            const e = Math.abs(p.exponent);
            const pow = e === 1 ? "" : e === 2 ? " squared" : e === 3 ? " cubed" : ` to the power ${e}`;
            return `${p.text}${pow}`;
        };
        const n = num.filter((p) => p.text !== "dimensionless" && p.text).map(w).join(" ");
        const d = den.map(w).join(" per ");
        if (!n && !d) return "dimensionless";
        if (!d) return n;
        return `${n || "1"} per ${d}`;
    }

    const sym = (p: Piece, absolute: boolean) => {
        const e = absolute ? Math.abs(p.exponent) : p.exponent;
        const isPy = style === "pyenzyme" || style === "pyenzyme-v1";
        const suffix = e === 1 ? "" : isPy ? `^${e}` : toSuperscript(e);
        return `${p.text}${suffix}`;
    };
    const n = num.filter((p) => p.text).map((p) => sym(p, false));
    const d = den.map((p) => sym(p, true));

    if (style === "pyenzyme" || style === "pyenzyme-v1") {
        const nn = n.length ? n.join(" * ") : "1";
        return d.length ? `${nn} / ${d.join(" * ")}` : nn;
    }
    if (d.length === 0) return n.join("·");
    if (n.length === 0) return den.map((p) => sym(p, false)).join("·"); // "s⁻¹"
    const dd = d.length === 1 ? d[0] : `(${d.join("·")})`;
    return `${n.join("·")}/${dd}`;
}

/** Format a UnitDefinition; prefers the base units, falls back to the name. */
export function formatUnit(def: UnitDefinition | string | null | undefined, options: UnitFormatOptions = {}): string {
    if (!def) return "";
    if (typeof def === "string") {
        const parsed = parseUnit(def);
        return parsed.ok ? formatBaseUnits(parsed.base_units, options) : def;
    }
    if (def.base_units && def.base_units.length > 0) return formatBaseUnits(def.base_units, options);
    return def.name ?? "";
}

// ─── Signatures, compatibility, conversion ───────────────────────────────────

export interface UnitSignature {
    dims: Dimensions;
    /** Multiplicative factor to coherent SI (mol, kg, m, s, A, K, cd). */
    factor: number;
    /** Additive offset to coherent SI, only for a lone temperature unit. */
    offset: number;
    /** Display name, if any. */
    name?: string;
}

function addDims(target: Dimensions, dims: Dimensions, times: number): void {
    for (const [k, v] of Object.entries(dims) as [DimensionKey, number][]) {
        const next = (target[k] ?? 0) + v * times;
        if (next === 0) delete target[k];
        else target[k] = next;
    }
}

export function dimensionsEqual(a: Dimensions, b: Dimensions): boolean {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<DimensionKey>;
    for (const k of keys) if ((a[k] ?? 0) !== (b[k] ?? 0)) return false;
    return true;
}

/** Accepts a UnitDefinition, a bare base unit, or a string. */
export type UnitLike = UnitDefinition | BaseUnit | string;

export function toUnitDefinition(input: UnitLike): UnitDefinition {
    if (typeof input === "string") return unitFromString(input);
    if ("kind" in input && typeof input.kind === "string" && !("base_units" in input)) {
        return { base_units: [{ kind: input.kind, exponent: input.exponent ?? 1, multiplier: input.multiplier, scale: input.scale }] };
    }
    const def = input as UnitDefinition;
    if ((!def.base_units || def.base_units.length === 0) && def.name) {
        const parsed = parseUnit(def.name);
        if (parsed.ok) return { ...def, base_units: parsed.base_units };
    }
    return def;
}

export function signatureOf(input: UnitLike): UnitSignature {
    const def = toUnitDefinition(input);
    const dims: Dimensions = {};
    let factor = 1;
    let offset = 0;
    const units = def.base_units ?? [];
    if (units.length === 0) {
        throw new Error(def.name ? `Unknown unit "${def.name}".` : "Unit has no base units.");
    }
    for (const bu of units) {
        const kind = bu.kind as UnitType;
        const spec = K[kind];
        if (!spec) throw new Error(`Unknown unit kind "${bu.kind}".`);
        const e = bu.exponent ?? 1;
        if (e === 0) continue;
        addDims(dims, spec.dims, e);
        factor *= ((bu.multiplier ?? 1) * 10 ** (bu.scale ?? 0) * spec.siFactor) ** e;
    }
    // Pseudo-dimensions live in the name (AU, RFU, %T) — carry them over when
    // the name agrees dimensionally with the base units (or there are none).
    if (def.name) {
        const parsed = parseUnit(def.name);
        if (parsed.ok && parsed.tags.length > 0) {
            const nameSig = signatureOfBase(parsed.base_units);
            if (units.length === 0 || dimensionsEqual(nameSig.dims, dims)) {
                for (const t of parsed.tags) dims[t] = (dims[t] ?? 0) + 1;
            }
        }
    }
    if (units.length === 1 && units[0].kind === "celsius" && (units[0].exponent ?? 1) === 1) offset = 273.15;
    return { dims, factor, offset, name: def.name };
}

function signatureOfBase(units: readonly BaseUnit[]): UnitSignature {
    return signatureOf({ base_units: units.slice() });
}

export function areCompatible(a: UnitSignature, b: UnitSignature): boolean {
    return dimensionsEqual(a.dims, b.dims);
}

/** True when the two differ only by swapping amount for mass (mol ⇄ g). */
export function isAmountMassConvertible(a: UnitSignature, b: UnitSignature): boolean {
    const da = { ...a.dims };
    const db = { ...b.dims };
    const moleDiff = (da.amount ?? 0) - (db.amount ?? 0);
    const massDiff = (db.mass ?? 0) - (da.mass ?? 0);
    delete da.amount; delete da.mass; delete db.amount; delete db.mass;
    return moleDiff === massDiff && moleDiff !== 0 && dimensionsEqual(da, db);
}

export interface ConversionOptions {
    /** Molecular weight in g/mol, enabling amount ⇄ mass conversion. */
    molecularWeight?: number;
}

/** Multiplicative factor such that `value_to = value_from × factor`
 *  (temperature offsets are handled by `convertValue`, not here). */
export function conversionFactor(from: UnitLike, to: UnitLike, options: ConversionOptions = {}): number {
    if (typeof from === "string" && typeof to === "string" && normalizeUnitText(from) === normalizeUnitText(to)) return 1;
    const a = signatureOf(from);
    const b = signatureOf(to);
    if (areCompatible(a, b)) return a.factor / b.factor;
    const mw = options.molecularWeight;
    if (mw != null && Number.isFinite(mw) && mw > 0 && isAmountMassConvertible(a, b)) {
        const moleDiff = (a.dims.amount ?? 0) - (b.dims.amount ?? 0);
        // Coherent SI mass is kilogram; MW is quoted in g/mol.
        return (a.factor / b.factor) * (mw / 1000) ** moleDiff;
    }
    throw new Error(
        `Incompatible units: ${describeSignature(a)} vs ${describeSignature(b)}` +
            (isAmountMassConvertible(a, b) ? " (a molecular weight would allow this conversion)" : ""),
    );
}

export function convertValue(value: number, from: UnitLike, to: UnitLike, options: ConversionOptions = {}): number {
    if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Value must be a finite number.");
    if (typeof from === "string" && typeof to === "string" && normalizeUnitText(from) === normalizeUnitText(to)) return value;
    const a = signatureOf(from);
    const b = signatureOf(to);
    if ((a.offset !== 0 || b.offset !== 0) && areCompatible(a, b)) {
        // Absolute temperatures: through kelvin.
        const kelvin = value * a.factor + a.offset;
        return (kelvin - b.offset) / b.factor;
    }
    return value * conversionFactor(from, to, options);
}

export function describeSignature(sig: UnitSignature): string {
    const parts: string[] = [];
    for (const k of SI_DIMENSION_ORDER) {
        const e = sig.dims[k];
        if (!e) continue;
        parts.push(`${SI_DIMENSION_SYMBOL[k]}${e === 1 ? "" : toSuperscript(e)}`);
    }
    const dims = parts.length ? parts.join("·") : "dimensionless";
    return sig.name ? `${sig.name} [${dims}]` : dims;
}

/** Factor from a unit to its coherent SI equivalent (mM → mol/m³ is 1). */
export function siFactor(input: UnitLike): number {
    return signatureOf(input).factor;
}

/** Coherent SI base units for the same dimensions ("mol·m⁻³" for mM). */
export function coherentSiBaseUnits(dims: Dimensions): BaseUnit[] {
    const kindFor: Partial<Record<DimensionKey, UnitType>> = {
        amount: "mole", mass: "kilogram", length: "metre", time: "second", current: "ampere", temperature: "kelvin", luminosity: "candela", item: "item",
    };
    const out: BaseUnit[] = [];
    for (const k of SI_DIMENSION_ORDER) {
        const e = dims[k];
        const kind = kindFor[k];
        if (!e || !kind) continue;
        out.push({ kind, exponent: e });
    }
    return out.length ? orderBaseUnits(out) : [{ kind: "dimensionless", exponent: 1 }];
}

export function siLabel(input: UnitLike, options: UnitFormatOptions = {}): string {
    const sig = signatureOf(input);
    const label = formatBaseUnits(coherentSiBaseUnits(sig.dims), options);
    const tags = (["absorbance", "fluorescence", "transmittance"] as DimensionKey[]).filter((t) => sig.dims[t]);
    return tags.length ? `${label === "dimensionless" ? "" : label + " "}${tags.map((t) => SI_DIMENSION_SYMBOL[t]).join("·")}`.trim() : label;
}

// ─── Validation of a UnitDefinition ──────────────────────────────────────────

export type NameStatus =
    | "match"
    | "scale-mismatch"
    | "dimension-mismatch"
    | "unparsed"
    | "missing"
    | "no-base-units";

export interface UnitValidation {
    valid: boolean;
    errors: string[];
    warnings: string[];
    nameStatus: NameStatus;
    /** Canonical name derived from the base units (compact style). */
    suggestedName?: string;
    /** Base units derived from the display name, when it parses. */
    baseUnitsFromName?: BaseUnit[];
    /** name-implied factor ÷ base-unit factor when both parse (1 = agree). */
    factorRatio?: number;
}

function ratioText(r: number): string {
    const l = Math.log10(r);
    if (isNearlyInteger(l, 1e-9)) return `10^${Math.round(l)}`;
    return r.toPrecision(6);
}

/**
 * Check that a UnitDefinition is internally consistent: base units are
 * well-formed and the display name, if any, describes the same unit.
 */
export function validateUnitDefinition(def: UnitDefinition | null | undefined): UnitValidation {
    const errors: string[] = [];
    const warnings: string[] = [];
    const units = def?.base_units ?? [];
    const name = def?.name?.trim() ?? "";

    if (units.length === 0) {
        const fromName = name ? parseUnit(name) : null;
        const suggestedName = undefined;
        if (!name) errors.push("Add at least one base unit.");
        else if (fromName?.ok) warnings.push(`No base units yet — "${name}" can be built automatically.`);
        else errors.push(`No base units, and "${name}" is not a recognised unit.`);
        return {
            valid: false,
            errors,
            warnings: [...warnings, ...(fromName?.warnings ?? [])],
            nameStatus: "no-base-units",
            suggestedName,
            baseUnitsFromName: fromName?.ok ? fromName.base_units : undefined,
        };
    }

    units.forEach((bu, i) => {
        const label = `Base unit ${i + 1}`;
        if (!isUnitType(bu.kind)) errors.push(`${label}: unknown kind "${bu.kind}".`);
        const e = bu.exponent;
        if (!Number.isInteger(e) || e === 0) errors.push(`${label}: exponent must be a non-zero integer.`);
        if (bu.scale != null && !Number.isInteger(bu.scale)) errors.push(`${label}: scale must be an integer (power of ten).`);
        if (bu.multiplier != null && !(Number.isFinite(bu.multiplier) && bu.multiplier > 0)) errors.push(`${label}: multiplier must be a positive number.`);
        if (bu.scale != null && !PREFIX_BY_EXPONENT.has(bu.scale) && bu.scale !== 0) warnings.push(`${label}: scale 10^${bu.scale} is not an SI prefix.`);
        if (bu.scale != null && bu.scale !== 0 && isUnitType(bu.kind) && !K[bu.kind].prefixable) warnings.push(`${label}: "${bu.kind}" does not take an SI prefix; consider ${bu.kind === "kilogram" ? "gram" : "a multiplier"}.`);
    });
    const kinds = units.map((b) => b.kind);
    const dup = kinds.find((k, i) => kinds.indexOf(k) !== i);
    if (dup) warnings.push(`"${dup}" appears more than once; the entries will be merged on save.`);

    if (errors.length > 0) {
        return { valid: false, errors, warnings, nameStatus: name ? "unparsed" : "missing" };
    }

    const suggestedName = formatBaseUnits(units, { style: "compact" });
    if (!name) {
        return { valid: true, errors, warnings, nameStatus: "missing", suggestedName };
    }

    const parsed = parseUnit(name);
    warnings.push(...parsed.warnings);
    if (!parsed.ok) {
        warnings.push(`Display name "${name}" is not a recognised unit, so it cannot be checked against the base units.`);
        return { valid: true, errors, warnings, nameStatus: "unparsed", suggestedName };
    }

    const nameSig = signatureOfBase(parsed.base_units);
    const baseSig = signatureOfBase(units);
    if (!dimensionsEqual(nameSig.dims, baseSig.dims)) {
        errors.push(
            `Display name "${name}" is ${describeSignature(nameSig)} but the base units are ${describeSignature(baseSig)}.`,
        );
        return {
            valid: false,
            errors,
            warnings,
            nameStatus: "dimension-mismatch",
            suggestedName,
            baseUnitsFromName: parsed.base_units,
        };
    }
    const ratio = nameSig.factor / baseSig.factor;
    if (Math.abs(Math.log10(ratio)) > 1e-9) {
        errors.push(
            `Display name "${name}" is ${ratioText(ratio)} × the base units (${formatBaseUnits(units, { style: "compact" })}).`,
        );
        return {
            valid: false,
            errors,
            warnings,
            nameStatus: "scale-mismatch",
            suggestedName,
            baseUnitsFromName: parsed.base_units,
            factorRatio: ratio,
        };
    }
    return { valid: true, errors, warnings, nameStatus: "match", suggestedName, baseUnitsFromName: parsed.base_units, factorRatio: 1 };
}

/**
 * Make a UnitDefinition self-consistent without asking: fill missing base
 * units from the name, or a missing name from the base units. An existing
 * name that disagrees with existing base units is left for the user (see
 * `validateUnitDefinition`), because either side could be the mistake.
 */
export function reconcileUnitDefinition(def: UnitDefinition): UnitDefinition {
    const units = def.base_units ?? [];
    const name = def.name?.trim() ?? "";
    if (units.length === 0 && name) {
        const parsed = parseUnit(name);
        return parsed.ok ? { ...def, name, base_units: parsed.base_units } : def;
    }
    if (units.length > 0 && !name) {
        return { ...def, name: formatBaseUnits(units, { style: "compact" }) };
    }
    return def;
}

// ─── Convenience for chart axes and pickers ──────────────────────────────────

/** All prefix symbols in descending order of magnitude, for pickers. */
export function prefixOptions(): readonly { label: string; symbol: string; exponent: number }[] {
    return SI_PREFIXES.map((p) => ({ label: `${p.name} (${p.symbol}, 10^${p.exponent})`, symbol: p.symbol, exponent: p.exponent }));
}

// ─── Data type ⇄ unit conventions for measurements ───────────────────────────
//
// EnzymeML lets a series say what it *is* (`data_type`) independently of the
// unit it is recorded in. The two must agree dimensionally: an "absorbance"
// in mM or a "concentration" in AU is either a mislabelled series or a
// conversion that has not happened yet. `checkDataTypeUnit` says which and,
// when the pair disagrees, how to get from the recorded quantity to the
// declared one (Beer–Lambert, a standard curve, a volume, a definition).

export type MeasurementDataType =
    | "absorbance"
    | "amount"
    | "concentration"
    | "conversion"
    | "fluorescence"
    | "peakarea"
    | "transmittance"
    | "turnover"
    | "yield";

/** Coarse physical class of a unit, derived from its signature. */
export type QuantityClass =
    | "amount-concentration"
    | "mass-concentration"
    | "amount"
    | "mass"
    | "absorbance"
    | "fluorescence"
    | "transmittance"
    | "signal-time"
    | "dimensionless"
    | "rate"
    | "time"
    | "volume"
    | "other";

export function classifySignature(sig: UnitSignature): QuantityClass {
    const d = sig.dims;
    const has = (k: DimensionKey) => (d[k] ?? 0) !== 0;
    const only = (...keys: DimensionKey[]) =>
        (Object.keys(d) as DimensionKey[]).every((k) => keys.includes(k) || (d[k] ?? 0) === 0);
    const tagged = (["absorbance", "fluorescence", "transmittance"] as DimensionKey[]).filter(has);
    if (tagged.length === 1 && only(tagged[0], "time") && has("time") && (d.time ?? 0) > 0) return "signal-time";
    if (tagged.length === 1 && only(tagged[0])) return tagged[0] as QuantityClass;
    if (only("amount", "length") && d.amount === 1 && d.length === -3) return "amount-concentration";
    if (only("mass", "length") && d.mass === 1 && d.length === -3) return "mass-concentration";
    if (only("amount") && d.amount === 1) return "amount";
    if (only("mass") && d.mass === 1) return "mass";
    if (only("length") && d.length === 3) return "volume";
    if (only("time") && d.time === -1) return "rate";
    if (only("time") && d.time === 1) return "time";
    if (Object.keys(d).length === 0) return "dimensionless";
    return "other";
}

export interface DataTypeConvention {
    label: string;
    /** Human description of what the unit is expected to be. */
    expected: string;
    /** Quantity classes that agree with the data type. */
    accepts: readonly QuantityClass[];
}

export const DATA_TYPE_CONVENTIONS: Readonly<Record<MeasurementDataType, DataTypeConvention>> = {
    absorbance: { label: "Absorbance", expected: "dimensionless absorbance units (AU / OD)", accepts: ["absorbance", "dimensionless"] },
    fluorescence: { label: "Fluorescence", expected: "relative fluorescence units (RFU)", accepts: ["fluorescence", "dimensionless"] },
    transmittance: { label: "Transmittance", expected: "a fraction or percent (%T)", accepts: ["transmittance", "dimensionless"] },
    concentration: { label: "Concentration", expected: "amount or mass per volume (mM, µM, mg/mL, g/L)", accepts: ["amount-concentration", "mass-concentration"] },
    amount: { label: "Amount", expected: "an amount of substance or a mass (mol, µmol, mg)", accepts: ["amount", "mass"] },
    conversion: { label: "Conversion", expected: "a fraction (0–1) or percent", accepts: ["dimensionless"] },
    yield: { label: "Yield", expected: "a fraction (0–1) or percent", accepts: ["dimensionless"] },
    turnover: { label: "Turnover", expected: "per time (s⁻¹, min⁻¹) or a dimensionless turnover number", accepts: ["rate", "dimensionless"] },
    peakarea: { label: "Peak area", expected: "signal × time (AU·s, RFU·min) or arbitrary units", accepts: ["signal-time", "absorbance", "fluorescence", "dimensionless", "other"] },
};

export function isMeasurementDataType(value: string | undefined | null): value is MeasurementDataType {
    return !!value && Object.prototype.hasOwnProperty.call(DATA_TYPE_CONVENTIONS, value);
}

export interface DataTypeUnitCheck {
    /** ok = agrees; warning = disagrees; unknown = unit unreadable; missing = no unit or no type to check. */
    status: "ok" | "warning" | "unknown" | "missing";
    dataType?: string;
    unitLabel: string;
    quantityClass?: QuantityClass;
    expected?: string;
    message?: string;
    /** Concrete steps to make the record consistent, most direct first. */
    guidance: string[];
}

const STANDARD_CURVE =
    "Standard curve: measure at least five standards of known concentration spanning the sample range under identical conditions (wavelength, gain, path length, buffer, temperature), blank-subtract, fit signal = slope × c + intercept (aim for R² ≥ 0.99), then apply c = (signal − intercept) / slope. Record slope, intercept and R² as parameters so the conversion stays traceable.";
const BEER_LAMBERT =
    "Beer–Lambert: open the Convert tool (⇄) on this series' chart and derive c = A / (ε · ℓ), with the molar absorptivity ε in M⁻¹·cm⁻¹ for a molar result and the path length ℓ in cm (1 cm cuvette; for plate wells the liquid height, or a path-length-corrected read).";
const TRANSMITTANCE_TO_A =
    "Transmittance to absorbance: A = −log₁₀(T) with T as a fraction (divide %T by 100), then convert the absorbance as above.";

/** Normalise legacy spellings of the data type ("conc", "abs"). */
export function normalizeDataType(dataType: string | undefined | null): string | undefined {
    if (!dataType) return undefined;
    const t = dataType.trim().toLowerCase();
    if (t === "conc" || t === "concentrations") return "concentration";
    if (t === "abs" || t === "absorption") return "absorbance";
    if (t === "fluo" || t === "fluor") return "fluorescence";
    if (t === "peak_area" || t === "peak area") return "peakarea";
    if (t === "trans") return "transmittance";
    return t;
}

/**
 * Does the unit a series is recorded in agree with its declared data type?
 * Never throws; an unreadable unit yields `status: "unknown"`.
 */
export function checkDataTypeUnit(dataType: string | undefined | null, unit: UnitLike | null | undefined): DataTypeUnitCheck {
    const type = normalizeDataType(dataType);
    // Show the unit the way the document names it; fall back to the base units.
    const unitLabel = typeof unit === "string"
        ? unit
        : unit
          ? (unit as UnitDefinition).name?.trim() || formatUnit(unit as UnitDefinition) || ""
          : "";
    if (!type || !unit || (typeof unit === "string" && !unit.trim())) {
        return { status: "missing", dataType: type, unitLabel, guidance: [] };
    }
    if (!isMeasurementDataType(type)) {
        return { status: "missing", dataType: type, unitLabel, guidance: [] };
    }
    const convention = DATA_TYPE_CONVENTIONS[type];
    let sig: UnitSignature;
    try {
        sig = signatureOf(unit);
    } catch {
        return {
            status: "unknown",
            dataType: type,
            unitLabel,
            expected: convention.expected,
            message: `The unit "${unitLabel}" is not recognised, so it cannot be checked against the ${convention.label.toLowerCase()} data type.`,
            guidance: [
                "Write the unit as a symbol or word the unit builder understands (e.g. mM, mg/mL, AU, RFU, %) or build its base units in the unit editor.",
            ],
        };
    }
    const cls = classifySignature(sig);
    if (convention.accepts.includes(cls)) {
        const notes: string[] = [];
        if (type === "concentration" && cls === "mass-concentration") {
            notes.push("Mass concentration: converting to molar units later needs the species' molecular weight.");
        }
        return { status: "ok", dataType: type, unitLabel, quantityClass: cls, expected: convention.expected, guidance: notes };
    }

    const message = `${convention.label} data are recorded in "${unitLabel}", which is ${describeClass(cls)}; ${convention.label.toLowerCase()} is conventionally ${convention.expected}.`;
    return {
        status: "warning",
        dataType: type,
        unitLabel,
        quantityClass: cls,
        expected: convention.expected,
        message,
        guidance: guidanceFor(type, cls),
    };
}

function withArticle(noun: string): string {
    return `${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`;
}

function describeClass(cls: QuantityClass): string {
    switch (cls) {
        case "amount-concentration": return "an amount concentration";
        case "mass-concentration": return "a mass concentration";
        case "amount": return "an amount of substance";
        case "mass": return "a mass";
        case "absorbance": return "an absorbance signal";
        case "fluorescence": return "a fluorescence signal";
        case "transmittance": return "a transmittance";
        case "signal-time": return "a signal integrated over time";
        case "dimensionless": return "dimensionless";
        case "rate": return "a rate (per time)";
        case "time": return "a time";
        case "volume": return "a volume";
        default: return "of another dimension";
    }
}

function guidanceFor(type: MeasurementDataType, cls: QuantityClass): string[] {
    const isSignal = cls === "absorbance" || cls === "fluorescence" || cls === "transmittance" || cls === "dimensionless";
    const isConc = cls === "amount-concentration" || cls === "mass-concentration";

    switch (type) {
        case "concentration":
            if (isSignal) {
                const out = [
                    "If these values are the raw detector readings, set the data type to the signal they are (absorbance, fluorescence or transmittance) so the record says what was measured.",
                ];
                if (cls === "absorbance" || cls === "dimensionless") out.push(BEER_LAMBERT);
                if (cls === "transmittance") out.push(TRANSMITTANCE_TO_A);
                out.push(cls === "fluorescence"
                    ? "Fluorescence depends on the instrument gain, so a standard curve run on the same plate and gain is the only reliable route to concentrations. " + STANDARD_CURVE
                    : STANDARD_CURVE);
                out.push("After converting, record the result as a new concentration series and keep the original signal series; the converter does this for you.");
                return out;
            }
            if (cls === "amount" || cls === "mass") {
                return [
                    "An amount becomes a concentration when divided by the volume it is dissolved in: c = n / V using the vessel volume in matching units (µmol / mL → mM).",
                    "If the values really are amounts, change the data type to amount instead.",
                ];
            }
            if (cls === "signal-time") {
                return ["A peak area is not a concentration until it is calibrated. Set the data type to peakarea, then " + STANDARD_CURVE.replace("signal =", "area =")];
            }
            return ["Pick a concentration unit (mM, µM, mg/mL) in the unit editor, or change the data type to match what the unit describes."];

        case "amount":
            if (isConc) {
                return [
                    "A concentration becomes an amount when multiplied by the volume: n = c × V with the vessel volume in matching units (mM × mL → µmol).",
                    "If the values really are concentrations, change the data type to concentration instead.",
                ];
            }
            if (isSignal) {
                return [
                    "Convert the signal to a concentration first (Beer–Lambert or a standard curve — see the concentration guidance), then multiply by the vessel volume.",
                    STANDARD_CURVE,
                ];
            }
            return ["Pick an amount unit (mol, µmol, mg) or change the data type to match the unit."];

        case "absorbance":
        case "fluorescence":
        case "transmittance": {
            const signal = DATA_TYPE_CONVENTIONS[type].label.toLowerCase();
            if (isConc || cls === "amount" || cls === "mass") {
                return [
                    `Values in this unit are already concentrations, not ${withArticle(signal)}: set the data type to concentration (or amount) so downstream analysis treats them correctly.`,
                    `If the series was converted from a ${signal} via Beer–Lambert or a standard curve, keep the concentration type and store ε, ℓ (or slope, intercept, R²) as parameters for traceability.`,
                    `If the numbers really are ${signal} readings, fix the unit instead: ${DATA_TYPE_CONVENTIONS[type].expected}.`,
                ];
            }
            if (cls === "signal-time") {
                return ["A signal integrated over time is a peak area: set the data type to peakarea."];
            }
            if (cls === "absorbance" || cls === "fluorescence" || cls === "transmittance") {
                return [`The unit says ${describeClass(cls)} while the data type says ${signal}: change whichever is wrong so they agree.`];
            }
            return [`Use ${DATA_TYPE_CONVENTIONS[type].expected} as the unit, or change the data type to match the unit.`];
        }

        case "conversion":
        case "yield":
            return [
                type === "conversion"
                    ? "Conversion is a fraction: X = (c₀ − c) / c₀ computed from the concentration series, with c₀ the species' initial concentration on this measurement."
                    : "Yield is a fraction: Y = c_product / c₀,substrate (each in the same concentration unit).",
                "Compute it from the concentration series and store the result with a dimensionless or percent unit; keep the underlying concentrations as their own series.",
                isSignal ? "If these are detector signals, convert them to concentrations first (Beer–Lambert or a standard curve)." : "",
            ].filter(Boolean);

        case "turnover":
            return [
                "A turnover frequency (kcat) is per time: express it in s⁻¹ or min⁻¹. A turnover number (mol product per mol enzyme) is dimensionless.",
                isConc ? "Divide the rate of product formation (concentration per time) by the enzyme concentration to obtain a turnover frequency." : "",
            ].filter(Boolean);

        case "peakarea":
            return [
                "Peak areas are signal × time (AU·s, RFU·min) or arbitrary units. If the values are already concentrations, set the data type to concentration.",
                "To turn areas into concentrations use a calibration curve of area against standards: " + STANDARD_CURVE.replace("signal =", "area ="),
            ];
    }
}

// ─── Suggestions for unit pickers ────────────────────────────────────────────
//
// Pickers used to carry their own hard-coded unit arrays, which drifted from
// what this module can parse and offered "g/L" next to an absorbance. These
// lists hold only *spellings*; every conversion still goes through the parser
// and signatures above. Each entry is checked by scripts/units-check.mts.

export const UNIT_SUGGESTIONS: Readonly<Partial<Record<QuantityClass, readonly string[]>>> = {
    "amount-concentration": ["M", "mM", "µM", "nM", "pM", "mol/L", "mmol/L", "µmol/L"],
    "mass-concentration": ["g/L", "mg/L", "µg/L", "mg/mL", "µg/mL", "ng/mL", "%wv"],
    amount: ["mol", "mmol", "µmol", "nmol", "pmol"],
    mass: ["kg", "g", "mg", "µg", "ng"],
    absorbance: ["AU", "mAU"],
    fluorescence: ["RFU"],
    transmittance: ["%T"],
    "signal-time": ["AU·s", "AU·min", "RFU·s", "RFU·min"],
    dimensionless: ["1", "%", "‰", "ppm"],
    rate: ["s-1", "min-1", "h-1"],
    time: ["s", "ms", "min", "h", "d"],
    volume: ["L", "mL", "µL", "nL"],
};

/** Classes reachable from another through a molecular weight. */
const MW_PARTNER: Partial<Record<QuantityClass, QuantityClass>> = {
    "amount-concentration": "mass-concentration",
    "mass-concentration": "amount-concentration",
    amount: "mass",
    mass: "amount",
};

export interface UnitSuggestions {
    /** Units dimensionally compatible with the reference. */
    compatible: string[];
    /** Units reachable only with a molecular weight. */
    withMolecularWeight: string[];
    /** Class of the reference, when it parsed. */
    quantityClass?: QuantityClass;
}

/**
 * Units worth offering next to `reference`. An unreadable or absent
 * reference gets every suggestion, so a picker is never empty.
 */
export function suggestUnits(reference: UnitLike | null | undefined): UnitSuggestions {
    const all = [...new Set(Object.values(UNIT_SUGGESTIONS).flat())] as string[];
    if (!reference || (typeof reference === "string" && !reference.trim())) {
        return { compatible: all, withMolecularWeight: [] };
    }
    let cls: QuantityClass;
    try {
        cls = classifySignature(signatureOf(reference));
    } catch {
        return { compatible: all, withMolecularWeight: [] };
    }
    const compatible = [...(UNIT_SUGGESTIONS[cls] ?? [])];
    const partner = MW_PARTNER[cls];
    return {
        compatible,
        withMolecularWeight: partner ? [...(UNIT_SUGGESTIONS[partner] ?? [])] : [],
        quantityClass: cls,
    };
}

export interface UnitCheck {
    ok: boolean;
    /** Canonical symbol form ("mmol/L"), when readable. */
    canonical?: string;
    /** Dimension summary ("mol·m⁻³"), when readable. */
    dimensions?: string;
    quantityClass?: QuantityClass;
    errors: string[];
    warnings: string[];
}

/** Parse-and-describe a unit a person typed, for inline feedback. Never throws. */
export function describeUnitInput(input: UnitLike | null | undefined): UnitCheck {
    if (!input || (typeof input === "string" && !input.trim())) {
        return { ok: false, errors: ["Enter a unit."], warnings: [] };
    }
    const parsed = typeof input === "string" ? parseUnit(input) : null;
    if (parsed && !parsed.ok) return { ok: false, errors: parsed.errors, warnings: parsed.warnings };
    try {
        const sig = signatureOf(input);
        const def = toUnitDefinition(input);
        return {
            ok: true,
            canonical: formatUnit(def) || (typeof input === "string" ? input : def.name),
            dimensions: siLabel(input),
            quantityClass: classifySignature(sig),
            errors: [],
            warnings: parsed?.warnings ?? [],
        };
    } catch (e) {
        return { ok: false, errors: [e instanceof Error ? e.message : String(e)], warnings: parsed?.warnings ?? [] };
    }
}

// ─── Beer–Lambert with units ─────────────────────────────────────────────────
//
// A = ε · ℓ · c holds only when ε, ℓ and c are in matching units. Asking the
// user to "make ε's concentration unit the reciprocal of the target" was off
// by 10³ or 10⁶ whenever they did not. Instead, the units of ε and ℓ are
// stated, and the dimensional algebra is done here: the implied unit of
// A / (ε·ℓ) is converted to the requested concentration unit (through a
// molecular weight when ε is mass-based), and ε·ℓ·c is reduced to a pure
// number for the other direction.

export type BeerLambertDirection = "absorbanceToConcentration" | "concentrationToAbsorbance";

export interface BeerLambertScaling {
    /** Multiply each source value by this to get the derived value. */
    factor: number;
    /** ε re-expressed so that `beerLambert(values, ε′, ℓ in cm)` yields `outputUnit`. */
    normalizedEpsilon: number;
    /** ℓ in centimetres. */
    pathLengthCm: number;
    /** Unit of the derived series. */
    outputUnit: string;
    /** Unit of `normalizedEpsilon`, e.g. "1/(mM·cm)". */
    normalizedEpsilonUnit: string;
}

function negated(units: readonly BaseUnit[]): BaseUnit[] {
    return units.map((b) => ({ ...b, exponent: -(b.exponent ?? 1) }));
}

/**
 * Resolve the unit algebra of a Beer–Lambert conversion. Throws with a
 * readable message when the units cannot describe one.
 *
 * `seriesUnit` is the unit of the source series (needed for
 * concentration → absorbance); `targetUnit` the requested concentration unit
 * (absorbance → concentration).
 */
export function beerLambertScaling(params: {
    direction: BeerLambertDirection;
    epsilon: number;
    epsilonUnit: UnitLike;
    pathLength: number;
    pathLengthUnit: UnitLike;
    seriesUnit?: UnitLike | null;
    targetUnit?: UnitLike | null;
    molecularWeight?: number;
}): BeerLambertScaling {
    const { direction, epsilon, pathLength, molecularWeight } = params;
    if (!Number.isFinite(epsilon) || epsilon === 0) throw new Error("ε must be a non-zero number.");
    if (!Number.isFinite(pathLength) || pathLength <= 0) throw new Error("Path length must be a positive number.");

    const lenDef = toUnitDefinition(params.pathLengthUnit);
    const lenSig = signatureOf(lenDef);
    if (!dimensionsEqual(lenSig.dims, { length: 1 })) {
        throw new Error(`Path length unit must be a length (cm, mm), not ${describeSignature(lenSig)}.`);
    }
    const epsDef = toUnitDefinition(params.epsilonUnit);
    const epsSig = signatureOf(epsDef);
    const perAmount = dimensionsEqual(epsSig.dims, { length: 2, amount: -1 });
    const perMass = dimensionsEqual(epsSig.dims, { length: 2, mass: -1 });
    if (!perAmount && !perMass) {
        throw new Error(`ε must be per concentration per length (M⁻¹·cm⁻¹, L/(g·cm)), not ${describeSignature(epsSig)}.`);
    }
    const pathLengthCm = pathLength * conversionFactor(lenDef, "cm");
    const epsUnits = epsDef.base_units ?? [];
    const lenUnits = lenDef.base_units ?? [];

    if (direction === "absorbanceToConcentration") {
        const target = params.targetUnit;
        if (!target || (typeof target === "string" && !target.trim())) throw new Error("Choose the unit of the derived concentration.");
        // Unit of A / (ε·ℓ): an amount (or mass) per volume.
        const implied: UnitDefinition = { base_units: [...negated(epsUnits), ...negated(lenUnits)] };
        const F = conversionFactor(implied, target, { molecularWeight });
        const factor = F / (epsilon * pathLength);
        const outputUnit = typeof target === "string" ? target.trim() : formatUnit(toUnitDefinition(target), { style: "compact" });
        return {
            factor: factor,
            normalizedEpsilon: 1 / (factor * pathLengthCm),
            pathLengthCm,
            outputUnit,
            normalizedEpsilonUnit: `1/(${outputUnit}·cm)`,
        };
    }

    const series = params.seriesUnit;
    if (!series) throw new Error("The concentration series has no unit, so ε·ℓ·c cannot be reduced to an absorbance.");
    const seriesDef = toUnitDefinition(series);
    // ε·ℓ·c must be a pure number (after MW when the kinds differ).
    const product: UnitDefinition = { base_units: [...epsUnits, ...lenUnits, ...(seriesDef.base_units ?? [])] };
    const G = conversionFactor(product, "1", { molecularWeight });
    const factor = epsilon * pathLength * G;
    const seriesLabel = typeof series === "string" ? series.trim() : (seriesDef.name?.trim() || formatUnit(seriesDef, { style: "compact" }));
    return {
        factor: factor,
        normalizedEpsilon: factor / pathLengthCm,
        pathLengthCm,
        outputUnit: "AU",
        normalizedEpsilonUnit: `1/(${seriesLabel}·cm)`,
    };
}
