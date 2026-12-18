// src/components/analysis/DesignTab.tsx
// Plate design: what was in every well. Applies a layout CSV, an OT-2
// protocol's transfers (read statically, never executed), concentrations
// named in the file name and plate-wide constants to the document as
// per-measurement initial concentrations, replicate group_ids and blanks.

import { useMemo, useRef, useState } from "react";
import { FileUp, FlaskConical, Play, Plus, Save, Trash2, Wand2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EnzymeMLApiError } from "@/utils/enzymeml-api";
import { fetchRevision } from "@/utils/enzymeml-api";
import { applyPlateLayout, type LayoutRequest, type LayoutResponse, type Stock } from "@/utils/analysis-api";

import {
    ErrorBox,
    MessageList,
    NumberInput,
    Section,
    Stat,
    errorMessage,
    fmt,
    measurementsOf,
    speciesOf,
    type AnalysisDocument,
} from "./shared";

interface OtherFile {
    id: string;
    name: string;
}

interface StockRow extends Stock {
    source: string;
}

interface ConstantRow extends Stock {
    key: number;
}

let rowKey = 0;

function csvTemplate(wells: string[], species: string[]): string {
    const header = ["well", "group", "role", ...species.map((s) => `${s} [mM]`)].join(",");
    return [header, ...wells.map((w) => [w, "", "sample", ...species.map(() => "")].join(","))].join("\n");
}

