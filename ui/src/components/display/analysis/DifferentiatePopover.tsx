import { useMemo, useState } from "react";
import { AlertTriangle, ChevronLeft, ChevronRight, Plus, TrendingUp, X } from "lucide-react";
import MetricConverter from "@/lib/metric-converter";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
    Popover,
    PopoverContent,
    PopoverDescription,
    PopoverHeader,
    PopoverTitle,
    PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { DomainSelector } from "./shared";
import { SlopeChart, type SlopeMode, type Tangent } from "./SlopeChart";
import { formatValue, r2BadgeClass, sliceDomain, unitToInput } from "./helpers";
import type { AnalysisParameterResult, AnalysisPopoverChrome } from "./types";

export type DifferentiatePopoverProps = AnalysisPopoverChrome & {
    /** Keeps a slope as a labelled EnzymeML Parameter. */
    onSaveParameter?: (result: AnalysisParameterResult) => void;
    /** Time unit of the series, used to label the rate's unit. */
    timeUnit?: string;
};

const MODE_HINT: Record<SlopeMode, string> = {
    points: "Slope at typed times, interpolated between the per-sample slopes.",
    sample: "Click a data point. Its slope comes from the parabola through it and its two neighbours.",
    range: "Drag across the chart to choose a range. Its slope is the least-squares line through every point inside it.",
};

/** y of the series at x, linearly interpolated (clamped to the end samples). */
function valueAt(time: number[], data: number[], x: number): number {
    const n = time.length;
    if (x <= time[0]) return data[0];
    if (x >= time[n - 1]) return data[n - 1];
    let hi = 1;
    while (hi < n - 1 && time[hi] < x) hi++;
    const lo = hi - 1;
    const span = time[hi] - time[lo];
    return span === 0 ? data[lo] : data[lo] + ((x - time[lo]) / span) * (data[hi] - data[lo]);
}

/**
 * Slope dy/dx of a series, three ways.
 *
 * The counterpart to Integrate: where that answers "how much in total", this
 * answers "how fast". *Points* quotes the rate at typed times (t=0 for an
 * initial rate), *Sample ±1* at one measured point using only it and its two
 * neighbours, and *Range* fits a straight line over a window dragged on the
 * chart — the usual way an initial rate is read off the linear phase.
 */
