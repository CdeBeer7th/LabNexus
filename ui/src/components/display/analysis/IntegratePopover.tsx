import { useCallback, useMemo, useState } from "react";
import { Activity, AlertTriangle, Check, ChevronDown, Info } from "lucide-react";
import MetricConverter, { type PeakAreaResult } from "@/lib/metric-converter";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
    Collapsible,
    CollapsibleContent,
    CollapsibleTrigger,
} from "@/components/ui/collapsible";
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
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Slider } from "@/components/ui/slider";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "@/components/ui/tooltip";
import {
    DomainSelector,
    SignalChart,
} from "./shared";
import {
    METHODS,
    formatValue,
    r2BadgeClass,
    resolveArea,
    shouldSuggestBaseline,
    sliceDomain,
    unitToInput,
    useDebouncedValue,
    type AnalysisMethod,
    type MethodComparison,
} from "./helpers";
import type {
    AnalysisParameterResult,
    AnalysisPopoverChrome,
    PeakAnalysisApplyResult,
} from "./types";

export type IntegratePopoverProps = AnalysisPopoverChrome & {
    /** Records the area as a `peakarea` MeasurementData. */
    onApply?: (result: PeakAnalysisApplyResult) => void;
    /** Keeps the area as a labelled EnzymeML Parameter. */
    onSaveParameter?: (result: AnalysisParameterResult) => void;
};

const INTEGRATION_TYPES = new Set(["absorbance", "fluorescence", "transmittance"]);

/**
 * Area under the curve, over a window the user chooses.
 *
 * One of the three popovers the old combined analysis popover was split into.
 * Integration and unit conversion were adjacent tabs but never composed: you
 * either want a number out of a curve or you want the same number in different
 * units, and pretending they were one control meant every integration control
 * (method, baseline, polynomial degree, range) was in scope while converting.
 */
