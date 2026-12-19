// src/components/analysis/TransformTab.tsx
// Ordered time/value transforms (dead-time offset, first point to t = 0,
// time scaling, trimming, value offset and scale), scoped to measurements,
// replicate groups or species. Each run stores its steps as provenance.

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Play, Plus, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { NONE } from "@/lib/utils";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EnzymeMLApiError } from "@/utils/enzymeml-api";
import { applyTransforms, type TransformOp, type TransformOperation, type TransformResponse } from "@/utils/analysis-api";

import { ErrorBox, MessageList, NumberInput, Section, errorMessage, groupsOf, speciesOf, type AnalysisDocument, type AnyRecord } from "./shared";

const OPS: { op: TransformOp; label: string; needs: "value" | "range" | "none"; time: boolean }[] = [
    { op: "time_offset", label: "Shift time (t + value), e.g. dead time", needs: "value", time: true },
    { op: "time_zero", label: "First point becomes t = 0", needs: "none", time: true },
    { op: "time_scale", label: "Scale time (t × value)", needs: "value", time: false },
    { op: "trim", label: "Keep t_min ≤ t ≤ t_max", needs: "range", time: true },
    { op: "value_offset", label: "Shift values (y + value)", needs: "value", time: false },
    { op: "value_scale", label: "Scale values (y × value)", needs: "value", time: false },
];

interface Draft extends TransformOperation {
    key: number;
    scopeKind: "all" | "groups" | "species" | "measurements";
    scopeText: string[];
}

let opKey = 0;