export function DifferentiatePopover({
    measurementData,
    onSaveParameter,
    timeUnit,
    trigger,
    className,
    popoverAlign = "end",
    popoverSide = "bottom",
    defaultOpen = false,
}: DifferentiatePopoverProps) {
    const { species_id, data_type, time, data, data_unit } = measurementData;
    const unitStr = unitToInput(data_unit);
    const hasSeries = time.length === data.length && time.length >= 2;
    const n = time.length;

    const tMin = hasSeries ? time[0] : 0;
    const tMax = hasSeries ? time[n - 1] : 0;

    const [open, setOpen] = useState(defaultOpen);
    const [mode, setMode] = useState<SlopeMode>("points");
    // Seeded with the first sample: an initial rate is by far the most common
    // thing wanted here, and it saves the user typing the number they can see
    // on the axis anyway.
    const [points, setPoints] = useState<string[]>([String(tMin)]);
    const [labels, setLabels] = useState<string[]>([""]);
    const [sampleIndex, setSampleIndex] = useState(0);
    const [sampleLabel, setSampleLabel] = useState("");
    const [domain, setDomain] = useState<[number, number]>([tMin, tMax]);
    const [rangeLabel, setRangeLabel] = useState("");

    // Re-seed when the series changes (a different chart selection), adjusted
    // during render so a stale selection is never committed and then fixed.
    const [seededFor, setSeededFor] = useState<[number, number, number]>([tMin, tMax, n]);
    if (seededFor[0] !== tMin || seededFor[1] !== tMax || seededFor[2] !== n) {
        setSeededFor([tMin, tMax, n]);
        setPoints([String(tMin)]);
        setLabels([""]);
        setSampleIndex(0);
        setSampleLabel("");
        setDomain([tMin, tMax]);
        setRangeLabel("");
    }

    const rateUnit = unitStr ? `${unitStr}/${timeUnit || "time"}` : "";

    // Per-sample three-point slopes, shared by points and sample mode.
    const sampleSlopes = useMemo(() => {
        if (!hasSeries) return null;
        try {
            return MetricConverter.derivativeSeries(time, data);
        } catch {
            return null;
        }
    }, [time, data, hasSeries]);

    // ── points mode ────────────────────────────────────────────────────────
    const rows = useMemo(() => {
        if (!hasSeries) return [];
        return points.map((raw) => {
            const x = parseFloat(raw);
            if (!Number.isFinite(x)) {
                return { raw, x: null, slope: null, clamped: false };
            }
            try {
                const [slope] = MetricConverter.derivativeAt(time, data, [x]);
                return {
                    raw,
                    x,
                    slope,
                    // Outside the sampled range the slope is the endpoint's, not
                    // an extrapolation — say so rather than quoting it as if it
                    // were measured there.
                    clamped: x < tMin || x > tMax,
                };
            } catch {
                return { raw, x, slope: null, clamped: false };
            }
        });
    }, [points, time, data, hasSeries, tMin, tMax]);

    const addPoint = () => {
        setPoints((p) => [...p, String(tMax)]);
        setLabels((l) => [...l, ""]);
    };
    const removePoint = (i: number) => {
        setPoints((p) => p.filter((_, j) => j !== i));
        setLabels((l) => l.filter((_, j) => j !== i));
    };
    const setPoint = (i: number, v: string) =>
        setPoints((p) => p.map((x, j) => (j === i ? v : x)));
    const setLabelAt = (i: number, v: string) =>
        setLabels((l) => l.map((x, j) => (j === i ? v : x)));

    // ── sample mode ────────────────────────────────────────────────────────
    const sample = useMemo(() => {
        if (!hasSeries || !sampleSlopes) return null;
        const i = Math.min(Math.max(sampleIndex, 0), n - 1);
        // The window derivativeSeries uses: centred on interior points, the
        // nearest three at either end (one-sided), both points when n = 2.
        const centre = n === 2 ? 0 : i === 0 ? 1 : i === n - 1 ? n - 2 : i;
        const used = n === 2 ? [0, 1] : [centre - 1, centre, centre + 1];
        return { i, x: time[i], y: data[i], slope: sampleSlopes[i], used, oneSided: n > 2 && centre !== i };
    }, [hasSeries, sampleSlopes, sampleIndex, n, time, data]);

    // ── range mode ─────────────────────────────────────────────────────────
    const rangeFit = useMemo(() => {
        if (!hasSeries) return null;
        const win = sliceDomain(time, data, domain[0], domain[1]);
        const count = win.time.length;
        if (count < 2) return { count, slope: null, intercept: 0, r2: null, stderr: null };
        try {
            const { slope, intercept, r2 } = MetricConverter.linearRegression(win.time, win.data);
            // Standard error of the slope: needs a residual degree of freedom.
            let stderr: number | null = null;
            if (count > 2) {
                const meanX = win.time.reduce((a, b) => a + b, 0) / count;
                let sxx = 0;
                let ssRes = 0;
                for (let k = 0; k < count; k++) {
                    sxx += (win.time[k] - meanX) ** 2;
                    ssRes += (win.data[k] - (slope * win.time[k] + intercept)) ** 2;
                }
                stderr = sxx > 0 ? Math.sqrt(ssRes / (count - 2) / sxx) : null;
            }
            return { count, slope, intercept, r2, stderr };
        } catch {
            return { count, slope: null, intercept: 0, r2: null, stderr: null };
        }
    }, [hasSeries, time, data, domain]);

    const rangeLo = Math.min(domain[0], domain[1]);
    const rangeHi = Math.max(domain[0], domain[1]);

    // ── chart overlay ──────────────────────────────────────────────────────
    const tangents: Tangent[] = useMemo(() => {
        if (!hasSeries) return [];
        if (mode === "points") {
            return rows
                .filter((r) => r.x != null && r.slope != null && !r.clamped)
                .map((r) => ({ x: r.x!, y: valueAt(time, data, r.x!), slope: r.slope! }));
        }
        if (mode === "sample" && sample) return [{ x: sample.x, y: sample.y, slope: sample.slope }];
        return [];
    }, [hasSeries, mode, rows, sample, time, data]);

    // ── saving ─────────────────────────────────────────────────────────────
    const save = (result: Omit<AnalysisParameterResult, "speciesId" | "kind" | "unit">) =>
        onSaveParameter?.({ speciesId: species_id, kind: "slope", unit: rateUnit, ...result });

    const savePoints = () => {
        rows.forEach((row, i) => {
            if (row.slope == null || row.x == null) return;
            save({
                label: labels[i].trim() || `Rate at t=${formatValue(row.x, 4)}`,
                value: row.slope,
                at: { point: row.x },
            });
        });
        setOpen(false);
    };

    const saveSample = () => {
        if (!sample) return;
        save({
            label: sampleLabel.trim() || `Rate at t=${formatValue(sample.x, 4)}`,
            value: sample.slope,
            at: { point: sample.x },
        });
        setOpen(false);
    };

    const saveRange = () => {
        if (rangeFit?.slope == null) return;
        save({
            label:
                rangeLabel.trim() ||
                `Rate over ${formatValue(rangeLo, 4)}–${formatValue(rangeHi, 4)}`,
            value: rangeFit.slope,
            at: { start: rangeLo, end: rangeHi },
        });
        setOpen(false);
    };

    const pointsSaveable = rows.filter((r) => r.slope != null).length;

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                {trigger ?? (
                    <Button
                        variant="outline"
                        size="sm"
                        className={cn("gap-1.5", className)}
                        aria-label="Calculate the slope of the series"
                    >
                        <TrendingUp className="size-3.5" />
                        Differentiate
                    </Button>
                )}
            </PopoverTrigger>
            <PopoverContent
                className="w-[min(420px,calc(100vw-2rem))] p-0"
                align={popoverAlign}
                side={popoverSide}
                sideOffset={6}
            >
                <div className="flex flex-col max-h-[min(85vh,640px)] overflow-hidden">
                    <PopoverHeader className="px-4 pt-4 pb-2 space-y-2">
                        <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                                <PopoverTitle className="text-sm font-semibold truncate">
                                    {species_id}
                                </PopoverTitle>
                                <PopoverDescription className="text-xs">
                                    Slope of the series
                                </PopoverDescription>
                            </div>
                            <div className="flex flex-wrap gap-1 shrink-0">
                                <Badge variant="secondary" className="text-[10px]">
                                    {data_type}
                                </Badge>
                                {rateUnit && (
                                    <Badge variant="outline" className="text-[10px] font-mono">
                                        {rateUnit}
                                    </Badge>
                                )}
                            </div>
                        </div>
                    </PopoverHeader>

                    <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-3">
                        {!hasSeries ? (
                            <div className="flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                                <AlertTriangle className="size-3.5 shrink-0" />
                                Need at least 2 time-series points to differentiate.
                            </div>
                        ) : (
                            <>
                                <ToggleGroup
                                    type="single"
                                    variant="outline"
                                    size="sm"
                                    value={mode}
                                    onValueChange={(v) => v && setMode(v as SlopeMode)}
                                    className="w-full"
                                    aria-label="How to take the slope"
                                >
                                    <ToggleGroupItem value="points" className="flex-1 text-xs">
                                        Points
                                    </ToggleGroupItem>
                                    <ToggleGroupItem value="sample" className="flex-1 text-xs">
                                        Sample ±1
                                    </ToggleGroupItem>
                                    <ToggleGroupItem value="range" className="flex-1 text-xs">
                                        Range
                                    </ToggleGroupItem>
                                </ToggleGroup>

                                <SlopeChart
                                    time={time}
                                    signal={data}
                                    mode={mode}
                                    tangents={tangents}
                                    highlighted={mode === "sample" && sample ? sample.used : []}
                                    selectedIndex={mode === "sample" && sample ? sample.i : null}
                                    domain={domain}
                                    fit={
                                        mode === "range" && rangeFit?.slope != null
                                            ? { slope: rangeFit.slope, intercept: rangeFit.intercept }
                                            : null
                                    }
                                    onPickSample={setSampleIndex}
                                    onDomainChange={setDomain}
                                />

                                <p className="text-[11px] text-muted-foreground leading-snug">
                                    {MODE_HINT[mode]} Range{" "}
                                    <span className="font-mono">
                                        {formatValue(tMin, 3)}–{formatValue(tMax, 3)}
                                    </span>
                                    .
                                </p>

                                {mode === "points" && (
                                    <>
                                        <Table>
                                            <TableHeader>
                                                <TableRow>
                                                    <TableHead className="h-7 text-[10px]">
                                                        Point
                                                    </TableHead>
                                                    <TableHead className="h-7 text-[10px]">
                                                        Label
                                                    </TableHead>
                                                    <TableHead className="h-7 text-[10px] text-right">
                                                        Slope
                                                    </TableHead>
                                                    <TableHead className="h-7 w-8" />
                                                </TableRow>
                                            </TableHeader>
                                            <TableBody>
                                                {rows.map((row, i) => (
                                                    <TableRow key={i}>
                                                        <TableCell className="py-1 align-top">
                                                            <Input
                                                                type="number"
                                                                inputMode="decimal"
                                                                value={row.raw}
                                                                onChange={(e) =>
                                                                    setPoint(i, e.target.value)
                                                                }
                                                                className="h-7 w-20 font-mono text-xs"
                                                                aria-label={`Point ${i + 1}`}
                                                            />
                                                        </TableCell>
                                                        <TableCell className="py-1 align-top">
                                                            <Input
                                                                value={labels[i] ?? ""}
                                                                onChange={(e) =>
                                                                    setLabelAt(i, e.target.value)
                                                                }
                                                                placeholder={
                                                                    row.x != null
                                                                        ? `Rate at t=${formatValue(row.x, 3)}`
                                                                        : "Label"
                                                                }
                                                                className="h-7 text-xs"
                                                                aria-label={`Label ${i + 1}`}
                                                            />
                                                        </TableCell>
                                                        <TableCell className="py-1 text-right align-top">
                                                            <span className="font-mono text-xs tabular-nums">
                                                                {row.slope == null
                                                                    ? "—"
                                                                    : formatValue(row.slope, 4)}
                                                            </span>
                                                            {row.clamped && (
                                                                <p className="text-[9px] text-amber-600 dark:text-amber-400">
                                                                    outside range
                                                                </p>
                                                            )}
                                                        </TableCell>
                                                        <TableCell className="py-1 align-top">
                                                            {rows.length > 1 && (
                                                                <Button
                                                                    type="button"
                                                                    variant="ghost"
                                                                    size="icon"
                                                                    className="size-6"
                                                                    onClick={() => removePoint(i)}
                                                                    aria-label={`Remove point ${i + 1}`}
                                                                >
                                                                    <X className="size-3" />
                                                                </Button>
                                                            )}
                                                        </TableCell>
                                                    </TableRow>
                                                ))}
                                            </TableBody>
                                        </Table>

                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            className="w-full h-8 text-xs"
                                            onClick={addPoint}
                                        >
                                            <Plus className="mr-1 size-3.5" />
                                            Add point
                                        </Button>
                                    </>
                                )}

                                {mode === "sample" && sample && (
                                    <div className="space-y-2 rounded-md border p-3">
                                        <div className="flex items-center justify-between gap-2">
                                            <Label className="text-xs">Data point</Label>
                                            <div className="flex items-center gap-1">
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon"
                                                    className="size-6"
                                                    onClick={() => setSampleIndex(Math.max(0, sample.i - 1))}
                                                    disabled={sample.i === 0}
                                                    aria-label="Previous data point"
                                                >
                                                    <ChevronLeft className="size-3.5" />
                                                </Button>
                                                <Badge
                                                    variant="secondary"
                                                    className="text-[10px] tabular-nums"
                                                    aria-live="polite"
                                                >
                                                    {sample.i + 1}/{n}
                                                </Badge>
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon"
                                                    className="size-6"
                                                    onClick={() => setSampleIndex(Math.min(n - 1, sample.i + 1))}
                                                    disabled={sample.i === n - 1}
                                                    aria-label="Next data point"
                                                >
                                                    <ChevronRight className="size-3.5" />
                                                </Button>
                                            </div>
                                        </div>
                                        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
                                            <dt className="text-muted-foreground">At</dt>
                                            <dd className="font-mono tabular-nums">
                                                t = {formatValue(sample.x, 4)}
                                            </dd>
                                            <dt className="text-muted-foreground">Uses</dt>
                                            <dd className="font-mono tabular-nums">
                                                t = {sample.used.map((k) => formatValue(time[k], 3)).join(", ")}
                                                {sample.oneSided && (
                                                    <span className="ml-1 font-sans text-[10px] text-amber-600 dark:text-amber-400">
                                                        (one-sided at the end)
                                                    </span>
                                                )}
                                            </dd>
                                            <dt className="text-muted-foreground">Slope</dt>
                                            <dd className="font-mono tabular-nums font-medium">
                                                {formatValue(sample.slope, 4)}
                                                {rateUnit && (
                                                    <span className="ml-1 text-muted-foreground font-normal">
                                                        {rateUnit}
                                                    </span>
                                                )}
                                            </dd>
                                        </dl>
                                        <Input
                                            value={sampleLabel}
                                            onChange={(e) => setSampleLabel(e.target.value)}
                                            placeholder={`Rate at t=${formatValue(sample.x, 3)}`}
                                            className="h-7 text-xs"
                                            aria-label="Label"
                                        />
                                    </div>
                                )}

                                {mode === "range" && rangeFit && (
                                    <>
                                        <DomainSelector
                                            label="Fitting range"
                                            min={tMin}
                                            max={tMax}
                                            value={[rangeLo, rangeHi]}
                                            onChange={setDomain}
                                            pointCount={rangeFit.count}
                                            totalPoints={n}
                                            isWindowed={rangeLo > tMin || rangeHi < tMax}
                                        />
                                        <div className="space-y-2 rounded-md border p-3">
                                            {rangeFit.slope == null ? (
                                                <p className="flex items-center gap-2 text-xs text-amber-700 dark:text-amber-300">
                                                    <AlertTriangle className="size-3.5 shrink-0" />
                                                    The range needs at least 2 data points.
                                                </p>
                                            ) : (
                                                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
                                                    <dt className="text-muted-foreground">Slope</dt>
                                                    <dd className="font-mono tabular-nums font-medium">
                                                        {formatValue(rangeFit.slope, 4)}
                                                        {rangeFit.stderr != null && (
                                                            <span className="font-normal text-muted-foreground">
                                                                {" "}± {formatValue(rangeFit.stderr, 2)}
                                                            </span>
                                                        )}
                                                        {rateUnit && (
                                                            <span className="ml-1 text-muted-foreground font-normal">
                                                                {rateUnit}
                                                            </span>
                                                        )}
                                                    </dd>
                                                    <dt className="text-muted-foreground">Fit</dt>
                                                    <dd className="flex items-center gap-1.5">
                                                        {rangeFit.r2 != null && (
                                                            <Badge
                                                                variant="outline"
                                                                className={cn(
                                                                    "text-[10px] tabular-nums",
                                                                    r2BadgeClass(rangeFit.r2),
                                                                )}
                                                            >
                                                                R² {formatValue(rangeFit.r2, 4)}
                                                            </Badge>
                                                        )}
                                                        <span className="text-[10px] text-muted-foreground">
                                                            {rangeFit.count} points
                                                            {rangeFit.count === 2 && " — no error estimate"}
                                                        </span>
                                                    </dd>
                                                </dl>
                                            )}
                                            <Input
                                                value={rangeLabel}
                                                onChange={(e) => setRangeLabel(e.target.value)}
                                                placeholder={`Rate over ${formatValue(rangeLo, 3)}–${formatValue(rangeHi, 3)}`}
                                                className="h-7 text-xs"
                                                aria-label="Label"
                                            />
                                        </div>
                                    </>
                                )}
                            </>
                        )}
                    </div>

                    {onSaveParameter && hasSeries && (
                        <>
                            <Separator />
                            <div className="px-4 py-3">
                                {mode === "points" ? (
                                    <Button
                                        size="sm"
                                        className="w-full"
                                        onClick={savePoints}
                                        disabled={pointsSaveable === 0}
                                    >
                                        Save {pointsSaveable} as parameter
                                        {pointsSaveable === 1 ? "" : "s"}
                                    </Button>
                                ) : (
                                    <Button
                                        size="sm"
                                        className="w-full"
                                        onClick={mode === "sample" ? saveSample : saveRange}
                                        disabled={
                                            mode === "sample" ? !sample : rangeFit?.slope == null
                                        }
                                    >
                                        Save as parameter
                                    </Button>
                                )}
                            </div>
                        </>
                    )}
                </div>
            </PopoverContent>
        </Popover>
    );
}
