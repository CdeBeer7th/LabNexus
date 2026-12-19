// src/components/analysis/SimulateTab.tsx
// Forward simulation of the document's model. Results can be added to the
// document as new measurements flagged is_simulated, never mixed into an
// observed series, so a later fit can use them openly (e.g. a coupled
// PPCDC model simulated with the PPCS and PPAT parameters held fixed).

import { useMemo, useState } from "react";
import { Play, Plus, Save, Trash2 } from "lucide-react";
import { CartesianGrid, Legend, Line, LineChart, XAxis, YAxis } from "recharts";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { EnzymeMLApiError } from "@/utils/enzymeml-api";
import { simulateDocument, type SimulateRequest, type SimulateResponse, type SimulationCondition } from "@/utils/analysis-api";

import {
    ErrorBox,
    MessageList,
    NumberInput,
    Section,
    SERIES_COLORS,
    SubsetPicker,
    errorMessage,
    fmt,
    speciesOf,
    type AnalysisDocument,
    type AnyRecord,
} from "./shared";

interface ConditionDraft {
    key: number;
    name: string;
    group: string;
    initial: Record<string, number | null>;
    tStart: number | null;
    tEnd: number | null;
    nTimes: number | null;
}

let conditionKey = 0;

function SimulationChart({ measurement }: { measurement: AnyRecord }) {
    const series: AnyRecord[] = measurement.species_data ?? [];
    const data = (series[0]?.time ?? []).map((t: number, i: number) => {
        const row: AnyRecord = { t };
        for (const s of series) row[s.species_id] = s.data?.[i];
        return row;
    });
    const config = Object.fromEntries(series.map((s, i) => [s.species_id, { label: s.species_id, color: SERIES_COLORS[i % SERIES_COLORS.length] }]));
    return (
        <ChartContainer config={config} className="aspect-[16/10] w-full">
            <LineChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} tickFormatter={(v) => fmt(v, 3)} />
                <YAxis tickFormatter={(v) => fmt(v, 3)} width={52} />
                <ChartTooltip formatter={(v) => fmt(Number(v))} labelFormatter={(v) => `t = ${fmt(Number(v))}`} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                {series.map((s) => (
                    <Line key={s.species_id} dataKey={s.species_id} stroke={`var(--color-${s.species_id})`} dot={false} strokeWidth={2} isAnimationActive={false} />
                ))}
            </LineChart>
        </ChartContainer>
    );
}

