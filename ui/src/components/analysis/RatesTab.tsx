// src/components/analysis/RatesTab.tsx
// Batch initial rates: one window rule for every well, blank subtraction,
// Beer-Lambert with an explicit extinction coefficient, path length and
// coupling factor, and protein normalisation. The rate table is stored with
// the window, R² and flags of every row.

import { useMemo, useState } from "react";
import { Play } from "lucide-react";
import { CartesianGrid, ComposedChart, Line, ReferenceArea, Scatter, XAxis, YAxis } from "recharts";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { extractInitialRates, type InitialRatesRequest, type RateRow, type RateTable } from "@/utils/analysis-api";

import { ErrorBox, MessageList, NumberInput, Section, SERIES_COLORS, SpeciesSelect, Stat, errorMessage, fmt, measurementsOf, speciesOf, selectableRow, type AnalysisDocument, type AnyRecord } from "./shared";

const TIME_FACTORS: Record<string, number> = { s: 1, sec: 1, second: 1, min: 60, minute: 60, h: 3600, hr: 3600, hour: 3600 };

/** Seconds per unit for the common time unit names; 1 when unknown. */
function secondsPer(unit: AnyRecord | string | null | undefined): number {
    const name = (typeof unit === "string" ? unit : String(unit?.name ?? "")).trim().toLowerCase();
    return TIME_FACTORS[name] ?? 1;
}

function opticalSpecies(doc: AnyRecord): string[] {
    const ids = new Set<string>();
    for (const m of measurementsOf(doc)) {
        for (const sd of m?.species_data ?? []) {
            if (Array.isArray(sd?.data) && sd.data.length > 1) ids.add(String(sd.species_id));
        }
    }
    return [...ids];
}

/** The concentration columns that vary across the rows: what the rates depend on. */
function variedSpecies(rows: RateRow[]): string[] {
    const values = new Map<string, Set<number>>();
    for (const row of rows) {
        for (const [species, c] of Object.entries(row.concentrations ?? {})) {
            if (!values.has(species)) values.set(species, new Set());
            values.get(species)!.add(c.value);
        }
    }
    return [...values.entries()].filter(([, v]) => v.size > 1).map(([k]) => k).sort();
}

