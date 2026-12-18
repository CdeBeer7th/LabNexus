// src/components/analysis/RateSource.tsx
// Which rate table a rate-law fit or profile reads: one stored table, several
// pooled (from this and other documents, e.g. one document per plate), or a
// table pasted by hand. A hand-made table has no instrument provenance and is
// labelled as such everywhere it is used.

import { useEffect, useMemo, useState } from "react";
import { ClipboardPaste, RefreshCw, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { fetchAnalysis, listAnalyses, type AnalysisSummary } from "@/utils/analysis-api";

import { MessageList, Section, errorMessage, type AnyRecord } from "./shared";

export interface RateSource {
    /** One stored table of this document: the server reads it itself. */
    rates_analysis_id?: string | null;
    /** Pooled or pasted rows, sent inline. */
    rows?: AnyRecord[] | null;
    /** Species the rows carry concentrations for. */
    species: string[];
    description: string;
    handMade: boolean;
    rowCount: number;
}

interface TableOption extends AnalysisSummary {
    documentName: string;
    own: boolean;
}

function speciesInRows(rows: AnyRecord[]): string[] {
    const out = new Set<string>();
    for (const r of rows) for (const k of Object.keys(r.concentrations ?? {})) out.add(k);
    return [...out].sort();
}

/**
 * Parse a pasted rate table: a header row naming one rate column and one
 * column per species (`Name [unit]` or `Name`), optional `id` and `group`.
 */
export function parseRateCsv(text: string, rateColumn: string, defaultUnit: string): { rows: AnyRecord[]; error: string | null } {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
    if (lines.length < 2) return { rows: [], error: "Paste a header row and at least one data row." };
    const delimiter = [",", ";", "\t"].sort((a, b) => lines[0].split(b).length - lines[0].split(a).length)[0];
    const header = lines[0].split(delimiter).map((h) => h.trim());
    const rateIndex = header.findIndex((h) => h.toLowerCase() === rateColumn.trim().toLowerCase());
    if (rateIndex < 0) return { rows: [], error: `No column named "${rateColumn}" in: ${header.join(", ")}` };
    const idIndex = header.findIndex((h) => ["id", "well", "measurement", "measurement_id"].includes(h.toLowerCase()));
    const groupIndex = header.findIndex((h) => ["group", "group_id", "replicate"].includes(h.toLowerCase()));
    const speciesColumns = header
        .map((h, i) => ({ h, i }))
        .filter(({ i }) => i !== rateIndex && i !== idIndex && i !== groupIndex)
        .map(({ h, i }) => {
            const match = h.match(/^(.*?)\s*\[(.+)\]\s*$/);
            return { i, species: (match ? match[1] : h).trim(), unit: (match ? match[2] : defaultUnit).trim() };
        });
    const rows: AnyRecord[] = [];
    for (const [n, line] of lines.slice(1).entries()) {
        const cells = line.split(delimiter).map((c) => c.trim());
        const rate = Number(cells[rateIndex]?.replace(",", "."));
        if (!Number.isFinite(rate)) continue;
        const concentrations: AnyRecord = {};
        for (const col of speciesColumns) {
            const v = Number(cells[col.i]?.replace(",", "."));
            if (Number.isFinite(v)) concentrations[col.species] = { value: v, unit: col.unit };
        }
        rows.push({
            measurement_id: idIndex >= 0 && cells[idIndex] ? cells[idIndex] : `row${n + 1}`,
            group_id: groupIndex >= 0 && cells[groupIndex] ? cells[groupIndex] : null,
            is_blank: false,
            rate,
            specific_rate: rate,
            concentrations,
            flags: [],
        });
    }
    if (rows.length === 0) return { rows: [], error: `No row has a number in "${rateColumn}".` };
    return { rows, error: null };
}

export default function RateSourcePicker({
    fileId,
    documentName,
    otherFiles,
    analysesVersion,
    value,
    onChange,
}: {
    fileId: string;
    documentName: string;
    otherFiles: { id: string; name: string }[];
    analysesVersion: number;
    value: RateSource | null;
    onChange: (source: RateSource | null) => void;
}) {
    const [mode, setMode] = useState<"stored" | "pasted">(value?.handMade ? "pasted" : "stored");
    const [tables, setTables] = useState<TableOption[]>([]);
    const [includeOthers, setIncludeOthers] = useState(false);
    const [picked, setPicked] = useState<string[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [pasted, setPasted] = useState("");
    const [rateColumn, setRateColumn] = useState("rate");
    const [pastedUnit, setPastedUnit] = useState("mM");

    // Stored tables: this document's first, then (on request) the workspace's.
    useEffect(() => {
        let cancelled = false;
        (async () => {
            setLoading(true);
            setError(null);
            try {
                const own = (await listAnalyses(fileId, "initial_rates")).map((a) => ({ ...a, documentName, own: true }));
                let others: TableOption[] = [];
                if (includeOthers) {
                    const lists = await Promise.all(
                        otherFiles.map(async (f) => {
                            try {
                                return (await listAnalyses(f.id, "initial_rates")).map((a) => ({ ...a, documentName: f.name, own: false }));
                            } catch {
                                return [];
                            }
                        }),
                    );
                    others = lists.flat();
                }
                if (!cancelled) {
                    setTables([...own, ...others]);
                    if (own.length && picked.length === 0 && !value) setPicked([own[0].id]);
                }
            } catch (err) {
                if (!cancelled) setError(errorMessage(err, "Could not list the stored rate tables."));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [fileId, includeOthers, analysesVersion, otherFiles.length]);

    // Resolve the picked stored tables into a source.
    useEffect(() => {
        if (mode !== "stored") return;
        let cancelled = false;
        (async () => {
            const chosen = tables.filter((t) => picked.includes(t.id));
            if (chosen.length === 0) {
                onChange(null);
                return;
            }
            try {
                const full = await Promise.all(chosen.map((t) => fetchAnalysis(t.file_id, t.id)));
                const pooled = chosen.length > 1 || !chosen[0].own;
                const rows = full.flatMap((a, i) =>
                    ((a.result?.rows ?? []) as AnyRecord[]).map((r) =>
                        pooled
                            ? {
                                  ...r,
                                  measurement_id: `${chosen[i].documentName}/${r.measurement_id}`,
                                  group_id: r.group_id ? `${chosen[i].documentName}/${r.group_id}` : null,
                              }
                            : r,
                    ),
                );
                if (cancelled) return;
                onChange({
                    rates_analysis_id: pooled ? null : chosen[0].id,
                    rows: pooled ? rows : null,
                    species: speciesInRows(rows),
                    description: pooled
                        ? `${chosen.length} stored tables pooled (${rows.length} rows)`
                        : `${chosen[0].label || "Stored rate table"} (${rows.length} rows)`,
                    handMade: false,
                    rowCount: rows.length,
                });
            } catch (err) {
                if (!cancelled) setError(errorMessage(err, "Could not read the stored rate tables."));
            }
        })();
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mode, picked, tables]);

    const parsedPreview = useMemo(() => (pasted.trim() ? parseRateCsv(pasted, rateColumn, pastedUnit) : null), [pasted, rateColumn, pastedUnit]);

    const usePasted = () => {
        if (!parsedPreview || parsedPreview.error) return;
        onChange({
            rows: parsedPreview.rows,
            species: speciesInRows(parsedPreview.rows),
            description: `Hand-made table (${parsedPreview.rows.length} rows)`,
            handMade: true,
            rowCount: parsedPreview.rows.length,
        });
    };

    return (
        <Section
            title="Rate table"
            description="Fits read a stored initial-rate table. Pool tables from several documents when each plate is its own document."
            actions={
                <div className="bg-muted flex rounded-lg p-0.5 text-xs">
                    {(["stored", "pasted"] as const).map((m) => (
                        <button
                            key={m}
                            type="button"
                            className={`rounded-md px-2.5 py-1 font-medium ${mode === m ? "bg-background shadow-sm" : "text-subtle-foreground"}`}
                            onClick={() => {
                                setMode(m);
                                onChange(null);
                            }}
                        >
                            {m === "stored" ? "Stored tables" : "Paste a table"}
                        </button>
                    ))}
                </div>
            }
        >
            {mode === "stored" ? (
                <div className="flex flex-col gap-2">
                    <div className="flex flex-wrap items-center gap-3 text-xs">
                        {otherFiles.length > 0 && (
                            <label className="flex items-center gap-2">
                                <Checkbox checked={includeOthers} onCheckedChange={(v) => setIncludeOthers(v === true)} />
                                Include tables from other documents in this workspace
                            </label>
                        )}
                        {loading && <Spinner className="size-3.5" />}
                    </div>
                    {tables.length === 0 && !loading ? (
                        <p className="text-subtle-foreground text-xs">No stored rate table yet. Extract initial rates first.</p>
                    ) : (
                        <div className="bg-raised max-h-52 overflow-auto rounded-lg border p-2">
                            {tables.map((t) => (
                                <label key={t.id} className="flex min-w-0 items-center gap-2 py-0.5 text-xs">
                                    <Checkbox
                                        checked={picked.includes(t.id)}
                                        onCheckedChange={() => setPicked(picked.includes(t.id) ? picked.filter((x) => x !== t.id) : [...picked, t.id])}
                                    />
                                    <span className="truncate">
                                        {t.label || "Rate table"}{" "}
                                        <span className="text-subtle-foreground">
                                            · {t.own ? "this document" : t.documentName} · rev {t.document_revision ?? "—"} ·{" "}
                                            {t.created_at ? new Date(t.created_at).toLocaleString() : ""}
                                        </span>
                                    </span>
                                </label>
                            ))}
                        </div>
                    )}
                    <MessageList tone="warning" items={error ? [error] : []} />
                </div>
            ) : (
                <div className="flex flex-col gap-3">
                    <div className="bg-warning-wash ring-state flex items-start gap-2 rounded-lg px-3 py-2.5 text-[13px]">
                        <TriangleAlert className="text-warning mt-0.5 size-4 shrink-0" />
                        <span>
                            A pasted table is a <strong>hand-made table</strong>: its numbers cannot be traced to instrument files,
                            window rules or blanks. Fits on it are stored and labelled as such. Use it to reproduce a published
                            analysis, not as primary evidence.
                        </span>
                    </div>
                    <Textarea
                        rows={7}
                        value={pasted}
                        spellCheck={false}
                        className="font-data text-xs"
                        placeholder={"id,group,PPan [mM],CTP [mM],Cys [mM],rate\nr1,g1,0.023,1,1,2.31\n…"}
                        onChange={(e) => setPasted(e.target.value)}
                    />
                    <div className="flex flex-wrap items-end gap-3">
                        <Field className="w-40">
                            <FieldLabel htmlFor="paste-rate">Rate column</FieldLabel>
                            <Input id="paste-rate" value={rateColumn} onChange={(e) => setRateColumn(e.target.value)} />
                        </Field>
                        <Field className="w-32">
                            <FieldLabel htmlFor="paste-unit">Default unit</FieldLabel>
                            <Input id="paste-unit" value={pastedUnit} onChange={(e) => setPastedUnit(e.target.value)} />
                        </Field>
                        <Button variant="outline" onClick={usePasted} disabled={!parsedPreview || !!parsedPreview.error}>
                            <ClipboardPaste />
                            Use this table
                        </Button>
                    </div>
                    {parsedPreview?.error && <p className="text-danger text-xs">{parsedPreview.error}</p>}
                    {parsedPreview && !parsedPreview.error && (
                        <FieldDescription>
                            {parsedPreview.rows.length} rows; species {speciesInRows(parsedPreview.rows).join(", ") || "none"}.
                        </FieldDescription>
                    )}
                </div>
            )}
            {value && (
                <p className="flex items-center gap-2 text-xs">
                    <RefreshCw className="text-subtle-foreground size-3.5" />
                    Using: <span className="font-semibold">{value.description}</span>
                    {value.species.length > 0 && <span className="text-subtle-foreground">· species {value.species.join(", ")}</span>}
                </p>
            )}
        </Section>
    );
}
