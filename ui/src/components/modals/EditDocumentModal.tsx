// src/components/modals/EditDocumentModal.tsx
// Rename the open EnzymeML document and edit its root-level metadata:
// description, citations/references, and the version and timestamps.
//
// Saving goes through `setOmexData` like every other edit, so the change is
// diffed into a single `document` operation (PATCH /api/enzymeml/{id}/document),
// recorded as one undoable revision, and broadcast to collaborators. The
// server stamps `modified` itself; it is shown here read-only.
//
// v2 documents carry a single `references` list (publications, databases,
// arbitrary web links — and the plate-reader data files LabNexus links to the
// document). v1 documents carry `pubmedid`, `doi` and `url` instead; those are
// edited as such and folded into `references` when the document is upgraded.
//
// The STRENDA provenance section (assay method, analysis method, instrument
// calibration) is a LabNexus extension: EnzymeML has no field for it, so it is
// stored by LabNexus but left out of every export (types/strenda.ts).
import { useEffect, useMemo, useState } from "react";
import { BookOpen, Database, Link2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useOmexData, useOmexShell } from "@/contexts/OmexContext";
import { useWorkspaces } from "@/contexts/WorkspacesContext";
import { citationToReference } from "@/utils/enzymeml-adapter";
import { buildDocumentProvenance } from "@/utils/strenda";
import type { StrendaDocumentProvenance } from "@/types/strenda";
import { StrendaProvenanceSection } from "@/components/common/StrendaProvenanceSection";
import { cn } from "@/lib/utils";

interface EditDocumentModalProps {
    isOpen: boolean;
    modalid?: string;
    closeModal: () => void;
}

type RootMeta = {
    name?: string;
    version?: string;
    description?: string;
    created?: string;
    modified?: string;
    pubmedid?: string;
    doi?: string;
    url?: string;
    references?: string[];
    strenda?: StrendaDocumentProvenance;
};

/** Recognise LabNexus data-file references so they can be labelled. */
const DATA_FILE_RE = /\/api\/files\/spectrometer\/[0-9a-f-]{36}/i;
const DOI_RE = /^(?:https?:\/\/(?:dx\.)?doi\.org\/)?10\.\d{4,9}\/\S+$/i;
const PMID_RE = /^(?:https?:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/)?\d{1,9}\/?$/i;
const URL_RE = /^https?:\/\/\S+$/i;

