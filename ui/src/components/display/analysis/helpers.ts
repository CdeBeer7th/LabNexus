// Pure helpers shared by the three analysis popovers — constants, unit and
// number formatting, and the series maths. Split from shared.tsx (which holds
// the shared *components*) so neither file mixes components with non-component
// exports, which breaks React Fast Refresh.

// Shared internals for the three analysis popovers (Convert, Integrate,
// Differentiate). These were one popover with three tabs; the tabs became
// separate entry points because they answer unrelated questions about a series
// and were only ever adjacent, never composed. Everything genuinely common —
// the preview chart, the domain picker, the unit picker, and the numeric
// helpers — lives here so the split does not fork it.

import { useEffect, useState } from "react";
import MetricConverter, { type PeakAreaResult } from "@/lib/metric-converter";
import { formatUnit } from "@/lib/units";
import { formatNumber } from "@/lib/number-format";
import type { UnitDefinition } from "@/types/enzymeml";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type AnalysisMethod = "trapezoidal" | "linear" | "polyfit" | "simpson";

/**
 * Beer-Lambert only relates absorbance and concentration, so the tab is offered
 * only for a series that is already one of the two, and the direction is fixed
 * by which one it is — there is no meaningful choice for the user to get wrong.
 */
export const DERIVABLE: Record<string, {
    direction: "absorbanceToConcentration" | "concentrationToAbsorbance";
    targetDataType: "absorbance" | "concentration";
    defaultUnit: string;
}> = {
    absorbance: {
        direction: "absorbanceToConcentration",
        targetDataType: "concentration",
        defaultUnit: "M",
    },
    concentration: {
        direction: "concentrationToAbsorbance",
        targetDataType: "absorbance",
        defaultUnit: "AU",
    },
};

export type MethodComparison = {
    method: string;
    label: string;
    area: number | null;
    r2: number | null;
    error: string | null;
};

// ---------------------------------------------------------------------------
// Constants & helpers
// ---------------------------------------------------------------------------

export const METHODS: Array<{
    id: AnalysisMethod;
    label: string;
    short: string;
    tooltip: string;
}> = [
    {
        id: "trapezoidal",
        label: "Trapezoidal",
        short: "Trapz",
        tooltip: "Robust area under the curve — recommended for noisy or irregular peaks.",
    },
    {
        id: "linear",
        label: "Linear",
        short: "Lin",
        tooltip: "Least-squares line fit; integrates the regression line over the time window.",
    },
    {
        id: "polyfit",
        label: "Polynomial",
        short: "Poly",
        tooltip: "Polynomial least-squares fit — best for smooth, well-defined peaks.",
    },
    {
        id: "simpson",
        label: "Simpson",
        short: "Simp",
        tooltip: "Simpson's rule integration; requires an odd number of data points.",
    },
];

export const INTEGRATION_TYPES = new Set(["absorbance", "fluorescence", "transmittance"]);
export const CHART_W = 360;
export const CHART_H = 130;
export const CHART_PAD = { top: 10, right: 10, bottom: 22, left: 36 };

export function useDebouncedValue<T>(value: T, delay = 180): T {
    const [debounced, setDebounced] = useState(value);
    useEffect(() => {
        const t = window.setTimeout(() => setDebounced(value), delay);
        return () => window.clearTimeout(t);
    }, [value, delay]);
    return debounced;
}

export function unitLabel(unit: UnitDefinition | string | null | undefined): string {
    if (!unit) return "—";
    if (typeof unit === "string") return unit || "—";
    if (unit.name) return unit.name;
    if (unit.base_units?.length) return formatUnit(unit) || "—";
    return "—";
}

export function unitToInput(unit: UnitDefinition | string | null | undefined): string {
    const label = unitLabel(unit);
    return label === "—" ? "" : label;
}

/**
 * Display a value in the analysis popovers. Delegates to the shared formatter
 * so these read the same as the chart tooltip; `digits` is significant
 * figures (the old fixed-decimal branch showed 0.0004567 as "0.0005").
 */
export function formatValue(n: number | null | undefined, digits = 4): string {
    return formatNumber(n, { sig: Math.max(digits, 3) });
}

export function r2BadgeClass(r2: number | null | undefined): string {
    if (r2 == null || !Number.isFinite(r2)) return "bg-muted text-muted-foreground";
    if (r2 >= 0.95) return "bg-emerald-600/15 text-emerald-700 dark:text-emerald-400 border-emerald-600/30";
    if (r2 >= 0.8) return "bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-600/30";
    return "bg-destructive/15 text-destructive border-destructive/30";
}

export function shouldSuggestBaseline(signal: number[]): boolean {
    if (signal.length < 2) return false;
    const min = Math.min(...signal);
    const max = Math.max(...signal);
    const range = max - min;
    if (range <= 0) return false;
    return Math.abs(signal[signal.length - 1] - signal[0]) / range > 0.1;
}

/**
 * Restricts a series to the closed time window [start, end].
 *
 * The window is applied by slicing the inputs *before* they reach
 * MetricConverter, not by scaling a whole-series result afterwards: none of the
 * integration methods are linear in the window (a trapezoidal sum over part of
 * a curve is not that fraction of the total, and a least-squares fit over a
 * sub-window has different coefficients entirely). Slicing is also what makes
 * the reported R² describe the fit the user is actually looking at.
 */
export function sliceDomain(
    time: number[],
    data: number[],
    start: number,
    end: number,
): { time: number[]; data: number[] } {
    const lo = Math.min(start, end);
    const hi = Math.max(start, end);
    const t: number[] = [];
    const d: number[] = [];
    for (let i = 0; i < time.length; i++) {
        if (time[i] >= lo && time[i] <= hi) {
            t.push(time[i]);
            d.push(data[i]);
        }
    }
    return { time: t, data: d };
}

export function resolveArea(result: PeakAreaResult, time: number[]): number | undefined {
    if (result.area != null && Number.isFinite(result.area)) return result.area;
    if (result.slope != null && result.intercept != null && time.length >= 2) {
        return MetricConverter.integratePolynomial(
            [result.intercept, result.slope],
            time[0],
            time[time.length - 1],
        );
    }
    return undefined;
}

export function needsMolecularWeight(fromUnit: string, toUnit: string): boolean {
    if (!fromUnit.trim() || !toUnit.trim()) return false;
    try {
        const fromSig = MetricConverter.getSignature(fromUnit);
        const toSig = MetricConverter.getSignature(toUnit);
        return (
            !MetricConverter.areCompatible(fromSig, toSig) &&
            MetricConverter.isAmountMassConvertible(fromSig, toSig)
        );
    } catch {
        return false;
    }
}

export function buildLinePath(
    xs: number[],
    ys: number[],
    xScale: (x: number) => number,
    yScale: (y: number) => number,
): string {
    if (xs.length === 0) return "";
    return xs
        .map((x, i) => `${i === 0 ? "M" : "L"}${xScale(x).toFixed(2)},${yScale(ys[i]).toFixed(2)}`)
        .join(" ");
}
