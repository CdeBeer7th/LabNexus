// src/components/analysis/RateLawTab.tsx
// Fit candidate rate laws globally to one rate table and rank them by AICc,
// AIC or BIC with Akaike weights. Every fit is kept and stored.

import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Crosshair, Play, Plus, Trash2, TriangleAlert } from "lucide-react";
import { CartesianGrid, ReferenceLine, Scatter, ScatterChart, XAxis, YAxis, ZAxis } from "recharts";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NONE, cn } from "@/lib/utils";
import {
    fetchRateLawTemplates,
    fitRateLaws,
    type Criterion,
    type ModelComparison,
    type RateFit,
    type RateLawTemplate,
    type RateModelSpec,
    type RateWeighting,
} from "@/utils/analysis-api";

import {
    describeMissing,
    newDraft,
    parameterSymbols,
    placeholdersOf,
    symbolsOf,
    toSpec,
    type ModelDraft,
} from "./models";
import type { RateSource } from "./RateSource";
import { ErrorBox, MessageList, NumberInput, Section, SERIES_COLORS, StatusChip, errorMessage, fmt, selectableRow, type AnalysisDocument } from "./shared";

export interface RateFitSettings {
    rate_field: "rate" | "specific_rate";
    weighting: RateWeighting;
    include_blanks: boolean;
    n_starts: number;
    seed: number;
    concentration_unit: string;
}

export const DEFAULT_RATE_SETTINGS: RateFitSettings = {
    rate_field: "specific_rate",
    weighting: "none",
    include_blanks: false,
    n_starts: 8,
    seed: 0,
    concentration_unit: "mM",
};