export default function DesignTab({ ctx, otherFiles }: { ctx: AnalysisDocument; otherFiles: OtherFile[] }) {
    const { fileId, doc, canWrite } = ctx;
    const species = useMemo(() => speciesOf(doc), [doc]);
    const wells = useMemo(
        () => measurementsOf(doc).map((m) => String(m.name || String(m.id).replace(/^well_/, ""))),
        [doc],
    );

    const [layoutCsv, setLayoutCsv] = useState("");
    const [protocol, setProtocol] = useState<{ name: string; text: string } | null>(null);
    const [finalVolume, setFinalVolume] = useState<number | null>(null);
    const [stocks, setStocks] = useState<StockRow[]>([]);
    const [fileNameSpecies, setFileNameSpecies] = useState<{ species_id: string; default_unit: string }[]>([]);
    const [constants, setConstants] = useState<ConstantRow[]>([]);
    const [proteins, setProteins] = useState("");
    const [label, setLabel] = useState("");
    const [batchTargets, setBatchTargets] = useState<string[]>([]);

    const [busy, setBusy] = useState<"preview" | "protocol" | "apply" | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [result, setResult] = useState<LayoutResponse | null>(null);
    const [batchResults, setBatchResults] = useState<{ name: string; ok: boolean; message: string }[]>([]);
    const csvInput = useRef<HTMLInputElement>(null);
    const protocolInput = useRef<HTMLInputElement>(null);

    const request = (): LayoutRequest => ({
        layout_csv: layoutCsv.trim() || null,
        ot2_protocol: protocol?.text ?? null,
        ot2_stocks: Object.fromEntries(
            stocks
                .filter((s) => s.source && s.species_id && s.concentration > 0)
                .map((s) => [s.source, { species_id: s.species_id, concentration: s.concentration, unit: s.unit || "mM" }]),
        ),
        final_volume_ul: finalVolume,
        file_name_concentrations: fileNameSpecies.filter((f) => f.species_id.trim()),
        constants: Object.fromEntries(
            constants
                .filter((c) => c.species_id.trim() && Number.isFinite(c.concentration))
                .map((c) => [c.species_id.trim(), { species_id: c.species_id.trim(), concentration: c.concentration, unit: c.unit || "mM" }]),
        ),
        proteins: proteins
            .split(",")
            .map((p) => p.trim())
            .filter(Boolean),
        label: label.trim() || null,
    });

    const hasDesign =
        layoutCsv.trim() !== "" || !!protocol || fileNameSpecies.some((f) => f.species_id.trim()) || constants.length > 0;

    const preview = async () => {
        setBusy("preview");
        setError(null);
        try {
            setResult(await applyPlateLayout(fileId, { ...request(), persist: false, store: false }));
        } catch (err) {
            setError(errorMessage(err, "The design could not be applied."));
        } finally {
            setBusy(null);
        }
    };

    /** Read the protocol's transfers so the operator can say what each source tube held. */
    const readProtocol = async (file: File) => {
        const text = await file.text();
        setProtocol({ name: file.name, text });
        setBusy("protocol");
        setError(null);
        try {
            const response = await applyPlateLayout(fileId, {
                ot2_protocol: text,
                final_volume_ul: finalVolume ?? 1,
                persist: false,
                store: false,
            });
            const sources = [...new Set((response.provenance.ot2_transfers ?? []).map((t) => t.source))].sort();
            setStocks((prev) => {
                const known = new Map(prev.map((s) => [s.source, s]));
                return sources.map((source) => known.get(source) ?? { source, species_id: "", concentration: 0, unit: "mM" });
            });
            const volume = response.provenance.ot2_variables?.VOLUME;
            if (finalVolume === null && typeof volume === "number") {
                toast.info(`The protocol defines VOLUME = ${volume}. Enter the final well volume, not the transfer volume.`);
            }
            toast.success(
                `Found ${response.provenance.ot2_transfers?.length ?? 0} transfers from ${sources.length} source${sources.length === 1 ? "" : "s"}.`,
                { description: "The protocol was parsed, not run. Give each source's contents and stock concentration." },
            );
        } catch (err) {
            setError(errorMessage(err, "The protocol could not be read."));
        } finally {
            setBusy(null);
        }
    };

    const apply = async () => {
        setBusy("apply");
        setError(null);
        setBatchResults([]);
        try {
            const revision = await ctx.currentRevision();
            const response = await applyPlateLayout(fileId, { ...request(), persist: true, expected_revision: revision, store: true });
            setResult(response);
            await ctx.reload();
            ctx.analysisStored();
            toast.success(
                response.operations
                    ? `Design applied: ${response.operations} change${response.operations === 1 ? "" : "s"} in one revision.`
                    : "The document already matches this design.",
                { description: "Undo it from the document history on the canvas." },
            );
            const outcomes: { name: string; ok: boolean; message: string }[] = [];
            for (const target of otherFiles.filter((f) => batchTargets.includes(f.id))) {
                try {
                    const { revision: rev } = await fetchRevision(target.id);
                    const r = await applyPlateLayout(target.id, { ...request(), persist: true, expected_revision: rev, store: true });
                    outcomes.push({
                        name: target.name,
                        ok: true,
                        message: `${r.audit.matched_wells.length} wells, ${r.operations ?? 0} changes`,
                    });
                } catch (err) {
                    outcomes.push({ name: target.name, ok: false, message: errorMessage(err, "failed") });
                }
            }
            setBatchResults(outcomes);
        } catch (err) {
            setError(
                err instanceof EnzymeMLApiError && err.isConflict
                    ? "Someone changed the document since it was loaded. It has been reloaded; apply again."
                    : errorMessage(err, "The design could not be applied."),
            );
            if (err instanceof EnzymeMLApiError && err.isConflict) await ctx.reload();
        } finally {
            setBusy(null);
        }
    };

    const layoutWells = result?.layout.wells ?? [];
    const layoutSpecies = useMemo(
        () => [...new Set(layoutWells.flatMap((w) => Object.keys(w.concentrations)))].sort(),
        [layoutWells],
    );

    return (
        <div className="flex flex-col gap-4">
            <datalist id="design-species">
                {species.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                ))}
            </datalist>

            <div className="grid gap-4 @5xl/main:grid-cols-2">
                <Section
                    title="Layout table"
                    description={
                        <>
                            One row per well: <span className="font-data">well</span>, optional{" "}
                            <span className="font-data">group</span> and <span className="font-data">role</span> (sample, blank,
                            standard), then one column per species as <span className="font-data">Name [unit]</span>. Prefix a
                            protein with <span className="font-data">protein:</span>. Wells with the same design are grouped as
                            replicates automatically.
                        </>
                    }
                    actions={
                        <>
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => setLayoutCsv(csvTemplate(wells, species.filter((s) => s.kind === "small_molecule").map((s) => s.id)))}
                                disabled={wells.length === 0}
                                title="Start from the wells in this document"
                            >
                                <Wand2 />
                                Template
                            </Button>
                            <Button variant="outline" size="sm" onClick={() => csvInput.current?.click()}>
                                <FileUp />
                                Load CSV
                            </Button>
                            <input
                                ref={csvInput}
                                type="file"
                                accept=".csv,.tsv,.txt,text/csv"
                                className="hidden"
                                onChange={async (e) => {
                                    const file = e.target.files?.[0];
                                    if (file) setLayoutCsv(await file.text());
                                    e.target.value = "";
                                }}
                            />
                        </>
                    }
                >
                    <Textarea
                        value={layoutCsv}
                        onChange={(e) => setLayoutCsv(e.target.value)}
                        rows={10}
                        spellCheck={false}
                        className="font-data text-xs"
                        placeholder={"# plate: PPCS-1\nwell,group,role,PPan [mM],Cys [mM],protein:CoaBC [mg / ml]\nA1,,sample,0.37,1,0.05\nH12,,blank,0,1,0"}
                    />
                </Section>

                <Section
                    title="Liquid-handler protocol"
                    description="An Opentrons OT-2 script is parsed for its transfers; it is never executed. A protocol names tubes, not chemicals, so give what each source held and at which concentration."
                    actions={
                        <>
                            <Button variant="outline" size="sm" onClick={() => protocolInput.current?.click()} disabled={busy !== null}>
                                {busy === "protocol" ? <Spinner /> : <FileUp />}
                                {protocol ? "Replace protocol" : "Load protocol"}
                            </Button>
                            {protocol && (
                                <Button variant="ghost" size="sm" onClick={() => { setProtocol(null); setStocks([]); }}>
                                    <Trash2 />
                                </Button>
                            )}
                            <input
                                ref={protocolInput}
                                type="file"
                                accept=".py,text/x-python"
                                className="hidden"
                                onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    if (file) void readProtocol(file);
                                    e.target.value = "";
                                }}
                            />
                        </>
                    }
                >
                    {protocol ? (
                        <div className="flex flex-col gap-3">
                            <p className="text-xs">
                                <span className="font-data">{protocol.name}</span>{" "}
                                <span className="text-subtle-foreground">({protocol.text.split("\n").length} lines)</span>
                            </p>
                            <Field>
                                <FieldLabel htmlFor="design-final-volume">Final well volume (µL)</FieldLabel>
                                <NumberInput id="design-final-volume" value={finalVolume} onChange={setFinalVolume} min={0} className="sm:w-40" />
                            </Field>
                            {stocks.length > 0 && (
                                <div className="overflow-x-auto rounded-lg border">
                                    <Table>
                                        <TableHeader>
                                            <TableRow>
                                                <TableHead>Source</TableHead>
                                                <TableHead>Species</TableHead>
                                                <TableHead>Stock</TableHead>
                                                <TableHead>Unit</TableHead>
                                            </TableRow>
                                        </TableHeader>
                                        <TableBody>
                                            {stocks.map((s, i) => (
                                                <TableRow key={s.source}>
                                                    <TableCell className="font-data text-xs">{s.source}</TableCell>
                                                    <TableCell>
                                                        <Input
                                                            list="design-species"
                                                            value={s.species_id}
                                                            placeholder="leave empty to ignore"
                                                            className="h-8 text-xs"
                                                            onChange={(e) => setStocks(stocks.map((x, j) => (j === i ? { ...x, species_id: e.target.value } : x)))}
                                                        />
                                                    </TableCell>
                                                    <TableCell>
                                                        <NumberInput
                                                            value={s.concentration || null}
                                                            className="h-8 w-24 text-xs"
                                                            onChange={(v) => setStocks(stocks.map((x, j) => (j === i ? { ...x, concentration: v ?? 0 } : x)))}
                                                        />
                                                    </TableCell>
                                                    <TableCell>
                                                        <Input
                                                            value={s.unit ?? "mM"}
                                                            className="h-8 w-20 text-xs"
                                                            onChange={(e) => setStocks(stocks.map((x, j) => (j === i ? { ...x, unit: e.target.value } : x)))}
                                                        />
                                                    </TableCell>
                                                </TableRow>
                                            ))}
                                        </TableBody>
                                    </Table>
                                </div>
                            )}
                        </div>
                    ) : (
                        <p className="text-subtle-foreground text-xs">No protocol loaded.</p>
                    )}
                </Section>
            </div>

            <div className="grid gap-4 @5xl/main:grid-cols-2">
                <Section
                    title="Concentrations in the file name"
                    description={
                        <>
                            For exports that carry a plate-wide concentration only in their name, such as{" "}
                            <span className="font-data">Run1_CTP_1mM</span>. Read from the document name:{" "}
                            <span className="font-data">{String(doc.name ?? "—")}</span>.
                        </>
                    }
                    actions={
                        <Button variant="outline" size="sm" onClick={() => setFileNameSpecies([...fileNameSpecies, { species_id: "", default_unit: "mM" }])}>
                            <Plus />
                            Add
                        </Button>
                    }
                >
                    {fileNameSpecies.length === 0 ? (
                        <p className="text-subtle-foreground text-xs">None.</p>
                    ) : (
                        fileNameSpecies.map((f, i) => (
                            <div key={i} className="flex items-center gap-2">
                                <Input
                                    list="design-species"
                                    value={f.species_id}
                                    placeholder="Species id, as written in the name"
                                    className="h-8 text-xs"
                                    onChange={(e) => setFileNameSpecies(fileNameSpecies.map((x, j) => (j === i ? { ...x, species_id: e.target.value } : x)))}
                                />
                                <Input
                                    value={f.default_unit}
                                    title="Unit when the name gives none"
                                    className="h-8 w-20 text-xs"
                                    onChange={(e) => setFileNameSpecies(fileNameSpecies.map((x, j) => (j === i ? { ...x, default_unit: e.target.value } : x)))}
                                />
                                <Button variant="ghost" size="icon-sm" onClick={() => setFileNameSpecies(fileNameSpecies.filter((_, j) => j !== i))}>
                                    <Trash2 />
                                </Button>
                            </div>
                        ))
                    )}
                </Section>

                <Section
                    title="Plate-wide constants"
                    description="Species at the same concentration in every well (the layout table wins where it gives a value)."
                    actions={
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setConstants([...constants, { key: ++rowKey, species_id: "", concentration: NaN, unit: "mM" }])}
                        >
                            <Plus />
                            Add
                        </Button>
                    }
                >
                    {constants.length === 0 ? (
                        <p className="text-subtle-foreground text-xs">None.</p>
                    ) : (
                        constants.map((c, i) => (
                            <div key={c.key} className="flex items-center gap-2">
                                <Input
                                    list="design-species"
                                    value={c.species_id}
                                    placeholder="Species id"
                                    className="h-8 text-xs"
                                    onChange={(e) => setConstants(constants.map((x, j) => (j === i ? { ...x, species_id: e.target.value } : x)))}
                                />
                                <NumberInput
                                    value={Number.isFinite(c.concentration) ? c.concentration : null}
                                    className="h-8 w-24 text-xs"
                                    onChange={(v) => setConstants(constants.map((x, j) => (j === i ? { ...x, concentration: v ?? NaN } : x)))}
                                />
                                <Input
                                    value={c.unit}
                                    className="h-8 w-24 text-xs"
                                    onChange={(e) => setConstants(constants.map((x, j) => (j === i ? { ...x, unit: e.target.value } : x)))}
                                />
                                <Button variant="ghost" size="icon-sm" onClick={() => setConstants(constants.filter((_, j) => j !== i))}>
                                    <Trash2 />
                                </Button>
                            </div>
                        ))
                    )}
                    <Field>
                        <FieldLabel htmlFor="design-proteins">Proteins</FieldLabel>
                        <Input
                            id="design-proteins"
                            value={proteins}
                            placeholder="Comma-separated ids of species that are enzymes"
                            className="h-8 text-xs"
                            onChange={(e) => setProteins(e.target.value)}
                        />
                    </Field>
                </Section>
            </div>

            <Section
                title="Apply"
                description="Preview first: nothing is written until you apply. Applying writes every change as one revision, which can be undone from the canvas."
            >
                <div className="flex flex-wrap items-end gap-3">
                    <Field className="sm:w-72">
                        <FieldLabel htmlFor="design-label">Label (optional)</FieldLabel>
                        <Input id="design-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. PPCS plate 1 design" />
                    </Field>
                    <Button variant="outline" onClick={preview} disabled={!hasDesign || busy !== null}>
                        {busy === "preview" ? <Spinner /> : <Play />}
                        Preview
                    </Button>
                    {canWrite && (
                        <Button onClick={apply} disabled={!hasDesign || busy !== null}>
                            {busy === "apply" ? <Spinner /> : <Save />}
                            {batchTargets.length ? `Apply to ${batchTargets.length + 1} documents` : "Apply to document"}
                        </Button>
                    )}
                </div>
                {canWrite && otherFiles.length > 0 && (
                    <details className="text-xs">
                        <summary className="text-subtle-foreground cursor-pointer select-none">
                            Also apply the same design to other documents in this workspace ({batchTargets.length} selected)
                        </summary>
                        <FieldDescription className="mt-2">
                            Useful when every plate shares one layout and differs only in a concentration named in its file name.
                            Each document is written as its own revision.
                        </FieldDescription>
                        <div className="bg-raised mt-2 grid max-h-48 grid-cols-1 gap-1 overflow-auto rounded-lg border p-2 sm:grid-cols-2 lg:grid-cols-3">
                            {otherFiles.map((f) => (
                                <label key={f.id} className="flex min-w-0 items-center gap-2">
                                    <Checkbox
                                        checked={batchTargets.includes(f.id)}
                                        onCheckedChange={() =>
                                            setBatchTargets(batchTargets.includes(f.id) ? batchTargets.filter((x) => x !== f.id) : [...batchTargets, f.id])
                                        }
                                    />
                                    <span className="truncate" title={f.name}>{f.name}</span>
                                </label>
                            ))}
                        </div>
                    </details>
                )}
                <ErrorBox>{error}</ErrorBox>
                {batchResults.length > 0 && (
                    <MessageList
                        tone={batchResults.every((b) => b.ok) ? "note" : "warning"}
                        title="Other documents"
                        items={batchResults.map((b) => `${b.ok ? "✓" : "✗"} ${b.name}: ${b.message}`)}
                    />
                )}
            </Section>

            {result && (
                <Section
                    title={
                        <span className="flex items-center gap-2">
                            <FlaskConical className="size-4" />
                            {result.persisted ? "Applied design" : "Design preview"}
                        </span>
                    }
                >
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                        <Stat label="Wells matched" value={result.audit.matched_wells.length} />
                        <Stat label="Blanks" value={result.audit.blank_measurements.length} />
                        <Stat label="Without design" value={result.audit.measurements_without_design.length} hint={result.audit.measurements_without_design.join(", ")} />
                        <Stat label="Unmatched layout wells" value={result.audit.unmatched_layout_wells.length} hint={result.audit.unmatched_layout_wells.join(", ")} />
                        <Stat label="New species" value={result.audit.created_species.length} hint={result.audit.created_species.join(", ")} />
                    </div>
                    <MessageList tone="note" items={[...result.audit.notes, ...result.layout.notes]} />
                    {result.provenance.ot2_unresolved && result.provenance.ot2_unresolved.length > 0 && (
                        <MessageList tone="warning" title="Protocol lines that could not be resolved statically" items={result.provenance.ot2_unresolved} />
                    )}
                    {layoutWells.length > 0 && (
                        <div className="max-h-96 overflow-auto rounded-lg border">
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead>Well</TableHead>
                                        <TableHead>Role</TableHead>
                                        <TableHead>Group</TableHead>
                                        {layoutSpecies.map((s) => (
                                            <TableHead key={s} className="text-right">{s}</TableHead>
                                        ))}
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {layoutWells.map((w) => (
                                        <TableRow key={w.well}>
                                            <TableCell className="font-data text-xs">{w.well}</TableCell>
                                            <TableCell className="text-xs">{w.role}</TableCell>
                                            <TableCell className="font-data text-xs">{w.group ?? "—"}</TableCell>
                                            {layoutSpecies.map((s) => (
                                                <TableCell key={s} className="font-data text-right text-xs">
                                                    {w.concentrations[s] ? `${fmt(w.concentrations[s].value)} ${w.concentrations[s].unit}` : "—"}
                                                </TableCell>
                                            ))}
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        </div>
                    )}
                </Section>
            )}
        </div>
    );
}
