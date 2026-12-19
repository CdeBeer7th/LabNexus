// src/components/analysis/TableImportTab.tsx
// Generic CSV / XLSX time-course import with column mapping. A table typed or
// reworked by hand is not an instrument record: every import is flagged as
// having no instrument provenance, here and in the document's audit.

import { useMemo, useRef, useState } from "react";
import { FileUp, Play, Save, TriangleAlert } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { NONE } from "@/lib/utils";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EnzymeMLApiError } from "@/utils/enzymeml-api";
import { importTable, type SpeciesColumn, type TableImportResponse, type TableMapping } from "@/utils/analysis-api";

import { ErrorBox, MessageList, Section, Stat, errorMessage, speciesOf, type AnalysisDocument } from "./shared";

const DATA_TYPES = ["concentration", "absorbance", "fluorescence", "amount", "conversion", "peakarea", "transmittance", "turnover", "yield"];

/** Header and a few rows of a delimited text file, for the mapping form. */
function sniffText(text: string): { header: string[]; sample: string[][] } {
    const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
    if (!lines.length) return { header: [], sample: [] };
    const delimiter = [",", ";", "\t"].sort((a, b) => lines[0].split(b).length - lines[0].split(a).length)[0];
    const split = (l: string) => l.split(delimiter).map((c) => c.trim().replace(/^"|"$/g, ""));
    return { header: split(lines[0]).filter(Boolean), sample: lines.slice(1, 6).map(split) };
}

