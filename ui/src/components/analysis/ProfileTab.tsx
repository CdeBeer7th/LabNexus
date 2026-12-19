// src/components/analysis/ProfileTab.tsx
// Profile likelihood: each parameter is fixed on a grid and the others are
// re-optimised. The χ² threshold gives a confidence interval that does not
// assume a linear model, and the shape classifies each parameter as
// identifiable, practically non-identifiable or structurally non-identifiable.

import { useMemo, useState } from "react";
import { Crosshair } from "lucide-react";
import { CartesianGrid, Line, LineChart, ReferenceArea, ReferenceLine, XAxis, YAxis } from "recharts";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
    profileProgressFit,
    profileRateLaw,
    type ParameterProfile,
    type ProfileOptions,
    type ProfileResponse,
    type RateModelSpec,
} from "@/utils/analysis-api";

import type { RateFitSettings } from "./RateLawTab";
import type { RateSource } from "./RateSource";
import {
    ErrorBox,
    MessageList,
    NumberInput,
    Section,
    SERIES_COLORS,
    SubsetPicker,
    VerdictBadge,
    errorMessage,
    fmt,
    type AnalysisDocument,
} from "./shared";

export interface ProfileTarget {
    model: RateModelSpec;
    symbols: string[];
}

function ProfileChart({ profile }: { profile: ParameterProfile }) {
    const points = profile.points
        .filter((p) => Number.isFinite(p.ratio))
        .map((p) => ({ value: p.value, ratio: p.ratio }))
        .sort((a, b) => a.value - b.value);
    const positive = points.length > 0 && points.every((p) => p.value > 0);
    const span = positive ? points[points.length - 1].value / points[0].value : 0;
    const log = positive && span > 30;
    const absolute = profile.threshold_mode === "absolute";
    const threshold = absolute ? profile.threshold_delta_chi2 : profile.threshold_ratio;
    const data = absolute ? profile.points.map((p) => ({ value: p.value, ratio: p.chi2 - profile.chi2_0 })).sort((a, b) => a.value - b.value) : points;
    const ymax = Math.max(threshold * 1.6, ...data.map((p) => p.ratio).filter((v) => v < threshold * 4));
    return (
        <ChartContainer config={{ ratio: { label: absolute ? "Δχ²" : "χ²/χ²₀", color: SERIES_COLORS[0] } }} className="aspect-[16/10] w-full">
            <LineChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 16 }}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis
                    dataKey="value"
                    type="number"
                    scale={log ? "log" : "linear"}
                    domain={["dataMin", "dataMax"]}
                    tickFormatter={(v) => fmt(v, 2)}
                    label={{ value: profile.symbol, position: "insideBottom", offset: -8, fontSize: 11 }}
                    allowDataOverflow
                />
                <YAxis type="number" domain={[absolute ? 0 : 1, ymax]} tickFormatter={(v) => fmt(v, 3)} width={52} allowDataOverflow />
                {profile.ci_lower !== null && profile.ci_upper !== null && (
                    <ReferenceArea x1={profile.ci_lower} x2={profile.ci_upper} fill={SERIES_COLORS[2]} fillOpacity={0.1} />
                )}
                <ReferenceLine y={threshold} stroke={SERIES_COLORS[5]} strokeDasharray="5 4" />
                <ReferenceLine x={profile.estimate} stroke="currentColor" strokeOpacity={0.4} />
                <ChartTooltip formatter={(v) => fmt(Number(v))} labelFormatter={(v) => `${profile.symbol} = ${fmt(Number(v))}`} />
                <Line dataKey="ratio" stroke="var(--color-ratio)" strokeWidth={2} dot={{ r: 2 }} isAnimationActive={false} />
            </LineChart>
        </ChartContainer>
    );
}

