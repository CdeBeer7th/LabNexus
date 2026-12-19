// src/components/analysis/shared.tsx
// Small building blocks shared by the analysis workbench tabs.

import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { CircleCheck, CircleX, Info, TriangleAlert } from "lucide-react";

import { useLatestRequest } from "@/hooks/use-latest-request";

import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatNumber } from "@/lib/number-format";
import { NONE, cn } from "@/lib/utils";
import { fetchDocument, fetchRevision } from "@/utils/enzymeml-api";
import type { Verdict } from "@/utils/analysis-api";

export type AnyRecord = Record<string, any>;

/** Significant figures, scientific outside 10⁻³–10⁵. */
export function fmt(value: number | null | undefined, digits = 4): string {
    return formatNumber(value, { sig: digits });
}

export function errorMessage(err: unknown, fallback: string): string {
    return err instanceof Error && err.message ? err.message : fallback;
}

// ── the document every tab works on ─────────────────────────────────────────

export interface AnalysisDocument {
    fileId: string;
    doc: AnyRecord;
    revision: number;
    sourceVersion: "v1" | "v2";
    canWrite: boolean;
    /** Re-read the stored document (after a persisted analysis wrote to it). */
    reload: () => Promise<void>;
    /** The revision to pin a write to: re-read so a stale page cannot overwrite. */
    currentRevision: () => Promise<number>;
    /** Bumped whenever an analysis is stored, so lists refresh. */
    analysesVersion: number;
    analysisStored: () => void;
}

export function useStoredDocument(fileId: string | null) {
    const [state, setState] = useState<{ doc: AnyRecord; revision: number; sourceVersion: "v1" | "v2" } | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const beginLoad = useLatestRequest();
    const reload = useCallback(async () => {
        const isCurrent = beginLoad();
        if (!fileId) return;
        setLoading(true);
        setError(null);
        try {
            const response = await fetchDocument(fileId);
            if (!isCurrent()) return;
            setState({
                doc: response.document as AnyRecord,
                revision: response.revision,
                sourceVersion: response.source_version,
            });
        } catch (err) {
            if (!isCurrent()) return;
            setError(errorMessage(err, "Could not load the document."));
            setState(null);
        } finally {
            if (isCurrent()) setLoading(false);
        }
    }, [fileId, beginLoad]);

    useEffect(() => {
        setState(null);
        void reload();
    }, [reload]);

    const currentRevision = useCallback(async () => {
        if (!fileId) throw new Error("No document selected.");
        return (await fetchRevision(fileId)).revision;
    }, [fileId]);

    return { state, loading, error, reload, currentRevision };
}

/** Props for a table row that can be picked by mouse or keyboard. */
export function selectableRow(selected: boolean, onSelect: () => void) {
    return {
        tabIndex: 0,
        "aria-selected": selected,
        onClick: onSelect,
        onKeyDown: (e: KeyboardEvent) => {
            if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
            e.preventDefault();
            onSelect();
        },
        className: cn(
            "focus-visible:ring-ring/50 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset",
            selected && "bg-accent/60",
        ),
    };
}

// ── document lookups ────────────────────────────────────────────────────────

export function measurementsOf(doc: AnyRecord): AnyRecord[] {
    return Array.isArray(doc.measurements) ? doc.measurements : [];
}

export interface SpeciesOption {
    id: string;
    name: string;
    kind: "small_molecule" | "protein" | "complex";
}

export function speciesOf(doc: AnyRecord): SpeciesOption[] {
    const out: SpeciesOption[] = [];
    const add = (list: unknown, kind: SpeciesOption["kind"]) => {
        if (!Array.isArray(list)) return;
        for (const s of list as AnyRecord[]) {
            if (s?.id) out.push({ id: String(s.id), name: String(s.name ?? s.id), kind });
        }
    };
    add(doc.small_molecules, "small_molecule");
    add(doc.proteins, "protein");
    add(doc.complexes, "complex");
    return out;
}

export function groupsOf(doc: AnyRecord): string[] {
    const groups = new Set<string>();
    for (const m of measurementsOf(doc)) if (m?.group_id) groups.add(String(m.group_id));
    return [...groups].sort();
}

// ── layout ──────────────────────────────────────────────────────────────────

