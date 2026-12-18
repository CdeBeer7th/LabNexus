// Interactive chart for the Differentiate popover. Unlike SignalChart (a
// read-only picture of the integration window) this one is an input: in
// "sample" mode a click picks the nearest data point, in "range" mode a drag
// selects the fitting window.

import { useId, useMemo, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { cn } from "@/lib/utils";
import { CHART_H, CHART_PAD, CHART_W, buildLinePath, formatValue } from "./helpers";

export type SlopeMode = "points" | "sample" | "range";

/** A slope to draw as a short tangent: through (x, y) with gradient `slope`. */
export type Tangent = { x: number; y: number; slope: number };

export type SlopeChartProps = {
    time: number[];
    signal: number[];
    mode: SlopeMode;
    /** Tangents to draw (points mode: one per typed point; sample mode: the picked one). */
    tangents: Tangent[];
    /** Sample indices to emphasise — the picked point and the neighbours used. */
    highlighted?: number[];
    /** The picked sample itself, drawn larger than its neighbours. */
    selectedIndex?: number | null;
    /** Range mode: the fitting window and its least-squares line. */
    domain?: [number, number];
    fit?: { slope: number; intercept: number } | null;
    onPickSample?: (index: number) => void;
    onDomainChange?: (next: [number, number]) => void;
};

/** Index of the sample nearest `x`; `time` is sorted ascending. */
function nearestIndex(time: number[], x: number): number {
    let lo = 0;
    let hi = time.length - 1;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (time[mid] < x) lo = mid;
        else hi = mid;
    }
    return Math.abs(time[lo] - x) <= Math.abs(time[hi] - x) ? lo : hi;
}