export default function TableImportTab({ ctx }: { ctx: AnalysisDocument }) {
    const { fileId, doc, canWrite } = ctx;
    const species = useMemo(() => speciesOf(doc), [doc]);
    const fileInput = useRef<HTMLInputElement>(null);

    const [file, setFile] = useState<File | null>(null);
    const [header, setHeader] = useState<string[]>([]);
    const [sample, setSample] = useState<string[][]>([]);
    const [manualColumns, setManualColumns] = useState("");
    const [sheet, setSheet] = useState("");
    const [timeColumn, setTimeColumn] = useState("");
    const [timeUnit, setTimeUnit] = useState("s");
    const [shape, setShape] = useState<"measurements" | "species">("measurements");
    const [speciesId, setSpeciesId] = useState("");
    const [unit, setUnit] = useState("dimensionless");
    const [dataType, setDataType] = useState("absorbance");
    const [valueColumns, setValueColumns] = useState<string[]>([]);
    const [speciesColumns, setSpeciesColumns] = useState<Record<string, SpeciesColumn>>({});
    const [measurementColumn, setMeasurementColumn] = useState("");
    const [groupColumn, setGroupColumn] = useState("");
    const [busy, setBusy] = useState<"preview" | "import" | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [result, setResult] = useState<TableImportResponse | null>(null);

    const isWorkbook = !!file && /\.xls[xm]$/i.test(file.name);
    const columns = isWorkbook
        ? manualColumns.split(",").map((c) => c.trim()).filter(Boolean)
        : header;
    const valueCandidates = columns.filter((c) => c !== timeColumn && c !== measurementColumn && c !== groupColumn);

    const choose = async (f: File) => {
        setFile(f);
        setResult(null);
        setError(null);
        if (/\.xls[xm]$/i.test(f.name)) {
            setHeader([]);
            setSample([]);
            return;
        }
        const { header: h, sample: s } = sniffText(await f.text());
        setHeader(h);
        setSample(s);
        const time = h.find((c) => /^t(ime)?([_ ]?\(?(s|min|h)\)?)?$/i.test(c) || /time/i.test(c)) ?? h[0] ?? "";
        setTimeColumn(time);
        if (/min/i.test(time)) setTimeUnit("min");
        setValueColumns(h.filter((c) => c !== time));
    };

    const mapping = (): TableMapping => ({
        time_column: timeColumn,
        time_unit: timeUnit,
        columns_are: shape,
        species_id: shape === "measurements" ? speciesId.trim() || null : null,
        unit,
        data_type: dataType,
        value_columns: shape === "measurements" && valueColumns.length && valueColumns.length < valueCandidates.length ? valueColumns : null,
        species_columns:
            shape === "species"
                ? Object.values(speciesColumns).filter((c) => c.species_id.trim()).map((c) => ({ ...c, species_id: c.species_id.trim() }))
                : [],
        measurement_column: shape === "species" ? measurementColumn || null : null,
        group_column: shape === "species" ? groupColumn || null : null,
        sheet: isWorkbook && sheet.trim() ? sheet.trim() : null,
    });

    const run = async (persist: boolean) => {
        if (!file) return;
        setBusy(persist ? "import" : "preview");
        setError(null);
        try {
            const response = await importTable(fileId, file, mapping(), {
                persist,
                expected_revision: persist ? await ctx.currentRevision() : null,
            });
            setResult(response);
            ctx.analysisStored();
            if (persist) {
                await ctx.reload();
                toast.success(`Imported ${response.measurement_count} measurement${response.measurement_count === 1 ? "" : "s"}.`, {
                    description: "Flagged as hand-made: no instrument provenance.",
                });
            }
        } catch (err) {
            setError(
                err instanceof EnzymeMLApiError && err.isConflict
                    ? "The document changed since it was loaded; it has been reloaded. Try again."
                    : errorMessage(err, "The table could not be imported."),
            );
            if (err instanceof EnzymeMLApiError && err.isConflict) await ctx.reload();
        } finally {
            setBusy(null);
        }
    };

    const ready =
        !!file &&
        !!timeColumn &&
        (shape === "measurements" ? !!speciesId.trim() : Object.values(speciesColumns).some((c) => c.species_id.trim()));

    return (
        <div className="flex flex-col gap-4">
            <div className="bg-warning-wash ring-state flex items-start gap-2 rounded-lg px-3 py-2.5 text-[13px]">
                <TriangleAlert className="text-warning mt-0.5 size-4 shrink-0" />
                <span>
                    Use this only when no instrument export exists. A table assembled or edited by hand breaks the chain of
                    provenance: who produced it, from which raw files, with which processing, is not in the file. Every import is
                    labelled as a <strong>hand-made table</strong> in the document's audit. Plate-reader exports belong in the
                    canvas's <em>Convert whole plate</em>, which keeps that chain.
                </span>
            </div>

            <Section
                title="Table"
                description="CSV, TSV or Excel. The header row names the columns."
                actions={
                    <>
                        <Button variant="outline" size="sm" onClick={() => fileInput.current?.click()}>
                            <FileUp />
                            {file ? "Replace file" : "Choose file"}
                        </Button>
                        <input
                            ref={fileInput}
                            type="file"
                            accept=".csv,.tsv,.txt,.xlsx,.xlsm"
                            className="hidden"
                            onChange={(e) => {
                                const f = e.target.files?.[0];
                                if (f) void choose(f);
                                e.target.value = "";
                            }}
                        />
                    </>
                }
            >
                {!file && <p className="text-subtle-foreground text-xs">No file chosen.</p>}
                {file && (
                    <p className="text-xs">
                        <span className="font-data">{file.name}</span>{" "}
                        <span className="text-subtle-foreground">({(file.size / 1024).toFixed(1)} kB)</span>
                    </p>
                )}
                {isWorkbook && (
                    <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
                        <Field>
                            <FieldLabel htmlFor="ti-cols">Column names</FieldLabel>
                            <Input id="ti-cols" value={manualColumns} onChange={(e) => setManualColumns(e.target.value)} placeholder="Time_min, A01, A02, …" />
                            <FieldDescription>Workbooks are read on the server; list the header cells you want to map, comma-separated.</FieldDescription>
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="ti-sheet">Sheet</FieldLabel>
                            <Input id="ti-sheet" value={sheet} onChange={(e) => setSheet(e.target.value)} placeholder="first sheet" />
                        </Field>
                    </div>
                )}
                {sample.length > 0 && (
                    <div className="max-h-48 overflow-auto rounded-lg border">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    {header.map((h) => (
                                        <TableHead key={h} className="font-data text-xs">{h}</TableHead>
                                    ))}
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {sample.map((row, i) => (
                                    <TableRow key={i}>
                                        {header.map((h, j) => (
                                            <TableCell key={h} className="font-data text-xs">{row[j]}</TableCell>
                                        ))}
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </div>
                )}
            </Section>

            {file && columns.length > 0 && (
                <Section title="Column mapping">
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                        <Field>
                            <FieldLabel htmlFor="ti-time">Time column</FieldLabel>
                            <Select value={timeColumn} onValueChange={setTimeColumn}>
                                <SelectTrigger id="ti-time" className="w-full">
                                    <SelectValue placeholder="choose…" />
                                </SelectTrigger>
                                <SelectContent>
                                    {columns.map((c) => (
                                        <SelectItem key={c} value={c}>{c}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="ti-tunit">Time unit</FieldLabel>
                            <Select value={timeUnit} onValueChange={setTimeUnit}>
                                <SelectTrigger id="ti-tunit" className="w-full">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="s">s</SelectItem>
                                    <SelectItem value="min">min</SelectItem>
                                    <SelectItem value="h">h</SelectItem>
                                </SelectContent>
                            </Select>
                        </Field>
                        <Field className="col-span-2">
                            <FieldLabel htmlFor="ti-shape">The other columns are</FieldLabel>
                            <Select value={shape} onValueChange={(v) => setShape(v as typeof shape)}>
                                <SelectTrigger id="ti-shape" className="w-full">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="measurements">One measurement each (e.g. wells A01, B01 …) of one species</SelectItem>
                                    <SelectItem value="species">One species each (e.g. 3PG, 2PG, PEP)</SelectItem>
                                </SelectContent>
                            </Select>
                        </Field>
                    </div>

                    <datalist id="ti-species">
                        {species.map((s) => (
                            <option key={s.id} value={s.id}>{s.name}</option>
                        ))}
                    </datalist>

                    {shape === "measurements" ? (
                        <div className="flex flex-col gap-3">
                            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                                <Field>
                                    <FieldLabel htmlFor="ti-species-id">Species</FieldLabel>
                                    <Input id="ti-species-id" list="ti-species" value={speciesId} onChange={(e) => setSpeciesId(e.target.value)} placeholder="e.g. NADH" />
                                </Field>
                                <Field>
                                    <FieldLabel htmlFor="ti-dtype">Data type</FieldLabel>
                                    <Select value={dataType} onValueChange={setDataType}>
                                        <SelectTrigger id="ti-dtype" className="w-full">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {DATA_TYPES.map((t) => (
                                                <SelectItem key={t} value={t}>{t}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </Field>
                                <Field>
                                    <FieldLabel htmlFor="ti-unit">Unit</FieldLabel>
                                    <Input id="ti-unit" value={unit} onChange={(e) => setUnit(e.target.value)} />
                                </Field>
                            </div>
                            <div className="bg-raised flex max-h-40 flex-wrap gap-x-4 gap-y-1 overflow-auto rounded-lg border p-2">
                                {valueCandidates.map((c) => (
                                    <label key={c} className="flex items-center gap-1.5 text-xs">
                                        <Checkbox
                                            checked={valueColumns.includes(c)}
                                            onCheckedChange={() => setValueColumns(valueColumns.includes(c) ? valueColumns.filter((x) => x !== c) : [...valueColumns, c])}
                                        />
                                        <span className="font-data">{c}</span>
                                    </label>
                                ))}
                            </div>
                        </div>
                    ) : (
                        <div className="flex flex-col gap-3">
                            <div className="grid grid-cols-2 gap-3">
                                <Field>
                                    <FieldLabel htmlFor="ti-mcol">Split into measurements by</FieldLabel>
                                    <Select
                                        value={measurementColumn || NONE}
                                        onValueChange={(v) => setMeasurementColumn(v === NONE ? "" : v)}
                                    >
                                        <SelectTrigger id="ti-mcol" className="w-full">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value={NONE}>— one measurement —</SelectItem>
                                            {columns.filter((c) => c !== timeColumn).map((c) => (
                                                <SelectItem key={c} value={c}>{c}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </Field>
                                <Field>
                                    <FieldLabel htmlFor="ti-gcol">Replicate group column</FieldLabel>
                                    <Select
                                        value={groupColumn || NONE}
                                        onValueChange={(v) => setGroupColumn(v === NONE ? "" : v)}
                                    >
                                        <SelectTrigger id="ti-gcol" className="w-full">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value={NONE}>— none —</SelectItem>
                                            {columns.filter((c) => c !== timeColumn).map((c) => (
                                                <SelectItem key={c} value={c}>{c}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </Field>
                            </div>
                            <div className="overflow-x-auto rounded-lg border">
                                <Table>
                                    <TableHeader>
                                        <TableRow>
                                            <TableHead>Column</TableHead>
                                            <TableHead>Species (empty: skip)</TableHead>
                                            <TableHead>Data type</TableHead>
                                            <TableHead>Unit</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {valueCandidates.map((c) => {
                                            const spec = speciesColumns[c] ?? { column: c, species_id: "", unit: "mM", data_type: "concentration" };
                                            const set = (patch: Partial<SpeciesColumn>) => setSpeciesColumns({ ...speciesColumns, [c]: { ...spec, ...patch } });
                                            return (
                                                <TableRow key={c}>
                                                    <TableCell className="font-data text-xs">{c}</TableCell>
                                                    <TableCell><Input list="ti-species" value={spec.species_id} onChange={(e) => set({ species_id: e.target.value })} className="h-8 text-xs" /></TableCell>
                                                    <TableCell>
                                                        <Select
                                                            value={spec.data_type}
                                                            onValueChange={(v) => set({ data_type: v })}
                                                        >
                                                            <SelectTrigger size="sm">
                                                                <SelectValue />
                                                            </SelectTrigger>
                                                            <SelectContent>
                                                                {DATA_TYPES.map((t) => (
                                                                    <SelectItem key={t} value={t}>{t}</SelectItem>
                                                                ))}
                                                            </SelectContent>
                                                        </Select>
                                                    </TableCell>
                                                    <TableCell><Input value={spec.unit} onChange={(e) => set({ unit: e.target.value })} className="h-8 w-24 text-xs" /></TableCell>
                                                </TableRow>
                                            );
                                        })}
                                    </TableBody>
                                </Table>
                            </div>
                        </div>
                    )}

                    <div className="flex flex-wrap gap-3">
                        <Button variant="outline" onClick={() => run(false)} disabled={!ready || busy !== null}>
                            {busy === "preview" ? <Spinner /> : <Play />}
                            Preview
                        </Button>
                        {canWrite && (
                            <Button onClick={() => run(true)} disabled={!ready || busy !== null}>
                                {busy === "import" ? <Spinner /> : <Save />}
                                Import into document
                            </Button>
                        )}
                    </div>
                    <ErrorBox>{error}</ErrorBox>
                </Section>
            )}

            {result && (
                <Section title={result.persisted ? "Imported" : "Preview"}>
                    <div className="grid grid-cols-3 gap-2">
                        <Stat label="Rows read" value={result.rows_read} />
                        <Stat label="Measurements" value={result.measurement_count} />
                        <Stat label="Species" value={result.species.join(", ")} />
                    </div>
                    <MessageList tone="curation" title="Needs curation" items={result.requires_curation} />
                    <MessageList tone="note" items={result.notes} />
                </Section>
            )}
        </div>
    );
}
