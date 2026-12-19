import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    CheckCircle2,
    FilePlus2,
    FlaskConical,
    Link,
    Microscope,
    PencilLine,
    Save,
    Search,
    Thermometer,
    Trash2,
    X,
} from "lucide-react";
import PlateImportModal from "@/components/modals/PlateImportModal";
import SpectrometerCreateModal from "@/components/modals/SpectrometerCreateModal";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/number-format";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Separator } from "@/components/ui/separator";
import type {
    SeriesData,
    MeasurementGroup,
    UnifiedPlateReaderOutput,
    SpectrometerUploadResult,
} from "@/types/spectrometer";
export type { SpectrometerUploadResult } from "@/types/spectrometer";

// ─── Types ────────────────────────────────────────────────────────────────────

interface WellMeta {
    sample_identifier: string;
    sample_role: string;
}

interface Props {
    result: SpectrometerUploadResult;
    onClose: () => void;
    onSaved: (updatedData?: UnifiedPlateReaderOutput) => void;
    onDeleted: () => void;
    /** Workspace this file belongs to — needed to list link targets and to
     *  create new documents. Without it the link picker can come up empty. */
    workspaceId?: string | null;
    /** Called after a new EnzymeML document is created from this file. */
    onDocCreated?: (id: string) => void;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const SAMPLE_ROLES = ["sample", "blank", "control", "standard", "unknown"];
const EXPERIMENT_TYPES = ["endpoint", "kinetic", "spectrum", "well_scan"] as const;
// Maximum rows supported (AF = 32 covers all standard plate formats up to 1536-well).
const MAX_ROWS = 32;
const WELL_RE = /^[A-Z]{1,2}\d{1,2}$/;

// Animation classes applied when a TabsContent panel becomes active.
// Radix hides inactive panels with display:none, so only the enter animation
// is reliable. A subtle slide-up + fade gives a clean switching feel.
const TAB_ANIM =
    "data-[state=active]:animate-in data-[state=active]:fade-in-0 data-[state=active]:slide-in-from-bottom-2 data-[state=active]:duration-200 data-[state=active]:ease-out";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function formatDateTime(iso: string | null): string {
    if (!iso) return "—";
    try {
        return new Date(iso).toLocaleString(undefined, {
            year: "numeric",
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
        });
    } catch {
        return iso;
    }
}

function StatPill({
    label,
    value,
}: {
    label: string;
    value: string | number | null | undefined;
}) {
    if (value === null || value === undefined || value === "") return null;
    return (
        <div className="flex flex-col items-center px-3 py-1.5 rounded-md bg-muted/50 border border-border/60 min-w-[56px]">
            <span className="text-[10px] text-muted-foreground leading-none mb-0.5">
                {label}
            </span>
            <span className="text-xs font-semibold text-foreground leading-none">
                {value}
            </span>
        </div>
    );
}

function FieldRow({ label, value }: { label: string; value: React.ReactNode }) {
    if (value === null || value === undefined || value === "") return null;
    return (
        <div className="flex items-baseline gap-3 py-1.5 border-b border-border/50 last:border-0">
            <span className="text-xs text-muted-foreground shrink-0 w-36">{label}</span>
            <span className="text-xs font-medium text-foreground break-words">
                {value}
            </span>
        </div>
    );
}

function tempStats(
    values: (number | null)[],
): { min: number; max: number; mean: number } | null {
    const nums = values.filter((v): v is number => v !== null);
    if (nums.length === 0) return null;
    return {
        min: Math.min(...nums),
        max: Math.max(...nums),
        mean: nums.reduce((a, b) => a + b, 0) / nums.length,
    };
}

// Row-label conversion: A=1 … Z=26, AA=27, AB=28, AC=29, … (same encoding as
// Excel columns, so the well address "AC7" maps to row 29, column 7).
// Single letters: A + C would give 1 and 3; as a double letter AC = 26*1 + 3 = 29.
function rowLetterToNum(s: string): number {
    let n = 0;
    for (const ch of s.toUpperCase()) {
        n = n * 26 + (ch.charCodeAt(0) - 64);
    }
    return n;
}

function numToRowLetter(n: number): string {
    let result = "";
    let rem = n;
    while (rem > 0) {
        const r = (rem - 1) % 26;
        result = String.fromCharCode(65 + r) + result;
        rem = Math.floor((rem - 1) / 26);
    }
    return result;
}

// Accept "H", "h", "16", "af" etc. Returns null for invalid/empty input.
function parseRowInput(s: string): number | null {
    const t = s.trim();
    if (!t) return null;
    if (/^[A-Za-z]{1,2}$/.test(t)) return rowLetterToNum(t);
    const n = parseInt(t, 10);
    return Number.isFinite(n) ? n : null;
}

// ─── Plate ordering ──────────────────────────────────────────────────────────

function parseWell(loc: string): { row: number; col: number } | null {
    const m = loc.match(/^([A-Z]{1,2})(\d{1,2})$/);
    if (!m) return null;
    return { row: rowLetterToNum(m[1]), col: parseInt(m[2], 10) };
}

// Plate (row-major) order: A1, A2, … A12, B1, … — the way a plate is read.
// Non-well locations (cuvette "instrument" etc.) sort after wells, naturally.
function compareWells(a: string, b: string): number {
    const pa = parseWell(a);
    const pb = parseWell(b);
    if (pa && pb) return pa.row - pb.row || pa.col - pb.col;
    if (pa) return -1;
    if (pb) return 1;
    return a.localeCompare(b, undefined, { numeric: true });
}

// ─── Memoised pieces ─────────────────────────────────────────────────────────
// Everything below is keyed on primitives or stable Sets so that toggling one
// well re-renders one cell / one row, not the whole plate and readings list.

/** Thumbnail plate for the overview: one dot per well in the group's layout. */
const MiniPlate = memo(function MiniPlate({
    rows,
    cols,
    wells,
    excluded,
}: {
    rows: number;
    cols: number;
    wells: ReadonlySet<string>;
    excluded: ReadonlySet<string>;
}) {
    const cell = cols > 24 ? 5 : cols > 12 ? 7 : 10;
    const cells: React.ReactNode[] = [];
    for (let r = 1; r <= rows; r++) {
        const rl = numToRowLetter(r);
        for (let c = 1; c <= cols; c++) {
            const loc = `${rl}${c}`;
            const inGroup = wells.has(loc);
            const dropped = inGroup && excluded.has(loc);
            cells.push(
                <span
                    key={loc}
                    title={inGroup ? `${loc}${dropped ? " — deselected" : ""}` : undefined}
                    className={
                        !inGroup ? "bg-border-soft" : dropped ? "bg-danger/55" : "bg-brand"
                    }
                    style={{ width: cell, height: cell, borderRadius: cell >= 7 ? 2 : 1 }}
                />,
            );
        }
    }
    return (
        <div
            role="img"
            aria-label={`${wells.size} wells on a ${rows} × ${cols} plate`}
            className="grid shrink-0"
            style={{ gridTemplateColumns: `repeat(${cols}, ${cell}px)`, gap: 1 }}
        >
            {cells}
        </div>
    );
});

interface PlateCellProps {
    loc: string;
    hasData: boolean;
    excluded: boolean;
    onPointerDown: (loc: string, excluded: boolean) => void;
    onPointerEnter: (loc: string) => void;
}

const PlateCell = memo(function PlateCell({
    loc,
    hasData,
    excluded,
    onPointerDown,
    onPointerEnter,
}: PlateCellProps) {
    return (
        <td className="p-[2px]">
            <button
                type="button"
                disabled={!hasData}
                aria-pressed={hasData ? !excluded : undefined}
                aria-label={hasData ? `${loc}, ${excluded ? "deselected" : "selected"}` : `${loc}, no data`}
                title={hasData ? (excluded ? `Select ${loc}` : `Deselect ${loc}`) : undefined}
                onPointerDown={(e) => {
                    if (!hasData) return;
                    e.preventDefault();
                    onPointerDown(loc, excluded);
                }}
                onPointerEnter={() => hasData && onPointerEnter(loc)}
                className={cn(
                    "font-data flex h-7 w-7 items-center justify-center rounded text-[8px] font-semibold leading-none transition-colors duration-100",
                    !hasData
                        ? "bg-border-soft/60 text-transparent"
                        : excluded
                          ? "bg-card text-muted-foreground border-border cursor-pointer border border-dashed line-through hover:border-brand hover:text-brand hover:no-underline"
                          : "bg-brand-wash text-brand ring-state hover:bg-danger-wash hover:text-danger cursor-pointer",
                )}
            >
                {hasData ? loc : null}
            </button>
        </td>
    );
});

interface PlateRowProps {
    row: string;
    colLabels: number[];
    allWells: ReadonlyMap<string, unknown>;
    excludedWells: ReadonlySet<string>;
    /** Deselected wells in this row, joined — the memo key that makes a
     *  toggle re-render one row of the plate instead of all of them. */
    excludedKey: string;
    hasRowData: boolean;
    onPointerDown: PlateCellProps["onPointerDown"];
    onPointerEnter: PlateCellProps["onPointerEnter"];
    onToggleRow: (row: string) => void;
}

const PlateRow = memo(
    function PlateRow({
        row,
        colLabels,
        allWells,
        excludedWells,
        hasRowData,
        onPointerDown,
        onPointerEnter,
        onToggleRow,
    }: PlateRowProps) {
        return (
            <tr>
                <td className="bg-card sticky left-0 z-10 pr-1 text-right">
                    <button
                        type="button"
                        disabled={!hasRowData}
                        onClick={() => onToggleRow(row)}
                        aria-label={`Toggle row ${row}`}
                        title={hasRowData ? `Toggle row ${row}` : undefined}
                        className={cn(
                            "font-data h-6 w-6 rounded text-[10px] leading-none transition-colors",
                            hasRowData
                                ? "text-muted-foreground hover:bg-brand-wash hover:text-brand cursor-pointer"
                                : "text-subtle-foreground/60",
                        )}
                    >
                        {row}
                    </button>
                </td>
                {colLabels.map((col) => {
                    const loc = `${row}${col}`;
                    return (
                        <PlateCell
                            key={col}
                            loc={loc}
                            hasData={allWells.has(loc)}
                            excluded={excludedWells.has(loc)}
                            onPointerDown={onPointerDown}
                            onPointerEnter={onPointerEnter}
                        />
                    );
                })}
            </tr>
        );
    },
    (a, b) =>
        a.row === b.row &&
        a.colLabels === b.colLabels &&
        a.allWells === b.allWells &&
        a.excludedKey === b.excludedKey &&
        a.hasRowData === b.hasRowData &&
        a.onPointerDown === b.onPointerDown &&
        a.onPointerEnter === b.onPointerEnter &&
        a.onToggleRow === b.onToggleRow,
);

interface WellRowProps {
    loc: string;
    excluded: boolean;
    meta: WellMeta;
    style: React.CSSProperties;
    onMetaChange: (loc: string, patch: Partial<WellMeta>) => void;
    onSelectedChange: (loc: string, selected: boolean) => void;
}

const WellRow = memo(function WellRow({
    loc,
    excluded,
    meta,
    style,
    onMetaChange,
    onSelectedChange,
}: WellRowProps) {
    return (
        <div
            role="row"
            style={style}
            className={cn(
                "border-border-soft grid grid-cols-[2rem_4rem_1fr_8.5rem] items-center gap-2 border-b px-3 transition-colors",
                excluded ? "bg-muted/30" : "bg-card",
            )}
        >
            <div role="cell" className="flex items-center">
                <Checkbox
                    checked={!excluded}
                    onCheckedChange={(v) => onSelectedChange(loc, v === true)}
                    aria-label={`${excluded ? "Select" : "Deselect"} ${loc}`}
                />
            </div>
            <div role="cell">
                <span
                    className={cn(
                        "font-data inline-flex h-6 w-11 items-center justify-center rounded text-[10px] font-semibold",
                        excluded
                            ? "text-muted-foreground border-border border border-dashed line-through"
                            : "bg-brand-wash text-brand ring-state",
                    )}
                >
                    {loc}
                </span>
            </div>
            <div role="cell">
                <Input
                    value={meta.sample_identifier}
                    onChange={(e) => onMetaChange(loc, { sample_identifier: e.target.value })}
                    disabled={excluded}
                    placeholder="e.g. substrate-A"
                    className="font-data h-7 text-xs"
                    aria-label={`Sample identifier for ${loc}`}
                />
            </div>
            <div role="cell">
                <Select
                    value={meta.sample_role}
                    onValueChange={(v) => onMetaChange(loc, { sample_role: v })}
                    disabled={excluded}
                >
                    <SelectTrigger className="h-7 text-xs" aria-label={`Role for ${loc}`}>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {SAMPLE_ROLES.map((r) => (
                            <SelectItem key={r} value={r} className="text-xs capitalize">
                                {r}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </div>
        </div>
    );
});

// Fixed-height rows let the readings list window itself: only the rows in
// (and just outside) the viewport are mounted, so a 384- or 1536-well plate
// costs the same as a 96-well one — and the ~15 mounted Selects stay cheap.
const READING_ROW_H = 44;
const READINGS_VIEW_H = 352;
const READINGS_OVERSCAN = 6;

function WellReadingsList({
    wells,
    excludedWells,
    wellMeta,
    onMetaChange,
    onSelectedChange,
}: {
    wells: string[];
    excludedWells: ReadonlySet<string>;
    wellMeta: Record<string, WellMeta>;
    onMetaChange: (loc: string, patch: Partial<WellMeta>) => void;
    onSelectedChange: (loc: string, selected: boolean) => void;
}) {
    const [scrollTop, setScrollTop] = useState(0);
    const total = wells.length;
    const start = Math.max(0, Math.floor(scrollTop / READING_ROW_H) - READINGS_OVERSCAN);
    const end = Math.min(
        total,
        Math.ceil((scrollTop + READINGS_VIEW_H) / READING_ROW_H) + READINGS_OVERSCAN,
    );
    const visible = wells.slice(start, end);
    return (
        <div
            role="table"
            aria-rowcount={total}
            className="border-border overflow-hidden rounded-lg border"
        >
            <div
                role="row"
                className="bg-muted/40 text-muted-foreground border-border grid grid-cols-[2rem_4rem_1fr_8.5rem] items-center gap-2 border-b px-3 py-2 text-xs font-medium"
            >
                <span role="columnheader" className="sr-only">
                    Selected
                </span>
                <span role="columnheader">Well</span>
                <span role="columnheader">Sample identifier</span>
                <span role="columnheader">Role</span>
            </div>
            {total === 0 ? (
                <p className="text-muted-foreground px-3 py-6 text-center text-xs">
                    No wells match the filter.
                </p>
            ) : (
                <div
                    className="content-scroll overflow-y-auto"
                    style={{ maxHeight: READINGS_VIEW_H }}
                    onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
                >
                    <div style={{ height: total * READING_ROW_H, position: "relative" }}>
                        <div style={{ transform: `translateY(${start * READING_ROW_H}px)` }}>
                            {visible.map((loc) => (
                                <WellRow
                                    key={loc}
                                    loc={loc}
                                    excluded={excludedWells.has(loc)}
                                    meta={
                                        wellMeta[loc] ?? {
                                            sample_identifier: "",
                                            sample_role: "sample",
                                        }
                                    }
                                    style={{ height: READING_ROW_H }}
                                    onMetaChange={onMetaChange}
                                    onSelectedChange={onSelectedChange}
                                />
                            ))}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

// ─── Component ───────────────────────────────────────────────────────────────

const SpectrometerSummary: React.FC<Props> = ({
    result,
    onClose,
    onSaved,
    onDeleted,
    workspaceId,
    onDocCreated,
}) => {
    const { file_id, data } = result;
    const { metadata, measurement_groups } = data;

    // Temperature groups carry a single "instrument" series — separate them so
    // they don't pollute the plate map or the well readings list.
    const tempGroups = useMemo(
        () =>
            measurement_groups.filter(
                (g) => g.device_control.measurement_type === "temperature",
            ),
        [measurement_groups],
    );
    const absGroups = useMemo(
        () =>
            measurement_groups.filter(
                (g) => g.device_control.measurement_type !== "temperature",
            ),
        [measurement_groups],
    );

    // Overview order: by detector wavelength, then acquisition time, then file
    // order — parsers emit groups in whatever order the instrument wrote them.
    // Each entry carries its well set (for the thumbnail plate), its wells in
    // plate order, and any non-well locations (cuvettes etc.) separately.
    const overviewGroups = useMemo(() => {
        const entries = absGroups.map((group, index) => {
            const wellSet = new Set<string>();
            const other: string[] = [];
            for (const s of group.series) {
                if (WELL_RE.test(s.location)) wellSet.add(s.location);
                else other.push(s.location);
            }
            return {
                group,
                index,
                wellSet,
                wells: [...wellSet].sort(compareWells),
                other: other.sort(compareWells),
            };
        });
        const timeOf = (g: MeasurementGroup) =>
            g.measurement_time ? Date.parse(g.measurement_time) || 0 : 0;
        entries.sort(
            (a, b) =>
                (a.group.device_control.detector_wavelength?.value ?? Infinity) -
                    (b.group.device_control.detector_wavelength?.value ?? Infinity) ||
                timeOf(a.group) - timeOf(b.group) ||
                a.index - b.index,
        );
        return entries;
    }, [absGroups]);

    // Flat map of PLATE well location → group/series info, built once.
    // Non-well locations (e.g. "instrument" from temperature groups) are excluded.
    const allWells = useMemo(() => {
        const wells = new Map<
            string,
            { groupIdx: number; seriesIdx: number; series: SeriesData }
        >();
        measurement_groups.forEach((group, gi) => {
            if (group.device_control.measurement_type === "temperature") return;
            group.series.forEach((series, si) => {
                if (!WELL_RE.test(series.location)) return;
                wells.set(series.location, { groupIdx: gi, seriesIdx: si, series });
            });
        });
        return wells;
    }, [measurement_groups]);

    // Wells in plate (row-major) order — drives the readings list.
    const allWellsSorted = useMemo(
        () => [...allWells.keys()].sort(compareWells),
        [allWells],
    );

    // Row label → wells and column → wells, so the plate's row/column headers
    // can select or deselect a whole line.
    const { rowWells, colWells } = useMemo(() => {
        const byRow = new Map<string, string[]>();
        const byCol = new Map<number, string[]>();
        for (const loc of allWellsSorted) {
            const p = parseWell(loc);
            if (!p) continue;
            const rl = numToRowLetter(p.row);
            byRow.set(rl, [...(byRow.get(rl) ?? []), loc]);
            byCol.set(p.col, [...(byCol.get(p.col) ?? []), loc]);
        }
        return { rowWells: byRow, colWells: byCol };
    }, [allWellsSorted]);

    // Minimum plate dimensions implied by the well addresses present.
    const { minRows, minCols } = useMemo(() => {
        let minR = 1;
        let minC = 1;
        for (const loc of allWells.keys()) {
            const m = loc.match(/^([A-Z]+)(\d+)$/);
            if (!m) continue;
            // Single-letter rows only (A=1 … P=16); multi-letter plates are rare.
            const rowIdx = m[1].charCodeAt(0) - 64;
            const colNum = parseInt(m[2], 10);
            if (rowIdx > minR) minR = rowIdx;
            if (colNum > minC) minC = colNum;
        }
        return { minRows: minR, minCols: minC };
    }, [allWells]);

    // Original compartment temperature across non-temperature groups (stable memo —
    // measurement_groups is a prop that doesn't change during this component's life).
    const origCompartmentTemp = useMemo(
        () =>
            measurement_groups.find(
                (g) => g.device_control.measurement_type !== "temperature",
            )?.device_control.compartment_temperature ?? null,
        [measurement_groups],
    );

    // ─ Editable state ─
    const [excludedWells, setExcludedWells] = useState<Set<string>>(new Set());
    const [analyst, setAnalyst] = useState(metadata.experiment.analyst ?? "");
    const [experimentId, setExperimentId] = useState(
        metadata.experiment.experiment_identifier ?? "",
    );
    const [protocolName, setProtocolName] = useState(
        metadata.experiment.protocol_name ?? "",
    );
    const [layoutRows, setLayoutRows] = useState(
        Math.max(metadata.experiment.plate_layout_rows ?? 8, minRows),
    );
    const [layoutCols, setLayoutCols] = useState(
        Math.max(metadata.experiment.plate_layout_columns ?? 12, minCols),
    );
    // Raw text value shown in the rows input — letter or number as typed.
    // Initialised from layoutRows and normalised to letters on blur.
    const [rowInputVal, setRowInputVal] = useState(() =>
        numToRowLetter(Math.max(metadata.experiment.plate_layout_rows ?? 8, minRows)),
    );
    const [containerType, setContainerType] = useState(
        metadata.experiment.container_type ?? "",
    );
    const [experimentType, setExperimentType] = useState(
        metadata.experiment.experiment_type ?? "__none__",
    );
    const [setTempValue, setSetTempValue] = useState(
        origCompartmentTemp?.value?.toString() ?? "",
    );
    const [setTempUnit, setSetTempUnit] = useState(origCompartmentTemp?.unit ?? "degC");
    const [wellMeta, setWellMeta] = useState<Record<string, WellMeta>>(() => {
        const m: Record<string, WellMeta> = {};
        allWells.forEach((info, loc) => {
            m[loc] = {
                sample_identifier: info.series.sample_identifier ?? "",
                sample_role: info.series.sample_role ?? "sample",
            };
        });
        return m;
    });

    // ─ UI state ─
    const [saving, setSaving] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [showLinkModal, setShowLinkModal] = useState(false);
    const [showCreateModal, setShowCreateModal] = useState(false);
    const plateFile = useMemo(
        () => [{ id: file_id, file_name: metadata.file.file_name ?? undefined }],
        [file_id, metadata.file.file_name],
    );

    // ─ Derived plate geometry (uses live editable state) ─
    const rowLabels = useMemo(
        () => Array.from({ length: layoutRows }, (_, i) => numToRowLetter(i + 1)),
        [layoutRows],
    );
    const colLabels = useMemo(
        () => Array.from({ length: layoutCols }, (_, i) => i + 1),
        [layoutCols],
    );

    // ─ Derived stats for header — use first non-temperature group ─
    const firstGroup = absGroups[0];
    const detectorWl = firstGroup?.device_control.detector_wavelength;
    const domain = firstGroup?.domain;
    const nPoints = domain?.values.length ?? 0;
    const duration =
        domain && nPoints > 0
            ? `${formatNumber(domain.values[nPoints - 1])} ${domain.unit}`
            : null;
    const includedCount = allWells.size - excludedWells.size;

    // ─ Selection ─
    // "Selected" in the UI means kept; the state tracks the complement.
    const setWellsSelected = useCallback((locs: Iterable<string>, selected: boolean) => {
        setExcludedWells((prev) => {
            const next = new Set(prev);
            for (const loc of locs) {
                if (selected) next.delete(loc);
                else next.add(loc);
            }
            return next;
        });
    }, []);
    const handleSelectedChange = useCallback(
        (loc: string, selected: boolean) => setWellsSelected([loc], selected),
        [setWellsSelected],
    );
    const selectAll = useCallback(() => setExcludedWells(new Set()), []);
    const selectNone = useCallback(
        () => setExcludedWells(new Set(allWells.keys())),
        [allWells],
    );
    const invertSelection = useCallback(
        () =>
            setExcludedWells(
                (prev) => new Set([...allWells.keys()].filter((loc) => !prev.has(loc))),
            ),
        [allWells],
    );
    // Click-and-drag painting on the plate: the first cell decides whether the
    // stroke selects or deselects, every cell entered afterwards follows suit.
    const paintRef = useRef<"select" | "deselect" | null>(null);
    useEffect(() => {
        const stop = () => {
            paintRef.current = null;
        };
        window.addEventListener("pointerup", stop);
        window.addEventListener("pointercancel", stop);
        return () => {
            window.removeEventListener("pointerup", stop);
            window.removeEventListener("pointercancel", stop);
        };
    }, []);
    const handleCellPointerDown = useCallback(
        (loc: string, excluded: boolean) => {
            const mode = excluded ? "select" : "deselect";
            paintRef.current = mode;
            setWellsSelected([loc], mode === "select");
        },
        [setWellsSelected],
    );
    const handleCellPointerEnter = useCallback(
        (loc: string) => {
            const mode = paintRef.current;
            if (mode) setWellsSelected([loc], mode === "select");
        },
        [setWellsSelected],
    );
    // Row/column header toggle: if every well in the line is selected,
    // deselect the line, otherwise select it. Reads the current set inside
    // the updater so the callback stays stable for the memoised rows.
    const toggleLine = useCallback((locs: string[] | undefined) => {
        if (!locs || locs.length === 0) return;
        setExcludedWells((prev) => {
            const allSelected = locs.every((loc) => !prev.has(loc));
            const next = new Set(prev);
            for (const loc of locs) {
                if (allSelected) next.add(loc);
                else next.delete(loc);
            }
            return next;
        });
    }, []);
    const toggleRow = useCallback(
        (row: string) => toggleLine(rowWells.get(row)),
        [toggleLine, rowWells],
    );

    const handleMetaChange = useCallback((loc: string, patch: Partial<WellMeta>) => {
        setWellMeta((prev) => ({
            ...prev,
            [loc]: {
                ...(prev[loc] ?? { sample_identifier: "", sample_role: "sample" }),
                ...patch,
            },
        }));
    }, []);

    const [wellFilter, setWellFilter] = useState("");
    const filteredWells = useMemo(() => {
        const q = wellFilter.trim().toLowerCase();
        if (!q) return allWellsSorted;
        return allWellsSorted.filter(
            (loc) =>
                loc.toLowerCase().includes(q) ||
                (wellMeta[loc]?.sample_identifier ?? "").toLowerCase().includes(q) ||
                (wellMeta[loc]?.sample_role ?? "").toLowerCase().includes(q),
        );
    }, [wellFilter, allWellsSorted, wellMeta]);

    const hasChanges = useMemo(() => {
        if (excludedWells.size > 0) return true;
        if (analyst !== (metadata.experiment.analyst ?? "")) return true;
        if (experimentId !== (metadata.experiment.experiment_identifier ?? ""))
            return true;
        if (protocolName !== (metadata.experiment.protocol_name ?? "")) return true;
        if (containerType !== (metadata.experiment.container_type ?? "")) return true;
        if (experimentType !== (metadata.experiment.experiment_type ?? "__none__"))
            return true;
        if (
            layoutRows !== Math.max(metadata.experiment.plate_layout_rows ?? 8, minRows)
        )
            return true;
        if (
            layoutCols !==
            Math.max(metadata.experiment.plate_layout_columns ?? 12, minCols)
        )
            return true;
        if (setTempValue !== (origCompartmentTemp?.value?.toString() ?? ""))
            return true;
        if (setTempValue && setTempUnit !== (origCompartmentTemp?.unit ?? "degC"))
            return true;
        for (const [loc, wm] of Object.entries(wellMeta)) {
            const original = allWells.get(loc);
            if (!original) continue;
            if (wm.sample_identifier !== (original.series.sample_identifier ?? ""))
                return true;
            if (wm.sample_role !== (original.series.sample_role ?? "sample"))
                return true;
        }
        return false;
    }, [
        excludedWells,
        analyst,
        experimentId,
        protocolName,
        containerType,
        experimentType,
        layoutRows,
        layoutCols,
        setTempValue,
        setTempUnit,
        origCompartmentTemp,
        wellMeta,
        metadata,
        allWells,
        minRows,
        minCols,
    ]);

    const buildModifiedData = (): UnifiedPlateReaderOutput => {
        const parsedTempValue = parseFloat(setTempValue);
        const newCompartmentTemp =
            setTempValue.trim() && Number.isFinite(parsedTempValue)
                ? { value: parsedTempValue, unit: setTempUnit.trim() || "degC" }
                : null;

        const newGroups: MeasurementGroup[] = [];
        for (const group of measurement_groups) {
            const filteredSeries = group.series
                .filter((s) => !excludedWells.has(s.location))
                .map((s) => ({
                    ...s,
                    sample_identifier: wellMeta[s.location]?.sample_identifier || null,
                    sample_role: wellMeta[s.location]?.sample_role || s.sample_role,
                }));
            if (filteredSeries.length > 0) {
                const isTemp = group.device_control.measurement_type === "temperature";
                newGroups.push({
                    ...group,
                    series: filteredSeries,
                    device_control: isTemp
                        ? group.device_control
                        : {
                              ...group.device_control,
                              compartment_temperature: newCompartmentTemp,
                          },
                });
            }
        }
        return {
            ...data,
            metadata: {
                ...metadata,
                experiment: {
                    ...metadata.experiment,
                    analyst: analyst || null,
                    experiment_identifier: experimentId || null,
                    protocol_name: protocolName || null,
                    container_type: containerType || null,
                    experiment_type:
                        experimentType === "__none__" ? null : experimentType || null,
                    plate_layout_rows: layoutRows,
                    plate_layout_columns: layoutCols,
                },
            },
            measurement_groups: newGroups,
        };
    };

    const handleSave = async () => {
        setSaving(true);
        try {
            const modified = buildModifiedData();
            const response = await fetch(`/api/files/spectrometer/${file_id}`, {
                method: "PUT",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(modified),
            });
            if (!response.ok) {
                const err = await response.json().catch(() => ({}));
                throw new Error(
                    (err as { detail?: string; error?: string }).detail ||
                        (err as { error?: string }).error ||
                        "Failed to save changes.",
                );
            }
            toast.success("Changes saved successfully.");
            onSaved(modified);
        } catch (e: unknown) {
            toast.error(
                (e as { message?: string }).message ?? "Failed to save changes.",
            );
        } finally {
            setSaving(false);
        }
    };

    const handleDelete = async () => {
        setDeleting(true);
        try {
            const response = await fetch(`/api/files/spectrometer/${file_id}`, {
                method: "DELETE",
                credentials: "same-origin",
            });
            if (!response.ok && response.status !== 204) {
                throw new Error("Failed to delete file.");
            }
            toast.success("File deleted.");
            onDeleted();
        } catch (e: unknown) {
            toast.error(
                (e as { message?: string }).message ?? "Failed to delete file.",
            );
        } finally {
            setDeleting(false);
            setConfirmDelete(false);
        }
    };

    // ─── Render ───────────────────────────────────────────────────────────────
    return (
        <>
            <div className="flex flex-col gap-5 animate-in fade-in duration-300 min-h-full">
                {/* ── Success banner ───────────────────────────────────────────── */}
                <div className="bg-success-wash text-success ring-state flex items-start gap-3 rounded-lg px-4 py-3">
                    <CheckCircle2 className="mt-0.5 size-4 shrink-0" />
                    <div className="flex flex-col gap-0.5">
                        <p className="text-sm font-medium">
                            File parsed and saved to your workspace
                        </p>
                        <p className="text-muted-foreground text-xs leading-relaxed">
                            Review the extracted data below before continuing. Use the{" "}
                            <span className="text-foreground font-medium">Well/readings picker</span>{" "}
                            tab to choose which wells to keep and annotate sample roles. Use the{" "}
                            <span className="font-medium">Edit</span> tab to fill in
                            experiment details. When satisfied, click{" "}
                            <span className="font-medium">Confirm &amp; Close</span> —
                            or <span className="font-medium">Save Changes</span> if you
                            made edits. If the parse looks wrong, use{" "}
                            <span className="font-medium">Delete File</span> at the
                            bottom.
                        </p>
                    </div>
                </div>

                {/* ── File header + stat pills ──────────────────────────────────── */}
                <div className="flex items-start justify-between gap-3">
                    <div className="flex flex-col gap-2 min-w-0">
                        <h3 className="font-semibold text-sm leading-tight truncate">
                            {metadata.file.file_name ?? "Processed file"}
                        </h3>
                        <div className="flex items-center gap-1.5 flex-wrap">
                            <StatPill
                                label="wells"
                                value={`${includedCount}/${allWells.size}`}
                            />
                            {detectorWl && (
                                <StatPill
                                    label="wavelength"
                                    value={`${detectorWl.value} ${detectorWl.unit}`}
                                />
                            )}
                            {nPoints > 0 && (
                                <StatPill label="pts / well" value={nPoints} />
                            )}
                            {duration && <StatPill label="duration" value={duration} />}
                            {metadata.experiment.container_type && (
                                <StatPill
                                    label="plate"
                                    value={metadata.experiment.container_type}
                                />
                            )}
                        </div>
                    </div>
                    <Button
                        variant="ghost"
                        size="icon"
                        onClick={onClose}
                        className="shrink-0 size-7 text-muted-foreground"
                        title="Close review"
                    >
                        <X className="size-4" />
                    </Button>
                </div>

                {/* ── Tabs ─────────────────────────────────────────────────────── */}
                <Tabs defaultValue="overview" className="gap-0">
                    <TabsList className="w-full grid grid-cols-3 h-9">
                        <TabsTrigger value="overview" className="gap-1.5 text-xs">
                            <Microscope className="size-3.5" />
                            Overview
                        </TabsTrigger>
                        <TabsTrigger value="wells" className="gap-1.5 text-xs">
                            <FlaskConical className="size-3.5" />
                            <span className="sm:hidden">Picker</span>
                            <span className="hidden sm:inline">Well/readings picker</span>
                            {excludedWells.size > 0 && (
                                <span
                                    className="bg-danger-wash text-danger ring-state ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9px] font-bold"
                                    title={`${excludedWells.size} deselected`}
                                >
                                    {excludedWells.size}
                                </span>
                            )}
                        </TabsTrigger>
                        <TabsTrigger value="edit" className="gap-1.5 text-xs">
                            <PencilLine className="size-3.5" />
                            Edit
                            {hasChanges &&
                                (analyst !== (metadata.experiment.analyst ?? "") ||
                                    experimentId !==
                                        (metadata.experiment.experiment_identifier ??
                                            "") ||
                                    protocolName !==
                                        (metadata.experiment.protocol_name ?? "")) && (
                                    <span className="ml-0.5 size-1.5 rounded-full bg-primary inline-block" />
                                )}
                        </TabsTrigger>
                    </TabsList>

                    {/* ── Overview tab ──────────────────────────────────────────── */}
                    <TabsContent
                        value="overview"
                        className={`mt-4 flex flex-col gap-4 ${TAB_ANIM}`}
                    >
                        {/* Instrument + software side-by-side */}
                        <div className="grid sm:grid-cols-2 gap-3">
                            <Card className="shadow-none">
                                <CardHeader className="px-4 pt-3 pb-2">
                                    <CardTitle className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                                        Instrument
                                    </CardTitle>
                                </CardHeader>
                                <CardContent className="px-4 pb-3">
                                    <FieldRow
                                        label="Manufacturer"
                                        value={metadata.device.manufacturer}
                                    />
                                    <FieldRow
                                        label="Model"
                                        value={metadata.device.model_number}
                                    />
                                    <FieldRow
                                        label="Serial number"
                                        value={metadata.device.equipment_serial_number}
                                    />
                                    <FieldRow
                                        label="Firmware"
                                        value={metadata.device.firmware_version}
                                    />
                                    <FieldRow
                                        label="Software"
                                        value={
                                            metadata.software.software_name
                                                ? `${metadata.software.software_name}${metadata.software.software_version ? ` v${metadata.software.software_version}` : ""}`
                                                : null
                                        }
                                    />
                                </CardContent>
                            </Card>

                            <Card className="shadow-none">
                                <CardHeader className="px-4 pt-3 pb-2">
                                    <CardTitle className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                                        Experiment
                                    </CardTitle>
                                </CardHeader>
                                <CardContent className="px-4 pb-3">
                                    <FieldRow
                                        label="Type"
                                        value={metadata.experiment.experiment_type}
                                    />
                                    <FieldRow
                                        label="Protocol"
                                        value={
                                            metadata.experiment.protocol_name ?? (
                                                <span className="text-muted-foreground italic">
                                                    not set — edit below
                                                </span>
                                            )
                                        }
                                    />
                                    <FieldRow
                                        label="Measured at"
                                        value={formatDateTime(
                                            metadata.experiment.measurement_time,
                                        )}
                                    />
                                    <FieldRow
                                        label="Set Temperature"
                                        value={
                                            firstGroup?.device_control
                                                .compartment_temperature
                                                ? `${firstGroup.device_control.compartment_temperature.value} ${firstGroup.device_control.compartment_temperature.unit}`
                                                : null
                                        }
                                    />
                                    <FieldRow
                                        label="Analyst"
                                        value={
                                            analyst || (
                                                <span className="text-muted-foreground italic">
                                                    not set - add the scientist
                                                </span>
                                            )
                                        }
                                    />
                                </CardContent>
                            </Card>
                        </div>

                        {/* Measurement groups — in wavelength/time order, each drawn as a plate thumbnail */}
                        {overviewGroups.length > 0 && (
                            <div>
                                <p className="text-muted-foreground mb-2 text-[11px] font-semibold tracking-wider uppercase">
                                    Detected measurement groups
                                </p>
                                <p className="text-muted-foreground mb-3 text-xs">
                                    One row per acquisition context (wavelength + time
                                    axis), ordered by wavelength. Each thumbnail is the
                                    plate as laid out in the Edit tab:{" "}
                                    <span className="text-brand font-medium">selected</span>{" "}
                                    wells are kept,{" "}
                                    <span className="text-danger font-medium">deselected</span>{" "}
                                    ones are dropped on save. Change the selection in the
                                    Well/readings picker tab.
                                </p>
                                <div className="border-border flex flex-col overflow-hidden rounded-lg border">
                                    {overviewGroups.map(({ group, index, wellSet, wells, other }) => {
                                        const wl = group.device_control.detector_wavelength;
                                        const d = group.domain;
                                        const n = d?.values.length ?? 0;
                                        const span =
                                            d && n > 0
                                                ? `${formatNumber(d.values[0])} – ${formatNumber(d.values[n - 1])} ${d.unit}`
                                                : null;
                                        let kept = 0;
                                        for (const loc of wells) if (!excludedWells.has(loc)) kept++;
                                        const allExcluded = wells.length > 0 && kept === 0;
                                        // Inline auxiliary temperature (Spark kinetic)
                                        const auxTemp = group.auxiliary.find(
                                            (a) => a.name === "temperature",
                                        );
                                        const auxStats = auxTemp ? tempStats(auxTemp.values) : null;
                                        return (
                                            <div
                                                key={index}
                                                className={cn(
                                                    "bg-card border-border-soft flex flex-wrap items-start gap-3 border-b px-3 py-2.5 text-xs transition-opacity last:border-0",
                                                    allExcluded && "opacity-40",
                                                )}
                                            >
                                                {wells.length > 0 && (
                                                    <MiniPlate
                                                        rows={layoutRows}
                                                        cols={layoutCols}
                                                        wells={wellSet}
                                                        excluded={excludedWells}
                                                    />
                                                )}
                                                <div className="flex min-w-0 flex-1 flex-col gap-1">
                                                    <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                                        {wl ? (
                                                            <span className="text-foreground font-data font-semibold">
                                                                {wl.value} {wl.unit}
                                                            </span>
                                                        ) : (
                                                            <span className="text-foreground font-medium">
                                                                {group.device_control.measurement_type}
                                                            </span>
                                                        )}
                                                        {span && (
                                                            <>
                                                                <span className="opacity-40">·</span>
                                                                <span className="font-data">{span}</span>
                                                            </>
                                                        )}
                                                        <span className="opacity-40">·</span>
                                                        <span>{n} pts</span>
                                                        {auxStats && (
                                                            <>
                                                                <span className="opacity-40">·</span>
                                                                <span className="text-warning flex items-center gap-0.5">
                                                                    <Thermometer className="size-3" />
                                                                    <span className="font-data">
                                                                        {auxStats.min.toFixed(1)}–{auxStats.max.toFixed(1)}{" "}
                                                                        {auxTemp!.unit}
                                                                    </span>
                                                                </span>
                                                            </>
                                                        )}
                                                    </div>
                                                    {wells.length > 0 && (
                                                        <div className="text-muted-foreground">
                                                            <span className="font-data text-foreground">
                                                                {kept}
                                                            </span>
                                                            /{wells.length} wells selected ·{" "}
                                                            <span className="font-data">
                                                                {wells[0]}
                                                                {wells.length > 1 ? ` … ${wells[wells.length - 1]}` : ""}
                                                            </span>
                                                        </div>
                                                    )}
                                                    {other.length > 0 && (
                                                        <div className="flex flex-wrap gap-1">
                                                            {other.map((loc) => (
                                                                <Badge
                                                                    key={loc}
                                                                    variant="secondary"
                                                                    className="font-data h-4 px-1.5 text-[10px]"
                                                                >
                                                                    {loc}
                                                                </Badge>
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {/* Temperature section — dedicated groups (Multiskan) or auxiliary (Spark kinetic shown inline above) */}
                        {tempGroups.length > 0 && (
                            <div>
                                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-2 flex items-center gap-1.5">
                                    <Thermometer className="size-3.5 text-warning" />
                                    Temperature
                                </p>
                                <div className="flex flex-col gap-1.5 rounded-lg border border-border overflow-hidden">
                                    {tempGroups.map((group, i) => {
                                        const vals = group.series.flatMap(
                                            (s) =>
                                                s.values ??
                                                (s.value !== null ? [s.value] : []),
                                        );
                                        const stats = tempStats(vals);
                                        const d = group.domain;
                                        const nPts = d ? d.values.length : vals.length;
                                        const span =
                                            d && nPts > 0
                                                ? `${formatNumber(d.values[0])} – ${formatNumber(d.values[nPts - 1])} ${d.unit}`
                                                : null;
                                        return (
                                            <div
                                                key={i}
                                                className="flex items-center gap-3 px-3 py-2.5 text-xs bg-card"
                                            >
                                                <Thermometer className="size-3.5 text-warning shrink-0" />
                                                <div className="flex items-center gap-2 flex-wrap flex-1">
                                                    <span className="font-medium text-foreground">
                                                        {stats
                                                            ? `${stats.min.toFixed(1)} – ${stats.max.toFixed(1)} ${group.measure_unit}`
                                                            : `— ${group.measure_unit}`}
                                                    </span>
                                                    {stats && (
                                                        <span className="text-muted-foreground">
                                                            mean {stats.mean.toFixed(1)}{" "}
                                                            {group.measure_unit}
                                                        </span>
                                                    )}
                                                    {span && (
                                                        <>
                                                            <span className="text-muted-foreground opacity-40">
                                                                ·
                                                            </span>
                                                            <span className="text-muted-foreground">
                                                                over {span}
                                                            </span>
                                                        </>
                                                    )}
                                                    <span className="text-muted-foreground opacity-40">
                                                        ·
                                                    </span>
                                                    <span className="text-muted-foreground">
                                                        {nPts} readings
                                                    </span>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                    </TabsContent>

                    {/* ── Well/readings picker tab ──────────────────────────────── */}
                    <TabsContent
                        value="wells"
                        className={`mt-4 flex flex-col gap-5 ${TAB_ANIM}`}
                    >
                        {/* Plate picker */}
                        <div>
                            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                                <p className="text-muted-foreground text-[11px] font-semibold tracking-wider uppercase">
                                    Well picker{" "}
                                    <span className="font-data normal-case tracking-normal">
                                        {includedCount}/{allWells.size} selected
                                    </span>
                                </p>
                                <div className="flex items-center gap-1">
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        className="h-7 text-xs"
                                        onClick={selectAll}
                                        disabled={excludedWells.size === 0}
                                    >
                                        Select all
                                    </Button>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        className="h-7 text-xs"
                                        onClick={selectNone}
                                        disabled={includedCount === 0}
                                    >
                                        Select none
                                    </Button>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        className="h-7 text-xs"
                                        onClick={invertSelection}
                                        disabled={allWells.size === 0}
                                    >
                                        Invert
                                    </Button>
                                </div>
                            </div>
                            <p className="text-muted-foreground mb-3 text-xs leading-relaxed">
                                Wells with readings are outlined. Click or drag across
                                them to deselect the ones to drop (blanks, controls,
                                noisy readings); click a row letter or column number to
                                toggle that whole line. Deselected wells are left out of
                                the saved dataset.
                            </p>

                            <div className="flex overflow-x-auto pb-1 [justify-content:safe_center]">
                                <table
                                    className="border-collapse select-none"
                                    onPointerLeave={() => {
                                        paintRef.current = null;
                                    }}
                                >
                                    <thead>
                                        <tr>
                                            <th className="bg-card sticky left-0 z-10 w-5" />
                                            {colLabels.map((c) => {
                                                const locs = colWells.get(c);
                                                return (
                                                    <th key={c} className="w-8 pb-1 text-center font-normal">
                                                        <button
                                                            type="button"
                                                            disabled={!locs}
                                                            onClick={() => toggleLine(locs)}
                                                            aria-label={`Toggle column ${c}`}
                                                            title={locs ? `Toggle column ${c}` : undefined}
                                                            className={cn(
                                                                "font-data h-5 w-full rounded text-[10px] transition-colors",
                                                                locs
                                                                    ? "text-muted-foreground hover:bg-brand-wash hover:text-brand cursor-pointer"
                                                                    : "text-subtle-foreground/60",
                                                            )}
                                                        >
                                                            {c}
                                                        </button>
                                                    </th>
                                                );
                                            })}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {rowLabels.map((row) => {
                                            const locs = rowWells.get(row);
                                            return (
                                                <PlateRow
                                                    key={row}
                                                    row={row}
                                                    colLabels={colLabels}
                                                    allWells={allWells}
                                                    excludedWells={excludedWells}
                                                    excludedKey={
                                                        locs
                                                            ? locs.filter((loc) => excludedWells.has(loc)).join(",")
                                                            : ""
                                                    }
                                                    hasRowData={!!locs}
                                                    onPointerDown={handleCellPointerDown}
                                                    onPointerEnter={handleCellPointerEnter}
                                                    onToggleRow={toggleRow}
                                                />
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>

                            {/* Legend */}
                            <div className="text-muted-foreground mt-3 flex flex-wrap items-center gap-4 text-[11px]">
                                <span className="flex items-center gap-1.5">
                                    <span className="bg-brand-wash text-brand ring-state inline-block size-3.5 rounded" />
                                    Selected (kept)
                                </span>
                                <span className="flex items-center gap-1.5">
                                    <span className="bg-card border-border inline-block size-3.5 rounded border border-dashed" />
                                    Deselected (dropped)
                                </span>
                                <span className="flex items-center gap-1.5">
                                    <span className="bg-border-soft/60 inline-block size-3.5 rounded" />
                                    No data
                                </span>
                            </div>
                        </div>

                        <Separator />

                        {/* Per-well readings list (windowed) */}
                        {allWells.size > 0 && (
                            <div>
                                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                                    <p className="text-muted-foreground text-[11px] font-semibold tracking-wider uppercase">
                                        Well readings{" "}
                                        <span className="font-data normal-case tracking-normal">
                                            {filteredWells.length}
                                            {filteredWells.length !== allWells.size
                                                ? ` of ${allWells.size}`
                                                : ""}
                                        </span>
                                    </p>
                                    <div className="relative">
                                        <Search className="text-subtle-foreground pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
                                        <Input
                                            value={wellFilter}
                                            onChange={(e) => setWellFilter(e.target.value)}
                                            placeholder="Filter by well, sample or role"
                                            aria-label="Filter wells"
                                            className="h-7 w-56 pl-7 text-xs"
                                        />
                                    </div>
                                </div>
                                <p className="text-muted-foreground mb-3 text-xs leading-relaxed">
                                    Rows follow plate order. Tick a well to keep it, and
                                    optionally give it a sample identifier and role —
                                    both are stored with the readings and used when the
                                    data is exported or turned into measurements.
                                </p>
                                <WellReadingsList
                                    wells={filteredWells}
                                    excludedWells={excludedWells}
                                    wellMeta={wellMeta}
                                    onMetaChange={handleMetaChange}
                                    onSelectedChange={handleSelectedChange}
                                />
                            </div>
                        )}
                    </TabsContent>

                    {/* ── Edit tab ──────────────────────────────────────────────── */}
                    <TabsContent
                        value="edit"
                        className={`mt-4 flex flex-col gap-4 ${TAB_ANIM}`}
                    >
                        <div>
                            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-1">
                                Experiment Details
                            </p>
                            <p className="text-xs text-muted-foreground mb-4 leading-relaxed">
                                The fields below were not detected in the file and
                                should be filled in manually. Device, software, and
                                timestamp information is read-only — it is taken
                                directly from what the instrument reported.
                            </p>
                        </div>

                        <Card className="shadow-none">
                            <CardContent className="px-4 pt-4 pb-4 flex flex-col gap-4">
                                <div className="grid sm:grid-cols-2 gap-4">
                                    <div className="flex flex-col gap-1.5">
                                        <Label className="text-xs font-medium">
                                            Analyst
                                        </Label>
                                        <Input
                                            value={analyst}
                                            onChange={(e) => setAnalyst(e.target.value)}
                                            placeholder="Name of the analyst"
                                            className="text-sm h-9"
                                        />
                                        <p className="text-[11px] text-muted-foreground">
                                            Person who ran the experiment.
                                        </p>
                                    </div>
                                    <div className="flex flex-col gap-1.5">
                                        <Label className="text-xs font-medium">
                                            Experiment ID
                                        </Label>
                                        <Input
                                            value={experimentId}
                                            onChange={(e) =>
                                                setExperimentId(e.target.value)
                                            }
                                            placeholder="e.g. EXP-2024-001"
                                            className="text-sm h-9"
                                        />
                                        <p className="text-[11px] text-muted-foreground">
                                            Your internal reference or notebook ID.
                                        </p>
                                    </div>
                                </div>
                                <div className="flex flex-col gap-1.5">
                                    <Label className="text-xs font-medium">
                                        Protocol Name
                                    </Label>
                                    <Input
                                        value={protocolName}
                                        onChange={(e) =>
                                            setProtocolName(e.target.value)
                                        }
                                        placeholder="e.g. Enzyme kinetics — NADH assay"
                                        className="text-sm h-9"
                                    />
                                    <p className="text-[11px] text-muted-foreground">
                                        The assay or protocol this run belongs to.
                                    </p>
                                </div>
                                <div className="grid sm:grid-cols-2 gap-4">
                                    <div className="flex flex-col gap-1.5">
                                        <Label className="text-xs font-medium">
                                            Container Type
                                        </Label>
                                        <Input
                                            value={containerType}
                                            onChange={(e) =>
                                                setContainerType(e.target.value)
                                            }
                                            placeholder="e.g. 96-well plate"
                                            className="text-sm h-9"
                                        />
                                        <p className="text-[11px] text-muted-foreground">
                                            Plate or cuvette format used.
                                        </p>
                                    </div>
                                    <div className="flex flex-col gap-1.5">
                                        <Label className="text-xs font-medium">
                                            Experiment Type
                                        </Label>
                                        <Select
                                            value={experimentType}
                                            onValueChange={setExperimentType}
                                        >
                                            <SelectTrigger className="h-9 text-sm">
                                                <SelectValue placeholder="Select type…" />
                                            </SelectTrigger>
                                            <SelectContent>
                                                <SelectItem value="__none__">
                                                    — not set —
                                                </SelectItem>
                                                {EXPERIMENT_TYPES.map((t) => (
                                                    <SelectItem
                                                        key={t}
                                                        value={t}
                                                        className="capitalize"
                                                    >
                                                        {t.replace("_", " ")}
                                                    </SelectItem>
                                                ))}
                                            </SelectContent>
                                        </Select>
                                        <p className="text-[11px] text-muted-foreground">
                                            Acquisition mode reported by the instrument.
                                        </p>
                                    </div>
                                </div>
                                <div className="flex flex-col gap-1.5">
                                    <Label className="text-xs font-medium">
                                        Set Temperature
                                    </Label>
                                    <div className="flex gap-2">
                                        <Input
                                            type="number"
                                            value={setTempValue}
                                            onChange={(e) =>
                                                setSetTempValue(e.target.value)
                                            }
                                            placeholder="e.g. 37"
                                            className="text-sm h-9 w-28 font-mono"
                                        />
                                        <Input
                                            value={setTempUnit}
                                            onChange={(e) =>
                                                setSetTempUnit(e.target.value)
                                            }
                                            placeholder="degC"
                                            className="text-sm h-9 w-24 font-mono"
                                        />
                                    </div>
                                    <p className="text-[11px] text-muted-foreground">
                                        Compartment setpoint applied to all measurement
                                        groups. Clear the value to remove it.
                                    </p>
                                </div>
                            </CardContent>
                        </Card>

                        {/* Plate layout */}
                        <Card className="shadow-none">
                            <CardContent className="px-4 pt-4 pb-4 flex flex-col gap-3">
                                <div>
                                    <p className="text-xs font-medium mb-0.5">
                                        Plate Layout
                                    </p>
                                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                                        Enter the grid dimensions. Rows accept either a
                                        letter label (A–{numToRowLetter(MAX_ROWS)}) or a
                                        plain number — both are equivalent:
                                        A&nbsp;=&nbsp;1, H&nbsp;=&nbsp;8,
                                        P&nbsp;=&nbsp;16, AA&nbsp;=&nbsp;27. Two-letter
                                        rows are supported: the first letter
                                        contributes&nbsp;26 per position, so
                                        AC&nbsp;=&nbsp;26&nbsp;+&nbsp;3&nbsp;=&nbsp;29.
                                        The current well addresses require at least{" "}
                                        <span className="font-medium text-foreground">
                                            {numToRowLetter(minRows)} ({minRows})
                                        </span>{" "}
                                        rows ×{" "}
                                        <span className="font-medium text-foreground">
                                            {minCols}
                                        </span>{" "}
                                        columns.
                                    </p>
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                    <div className="flex flex-col gap-1.5">
                                        <Label className="text-xs font-medium">
                                            Rows{" "}
                                            <span className="font-normal text-muted-foreground">
                                                (letter or number, min{" "}
                                                {numToRowLetter(minRows)})
                                            </span>
                                        </Label>
                                        <Input
                                            type="text"
                                            inputMode="text"
                                            value={rowInputVal}
                                            onChange={(e) => {
                                                const raw =
                                                    e.target.value.toUpperCase();
                                                setRowInputVal(raw);
                                                const parsed = parseRowInput(raw);
                                                if (parsed !== null) {
                                                    const clamped = Math.max(
                                                        minRows,
                                                        Math.min(MAX_ROWS, parsed),
                                                    );
                                                    setLayoutRows(clamped);
                                                }
                                            }}
                                            onBlur={() => {
                                                // Normalise to canonical letter form on blur
                                                setRowInputVal(
                                                    numToRowLetter(layoutRows),
                                                );
                                            }}
                                            placeholder={numToRowLetter(minRows)}
                                            className="text-sm h-9 font-mono uppercase"
                                        />
                                    </div>
                                    <div className="flex flex-col gap-1.5">
                                        <Label className="text-xs font-medium">
                                            Columns{" "}
                                            <span className="font-normal text-muted-foreground">
                                                (number, min {minCols})
                                            </span>
                                        </Label>
                                        <Input
                                            type="number"
                                            min={minCols}
                                            max={48}
                                            value={layoutCols}
                                            onChange={(e) => {
                                                const v = Math.max(
                                                    minCols,
                                                    Math.min(
                                                        48,
                                                        parseInt(e.target.value, 10) ||
                                                            minCols,
                                                    ),
                                                );
                                                setLayoutCols(v);
                                            }}
                                            className="text-sm h-9 font-mono"
                                        />
                                    </div>
                                </div>
                            </CardContent>
                        </Card>

                        {/* Read-only device summary */}
                        <div>
                            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-2">
                                Read-only — from instrument
                            </p>
                            <div className="rounded-lg border bg-muted/20 px-4 py-3 grid sm:grid-cols-2 gap-x-8">
                                <FieldRow
                                    label="Manufacturer"
                                    value={metadata.device.manufacturer}
                                />
                                <FieldRow
                                    label="Model"
                                    value={metadata.device.model_number}
                                />
                                <FieldRow
                                    label="Serial"
                                    value={metadata.device.equipment_serial_number}
                                />
                                <FieldRow
                                    label="Firmware"
                                    value={metadata.device.firmware_version}
                                />
                                <FieldRow
                                    label="Software"
                                    value={metadata.software.software_name}
                                />
                                <FieldRow
                                    label="Software version"
                                    value={metadata.software.software_version}
                                />
                                <FieldRow
                                    label="Measured at"
                                    value={formatDateTime(
                                        metadata.experiment.measurement_time,
                                    )}
                                />
                            </div>
                        </div>
                    </TabsContent>
                </Tabs>

                {/* ── Action bar ───────────────────────────────────────────────── */}
                <div className="mt-auto border-t pt-4 flex items-center gap-2 flex-wrap">
                    {/* Primary action */}
                    {hasChanges ? (
                        <Button
                            onClick={handleSave}
                            disabled={saving || deleting}
                            size="sm"
                            className="gap-1.5"
                        >
                            <Save className="size-3.5" />
                            {saving ? "Saving…" : "Save Changes"}
                        </Button>
                    ) : (
                        <Button
                            onClick={onClose}
                            size="sm"
                            variant="secondary"
                            className="gap-1.5"
                        >
                            <CheckCircle2 className="size-3.5" />
                            Confirm &amp; Close
                        </Button>
                    )}

                    {hasChanges && (
                        <Button
                            onClick={onClose}
                            size="sm"
                            variant="ghost"
                            className="text-muted-foreground"
                            disabled={saving || deleting}
                        >
                            Discard &amp; close
                        </Button>
                    )}

                    <Button
                        onClick={() => setShowLinkModal(true)}
                        size="sm"
                        variant="outline"
                        className="gap-1.5"
                        disabled={saving || deleting}
                    >
                        <Link className="size-3.5" />
                        Link to EnzymeML
                    </Button>

                    <Button
                        onClick={() => setShowCreateModal(true)}
                        size="sm"
                        variant="outline"
                        className="gap-1.5"
                        disabled={saving || deleting}
                    >
                        <FilePlus2 className="size-3.5" />
                        Create EnzymeML from file
                    </Button>

                    {/* Destructive — far right, with explicit confirmation */}
                    <div className="ml-auto flex items-center gap-2">
                        {confirmDelete ? (
                            <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-1.5 animate-in fade-in slide-in-from-right-2 duration-150">
                                <span className="text-xs text-destructive font-medium">
                                    Permanently delete this file?
                                </span>
                                <Button
                                    variant="destructive"
                                    size="sm"
                                    onClick={handleDelete}
                                    disabled={deleting}
                                    className="h-7 gap-1.5"
                                >
                                    <Trash2 className="size-3" />
                                    {deleting ? "Deleting…" : "Yes, delete"}
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => setConfirmDelete(false)}
                                    disabled={deleting}
                                    className="h-7 text-muted-foreground"
                                >
                                    Cancel
                                </Button>
                            </div>
                        ) : (
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => setConfirmDelete(true)}
                                disabled={saving || deleting}
                                className="gap-1.5 h-8 text-destructive border-destructive/25 hover:bg-destructive/8 hover:border-destructive/40 hover:text-destructive"
                            >
                                <Trash2 className="size-3.5" />
                                Delete file
                            </Button>
                        )}
                    </div>
                </div>
            </div>

            <PlateImportModal
                files={plateFile}
                preloaded={data}
                workspaceId={workspaceId}
                open={showLinkModal}
                onClose={() => setShowLinkModal(false)}
            />

            <SpectrometerCreateModal
                specFileId={file_id}
                spectrometerData={data}
                workspaceId={workspaceId}
                open={showCreateModal}
                onClose={() => setShowCreateModal(false)}
                onDocCreated={onDocCreated}
            />
        </>
    );
};

export default SpectrometerSummary