export function SlopeChart({
    time,
    signal,
    mode,
    tangents,
    highlighted = [],
    selectedIndex = null,
    domain,
    fit,
    onPickSample,
    onDomainChange,
}: SlopeChartProps) {
    const clipId = useId();
    const svgRef = useRef<SVGSVGElement>(null);
    // The drag in progress: where it started, and the window to restore if it
    // turns out to have been a click rather than a drag.
    const dragRef = useRef<{ anchor: number; previous: [number, number] } | null>(null);

    const plot = useMemo(() => {
        if (time.length < 2) return null;
        const xMin = time[0];
        const xMax = time[time.length - 1];
        const yMin = Math.min(...signal);
        const yMax = Math.max(...signal);
        const yPad = (yMax - yMin || 1) * 0.08;
        const innerW = CHART_W - CHART_PAD.left - CHART_PAD.right;
        const innerH = CHART_H - CHART_PAD.top - CHART_PAD.bottom;
        const xScale = (x: number) =>
            CHART_PAD.left + ((x - xMin) / (xMax - xMin || 1)) * innerW;
        const yScale = (y: number) =>
            CHART_PAD.top + innerH - ((y - (yMin - yPad)) / (yMax - yMin + 2 * yPad || 1)) * innerH;
        const xInvert = (px: number) =>
            xMin + ((px - CHART_PAD.left) / innerW) * (xMax - xMin);
        return {
            xMin,
            xMax,
            yTop: yMax + yPad,
            xScale,
            yScale,
            xInvert,
            rawPath: buildLinePath(time, signal, xScale, yScale),
        };
    }, [time, signal]);

    if (!plot) {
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

    const { xMin, xMax, xScale, yScale, xInvert } = plot;
    const span = xMax - xMin;

    /** Pointer position in data x, clamped to the series. Uses the SVG's own
     *  transform so letterboxing from `preserveAspectRatio` can't skew it. */
    const toDataX = (e: ReactPointerEvent<SVGSVGElement>): number | null => {
        const svg = svgRef.current;
        const ctm = svg?.getScreenCTM();
        if (!svg || !ctm) return null;
        const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
        return Math.min(xMax, Math.max(xMin, xInvert(pt.x)));
    };

    // Dragged edges land on samples: a fitting window is really a choice of
    // which points to include, and an edge a pixel short of a sample would
    // silently drop it (and print as e.g. 2.7×10⁻⁸ in the saved label).
    const snap = (x: number) => time[nearestIndex(time, x)];

    const interactive = mode === "sample" || mode === "range";

    const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
        if (e.button !== 0) return;
        const x = toDataX(e);
        if (x == null) return;
        if (mode === "sample") {
            onPickSample?.(nearestIndex(time, x));
        } else if (mode === "range" && domain && onDomainChange) {
            e.currentTarget.setPointerCapture(e.pointerId);
            dragRef.current = { anchor: x, previous: domain };
            const t = snap(x);
            onDomainChange([t, t]);
        }
    };

    const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
        const drag = dragRef.current;
        if (!drag || !onDomainChange) return;
        const x = toDataX(e);
        if (x == null) return;
        const a = snap(drag.anchor);
        const b = snap(x);
        onDomainChange([Math.min(a, b), Math.max(a, b)]);
    };

    const endDrag = (e: ReactPointerEvent<SVGSVGElement>) => {
        const drag = dragRef.current;
        if (!drag) return;
        dragRef.current = null;
        const x = toDataX(e) ?? drag.anchor;
        // A click, or a drag that snaps both ends to the same sample, would
        // leave a one-point window; keep the previous selection instead.
        if (Math.abs(x - drag.anchor) < span * 0.01 || snap(x) === snap(drag.anchor)) {
            onDomainChange?.(drag.previous);
        }
    };

    // Tangents are drawn over ±10 % of the x range, then clipped to the plot.
    const half = span * 0.1;
    const plotW = CHART_W - CHART_PAD.left - CHART_PAD.right;
    const plotH = CHART_H - CHART_PAD.top - CHART_PAD.bottom;

    const lo = domain ? Math.max(xMin, Math.min(domain[0], domain[1])) : xMin;
    const hi = domain ? Math.min(xMax, Math.max(domain[0], domain[1])) : xMax;

    const highlightSet = new Set(highlighted);

    return (
        <svg
            ref={svgRef}
            viewBox={`0 0 ${CHART_W} ${CHART_H}`}
            className={cn(
                "w-full h-[130px] rounded-md border bg-muted/20 select-none",
                interactive && "cursor-crosshair touch-none",
            )}
            role="img"
            aria-label={
                mode === "sample"
                    ? "Signal chart — click a data point to take its slope"
                    : mode === "range"
                      ? "Signal chart — drag across it to choose the fitting range"
                      : "Signal chart with the slope at each chosen point"
            }
            onPointerDown={interactive ? onPointerDown : undefined}
            onPointerMove={mode === "range" ? onPointerMove : undefined}
            onPointerUp={mode === "range" ? endDrag : undefined}
            onPointerCancel={mode === "range" ? endDrag : undefined}
        >
            <defs>
                <clipPath id={clipId}>
                    <rect x={CHART_PAD.left} y={CHART_PAD.top} width={plotW} height={plotH} />
                </clipPath>
            </defs>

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
            <text x={CHART_PAD.left} y={CHART_H - 6} className="fill-muted-foreground text-[9px]">
                {formatValue(xMin, 2)}
            </text>
            <text
                x={CHART_W - CHART_PAD.right}
                y={CHART_H - 6}
                textAnchor="end"
                className="fill-muted-foreground text-[9px]"
            >
                {formatValue(xMax, 2)}
            </text>
            <text x={4} y={CHART_PAD.top + 8} className="fill-muted-foreground text-[9px]">
                {formatValue(plot.yTop, 2)}
            </text>

            {mode === "range" && domain && (
                <>
                    <rect
                        x={CHART_PAD.left}
                        y={CHART_PAD.top}
                        width={Math.max(0, xScale(lo) - CHART_PAD.left)}
                        height={plotH}
                        className="fill-muted-foreground/10"
                    />
                    <rect
                        x={xScale(hi)}
                        y={CHART_PAD.top}
                        width={Math.max(0, CHART_W - CHART_PAD.right - xScale(hi))}
                        height={plotH}
                        className="fill-muted-foreground/10"
                    />
                    <rect
                        x={xScale(lo)}
                        y={CHART_PAD.top}
                        width={Math.max(0, xScale(hi) - xScale(lo))}
                        height={plotH}
                        className="fill-primary/10"
                    />
                    {[lo, hi].map((x, i) => (
                        <line
                            key={i}
                            x1={xScale(x)}
                            y1={CHART_PAD.top}
                            x2={xScale(x)}
                            y2={CHART_H - CHART_PAD.bottom}
                            className="stroke-primary/60"
                            strokeWidth={1}
                            strokeDasharray="3 2"
                        />
                    ))}
                </>
            )}

            <path d={plot.rawPath} fill="none" className="stroke-foreground/70" strokeWidth={1.5} />

            {/* Samples are drawn as dots wherever picking one is the task, or
                when there are few enough that they read as points at all. */}
            {(mode === "sample" || time.length <= 60) &&
                time.map((t, i) =>
                    highlightSet.has(i) ? null : (
                        <circle
                            key={i}
                            cx={xScale(t)}
                            cy={yScale(signal[i])}
                            r={1.6}
                            className={
                                mode === "range" && t >= lo && t <= hi
                                    ? "fill-primary"
                                    : "fill-foreground/45"
                            }
                        />
                    ),
                )}

            <g clipPath={`url(#${clipId})`}>
                {mode === "range" && fit && hi > lo && (
                    <line
                        x1={xScale(lo)}
                        y1={yScale(fit.slope * lo + fit.intercept)}
                        x2={xScale(hi)}
                        y2={yScale(fit.slope * hi + fit.intercept)}
                        className="stroke-emerald-600 dark:stroke-emerald-400"
                        strokeWidth={2}
                    />
                )}
                {tangents.map((tg, i) => (
                    <line
                        key={i}
                        x1={xScale(tg.x - half)}
                        y1={yScale(tg.y - tg.slope * half)}
                        x2={xScale(tg.x + half)}
                        y2={yScale(tg.y + tg.slope * half)}
                        className="stroke-emerald-600 dark:stroke-emerald-400"
                        strokeWidth={1.75}
                        strokeDasharray="5 3"
                    />
                ))}
            </g>

            {highlighted.map((i) =>
                time[i] == null ? null : (
                    <circle
                        key={i}
                        cx={xScale(time[i])}
                        cy={yScale(signal[i])}
                        r={i === selectedIndex ? 4 : 3}
                        className={
                            i === selectedIndex
                                ? "fill-primary stroke-background"
                                : "fill-background stroke-primary"
                        }
                        strokeWidth={1.5}
                    />
                ),
            )}
            {mode === "points" &&
                tangents.map((tg, i) => (
                    <circle
                        key={`p${i}`}
                        cx={xScale(tg.x)}
                        cy={yScale(tg.y)}
                        r={3}
                        className="fill-primary stroke-background"
                        strokeWidth={1.5}
                    />
                ))}
        </svg>
    );
}
