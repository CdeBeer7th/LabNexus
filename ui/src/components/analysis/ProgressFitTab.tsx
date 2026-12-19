// src/components/analysis/ProgressFitTab.tsx
// The progress-curve (ODE) fit of the document, with the case-study options:
// fit a subset of measurements (one operator's series, a fold) and weight by
// replicate scatter. The same fit is on the canvas ("Fit parameters"); here it
// sits next to the other analyses and is always stored.

import { useState } from "react";
import { Play, Save } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { EnzymeMLApiError } from "@/utils/enzymeml-api";
import { fitEnzymeMLDocument, type FitRequest, type FitResponse } from "@/utils/kinetics-api";

import { ErrorBox, MessageList, NumberInput, Section, Stat, StatusChip, SubsetPicker, errorMessage, fmt, type AnalysisDocument } from "./shared";

export default function ProgressFitTab({ ctx }: { ctx: AnalysisDocument }) {
    const { fileId, doc, canWrite } = ctx;
    const [subset, setSubset] = useState<{ measurementIds: string[]; groupIds: string[] }>({ measurementIds: [], groupIds: [] });
    const [weighting, setWeighting] = useState<NonNullable<FitRequest["weighting"]>>("none");
    const [nStarts, setNStarts] = useState<number | null>(6);
    const [seed, setSeed] = useState<number | null>(0);
    const [label, setLabel] = useState("");
    const [busy, setBusy] = useState<"fit" | "write" | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [result, setResult] = useState<FitResponse | null>(null);
    const [fittedAt, setFittedAt] = useState<{ revision: number; request: FitRequest } | null>(null);

    const request = (): FitRequest => ({
        n_starts: nStarts ?? 6,
        seed: seed ?? 0,
        weighting,
        measurement_ids: subset.measurementIds.length ? subset.measurementIds : null,
        group_ids: subset.groupIds.length ? subset.groupIds : null,
        include_report: false,
    });

    const run = async () => {
        setBusy("fit");
        setError(null);
        try {
            const revision = await ctx.currentRevision();
            const req = request();
            const response = await fitEnzymeMLDocument(fileId, { ...req, store: true, label: label.trim() || null });
            setResult(response);
            setFittedAt({ revision, request: req });
            ctx.analysisStored();
        } catch (err) {
            setError(errorMessage(err, "The fit failed."));
        } finally {
            setBusy(null);
        }
    };

    const write = async () => {
        if (!fittedAt) return;
        setBusy("write");
        try {
            const response = await fitEnzymeMLDocument(fileId, { ...fittedAt.request, persist: true, expected_revision: fittedAt.revision });
            setResult((prev) => (prev ? { ...prev, persisted: response.persisted } : prev));
            await ctx.reload();
            toast.success("Estimates written to the document's parameters.", { description: "Undo from the document history on the canvas." });
        } catch (err) {
            if (err instanceof EnzymeMLApiError && err.isConflict) {
                setFittedAt(null);
                toast.error("The document changed since this fit was run. Run it again before writing.");
            } else {
                toast.error(errorMessage(err, "Could not write the estimates."));
            }
        } finally {
            setBusy(null);
        }
    };

    const fit = result?.fit;

    return (
        <div className="flex flex-col gap-4">
            <Section
                title="Progress-curve fit"
                description="Fits the document's reactions to the concentration time courses directly: no window to choose. Every selected measurement shares one parameter set."
            >
                <div className="grid gap-3 @4xl/main:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                    <Field>
                        <FieldLabel>Measurements</FieldLabel>
                        <SubsetPicker doc={doc} measurementIds={subset.measurementIds} groupIds={subset.groupIds} onChange={setSubset} />
                    </Field>
                    <div className="grid grid-cols-2 gap-3">
                        <Field className="col-span-2">
                            <FieldLabel htmlFor="pfit-weight">Weighting</FieldLabel>
                            <Select value={weighting} onValueChange={(v) => setWeighting(v as typeof weighting)}>
                                <SelectTrigger id="pfit-weight" className="w-full">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="none">None</SelectItem>
                                    <SelectItem value="series_range">By series range</SelectItem>
                                    <SelectItem value="replicate">By replicate scatter (group)</SelectItem>
                                </SelectContent>
                            </Select>
                            <FieldDescription>Replicate weighting needs replicate groups (apply a plate design first).</FieldDescription>
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="pfit-starts">Starts</FieldLabel>
                            <NumberInput id="pfit-starts" value={nStarts} onChange={setNStarts} min={1} max={64} step={1} />
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="pfit-seed">Seed</FieldLabel>
                            <NumberInput id="pfit-seed" value={seed} onChange={setSeed} step={1} />
                        </Field>
                    </div>
                </div>
                <div className="flex flex-wrap items-end gap-3">
                    <Field className="sm:w-72">
                        <FieldLabel htmlFor="pfit-label">Label (optional)</FieldLabel>
                        <Input id="pfit-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Track L, ping-pong" />
                    </Field>
                    <Button onClick={run} disabled={busy !== null}>
                        {busy === "fit" ? <Spinner /> : <Play />}
                        {busy === "fit" ? "Fitting…" : "Run fit"}
                    </Button>
                    {fit && canWrite && (
                        <Button variant="outline" onClick={write} disabled={busy !== null || !fittedAt || !!result?.persisted}>
                            {busy === "write" ? <Spinner /> : <Save />}
                            {result?.persisted ? "Written" : "Write estimates"}
                        </Button>
                    )}
                </div>
                <ErrorBox>{error}</ErrorBox>
            </Section>

            {fit && (
                <Section
                    title="Result"
                    actions={<StatusChip ok={fit.converged}>{fit.converged ? "Converged" : "Did not converge"}</StatusChip>}
                    description={`${fit.measurement_ids?.length ?? fit.per_measurement.length} measurements · ${fit.n_points} points · concentration ${fit.concentration_unit}, time ${fit.time_unit}`}
                >
                    <MessageList tone="warning" items={fit.warnings} />
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
                        <Stat label="SSR" value={fmt(fit.ssr)} />
                        <Stat label="χ²" value={fmt(fit.chi2 ?? null)} hint={`Weighting: ${fit.weighting ?? "none"}`} />
                        <Stat label="Reduced χ²" value={fmt(fit.reduced_chi2 ?? null)} />
                        <Stat label="AIC" value={fmt(fit.aic)} />
                        <Stat label="AICc" value={fmt(fit.aicc ?? null)} />
                        <Stat label="BIC" value={fmt(fit.bic)} />
                        <Stat label="RMSE" value={fmt(fit.rmse)} />
                    </div>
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
                                        <TableCell className="font-data text-right text-xs">{fmt(p.stderr)}</TableCell>
                                        <TableCell className={cn("font-data text-right text-xs", (p.relative_stderr ?? 0) > 0.5 && "text-warning font-semibold")}>
                                            {p.relative_stderr == null ? "—" : `${(p.relative_stderr * 100).toFixed(1)}%`}
                                        </TableCell>
                                        <TableCell className="font-data text-xs whitespace-nowrap">{p.ci_lower == null ? "—" : `${fmt(p.ci_lower)} – ${fmt(p.ci_upper)}`}</TableCell>
                                        <TableCell className="text-xs">
                                            {p.at_bound && <span className="bg-warning-wash text-warning rounded px-1.5 py-0.5 font-semibold">at {p.at_bound} bound</span>}
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </div>
                    <MessageList tone="note" items={fit.notes} />
                </Section>
            )}
        </div>
    );
}