export function Section({
    title,
    description,
    actions,
    children,
    className,
}: {
    title: ReactNode;
    description?: ReactNode;
    actions?: ReactNode;
    children: ReactNode;
    className?: string;
}) {
    return (
        <section className={cn("bg-card flex min-w-0 flex-col gap-3 rounded-xl border p-4", className)}>
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                    <h3 className="text-sm font-semibold">{title}</h3>
                    {description && <p className="text-subtle-foreground mt-0.5 text-xs">{description}</p>}
                </div>
                {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
            </div>
            {children}
        </section>
    );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
    return (
        <div className="bg-raised flex min-w-0 flex-col gap-0.5 rounded-lg border px-3 py-2" title={hint}>
            <span className="text-subtle-foreground text-[11px] font-semibold uppercase tracking-wide">{label}</span>
            <span className="font-data truncate text-sm">{value}</span>
        </div>
    );
}

export function ErrorBox({ children }: { children: ReactNode }) {
    if (!children) return null;
    return (
        <div role="alert" className="bg-danger-wash ring-state text-danger flex items-start gap-2 rounded-lg px-3 py-2.5 text-[13px]">
            <CircleX className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 break-words">{children}</span>
        </div>
    );
}

export function MessageList({
    items,
    tone,
    title,
}: {
    items: string[] | undefined | null;
    tone: "warning" | "note" | "curation";
    title?: string;
}) {
    if (!items || items.length === 0) return null;
    const Icon = tone === "note" ? Info : TriangleAlert;
    return (
        <div
            className={cn(
                "ring-state flex flex-col gap-1.5 rounded-lg px-3 py-2.5 text-[13px]",
                tone === "note" ? "bg-muted/60" : "bg-warning-wash",
            )}
        >
            {title && <span className="text-xs font-semibold">{title}</span>}
            <ul className="flex flex-col gap-1">
                {items.map((item, i) => (
                    <li key={`${i}-${item}`} className="flex items-start gap-2">
                        <Icon className={cn("mt-0.5 size-3.5 shrink-0", tone === "note" ? "text-subtle-foreground" : "text-warning")} />
                        <span className="min-w-0 break-words">{item}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
}

export function StatusChip({ ok, children }: { ok: boolean; children: ReactNode }) {
    return (
        <span
            className={cn(
                "ring-state inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-xs font-semibold",
                ok ? "bg-success-wash text-success" : "bg-danger-wash text-danger",
            )}
        >
            {ok ? <CircleCheck className="size-3.5" /> : <CircleX className="size-3.5" />}
            {children}
        </span>
    );
}

const VERDICT_LABEL: Record<Verdict, string> = {
    identifiable: "Identifiable",
    practically_non_identifiable: "Practically non-identifiable",
    structurally_non_identifiable: "Structurally non-identifiable",
};

export function VerdictBadge({ verdict }: { verdict: Verdict }) {
    return (
        <span
            className={cn(
                "ring-state inline-flex h-6 items-center rounded-md px-2 text-xs font-semibold whitespace-nowrap",
                verdict === "identifiable" && "bg-success-wash text-success",
                verdict === "practically_non_identifiable" && "bg-warning-wash text-warning",
                verdict === "structurally_non_identifiable" && "bg-danger-wash text-danger",
            )}
            title={
                verdict === "identifiable"
                    ? "The likelihood profile crosses the threshold on both sides: a finite confidence interval."
                    : verdict === "practically_non_identifiable"
                      ? "The profile stays below the threshold on at least one side: more or better-placed data would bound it."
                      : "The profile is flat: the model itself cannot separate this parameter from others."
            }
        >
            {VERDICT_LABEL[verdict]}
        </span>
    );
}

// ── inputs ──────────────────────────────────────────────────────────────────

/** A number input that keeps an empty string as `null` instead of `0`. */
export function NumberInput({
    value,
    onChange,
    id,
    min,
    max,
    step = "any",
    placeholder,
    disabled,
    className,
}: {
    value: number | null;
    onChange: (value: number | null) => void;
    id?: string;
    min?: number;
    max?: number;
    step?: number | "any";
    placeholder?: string;
    disabled?: boolean;
    className?: string;
}) {
    const [text, setText] = useState(value === null ? "" : String(value));
    useEffect(() => {
        const parsed = text.trim() === "" ? null : Number(text);
        if (parsed !== value) setText(value === null ? "" : String(value));
        // Only resync when the value changes from outside.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [value]);
    return (
        <Input
            id={id}
            type="number"
            inputMode="decimal"
            min={min}
            max={max}
            step={step}
            placeholder={placeholder}
            disabled={disabled}
            className={className}
            value={text}
            onChange={(e) => {
                setText(e.target.value);
                const raw = e.target.value.trim();
                if (raw === "") onChange(null);
                else if (Number.isFinite(Number(raw))) onChange(Number(raw));
            }}
        />
    );
}

export function SpeciesSelect({
    id,
    species,
    value,
    onChange,
    allowNone,
    noneLabel = "—",
    disabled,
    kinds,
}: {
    id?: string;
    species: SpeciesOption[];
    value: string | null;
    onChange: (value: string | null) => void;
    allowNone?: boolean;
    noneLabel?: string;
    disabled?: boolean;
    kinds?: SpeciesOption["kind"][];
}) {
    const shown = kinds ? species.filter((s) => kinds.includes(s.kind)) : species;
    return (
        <Select value={value || NONE} onValueChange={(v) => onChange(v === NONE ? null : v)} disabled={disabled}>
            <SelectTrigger id={id} className="w-full">
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                {(allowNone || !value) && <SelectItem value={NONE}>{noneLabel}</SelectItem>}
                {shown.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                        {s.name === s.id ? s.id : `${s.name} (${s.id})`}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

/**
 * Pick a subset of measurements (or replicate groups). An empty selection
 * means "all", which is what the server assumes when the field is omitted.
 */
export function SubsetPicker({
    doc,
    measurementIds,
    groupIds,
    onChange,
    disabled,
}: {
    doc: AnyRecord;
    measurementIds: string[];
    groupIds: string[];
    onChange: (next: { measurementIds: string[]; groupIds: string[] }) => void;
    disabled?: boolean;
}) {
    const measurements = measurementsOf(doc);
    const groups = useMemo(() => groupsOf(doc), [doc]);
    const [mode, setMode] = useState<"all" | "groups" | "measurements">(
        groupIds.length ? "groups" : measurementIds.length ? "measurements" : "all",
    );
    const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

    return (
        <div className="flex flex-col gap-2">
            <Select
                value={mode}
                onValueChange={(v) => {
                    const next = v as typeof mode;
                    setMode(next);
                    onChange({ measurementIds: [], groupIds: [] });
                }}
                disabled={disabled}
            >
                <SelectTrigger className="w-full sm:w-64">
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem value="all">All measurements ({measurements.length})</SelectItem>
                    <SelectItem value="groups" disabled={groups.length === 0}>
                        Replicate groups{groups.length === 0 ? " (none defined)" : ""}
                    </SelectItem>
                    <SelectItem value="measurements">Individual measurements</SelectItem>
                </SelectContent>
            </Select>
            {mode !== "all" && (
                <div className="bg-raised max-h-44 overflow-auto rounded-lg border p-2">
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-3 lg:grid-cols-4">
                        {(mode === "groups" ? groups : measurements.map((m) => String(m.id))).map((id) => {
                            const checked = mode === "groups" ? groupIds.includes(id) : measurementIds.includes(id);
                            const label =
                                mode === "groups"
                                    ? id
                                    : String(measurements.find((m) => String(m.id) === id)?.name ?? id);
                            return (
                                <label key={id} className="flex min-w-0 items-center gap-2 text-xs">
                                    <Checkbox
                                        checked={checked}
                                        disabled={disabled}
                                        onCheckedChange={() =>
                                            onChange(
                                                mode === "groups"
                                                    ? { measurementIds: [], groupIds: toggle(groupIds, id) }
                                                    : { measurementIds: toggle(measurementIds, id), groupIds: [] },
                                            )
                                        }
                                    />
                                    <span className="truncate" title={label}>{label}</span>
                                </label>
                            );
                        })}
                    </div>
                </div>
            )}
            {mode !== "all" && measurementIds.length + groupIds.length === 0 && (
                <p className="text-subtle-foreground text-xs">Nothing ticked: every measurement is used.</p>
            )}
        </div>
    );
}

/** A palette that reads in light and dark themes (Okabe–Ito, colour-blind safe). */
export const SERIES_COLORS = ["#0072B2", "#E69F00", "#009E73", "#CC79A7", "#56B4E9", "#D55E00", "#F0E442", "#999999"];