export default function ProfileTab({
    ctx,
    target,
    source,
    sourcePicker,
    settings,
}: {
    ctx: AnalysisDocument;
    target: ProfileTarget | null;
    source: RateSource | null;
    sourcePicker: React.ReactNode;
    settings: RateFitSettings;
}) {
    const { fileId, doc } = ctx;
    const [kind, setKind] = useState<"rate" | "progress">(target ? "rate" : "rate");
    const [symbols, setSymbols] = useState<string[]>(target?.symbols ?? []);
    const [nPoints, setNPoints] = useState<number | null>(31);
    const [spanDecades, setSpanDecades] = useState<number | null>(1.5);
    const [level, setLevel] = useState<number | null>(0.95);
    const [thresholdMode, setThresholdMode] = useState<ProfileOptions["threshold_mode"]>("likelihood_ratio");
    const [subset, setSubset] = useState<{ measurementIds: string[]; groupIds: string[] }>({ measurementIds: [], groupIds: [] });
    const [odeWeighting, setOdeWeighting] = useState<"none" | "series_range" | "replicate">("none");
    const [odeStarts, setOdeStarts] = useState<number | null>(4);
    const [label, setLabel] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [result, setResult] = useState<ProfileResponse | null>(null);

    // A new model sent from the rate-law tab resets the parameter choice.
    const targetKey = target ? JSON.stringify(target.model) : "";
    const [seenTarget, setSeenTarget] = useState(targetKey);
    if (targetKey !== seenTarget) {
        setSeenTarget(targetKey);
        setSymbols(target?.symbols ?? []);
        setKind("rate");
        setResult(null);
    }

    const odeParameters = useMemo(
        () => (Array.isArray(doc.parameters) ? doc.parameters : []).map((p: any) => String(p.symbol ?? p.id)).filter(Boolean),
        [doc.parameters],
    );
    const available = kind === "rate" ? (target?.symbols ?? []) : odeParameters;

    const options = (): ProfileOptions => ({
        symbols: symbols.length ? symbols : null,
        n_points: nPoints ?? 31,
        span_decades: spanDecades ?? 1.5,
        level: level ?? 0.95,
        threshold_mode: thresholdMode,
    });

    const run = async () => {
        setBusy(true);
        setError(null);
        try {
            const response =
                kind === "rate"
                    ? await profileRateLaw(fileId, {
                          model: target!.model,
                          rates_analysis_id: source?.rates_analysis_id ?? null,
                          rows: source?.rows ?? null,
                          ...settings,
                          ...options(),
                          store: true,
                          label: source?.handMade ? `${label.trim() || target!.model.name} (hand-made table)` : label.trim() || target!.model.name || null,
                      })
                    : await profileProgressFit(fileId, {
                          ...options(),
                          n_starts: odeStarts ?? 4,
                          weighting: odeWeighting,
                          measurement_ids: subset.measurementIds.length ? subset.measurementIds : null,
                          group_ids: subset.groupIds.length ? subset.groupIds : null,
                          store: true,
                          label: label.trim() || "Progress-curve profile",
                      });
            setResult(response);
            ctx.analysisStored();
            toast.success(`Profiled ${response.profiles.length} parameter${response.profiles.length === 1 ? "" : "s"}; stored.`);
        } catch (err) {
            setError(errorMessage(err, "The profile could not be computed."));
        } finally {
            setBusy(false);
        }
    };

    const canRun = kind === "rate" ? !!target && !!source : odeParameters.length > 0;

    return (
        <div className="flex flex-col gap-4">
            <Section title="What to profile">
                <div className="flex flex-wrap gap-2">
                    {(["rate", "progress"] as const).map((k) => (
                        <Button key={k} size="sm" variant={kind === k ? "default" : "outline"} onClick={() => { setKind(k); setSymbols([]); setResult(null); }}>
                            {k === "rate" ? "A rate law fitted to a rate table" : "The progress-curve (ODE) fit of this document"}
                        </Button>
                    ))}
                </div>
                {kind === "rate" ? (
                    target ? (
                        <p className="text-xs">
                            Model <span className="font-semibold">{target.model.name}</span>:{" "}
                            <span className="font-data">{target.model.expression}</span>
                        </p>
                    ) : (
                        <p className="text-subtle-foreground text-xs">
                            Fit the candidates in the Rate laws tab, then choose “Profile parameters” on a model.
                        </p>
                    )
                ) : (
                    <div className="grid gap-3 @4xl/main:grid-cols-3">
                        <Field>
                            <FieldLabel>Measurements</FieldLabel>
                            <SubsetPicker doc={doc} measurementIds={subset.measurementIds} groupIds={subset.groupIds} onChange={setSubset} />
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="pf-weight">Weighting</FieldLabel>
                            <Select
                                value={odeWeighting}
                                onValueChange={(v) => setOdeWeighting(v as typeof odeWeighting)}
                            >
                                <SelectTrigger id="pf-weight" className="w-full">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="none">None</SelectItem>
                                    <SelectItem value="series_range">By series range</SelectItem>
                                    <SelectItem value="replicate">By replicate scatter (group)</SelectItem>
                                </SelectContent>
                            </Select>
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="pf-starts">Optimiser starts</FieldLabel>
                            <NumberInput id="pf-starts" value={odeStarts} onChange={setOdeStarts} min={1} max={64} step={1} />
                            <FieldDescription>Each grid point re-integrates the model: this is slow for large documents.</FieldDescription>
                        </Field>
                    </div>
                )}
            </Section>

            {kind === "rate" && sourcePicker}

            <Section title="Scan">
                {available.length > 0 && (
                    <div className="flex flex-wrap gap-x-4 gap-y-1">
                        <span className="text-subtle-foreground text-xs">Parameters (none ticked: all):</span>
                        {available.map((s) => (
                            <label key={s} className="flex items-center gap-1.5 text-xs">
                                <Checkbox checked={symbols.includes(s)} onCheckedChange={() => setSymbols(symbols.includes(s) ? symbols.filter((x) => x !== s) : [...symbols, s])} />
                                <span className="font-data">{s}</span>
                            </label>
                        ))}
                    </div>
                )}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <Field>
                        <FieldLabel htmlFor="pf-n">Grid points</FieldLabel>
                        <NumberInput id="pf-n" value={nPoints} onChange={setNPoints} min={5} max={201} step={1} />
                    </Field>
                    <Field>
                        <FieldLabel htmlFor="pf-span">Span (decades)</FieldLabel>
                        <NumberInput id="pf-span" value={spanDecades} onChange={setSpanDecades} min={0.1} max={6} />
                    </Field>
                    <Field>
                        <FieldLabel htmlFor="pf-level">Confidence level</FieldLabel>
                        <NumberInput id="pf-level" value={level} onChange={setLevel} min={0.5} max={0.999} step={0.01} />
                    </Field>
                    <Field>
                        <FieldLabel htmlFor="pf-mode">Threshold</FieldLabel>
                        <Select
                            value={thresholdMode}
                            onValueChange={(v) => setThresholdMode(v as ProfileOptions["threshold_mode"])}
                        >
                            <SelectTrigger id="pf-mode" className="w-full">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="likelihood_ratio">χ²/χ²₀ ≤ exp(q/n)</SelectItem>
                                <SelectItem value="absolute">Δχ² ≤ q</SelectItem>
                            </SelectContent>
                        </Select>
                    </Field>
                </div>
                <div className="flex flex-wrap items-end gap-3">
                    <Field className="sm:w-72">
                        <FieldLabel htmlFor="pf-label">Label (optional)</FieldLabel>
                        <Input id="pf-label" value={label} onChange={(e) => setLabel(e.target.value)} />
                    </Field>
                    <Button onClick={run} disabled={!canRun || busy}>
                        {busy ? <Spinner /> : <Crosshair />}
                        {busy ? "Profiling…" : "Profile"}
                    </Button>
                </div>
                <ErrorBox>{error}</ErrorBox>
            </Section>

            {result && (
                <>
                    <Section title="Identifiability" description="Profile-likelihood intervals; “open” means the profile never crossed the threshold on that side within the scan.">
                        <div className="overflow-x-auto rounded-lg border">
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead>Parameter</TableHead>
                                        <TableHead className="text-right">Estimate</TableHead>
                                        <TableHead>{Math.round((level ?? 0.95) * 100)}% profile CI</TableHead>
                                        <TableHead>Verdict</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {result.profiles.map((p) => (
                                        <TableRow key={p.symbol}>
                                            <TableCell className="font-data text-xs">{p.symbol}</TableCell>
                                            <TableCell className="font-data text-right text-xs font-semibold">{fmt(p.estimate)}</TableCell>
                                            <TableCell className="font-data text-xs whitespace-nowrap">
                                                {p.ci_lower === null ? "open" : fmt(p.ci_lower)} – {p.ci_upper === null ? "open" : fmt(p.ci_upper)}
                                            </TableCell>
                                            <TableCell><VerdictBadge verdict={p.verdict} /></TableCell>
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        </div>
                    </Section>
                    <div className="grid gap-4 @4xl/main:grid-cols-2 @7xl/main:grid-cols-3">
                        {result.profiles.map((p) => (
                            <Section key={p.symbol} title={<span className="font-data">{p.symbol}</span>} actions={<VerdictBadge verdict={p.verdict} />}>
                                <ProfileChart profile={p} />
                                <MessageList tone="note" items={p.notes} />
                            </Section>
                        ))}
                    </div>
                </>
            )}
        </div>
    );
}