export function IntegratePopover({
    measurementData,
    onApply,
    onSaveParameter,
    trigger,
    className,
    popoverAlign = "end",
    popoverSide = "bottom",
    defaultOpen = false,
}: IntegratePopoverProps) {
    const { species_id, data_type, time, data, data_unit } = measurementData;
    const unitStr = unitToInput(data_unit);
    const isPeakAreaType = data_type === "peakarea";
    const canIntegrate =
        INTEGRATION_TYPES.has(data_type) && time.length > 0 && data.length > 0;
    const hasSeries = time.length === data.length && time.length >= 2;

    const [open, setOpen] = useState(defaultOpen);
    const [method, setMethod] = useState<AnalysisMethod>("trapezoidal");
    const [subtractBaseline, setSubtractBaseline] = useState(false);
    const [polyDegree, setPolyDegree] = useState(2);
    const [estimating, setEstimating] = useState(false);
    const [result, setResult] = useState<PeakAreaResult | null>(null);
    const [areaValue, setAreaValue] = useState<number | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [warnings, setWarnings] = useState<string[]>([]);
    const [comparisons, setComparisons] = useState<MethodComparison[] | null>(null);
    const [showCompare, setShowCompare] = useState(false);
    const [label, setLabel] = useState("");

    const tMin = hasSeries ? time[0] : 0;
    const tMax = hasSeries ? time[time.length - 1] : 0;
    const [domain, setDomain] = useState<[number, number]>([tMin, tMax]);
    const [domainBounds, setDomainBounds] = useState<[number, number]>([tMin, tMax]);
    if (domainBounds[0] !== tMin || domainBounds[1] !== tMax) {
        setDomainBounds([tMin, tMax]);
        setDomain([tMin, tMax]);
    }

    const windowed = useMemo(
        () => sliceDomain(time, data, domain[0], domain[1]),
        [time, data, domain],
    );
    const windowHasEnoughPoints = windowed.time.length >= 2;
    const isWindowed = domain[0] > tMin || domain[1] < tMax;

    const baselineSuggested = useMemo(() => shouldSuggestBaseline(data), [data]);
    const debouncedMethod = useDebouncedValue(method);
    const debouncedBaseline = useDebouncedValue(subtractBaseline);
    const debouncedDegree = useDebouncedValue(polyDegree);
    const debouncedDomain = useDebouncedValue(domain);

    // A pre-recorded `peakarea` series already *is* the answer; there is
    // nothing to integrate, so show the stored value rather than a calculator.
    const recordedArea = isPeakAreaType ? (data[0] ?? null) : null;
    const displayedArea = isPeakAreaType ? recordedArea : areaValue;

    const runEstimate = useCallback(() => {
        setEstimating(true);
        setError(null);
        setWarnings([]);
        setComparisons(null);
        setShowCompare(false);

        window.setTimeout(() => {
            try {
                if (!windowHasEnoughPoints) {
                    throw new Error(
                        "The selected range contains fewer than 2 data points — widen it to calculate an area.",
                    );
                }
                const est = MetricConverter.estimatePeakArea(
                    windowed.time,
                    windowed.data,
                    { method, subtractBaseline, degree: polyDegree },
                );
                const area = resolveArea(est, windowed.time);
                if (area == null || !Number.isFinite(area)) {
                    throw new Error("Could not compute the area for the selected method.");
                }
                const next: string[] = [];
                if (area < 0)
                    next.push("Negative area — check baseline correction or data quality.");
                if (method === "simpson" && windowed.time.length % 2 === 0)
                    next.push("Simpson's rule works best with an odd number of points.");
                if (method === "polyfit" && (est.r2 == null || est.r2 < 0.8))
                    next.push(
                        "Low polynomial fit quality — trapezoidal may be more reliable for noisy data.",
                    );
                if (isWindowed)
                    next.push(
                        `Area covers ${formatValue(domain[0], 3)}–${formatValue(domain[1], 3)} only (${windowed.time.length} of ${time.length} points).`,
                    );
                setResult(est);
                setAreaValue(area);
                setWarnings(next);
            } catch (e) {
                setResult(null);
                setAreaValue(null);
                setError(e instanceof Error ? e.message : "Estimation failed");
            } finally {
                setEstimating(false);
            }
        }, 0);
    }, [
        windowed,
        windowHasEnoughPoints,
        isWindowed,
        domain,
        time.length,
        method,
        subtractBaseline,
        polyDegree,
    ]);

    const runCompare = useCallback(() => {
        setComparisons(
            METHODS.map((m) => {
                try {
                    const est = MetricConverter.estimatePeakArea(
                        windowed.time,
                        windowed.data,
                        { method: m.id, subtractBaseline, degree: polyDegree },
                    );
                    const area = resolveArea(est, windowed.time);
                    return {
                        method: m.id,
                        label: m.label,
                        area: area ?? null,
                        r2: est.r2 ?? null,
                        error: area != null && area < 0 ? "Negative area" : null,
                    };
                } catch (e) {
                    return {
                        method: m.id,
                        label: m.label,
                        area: null,
                        r2: null,
                        error: e instanceof Error ? e.message : "Failed",
                    };
                }
            }),
        );
        setShowCompare(true);
    }, [windowed, subtractBaseline, polyDegree]);

    const areaUnit = unitStr ? `${unitStr}·time` : "";

    const handleApply = () => {
        if (displayedArea == null || !Number.isFinite(displayedArea)) return;
        onApply?.({
            area: displayedArea,
            method: result?.method ?? (isPeakAreaType ? "recorded" : method),
            r2: result?.r2,
            unit: unitStr,
            baselineCorrected: result?.baselineCorrected ?? subtractBaseline,
            warnings,
            domainStart: isPeakAreaType ? tMin : domain[0],
            domainEnd: isPeakAreaType ? tMax : domain[1],
            pointsUsed: isPeakAreaType ? data.length : windowed.time.length,
            windowed: isPeakAreaType ? false : isWindowed,
        });
        setOpen(false);
    };

    const handleSaveParameter = () => {
        if (displayedArea == null || !Number.isFinite(displayedArea)) return;
        onSaveParameter?.({
            speciesId: species_id,
            kind: "area",
            label: label.trim() || `Area ${formatValue(domain[0], 3)}–${formatValue(domain[1], 3)}`,
            value: displayedArea,
            unit: areaUnit,
            at: { start: domain[0], end: domain[1] },
        });
        setOpen(false);
    };

    const methodLabel = METHODS.find((m) => m.id === method)?.label ?? method;

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                {trigger ?? (
                    <Button
                        variant="outline"
                        size="sm"
                        className={cn("gap-1.5", className)}
                        aria-label="Calculate the area under the curve"
                    >
                        <Activity className="size-3.5" />
                        Integrate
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
                                    Area under the curve
                                </PopoverDescription>
                            </div>
                            <div className="flex flex-wrap gap-1 shrink-0">
                                <Badge variant="secondary" className="text-[10px]">
                                    {data_type}
                                </Badge>
                                {unitStr && (
                                    <Badge variant="outline" className="text-[10px] font-mono">
                                        {unitStr}
                                    </Badge>
                                )}
                            </div>
                        </div>
                    </PopoverHeader>

                    <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-3">
                        {canIntegrate && hasSeries && (
                            <>
                                <SignalChart
                                    time={time}
                                    signal={data}
                                    subtractBaseline={debouncedBaseline}
                                    method={debouncedMethod}
                                    polyDegree={debouncedDegree}
                                    domainStart={debouncedDomain[0]}
                                    domainEnd={debouncedDomain[1]}
                                />
                                <DomainSelector
                                    min={tMin}
                                    max={tMax}
                                    value={domain}
                                    onChange={setDomain}
                                    pointCount={windowed.time.length}
                                    totalPoints={time.length}
                                    isWindowed={isWindowed}
                                />
                            </>
                        )}

                        {isPeakAreaType ? (
                            <Card className="py-3">
                                <CardContent className="px-3 space-y-1">
                                    <p className="text-xs text-muted-foreground">
                                        Pre-computed peak area (EnzymeML{" "}
                                        <code className="text-[10px]">peakarea</code>)
                                    </p>
                                    <p className="text-2xl font-semibold tabular-nums tracking-tight break-all">
                                        {formatValue(recordedArea)}
                                        {unitStr && (
                                            <span className="text-sm font-normal text-muted-foreground ml-1.5">
                                                {unitStr}
                                            </span>
                                        )}
                                    </p>
                                </CardContent>
                            </Card>
                        ) : (
                            <>
                                {!hasSeries && (
                                    <div className="flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                                        <AlertTriangle className="size-3.5 shrink-0" />
                                        Insufficient time-series points for integration.
                                    </div>
                                )}

                                <div className="space-y-1">
                                    <Label className="text-xs">Method</Label>
                                    <Select
                                        value={method}
                                        onValueChange={(v) => setMethod(v as AnalysisMethod)}
                                    >
                                        <SelectTrigger className="h-8 text-xs">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {METHODS.map((m) => (
                                                <SelectItem
                                                    key={m.id}
                                                    value={m.id}
                                                    className="text-xs"
                                                >
                                                    {m.label}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    <TooltipProvider>
                                        <Tooltip>
                                            <TooltipTrigger asChild>
                                                <p className="flex items-center gap-1 text-[10px] text-muted-foreground">
                                                    <Info className="size-3" />
                                                    {methodLabel}
                                                </p>
                                            </TooltipTrigger>
                                            <TooltipContent side="bottom" className="max-w-[260px]">
                                                {METHODS.find((m) => m.id === method)?.tooltip}
                                            </TooltipContent>
                                        </Tooltip>
                                    </TooltipProvider>
                                </div>

                                {method === "polyfit" && (
                                    <div className="space-y-1">
                                        <Label className="text-xs">
                                            Polynomial degree: {polyDegree}
                                        </Label>
                                        <Slider
                                            min={1}
                                            max={6}
                                            step={1}
                                            value={[polyDegree]}
                                            onValueChange={([v]) => setPolyDegree(v)}
                                        />
                                    </div>
                                )}

                                <div className="flex items-center justify-between gap-2 rounded-md border p-3">
                                    <div className="min-w-0">
                                        <Label
                                            htmlFor="baseline-switch"
                                            className="text-xs"
                                        >
                                            Subtract baseline
                                        </Label>
                                        {baselineSuggested && (
                                            <p className="text-[10px] text-muted-foreground">
                                                Recommended — the signal drifts end to end.
                                            </p>
                                        )}
                                    </div>
                                    <Switch
                                        id="baseline-switch"
                                        checked={subtractBaseline}
                                        onCheckedChange={setSubtractBaseline}
                                    />
                                </div>

                                <Button
                                    className="w-full"
                                    onClick={runEstimate}
                                    disabled={
                                        !hasSeries || estimating || !windowHasEnoughPoints
                                    }
                                >
                                    {estimating ? (
                                        <>
                                            <Spinner className="mr-2" />
                                            Calculating…
                                        </>
                                    ) : (
                                        <>
                                            <Activity className="mr-2 size-4" />
                                            Calculate Area
                                        </>
                                    )}
                                </Button>
                            </>
                        )}

                        {displayedArea != null && (result || isPeakAreaType) && (
                            <Card className="border-primary/20 bg-primary/5 py-3">
                                <CardContent className="px-3 space-y-2">
                                    <div className="flex items-baseline justify-between gap-2">
                                        <p className="text-2xl font-semibold tabular-nums tracking-tight break-all">
                                            {formatValue(displayedArea)}
                                            <span className="text-sm font-normal text-muted-foreground ml-1.5">
                                                {areaUnit || unitStr}
                                            </span>
                                        </p>
                                        {result?.r2 != null && (
                                            <Badge
                                                variant="outline"
                                                className={cn(
                                                    "text-[10px] tabular-nums",
                                                    r2BadgeClass(result.r2),
                                                )}
                                            >
                                                R² {result.r2.toFixed(3)}
                                            </Badge>
                                        )}
                                    </div>
                                    <div className="flex flex-wrap gap-1.5">
                                        <Badge variant="secondary" className="text-[10px]">
                                            {isPeakAreaType ? "recorded" : methodLabel}
                                        </Badge>
                                        {result?.baselineCorrected && (
                                            <Badge variant="outline" className="text-[10px]">
                                                baseline corrected
                                            </Badge>
                                        )}
                                        {isWindowed && !isPeakAreaType && (
                                            <Badge variant="outline" className="text-[10px]">
                                                {formatValue(domain[0], 3)}–
                                                {formatValue(domain[1], 3)}
                                            </Badge>
                                        )}
                                    </div>
                                </CardContent>
                            </Card>
                        )}

                        {error && (
                            <div
                                role="alert"
                                className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                            >
                                <AlertTriangle className="size-3.5 shrink-0 mt-0.5" />
                                {error}
                            </div>
                        )}

                        {warnings.map((w) => (
                            <div
                                key={w}
                                className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300"
                            >
                                <AlertTriangle className="size-3.5 shrink-0 mt-0.5" />
                                {w}
                            </div>
                        ))}

                        {canIntegrate && hasSeries && (
                            <Collapsible
                                open={showCompare}
                                onOpenChange={(next) => {
                                    setShowCompare(next);
                                    if (next) runCompare();
                                }}
                            >
                                <CollapsibleTrigger asChild>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        className="w-full h-8 text-xs text-muted-foreground"
                                    >
                                        <ChevronDown
                                            className={cn(
                                                "mr-1 size-3.5 transition-transform",
                                                showCompare && "rotate-180",
                                            )}
                                        />
                                        Compare all methods
                                    </Button>
                                </CollapsibleTrigger>
                                <CollapsibleContent className="pt-2">
                                    {comparisons && (
                                        <Table>
                                            <TableHeader>
                                                <TableRow>
                                                    <TableHead className="h-7 text-[10px]">
                                                        Method
                                                    </TableHead>
                                                    <TableHead className="h-7 text-[10px] text-right">
                                                        Area
                                                    </TableHead>
                                                    <TableHead className="h-7 text-[10px] text-right">
                                                        R²
                                                    </TableHead>
                                                </TableRow>
                                            </TableHeader>
                                            <TableBody>
                                                {comparisons.map((row) => (
                                                    <TableRow key={row.method}>
                                                        <TableCell className="py-1 text-xs">
                                                            {row.label}
                                                        </TableCell>
                                                        <TableCell className="py-1 text-xs text-right font-mono">
                                                            {row.error ? (
                                                                <span className="text-destructive text-[10px]">
                                                                    {row.error}
                                                                </span>
                                                            ) : (
                                                                formatValue(row.area, 3)
                                                            )}
                                                        </TableCell>
                                                        <TableCell className="py-1 text-right">
                                                            {row.r2 != null ? (
                                                                <Badge
                                                                    variant="outline"
                                                                    className={cn(
                                                                        "text-[9px] px-1",
                                                                        r2BadgeClass(row.r2),
                                                                    )}
                                                                >
                                                                    {row.r2.toFixed(2)}
                                                                </Badge>
                                                            ) : (
                                                                <span className="text-[10px] text-muted-foreground">
                                                                    —
                                                                </span>
                                                            )}
                                                        </TableCell>
                                                    </TableRow>
                                                ))}
                                            </TableBody>
                                        </Table>
                                    )}
                                </CollapsibleContent>
                            </Collapsible>
                        )}

                        {onSaveParameter && displayedArea != null && (
                            <div className="space-y-1">
                                <Label htmlFor="area-label" className="text-xs">
                                    Parameter label
                                </Label>
                                <Input
                                    id="area-label"
                                    value={label}
                                    onChange={(e) => setLabel(e.target.value)}
                                    placeholder={`Area ${formatValue(domain[0], 3)}–${formatValue(domain[1], 3)}`}
                                    className="h-8 text-sm"
                                />
                                <p className="text-[10px] text-muted-foreground">
                                    Saved as an EnzymeML Parameter named for this
                                    measurement and species.
                                </p>
                            </div>
                        )}
                    </div>

                    <Separator />
                    <div className="flex items-center gap-2 px-4 py-3">
                        {onApply && (
                            <Button
                                size="sm"
                                className="flex-1"
                                onClick={handleApply}
                                disabled={
                                    displayedArea == null || !Number.isFinite(displayedArea)
                                }
                            >
                                <Check className="mr-1.5 size-3.5" />
                                Apply to record
                            </Button>
                        )}
                        {onSaveParameter && (
                            <Button
                                size="sm"
                                variant="outline"
                                className="flex-1"
                                onClick={handleSaveParameter}
                                disabled={
                                    displayedArea == null || !Number.isFinite(displayedArea)
                                }
                            >
                                Save as parameter
                            </Button>
                        )}
                    </div>
                </div>
            </PopoverContent>
        </Popover>
    );
}
