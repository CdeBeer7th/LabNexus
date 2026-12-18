// Components shared by the three analysis popovers. Non-component exports live
// in ./helpers so Fast Refresh keeps working for this file.

import { useId, useMemo, useState } from "react";
import MetricConverter from "@/lib/metric-converter";
import { describeUnitInput, suggestUnits } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { UnitDefinition } from "@/types/enzymeml";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import {
    CHART_H,
    CHART_PAD,
    CHART_W,
    buildLinePath,
    formatValue,
    sliceDomain,
    type AnalysisMethod,
} from "./helpers";

// ---------------------------------------------------------------------------
// SVG time-series chart
// ---------------------------------------------------------------------------

export type SignalChartProps = {
    time: number[];
    signal: number[];
    subtractBaseline: boolean;
    method: AnalysisMethod;
    polyDegree: number;
    /** Integration window, in the series' own time units. */
    domainStart: number;
    domainEnd: number;
};

export function SignalChart({
    time,
    signal,
    subtractBaseline,
    method,
    polyDegree,
    domainStart,
    domainEnd,
}: SignalChartProps) {
    const plot = useMemo(() => {
        if (time.length < 2) return null;

        // Everything that represents the *calculation* — the shaded area, the
        // fit, the baseline correction — is derived from the windowed series,
        // so what is drawn is what is integrated. The raw trace stays
        // full-width to keep the window in context.
        const win = sliceDomain(time, signal, domainStart, domainEnd);
        const hasWindow = win.time.length >= 2;

        const baseline = hasWindow
            ? MetricConverter.subtractLinearBaseline(win.time, win.data)
            : [];
        const processed = subtractBaseline ? baseline : win.data;
        const rawBaseline = hasWindow ? win.data.map((y, i) => y - baseline[i]) : [];

        let fitted: number[] | null = null;
        try {
            if (method === "linear" && hasWindow) {
                const { slope, intercept } = MetricConverter.linearRegression(
                    win.time,
                    processed,
                );
                fitted = win.time.map((t) => slope * t + intercept);
            } else if (method === "polyfit" && win.time.length > polyDegree) {
                const { coeffs } = MetricConverter.polyFitLeastSquares(
                    win.time,
                    processed,
                    polyDegree,
                );
                fitted = win.time.map((t) => MetricConverter.evalPolynomial(coeffs, t));
            }
        } catch {
            fitted = null;
        }

        const allY = [
            ...signal,
            ...processed,
            ...(fitted ?? []),
            ...(subtractBaseline ? rawBaseline : []),
        ];
        const xMin = time[0];
        const xMax = time[time.length - 1];
        const yMin = Math.min(...allY);
        const yMax = Math.max(...allY);
        const yPad = (yMax - yMin || 1) * 0.08;

        const innerW = CHART_W - CHART_PAD.left - CHART_PAD.right;
        const innerH = CHART_H - CHART_PAD.top - CHART_PAD.bottom;
        const xScale = (x: number) =>
            CHART_PAD.left + ((x - xMin) / (xMax - xMin || 1)) * innerW;
        const yScale = (y: number) =>
            CHART_PAD.top + innerH - ((y - (yMin - yPad)) / (yMax - yMin + 2 * yPad || 1)) * innerH;

        const areaPath = hasWindow
            ? (() => {
                  const pts = win.time.map(
                      (t, i) => `${xScale(t).toFixed(2)},${yScale(processed[i]).toFixed(2)}`,
                  );
                  const baseY = yScale(0);
                  const first = xScale(win.time[0]).toFixed(2);
                  const last = xScale(win.time[win.time.length - 1]).toFixed(2);
                  return `M${first},${baseY.toFixed(2)} L${pts.join(" L")} L${last},${baseY.toFixed(2)} Z`;
              })()
            : null;

        const clampedStart = Math.max(xMin, Math.min(domainStart, domainEnd));
        const clampedEnd = Math.min(xMax, Math.max(domainStart, domainEnd));

        return {
            xScale,
            yScale,
            xMin,
            xMax,
            yMin: yMin - yPad,
            yMax: yMax + yPad,
            windowXStart: xScale(clampedStart),
            windowXEnd: xScale(clampedEnd),
            isWindowed: clampedStart > xMin || clampedEnd < xMax,
            rawPath: buildLinePath(time, signal, xScale, yScale),
            processedPath:
                subtractBaseline && hasWindow
                    ? buildLinePath(win.time, processed, xScale, yScale)
                    : null,
            baselinePath:
                subtractBaseline && hasWindow
                    ? buildLinePath(win.time, rawBaseline, xScale, yScale)
                    : null,
            fittedPath: fitted ? buildLinePath(win.time, fitted, xScale, yScale) : null,
            areaPath,
        };
    }, [time, signal, subtractBaseline, method, polyDegree, domainStart, domainEnd]);

    if (!plot || time.length < 2) {
        return (
            <div
                className="flex h-[130px] items-center justify-center rounded-md border border-dashed bg-muted/30 text-xs text-muted-foreground"
                role="img"
                aria-label="Insufficient data for chart"
            >
                Need at least 2 data points
            </div>
        );
    }

    return (
        <svg
            viewBox={`0 0 ${CHART_W} ${CHART_H}`}
            className="w-full h-[130px] rounded-md border bg-muted/20"
            role="img"
            aria-label="Time-series signal chart"
        >
            <line
                x1={CHART_PAD.left}
                y1={CHART_H - CHART_PAD.bottom}
                x2={CHART_W - CHART_PAD.right}
                y2={CHART_H - CHART_PAD.bottom}
                className="stroke-border"
                strokeWidth={1}
            />
            <line
                x1={CHART_PAD.left}
                y1={CHART_PAD.top}
                x2={CHART_PAD.left}
                y2={CHART_H - CHART_PAD.bottom}
                className="stroke-border"
                strokeWidth={1}
            />
            <text
                x={CHART_PAD.left}
                y={CHART_H - 6}
                className="fill-muted-foreground text-[9px]"
            >
                {formatValue(plot.xMin, 2)}
            </text>
            <text
                x={CHART_W - CHART_PAD.right}
                y={CHART_H - 6}
                textAnchor="end"
                className="fill-muted-foreground text-[9px]"
            >
                {formatValue(plot.xMax, 2)}
            </text>
            <text
                x={4}
                y={CHART_PAD.top + 8}
                className="fill-muted-foreground text-[9px]"
            >
                {formatValue(plot.yMax, 2)}
            </text>

            {/*
             * Dim whatever falls outside the integration window, and mark its
             * edges, so the shaded area below reads unambiguously as "this is
             * the part being measured" rather than as the whole trace.
             */}
            {plot.isWindowed && (
                <>
                    <rect
                        x={CHART_PAD.left}
                        y={CHART_PAD.top}
                        width={Math.max(0, plot.windowXStart - CHART_PAD.left)}
                        height={CHART_H - CHART_PAD.top - CHART_PAD.bottom}
                        className="fill-muted-foreground/10"
                    />
                    <rect
                        x={plot.windowXEnd}
                        y={CHART_PAD.top}
                        width={Math.max(0, CHART_W - CHART_PAD.right - plot.windowXEnd)}
                        height={CHART_H - CHART_PAD.top - CHART_PAD.bottom}
                        className="fill-muted-foreground/10"
                    />
                    {[plot.windowXStart, plot.windowXEnd].map((x, i) => (
                        <line
                            key={i}
                            x1={x}
                            y1={CHART_PAD.top}
                            x2={x}
                            y2={CHART_H - CHART_PAD.bottom}
                            className="stroke-primary/50"
                            strokeWidth={1}
                            strokeDasharray="3 2"
                        />
                    ))}
                </>
            )}

            {plot.areaPath && <path d={plot.areaPath} className="fill-primary/10" />}
            {plot.baselinePath && (
                <path
                    d={plot.baselinePath}
                    fill="none"
                    className="stroke-muted-foreground/60"
                    strokeWidth={1.5}
                    strokeDasharray="4 3"
                />
            )}
            <path
                d={plot.rawPath}
                fill="none"
                className="stroke-foreground/70"
                strokeWidth={1.5}
            />
            {plot.processedPath && (
                <path
                    d={plot.processedPath}
                    fill="none"
                    className="stroke-primary"
                    strokeWidth={2}
                />
            )}
            {plot.fittedPath && (
                <path
                    d={plot.fittedPath}
                    fill="none"
                    className="stroke-emerald-600 dark:stroke-emerald-400"
                    strokeWidth={2}
                    strokeDasharray="6 3"
                />
            )}
        </svg>
    );
}

