// src/components/modals/KineticFitModal.tsx
// Global kinetic parameter estimation for the open EnzymeML v2 document,
// backed by POST /api/files/enzymeml/{id}/fit (labnexus_server/kinetics).
//
// The server fits every measurement at once against one shared parameter
// vector, so the modal reads the *stored* document: pending local edits are
// flushed first. "Write estimates" re-runs the same deterministic fit (same
// seed and starts) with `persist`, pinned to the revision the preview was
// computed from — if a collaborator changed the document in between, the
// server answers 409 and nothing is written.
//
// Only `value` and `stderr` are written; initial values and bounds stay as
// curated so a refit starts from the same place. Each parameter becomes its
// own entry in the document history, so the write is undoable there.

import { useCallback, useMemo, useState } from "react";
import {
    CircleCheck,
    CircleX,
    ClipboardCopy,
    Info,
    Play,
    Save,
    Sigma,
    TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";

import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogFooterNote,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { useOmexData, useOmexShell } from "@/contexts/OmexContext";
import { EnzymeMLApiError, fetchDocument, fetchRevision } from "@/utils/enzymeml-api";
import { fitEnzymeMLDocument, type FitResponse } from "@/utils/kinetics-api";
import { formatNumber } from "@/lib/number-format";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SubsetPicker } from "@/components/analysis/shared";
import { cn } from "@/lib/utils";

interface KineticFitModalProps {
    isOpen: boolean;
    modalid?: string;
    closeModal: () => void;
}

type AnyRecord = Record<string, any>;

/** Shared chart/table formatter: significant figures, scientific outside 10⁻³–10⁵. */
function fmt(value: number | null | undefined, digits = 4): string {
    return formatNumber(value, { sig: digits });
}

function StatusChip({ ok, children }: { ok: boolean; children: React.ReactNode }) {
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

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
    return (
        <div className="bg-raised flex min-w-0 flex-col gap-0.5 rounded-lg border px-3 py-2" title={hint}>
            <span className="text-subtle-foreground text-[11px] font-semibold uppercase tracking-wide">{label}</span>
            <span className="font-data truncate text-sm">{value}</span>
        </div>
    );
}

/** What the engine will need, checked locally so the user sees gaps before a round trip. */
function preflight(doc: AnyRecord) {
    const measurements = Array.isArray(doc.measurements) ? doc.measurements : [];
    const parameters = Array.isArray(doc.parameters) ? doc.parameters : [];
    const reactions = Array.isArray(doc.reactions) ? doc.reactions : [];
    const equations = Array.isArray(doc.equations) ? doc.equations : [];
    const rateLaws = reactions.filter((r: AnyRecord) => r?.kinetic_law?.equation).length;
    const odes = equations.filter((e: AnyRecord) => e?.equation_type === "ode").length;
    const fittableTypes = new Set(["concentration", "amount", "conversion", "turnover"]);
    let fittableSeries = 0;
    let opticalSeries = 0;
    for (const m of measurements) {
        for (const sd of m?.species_data ?? []) {
            if (!Array.isArray(sd?.data) || sd.data.length === 0) continue;
            if (fittableTypes.has(sd.data_type)) fittableSeries += 1;
            else opticalSeries += 1;
        }
    }
    return {
        measurements: measurements.length,
        parameters: parameters.length,
        rateLaws,
        odes,
        fittableSeries,
        opticalSeries,
    };
}

