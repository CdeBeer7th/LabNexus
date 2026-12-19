import { memo, Suspense, useCallback, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useDeepStable } from "@/hooks/use-deep-stable";
import {
    BarChart3,
    CopyIcon,
    Droplet,
    Group,
    Layers,
    Plus,
    Thermometer,
    Trash2Icon,
    TrendingUp,
    Table2,
    Pencil,
    Ungroup,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import {
    Accordion,
    AccordionItem,
    AccordionTrigger,
    AccordionContent,
} from "@/components/ui/accordion";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/number-format";
import { groupEntries } from "@/utils/measurement-groups";
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import EnvironmentMetrics from "./EnvironmentMetrics";
import ReplicateDisplay from "./ReplicateDisplay";
import { formatUnit } from "./EditCreateTab";
import { checkDataTypeUnit, type DataTypeUnitCheck } from "@/lib/units";
import { AlertTriangle } from "lucide-react";
import UnitDefinitionEditor from "../common/UnitDefinitionEditor";
import { SpeciesEmptyPlaceholder } from "./SpeciesEmptyPlaceholder";
import type { UnitDefinition } from "@/types/enzymeml";
import type {
    AnalysisParameterResult,
    DeriveSeriesResult,
} from "./PeakAnalysisPopover";
import { Field, FieldLabel, FieldDescription } from "@/components/ui/field";
import { MultiLineChart, RegressionChart } from "./lazy-charts";

const ChartFallback = ({ className }: { className?: string }) => (
    <Skeleton className={cn("h-72 w-full rounded-lg", className)} aria-label="Loading chart" />
);

// ---------------------------------------------------------------------------
// Loosely-typed document shapes consumed by this panel. EnzymeML documents are
// stored as opaque JSON, so these mirror the runtime shape the handlers emit
// (v1 dict-keyed vs v2 array) rather than a strict schema.
// ---------------------------------------------------------------------------

type SourceVersion = "v1" | "v2" | string;

type SpeciesReplicate = {
    id?: string;
    species_id?: string;
    measurement_id?: string;
    data: number[];
    time: number[];
    data_unit?: string;
    time_unit?: string;
    data_unit_def?: UnitDefinition | null;
    time_unit_def?: UnitDefinition | null;
    data_type?: string;
    is_calculated?: boolean;
    [key: string]: unknown;
};

type SpeciesEntry = {
    init_conc?: number | string | null;
    initial?: number | string | null;
    unit?: string;
    unit_def?: UnitDefinition | null;
    prepared?: number | string | null;
    data_type?: string;
    is_simulated?: boolean;
    measurement_id?: string;
    species_id?: string;
    replicates?: SpeciesReplicate[];
};

type SpeciesForm = {
    init_conc?: number | string;
    unit?: string;
    unitDef?: UnitDefinition | null;
    prepared?: number | string;
    data_type?: string;
    is_simulated?: boolean;
};

type SpeciesItem = {
    id?: string;
    name?: string;
    constant?: boolean;
    molecular_mass?: number | null;
    [key: string]: unknown;
};

type MeasurementLike = {
    id?: string;
    name?: string;
    temperature?: number | string | null;
    temperature_unit?: UnitDefinition | string | null;
    ph?: number | string | null;
    species_dict?: {
        proteins?: Record<string, SpeciesEntry>;
        reactants?: Record<string, SpeciesEntry>;
    };
    species_data?: Array<Record<string, unknown>>;
    global_time_unit?: string;
    global_time_unit_def?: UnitDefinition | null;
    [key: string]: unknown;
};

type SpeciesMap = Record<string, SpeciesItem>;

type UpdateSpeciesDataFn = (
    kind: string,
    measurementKey: string,
    speciesKey: string,
    form: SpeciesForm,
) => void;
type DeleteSpeciesFn = (kind: string, measurementKey: string, speciesKey: string) => void;
type DeleteReplicateFn = (measurementKey: string, speciesKey: string, replicateId: string) => void;
type ImportPlateReplicatesFn = (kind: string, measurementKey: string, speciesKey: string) => void;

type SpeciesBreakdown = {
    type: string;
    key: string;
    name: string;
    replicateCount: number;
    replicates: SpeciesReplicate[];
};

type ReplicateStats = {
    totalReplicates: number;
    totalDataPoints: number;
    minValue: number;
    maxValue: number;
    meanValue: number;
    stdDev: number;
    minTime: number;
    maxTime: number;
    timeUnit: string;
    dataUnit: string;
    speciesBreakdown: SpeciesBreakdown[];
};

// ---------------------------------------------------------------------------
// Shared DataTypes enum (EnzymeML v2 schema)
// ---------------------------------------------------------------------------

const DATA_TYPES = [
    "absorbance",
    "amount",
    "concentration",
    "conversion",
    "fluorescence",
    "peakarea",
    "transmittance",
    "turnover",
    "yield",
];

/**
 * EnzymeML `DataType` for a scalar area-under-the-curve result. Load-bearing
 * in three places that must agree: the chart skips it (a scalar is not a
 * series), the default species lookup skips it (it is derived, not measured),
 * and the area calculation writes it.
 */
const PEAK_AREA_TYPE = "peakarea";

// ---------------------------------------------------------------------------
// Per-measurement chart series extraction, shared by the single-measurement
// chart and the cross-measurement comparison chart. v2: reads the flat
// species_data array; v1: reads species_dict.{proteins,reactants} replicates.
// ---------------------------------------------------------------------------

type ChartSeriesEntry = {
    title: string;
    speciesId: string;
    xValues: number[];
    yValues: number[];
    yUnit?: string;
    yUnitDef?: unknown;
    xUnit?: string;
    xUnitDef?: unknown;
    dataType?: string;
    initial?: number;
    /** Unit `initial` is expressed in; defaults to `yUnit` when absent. */
    initialUnit?: string;
    prepared?: number;
};

/**
 * A species' declared concentrations on a measurement, whether or not a time
 * series was recorded for it — the chart draws these as reference lines.
 */
export type SpeciesConcentrationMarker = {
    speciesId: string;
    title: string;
    initial?: number;
    prepared?: number;
    unit?: string;
    dataType?: string;
};

type MeasurementSeriesResult = {
    series: ChartSeriesEntry[];
    dataUnit: string;
    dataType: string;
    timeUnit: string;
};

const normalizeDataTypeLabel = (dataType: string | undefined): string => {
    if (dataType === "concentration" || dataType === "conc") return "Concentration";
    if (dataType === "absorbance" || dataType === "abs" || dataType === "dimensionless")
        return "Absorbance";
    if (dataType === "amount") return "Amount";
    if (dataType === "fluorescence") return "Fluorescence";
    if (dataType === "transmittance") return "Transmittance";
    return dataType ?? "Unknown";
};

/**
 * A raw v2 `species_data` entry as it arrives from the document — narrower than
 * `V2MeasurementData` because units may still be plain strings here.
 */
type RawSpeciesData = {
    species_id?: string;
    data?: number[];
    time?: number[];
    data_unit?: UnitDefinition | string;
    time_unit?: UnitDefinition | string;
    data_type?: string;
    initial?: number;
    prepared?: number;
    is_simulated?: boolean;
};

const toFiniteNumber = (v: number | string | null | undefined): number | undefined => {
    if (v == null || v === "") return undefined;
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : undefined;
};

const unitName = (u: UnitDefinition | string | undefined | null): string =>
    typeof u === "string" ? u : (u?.name ?? "");

/**
 * Builds the chart series for a measurement, including the series carried by
 * its group siblings (how the v1→v2 adapter represents repeat replicates), so
 * all replicates of a species appear on one chart.
 */
function buildMeasurementSeries(
    measurement: MeasurementLike | undefined | null,
    groupSiblings?: MeasurementLike[],
): MeasurementSeriesResult {
    const series: ChartSeriesEntry[] = [];
    let dataUnit: string | undefined;
    let dataType: string | undefined;

    const pushSeries = (entry: {
        title: string;
        speciesId?: string;
        xValues?: number[];
        yValues?: number[];
        yUnit?: string;
        yUnitDef?: unknown;
        xUnit?: string;
        xUnitDef?: unknown;
        dataType?: string;
        initial?: number;
        initialUnit?: string;
        prepared?: number;
    }) => {
        const { title, speciesId, xValues, yValues, yUnit, yUnitDef, xUnit, xUnitDef, dataType: type, initial, initialUnit, prepared } = entry;
        if (!Array.isArray(yValues) || yValues.length === 0) return;
        series.push({
            title,
            speciesId: speciesId ?? title,
            xValues: xValues ?? [],
            yValues,
            yUnit,
            yUnitDef,
            xUnit,
            xUnitDef,
            dataType: type,
            initial,
            initialUnit,
            prepared,
        });
        dataUnit = !dataUnit || dataUnit === yUnit ? yUnit : "Unknown/Inconsistent";
        dataType = !dataType || dataType === type ? type : "Unknown/Inconsistent";
    };

    if (Array.isArray(measurement?.species_data)) {
        // v2 native: flat species_data array with inline data/time.
        for (const sd of measurement.species_data as RawSpeciesData[]) {
            if (!Array.isArray(sd.data) || sd.data.length === 0) continue;
            // A `peakarea` entry is a scalar result, not a time-series.
            if (sd.data_type === PEAK_AREA_TYPE) continue;
            pushSeries({
                title: sd.species_id ?? "",
                speciesId: sd.species_id,
                xValues: sd.time,
                yValues: sd.data,
                yUnit: unitName(sd.data_unit) || "Unknown",
                yUnitDef: sd.data_unit,
                xUnit: unitName(sd.time_unit),
                xUnitDef: sd.time_unit,
                dataType: sd.data_type,
                initial: sd.initial,
                prepared: sd.prepared,
            });
        }
    } else if (measurement?.species_dict) {
        // v1: dict with proteins/reactants → replicates
        const { proteins, reactants } = measurement.species_dict;
        const buckets = [...Object.values(proteins || {}), ...Object.values(reactants || {})];
        for (const value of buckets) {
            // v1 keeps the initial concentration on the species entry (with its
            // own unit), not on each replicate.
            const speciesInitial = toFiniteNumber(value.init_conc ?? value.initial);
            for (const replicate of value.replicates ?? []) {
                if (replicate.data_type === PEAK_AREA_TYPE) continue;
                pushSeries({
                    title: replicate.id ?? "",
                    speciesId: replicate.species_id ?? replicate.id,
                    xValues: replicate.time,
                    yValues: replicate.data,
                    yUnit: replicate.data_unit,
                    yUnitDef: replicate.data_unit_def,
                    xUnit: replicate.time_unit,
                    xUnitDef: replicate.time_unit_def,
                    dataType: replicate.data_type,
                    initial: (replicate as { initial?: number }).initial ?? speciesInitial,
                    initialUnit: (replicate as { initial?: number }).initial != null ? undefined : value.unit,
                    prepared: (replicate as { prepared?: number }).prepared,
                });
            }
        }
    }

    // Group siblings (v1-expanded replicates), appended after this
    // measurement's own series so the measured trace stays first.
    const groupId = (measurement as { group_id?: string } | null | undefined)?.group_id;
    if (groupId && Array.isArray(groupSiblings)) {
        for (const sibling of groupSiblings) {
            if (!sibling || sibling.id === measurement?.id) continue;
            if ((sibling as { group_id?: string }).group_id !== groupId) continue;
            for (const sd of (Array.isArray(sibling.species_data) ? sibling.species_data : []) as RawSpeciesData[]) {
                if (!Array.isArray(sd.data) || sd.data.length === 0) continue;
                if (sd.data_type === PEAK_AREA_TYPE) continue;
                pushSeries({
                    title: sd.species_id ?? "",
                    speciesId: sd.species_id,
                    xValues: sd.time,
                    yValues: sd.data,
                    yUnit: unitName(sd.data_unit) || "Unknown",
                    yUnitDef: sd.data_unit,
                    xUnit: unitName(sd.time_unit),
                    xUnitDef: sd.time_unit,
                    dataType: sd.data_type,
                    initial: sd.initial,
                    prepared: sd.prepared,
                });
            }
        }
    }

    const timeUnits = [...new Set(series.map((s) => s.xUnit).filter((u): u is string => Boolean(u)))];
    const timeUnit = timeUnits.length === 1 ? timeUnits[0] : (measurement?.global_time_unit ?? "");

    return {
        series,
        dataUnit: dataUnit ?? "Unknown",
        dataType: normalizeDataTypeLabel(dataType),
        timeUnit,
    };
}

/**
 * Every species on the measurement with an initial or prepared concentration,
 * including those with no recorded data — `buildMeasurementSeries` drops
 * those, since a series with no points has nothing to plot, but a declared
 * concentration is still worth a line on the chart.
 */
function buildConcentrationMarkers(measurement: MeasurementLike | undefined | null): SpeciesConcentrationMarker[] {
    const markers: SpeciesConcentrationMarker[] = [];
    if (!measurement) return markers;

    if (Array.isArray(measurement.species_data)) {
        for (const sd of measurement.species_data as RawSpeciesData[]) {
            if (!sd?.species_id || sd.data_type === PEAK_AREA_TYPE) continue;
            const initial = toFiniteNumber(sd.initial);
            const prepared = toFiniteNumber(sd.prepared);
            if (initial == null && prepared == null) continue;
            markers.push({
                speciesId: sd.species_id,
                title: sd.species_id,
                initial,
                prepared,
                unit: unitName(sd.data_unit) || undefined,
                dataType: sd.data_type,
            });
        }
    } else if (measurement.species_dict) {
        const { proteins, reactants } = measurement.species_dict;
        for (const bucket of [proteins ?? {}, reactants ?? {}]) {
            for (const [key, entry] of Object.entries(bucket)) {
                const speciesId = entry.species_id ?? key;
                const initial = toFiniteNumber(entry.init_conc ?? entry.initial);
                const prepared = toFiniteNumber(entry.prepared);
                if (initial == null && prepared == null) continue;
                markers.push({ speciesId, title: speciesId, initial, prepared, unit: entry.unit || undefined });
            }
        }
    }
    return markers;
}

/**
 * Distinct data types carried by a species on this measurement, in document
 * order — a measured absorbance curve, a Beer-Lambert-derived concentration
 * curve, a calculated peak area can all sit side by side.
 */
const speciesDataTypes = (entry: SpeciesEntry | undefined | null): string[] => {
    const seen: string[] = [];
    for (const rep of entry?.replicates ?? []) {
        const t = rep.data_type;
        if (t && !seen.includes(t)) seen.push(t);
    }
    if (seen.length === 0 && entry?.data_type) seen.push(entry.data_type);
    return seen;
};

// ---------------------------------------------------------------------------
// Per-species lookup that supports either source version.
// ---------------------------------------------------------------------------

/**
 * A species legitimately carries more than one MeasurementData on the same
 * measurement. `dataType` selects among them; omitted, the first non-scalar
 * entry wins. Sibling measurements sharing a `group_id` (v1→v2 replicate
 * expansion) are folded into `replicates` so one row lists all of them.
 */
const getSpeciesEntry = (
    measurement: MeasurementLike | undefined | null,
    speciesId: string | undefined | null,
    sourceVersion: SourceVersion,
    kind: "protein" | "reactant" | "complex",
    dataType?: string,
    allMeasurements?: MeasurementLike[],
): SpeciesEntry | null => {
    if (!measurement || !speciesId) return null;

    if (sourceVersion === "v1") {
        // v1 species_dict only carries proteins/reactants — complexes are a
        // v2-only measurement species and never resolve here.
        if (kind === "complex") return null;
        const bucket = kind === "protein" ? measurement.species_dict?.proteins : measurement.species_dict?.reactants;
        return bucket?.[speciesId] ?? null;
    }

    const entries = (Array.isArray(measurement.species_data) ? measurement.species_data : []) as RawSpeciesData[];
    const forSpecies = entries.filter((e) => e?.species_id === speciesId);
    const sd = dataType
        ? forSpecies.find((e) => e.data_type === dataType)
        : (forSpecies.find((e) => e.data_type !== PEAK_AREA_TYPE) ?? forSpecies[0]);
    if (!sd) return null;

    const unitStr = unitName(sd.data_unit);

    const sameMeasurementOthers = forSpecies.filter((e) => e !== sd);
    const groupId = (measurement as { group_id?: string }).group_id;
    const siblingEntries: Array<{ entry: RawSpeciesData; measurementId: string }> = [];
    if (groupId && Array.isArray(allMeasurements)) {
        for (const sibling of allMeasurements) {
            if (!sibling || sibling.id === measurement.id) continue;
            if ((sibling as { group_id?: string }).group_id !== groupId) continue;
            const sibEntries = (Array.isArray(sibling.species_data) ? sibling.species_data : []) as RawSpeciesData[];
            for (const e of sibEntries) {
                if (e?.species_id !== speciesId) continue;
                if (!Array.isArray(e.data) || e.data.length === 0) continue;
                siblingEntries.push({ entry: e, measurementId: sibling.id as string });
            }
        }
    }

    const toReplicate = (e: RawSpeciesData, measurementId: string, index: number): SpeciesReplicate => ({
        // Keyed by data_type so the row is stable and self-describing when a
        // species carries several series.
        id: `${e.species_id}_${e.data_type ?? `rep${index}`}`,
        species_id: e.species_id,
        measurement_id: measurementId,
        data: Array.isArray(e.data) ? e.data : [],
        time: Array.isArray(e.time) ? e.time : [],
        data_unit: unitName(e.data_unit),
        time_unit: unitName(e.time_unit),
        data_unit_def: typeof e.data_unit === "string" ? undefined : e.data_unit,
        time_unit_def: typeof e.time_unit === "string" ? undefined : e.time_unit,
        data_type: e.data_type,
        is_calculated: e.is_simulated ?? false,
    });

    const replicates = [
        ...(Array.isArray(sd.data) && sd.data.length > 0 ? [toReplicate(sd, measurement.id as string, 0)] : []),
        ...sameMeasurementOthers
            .filter((e) => Array.isArray(e.data) && e.data.length > 0)
            .map((e, i) => toReplicate(e, measurement.id as string, i + 1)),
        ...siblingEntries.map(({ entry, measurementId }, i) => toReplicate(entry, measurementId, i + 1)),
    ];

    return {
        init_conc: sd.initial ?? null,
        unit: unitStr,
        unit_def: typeof sd.data_unit === "string" ? undefined : sd.data_unit,
        prepared: sd.prepared,
        data_type: sd.data_type,
        is_simulated: sd.is_simulated ?? false,
        measurement_id: measurement.id,
        species_id: sd.species_id,
        replicates,
    };
};

// ---------------------------------------------------------------------------
// Data type ⇄ unit agreement (see checkDataTypeUnit in src/lib/units.ts)
// ---------------------------------------------------------------------------

/** A warning card: what disagrees, and numbered steps to resolve it. */
function DataTypeUnitNotice({
    checks,
    compact = false,
    action,
}: {
    checks: { label?: string; check: DataTypeUnitCheck }[];
    compact?: boolean;
    action?: ReactNode;
}) {
    // One notice per distinct disagreement: replicates that repeat the
    // entry-level pairing collapse into the first, keeping their labels.
    const flagged: { label?: string; check: DataTypeUnitCheck }[] = [];
    for (const c of checks) {
        if (c.check.status !== "warning" && c.check.status !== "unknown") continue;
        const dup = flagged.find((f) => f.check.message === c.check.message);
        if (dup) {
            if (c.label) dup.label = dup.label ? `${dup.label}, ${c.label}` : c.label;
            continue;
        }
        flagged.push({ ...c });
    }
    if (flagged.length === 0) return null;
    return (
        <div
            role="alert"
            className={cn(
                "bg-warning-wash text-warning ring-state rounded-md px-3 py-2 text-[13px]",
                compact ? "mt-2" : "mt-3",
            )}
        >
            {flagged.map(({ label, check }, i) => (
                <div key={i} className={cn(i > 0 && "border-warning/30 mt-2 border-t pt-2")}>
                    <div className="flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                        <p className="flex-1 leading-snug">
                            {label && <span className="font-data mr-1 text-[11px] opacity-80">{label}</span>}
                            {check.message}
                        </p>
                        {i === 0 && action}
                    </div>
                    {check.guidance.length > 0 && (
                        <details className="mt-1 pl-5">
                            <summary className="cursor-pointer text-xs font-semibold select-none">
                                How to convert or fix ({check.guidance.length} step{check.guidance.length === 1 ? "" : "s"})
                            </summary>
                            <ol className="text-foreground/85 mt-1 list-decimal space-y-1 pl-4 text-xs leading-relaxed">
                                {check.guidance.map((g, gi) => (
                                    <li key={gi}>{g}</li>
                                ))}
                            </ol>
                        </details>
                    )}
                </div>
            ))}
        </div>
    );
}

// ---------------------------------------------------------------------------
// Species data dialog (shared by every species row)
// ---------------------------------------------------------------------------

function SpeciesDataDialog({
    open,
    onOpenChange,
    name,
    idPrefix,
    form,
    setForm,
    sourceVersion,
    onSave,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    name: string;
    idPrefix: string;
    form: SpeciesForm;
    setForm: React.Dispatch<React.SetStateAction<SpeciesForm>>;
    sourceVersion: SourceVersion;
    onSave: () => void;
}) {
    const isV2 = sourceVersion === "v2";
    // Live agreement check between the chosen data type and unit.
    const dataTypeCheck = checkDataTypeUnit(
        form.data_type,
        (isV2 ? ((form as { unitDef?: UnitDefinition | null }).unitDef ?? form.unit) : form.unit) || null,
    );
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent size="md">
                <DialogHeader>
                    <DialogTitle>Measurement data — {name}</DialogTitle>
                    <DialogDescription>
                        Initial concentration, unit and data type of this species on the selected measurement.
                    </DialogDescription>
                </DialogHeader>
                <DialogBody>
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                        <Field>
                            <FieldLabel htmlFor={`${idPrefix}-init`}>Initial concentration</FieldLabel>
                            <Input
                                id={`${idPrefix}-init`}
                                type="number"
                                placeholder="e.g. 1.5e-3"
                                className="font-data"
                                value={form.init_conc ?? ""}
                                onChange={(e) => setForm((f) => ({ ...f, init_conc: e.target.value }))}
                            />
                        </Field>
                        <Field>
                            <FieldLabel htmlFor={`${idPrefix}-prepared`}>Prepared amount</FieldLabel>
                            <Input
                                id={`${idPrefix}-prepared`}
                                type="number"
                                placeholder="Amount before measurement"
                                className="font-data"
                                value={form.prepared ?? ""}
                                onChange={(e) => setForm((f) => ({ ...f, prepared: e.target.value }))}
                            />
                        </Field>
                        <Field className="md:col-span-2">
                            <FieldLabel>Unit {isV2 ? "(EnzymeML v2 unit definition)" : ""}</FieldLabel>
                            {isV2 ? (
                                <UnitDefinitionEditor
                                    label=""
                                    value={(form as { unitDef?: UnitDefinition | null }).unitDef ?? (form.unit ? ({ name: form.unit } as UnitDefinition) : null)}
                                    onChange={(ud: UnitDefinition) =>
                                        setForm((f) => ({ ...f, unitDef: ud, unit: ud?.name || "" }))
                                    }
                                />
                            ) : (
                                <Input
                                    placeholder="e.g. mmol/L"
                                    className="font-data"
                                    value={form.unit ?? ""}
                                    onChange={(e) => setForm((f) => ({ ...f, unit: e.target.value }))}
                                />
                            )}
                            <FieldDescription>
                                {isV2
                                    ? "v2 documents carry a full UnitDefinition with base units for standards compliance."
                                    : "Legacy v1 simple unit string."}
                            </FieldDescription>
                        </Field>
                        <Field>
                            <FieldLabel>Data type</FieldLabel>
                            <Select value={form.data_type} onValueChange={(v) => setForm((f) => ({ ...f, data_type: v }))}>
                                <SelectTrigger>
                                    <SelectValue placeholder="Select data type" />
                                </SelectTrigger>
                                <SelectContent>
                                    {DATA_TYPES.map((dt) => (
                                        <SelectItem key={dt} value={dt}>
                                            {dt}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                            {dataTypeCheck.status === "ok" && (
                                dataTypeCheck.guidance.length ? (
                                    <FieldDescription>{dataTypeCheck.guidance[0]}</FieldDescription>
                                ) : (
                                    <FieldDescription className="text-success">
                                        Unit and data type agree ({dataTypeCheck.expected}).
                                    </FieldDescription>
                                )
                            )}
                        </Field>
                        <label className="flex items-center gap-2 self-end pb-2 text-sm font-medium">
                            <Checkbox
                                checked={!!form.is_simulated}
                                onCheckedChange={(checked) => setForm((f) => ({ ...f, is_simulated: checked === true }))}
                            />
                            Simulated data
                        </label>
                        {dataTypeCheck.status !== "ok" && dataTypeCheck.status !== "missing" && (
                            <div className="md:col-span-2">
                                <DataTypeUnitNotice compact checks={[{ check: dataTypeCheck }]} />
                            </div>
                        )}
                    </div>
                </DialogBody>
                <DialogFooter>
                    <Button variant="outline" onClick={() => onOpenChange(false)}>
                        Cancel
                    </Button>
                    <Button onClick={onSave}>Save</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

// ---------------------------------------------------------------------------
// One species row (protein, small molecule / reactant, or complex)
// ---------------------------------------------------------------------------

type SpeciesRowProps = {
    /** All measurements — a species' other series may live on group siblings. */
    allMeasurements?: MeasurementLike[];
    speciesKey: string;
    species: SpeciesItem;
    kind: "protein" | "reactant" | "complex";
    /** Label handed to the plate-import flow ("Protein" / "Reactant/Compound"). */
    importLabel: string;
    currentMeasurement: MeasurementLike | undefined;
    measurementKey: string;
    onUpdateSpeciesData?: UpdateSpeciesDataFn;
    onDeleteSpecies: DeleteSpeciesFn;
    onDeleteReplicate?: DeleteReplicateFn;
    onImportPlateReplicates: ImportPlateReplicatesFn;
    readOnly?: boolean;
    sourceVersion: SourceVersion;
};

const SpeciesRow = memo(function SpeciesRow({
    allMeasurements,
    speciesKey,
    species,
    kind,
    importLabel,
    currentMeasurement,
    measurementKey,
    onUpdateSpeciesData,
    onDeleteSpecies,
    onDeleteReplicate,
    onImportPlateReplicates,
    readOnly,
    sourceVersion,
}: SpeciesRowProps) {
    const [editOpen, setEditOpen] = useState(false);
    const [form, setForm] = useState<SpeciesForm>({});

    const speciesEntry: SpeciesEntry =
        getSpeciesEntry(currentMeasurement, speciesKey, sourceVersion, kind, undefined, allMeasurements) || {};
    const replicateCount = speciesEntry.replicates?.length ?? 0;
    const initial = speciesEntry.init_conc ?? speciesEntry.initial;
    const missingUnit = initial != null && initial !== "" && !speciesEntry.unit;

    const handleOpenEdit = () => {
        const isV2 = sourceVersion === "v2";
        setForm({
            init_conc: speciesEntry.init_conc ?? speciesEntry.initial ?? "",
            unit: speciesEntry.unit ?? "",
            unitDef: isV2
                ? (speciesEntry.unit_def ??
                  (speciesEntry.unit && typeof speciesEntry.unit === "object" ? (speciesEntry.unit as UnitDefinition) : null))
                : null,
            prepared: speciesEntry.prepared ?? "",
            data_type: speciesEntry.data_type ?? "",
            is_simulated: speciesEntry.is_simulated ?? false,
        });
        setEditOpen(true);
    };

    const handleSave = () => {
        onUpdateSpeciesData?.(kind, measurementKey, speciesKey, form);
        setEditOpen(false);
    };

    return (
        <AccordionItem value={speciesKey} className="border-border-soft">
            <AccordionTrigger className="px-3.5 py-2.5 text-left hover:no-underline">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 pr-2">
                    <span className="truncate text-sm font-semibold">{species.name}</span>
                    <span className="font-data text-subtle-foreground text-[11px]">{species.id}</span>
                    {speciesDataTypes(speciesEntry).map((t) => (
                        <span
                            key={t}
                            className={cn(
                                "rounded-sm border px-1.5 py-px text-[11px] font-medium",
                                t === PEAK_AREA_TYPE ? "text-subtle-foreground border-dashed" : "text-muted-foreground bg-raised",
                            )}
                        >
                            {t}
                        </span>
                    ))}
                    <span className="ml-auto flex items-center gap-3">
                        <span className="text-subtle-foreground hidden text-xs sm:inline">Initial</span>
                        <span className={cn("font-data text-[13px]", missingUnit ? "text-warning" : "text-foreground")}>
                            {initial != null && initial !== "" ? initial : "—"}
                            {speciesEntry.unit ? (
                                <span className="text-muted-foreground ml-1">{formatUnit(speciesEntry.unit)}</span>
                            ) : (
                                missingUnit && <span className="ml-1 text-[11px]">no unit</span>
                            )}
                        </span>
                        <span className={cn("font-data w-16 text-right text-xs", replicateCount ? "text-success" : "text-subtle-foreground")}>
                            {replicateCount} rep{replicateCount === 1 ? "" : "s"}
                        </span>
                    </span>
                </div>
            </AccordionTrigger>
            <AccordionContent className="px-3.5 pb-3.5">
                <dl className="text-muted-foreground grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
                    <dt>Constant</dt>
                    <dd className="text-foreground">{species.constant ? "Yes" : "No"}</dd>
                    <dt>Initial concentration</dt>
                    <dd className="font-data text-foreground">
                        {initial != null && initial !== "" ? initial : "—"}
                        {speciesEntry.unit && <span className="text-muted-foreground ml-1">{formatUnit(speciesEntry.unit)}</span>}
                    </dd>
                    {speciesEntry.prepared != null && speciesEntry.prepared !== "" && (
                        <>
                            <dt>Prepared</dt>
                            <dd className="font-data text-foreground">{speciesEntry.prepared}</dd>
                        </>
                    )}
                </dl>

                {missingUnit && (
                    <div className="bg-warning-wash text-warning ring-state mt-3 flex items-center gap-2 rounded-md px-3 py-2 text-[13px]">
                        <span className="flex-1">Initial concentration has no unit — set one before export.</span>
                        {!readOnly && (
                            <button type="button" className="font-semibold" onClick={handleOpenEdit}>
                                Set unit
                            </button>
                        )}
                    </div>
                )}

                <DataTypeUnitNotice
                    checks={[
                        ...(speciesEntry.data_type
                            ? [{ check: checkDataTypeUnit(speciesEntry.data_type, speciesEntry.unit_def ?? speciesEntry.unit ?? null) }]
                            : []),
                        ...(speciesEntry.replicates ?? [])
                            .map((r) => ({
                                label: r.id,
                                check: checkDataTypeUnit(r.data_type, r.data_unit_def ?? r.data_unit ?? null),
                            })),
                    ]}
                    action={
                        !readOnly ? (
                            <button type="button" className="shrink-0 text-xs font-semibold" onClick={handleOpenEdit}>
                                Review
                            </button>
                        ) : undefined
                    }
                />

                <ReplicateDisplay
                    replicates={speciesEntry.replicates || []}
                    measurementKey={measurementKey}
                    speciesKey={speciesKey}
                    onDeleteReplicate={onDeleteReplicate}
                    readOnly={readOnly}
                />

                {!readOnly && (
                    <div className="border-border-soft mt-4 flex flex-wrap justify-end gap-2 border-t pt-3">
                        <Button size="sm" variant="outline" onClick={handleOpenEdit}>
                            <Pencil />
                            Edit measurement data
                        </Button>
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() => onImportPlateReplicates(importLabel, measurementKey, speciesKey)}
                        >
                            <Table2 />
                            Link plate wells
                        </Button>
                        <Button variant="destructive" size="sm" onClick={() => onDeleteSpecies(kind, measurementKey, speciesKey)}>
                            <Trash2Icon />
                            Remove
                        </Button>
                    </div>
                )}

                <SpeciesDataDialog
                    open={editOpen}
                    onOpenChange={setEditOpen}
                    name={species.name ?? speciesKey}
                    idPrefix={`${kind}-${speciesKey}`}
                    form={form}
                    setForm={setForm}
                    sourceVersion={sourceVersion}
                    onSave={handleSave}
                />
            </AccordionContent>
        </AccordionItem>
    );
});

// ---------------------------------------------------------------------------
// Species group card (Proteins / Small molecules / Complexes)
// ---------------------------------------------------------------------------

function SpeciesGroup({
    title,
    kind,
    importLabel,
    speciesMap,
    emptyKind,
    currentMeasurement,
    measurementKey,
    allMeasurements,
    readOnly,
    sourceVersion,
    onAdd,
    ...rowProps
}: {
    title: string;
    kind: "protein" | "reactant" | "complex";
    importLabel: string;
    speciesMap: SpeciesMap;
    emptyKind: "protein" | "small_molecule" | "reactant" | "complex";
    currentMeasurement: MeasurementLike | undefined;
    measurementKey: string;
    allMeasurements: MeasurementLike[];
    readOnly?: boolean;
    sourceVersion: SourceVersion;
    onAdd: () => void;
    onUpdateSpeciesData?: UpdateSpeciesDataFn;
    onDeleteSpecies: DeleteSpeciesFn;
    onDeleteReplicate?: DeleteReplicateFn;
    onImportPlateReplicates: ImportPlateReplicatesFn;
}) {
    const entries = Object.entries(speciesMap);
    const assigned = entries.filter(([key]) => getSpeciesEntry(currentMeasurement, key, sourceVersion, kind));
    return (
        <section className="bg-card min-w-0 overflow-hidden rounded-xl border shadow-card">
            <div className="border-border-soft flex items-center gap-2.5 border-b px-3.5 py-2.5">
                <h4 className="text-sm font-semibold">{title}</h4>
                <span className="font-data text-subtle-foreground text-xs">
                    {assigned.length}/{entries.length}
                </span>
                {!readOnly && (
                    <Button variant="outline" size="xs" className="ml-auto h-7 gap-1 px-2" onClick={onAdd}>
                        <Plus className="size-3.5" />
                        Add existing
                    </Button>
                )}
            </div>
            {assigned.length > 0 ? (
                <Accordion type="multiple" className="divide-border-soft divide-y">
                    {assigned.map(([key, species]) => (
                        <SpeciesRow
                            key={key}
                            speciesKey={key}
                            species={species}
                            kind={kind}
                            importLabel={importLabel}
                            currentMeasurement={currentMeasurement}
                            measurementKey={measurementKey}
                            allMeasurements={allMeasurements}
                            readOnly={readOnly}
                            sourceVersion={sourceVersion}
                            {...rowProps}
                        />
                    ))}
                </Accordion>
            ) : (
                <div className="p-3">
                    <SpeciesEmptyPlaceholder kind={emptyKind} variant="measurement" />
                </div>
            )}
        </section>
    );
}

// ---------------------------------------------------------------------------
// Stats dialog content
// ---------------------------------------------------------------------------

const StatTile = ({ label, value, note, tone }: { label: string; value: ReactNode; note?: ReactNode; tone?: string }) => (
    <div className="bg-raised min-w-0 rounded-lg border px-3 py-2.5">
        <div className="text-subtle-foreground text-xs">{label}</div>
        <div className={cn("font-data mt-0.5 text-lg font-medium break-words", tone)} title={String(value)}>{value}</div>
        {note && <div className="text-subtle-foreground mt-0.5 text-xs">{note}</div>}
    </div>
);

const StatsContent = ({ stats }: { stats: ReplicateStats }) => (
    <div className="flex flex-col gap-4">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3">
            <StatTile label="Total replicates" value={stats.totalReplicates} note="Across all species" />
            <StatTile label="Data points" value={stats.totalDataPoints} note="Total measurements" />
            <StatTile label="Time range" value={`${stats.minTime} – ${stats.maxTime}`} note={stats.timeUnit} />
        </div>

        <section className="bg-card rounded-xl border p-4 shadow-card">
            <h3 className="mb-3 text-sm font-semibold">Value statistics ({stats.dataUnit})</h3>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-3">
                {/* Significant figures, not toFixed(4): µM data in mol/L read "0.0000". */}
                <StatTile label="Minimum" value={formatNumber(stats.minValue, { sig: 5 })} />
                <StatTile label="Maximum" value={formatNumber(stats.maxValue, { sig: 5 })} />
                <StatTile label="Mean" value={formatNumber(stats.meanValue, { sig: 5 })} tone="text-brand" />
                <StatTile label="Std dev" value={formatNumber(stats.stdDev, { sig: 5 })} />
            </div>
        </section>

        <section className="bg-card rounded-xl border shadow-card">
            <h3 className="border-border-soft border-b px-4 py-3 text-sm font-semibold">Breakdown by species</h3>
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead>Type</TableHead>
                        <TableHead>Species</TableHead>
                        <TableHead className="text-right">Replicates</TableHead>
                        <TableHead className="text-right">Points</TableHead>
                        <TableHead className="text-right">Value range</TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {stats.speciesBreakdown.map((species) => {
                        const pts = species.replicates.flatMap((r) => r.data);
                        return (
                            <TableRow key={`${species.type}-${species.key}`}>
                                <TableCell className="text-muted-foreground text-xs">{species.type}</TableCell>
                                <TableCell className="max-w-48 font-medium break-words">{species.name}</TableCell>
                                <TableCell className="font-data text-right">{species.replicateCount}</TableCell>
                                <TableCell className="font-data text-right">{pts.length}</TableCell>
                                <TableCell className="font-data text-right">
                                    {formatNumber(Math.min(...pts))} – {formatNumber(Math.max(...pts))}
                                </TableCell>
                            </TableRow>
                        );
                    })}
                </TableBody>
            </Table>
        </section>
    </div>
);

// ---------------------------------------------------------------------------
// Series picker row
// ---------------------------------------------------------------------------

const tempLabel = (m: MeasurementLike) => {
    if (m.temperature == null || m.temperature === "") return null;
    const u = unitName(m.temperature_unit ?? undefined);
    return `${m.temperature}${u === "C" ? " °C" : u ? ` ${u}` : ""}`;
};

function SeriesRow({
    measurementKey,
    measurement,
    selected,
    readOnly,
    seriesCount,
    onSelect,
    onCopy,
    onDelete,
    onRemoveFromGroup,
    horizontal,
}: {
    measurementKey: string;
    measurement: MeasurementLike;
    selected: boolean;
    readOnly?: boolean;
    seriesCount: number;
    onSelect: (key: string) => void;
    onCopy: (key: string) => void;
    onDelete: (key: string) => void;
    /** Given for a member of a group that can be edited. */
    onRemoveFromGroup?: (key: string) => void;
    horizontal?: boolean;
}) {
    const label = measurement.name || measurementKey;
    const meta = [tempLabel(measurement), measurement.ph != null && measurement.ph !== "" ? `pH ${measurement.ph}` : null, `${seriesCount} series`]
        .filter(Boolean)
        .join(" · ");
    return (
        <div
            role="button"
            tabIndex={0}
            aria-pressed={selected}
            onClick={() => onSelect(measurementKey)}
            onKeyDown={(e) => e.key === "Enter" && onSelect(measurementKey)}
            title={label}
            className={cn(
                "group relative flex min-w-0 cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left transition-colors",
                horizontal && "w-44 shrink-0",
                selected ? "bg-brand-wash text-brand" : "hover:bg-accent text-foreground",
            )}
        >
            <span className="truncate text-sm font-semibold">{label}</span>
            <span className={cn("font-data truncate text-[11px]", selected ? "text-brand/80" : "text-subtle-foreground")}>
                {meta}
            </span>
            {!readOnly && (
                <span className="bg-card absolute top-1.5 right-1.5 hidden items-center gap-0.5 rounded-md border shadow-card group-focus-within:flex group-hover:flex">
                    {onRemoveFromGroup && (
                        <button
                            type="button"
                            className="text-subtle-foreground hover:text-foreground flex size-6 items-center justify-center"
                            onClick={(e) => {
                                e.stopPropagation();
                                onRemoveFromGroup(measurementKey);
                            }}
                            aria-label={`Remove ${label} from its group`}
                            title="Remove from group"
                        >
                            <Ungroup className="size-3.5" />
                        </button>
                    )}
                    <button
                        type="button"
                        className="text-subtle-foreground hover:text-foreground flex size-6 items-center justify-center"
                        onClick={(e) => {
                            e.stopPropagation();
                            onCopy(measurementKey);
                        }}
                        aria-label={`Duplicate ${label}`}
                        title="Duplicate"
                    >
                        <CopyIcon className="size-3.5" />
                    </button>
                    <button
                        type="button"
                        className="text-subtle-foreground hover:text-danger flex size-6 items-center justify-center"
                        onClick={(e) => {
                            e.stopPropagation();
                            onDelete(measurementKey);
                        }}
                        aria-label={`Delete ${label}`}
                        title="Delete"
                    >
                        <Trash2Icon className="size-3.5" />
                    </button>
                </span>
            )}
        </div>
    );
}

/** Dotted frame around the rows of the measurements that share a `group_id`. */
function GroupFrame({
    groupId,
    count,
    onEdit,
    horizontal,
    children,
}: {
    groupId: string;
    count: number;
    onEdit?: (groupId: string) => void;
    horizontal?: boolean;
    children: ReactNode;
}) {
    return (
        <div
            role="group"
            aria-label={`Group ${groupId}`}
            className={cn(
                "border-subtle-foreground/60 flex min-w-0 flex-col rounded-lg border-2 border-dotted p-0.5",
                horizontal ? "shrink-0" : "my-1",
            )}
        >
            <div className="text-subtle-foreground flex h-6 min-w-0 items-center gap-1.5 pl-1.5 text-[11px] font-semibold">
                <span className={cn("truncate", horizontal && "max-w-40")} title={groupId}>
                    {groupId}
                </span>
                <span className="font-data font-normal">{count}</span>
                {onEdit && (
                    <button
                        type="button"
                        className="hover:text-foreground ml-auto flex size-6 shrink-0 items-center justify-center"
                        onClick={() => onEdit(groupId)}
                        aria-label={`Edit group ${groupId}`}
                        title="Rename group, add or remove measurements"
                    >
                        <Pencil className="size-3" />
                    </button>
                )}
            </div>
            <div className={cn("flex min-w-0", horizontal ? "gap-1" : "flex-col gap-0.5")}>{children}</div>
        </div>
    );
}

// ---------------------------------------------------------------------------
// Main MeasurementPanel component
// ---------------------------------------------------------------------------

type MeasurementPanelProps = {
    readOnly?: boolean;
    measurementsData?: MeasurementLike[] | Record<string, MeasurementLike>;
    selectedMeasurementKey?: string;
    onSelectMeasurement: (key: string) => void;
    onCopyMeasurement: (key: string) => void;
    onDeleteMeasurement: (key: string) => void;
    onAddMeasurement?: () => void;
    /** Open the group dialog (null: new group). Omitted where groups are read-only. */
    onEditGroup?: (groupId: string | null) => void;
    onRemoveFromGroup?: (key: string) => void;
    proteinData?: SpeciesItem[] | SpeciesMap;
    reactantData?: SpeciesItem[] | SpeciesMap;
    smallMoleculeData?: SpeciesItem[] | SpeciesMap;
    complexData?: SpeciesItem[] | SpeciesMap;
    onAddSpecies?: (kind: string, measurementKey: string) => void;
    onAddExistSpecies: (kind: string, measurementKey: string) => void;
    onUpdateSpeciesData?: UpdateSpeciesDataFn;
    onDeriveSeries?: (measurementKey: string, result: DeriveSeriesResult) => void;
    onSaveAnalysisParameter?: (measurementKey: string, result: AnalysisParameterResult) => void;
    onApplyPeakAnalysis?: (measurementKey: string, speciesId: string, result: unknown) => void;
    onDeleteSpecies: DeleteSpeciesFn;
    onDeleteReplicate?: DeleteReplicateFn;
    onImportPlateReplicates: ImportPlateReplicatesFn;
    updateEnvMetrics?: (metrics: unknown) => void;
    sourceVersion: SourceVersion;
};

const toMap = <T extends { id?: string }>(data: T[] | Record<string, T> | undefined): Record<string, T> => {
    if (Array.isArray(data)) return Object.fromEntries(data.map((x) => [x.id as string, x]));
    return data || {};
};

const MeasurementPanel = memo(
    ({
        readOnly,
        measurementsData,
        selectedMeasurementKey,
        onSelectMeasurement,
        onCopyMeasurement,
        onDeleteMeasurement,
        onAddMeasurement,
        onEditGroup,
        onRemoveFromGroup,
        proteinData,
        reactantData,
        smallMoleculeData,
        complexData,
        onAddExistSpecies,
        onUpdateSpeciesData,
        onApplyPeakAnalysis,
        onDeriveSeries,
        onSaveAnalysisParameter,
        onDeleteSpecies,
        onDeleteReplicate,
        onImportPlateReplicates,
        updateEnvMetrics,
        sourceVersion,
    }: MeasurementPanelProps) => {
        const [showStats, setShowStats] = useState(false);
        const [showRegression, setShowRegression] = useState(false);
        const [showCompare, setShowCompare] = useState(false);
        const [compareKeys, setCompareKeys] = useState<Set<string>>(new Set());

        // Normalise measurements to a plain object keyed by id, regardless of
        // whether the prop arrives as an array or an object.
        const measurementsMap = useMemo<Record<string, MeasurementLike>>(() => toMap(measurementsData), [measurementsData]);

        // Flat list for group-sibling lookups (see getSpeciesEntry).
        const allMeasurements = useMemo<MeasurementLike[]>(() => Object.values(measurementsMap), [measurementsMap]);

        // speciesId → data_type → how many measurements carry that pairing with
        // actual data. Feeds the Convert popover's batch option.
        const seriesMeasurementCounts = useDeepStable(
            useMemo(() => {
                const counts: Record<string, Record<string, number>> = {};
                const bump = (speciesId?: string, dataType?: string) => {
                    if (!speciesId || !dataType) return;
                    counts[speciesId] ??= {};
                    counts[speciesId][dataType] = (counts[speciesId][dataType] ?? 0) + 1;
                };
                for (const m of allMeasurements) {
                    if (Array.isArray(m?.species_data)) {
                        for (const sd of m.species_data as RawSpeciesData[]) {
                            if (!Array.isArray(sd.data) || sd.data.length === 0) continue;
                            bump(sd.species_id, sd.data_type);
                        }
                    } else if (m?.species_dict) {
                        // v1: count the measurement once per type, not each replicate.
                        for (const bucket of ["proteins", "reactants"] as const) {
                            for (const [speciesId, entry] of Object.entries(m.species_dict[bucket] ?? {})) {
                                const seen = new Set<string>();
                                for (const rep of (entry as { replicates?: SpeciesReplicate[] })?.replicates ?? []) {
                                    if (!rep?.data_type || !rep.data?.length) continue;
                                    if (seen.has(rep.data_type)) continue;
                                    seen.add(rep.data_type);
                                    bump(speciesId, rep.data_type);
                                }
                            }
                        }
                    }
                }
                return counts;
            }, [allMeasurements]),
        );

        const proteinDataMap = useMemo<SpeciesMap>(() => toMap(proteinData), [proteinData]);
        const reactantDataMap = useMemo<SpeciesMap>(() => toMap(reactantData), [reactantData]);
        const smallMoleculeDataMap = useMemo<SpeciesMap>(() => toMap(smallMoleculeData), [smallMoleculeData]);
        const complexDataMap = useMemo<SpeciesMap>(() => toMap(complexData), [complexData]);

        // v2 docs render small molecules; v1 docs render reactants.
        const isV2 = sourceVersion !== "v1";
        const nonProteinDataMap = isV2 ? smallMoleculeDataMap : reactantDataMap;
        const nonProteinLabel = isV2 ? "Small molecules" : "Reactants";
        const nonProteinLabelSingular = isV2 ? "Small Molecule" : "Reactant";

        const currentMeasurement = selectedMeasurementKey ? measurementsMap[selectedMeasurementKey] : undefined;

        const { chartData: chartDataRaw, chartDataUnit, dataType, chartTimeUnit } = useMemo(() => {
            const result = buildMeasurementSeries(currentMeasurement, allMeasurements);
            return {
                chartData: result.series,
                chartDataUnit: result.dataUnit,
                dataType: result.dataType,
                chartTimeUnit: result.timeUnit,
            };
        }, [currentMeasurement, allMeasurements]);

        // A collaborator's WebSocket update replaces the whole document, so the
        // freshly-built series gets a new reference even when unchanged. Hold
        // the previous reference so the memoised chart can skip re-rendering.
        const chartData = useDeepStable(chartDataRaw);

        // Declared concentrations for every species on the measurement, data or
        // not, so the chart can mark them. Stabilised for the same reason.
        const concentrationMarkers = useDeepStable(
            useMemo(() => buildConcentrationMarkers(currentMeasurement), [currentMeasurement]),
        );

        // Series count per measurement, for the picker's meta line.
        const seriesCounts = useMemo(() => {
            const out: Record<string, number> = {};
            for (const [key, m] of Object.entries(measurementsMap)) {
                out[key] = buildMeasurementSeries(m).series.length;
            }
            return out;
        }, [measurementsMap]);

        const handleApplyPeakAnalysis = useCallback(
            (speciesId: string, result: unknown) => {
                if (!onApplyPeakAnalysis || !selectedMeasurementKey) return;
                onApplyPeakAnalysis(selectedMeasurementKey, speciesId, result);
            },
            [onApplyPeakAnalysis, selectedMeasurementKey],
        );

        const handleDeriveSeries = useCallback(
            (result: DeriveSeriesResult) => {
                if (!onDeriveSeries || !selectedMeasurementKey) return;
                onDeriveSeries(selectedMeasurementKey, result);
            },
            [onDeriveSeries, selectedMeasurementKey],
        );

        const handleSaveAnalysisParameter = useCallback(
            (result: AnalysisParameterResult) => {
                if (!onSaveAnalysisParameter || !selectedMeasurementKey) return;
                onSaveAnalysisParameter(selectedMeasurementKey, result);
            },
            [onSaveAnalysisParameter, selectedMeasurementKey],
        );

        // Reference-stabilised (see chartData above) — the other heavy prop
        // handed to the memoised chart.
        const speciesMolecularMass = useDeepStable(
            useMemo(() => {
                const map: Record<string, number | undefined> = {};
                for (const p of Object.values(proteinDataMap)) {
                    if (p?.id && p.molecular_mass != null) map[p.id] = p.molecular_mass;
                }
                for (const s of Object.values(nonProteinDataMap)) {
                    if (s?.id && s.molecular_mass != null) map[s.id] = s.molecular_mass;
                }
                return map;
            }, [proteinDataMap, nonProteinDataMap]),
        );

        const replicateStats = useMemo<ReplicateStats | null>(() => {
            if (!currentMeasurement) return null;

            const allReplicates: SpeciesReplicate[] = [];
            const speciesBreakdown: SpeciesBreakdown[] = [];

            Object.entries(proteinDataMap).forEach(([pKey]) => {
                const entry = getSpeciesEntry(currentMeasurement, pKey, sourceVersion, "protein");
                if (entry?.replicates && entry.replicates.length > 0) {
                    speciesBreakdown.push({
                        type: "Protein",
                        key: pKey,
                        name: proteinDataMap[pKey]?.name || pKey,
                        replicateCount: entry.replicates.length,
                        replicates: entry.replicates,
                    });
                    allReplicates.push(...entry.replicates);
                }
            });

            Object.entries(nonProteinDataMap).forEach(([rKey]) => {
                const entry = getSpeciesEntry(currentMeasurement, rKey, sourceVersion, "reactant");
                if (entry?.replicates && entry.replicates.length > 0) {
                    speciesBreakdown.push({
                        type: nonProteinLabelSingular,
                        key: rKey,
                        name: nonProteinDataMap[rKey]?.name || rKey,
                        replicateCount: entry.replicates.length,
                        replicates: entry.replicates,
                    });
                    allReplicates.push(...entry.replicates);
                }
            });

            if (allReplicates.length === 0) return null;

            const allDataPoints = allReplicates.flatMap((r) => r.data);
            const allTimePoints = allReplicates.flatMap((r) => r.time);
            const totalDataPoints = allDataPoints.length;
            const minValue = Math.min(...allDataPoints);
            const maxValue = Math.max(...allDataPoints);
            const meanValue = allDataPoints.reduce((a, b) => a + b, 0) / allDataPoints.length;
            const stdDev = Math.sqrt(
                allDataPoints.reduce((sum, val) => sum + Math.pow(val - meanValue, 2), 0) / allDataPoints.length,
            );

            return {
                totalReplicates: allReplicates.length,
                totalDataPoints,
                minValue,
                maxValue,
                meanValue,
                stdDev,
                minTime: Math.min(...allTimePoints),
                maxTime: Math.max(...allTimePoints),
                timeUnit: allReplicates[0]?.time_unit || "",
                dataUnit: allReplicates[0]?.data_unit || "",
                speciesBreakdown,
            };
        }, [currentMeasurement, sourceVersion, proteinDataMap, nonProteinDataMap, nonProteinLabelSingular]);

        const measurementEntries = useMemo(() => Object.entries(measurementsMap), [measurementsMap]);
        const pickerItems = useMemo(() => groupEntries(measurementEntries), [measurementEntries]);

        const compareSeries = useMemo(() => {
            const combined: ChartSeriesEntry[] = [];
            for (const key of compareKeys) {
                const measurement = measurementsMap[key];
                if (!measurement) continue;
                const { series } = buildMeasurementSeries(measurement);
                for (const s of series) {
                    combined.push({ ...s, title: `${measurement.name || key} · ${s.title}` });
                }
            }
            return combined;
        }, [compareKeys, measurementsMap]);

        const handleOpenCompare = () => {
            setCompareKeys(new Set(measurementEntries.map(([key]) => key)));
            setShowCompare(true);
        };

        const toggleCompareKey = (key: string, checked: boolean) => {
            setCompareKeys((prev) => {
                const next = new Set(prev);
                if (checked) next.add(key);
                else next.delete(key);
                return next;
            });
        };

        const timepoints = chartData.reduce((n, s) => Math.max(n, s.xValues.length), 0);
        const rowProps = { onUpdateSpeciesData, onDeleteSpecies, onDeleteReplicate, onImportPlateReplicates };

        const seriesRow = (
            orientation: "vertical" | "horizontal",
            key: string,
            measurement: MeasurementLike,
            grouped: boolean,
        ) => (
            <SeriesRow
                key={key}
                measurementKey={key}
                measurement={measurement}
                selected={selectedMeasurementKey === key}
                readOnly={readOnly}
                seriesCount={seriesCounts[key] ?? 0}
                onSelect={onSelectMeasurement}
                onCopy={onCopyMeasurement}
                onDelete={onDeleteMeasurement}
                onRemoveFromGroup={grouped ? onRemoveFromGroup : undefined}
                horizontal={orientation === "horizontal"}
            />
        );

        const picker = (orientation: "vertical" | "horizontal") => (
            <div
                className={cn(
                    orientation === "vertical"
                        ? "flex flex-col gap-0.5"
                        : "content-scroll flex items-end gap-1 overflow-x-auto pb-1",
                )}
            >
                {pickerItems.map((item) =>
                    item.kind === "single" ? (
                        seriesRow(orientation, item.key, item.measurement, false)
                    ) : (
                        <GroupFrame
                            key={`group:${item.groupId}`}
                            groupId={item.groupId}
                            count={item.members.length}
                            onEdit={readOnly ? undefined : onEditGroup}
                            horizontal={orientation === "horizontal"}
                        >
                            {item.members.map((m) => seriesRow(orientation, m.key, m.measurement, true))}
                        </GroupFrame>
                    ),
                )}
                {!readOnly && onAddMeasurement && (
                    <button
                        type="button"
                        onClick={onAddMeasurement}
                        className={cn(
                            "text-muted-foreground hover:text-foreground hover:border-brand/60 flex h-9 items-center justify-center gap-1.5 rounded-lg border border-dashed px-2.5 text-[13px] font-medium transition-colors",
                            orientation === "vertical" ? "mt-1.5" : "w-40 shrink-0 self-center",
                        )}
                    >
                        <Plus className="size-3.5" />
                        Add measurement
                    </button>
                )}
                {!readOnly && onEditGroup && (
                    <button
                        type="button"
                        onClick={() => onEditGroup(null)}
                        className={cn(
                            "text-muted-foreground hover:text-foreground hover:border-brand/60 flex h-9 items-center justify-center gap-1.5 rounded-lg border border-dotted px-2.5 text-[13px] font-medium transition-colors",
                            orientation === "vertical" ? "mt-1" : "w-40 shrink-0 self-center",
                        )}
                    >
                        <Group className="size-3.5" />
                        New group
                    </button>
                )}
            </div>
        );

        if (measurementEntries.length === 0) {
            return (
                <div className="text-muted-foreground flex flex-col items-center gap-2 rounded-xl border border-dashed px-6 py-10 text-center">
                    <p className="text-sm">No measurements yet.</p>
                    {!readOnly && onAddMeasurement && (
                        <Button variant="outline" size="sm" onClick={onAddMeasurement}>
                            <Plus />
                            Add measurement
                        </Button>
                    )}
                </div>
            );
        }

        return (
            <div className="flex w-full min-w-0 flex-col gap-4 @3xl/main:flex-row @3xl/main:gap-5">
                {/* ---- Series picker ---- */}
                {/*
                 * On desktop the picker is sticky and must never outgrow the
                 * measurement it sits beside. The wrapper is a stretched flex
                 * item, so its height is the detail column's height — but only
                 * because `contain: size` stops the list's own content from
                 * counting toward the row height. The panel then resolves its
                 * `100%` against that: detail height plus a little room, or
                 * the visible area (viewport minus the dashboard header and the
                 * sticky top/bottom offset) if that is smaller, with a floor so
                 * the list stays usable next to a very short detail column.
                 * `min-h-0` on the list lets it shrink below its content and
                 * scroll.
                 */}
                <div className="flex flex-col @3xl/main:w-52 @3xl/main:shrink-0 @3xl/main:contain-size">
                    <aside className="bg-card flex flex-col rounded-xl border p-2 shadow-card @3xl/main:sticky @3xl/main:top-4 @3xl/main:max-h-[max(14rem,min(calc(100%+1rem),calc(100svh-3.75rem-2rem)))]">
                        <div className="text-subtle-foreground flex shrink-0 items-center px-2.5 pt-1 pb-2 text-xs font-semibold">
                            Measurements in this document
                            <span className="font-data ml-auto">{measurementEntries.length}</span>
                        </div>
                        <div className="content-scroll hidden min-h-0 overflow-y-auto @3xl/main:block">{picker("vertical")}</div>
                        <div className="@3xl/main:hidden">{picker("horizontal")}</div>
                    </aside>
                </div>

                {/* ---- Measurement detail ---- */}
                <div className="flex min-w-0 flex-1 flex-col gap-4">
                    {!currentMeasurement || !selectedMeasurementKey ? (
                        <div className="text-muted-foreground flex items-center justify-center rounded-xl border border-dashed py-12 text-sm">
                            Select a measurement to view its species and data.
                        </div>
                    ) : (
                        <>
                            <div className="flex min-w-0 flex-wrap items-start gap-3">
                                <div className="min-w-0 flex-1">
                                    <h3 className="truncate text-[22px] font-semibold tracking-[-0.02em]">
                                        {currentMeasurement.name || selectedMeasurementKey}
                                    </h3>
                                    <div className="font-data text-subtle-foreground mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
                                        <span className="text-subtle-foreground/80">{selectedMeasurementKey}</span>
                                        {currentMeasurement.ph != null && currentMeasurement.ph !== "" && (
                                            <span className="inline-flex items-center gap-1">
                                                <Droplet className="size-3.5" />
                                                pH {currentMeasurement.ph}
                                            </span>
                                        )}
                                        {tempLabel(currentMeasurement) && (
                                            <span className="inline-flex items-center gap-1">
                                                <Thermometer className="size-3.5" />
                                                {tempLabel(currentMeasurement)}
                                            </span>
                                        )}
                                        {timepoints > 0 && <span>{timepoints} timepoints</span>}
                                        {replicateStats && <span>{replicateStats.totalReplicates} replicates</span>}
                                    </div>
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                    {measurementEntries.length >= 2 && (
                                        <Button size="sm" variant="outline" onClick={handleOpenCompare}>
                                            <Layers />
                                            Compare
                                        </Button>
                                    )}
                                    {replicateStats && (
                                        <>
                                            <Button variant="outline" size="sm" onClick={() => setShowStats(true)}>
                                                <BarChart3 />
                                                Statistics
                                            </Button>
                                            <Button size="sm" onClick={() => setShowRegression(true)}>
                                                <TrendingUp />
                                                Regression
                                            </Button>
                                        </>
                                    )}
                                </div>
                            </div>

                            {/* Chart + stats card */}
                            <div className="flex min-w-0 flex-col gap-3.5 @2xl/main:flex-row @2xl/main:items-stretch">
                                <div className="bg-card min-w-0 flex-1 rounded-xl border p-3 shadow-card">
                                    <Suspense fallback={<ChartFallback />}>
                                        <MultiLineChart
                                            series={chartData}
                                            concentrationMarkers={concentrationMarkers}
                                            xAxisLabel={chartTimeUnit ? `Time (${chartTimeUnit})` : "Time"}
                                            yAxisLabel={`${dataType ?? "Value"} (${chartDataUnit ?? ""})`}
                                            dataType={dataType}
                                            readOnly={readOnly}
                                            measurementKey={selectedMeasurementKey}
                                            speciesMolecularMass={speciesMolecularMass}
                                            seriesMeasurementCounts={seriesMeasurementCounts}
                                            onDeriveSeries={onDeriveSeries ? handleDeriveSeries : undefined}
                                            onSaveAnalysisParameter={onSaveAnalysisParameter ? handleSaveAnalysisParameter : undefined}
                                            onApplyPeakAnalysis={onApplyPeakAnalysis ? handleApplyPeakAnalysis : undefined}
                                        />
                                    </Suspense>
                                </div>
                                <dl className="bg-card flex shrink-0 flex-col gap-2 rounded-xl border p-3.5 text-[13px] shadow-card @2xl/main:w-48">
                                    <dt className="text-subtle-foreground text-xs font-semibold">Total replicates</dt>
                                    <dd className="font-data text-[22px] leading-tight font-medium">{replicateStats?.totalReplicates ?? 0}</dd>
                                    <div className="bg-border-soft my-0.5 h-px" />
                                    {[
                                        ["Data type", dataType ?? "—"],
                                        ["Data unit", chartDataUnit ?? "—"],
                                        ["Time unit", chartTimeUnit || "—"],
                                        ["Points", replicateStats?.totalDataPoints ?? 0],
                                        ["Series", chartData.length],
                                    ].map(([k, v]) => (
                                        <div key={String(k)} className="flex justify-between gap-2">
                                            <dt className="text-subtle-foreground">{k}</dt>
                                            <dd className="font-data truncate">{String(v)}</dd>
                                        </div>
                                    ))}
                                </dl>
                            </div>

                            {/* Environment metrics */}
                            <EnvironmentMetrics
                                measurement={currentMeasurement}
                                onUpdateMetrics={updateEnvMetrics}
                                readOnly={readOnly}
                                sourceVersion={sourceVersion}
                            />

                            {/* ---- Species in this measurement ---- */}
                            <div className="flex items-baseline gap-2.5">
                                <h4 className="text-[15px] font-semibold">Species in this measurement</h4>
                                <span className="text-subtle-foreground text-[13px]">
                                    {replicateStats
                                        ? `${replicateStats.speciesBreakdown.length} with data`
                                        : "None carry data yet"}
                                </span>
                            </div>

                            {Object.keys(proteinDataMap).length > 0 && (
                                <SpeciesGroup
                                    title="Proteins"
                                    kind="protein"
                                    importLabel="Protein"
                                    speciesMap={proteinDataMap}
                                    emptyKind="protein"
                                    currentMeasurement={currentMeasurement}
                                    measurementKey={selectedMeasurementKey}
                                    allMeasurements={allMeasurements}
                                    readOnly={readOnly}
                                    sourceVersion={sourceVersion}
                                    onAdd={() => onAddExistSpecies("protein", selectedMeasurementKey)}
                                    {...rowProps}
                                />
                            )}

                            {Object.keys(nonProteinDataMap).length > 0 && (
                                <SpeciesGroup
                                    title={nonProteinLabel}
                                    kind="reactant"
                                    importLabel="Reactant/Compound"
                                    speciesMap={nonProteinDataMap}
                                    emptyKind={isV2 ? "small_molecule" : "reactant"}
                                    currentMeasurement={currentMeasurement}
                                    measurementKey={selectedMeasurementKey}
                                    allMeasurements={allMeasurements}
                                    readOnly={readOnly}
                                    sourceVersion={sourceVersion}
                                    onAdd={() => onAddExistSpecies(isV2 ? "small_molecule" : "reactant", selectedMeasurementKey)}
                                    {...rowProps}
                                />
                            )}

                            {isV2 && Object.keys(complexDataMap).length > 0 && (
                                <SpeciesGroup
                                    title="Complexes"
                                    kind="complex"
                                    importLabel="Reactant/Compound"
                                    speciesMap={complexDataMap}
                                    emptyKind="complex"
                                    currentMeasurement={currentMeasurement}
                                    measurementKey={selectedMeasurementKey}
                                    allMeasurements={allMeasurements}
                                    readOnly={readOnly}
                                    sourceVersion={sourceVersion}
                                    onAdd={() => onAddExistSpecies("complex", selectedMeasurementKey)}
                                    {...rowProps}
                                />
                            )}

                            {Object.keys(proteinDataMap).length === 0 && Object.keys(nonProteinDataMap).length === 0 && (
                                <div className="grid grid-cols-1 gap-4 @4xl/main:grid-cols-2">
                                    <SpeciesEmptyPlaceholder kind="protein" />
                                    <SpeciesEmptyPlaceholder kind={isV2 ? "small_molecule" : "reactant"} />
                                </div>
                            )}

                            {/* Stats dialog */}
                            <Dialog open={showStats} onOpenChange={(open) => !open && setShowStats(false)}>
                                <DialogContent size="md">
                                    <DialogHeader>
                                        <DialogTitle>Statistics — {currentMeasurement?.name || "measurement"}</DialogTitle>
                                        <DialogDescription>Summary statistics for the replicates on this measurement.</DialogDescription>
                                    </DialogHeader>
                                    <DialogBody>{showStats && replicateStats && <StatsContent stats={replicateStats} />}</DialogBody>
                                </DialogContent>
                            </Dialog>

                            {/* Regression dialog */}
                            <Dialog open={showRegression} onOpenChange={(open) => !open && setShowRegression(false)}>
                                <DialogContent size="lg">
                                    <DialogHeader>
                                        <DialogTitle>Regression — {currentMeasurement?.name || "measurement"}</DialogTitle>
                                        <DialogDescription>Regression fit chart and results for the replicates on this measurement.</DialogDescription>
                                    </DialogHeader>
                                    <DialogBody>
                                        {showRegression && replicateStats && (
                                            <Suspense fallback={<ChartFallback />}>
                                                <RegressionChart
                                                    speciesBreakdown={replicateStats.speciesBreakdown}
                                                    xAxisLabel={`Time (${replicateStats.timeUnit})`}
                                                    yAxisLabel={`${dataType || "Value"} (${replicateStats.dataUnit})`}
                                                    dataType={dataType}
                                                    title={`Regression: ${currentMeasurement?.name || "Measurement"}`}
                                                />
                                            </Suspense>
                                        )}
                                    </DialogBody>
                                </DialogContent>
                            </Dialog>
                        </>
                    )}
                </div>

                {/* Compare dialog */}
                <Dialog open={showCompare} onOpenChange={(open) => !open && setShowCompare(false)}>
                    <DialogContent size="lg">
                        <DialogHeader>
                            <DialogTitle>Compare measurements</DialogTitle>
                            <DialogDescription>Overlay time-series data from several measurements on one chart.</DialogDescription>
                        </DialogHeader>
                        <DialogBody>
                            <div className="flex flex-wrap items-center gap-2">
                                <Button size="sm" variant="outline" onClick={() => setCompareKeys(new Set(measurementEntries.map(([key]) => key)))}>
                                    Select all
                                </Button>
                                <Button size="sm" variant="outline" onClick={() => setCompareKeys(new Set())}>
                                    Clear
                                </Button>
                                <span className="font-data text-subtle-foreground ml-auto text-xs">
                                    {compareKeys.size} of {measurementEntries.length}
                                </span>
                            </div>
                            <div className="bg-raised flex flex-wrap gap-x-4 gap-y-2 rounded-lg border p-3">
                                {measurementEntries.map(([key, measurement]) => (
                                    <label key={key} className="flex items-center gap-2 text-sm">
                                        <Checkbox
                                            checked={compareKeys.has(key)}
                                            onCheckedChange={(checked) => toggleCompareKey(key, checked === true)}
                                        />
                                        {measurement.name || key}
                                    </label>
                                ))}
                            </div>
                            {compareSeries.length > 0 ? (
                                <Suspense fallback={<ChartFallback />}>
                                    <MultiLineChart series={compareSeries} xAxisLabel="Time" yAxisLabel="Value" title="Measurement comparison" readOnly />
                                </Suspense>
                            ) : (
                                <p className="text-subtle-foreground py-8 text-center text-sm">
                                    Select at least one measurement with data to compare.
                                </p>
                            )}
                        </DialogBody>
                    </DialogContent>
                </Dialog>
            </div>
        );
    },
);

export default MeasurementPanel;
