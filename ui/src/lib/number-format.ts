// src/lib/number-format.ts
//
// One place that decides how a number is shown on a chart — tooltip values,
// legend entries, axis ticks, regression equations and summary tiles.
//
// The failure it exists to prevent: `toLocaleString()` and `toFixed(n)` round
// to a fixed number of *decimal places*, so a 1.2 µM concentration stored in
// mol/L (1.2e-6) printed as "0" or "0.0000", a regression slope on such data
// read "y = 0x + 0", and a large count spilled past a fixed-width axis. Every
// formatter here works in *significant figures* and switches to scientific
// notation outside a readable fixed-point band, so the digits that carry the
// information are always the ones displayed.
//
// Dependency-free (erased type imports only), like src/lib/units.ts.

export type NumberNotation =
    /** "1.2×10⁻⁶" — for text a person reads (tooltips, legends, tables). */
    | "text"
    /** "1.2e-6" — for tight spaces (axis ticks), where width matters most. */
    | "compact";

export interface FormatNumberOptions {
    /** Significant figures (1–15). Default 4. */
    sig?: number;
    notation?: NumberNotation;
    /** Returned for null / undefined / NaN / ±Infinity. Default "—". */
    empty?: string;
}

/** Below this magnitude fixed-point needs more zeros than digits: go scientific. */
const SMALL = 1e-3;
/** At or above this magnitude a fixed-point number is too wide to scan. */
const LARGE = 1e5;

const SUPER: Record<string, string> = {
    "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", "-": "⁻",
};

function clampSig(sig: number | undefined): number {
    if (sig == null || !Number.isFinite(sig)) return 4;
    return Math.min(15, Math.max(1, Math.round(sig)));
}

/** "1.200" → "1.2", "3.000" → "3", "10" → "10". */
function trimZeros(mantissa: string): string {
    return mantissa.includes(".") ? mantissa.replace(/\.?0+$/, "") : mantissa;
}

/** Render `m × 10^e` in the requested notation. */
function scientific(mantissa: string, exponent: number, notation: NumberNotation): string {
    if (notation === "compact") return `${mantissa}e${exponent}`;
    const exp = String(exponent).split("").map((c) => SUPER[c] ?? c).join("");
    return `${mantissa}×10${exp}`;
}

/**
 * Format a number so its significant digits are always visible.
 *
 *     formatNumber(1.23456e-6)            → "1.235×10⁻⁶"
 *     formatNumber(0.000123, { notation: "compact" }) → "1.23e-4"
 *     formatNumber(0.012345)              → "0.01235"
 *     formatNumber(12345.678)             → "12350"
 *     formatNumber(123456)                → "1.235×10⁵"
 *     formatNumber(0)                     → "0"
 */
export function formatNumber(value: number | null | undefined, options: FormatNumberOptions = {}): string {
    const empty = options.empty ?? "—";
    if (value == null || typeof value !== "number" || !Number.isFinite(value)) return empty;
    if (value === 0) return "0";
    const sig = clampSig(options.sig);
    const notation = options.notation ?? "text";
    const abs = Math.abs(value);
    if (abs >= SMALL && abs < LARGE) {
        // Number(...) drops the trailing zeros toPrecision pads with, and turns
        // an exponent form ("1.235e+4") back into plain digits.
        const rounded = Number(value.toPrecision(sig));
        // Rounding can carry into the next decade (99999.9 → 1.000e+5).
        if (Math.abs(rounded) < LARGE) return String(rounded);
    }
    const [m, e] = value.toExponential(sig - 1).split("e");
    return scientific(trimZeros(m), Number(e), notation);
}

/** Decimal places needed to write `n` exactly-ish (0.25 → 2, 5 → 0). */
function decimalsOf(n: number): number {
    for (let d = 0; d <= 12; d++) {
        const scaled = n * 10 ** d;
        if (Math.abs(scaled - Math.round(scaled)) < 1e-6 * Math.max(1, Math.abs(scaled))) return d;
    }
    return 12;
}

/**
 * Format one axis tick given the spacing between ticks.
 *
 * Ticks on one axis must share a representation and must stay distinct, so
 * the number of digits is derived from the *spacing* rather than from each
 * value: with ticks every 2.5×10⁻⁷ around 1.2×10⁻⁵, a fixed one-decimal
 * mantissa printed "1.3e-5" twice. Fixed point is used while the spacing is
 * readable in it; otherwise every tick is written in scientific notation with
 * exactly enough mantissa digits to tell neighbours apart.
 */
export function formatTick(value: number, spacing: number): string {
    if (!Number.isFinite(value)) return "";
    const step = Math.abs(spacing);
    if (!Number.isFinite(step) || step === 0) return formatNumber(value, { sig: 3, notation: "compact" });
    // A tick that is zero up to float noise (0.1 + 0.2 - 0.3) is zero.
    if (Math.abs(value) < step * 1e-9) return "0";
    const abs = Math.abs(value);
    if (step >= SMALL && abs < LARGE && step < LARGE) {
        return value.toFixed(Math.min(12, decimalsOf(step)));
    }
    const stepExp = Math.floor(Math.log10(step));
    const stepMantissaDecimals = decimalsOf(step / 10 ** stepExp);
    const valueExp = Math.floor(Math.log10(abs));
    const decimals = Math.min(10, Math.max(0, valueExp - stepExp + stepMantissaDecimals));
    const [m, e] = value.toExponential(decimals).split("e");
    return scientific(m, Number(e), "compact");
}

/**
 * Pixel width an axis needs for its tick labels (tabular digits at `fontPx`),
 * clamped to a sensible band so a single odd label cannot eat the plot.
 */
export function tickLabelWidth(labels: readonly string[], fontPx = 11, min = 36, max = 96): number {
    const longest = labels.reduce((n, l) => Math.max(n, l.length), 0);
    // ~0.62em per tabular digit/sign glyph, plus tick line and margin.
    return Math.min(max, Math.max(min, Math.ceil(longest * fontPx * 0.62) + 12));
}