export default function KineticFitModal({
    isOpen,
    modalid = "kinetic-fit-modal",
    closeModal,
}: KineticFitModalProps) {
    const { selectedOmexId, sourceVersion } = useOmexShell();
    const { omexData, accessLevel, waitForPendingSave, adoptRestoredDocument } = useOmexData();

    const [nStarts, setNStarts] = useState(6);
    const [seed, setSeed] = useState(0);
    const [weighting, setWeighting] = useState<"none" | "series_range" | "replicate">("none");
    const [subset, setSubset] = useState<{ measurementIds: string[]; groupIds: string[] }>({ measurementIds: [], groupIds: [] });
    const [store, setStore] = useState(true);
    const [running, setRunning] = useState(false);
    const [persisting, setPersisting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [result, setResult] = useState<FitResponse | null>(null);
    // Options and revision the preview was computed with; the write replays exactly these.
    const [fittedWith, setFittedWith] = useState<{
        nStarts: number;
        seed: number;
        revision: number;
        weighting: "none" | "series_range" | "replicate";
        measurementIds: string[];
        groupIds: string[];
    } | null>(null);

    const doc = useMemo(() => (omexData ?? {}) as AnyRecord, [omexData]);
    const checks = useMemo(() => preflight(doc), [doc]);
    const isV2 = sourceVersion === "v2";
    const canWrite = accessLevel !== "view";

    const blocker = !selectedOmexId
        ? "Open a document first."
        : !isV2
          ? "Kinetic fitting needs an EnzymeML v2 document — convert this v1 document first."
          : checks.measurements === 0
            ? "The document has no measurements to fit."
            : null;
    // Advisory only: the server is the authority and explains its own refusals,
    // so a local heuristic must not lock the user out of a fit it would accept.
    const advisory =
        checks.rateLaws + checks.odes === 0
            ? "No reaction carries a kinetic law and no ODE equation is defined — the engine will have nothing to integrate."
            : checks.fittableSeries === 0
              ? "No series is a concentration, amount, conversion or turnover. Optical signal needs a calibration first (Measurements → Convert whole plate)."
              : null;

    const currentParams = useMemo(() => {
        const out = new Map<string, AnyRecord>();
        for (const p of (Array.isArray(doc.parameters) ? doc.parameters : []) as AnyRecord[]) {
            out.set(String(p.symbol ?? p.id), p);
        }
        return out;
    }, [doc.parameters]);

    const runFit = useCallback(async () => {
        if (!selectedOmexId) return;
        setRunning(true);
        setError(null);
        setResult(null);
        try {
            if (!(await waitForPendingSave())) {
                throw new Error("Your latest edits are still saving — try again in a moment.");
            }
            const { revision } = await fetchRevision(selectedOmexId);
            const response = await fitEnzymeMLDocument(selectedOmexId, {
                n_starts: nStarts,
                seed,
                weighting,
                measurement_ids: subset.measurementIds.length ? subset.measurementIds : null,
                group_ids: subset.groupIds.length ? subset.groupIds : null,
                store,
            });
            setResult(response);
            setFittedWith({ nStarts, seed, revision, weighting, ...subset });
        } catch (err) {
            setError(err instanceof Error ? err.message : "Kinetic fit failed.");
        } finally {
            setRunning(false);
        }
    }, [selectedOmexId, nStarts, seed, weighting, subset, store, waitForPendingSave]);

    const writeEstimates = useCallback(async () => {
        if (!selectedOmexId || !fittedWith) return;
        setPersisting(true);
        try {
            const response = await fitEnzymeMLDocument(selectedOmexId, {
                n_starts: fittedWith.nStarts,
                seed: fittedWith.seed,
                weighting: fittedWith.weighting,
                measurement_ids: fittedWith.measurementIds.length ? fittedWith.measurementIds : null,
                group_ids: fittedWith.groupIds.length ? fittedWith.groupIds : null,
                persist: true,
                expected_revision: fittedWith.revision,
                include_report: false,
            });
            const fresh = await fetchDocument(selectedOmexId);
            adoptRestoredDocument(fresh.document, fresh.revision);
            setFittedWith({ ...fittedWith, revision: fresh.revision });
            setResult((prev) => (prev ? { ...prev, persisted: response.persisted } : prev));
            toast.success(
                `Wrote ${response.fit.parameters.length} fitted parameter${response.fit.parameters.length === 1 ? "" : "s"} to the document.`,
                { description: "Each change is in the document history and can be undone there." },
            );
        } catch (err) {
            if (err instanceof EnzymeMLApiError && err.isConflict) {
                toast.error("The document changed since this fit was run.", {
                    description: "Run the fit again to write estimates for the current version.",
                });
                setFittedWith(null);
            } else {
                toast.error(err instanceof Error ? err.message : "Could not write the estimates.");
            }
        } finally {
            setPersisting(false);
        }
    }, [selectedOmexId, fittedWith, adoptRestoredDocument]);

    const copyReport = useCallback(async () => {
        if (!result?.report_markdown) return;
        try {
            await navigator.clipboard.writeText(result.report_markdown);
            toast.success("Fit report copied as Markdown.");
        } catch {
            toast.error("Clipboard is unavailable in this browser.");
        }
    }, [result]);

    const fit = result?.fit;
    const worstMeasurements = useMemo(
        () => [...(fit?.per_measurement ?? [])].sort((a, b) => (b.rmse ?? 0) - (a.rmse ?? 0)),
        [fit],
    );
    const busy = running || persisting;

    const footerNote = !result
        ? blocker
        : result.persisted
          ? null
          : !canWrite
            ? "View-only access: estimates cannot be written."
            : !fit?.converged
              ? "The optimiser did not converge — review before writing."
              : null;

    return (
        <Dialog open={isOpen} onOpenChange={(open) => { if (!open && !busy) closeModal(); }}>
            <DialogContent size="lg" id={modalid}>
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <Sigma className="size-4" />
                        Fit kinetic parameters
                    </DialogTitle>
                    <DialogDescription>
                        Fits the document's parameters to every measurement at once. Each measurement contributes
                        its own initial conditions and all of them share one parameter set, which is what
                        identifies constants such as k<sub>cat</sub> and K<sub>M</sub> across substrate loadings.
                    </DialogDescription>
                </DialogHeader>

                <DialogBody>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        <Stat label="Measurements" value={String(checks.measurements)} />
                        <Stat label="Fittable series" value={String(checks.fittableSeries)} hint={checks.opticalSeries ? `${checks.opticalSeries} optical series are excluded until calibrated` : undefined} />
                        <Stat label="Rate laws / ODEs" value={`${checks.rateLaws} / ${checks.odes}`} />
                        <Stat label="Parameters" value={String(checks.parameters)} />
                    </div>

                    {isV2 && advisory && !result && (
                        <p className="text-warning flex items-start gap-2 text-xs">
                            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                            {advisory}
                        </p>
                    )}

                    {checks.opticalSeries > 0 && isV2 && (
                        <p className="text-subtle-foreground flex items-start gap-2 text-xs">
                            <Info className="mt-0.5 size-3.5 shrink-0" />
                            {checks.opticalSeries} absorbance/fluorescence series will be left out: the engine does not
                            invent an extinction coefficient.
                        </p>
                    )}

                    <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                        <Field>
                            <FieldLabel htmlFor="fit-starts">Optimiser starts</FieldLabel>
                            <Input
                                id="fit-starts"
                                type="number"
                                min={1}
                                max={64}
                                value={nStarts}
                                onChange={(e) => setNStarts(Math.min(64, Math.max(1, Number(e.target.value) || 1)))}
                                disabled={busy}
                            />
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="fit-seed">Seed</FieldLabel>
                            <Input
                                id="fit-seed"
                                type="number"
                                value={seed}
                                onChange={(e) => setSeed(Math.trunc(Number(e.target.value) || 0))}
                                disabled={busy}
                            />
                        </Field>
                        <Button type="button" onClick={runFit} disabled={busy || !!blocker}>
                            {running ? <Spinner /> : <Play />}
                            {running ? "Fitting…" : result ? "Run again" : "Run fit"}
                        </Button>
                    </div>
                    <FieldDescription className="-mt-2">
                        Progress-curve fits are multi-modal; a single start can stop far from the optimum. The same
                        seed and starts reproduce the same result.
                    </FieldDescription>

                    <div className="grid gap-3 sm:grid-cols-[1fr_14rem]">
                        <Field>
                            <FieldLabel>Measurements</FieldLabel>
                            <SubsetPicker
                                doc={doc}
                                measurementIds={subset.measurementIds}
                                groupIds={subset.groupIds}
                                onChange={setSubset}
                                disabled={busy}
                            />
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="fit-weighting">Weighting</FieldLabel>
                            <Select
                                value={weighting}
                                onValueChange={(v) => setWeighting(v as typeof weighting)}
                                disabled={busy}
                            >
                                <SelectTrigger id="fit-weighting" className="w-full">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="none">None</SelectItem>
                                    <SelectItem value="series_range">By series range</SelectItem>
                                    <SelectItem value="replicate">By replicate scatter (group)</SelectItem>
                                </SelectContent>
                            </Select>
                            <label className="mt-2 flex items-center gap-2 text-xs">
                                <Checkbox checked={store} onCheckedChange={(v) => setStore(v === true)} disabled={busy} />
                                Keep this fit in the stored analyses
                            </label>
                        </Field>
                    </div>

                    {error && (
                        <div role="alert" className="bg-danger-wash ring-state text-danger flex items-start gap-2 rounded-lg px-3 py-2.5 text-[13px]">
                            <CircleX className="mt-0.5 size-4 shrink-0" />
                            <span>{error}</span>
                        </div>
                    )}

                    {fit && (
                        <div className="flex flex-col gap-4">
                            <div className="flex flex-wrap items-center gap-2">
                                <StatusChip ok={fit.converged}>{fit.converged ? "Converged" : "Did not converge"}</StatusChip>
                                {result?.persisted && <StatusChip ok>Written to document</StatusChip>}
                                <span className="text-subtle-foreground text-xs">
                                    {fit.n_parameters} parameter{fit.n_parameters === 1 ? "" : "s"} · {fit.n_points} points ·{" "}
                                    {fit.per_measurement.length} measurement{fit.per_measurement.length === 1 ? "" : "s"} ·{" "}
                                    {fit.n_function_evaluations} evaluations
                                </span>
                            </div>
                            <p className="text-subtle-foreground text-xs">
                                Scales: concentration <span className="font-data">{fit.concentration_unit}</span>, time{" "}
                                <span className="font-data">{fit.time_unit}</span>. Estimates are reported on these scales.
                                <span className="block">Optimiser: {fit.message}</span>
                            </p>

                            {fit.warnings.length > 0 && (
                                <ul className="bg-warning-wash ring-state flex flex-col gap-1.5 rounded-lg px-3 py-2.5 text-[13px]">
                                    {fit.warnings.map((w) => (
                                        <li key={w} className="flex items-start gap-2">
                                            <TriangleAlert className="text-warning mt-0.5 size-3.5 shrink-0" />
                                            <span>{w}</span>
                                        </li>
                                    ))}
                                </ul>
                            )}

                            <section className="flex flex-col gap-2">
                                <h3 className="text-[13px] font-semibold">Parameter estimates</h3>
                                <div className="overflow-x-auto rounded-lg border">
                                    <Table>
                                        <TableHeader>
                                            <TableRow>
                                                <TableHead>Parameter</TableHead>
                                                <TableHead className="text-right">Estimate</TableHead>
                                                <TableHead className="text-right">Std. error</TableHead>
                                                <TableHead className="text-right">Rel.</TableHead>
                                                <TableHead>95% CI</TableHead>
                                                <TableHead className="text-right">In document</TableHead>
                                                <TableHead>Flags</TableHead>
                                            </TableRow>
                                        </TableHeader>
                                        <TableBody>
                                            {fit.parameters.map((p) => {
                                                const stored = currentParams.get(p.symbol);
                                                const rel = p.relative_stderr;
                                                return (
                                                    <TableRow key={p.symbol}>
                                                        <TableCell className="font-data text-xs">
                                                            {p.symbol}
                                                            {p.unit && <span className="text-subtle-foreground block">{p.unit}</span>}
                                                        </TableCell>
                                                        <TableCell className="font-data text-right text-xs font-semibold">{fmt(p.value)}</TableCell>
                                                        <TableCell className="font-data text-right text-xs">{fmt(p.stderr)}</TableCell>
                                                        <TableCell
                                                            className={cn(
                                                                "font-data text-right text-xs",
                                                                rel !== null && rel > 0.5 && "text-warning font-semibold",
                                                            )}
                                                            title={rel !== null && rel > 0.5 ? "Poorly determined: the standard error exceeds half the estimate" : undefined}
                                                        >
                                                            {rel === null ? "—" : `${(rel * 100).toFixed(1)}%`}
                                                        </TableCell>
                                                        <TableCell className="font-data text-xs whitespace-nowrap">
                                                            {p.ci_lower === null ? "—" : `${fmt(p.ci_lower)} – ${fmt(p.ci_upper)}`}
                                                        </TableCell>
                                                        <TableCell className="font-data text-subtle-foreground text-right text-xs">
                                                            {fmt(stored?.value ?? null)}
                                                        </TableCell>
                                                        <TableCell className="text-xs">
                                                            <span className="flex flex-wrap gap-1">
                                                                {p.log_fitted && (
                                                                    <span className="bg-muted rounded px-1.5 py-0.5" title="Fitted in log space; the interval is transformed, not symmetrised">
                                                                        log
                                                                    </span>
                                                                )}
                                                                {p.at_bound && (
                                                                    <span className="bg-warning-wash text-warning rounded px-1.5 py-0.5 font-semibold" title="Converged onto a bound: the estimate is set by the bound, not by the data">
                                                                        at {p.at_bound} bound
                                                                    </span>
                                                                )}
                                                            </span>
                                                        </TableCell>
                                                    </TableRow>
                                                );
                                            })}
                                        </TableBody>
                                    </Table>
                                </div>
                            </section>

                            <section className="flex flex-col gap-2">
                                <h3 className="text-[13px] font-semibold">Goodness of fit</h3>
                                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                                    <Stat label="SSR" value={fmt(fit.ssr)} />
                                    <Stat label="χ² (weighted)" value={fmt(fit.chi2 ?? null)} hint={`Weighting: ${fit.weighting ?? "none"}`} />
                                    <Stat label="Reduced χ²" value={fmt(fit.reduced_chi2 ?? null)} />
                                    <Stat label="RMSE" value={fmt(fit.rmse)} />
                                    <Stat label="R²" value={fmt(fit.r_squared)} hint="Pooled R² is inflated when wells start at different concentrations; read the per-measurement RMSE instead." />
                                    <Stat label="AIC" value={fmt(fit.aic)} />
                                    <Stat label="AICc" value={fmt(fit.aicc ?? null)} />
                                    <Stat label="BIC" value={fmt(fit.bic)} />
                                </div>
                            </section>

                            {fit.correlation.symbols.length > 1 && fit.correlation.matrix[0]?.[0] !== null && (
                                <section className="flex flex-col gap-2">
                                    <h3 className="text-[13px] font-semibold">Parameter correlation</h3>
                                    <div className="overflow-x-auto rounded-lg border">
                                        <Table>
                                            <TableHeader>
                                                <TableRow>
                                                    <TableHead />
                                                    {fit.correlation.symbols.map((s) => (
                                                        <TableHead key={s} className="font-data text-right text-xs">{s}</TableHead>
                                                    ))}
                                                </TableRow>
                                            </TableHeader>
                                            <TableBody>
                                                {fit.correlation.symbols.map((rowSymbol, i) => (
                                                    <TableRow key={rowSymbol}>
                                                        <TableCell className="font-data text-xs">{rowSymbol}</TableCell>
                                                        {fit.correlation.matrix[i].map((v, j) => {
                                                            const strong = i !== j && v !== null && Math.abs(v) >= 0.95;
                                                            return (
                                                                <TableCell
                                                                    key={j}
                                                                    className={cn("font-data text-right text-xs", strong && "text-warning font-semibold")}
                                                                    title={strong ? "Strongly correlated: the data barely separate these two parameters" : undefined}
                                                                >
                                                                    {v === null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(3)}`}
                                                                </TableCell>
                                                            );
                                                        })}
                                                    </TableRow>
                                                ))}
                                            </TableBody>
                                        </Table>
                                    </div>
                                </section>
                            )}

                            {worstMeasurements.length > 0 && (
                                <section className="flex flex-col gap-2">
                                    <h3 className="text-[13px] font-semibold">Per-measurement fit <span className="text-subtle-foreground font-normal">(worst first)</span></h3>
                                    <div className="max-h-56 overflow-auto rounded-lg border">
                                        <Table>
                                            <TableHeader>
                                                <TableRow>
                                                    <TableHead>Measurement</TableHead>
                                                    <TableHead className="text-right">Points</TableHead>
                                                    <TableHead className="text-right">RMSE</TableHead>
                                                    <TableHead className="text-right">Max |residual|</TableHead>
                                                </TableRow>
                                            </TableHeader>
                                            <TableBody>
                                                {worstMeasurements.map((m) => (
                                                    <TableRow key={m.id}>
                                                        <TableCell className="text-xs">{m.name || m.id}</TableCell>
                                                        <TableCell className="font-data text-right text-xs">{m.n_points}</TableCell>
                                                        <TableCell className="font-data text-right text-xs">{fmt(m.rmse)}</TableCell>
                                                        <TableCell className="font-data text-right text-xs">{fmt(m.max_abs_residual)}</TableCell>
                                                    </TableRow>
                                                ))}
                                            </TableBody>
                                        </Table>
                                    </div>
                                </section>
                            )}

                            {fit.notes.length > 0 && (
                                <section className="flex flex-col gap-1.5">
                                    <h3 className="text-[13px] font-semibold">Document notes</h3>
                                    <ul className="text-subtle-foreground list-disc pl-5 text-xs">
                                        {fit.notes.map((n) => <li key={n}>{n}</li>)}
                                    </ul>
                                </section>
                            )}
                        </div>
                    )}
                </DialogBody>

                <DialogFooter>
                    <DialogFooterNote tone={result ? "warning" : "muted"}>{footerNote}</DialogFooterNote>
                    {result?.report_markdown && (
                        <Button type="button" variant="ghost" onClick={copyReport} disabled={busy}>
                            <ClipboardCopy />
                            Copy report
                        </Button>
                    )}
                    <Button type="button" variant="outline" onClick={closeModal} disabled={busy}>
                        Close
                    </Button>
                    {fit && canWrite && (
                        <Button
                            type="button"
                            onClick={writeEstimates}
                            disabled={busy || !fittedWith || fit.parameters.length === 0 || !!result?.persisted}
                        >
                            {persisting ? <Spinner /> : <Save />}
                            {result?.persisted ? "Written" : "Write estimates"}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