// ---------------------------------------------------------------------------
// Integration-window picker
// ---------------------------------------------------------------------------

/**
 * Start/end selector for the integration window, as a two-thumb slider plus
 * exact numeric entry. The slider is for finding a peak by eye; the inputs are
 * for reproducing a window someone else specified, which a slider quantised to
 * 200 steps cannot express.
 */
export function DomainSelector({
    min,
    max,
    value,
    onChange,
    pointCount,
    totalPoints,
    isWindowed,
    label = "Integration range",
}: {
    min: number;
    max: number;
    value: [number, number];
    onChange: (next: [number, number]) => void;
    pointCount: number;
    totalPoints: number;
    isWindowed: boolean;
    /** Heading, and the slider's accessible name. */
    label?: string;
}) {
    const idPrefix = useId();
    const [startText, setStartText] = useState(() => String(value[0]));
    const [endText, setEndText] = useState(() => String(value[1]));

    // Re-sync the text boxes when the domain moves from anywhere else (slider,
    // reset, a new series). Guarded on the parsed value so it doesn't fight the
    // user mid-keystroke: after typing, `value` already equals what's in the
    // box, so nothing is overwritten.
    const [lastSynced, setLastSynced] = useState<[number, number]>(value);
    if (lastSynced[0] !== value[0] || lastSynced[1] !== value[1]) {
        setLastSynced(value);
        if (parseFloat(startText) !== value[0]) setStartText(String(value[0]));
        if (parseFloat(endText) !== value[1]) setEndText(String(value[1]));
    }

    const step = (max - min) / 200 || 1;

    const commit = (edge: "start" | "end", text: string) => {
        const n = parseFloat(text);
        if (!Number.isFinite(n)) return;
        const clamped = Math.min(max, Math.max(min, n));
        onChange(
            edge === "start"
                ? [Math.min(clamped, value[1]), value[1]]
                : [value[0], Math.max(clamped, value[0])],
        );
    };

    return (
        <div className="space-y-2 rounded-md border p-3">
            <div className="flex items-center justify-between gap-2">
                <Label className="text-xs">{label}</Label>
                <div className="flex items-center gap-1.5">
                    <Badge variant="secondary" className="text-[10px] tabular-nums">
                        {pointCount}/{totalPoints} pts
                    </Badge>
                    {isWindowed && (
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-6 px-2 text-[10px]"
                            onClick={() => onChange([min, max])}
                        >
                            Full range
                        </Button>
                    )}
                </div>
            </div>

            <Slider
                min={min}
                max={max}
                step={step}
                value={value}
                onValueChange={(next) => {
                    const [a, b] = next as [number, number];
                    onChange([Math.min(a, b), Math.max(a, b)]);
                }}
                aria-label={label}
            />

            <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                    <Label htmlFor={`${idPrefix}-start`} className="text-[10px] text-muted-foreground">
                        Start
                    </Label>
                    <Input
                        id={`${idPrefix}-start`}
                        type="number"
                        inputMode="decimal"
                        value={startText}
                        min={min}
                        max={max}
                        onChange={(e) => {
                            setStartText(e.target.value);
                            commit("start", e.target.value);
                        }}
                        onBlur={() => setStartText(String(value[0]))}
                        className="h-7 font-mono text-xs"
                    />
                </div>
                <div className="space-y-1">
                    <Label htmlFor={`${idPrefix}-end`} className="text-[10px] text-muted-foreground">
                        End
                    </Label>
                    <Input
                        id={`${idPrefix}-end`}
                        type="number"
                        inputMode="decimal"
                        value={endText}
                        min={min}
                        max={max}
                        onChange={(e) => {
                            setEndText(e.target.value);
                            commit("end", e.target.value);
                        }}
                        onBlur={() => setEndText(String(value[1]))}
                        className="h-7 font-mono text-xs"
                    />
                </div>
            </div>
        </div>
    );
}

