import type { UnitDefinition } from "@/types/enzymeml";
import { siFactor, siLabel } from "@/lib/units";
import { formatTick } from "@/lib/number-format";

/**
 * Factor to coherent SI over *all* base units (a bare "mM" is 1 mol/m³, a
 * "mg/mL" is 1 kg/m³). Unknown or absent units count as 1. The earlier
 * implementation read only the first base unit's scale.
 */
export function getUnitScaleFactor(unitDef: unknown): number {
    if (!unitDef) return 1;
    try {
        return siFactor(unitDef as UnitDefinition | string);
    } catch {
        return 1;
    }
}

/** Coherent SI label for a unit ("mol/m³" for mM), or the fallback. */
export function getSiUnitLabel(unitDef: unknown, fallback = "SI"): string {
    if (!unitDef) return fallback;
    try {
        return siLabel(unitDef as UnitDefinition | string) || fallback;
    } catch {
        return fallback;
    }
}

export function canConvertSeriesToSi(series: {
    yUnitDef?: unknown;
    unitScaleFactor?: number;
}): boolean {
    const factor = series.unitScaleFactor ?? getUnitScaleFactor(series.yUnitDef);
    return Number.isFinite(factor) && factor !== 1;
}

/** value_SI = value × factor (factor from `getUnitScaleFactor`). */
export function toSiValues(yValues: number[], factor: number): number[] {
    return yValues.map((v) => (typeof v === "number" ? v * factor : v));
}

function niceNum(range: number, round: boolean): number {
    if (!Number.isFinite(range) || range <= 0) return 1;
    const exponent = Math.floor(Math.log10(range));
    const fraction = range / 10 ** exponent;
    let niceFraction: number;
    if (round) {
        if (fraction < 1.5) niceFraction = 1;
        else if (fraction < 3) niceFraction = 2;
        else if (fraction < 7) niceFraction = 5;
        else niceFraction = 10;
    } else if (fraction <= 1) niceFraction = 1;
    else if (fraction <= 2) niceFraction = 2;
    else if (fraction <= 5) niceFraction = 5;
    else niceFraction = 10;
    return niceFraction * 10 ** exponent;
}

export type NiceAxis = {
    min: number;
    max: number;
    ticks: number[];
    tickSpacing: number;
};

export function niceAxis(min: number, max: number, maxTicks = 10): NiceAxis {
    const safeMin = Number.isFinite(min) ? min : 0;
    const safeMax = Number.isFinite(max) ? max : 1;
    if (safeMin === safeMax) {
        const upper = safeMax <= 0 ? 1 : safeMax * 1.05;
        return {
            min: 0,
            max: upper,
            ticks: [0, upper],
            tickSpacing: upper,
        };
    }
    const range = niceNum(safeMax - safeMin, false);
    const tickSpacing = niceNum(range / Math.max(maxTicks - 1, 1), true);
    const niceMin = Math.floor(safeMin / tickSpacing) * tickSpacing;
    const niceMax = Math.ceil(safeMax / tickSpacing) * tickSpacing;
    const ticks: number[] = [];
    for (let v = niceMin; v <= niceMax + tickSpacing * 0.001; v += tickSpacing) {
        ticks.push(Number(v.toPrecision(12)));
    }
    return {
        min: niceMin,
        max: niceMax,
        ticks,
        tickSpacing,
    };
}

/**
 * Axis tick label. Delegates to `formatTick` in src/lib/number-format.ts, which
 * sizes the digits from the tick spacing so neighbouring ticks never collapse
 * to the same label and sub-milli values are never rounded to zero (the
 * previous ladder printed 1.25e-5 and 1.3e-5 both as "1.3e-5", and 1.2e7 as an
 * eight-digit integer wider than the axis).
 */
export function formatAxisTick(value: number, spacing: number): string {
    return formatTick(value, spacing);
}