function prettyTemplate(name: string): string {
    return name.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

function ModelEditor({
    draft,
    templates,
    species,
    onChange,
    onRemove,
}: {
    draft: ModelDraft;
    templates: Record<string, RateLawTemplate>;
    species: string[];
    onChange: (draft: ModelDraft) => void;
    onRemove: () => void;
}) {
    const placeholders = placeholdersOf(draft.expression).filter((p) => !species.includes(p));
    const params = parameterSymbols(draft, species);
    const missing = describeMissing(draft, species);
    const [showGuesses, setShowGuesses] = useState(false);
    const customVars = symbolsOf(draft.expression).filter((s) => species.includes(s));

    return (
        <div className="bg-raised flex flex-col gap-3 rounded-lg border p-3">
            <div className="grid gap-3 sm:grid-cols-[12rem_1fr_auto] sm:items-end">
                <Field>
                    <FieldLabel>Form</FieldLabel>
                    <Select
                        value={draft.template || NONE}
                        onValueChange={(v) => {
                            const template = v === NONE ? null : v;
                            onChange({
                                ...draft,
                                template,
                                expression: template ? templates[template].expression : draft.expression,
                                name: draft.name || (template ? prettyTemplate(template) : ""),
                            });
                        }}
                    >
                        <SelectTrigger className="w-full">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value={NONE}>Custom expression</SelectItem>
                            {Object.keys(templates).map((t) => (
                                <SelectItem key={t} value={t}>{prettyTemplate(t)}</SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </Field>
                <Field>
                    <FieldLabel>Name</FieldLabel>
                    <Input value={draft.name} onChange={(e) => onChange({ ...draft, name: e.target.value })} placeholder="e.g. PPCS ping-pong" />
                </Field>
                <Button variant="ghost" size="icon" onClick={onRemove} title="Remove model">
                    <Trash2 />
                </Button>
            </div>
            <Field>
                <FieldLabel>Rate law</FieldLabel>
                <Input
                    value={draft.expression}
                    className="font-data text-xs"
                    onChange={(e) => onChange({ ...draft, template: null, expression: e.target.value })}
                    placeholder="Vmax*PPan*CTP/((Km_PPan + PPan)*(Km_CTP + CTP))"
                />
                {draft.template && <p className="text-subtle-foreground text-xs">{templates[draft.template]?.description}</p>}
            </Field>
            {placeholders.length > 0 && (
                <div className="flex flex-wrap gap-3">
                    {placeholders.map((p) => (
                        <Field key={p} className="w-48">
                            <FieldLabel>
                                <span className="font-data">{p}</span> is
                            </FieldLabel>
                            <Select
                                value={draft.variables[p] ?? ""}
                                onValueChange={(v) => onChange({ ...draft, variables: { ...draft.variables, [p]: v } })}
                                disabled={species.length === 0}
                            >
                                <SelectTrigger className="w-full">
                                    <SelectValue placeholder={species.length ? "choose a species…" : "no rate table yet"} />
                                </SelectTrigger>
                                <SelectContent>
                                    {species.map((s) => (
                                        <SelectItem key={s} value={s}>{s}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </Field>
                    ))}
                </div>
            )}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                {customVars.length > 0 && (
                    <span>
                        Concentrations: <span className="font-data">{customVars.join(", ")}</span>
                    </span>
                )}
                <span>
                    Parameters: <span className="font-data">{params.join(", ") || "—"}</span>
                </span>
                {params.length > 0 && (
                    <button type="button" className="text-primary inline-flex items-center gap-1" onClick={() => setShowGuesses(!showGuesses)}>
                        {showGuesses ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                        Starting values and bounds
                    </button>
                )}
                {missing && (
                    <span className="text-warning inline-flex items-center gap-1">
                        <TriangleAlert className="size-3" /> {missing}
                    </span>
                )}
            </div>
            {showGuesses && (
                <div className="overflow-x-auto rounded-lg border">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>Parameter</TableHead>
                                <TableHead>Start</TableHead>
                                <TableHead>Lower</TableHead>
                                <TableHead>Upper</TableHead>
                                <TableHead>Estimate</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {params.map((p) => {
                                const g = draft.guesses[p] ?? { symbol: p };
                                const set = (patch: Partial<typeof g>) =>
                                    onChange({ ...draft, guesses: { ...draft.guesses, [p]: { ...g, symbol: p, ...patch } } });
                                return (
                                    <TableRow key={p}>
                                        <TableCell className="font-data text-xs">{p}</TableCell>
                                        <TableCell><NumberInput value={g.initial ?? null} onChange={(v) => set({ initial: v })} className="h-8 w-24 text-xs" placeholder="1" /></TableCell>
                                        <TableCell><NumberInput value={g.lower ?? null} onChange={(v) => set({ lower: v })} className="h-8 w-24 text-xs" placeholder="0" /></TableCell>
                                        <TableCell><NumberInput value={g.upper ?? null} onChange={(v) => set({ upper: v })} className="h-8 w-24 text-xs" placeholder="∞" /></TableCell>
                                        <TableCell>
                                            <label className="flex items-center gap-2 text-xs">
                                                <Checkbox checked={g.vary !== false} onCheckedChange={(v) => set({ vary: v === true })} />
                                                {g.vary === false ? "held at start" : "fit"}
                                            </label>
                                        </TableCell>
                                    </TableRow>
                                );
                            })}
                        </TableBody>
                    </Table>
                </div>
            )}
        </div>
    );
}

export function ParameterTable({ fit }: { fit: RateFit }) {
    return (
        <div className="overflow-x-auto rounded-lg border">
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead>Parameter</TableHead>
                        <TableHead className="text-right">Estimate</TableHead>
                        <TableHead className="text-right">Std. error</TableHead>
                        <TableHead className="text-right">Rel.</TableHead>
                        <TableHead>95% CI (Wald)</TableHead>
                        <TableHead>Flags</TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {fit.parameters.map((p) => (
                        <TableRow key={p.symbol}>
                            <TableCell className="font-data text-xs">{p.symbol}</TableCell>
                            <TableCell className="font-data text-right text-xs font-semibold">{fmt(p.value)}</TableCell>
                            <TableCell className="font-data text-right text-xs">{p.vary ? fmt(p.stderr) : "held"}</TableCell>
                            <TableCell className={cn("font-data text-right text-xs", (p.relative_stderr ?? 0) > 0.5 && "text-warning font-semibold")}>
                                {p.relative_stderr == null ? "—" : `${(p.relative_stderr * 100).toFixed(1)}%`}
                            </TableCell>
                            <TableCell className="font-data text-xs whitespace-nowrap">
                                {p.ci_lower == null ? "—" : `${fmt(p.ci_lower)} – ${fmt(p.ci_upper)}`}
                            </TableCell>
                            <TableCell className="text-xs">
                                {p.at_bound && <span className="bg-warning-wash text-warning rounded px-1.5 py-0.5 font-semibold">at {p.at_bound} bound</span>}
                            </TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
        </div>
    );
}

function ObservedPredicted({ fit }: { fit: RateFit }) {
    const points = fit.rows.map((r) => ({ observed: r.observed, predicted: r.predicted, id: r.measurement_id }));
    const all = points.flatMap((p) => [p.observed, p.predicted]).filter(Number.isFinite);
    const lo = Math.min(0, ...all);
    const hi = Math.max(...all, 1e-12) * 1.05;
    return (
        <ChartContainer config={{ observed: { label: "Observed", color: SERIES_COLORS[0] } }} className="aspect-square w-full max-w-md">
            <ScatterChart margin={{ top: 8, right: 12, left: 4, bottom: 20 }}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="predicted" type="number" domain={[lo, hi]} tickFormatter={(v) => fmt(v, 3)} label={{ value: "Predicted", position: "insideBottom", offset: -10, fontSize: 11 }} />
                <YAxis dataKey="observed" type="number" domain={[lo, hi]} tickFormatter={(v) => fmt(v, 3)} width={52} label={{ value: "Observed", angle: -90, position: "insideLeft", fontSize: 11 }} />
                <ZAxis range={[24, 24]} />
                <ReferenceLine segment={[{ x: lo, y: lo }, { x: hi, y: hi }]} stroke="currentColor" strokeOpacity={0.35} strokeDasharray="4 4" />
                <ChartTooltip formatter={(v) => fmt(Number(v))} />
                <Scatter data={points} fill="var(--color-observed)" isAnimationActive={false} />
            </ScatterChart>
        </ChartContainer>
    );
}

export default function RateLawTab({
    ctx,
    source,
    sourcePicker,
    settings,
    onSettings,
    onProfile,
}: {
    ctx: AnalysisDocument;
    source: RateSource | null;
    sourcePicker: React.ReactNode;
    settings: RateFitSettings;
    onSettings: (s: RateFitSettings) => void;
    onProfile: (model: RateModelSpec, fit: RateFit) => void;
}) {
    const { fileId } = ctx;
    const [templates, setTemplates] = useState<Record<string, RateLawTemplate>>({});
    const [drafts, setDrafts] = useState<ModelDraft[]>([]);
    const [criterion, setCriterion] = useState<Criterion>("aicc");
    const [label, setLabel] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [result, setResult] = useState<ModelComparison | null>(null);
    const [selected, setSelected] = useState<string | null>(null);

    useEffect(() => {
        fetchRateLawTemplates()
            .then(setTemplates)
            .catch(() => setTemplates({}));
    }, []);

    const species = source?.species ?? [];
    const blockers = drafts.map((d) => describeMissing(d, species));
    const canRun = !!source && drafts.length > 0 && blockers.every((b) => b === null);

    const run = async () => {
        if (!source) return;
        setBusy(true);
        setError(null);
        try {
            const response = await fitRateLaws(fileId, {
                rates_analysis_id: source.rates_analysis_id ?? null,
                rows: source.rows ?? null,
                models: drafts.map((d) => toSpec(d, species)),
                criterion,
                ...settings,
                store: true,
                label: source.handMade ? `${label.trim() || "Rate-law fits"} (hand-made table)` : label.trim() || null,
            });
            setResult(response);
            setSelected(response.table[0]?.model ?? response.fits[0]?.model.name ?? null);
            ctx.analysisStored();
            toast.success(`Fitted ${response.fits.length} model${response.fits.length === 1 ? "" : "s"}; all fits stored.`);
        } catch (err) {
            setError(errorMessage(err, "The rate laws could not be fitted."));
        } finally {
            setBusy(false);
        }
    };

    const deltaKey = `delta_${result?.criterion ?? criterion}` as const;
    const specFor = (fit: RateFit): RateModelSpec => {
        const draft = drafts.find((d) => (d.name.trim() || d.template || "model") === fit.model.name);
        return draft ? toSpec(draft, species) : { name: fit.model.name, expression: fit.model.expression, variables: fit.model.variables };
    };

    const sortedFits = useMemo(() => {
        if (!result) return [];
        const order = new Map(result.table.map((r) => [r.model, r.rank]));
        return [...result.fits].sort((a, b) => (order.get(a.model.name) ?? 99) - (order.get(b.model.name) ?? 99));
    }, [result]);

    return (
        <div className="flex flex-col gap-4">
            {sourcePicker}
            {source?.handMade && (
                <MessageList tone="curation" items={["These fits use a hand-made table: the chain of provenance from instrument files to rates is broken."]} />
            )}

            <Section
                title="Candidate rate laws"
                description="Every model is fitted to the same rows with the same options, so the information criteria are comparable."
                actions={
                    <Button variant="outline" size="sm" onClick={() => setDrafts([...drafts, newDraft()])}>
                        <Plus />
                        Add model
                    </Button>
                }
            >
                {drafts.length === 0 && <p className="text-subtle-foreground text-xs">Add at least one model. Templates use A, B, C as substrate placeholders.</p>}
                {drafts.map((d, i) => (
                    <ModelEditor
                        key={d.key}
                        draft={d}
                        templates={templates}
                        species={species}
                        onChange={(next) => setDrafts(drafts.map((x, j) => (j === i ? next : x)))}
                        onRemove={() => setDrafts(drafts.filter((_, j) => j !== i))}
                    />
                ))}
            </Section>

            <Section title="Fit options">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                    <Field>
                        <FieldLabel htmlFor="rf-field">Rate</FieldLabel>
                        <Select
                            value={settings.rate_field}
                            onValueChange={(v) => onSettings({ ...settings, rate_field: v as RateFitSettings["rate_field"] })}
                        >
                            <SelectTrigger id="rf-field" className="w-full">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="specific_rate">Specific rate</SelectItem>
                                <SelectItem value="rate">Volumetric rate</SelectItem>
                            </SelectContent>
                        </Select>
                    </Field>
                    <Field>
                        <FieldLabel htmlFor="rf-weight">Weighting</FieldLabel>
                        <Select
                            value={settings.weighting}
                            onValueChange={(v) => onSettings({ ...settings, weighting: v as RateWeighting })}
                        >
                            <SelectTrigger id="rf-weight" className="w-full">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="none">None (unweighted)</SelectItem>
                                <SelectItem value="stderr">By each rate's standard error</SelectItem>
                                <SelectItem value="replicate">By replicate scatter (group)</SelectItem>
                            </SelectContent>
                        </Select>
                    </Field>
                    <Field>
                        <FieldLabel htmlFor="rf-crit">Rank by</FieldLabel>
                        <Select value={criterion} onValueChange={(v) => setCriterion(v as Criterion)}>
                            <SelectTrigger id="rf-crit" className="w-full">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="aicc">AICc</SelectItem>
                                <SelectItem value="aic">AIC</SelectItem>
                                <SelectItem value="bic">BIC</SelectItem>
                            </SelectContent>
                        </Select>
                    </Field>
                    <Field>
                        <FieldLabel htmlFor="rf-starts">Starts</FieldLabel>
                        <NumberInput id="rf-starts" value={settings.n_starts} min={1} max={64} step={1} onChange={(v) => onSettings({ ...settings, n_starts: Math.max(1, Math.min(64, v ?? 8)) })} />
                    </Field>
                    <Field>
                        <FieldLabel htmlFor="rf-seed">Seed</FieldLabel>
                        <NumberInput id="rf-seed" value={settings.seed} step={1} onChange={(v) => onSettings({ ...settings, seed: Math.trunc(v ?? 0) })} />
                    </Field>
                    <Field>
                        <FieldLabel htmlFor="rf-cunit">Concentration unit</FieldLabel>
                        <Input id="rf-cunit" value={settings.concentration_unit} onChange={(e) => onSettings({ ...settings, concentration_unit: e.target.value })} />
                    </Field>
                </div>
                <div className="flex flex-wrap items-end gap-3">
                    <label className="flex items-center gap-2 text-xs">
                        <Checkbox checked={settings.include_blanks} onCheckedChange={(v) => onSettings({ ...settings, include_blanks: v === true })} />
                        Include blank rows
                    </label>
                    <Field className="sm:w-72">
                        <FieldLabel htmlFor="rf-label">Label (optional)</FieldLabel>
                        <Input id="rf-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. PPCS mechanisms" />
                    </Field>
                    <Button onClick={run} disabled={!canRun || busy}>
                        {busy ? <Spinner /> : <Play />}
                        Fit and compare
                    </Button>
                </div>
                <ErrorBox>{error}</ErrorBox>
            </Section>

            {result && (
                <>
                    <Section
                        title="Model comparison"
                        description={`Ranked by ${result.criterion.toUpperCase()}. Akaike weights are the relative likelihood of each model given the data and the candidate set.`}
                    >
                        <div className="overflow-x-auto rounded-lg border">
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead>#</TableHead>
                                        <TableHead>Model</TableHead>
                                        <TableHead className="text-right">k</TableHead>
                                        <TableHead className="text-right">n</TableHead>
                                        <TableHead className="text-right">SSR</TableHead>
                                        <TableHead className="text-right">χ²</TableHead>
                                        <TableHead className="text-right">χ²/ν</TableHead>
                                        <TableHead className="text-right">AIC</TableHead>
                                        <TableHead className="text-right">AICc</TableHead>
                                        <TableHead className="text-right">BIC</TableHead>
                                        <TableHead className="text-right">Δ</TableHead>
                                        <TableHead className="text-right">Weight</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {result.table.map((row) => (
                                        <TableRow key={row.model} {...selectableRow(row.model === selected, () => setSelected(row.model))}>
                                            <TableCell className="text-xs">{row.rank}</TableCell>
                                            <TableCell className="text-xs font-medium">
                                                {row.model}
                                                {!row.converged && <span className="text-warning ml-1">(not converged)</span>}
                                                {row.warnings > 0 && <span className="text-warning ml-1" title="See the fit's warnings">⚠ {row.warnings}</span>}
                                            </TableCell>
                                            <TableCell className="font-data text-right text-xs">{row.n_parameters}</TableCell>
                                            <TableCell className="font-data text-right text-xs">{row.n_points}</TableCell>
                                            <TableCell className="font-data text-right text-xs">{fmt(row.ssr)}</TableCell>
                                            <TableCell className="font-data text-right text-xs">{fmt(row.chi2)}</TableCell>
                                            <TableCell className="font-data text-right text-xs">{fmt(row.reduced_chi2)}</TableCell>
                                            <TableCell className="font-data text-right text-xs">{fmt(row.aic, 5)}</TableCell>
                                            <TableCell className="font-data text-right text-xs">{fmt(row.aicc, 5)}</TableCell>
                                            <TableCell className="font-data text-right text-xs">{fmt(row.bic, 5)}</TableCell>
                                            <TableCell className="font-data text-right text-xs">{fmt(row[deltaKey] ?? null, 3)}</TableCell>
                                            <TableCell className="font-data text-right text-xs font-semibold">{fmt(row.akaike_weight, 3)}</TableCell>
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        </div>
                        <MessageList tone="warning" title="Models that could not be fitted" items={(result.failures as { model: string; error: string }[]).map((f) => `${f.model}: ${f.error}`)} />
                        <MessageList tone="note" items={result.notes} />
                    </Section>

                    {sortedFits.map((fit) => (
                        <Section
                            key={fit.model.name}
                            className={cn(fit.model.name !== selected && "hidden")}
                            title={fit.model.name}
                            description={<span className="font-data">v = {fit.model.expression}</span>}
                            actions={
                                <>
                                    <StatusChip ok={fit.converged}>{fit.converged ? "Converged" : "Did not converge"}</StatusChip>
                                    <Button size="sm" variant="outline" onClick={() => onProfile(specFor(fit), fit)}>
                                        <Crosshair />
                                        Profile parameters
                                    </Button>
                                </>
                            }
                        >
                            <MessageList tone="warning" items={fit.warnings} />
                            <div className="grid gap-4 @5xl/main:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                                <div className="flex flex-col gap-3">
                                    <ParameterTable fit={fit} />
                                    <p className="text-subtle-foreground text-xs">
                                        R² {fmt(fit.r_squared)} · weighting {fit.weighting} · {fit.n_points} rows. Wald intervals assume a
                                        locally linear model; profile likelihood gives honest ones.
                                    </p>
                                    <MessageList tone="note" items={fit.notes} />
                                </div>
                                <ObservedPredicted fit={fit} />
                            </div>
                        </Section>
                    ))}
                </>
            )}
        </div>
    );
}
