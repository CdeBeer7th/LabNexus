import { useMemo, useState } from "react";
import { ArrowLeftRight, ArrowUpDown, Check } from "lucide-react";
import {
    beerLambertScaling,
    convertValue,
    describeUnitInput,
    toUnitDefinition,
    type UnitLike,
} from "@/lib/units";
import { formatNumber } from "@/lib/number-format";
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
import { Switch } from "@/components/ui/switch";
import { UnitPicker } from "./shared";
import { DERIVABLE, needsMolecularWeight, unitToInput } from "./helpers";
import type { AnalysisPopoverChrome, DeriveSeriesResult } from "./types";

export type ConvertPopoverProps = AnalysisPopoverChrome & {
    molecularWeight?: number;
    /**
     * How many measurements in the document carry this species with this data
     * type. Anything above 1 offers the batch option.
     */
    matchingMeasurements?: number;
    /** Appends a Beer-Lambert-derived series to the measurement. */
    onDeriveSeries?: (result: DeriveSeriesResult) => void;
};

const show = (n: number | null | undefined) => formatNumber(n, { sig: 5 });

/** Spellings only — the unit algebra itself is `beerLambertScaling` in units.ts. */
const EPSILON_UNITS = ["M-1 cm-1", "mM-1 cm-1", "µM-1 cm-1", "L g-1 cm-1", "mL mg-1 cm-1"] as const;
const LENGTH_UNITS = ["cm", "mm", "µm"] as const;

/** A parse error for a number field, or null when it is a finite number. */
function numberError(text: string, label: string): string | null {
    if (!text.trim()) return `Enter ${label}.`;
    return Number.isFinite(Number(text)) ? null : `${label[0].toUpperCase()}${label.slice(1)} must be a number.`;
}

/**
 * Unit conversion for a series, plus Beer-Lambert derivation of its partner
 * series (absorbance ↔ concentration).
 *
 * All unit handling goes through src/lib/units.ts — parsing, dimensional
 * checks, molecular-weight conversion and the Beer–Lambert unit algebra — so
 * this popover holds no unit tables or factors of its own. Results update as
 * the inputs change; there is no separate "Convert" step.
 *
 * Beer-Lambert lives here rather than in its own popover because it *is* a
 * conversion — the same quantity expressed another way — and it shares the
 * unit field and the molecular-weight input.
 */