function describeReference(ref: string): { label: string; icon: typeof Link2; ok: boolean } {
    if (DATA_FILE_RE.test(ref)) return { label: "Data file", icon: Database, ok: true };
    if (/doi\.org\//i.test(ref) || DOI_RE.test(ref)) return { label: "DOI", icon: BookOpen, ok: true };
    if (/pubmed\.ncbi\.nlm\.nih\.gov\//i.test(ref)) return { label: "PubMed", icon: BookOpen, ok: true };
    if (URL_RE.test(ref)) return { label: "Link", icon: Link2, ok: true };
    return { label: "Text", icon: Link2, ok: false };
}

/** Normalise what the user typed into the URL form stored in `references`. */
function normaliseReference(raw: string): string {
    const v = raw.trim();
    if (!v) return "";
    if (DOI_RE.test(v) && !/^https?:\/\//i.test(v)) return citationToReference("doi", v) ?? v;
    if (PMID_RE.test(v) && !/^https?:\/\//i.test(v)) return citationToReference("pubmedid", v.replace(/\/$/, "")) ?? v;
    return v;
}

function formatWhen(iso: string | undefined): string {
    if (!iso) return "—";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

type LinkedDataFile = { id: string; name: string; label?: string | null };

export default function EditDocumentModal({ isOpen, closeModal }: EditDocumentModalProps) {
    const { sourceVersion, selectedOmexId } = useOmexShell();
    const { omexData, setOmexData } = useOmexData();
    const { workspaces } = useWorkspaces();

    // Plate-reader files linked to this document. They are bundled into the
    // COMBINE archive on export (v1: `file_dict` → ./files/…; v2: also listed
    // in `references`), so the author can see what will travel with the doc.
    const [dataFiles, setDataFiles] = useState<LinkedDataFile[] | null>(null);
    useEffect(() => {
        if (!isOpen || !selectedOmexId) return;
        let cancelled = false;
        (async () => {
            try {
                const r = await fetch(`/api/files/enzymeml/${selectedOmexId}/spectrometer-links`, { credentials: "same-origin" });
                if (!r.ok) throw new Error(String(r.status));
                const links = (await r.json()) as { spectrometer_file_id: string; label?: string | null }[];
                const names = new Map<string, string>();
                for (const ws of workspaces ?? []) for (const f of (ws as { files?: { id: string; file_name: string }[] }).files ?? []) names.set(f.id, f.file_name);
                const seen = new Set<string>();
                const out: LinkedDataFile[] = [];
                for (const l of links) {
                    if (seen.has(l.spectrometer_file_id)) continue;
                    seen.add(l.spectrometer_file_id);
                    out.push({ id: l.spectrometer_file_id, name: names.get(l.spectrometer_file_id) ?? l.spectrometer_file_id, label: l.label });
                }
                if (!cancelled) setDataFiles(out);
            } catch {
                if (!cancelled) setDataFiles([]);
            }
        })();
        return () => { cancelled = true; };
    }, [isOpen, selectedOmexId, workspaces]);
    const doc = (omexData ?? {}) as RootMeta;
    const isV1 = sourceVersion === "v1";

    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [pubmedid, setPubmedid] = useState("");
    const [doi, setDoi] = useState("");
    const [url, setUrl] = useState("");
    const [references, setReferences] = useState<string[]>([]);
    const [draft, setDraft] = useState("");
    const [assayMethod, setAssayMethod] = useState("");
    const [analysisMethod, setAnalysisMethod] = useState("");
    const [calibration, setCalibration] = useState("");

    // Seed from the document whenever the dialog opens.
    useEffect(() => {
        if (!isOpen) return;
        setName(doc.name ?? "");
        setDescription(doc.description ?? "");
        setPubmedid(doc.pubmedid ?? "");
        setDoi(doc.doi ?? "");
        setUrl(doc.url ?? "");
        setReferences([...(doc.references ?? [])]);
        setDraft("");
        setAssayMethod(doc.strenda?.assay_method ?? "");
        setAnalysisMethod(doc.strenda?.analysis_method ?? "");
        setCalibration(doc.strenda?.instrument_calibration ?? "");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen]);

    const nameError = name.trim() ? null : "The document needs a name.";
    const draftNormalised = normaliseReference(draft);
    const draftInfo = draftNormalised ? describeReference(draftNormalised) : null;
    const draftDuplicate = draftNormalised !== "" && references.includes(draftNormalised);

    const addReference = () => {
        if (!draftNormalised || draftDuplicate) return;
        setReferences((prev) => [...prev, draftNormalised]);
        setDraft("");
    };
    const removeReference = (index: number) =>
        setReferences((prev) => prev.filter((_, i) => i !== index));

    const dirty = useMemo(() => {
        const same = (a: string | undefined, b: string) => (a ?? "") === b.trim();
        if (!same(doc.name, name) || !same(doc.description, description)) return true;
        if (isV1 && (!same(doc.pubmedid, pubmedid) || !same(doc.doi, doi) || !same(doc.url, url))) return true;
        if (
            !same(doc.strenda?.assay_method, assayMethod) ||
            !same(doc.strenda?.analysis_method, analysisMethod) ||
            !same(doc.strenda?.instrument_calibration, calibration)
        ) return true;
        const prev = doc.references ?? [];
        return prev.length !== references.length || prev.some((r, i) => r !== references[i]);
    }, [doc, name, description, pubmedid, doi, url, references, isV1, assayMethod, analysisMethod, calibration]);

    const save = () => {
        if (nameError) return;
        const next: RootMeta = {
            name: name.trim(),
            description: description.trim() || undefined,
            strenda: buildDocumentProvenance({
                assay_method: assayMethod,
                analysis_method: analysisMethod,
                instrument_calibration: calibration,
            }),
        };
        if (isV1) {
            next.pubmedid = pubmedid.trim() || undefined;
            next.doi = doi.trim() || undefined;
            next.url = url.trim() || undefined;
        } else {
            next.references = references;
        }
        setOmexData((prev: unknown) => {
            const base = { ...((prev as Record<string, unknown>) ?? {}) };
            for (const [k, v] of Object.entries(next)) {
                if (v === undefined) delete base[k];
                else base[k] = v;
            }
            return base as never;
        });
        toast.success("Document details saved");
        closeModal();
    };

    return (
        <Dialog open={isOpen} onOpenChange={(open) => !open && closeModal()}>
            <DialogContent size="md">
                <DialogHeader>
                    <DialogTitle>Document details</DialogTitle>
                    <DialogDescription>
                        Name, description and citations live at the root of the EnzymeML document
                        and travel with every export. The STRENDA provenance below does not.
                    </DialogDescription>
                </DialogHeader>
                <DialogBody>
                    <div className="flex flex-col gap-4">
                        <Field>
                            <FieldLabel htmlFor="doc-name">Name</FieldLabel>
                            <Input
                                id="doc-name"
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                placeholder="e.g. Lipase kinetics, batch 3"
                                aria-invalid={!!nameError}
                                autoFocus
                            />
                            {nameError ? (
                                <FieldDescription className="text-danger">{nameError}</FieldDescription>
                            ) : (
                                <FieldDescription>
                                    The file keeps its own name; this is the title inside the document.
                                </FieldDescription>
                            )}
                        </Field>

                        <Field>
                            <FieldLabel htmlFor="doc-description">Description</FieldLabel>
                            <Textarea
                                id="doc-description"
                                value={description}
                                onChange={(e) => setDescription(e.target.value)}
                                placeholder="What was studied, and under which conditions"
                                rows={3}
                            />
                        </Field>

                        <dl className="bg-raised text-muted-foreground grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-lg border px-3 py-2 text-[13px]">
                            <dt>Format</dt>
                            <dd className="font-data text-foreground">EnzymeML {sourceVersion ?? "v2"}{doc.version ? ` · ${doc.version}` : ""}</dd>
                            <dt>Created</dt>
                            <dd className="font-data text-foreground">{formatWhen(doc.created)}</dd>
                            <dt>Last modified</dt>
                            <dd className="font-data text-foreground">
                                {formatWhen(doc.modified)}
                                <span className="text-subtle-foreground ml-2 font-sans text-xs">stamped by the server on every change</span>
                            </dd>
                        </dl>

                        {isV1 ? (
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                                <Field>
                                    <FieldLabel htmlFor="doc-doi">DOI</FieldLabel>
                                    <Input id="doc-doi" className="font-data" value={doi} onChange={(e) => setDoi(e.target.value)} placeholder="10.1000/xyz123" />
                                </Field>
                                <Field>
                                    <FieldLabel htmlFor="doc-pubmedid">PubMed ID</FieldLabel>
                                    <Input id="doc-pubmedid" className="font-data" value={pubmedid} onChange={(e) => setPubmedid(e.target.value)} placeholder="12345678" />
                                </Field>
                                <Field>
                                    <FieldLabel htmlFor="doc-url">URL</FieldLabel>
                                    <Input id="doc-url" className="font-data" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
                                </Field>
                                <FieldDescription className="sm:col-span-3">
                                    EnzymeML v1 keeps one DOI, PubMed ID and URL at the root. Converting to v2 turns
                                    them into entries of the references list.
                                </FieldDescription>
                            </div>
                        ) : (
                            <Field>
                                <FieldLabel>References</FieldLabel>
                                <FieldDescription>
                                    Publications, databases and links. A DOI or PubMed ID becomes a resolvable
                                    link; plate-reader files linked to this document are listed here automatically.
                                </FieldDescription>
                                {references.length > 0 && (
                                    <ul className="divide-border-soft mt-1 divide-y rounded-lg border">
                                        {references.map((ref, i) => {
                                            const info = describeReference(ref);
                                            const Icon = info.icon;
                                            return (
                                                <li key={`${ref}-${i}`} className="flex items-center gap-2 px-2.5 py-1.5 text-[13px]">
                                                    <Icon className="text-subtle-foreground size-3.5 shrink-0" />
                                                    <span
                                                        className={cn(
                                                            "font-data rounded-sm border px-1.5 py-px text-[10px] font-semibold",
                                                            info.label === "Data file" ? "bg-brand-wash text-brand border-transparent" : "text-muted-foreground",
                                                        )}
                                                    >
                                                        {info.label}
                                                    </span>
                                                    {URL_RE.test(ref) ? (
                                                        <a href={ref} target="_blank" rel="noreferrer" className="font-data text-foreground min-w-0 flex-1 truncate underline-offset-4 hover:underline" title={ref}>
                                                            {ref}
                                                        </a>
                                                    ) : (
                                                        <span className="font-data text-foreground min-w-0 flex-1 truncate" title={ref}>{ref}</span>
                                                    )}
                                                    <Button type="button" variant="ghost" size="icon" className="text-muted-foreground hover:text-danger size-7" onClick={() => removeReference(i)} aria-label={`Remove reference ${ref}`}>
                                                        <Trash2 className="size-3.5" />
                                                    </Button>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                )}
                                <div className="mt-1 flex items-start gap-2">
                                    <div className="min-w-0 flex-1">
                                        <Input
                                            value={draft}
                                            onChange={(e) => setDraft(e.target.value)}
                                            onKeyDown={(e) => {
                                                if (e.key === "Enter") {
                                                    e.preventDefault();
                                                    addReference();
                                                }
                                            }}
                                            placeholder="DOI, PubMed ID or https://…"
                                            className="font-data"
                                            aria-label="New reference"
                                        />
                                        <p className={cn("mt-1 text-[11px]", draftInfo && !draftInfo.ok ? "text-warning" : "text-muted-foreground")}>
                                            {draftDuplicate
                                                ? "Already in the list."
                                                : draftInfo
                                                  ? draftInfo.ok
                                                      ? `Will be stored as ${draftNormalised}`
                                                      : "Not a DOI, PubMed ID or URL — it will be stored as plain text."
                                                  : "Press Enter or Add."}
                                        </p>
                                    </div>
                                    <Button type="button" variant="outline" size="sm" onClick={addReference} disabled={!draftNormalised || draftDuplicate} className="h-9 gap-1">
                                        <Plus className="size-3.5" /> Add
                                    </Button>
                                </div>
                            </Field>
                        )}

                        <Field>
                            <FieldLabel>Data files</FieldLabel>
                            <FieldDescription>
                                {isV1
                                    ? "Plate-reader files linked to this document are written into the COMBINE archive (./files/…) and registered in the document's file list when you export as OMEX."
                                    : "Plate-reader files linked to this document are listed in the references above and written into the COMBINE archive (./files/…) when you export as OMEX."}
                            </FieldDescription>
                            {dataFiles === null ? (
                                <p className="text-subtle-foreground text-[13px]">Loading…</p>
                            ) : dataFiles.length === 0 ? (
                                <p className="text-subtle-foreground text-[13px]">
                                    None linked yet — use “Link plate wells” on a measurement to attach one.
                                </p>
                            ) : (
                                <ul className="divide-border-soft mt-1 divide-y rounded-lg border">
                                    {dataFiles.map((f) => (
                                        <li key={f.id} className="flex items-center gap-2 px-2.5 py-1.5 text-[13px]">
                                            <Database className="text-subtle-foreground size-3.5 shrink-0" />
                                            <span className="font-data text-foreground min-w-0 flex-1 truncate" title={f.id}>{f.name}</span>
                                            {f.label && <span className="text-subtle-foreground truncate text-xs">{f.label}</span>}
                                            <span className="font-data text-subtle-foreground text-[11px]">./files/{f.name}</span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </Field>

                        <StrendaProvenanceSection subject="this experiment">
                            <Field>
                                <FieldLabel htmlFor="doc-assay-method">Assay method</FieldLabel>
                                <Textarea
                                    id="doc-assay-method"
                                    value={assayMethod}
                                    onChange={(e) => setAssayMethod(e.target.value)}
                                    placeholder="e.g. Continuous spectrophotometric assay following NADH at 340 nm; reaction started by adding enzyme"
                                    rows={3}
                                />
                                <FieldDescription>
                                    How the assay was run, in your words. The instrument and acquisition software
                                    are recorded automatically when plate-reader data are imported.
                                </FieldDescription>
                            </Field>
                            <Field>
                                <FieldLabel htmlFor="doc-analysis-method">Method of data analysis</FieldLabel>
                                <Textarea
                                    id="doc-analysis-method"
                                    value={analysisMethod}
                                    onChange={(e) => setAnalysisMethod(e.target.value)}
                                    placeholder="e.g. Initial rates from linear regression over the first 60 s; Michaelis–Menten fitted by non-linear least squares in …"
                                    rows={3}
                                />
                                <FieldDescription>
                                    How rates and kinetic constants were obtained: rate extraction, model, fitting
                                    software and weighting.
                                </FieldDescription>
                            </Field>
                            <Field>
                                <FieldLabel htmlFor="doc-calibration">Instrument calibration</FieldLabel>
                                <Textarea
                                    id="doc-calibration"
                                    value={calibration}
                                    onChange={(e) => setCalibration(e.target.value)}
                                    placeholder="e.g. Absorbance scale verified with NIST SRM 930e on 2026-11-01; path length corrected to 1 cm"
                                    rows={2}
                                />
                            </Field>
                        </StrendaProvenanceSection>
                    </div>
                </DialogBody>
                <DialogFooter>
                    <Button variant="outline" onClick={closeModal}>
                        Cancel
                    </Button>
                    <Button onClick={save} disabled={!!nameError || !dirty}>
                        Save
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