/**
 * A unit field: free text read by the unit parser in src/lib/units.ts, with
 * suggestions drawn from the same module and inline feedback on what the text
 * means. Anything the parser understands is accepted — "µmol L-1",
 * "micromolar", "mg/mL" — so there is no separate "Custom…" mode.
 *
 * `reference` narrows the suggestions to units compatible with it (and lists
 * those reachable with a molecular weight separately).
 */
export function UnitPicker({
    value,
    onChange,
    reference,
    id,
    "aria-label": ariaLabel,
    placeholder = "e.g. mM, µg/mL, AU",
    suggestions: explicit,
}: {
    value: string;
    onChange: (v: string) => void;
    reference?: UnitDefinition | string | null;
    id?: string;
    "aria-label"?: string;
    placeholder?: string;
    /** Fixed suggestion list, for quantities with no class of their own (ε, ℓ). */
    suggestions?: readonly string[];
}) {
    const listId = useId();
    const suggestions = useMemo(
        () => (explicit ? { compatible: [...explicit], withMolecularWeight: [] } : suggestUnits(reference ?? null)),
        [explicit, reference],
    );
    const check = useMemo(() => describeUnitInput(value), [value]);
    const hasText = value.trim().length > 0;

    return (
        <div className="space-y-1">
            <Input
                id={id}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                placeholder={placeholder}
                list={listId}
                spellCheck={false}
                autoComplete="off"
                aria-label={ariaLabel}
                aria-invalid={hasText && !check.ok}
                className="h-8 text-xs font-mono"
            />
            <datalist id={listId}>
                {suggestions.compatible.map((u) => (
                    <option key={u} value={u} />
                ))}
                {suggestions.withMolecularWeight.map((u) => (
                    <option key={`mw-${u}`} value={u} label={`${u} (needs molecular weight)`} />
                ))}
            </datalist>
            {hasText && (
                <p
                    className={cn(
                        "text-[10px] leading-snug",
                        check.ok ? "text-muted-foreground" : "text-destructive",
                    )}
                >
                    {check.ok
                        ? `${check.canonical} · ${check.dimensions}`
                        : check.errors[0]}
                    {check.ok && check.warnings[0] ? ` — ${check.warnings[0]}` : ""}
                </p>
            )}
        </div>
    );
}