export default function TransformTab({ ctx }: { ctx: AnalysisDocument }) {
    const { fileId, doc, canWrite } = ctx;
    const groups = useMemo(() => groupsOf(doc), [doc]);
    const species = useMemo(() => speciesOf(doc), [doc]);
    const measurements = useMemo(() => (Array.isArray(doc.measurements) ? doc.measurements : []), [doc.measurements]);

    const [drafts, setDrafts] = useState<Draft[]>([]);
    const [label, setLabel] = useState("");
    const [busy, setBusy] = useState<"preview" | "apply" | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [result, setResult] = useState<TransformResponse | null>(null);

    const add = () => setDrafts([...drafts, { key: ++opKey, op: "time_offset", value: 30, unit: "s", scopeKind: "all", scopeText: [] }]);
    const move = (i: number, d: -1 | 1) => {
        const next = [...drafts];
        [next[i], next[i + d]] = [next[i + d], next[i]];
        setDrafts(next);
    };

    const operations = (): TransformOperation[] =>
        drafts.map((d) => {
            const meta = OPS.find((o) => o.op === d.op)!;
            return {
                op: d.op,
                value: meta.needs === "value" ? d.value : null,
                t_min: meta.needs === "range" ? d.t_min : null,
                t_max: meta.needs === "range" ? d.t_max : null,
                unit: meta.time && d.unit ? d.unit : null,
                group_ids: d.scopeKind === "groups" ? d.scopeText : null,
                species_ids: d.scopeKind === "species" ? d.scopeText : null,
                measurement_ids: d.scopeKind === "measurements" ? d.scopeText : null,
            };
        });

    const run = async (persist: boolean) => {
        setBusy(persist ? "apply" : "preview");
        setError(null);
        try {
            const response = await applyTransforms(fileId, {
                operations: operations(),
                persist,
                expected_revision: persist ? await ctx.currentRevision() : null,
                store: true,
                label: label.trim() || null,
            });
            setResult(response);
            ctx.analysisStored();
            if (persist) {
                await ctx.reload();
                toast.success(`Transformed ${response.changed_measurements.length} measurement${response.changed_measurements.length === 1 ? "" : "s"} in one revision.`, {
                    description: "The steps are stored with the analyses; undo from the document history on the canvas.",
                });
            }
        } catch (err) {
            setError(
                err instanceof EnzymeMLApiError && err.isConflict
                    ? "The document changed since it was loaded; it has been reloaded. Preview again."
                    : errorMessage(err, "The transforms could not be applied."),
            );
            if (err instanceof EnzymeMLApiError && err.isConflict) await ctx.reload();
        } finally {
            setBusy(null);
        }
    };

    const scopeOptions = (kind: Draft["scopeKind"]): { id: string; label: string }[] =>
        kind === "groups"
            ? groups.map((g) => ({ id: g, label: g }))
            : kind === "species"
              ? species.map((s) => ({ id: s.id, label: s.id }))
              : kind === "measurements"
                ? measurements.map((m: AnyRecord) => ({ id: String(m.id), label: String(m.name ?? m.id) }))
                : [];

    return (
        <div className="flex flex-col gap-4">
            <Section
                title="Steps"
                description="Applied in order. Time values are in the unit given (default: each series' own unit). The stored document is changed only when you apply."
                actions={
                    <Button variant="outline" size="sm" onClick={add}>
                        <Plus />
                        Add step
                    </Button>
                }
            >
                {drafts.length === 0 && <p className="text-subtle-foreground text-xs">No steps yet.</p>}
                {drafts.map((d, i) => {
                    const meta = OPS.find((o) => o.op === d.op)!;
                    const set = (patch: Partial<Draft>) => setDrafts(drafts.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                    return (
                        <div key={d.key} className="bg-raised flex flex-col gap-3 rounded-lg border p-3">
                            <div className="flex flex-wrap items-end gap-3">
                                <span className="text-subtle-foreground pb-2 text-xs font-semibold">{i + 1}.</span>
                                <Field className="min-w-60 flex-1">
                                    <FieldLabel>Operation</FieldLabel>
                                    <Select value={d.op} onValueChange={(v) => set({ op: v as TransformOp })}>
                                        <SelectTrigger className="w-full">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {OPS.map((o) => (
                                                <SelectItem key={o.op} value={o.op}>{o.label}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </Field>
                                {meta.needs === "value" && (
                                    <Field className="w-28">
                                        <FieldLabel>Value</FieldLabel>
                                        <NumberInput value={d.value ?? null} onChange={(v) => set({ value: v })} className="h-9" />
                                    </Field>
                                )}
                                {meta.needs === "range" && (
                                    <>
                                        <Field className="w-24">
                                            <FieldLabel>t_min</FieldLabel>
                                            <NumberInput value={d.t_min ?? null} onChange={(v) => set({ t_min: v })} />
                                        </Field>
                                        <Field className="w-24">
                                            <FieldLabel>t_max</FieldLabel>
                                            <NumberInput value={d.t_max ?? null} onChange={(v) => set({ t_max: v })} />
                                        </Field>
                                    </>
                                )}
                                {meta.time && meta.needs !== "none" && (
                                    <Field className="w-24">
                                        <FieldLabel>Unit</FieldLabel>
                                        <Select
                                            value={d.unit || NONE}
                                            onValueChange={(v) => set({ unit: v === NONE ? null : v })}
                                        >
                                            <SelectTrigger className="w-full">
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                <SelectItem value={NONE}>series</SelectItem>
                                                <SelectItem value="s">s</SelectItem>
                                                <SelectItem value="min">min</SelectItem>
                                                <SelectItem value="h">h</SelectItem>
                                            </SelectContent>
                                        </Select>
                                    </Field>
                                )}
                                <Field className="w-40">
                                    <FieldLabel>Applies to</FieldLabel>
                                    <Select
                                        value={d.scopeKind}
                                        onValueChange={(v) => set({ scopeKind: v as Draft["scopeKind"], scopeText: [] })}
                                    >
                                        <SelectTrigger className="w-full">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="all">Every series</SelectItem>
                                            <SelectItem value="groups" disabled={groups.length === 0}>Replicate groups</SelectItem>
                                            <SelectItem value="species">Species</SelectItem>
                                            <SelectItem value="measurements">Measurements</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </Field>
                                <div className="ml-auto flex gap-1">
                                    <Button variant="ghost" size="icon-sm" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></Button>
                                    <Button variant="ghost" size="icon-sm" disabled={i === drafts.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Button>
                                    <Button variant="ghost" size="icon-sm" onClick={() => setDrafts(drafts.filter((_, j) => j !== i))}><Trash2 /></Button>
                                </div>
                            </div>
                            {d.scopeKind !== "all" && (
                                <div className="flex max-h-32 flex-wrap gap-1.5 overflow-auto">
                                    {scopeOptions(d.scopeKind).map((o) => {
                                        const on = d.scopeText.includes(o.id);
                                        return (
                                            <button
                                                key={o.id}
                                                type="button"
                                                onClick={() => set({ scopeText: on ? d.scopeText.filter((x) => x !== o.id) : [...d.scopeText, o.id] })}
                                                className={`rounded-md border px-2 py-0.5 text-xs ${on ? "bg-primary text-primary-foreground border-primary" : "bg-background"}`}
                                            >
                                                {o.label}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    );
                })}
                <div className="flex flex-wrap items-end gap-3">
                    <Field className="sm:w-72">
                        <FieldLabel htmlFor="tf-label">Label (optional)</FieldLabel>
                        <Input id="tf-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. 30 s dead-time correction" />
                    </Field>
                    <Button variant="outline" onClick={() => run(false)} disabled={drafts.length === 0 || busy !== null}>
                        {busy === "preview" ? <Spinner /> : <Play />}
                        Preview
                    </Button>
                    {canWrite && (
                        <Button onClick={() => run(true)} disabled={drafts.length === 0 || busy !== null}>
                            {busy === "apply" ? <Spinner /> : <Save />}
                            Apply to document
                        </Button>
                    )}
                </div>
                <ErrorBox>{error}</ErrorBox>
            </Section>

            {result && (
                <Section title={result.persisted ? "Applied" : "Preview"} description={`${result.changed_measurements.length} measurement(s) affected.`}>
                    <div className="overflow-x-auto rounded-lg border">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>Step</TableHead>
                                    <TableHead>Operation</TableHead>
                                    <TableHead className="text-right">Series</TableHead>
                                    <TableHead className="text-right">Measurements</TableHead>
                                    <TableHead className="text-right">Points removed</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {result.steps.map((s) => (
                                    <TableRow key={s.step}>
                                        <TableCell className="text-xs">{s.step}</TableCell>
                                        <TableCell className="font-data text-xs">
                                            {s.op}
                                            {s.value != null && ` ${s.value}`}
                                            {(s.t_min != null || s.t_max != null) && ` [${s.t_min ?? "−∞"}, ${s.t_max ?? "∞"}]`}
                                            {s.unit && ` ${s.unit}`}
                                        </TableCell>
                                        <TableCell className="font-data text-right text-xs">{s.series}</TableCell>
                                        <TableCell className="font-data text-right text-xs">{s.measurements.length}</TableCell>
                                        <TableCell className="font-data text-right text-xs">{s.points_removed ?? "—"}</TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </div>
                    <MessageList tone="warning" items={result.notes} />
                </Section>
            )}
        </div>
    );
}