export default function RatesTab({ ctx }: { ctx: AnalysisDocument }) {
    const { fileId, doc } = ctx;
    const species = useMemo(() => speciesOf(doc), [doc]);
    const signalCandidates = useMemo(() => opticalSpecies(doc), [doc]);

    const [mode, setMode] = useState<"fixed" | "auto">("auto");
    const [tStart, setTStart] = useState<number | null>(0);
    const [tEnd, setTEnd] = useState<number | null>(2);
    const [minPoints, setMinPoints] = useState<number | null>(5);
    const [r2, setR2] = useState<number | null>(0.98);
    const [maxSkip, setMaxSkip] = useState<number | null>(3);
    const [timeUnit, setTimeUnit] = useState("min");
    const [signalChoice, setSignal] = useState<string | null>(null);
    const [direction, setDirection] = useState<"increase" | "decrease">("decrease");
    const [blanks, setBlanks] = useState<"auto" | "none">("auto");
    const [epsilon, setEpsilon] = useState<number | null>(6.22);
    const [epsilonUnit, setEpsilonUnit] = useState("1 / mM / cm");
    const [pathLength, setPathLength] = useState<number | null>(null);
    const [coupling, setCoupling] = useState<number | null>(1);
    const [concUnit, setConcUnit] = useState("mM");
    const [proteinSource, setProteinSource] = useState<"species" | "fixed" | "none">("species");
    const [proteinChoice, setProteinId] = useState<string | null>(null);
    // Until the user picks, follow the document: a design applied after this
    // tab mounted adds the protein species.
    const signal = signalChoice ?? signalCandidates[0] ?? null;
    const proteinId = proteinChoice ?? species.find((s) => s.kind === "protein")?.id ?? null;
    const [proteinConc, setProteinConc] = useState<number | null>(null);
    const [proteinUnit, setProteinUnit] = useState("mg / ml");
    const [specificUnit, setSpecificUnit] = useState("umol / min / mg");
    const [label, setLabel] = useState("");

    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [table, setTable] = useState<RateTable | null>(null);
    const [selected, setSelected] = useState<string | null>(null);
    const [showBlanks, setShowBlanks] = useState(true);

    const isOptical = useMemo(() => {
        for (const m of measurementsOf(doc)) {
            for (const sd of m?.species_data ?? []) {
                if (sd?.species_id === signal && Array.isArray(sd.data) && sd.data.length) {
                    return ["absorbance", "fluorescence", "transmittance"].includes(String(sd.data_type));
                }
            }
        }
        return false;
    }, [doc, signal]);

    const request = (): InitialRatesRequest => ({
        window: {
            mode,
            t_start: mode === "fixed" ? tStart : null,
            t_end: mode === "fixed" ? tEnd : null,
            min_points: minPoints ?? 5,
            r2_threshold: r2 ?? 0.98,
            max_start_skip: maxSkip ?? 3,
        },
        signal_species: signal,
        time_unit: timeUnit,
        blanks,
        signal_direction: direction,
        extinction_coefficient: isOptical ? epsilon : null,
        extinction_unit: epsilonUnit,
        path_length_cm: isOptical ? pathLength : null,
        coupling_factor: coupling ?? 1,
        concentration_unit: concUnit,
        protein_id: proteinSource === "species" ? proteinId : null,
        protein_concentration: proteinSource === "fixed" ? proteinConc : null,
        protein_unit: proteinUnit,
        specific_rate_unit: specificUnit,
        store: true,
        label: label.trim() || null,
    });

    const run = async () => {
        setBusy(true);
        setError(null);
        try {
            const response = await extractInitialRates(fileId, request());
            setTable(response);
            setSelected(response.rows.find((r) => !r.is_blank)?.measurement_id ?? response.rows[0]?.measurement_id ?? null);
            ctx.analysisStored();
            toast.success(`Rate table stored: ${response.rows.length} rows.`, {
                description: "Fit rate laws to it in the next tab.",
            });
        } catch (err) {
            setError(errorMessage(err, "Initial rates could not be extracted."));
        } finally {
            setBusy(false);
        }
    };

    const varied = useMemo(() => variedSpecies(table?.rows ?? []), [table]);
    const shownRows = useMemo(() => (table?.rows ?? []).filter((r) => showBlanks || !r.is_blank), [table, showBlanks]);
    const selectedRow = table?.rows.find((r) => r.measurement_id === selected) ?? null;

    const chart = useMemo(() => {
        if (!selectedRow || !table) return null;
        const measurement = measurementsOf(doc).find((m) => String(m.id) === selectedRow.measurement_id);
        const series = (measurement?.species_data ?? []).find((sd: AnyRecord) => sd.species_id === (selectedRow.species_id ?? signal));
        if (!series || !Array.isArray(series.time)) return null;
        const factor = secondsPer(series.time_unit) / secondsPer(table.time_unit);
        const points = (series.time as number[]).map((t, i) => ({ t: t * factor, y: Number(series.data?.[i]) }));
        const w = selectedRow.window;
        const line = w
            ? [
                  { t: w.t_start, fit: w.intercept + w.slope * w.t_start },
                  { t: w.t_end, fit: w.intercept + w.slope * w.t_end },
              ]
            : [];
        return { points, line, window: w };
    }, [selectedRow, table, doc, signal]);

    const canRun = !!signal && (!isOptical || (epsilon && pathLength));

    return (
        <div className="flex flex-col gap-4">
            <div className="grid gap-4 @5xl/main:grid-cols-3">
                <Section title="Window rule" description="One rule for every well, recorded with the table.">
                    <div className="grid grid-cols-2 gap-3">
                        <Field className="col-span-2">
                            <FieldLabel htmlFor="rates-mode">Mode</FieldLabel>
                            <Select value={mode} onValueChange={(v) => setMode(v as typeof mode)}>
                                <SelectTrigger id="rates-mode" className="w-full">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="auto">Automatic: longest leading linear window</SelectItem>
                                    <SelectItem value="fixed">Fixed window</SelectItem>
                                </SelectContent>
                            </Select>
                        </Field>
                        {mode === "fixed" ? (
                            <>
                                <Field>
                                    <FieldLabel htmlFor="rates-tstart">Start ({timeUnit})</FieldLabel>
                                    <NumberInput id="rates-tstart" value={tStart} onChange={setTStart} />
                                </Field>
                                <Field>
                                    <FieldLabel htmlFor="rates-tend">End ({timeUnit})</FieldLabel>
                                    <NumberInput id="rates-tend" value={tEnd} onChange={setTEnd} />
                                </Field>
                            </>
                        ) : (
                            <>
                                <Field>
                                    <FieldLabel htmlFor="rates-r2">R² threshold</FieldLabel>
                                    <NumberInput id="rates-r2" value={r2} onChange={setR2} min={0} max={1} step={0.001} />
                                </Field>
                                <Field>
                                    <FieldLabel htmlFor="rates-skip">Skip up to (points)</FieldLabel>
                                    <NumberInput id="rates-skip" value={maxSkip} onChange={setMaxSkip} min={0} step={1} />
                                </Field>
                            </>
                        )}
                        <Field>
                            <FieldLabel htmlFor="rates-minpts">Minimum points</FieldLabel>
                            <NumberInput id="rates-minpts" value={minPoints} onChange={setMinPoints} min={3} step={1} />
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="rates-tunit">Time unit</FieldLabel>
                            <Select value={timeUnit} onValueChange={setTimeUnit}>
                                <SelectTrigger id="rates-tunit" className="w-full">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="s">s</SelectItem>
                                    <SelectItem value="min">min</SelectItem>
                                    <SelectItem value="h">h</SelectItem>
                                </SelectContent>
                            </Select>
                        </Field>
                    </div>
                </Section>

                <Section title="Signal" description="What was read, and how it relates to the reaction.">
                    <div className="grid grid-cols-2 gap-3">
                        <Field className="col-span-2">
                            <FieldLabel htmlFor="rates-signal">Observed species</FieldLabel>
                            <SpeciesSelect
                                id="rates-signal"
                                species={species.filter((s) => signalCandidates.includes(s.id))}
                                value={signal}
                                onChange={setSignal}
                            />
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="rates-direction">Signal during reaction</FieldLabel>
                            <Select value={direction} onValueChange={(v) => setDirection(v as typeof direction)}>
                                <SelectTrigger id="rates-direction" className="w-full">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="decrease">Decreases (NADH consumed)</SelectItem>
                                    <SelectItem value="increase">Increases</SelectItem>
                                </SelectContent>
                            </Select>
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="rates-blanks">Blanks</FieldLabel>
                            <Select value={blanks} onValueChange={(v) => setBlanks(v as typeof blanks)}>
                                <SelectTrigger id="rates-blanks" className="w-full">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="auto">Subtract (groups named blank…)</SelectItem>
                                    <SelectItem value="none">Do not subtract</SelectItem>
                                </SelectContent>
                            </Select>
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="rates-coupling" title="Reporter molecules per reaction event, e.g. 2 NADH : 1 PPi">
                                Coupling factor
                            </FieldLabel>
                            <NumberInput id="rates-coupling" value={coupling} onChange={setCoupling} min={0} />
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="rates-cunit">Rate concentration unit</FieldLabel>
                            <Input id="rates-cunit" value={concUnit} onChange={(e) => setConcUnit(e.target.value)} />
                        </Field>
                    </div>
                    {isOptical && (
                        <div className="grid grid-cols-2 gap-3 border-t pt-3">
                            <Field>
                                <FieldLabel htmlFor="rates-eps">Extinction coefficient ε</FieldLabel>
                                <NumberInput id="rates-eps" value={epsilon} onChange={setEpsilon} min={0} />
                            </Field>
                            <Field>
                                <FieldLabel htmlFor="rates-epsunit">ε unit</FieldLabel>
                                <Input id="rates-epsunit" value={epsilonUnit} onChange={(e) => setEpsilonUnit(e.target.value)} />
                            </Field>
                            <Field className="col-span-2">
                                <FieldLabel htmlFor="rates-path">Path length (cm)</FieldLabel>
                                <NumberInput id="rates-path" value={pathLength} onChange={setPathLength} min={0} placeholder="e.g. 0.35 for 150 µL in a 96-well plate" />
                                <FieldDescription>Depends on the fill volume; it is not in the instrument export.</FieldDescription>
                            </Field>
                        </div>
                    )}
                </Section>

                <Section title="Normalisation" description="Divide by enzyme concentration for a specific rate.">
                    <div className="grid grid-cols-2 gap-3">
                        <Field className="col-span-2">
                            <FieldLabel htmlFor="rates-psource">Enzyme concentration</FieldLabel>
                            <Select
                                value={proteinSource}
                                onValueChange={(v) => setProteinSource(v as typeof proteinSource)}
                            >
                                <SelectTrigger id="rates-psource" className="w-full">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="species">Per well, from a protein's initial value</SelectItem>
                                    <SelectItem value="fixed">One value for every well</SelectItem>
                                    <SelectItem value="none">No normalisation</SelectItem>
                                </SelectContent>
                            </Select>
                        </Field>
                        {proteinSource === "species" && (
                            <Field className="col-span-2">
                                <FieldLabel htmlFor="rates-protein">Protein</FieldLabel>
                                <SpeciesSelect id="rates-protein" species={species} kinds={["protein"]} value={proteinId} onChange={setProteinId} />
                            </Field>
                        )}
                        {proteinSource === "fixed" && (
                            <Field className="col-span-2">
                                <FieldLabel htmlFor="rates-pconc">Concentration</FieldLabel>
                                <NumberInput id="rates-pconc" value={proteinConc} onChange={setProteinConc} min={0} />
                            </Field>
                        )}
                        {proteinSource !== "none" && (
                            <>
                                <Field>
                                    <FieldLabel htmlFor="rates-punit">Protein unit</FieldLabel>
                                    <Input id="rates-punit" value={proteinUnit} onChange={(e) => setProteinUnit(e.target.value)} />
                                </Field>
                                <Field>
                                    <FieldLabel htmlFor="rates-sunit">Specific rate unit</FieldLabel>
                                    <Input id="rates-sunit" value={specificUnit} onChange={(e) => setSpecificUnit(e.target.value)} />
                                </Field>
                            </>
                        )}
                    </div>
                </Section>
            </div>

            <Section title="Run" description="The table is stored with the options above, so it can be fitted and cited later.">
                <div className="flex flex-wrap items-end gap-3">
                    <Field className="sm:w-72">
                        <FieldLabel htmlFor="rates-label">Label (optional)</FieldLabel>
                        <Input id="rates-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. PPCS, CTP 1 mM" />
                    </Field>
                    <Button onClick={run} disabled={busy || !canRun}>
                        {busy ? <Spinner /> : <Play />}
                        Extract initial rates
                    </Button>
                </div>
                {isOptical && !(epsilon && pathLength) && (
                    <p className="text-warning text-xs">
                        The signal is optical: give ε and the path length so absorbance can be converted to concentration.
                    </p>
                )}
                <ErrorBox>{error}</ErrorBox>
            </Section>

            {table && (
                <>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                        <Stat label="Rows" value={table.rows.length} />
                        <Stat label="Blanks" value={table.blank_ids.length} />
                        <Stat label="Blank slope" value={table.blank_slope === null ? "—" : `${fmt(table.blank_slope)} ± ${fmt(table.blank_slope_stderr, 2)}`} />
                        <Stat label="Rate unit" value={table.rate_unit ?? "—"} />
                        <Stat label="Specific rate unit" value={table.specific_rate_unit ?? "—"} />
                    </div>
                    <MessageList tone="warning" items={table.warnings} />
                    <MessageList tone="note" items={table.notes} />

                    <div className="grid gap-4 @5xl/main:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                        <Section
                            title="Rate table"
                            description="Select a row to see its window."
                            actions={
                                <label className="flex items-center gap-2 text-xs">
                                    <Checkbox checked={showBlanks} onCheckedChange={(v) => setShowBlanks(v === true)} />
                                    Show blanks
                                </label>
                            }
                        >
                            <div className="max-h-[28rem] overflow-auto rounded-lg border">
                                <Table>
                                    <TableHeader>
                                        <TableRow>
                                            <TableHead>Well</TableHead>
                                            <TableHead>Group</TableHead>
                                            {varied.map((s) => (
                                                <TableHead key={s} className="text-right">{s}</TableHead>
                                            ))}
                                            <TableHead className="text-right">Window</TableHead>
                                            <TableHead className="text-right">R²</TableHead>
                                            <TableHead className="text-right">Rate</TableHead>
                                            <TableHead className="text-right">Specific</TableHead>
                                            <TableHead>Flags</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {shownRows.map((row) => {
                                            const pick = selectableRow(row.measurement_id === selected, () => setSelected(row.measurement_id));
                                            return (
                                            <TableRow key={row.measurement_id} {...pick} className={cn(pick.className, row.is_blank && "text-subtle-foreground")}>
                                                <TableCell className="font-data text-xs">{row.name || row.measurement_id}</TableCell>
                                                <TableCell className="font-data text-xs">{row.is_blank ? "blank" : (row.group_id ?? "—")}</TableCell>
                                                {varied.map((s) => (
                                                    <TableCell key={s} className="font-data text-right text-xs">{fmt(row.concentrations[s]?.value ?? null, 3)}</TableCell>
                                                ))}
                                                <TableCell className="font-data text-right text-xs whitespace-nowrap">
                                                    {row.window ? `${fmt(row.window.t_start, 3)}–${fmt(row.window.t_end, 3)} (${row.window.n_points})` : "—"}
                                                </TableCell>
                                                <TableCell className={cn("font-data text-right text-xs", row.window?.r_squared != null && row.window.r_squared < (r2 ?? 0.98) && "text-warning")}>
                                                    {fmt(row.window?.r_squared ?? null, 4)}
                                                </TableCell>
                                                <TableCell className="font-data text-right text-xs">{fmt(row.rate, 3)}</TableCell>
                                                <TableCell className="font-data text-right text-xs font-semibold">{fmt(row.specific_rate, 3)}</TableCell>
                                                <TableCell className="text-warning max-w-48 truncate text-xs" title={row.flags.join("; ")}>
                                                    {row.flags.join("; ")}
                                                </TableCell>
                                            </TableRow>
                                            );
                                        })}
                                    </TableBody>
                                </Table>
                            </div>
                        </Section>

                        <Section title={selectedRow ? `Progress curve: ${selectedRow.name || selectedRow.measurement_id}` : "Progress curve"} description={table.signal_unit ? `Signal in ${table.signal_unit}, time in ${table.time_unit}.` : undefined}>
                            {chart ? (
                                <ChartContainer config={{ y: { label: "Signal", color: SERIES_COLORS[0] }, fit: { label: "Window fit", color: SERIES_COLORS[5] } }} className="aspect-[4/3] w-full">
                                    <ComposedChart margin={{ top: 8, right: 12, left: 4, bottom: 16 }}>
                                        <CartesianGrid strokeDasharray="3 3" />
                                        <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} tickFormatter={(v) => fmt(v, 3)} label={{ value: table.time_unit, position: "insideBottom", offset: -8, fontSize: 11 }} />
                                        <YAxis type="number" domain={["auto", "auto"]} tickFormatter={(v) => fmt(v, 3)} width={56} />
                                        {chart.window && <ReferenceArea x1={chart.window.t_start} x2={chart.window.t_end} fill={SERIES_COLORS[1]} fillOpacity={0.12} />}
                                        <ChartTooltip formatter={(v) => fmt(Number(v))} labelFormatter={(v) => `t = ${fmt(Number(v))}`} />
                                        <Scatter data={chart.points} dataKey="y" fill="var(--color-y)" isAnimationActive={false} shape="circle" />
                                        <Line data={chart.line} dataKey="fit" stroke="var(--color-fit)" strokeWidth={2} dot={false} isAnimationActive={false} />
                                    </ComposedChart>
                                </ChartContainer>
                            ) : (
                                <p className="text-subtle-foreground text-xs">No series to show for this row.</p>
                            )}
                            {selectedRow?.window && (
                                <p className="text-subtle-foreground text-xs">
                                    Slope {fmt(selectedRow.window.slope)} ± {fmt(selectedRow.window.slope_stderr, 2)}
                                    {selectedRow.blank_corrected_slope !== null && <>; after blank {fmt(selectedRow.blank_corrected_slope)}</>}
                                </p>
                            )}
                        </Section>
                    </div>
                </>
            )}
        </div>
    );
}
