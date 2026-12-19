// src/components/analysis/HistoryTab.tsx
// Every stored analysis of the document: what was run, with which options,
// against which revision. Each can be downloaded as JSON for a report or a
// deposit, or deleted.

import { useCallback, useEffect, useState } from "react";
import { Download, Eye, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { useLatestRequest } from "@/hooks/use-latest-request";

import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { NONE } from "@/lib/utils";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
    ANALYSIS_KIND_LABELS,
    deleteAnalysis,
    fetchAnalysis,
    listAnalyses,
    type AnalysisFull,
    type AnalysisKind,
    type AnalysisSummary,
} from "@/utils/analysis-api";

import { ErrorBox, Section, errorMessage, type AnalysisDocument } from "./shared";

function download(analysis: AnalysisFull) {
    const blob = new Blob([JSON.stringify(analysis, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${analysis.kind}-${analysis.id.slice(0, 8)}.json`;
    a.click();
    URL.revokeObjectURL(url);
}

export default function HistoryTab({ ctx }: { ctx: AnalysisDocument }) {
    const { fileId, canWrite, analysesVersion } = ctx;
    const [kind, setKind] = useState<AnalysisKind | "">("");
    const [rows, setRows] = useState<AnalysisSummary[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [open, setOpen] = useState<AnalysisFull | null>(null);
    const [confirm, setConfirm] = useState<string | null>(null);

    const beginLoad = useLatestRequest();
    const beginView = useLatestRequest();
    const load = useCallback(async () => {
        const isCurrent = beginLoad();
        setLoading(true);
        setError(null);
        try {
            const listed = await listAnalyses(fileId, kind || undefined);
            if (isCurrent()) setRows(listed);
        } catch (err) {
            if (isCurrent()) setError(errorMessage(err, "Could not list the stored analyses."));
        } finally {
            if (isCurrent()) setLoading(false);
        }
    }, [fileId, kind, beginLoad]);

    useEffect(() => {
        void load();
    }, [load, analysesVersion]);

    const view = async (id: string) => {
        const isCurrent = beginView();
        try {
            const analysis = await fetchAnalysis(fileId, id);
            if (isCurrent()) setOpen(analysis);
        } catch (err) {
            if (isCurrent()) toast.error(errorMessage(err, "Could not read the analysis."));
        }
    };

    const remove = async (id: string) => {
        try {
            await deleteAnalysis(fileId, id);
            setConfirm(null);
            setOpen((prev) => (prev?.id === id ? null : prev));
            await load();
            toast.success("Analysis deleted.");
        } catch (err) {
            toast.error(errorMessage(err, "Could not delete the analysis."));
        }
    };

    return (
        <div className="flex flex-col gap-4">
            <Section
                title="Stored analyses"
                description="Newest first. The revision is the document version the analysis read or wrote."
                actions={
                    <>
                        <Select
                            value={kind || NONE}
                            onValueChange={(v) => setKind(v === NONE ? "" : (v as AnalysisKind))}
                        >
                            <SelectTrigger>
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value={NONE}>All kinds</SelectItem>
                                {Object.entries(ANALYSIS_KIND_LABELS).map(([k, v]) => (
                                    <SelectItem key={k} value={k}>{v}</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        <Button variant="outline" size="icon-sm" onClick={() => void load()} title="Refresh">
                            {loading ? <Spinner /> : <RefreshCw />}
                        </Button>
                    </>
                }
            >
                <ErrorBox>{error}</ErrorBox>
                {rows.length === 0 && !loading && !error ? (
                    <p className="text-subtle-foreground text-xs">Nothing stored yet.</p>
                ) : (
                    <div className="max-h-[32rem] overflow-auto rounded-lg border">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>When</TableHead>
                                    <TableHead>Kind</TableHead>
                                    <TableHead>Label</TableHead>
                                    <TableHead className="text-right">Revision</TableHead>
                                    <TableHead />
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {rows.map((r) => (
                                    <TableRow key={r.id} className={open?.id === r.id ? "bg-accent/60" : undefined}>
                                        <TableCell className="text-xs whitespace-nowrap">{r.created_at ? new Date(r.created_at).toLocaleString() : "—"}</TableCell>
                                        <TableCell className="text-xs">{ANALYSIS_KIND_LABELS[r.kind] ?? r.kind}</TableCell>
                                        <TableCell className="max-w-72 truncate text-xs" title={r.label ?? undefined}>
                                            {r.label ?? <span className="text-subtle-foreground">—</span>}
                                        </TableCell>
                                        <TableCell className="font-data text-right text-xs">{r.document_revision ?? "—"}</TableCell>
                                        <TableCell className="text-right whitespace-nowrap">
                                            <Button variant="ghost" size="icon-sm" onClick={() => void view(r.id)} title="Show options and result">
                                                <Eye />
                                            </Button>
                                            {canWrite &&
                                                (confirm === r.id ? (
                                                    <Button variant="destructive" size="xs" onClick={() => void remove(r.id)}>
                                                        Delete?
                                                    </Button>
                                                ) : (
                                                    <Button variant="ghost" size="icon-sm" onClick={() => setConfirm(r.id)} title="Delete">
                                                        <Trash2 />
                                                    </Button>
                                                ))}
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </div>
                )}
            </Section>

            {open && (
                <Section
                    title={`${ANALYSIS_KIND_LABELS[open.kind] ?? open.kind}${open.label ? `: ${open.label}` : ""}`}
                    description={`Stored ${open.created_at ? new Date(open.created_at).toLocaleString() : ""} against revision ${open.document_revision ?? "—"}.`}
                    actions={
                        <Button variant="outline" size="sm" onClick={() => download(open)}>
                            <Download />
                            Download JSON
                        </Button>
                    }
                >
                    <div className="grid gap-3 @5xl/main:grid-cols-2">
                        <div className="flex min-w-0 flex-col gap-1">
                            <span className="text-xs font-semibold">Options</span>
                            <pre className="bg-raised font-data max-h-96 overflow-auto rounded-lg border p-3 text-[11px]">{JSON.stringify(open.parameters, null, 2)}</pre>
                        </div>
                        <div className="flex min-w-0 flex-col gap-1">
                            <span className="text-xs font-semibold">Result</span>
                            <pre className="bg-raised font-data max-h-96 overflow-auto rounded-lg border p-3 text-[11px]">{JSON.stringify(open.result, null, 2).slice(0, 60_000)}</pre>
                        </div>
                    </div>
                </Section>
            )}
        </div>
    );
}