export function ConvertPopover({
    measurementData,
    molecularWeight,
    matchingMeasurements = 1,
    onDeriveSeries,
    trigger,
    className,
    popoverAlign = "end",
    popoverSide = "bottom",
    defaultOpen = false,
}: ConvertPopoverProps) {
    const { species_id, data_type, source_data_type, time, data, data_unit, initial, prepared } =
        measurementData;
    const unitStr = unitToInput(data_unit);
    const hasSeries = time.length === data.length && time.length >= 2;

    const [open, setOpen] = useState(defaultOpen);
    const [fromUnit, setFromUnit] = useState(unitStr);
    const [toUnit, setToUnit] = useState("");
    const [sourceValue, setSourceValue] = useState(() => {
        const seed = data.length > 0 ? data[data.length - 1] : (initial ?? prepared);
        return seed != null && Number.isFinite(seed) ? String(seed) : "";
    });

    // Re-seed when the selected series changes.
    const [lastUnit, setLastUnit] = useState(unitStr);
    if (lastUnit !== unitStr) {
        setLastUnit(unitStr);
        setFromUnit(unitStr);
        setToUnit("");
    }

    // Molecular weight for amount ↔ mass. Prefilled from the species and
    // re-prefilled when the selected series changes (an earlier version kept
    // the previous species' weight and converted the new one by the wrong
    // factor); typing marks it manual so a prop change cannot overwrite it.
    const [mw, setMw] = useState(molecularWeight != null ? String(molecularWeight) : "");
    const [mwIsManual, setMwIsManual] = useState(false);
    const [lastSpeciesMw, setLastSpeciesMw] = useState(molecularWeight);
    if (lastSpeciesMw !== molecularWeight) {
        setLastSpeciesMw(molecularWeight);
        setMw(molecularWeight != null ? String(molecularWeight) : "");
        setMwIsManual(false);
    }
    const parsedMw = Number(mw);
    const mwValue = mw.trim() && Number.isFinite(parsedMw) && parsedMw > 0 ? parsedMw : undefined;
    const mwDiffersFromSpecies = molecularWeight != null && parsedMw !== molecularWeight;

    /** The picker text for the series' own unit resolves to its full definition. */
    const resolve = (text: string): UnitLike =>
        text === unitStr && data_unit && typeof data_unit === "object" ? data_unit : text.trim();

    const mwRequired = needsMolecularWeight(fromUnit, toUnit);

    // ── unit conversion (live) ──
    const conversion = useMemo(() => {
        if (!fromUnit.trim() || !toUnit.trim()) return null;
        const from = describeUnitInput(resolve(fromUnit));
        const to = describeUnitInput(resolve(toUnit));
        if (!from.ok || !to.ok) return null; // the unit fields show their own errors
        if (mwRequired && mwValue == null) {
            return { error: "Enter the molecular weight to convert between amount and mass." };
        }
        try {
            const opts = { molecularWeight: mwValue };
            const oneUnit = convertValue(1, resolve(fromUnit), resolve(toUnit), opts);
            const value = Number(sourceValue);
            const result = sourceValue.trim() && Number.isFinite(value)
                ? convertValue(value, resolve(fromUnit), resolve(toUnit), opts)
                : null;
            let range: [number, number] | null = null;
            const finite = data.filter((v) => Number.isFinite(v));
            if (finite.length > 0 && fromUnit === unitStr) {
                const lo = Math.min(...finite);
                const hi = Math.max(...finite);
                range = [convertValue(lo, resolve(fromUnit), resolve(toUnit), opts), convertValue(hi, resolve(fromUnit), resolve(toUnit), opts)];
            }
            return { oneUnit, result, range, error: null as string | null };
        } catch (e) {
            return { error: e instanceof Error ? e.message : "Conversion failed." };
        }
        // resolve closes over data_unit/unitStr, both listed.
    }, [fromUnit, toUnit, sourceValue, mwValue, mwRequired, data, data_unit, unitStr]); // eslint-disable-line react-hooks/exhaustive-deps

    // ── Beer–Lambert ──
    // ε defaults empty (substance- and wavelength-specific, so a prefilled
    // number would be a wrong guess); ℓ defaults to a 1 cm cuvette.
    const derivable = DERIVABLE[data_type];
    const canDerive = Boolean(onDeriveSeries) && Boolean(derivable) && hasSeries;
    const toConcentration = derivable?.direction === "absorbanceToConcentration";
    const [epsilon, setEpsilon] = useState("");
    const [epsilonUnit, setEpsilonUnit] = useState("M-1 cm-1");
    const [pathLength, setPathLength] = useState("1");
    const [pathLengthUnit, setPathLengthUnit] = useState("cm");
    const [derivedUnit, setDerivedUnit] = useState(derivable?.defaultUnit ?? "");
    const [applyToAll, setApplyToAll] = useState(false);
    const canBatch = matchingMeasurements > 1;

    const derivation = useMemo(() => {
        if (!canDerive || !derivable) return null;
        const inputError = numberError(epsilon, "ε") ?? numberError(pathLength, "the path length");
        if (inputError) return { error: epsilon.trim() ? inputError : null };
        try {
            const scaling = beerLambertScaling({
                direction: derivable.direction,
                epsilon: Number(epsilon),
                epsilonUnit,
                pathLength: Number(pathLength),
                pathLengthUnit,
                seriesUnit: data_unit && (typeof data_unit === "string" ? data_unit : toUnitDefinition(data_unit)),
                targetUnit: toConcentration ? derivedUnit : null,
                molecularWeight: mwValue,
            });
            return { scaling, preview: data.slice(0, 4).map((v) => v * scaling.factor), error: null as string | null };
        } catch (e) {
            return { error: e instanceof Error ? e.message : "Conversion failed." };
        }
    }, [canDerive, derivable, epsilon, epsilonUnit, pathLength, pathLengthUnit, derivedUnit, toConcentration, data, data_unit, mwValue]);

    const handleDerive = () => {
        if (!derivable || !derivation || !("scaling" in derivation) || !derivation.scaling) return;
        const { scaling } = derivation;
        onDeriveSeries?.({
            sourceSpeciesId: species_id,
            sourceDataType: source_data_type ?? data_type,
            direction: derivable.direction,
            // Normalised so the handler's A = ε·ℓ·c (ℓ in cm) lands in `targetUnit`.
            extinctionCoefficient: scaling.normalizedEpsilon,
            pathLength: scaling.pathLengthCm,
            epsilonUnit: scaling.normalizedEpsilonUnit,
            targetDataType: derivable.targetDataType,
            targetUnit: scaling.outputUnit,
            applyToAll: canBatch && applyToAll,
        });
        setOpen(false);
    };

    const massEpsilon = describeUnitInput(epsilonUnit).dimensions?.includes("kg");
    const showMw = mwRequired || (canDerive && (massEpsilon || derivation?.error?.includes("molecular weight")));

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                {trigger ?? (
                    <Button
                        variant="outline"
                        size="sm"
                        className={cn("gap-1.5", className)}
                        aria-label="Convert measurement values between units"
                    >
                        <ArrowLeftRight className="size-3.5" />
                        Convert
                    </Button>
                )}
            </PopoverTrigger>
            <PopoverContent
                className="w-[min(420px,calc(100vw-2rem))] p-0"
                align={popoverAlign}
                side={popoverSide}
                sideOffset={6}
            >
                <div className="flex max-h-[min(85vh,680px)] flex-col overflow-hidden">
                    <PopoverHeader className="space-y-2 px-4 pt-4 pb-2">
                        <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                                <PopoverTitle className="truncate text-sm font-semibold">{species_id}</PopoverTitle>
                                <PopoverDescription className="text-xs">Unit conversion</PopoverDescription>
                            </div>
                            <div className="flex shrink-0 flex-wrap gap-1">
                                <Badge variant="secondary" className="text-[10px]">{data_type}</Badge>
                                {unitStr && (
                                    <Badge variant="outline" className="font-mono text-[10px]">{unitStr}</Badge>
                                )}
                            </div>
                        </div>
                    </PopoverHeader>

                    <div className="flex-1 space-y-3 overflow-y-auto px-4 pb-4">
                        <div className="grid grid-cols-[1fr_auto_1fr] items-start gap-2">
                            <div className="min-w-0 space-y-1">
                                <Label htmlFor="convert-from" className="text-xs">From</Label>
                                <UnitPicker id="convert-from" value={fromUnit} onChange={setFromUnit} />
                            </div>
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                className="mt-5"
                                onClick={() => {
                                    setFromUnit(toUnit);
                                    setToUnit(fromUnit);
                                }}
                                disabled={!toUnit.trim()}
                                aria-label="Swap units"
                                title="Swap units"
                            >
                                <ArrowUpDown className="size-3.5 rotate-90" />
                            </Button>
                            <div className="min-w-0 space-y-1">
                                <Label htmlFor="convert-to" className="text-xs">To</Label>
                                <UnitPicker
                                    id="convert-to"
                                    value={toUnit}
                                    onChange={setToUnit}
                                    reference={fromUnit === unitStr && data_unit ? data_unit : fromUnit}
                                    placeholder="pick or type"
                                />
                            </div>
                        </div>

                        <div className="space-y-1">
                            <Label htmlFor="source-value" className="text-xs">Value</Label>
                            <Input
                                id="source-value"
                                type="number"
                                inputMode="decimal"
                                value={sourceValue}
                                onChange={(e) => setSourceValue(e.target.value)}
                                placeholder="0"
                                className="h-8 font-mono text-sm"
                            />
                        </div>

                        {showMw && (
                            <div className="space-y-1">
                                <Label htmlFor="mw-input" className="text-xs">Molecular weight (g/mol)</Label>
                                <Input
                                    id="mw-input"
                                    type="number"
                                    inputMode="decimal"
                                    value={mw}
                                    onChange={(e) => {
                                        setMwIsManual(true);
                                        setMw(e.target.value);
                                    }}
                                    placeholder="Required for amount ↔ mass"
                                    className="h-8 font-mono text-sm"
                                />
                                <div className="flex items-center justify-between gap-2">
                                    <p className="text-[10px] text-muted-foreground">
                                        {molecularWeight == null
                                            ? "Not set on this species — enter it manually."
                                            : mwIsManual || mwDiffersFromSpecies
                                              ? `Species value: ${molecularWeight}`
                                              : `From species data (${species_id})`}
                                    </p>
                                    {molecularWeight != null && (mwIsManual || mwDiffersFromSpecies) && (
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            className="h-6 px-2 text-[10px]"
                                            onClick={() => {
                                                setMwIsManual(false);
                                                setMw(String(molecularWeight));
                                            }}
                                        >
                                            Use species value
                                        </Button>
                                    )}
                                </div>
                            </div>
                        )}

                        {conversion?.error && (
                            <p role="alert" className="text-xs text-destructive">{conversion.error}</p>
                        )}

                        {conversion && !conversion.error && "oneUnit" in conversion && (
                            <div className="space-y-1.5 rounded-md border bg-muted/30 px-3 py-2">
                                {conversion.result != null && (
                                    <p className="flex flex-wrap items-baseline justify-between gap-x-2 font-mono text-xs">
                                        <span className="text-muted-foreground">{show(Number(sourceValue))} {fromUnit}</span>
                                        <span className="text-muted-foreground">→</span>
                                        <span className="text-sm font-semibold tabular-nums">{show(conversion.result)} {toUnit}</span>
                                    </p>
                                )}
                                <p className="text-[10px] text-muted-foreground">
                                    1 {fromUnit} = {show(conversion.oneUnit)} {toUnit}
                                    {mwRequired && mwValue != null ? ` (MW ${mwValue} g/mol)` : ""}
                                </p>
                                {conversion.range && (
                                    <p className="text-[10px] text-muted-foreground">
                                        Series range: {show(conversion.range[0])} – {show(conversion.range[1])} {toUnit}
                                    </p>
                                )}
                            </div>
                        )}

                        {canDerive && derivable && (
                            <>
                                <Separator />
                                <p className="text-[11px] leading-snug text-muted-foreground">
                                    Derive a <span className="font-medium">{derivable.targetDataType}</span> series from
                                    this {data_type} series with Beer–Lambert and add it to the measurement as its own
                                    data set. The original is left untouched.
                                </p>

                                <div className="rounded-md border bg-muted/30 px-3 py-2 text-center font-mono text-xs">
                                    {toConcentration ? "c = A / (ε · ℓ)" : "A = ε · ℓ · c"}
                                </div>

                                <div className="grid grid-cols-2 gap-2">
                                    <div className="space-y-1">
                                        <Label htmlFor="bl-eps" className="text-xs">ε (absorptivity)</Label>
                                        <Input
                                            id="bl-eps"
                                            type="number"
                                            inputMode="decimal"
                                            value={epsilon}
                                            onChange={(e) => setEpsilon(e.target.value)}
                                            placeholder="e.g. 6220"
                                            className="h-8 font-mono text-sm"
                                        />
                                    </div>
                                    <div className="space-y-1">
                                        <Label htmlFor="bl-eps-unit" className="text-xs">ε unit</Label>
                                        <UnitPicker
                                            id="bl-eps-unit"
                                            value={epsilonUnit}
                                            onChange={setEpsilonUnit}
                                            suggestions={EPSILON_UNITS}
                                            placeholder="M-1 cm-1"
                                        />
                                    </div>
                                    <div className="space-y-1">
                                        <Label htmlFor="bl-len" className="text-xs">ℓ (path length)</Label>
                                        <Input
                                            id="bl-len"
                                            type="number"
                                            inputMode="decimal"
                                            value={pathLength}
                                            onChange={(e) => setPathLength(e.target.value)}
                                            className="h-8 font-mono text-sm"
                                        />
                                    </div>
                                    <div className="space-y-1">
                                        <Label htmlFor="bl-len-unit" className="text-xs">ℓ unit</Label>
                                        <UnitPicker id="bl-len-unit" value={pathLengthUnit} onChange={setPathLengthUnit} suggestions={LENGTH_UNITS} placeholder="cm" />
                                    </div>
                                </div>

                                {toConcentration ? (
                                    <div className="space-y-1">
                                        <Label htmlFor="bl-target" className="text-xs">Unit of the derived series</Label>
                                        <UnitPicker id="bl-target" value={derivedUnit} onChange={setDerivedUnit} reference="M" />
                                        <p className="text-[10px] leading-snug text-muted-foreground">
                                            Any concentration unit — ε's and ℓ's units are converted for you, so ε in
                                            mM⁻¹·cm⁻¹ with a µM result and ℓ in mm is fine.
                                        </p>
                                    </div>
                                ) : (
                                    <p className="text-[10px] leading-snug text-muted-foreground">
                                        The series is in <span className="font-mono">{unitStr || "no unit"}</span>; ε·ℓ·c is
                                        reduced to a dimensionless absorbance (AU).
                                    </p>
                                )}

                                {derivation?.error && (
                                    <p role="alert" className="text-xs text-destructive">{derivation.error}</p>
                                )}

                                {derivation && "scaling" in derivation && derivation.scaling && (
                                    <div className="space-y-1 rounded-md border px-3 py-2">
                                        <p className="text-[10px] text-muted-foreground">
                                            Preview — first values of {data.length}, in {derivation.scaling.outputUnit}
                                        </p>
                                        <p className="font-mono text-xs tabular-nums break-all">
                                            {derivation.preview.map((v) => show(v)).join(", ")}
                                            {data.length > 4 && " …"}
                                        </p>
                                        <p className="text-[10px] text-muted-foreground">
                                            Recorded as ε = {show(derivation.scaling.normalizedEpsilon)} {derivation.scaling.normalizedEpsilonUnit}, ℓ = {show(derivation.scaling.pathLengthCm)} cm
                                        </p>
                                    </div>
                                )}

                                {canBatch && (
                                    <div className="flex items-center justify-between gap-2 rounded-md border p-3">
                                        <div className="min-w-0">
                                            <Label htmlFor="derive-all" className="text-xs">
                                                Apply to all {matchingMeasurements} measurements
                                            </Label>
                                            {/* Each measurement is converted from its own series —
                                                the same ε and ℓ, not the same numbers. */}
                                            <p className="text-[10px] text-muted-foreground">
                                                Every measurement carrying {species_id} as {data_type}, each converted
                                                from its own data.
                                            </p>
                                        </div>
                                        <Switch id="derive-all" checked={applyToAll} onCheckedChange={setApplyToAll} />
                                    </div>
                                )}

                                <Button
                                    size="sm"
                                    className="w-full"
                                    onClick={handleDerive}
                                    disabled={!derivation || !("scaling" in derivation) || !derivation.scaling}
                                >
                                    <Check className="mr-1.5 size-3.5" />
                                    Add {derivable.targetDataType} series
                                    {canBatch && applyToAll ? ` to ${matchingMeasurements} measurements` : ""}
                                </Button>
                            </>
                        )}
                    </div>

                    <Separator />
                    <div className="px-4 py-3">
                        <Button size="sm" variant="ghost" className="w-full" onClick={() => setOpen(false)}>
                            Close
                        </Button>
                    </div>
                </div>
            </PopoverContent>
        </Popover>
    );
}