export default function SimulateTab({ ctx }: { ctx: AnalysisDocument }) {
    const { fileId, doc, canWrite } = ctx;
    const species = useMemo(() => speciesOf(doc), [doc]);
    const parameters: AnyRecord[] = useMemo(() => (Array.isArray(doc.parameters) ? doc.parameters : []), [doc.parameters]);

    const [source, setSource] = useState<"measurements" | "custom">("custom");
    const [subset, setSubset] = useState<{ measurementIds: string[]; groupIds: string[] }>({ measurementIds: [], groupIds: [] });
    const [conditions, setConditions] = useState<ConditionDraft[]>([]);
    const [concUnit, setConcUnit] = useState("mM");
    const [timeUnit, setTimeUnit] = useState("s");
    const [overrides, setOverrides] = useState<Record<string, number | null>>({});
    const [noise, setNoise] = useState<"none" | "multiplicative" | "additive">("none");
    const [noiseLevel, setNoiseLevel] = useState<number | null>(0.02);
    const [seed, setSeed] = useState<number | null>(0);
    const [label, setLabel] = useState("");
    const [busy, setBusy] = useState<"preview" | "persist" | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [result, setResult] = useState<SimulateResponse | null>(null);
    const [shown, setShown] = useState(0);

    const addCondition = () =>
        setConditions([
            ...conditions,
            { key: ++conditionKey, name: "", group: "", initial: {}, tStart: 0, tEnd: 600, nTimes: 61 },
        ]);

    const request = (): SimulateRequest => {
        const custom: SimulationCondition[] = conditions.map((c, i) => {
            const n = Math.max(2, Math.trunc(c.nTimes ?? 2));
            const t0 = c.tStart ?? 0;
            const t1 = c.tEnd ?? t0 + 1;
            return {
                initial: Object.fromEntries(Object.entries(c.initial).filter(([, v]) => v !== null && v !== undefined)) as Record<string, number>,
                times: Array.from({ length: n }, (_, k) => t0 + ((t1 - t0) * k) / (n - 1)),
                name: c.name.trim() || `Simulation ${i + 1}`,
                group_id: c.group.trim() || null,
                unit: concUnit,
                time_unit: timeUnit,
            };
        });
        return {
            conditions: source === "custom" ? custom : [],
            from_measurements: source === "measurements",
            measurement_ids:
                source === "measurements" && subset.measurementIds.length
                    ? subset.measurementIds
                    : source === "measurements" && subset.groupIds.length
                      ? (doc.measurements ?? []).filter((m: AnyRecord) => subset.groupIds.includes(String(m.group_id))).map((m: AnyRecord) => String(m.id))
                      : null,
            parameters: Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== null)) as Record<string, number>,
            noise,
            noise_level: noise === "none" ? 0 : (noiseLevel ?? 0),
            seed: seed ?? 0,
            label: label.trim() || null,
        };
    };

    const run = async (persist: boolean) => {
        setBusy(persist ? "persist" : "preview");
        setError(null);
        try {
            const response = await simulateDocument(fileId, {
                ...request(),
                persist,
                expected_revision: persist ? await ctx.currentRevision() : null,
                store: persist,
            });
            setResult(response);
            setShown(0);
            if (persist) {
                await ctx.reload();
                ctx.analysisStored();
                toast.success(`Added ${response.measurements.length} simulated measurement${response.measurements.length === 1 ? "" : "s"}.`, {
                    description: "They are flagged is_simulated. Undo from the document history on the canvas.",
                });
            }
        } catch (err) {
            setError(
                err instanceof EnzymeMLApiError && err.isConflict
                    ? "The document changed since it was loaded; it has been reloaded. Try again."
                    : errorMessage(err, "The simulation failed."),
            );
            if (err instanceof EnzymeMLApiError && err.isConflict) await ctx.reload();
        } finally {
            setBusy(null);
        }
    };

    const canRun = source === "measurements" || conditions.length > 0;

    return (
        <div className="flex flex-col gap-4">
            <div className="grid gap-4 @5xl/main:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                <Section
                    title="Conditions"
                    description="Simulate at the initial conditions of existing measurements (an overlay for a fit), or define new ones."
                    actions={
                        <Select value={source} onValueChange={(v) => setSource(v as typeof source)}>
                            <SelectTrigger>
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="custom">New conditions</SelectItem>
                                <SelectItem value="measurements">From measurements</SelectItem>
                            </SelectContent>
                        </Select>
                    }
                >
                    {source === "measurements" ? (
                        <SubsetPicker doc={doc} measurementIds={subset.measurementIds} groupIds={subset.groupIds} onChange={setSubset} />
                    ) : (
                        <div className="flex flex-col gap-3">
                            <div className="flex flex-wrap items-end gap-3">
                                <Field className="w-32">
                                    <FieldLabel htmlFor="sim-cunit">Concentration unit</FieldLabel>
                                    <Input id="sim-cunit" value={concUnit} onChange={(e) => setConcUnit(e.target.value)} />
                                </Field>
                                <Field className="w-28">
                                    <FieldLabel htmlFor="sim-tunit">Time unit</FieldLabel>
                                    <Select value={timeUnit} onValueChange={setTimeUnit}>
                                        <SelectTrigger id="sim-tunit" className="w-full">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="s">s</SelectItem>
                                            <SelectItem value="min">min</SelectItem>
                                            <SelectItem value="h">h</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </Field>
                                <Button variant="outline" size="sm" onClick={addCondition}>
                                    <Plus />
                                    Add condition
                                </Button>
                            </div>
                            {conditions.map((c, i) => {
                                const set = (patch: Partial<ConditionDraft>) => setConditions(conditions.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                                return (
                                    <div key={c.key} className="bg-raised flex flex-col gap-3 rounded-lg border p-3">
                                        <div className="flex flex-wrap items-end gap-3">
                                            <Field className="w-44">
                                                <FieldLabel>Name</FieldLabel>
                                                <Input value={c.name} onChange={(e) => set({ name: e.target.value })} placeholder={`Simulation ${i + 1}`} className="h-8 text-xs" />
                                            </Field>
                                            <Field className="w-32">
                                                <FieldLabel>Group</FieldLabel>
                                                <Input value={c.group} onChange={(e) => set({ group: e.target.value })} className="h-8 text-xs" />
                                            </Field>
                                            <Field className="w-24">
                                                <FieldLabel>From</FieldLabel>
                                                <NumberInput value={c.tStart} onChange={(v) => set({ tStart: v })} className="h-8 text-xs" />
                                            </Field>
                                            <Field className="w-24">
                                                <FieldLabel>To</FieldLabel>
                                                <NumberInput value={c.tEnd} onChange={(v) => set({ tEnd: v })} className="h-8 text-xs" />
                                            </Field>
                                            <Field className="w-24">
                                                <FieldLabel>Points</FieldLabel>
                                                <NumberInput value={c.nTimes} onChange={(v) => set({ nTimes: v })} min={2} step={1} className="h-8 text-xs" />
                                            </Field>
                                            <Button variant="ghost" size="icon-sm" onClick={() => setConditions(conditions.filter((_, j) => j !== i))}>
                                                <Trash2 />
                                            </Button>
                                        </div>
                                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                                            {species.map((s) => (
                                                <Field key={s.id}>
                                                    <FieldLabel className="font-data truncate text-[11px]" title={s.name}>
                                                        {s.id}
                                                    </FieldLabel>
                                                    <NumberInput
                                                        value={c.initial[s.id] ?? null}
                                                        onChange={(v) => set({ initial: { ...c.initial, [s.id]: v } })}
                                                        placeholder="0"
                                                        className="h-8 text-xs"
                                                    />
                                                </Field>
                                            ))}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </Section>

                <Section title="Parameters and noise" description="Blank means the document's stored value.">
                    <div className="grid max-h-64 grid-cols-2 gap-2 overflow-auto">
                        {parameters.map((p) => {
                            const symbol = String(p.symbol ?? p.id);
                            const stored = p.value ?? p.initial_value;
                            return (
                                <Field key={symbol}>
                                    <FieldLabel className="font-data text-[11px]">
                                        {symbol}
                                        {p.fit === false && <span className="text-subtle-foreground font-sans"> (held)</span>}
                                    </FieldLabel>
                                    <NumberInput
                                        value={overrides[symbol] ?? null}
                                        onChange={(v) => setOverrides({ ...overrides, [symbol]: v })}
                                        placeholder={stored == null ? "no value" : fmt(Number(stored))}
                                        className="h-8 text-xs"
                                    />
                                </Field>
                            );
                        })}
                        {parameters.length === 0 && <p className="text-subtle-foreground text-xs">The document declares no parameters.</p>}
                    </div>
                    <div className="grid grid-cols-3 gap-3 border-t pt-3">
                        <Field>
                            <FieldLabel htmlFor="sim-noise">Noise</FieldLabel>
                            <Select value={noise} onValueChange={(v) => setNoise(v as typeof noise)}>
                                <SelectTrigger id="sim-noise" className="w-full">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="none">None</SelectItem>
                                    <SelectItem value="multiplicative">Multiplicative</SelectItem>
                                    <SelectItem value="additive">Additive</SelectItem>
                                </SelectContent>
                            </Select>
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="sim-level">SD</FieldLabel>
                            <NumberInput id="sim-level" value={noiseLevel} onChange={setNoiseLevel} min={0} disabled={noise === "none"} />
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="sim-seed">Seed</FieldLabel>
                            <NumberInput id="sim-seed" value={seed} onChange={setSeed} step={1} />
                        </Field>
                    </div>
                    <FieldDescription>Multiplicative SD is relative (0.02 = 2 %); additive SD is in the concentration unit. The seed makes the noise reproducible.</FieldDescription>
                </Section>
            </div>

            <Section title="Run">
                <div className="flex flex-wrap items-end gap-3">
                    <Field className="sm:w-72">
                        <FieldLabel htmlFor="sim-label">Label (optional)</FieldLabel>
                        <Input id="sim-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. PPCDC, PPAT 0.5 µM" />
                    </Field>
                    <Button variant="outline" onClick={() => run(false)} disabled={!canRun || busy !== null}>
                        {busy === "preview" ? <Spinner /> : <Play />}
                        Preview
                    </Button>
                    {canWrite && (
                        <Button onClick={() => run(true)} disabled={!canRun || busy !== null}>
                            {busy === "persist" ? <Spinner /> : <Save />}
                            Add to document
                        </Button>
                    )}
                </div>
                <ErrorBox>{error}</ErrorBox>
            </Section>

            {result && result.measurements.length > 0 && (
                <Section
                    title={result.persisted ? "Added to the document" : "Preview"}
                    description={`Concentration ${result.concentration_unit}, time ${result.time_unit}.`}
                    actions={
                        <Select value={String(shown)} onValueChange={(v) => setShown(Number(v))}>
                            <SelectTrigger>
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {result.measurements.map((m, i) => (
                                    <SelectItem key={m.id} value={String(i)}>{m.name ?? m.id}</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    }
                >
                    <SimulationChart measurement={result.measurements[shown]} />
                    <MessageList tone="note" items={result.notes} />
                </Section>
            )}
        </div>
    );
}
