// src/components/modals/PlateImportModal.tsx
//
// Adds stored plate-reader files to an EnzymeML document: one or many at once.
//
//  1. Files — pick from the workspace (skipped when the file is given).
//  2. Set up — either convert whole plates on the server (PlateImportWhole) or
//     assign chosen wells to species in the browser (PlateImportWells).
//
// Both end in `commit`, which links the files first and then adds measurements
// and data-file references in one edit: one revision, so one undo. Linking
// second, or letting the server write the references, would make a revision of
// its own and could refuse the save already on its way.

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, FileSpreadsheet, TriangleAlert } from "lucide-react";
import { toast } from "sonner";

import { FileSelectionList } from "@/components/common/FileSelectionList";
import { LoadError } from "@/components/common/LoadError";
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
import { Field, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useOmexData, useOmexShell } from "@/contexts/OmexContext";
import { useWorkspaces } from "@/contexts/WorkspacesContext";
import { useLatestRequest } from "@/hooks/use-latest-request";
import type { UnifiedPlateReaderOutput } from "@/types/spectrometer";
import { fetchOmexData, saveDocumentState } from "@/utils/api";
import { prepareLoadedOmexData } from "@/utils/enzymeml-adapter";
import {
    linkSpectrometerFiles,
    mapSpectrometerFiles,
    type FileMapping,
    type SpectrometerLinkInput,
} from "@/utils/kinetics-api";
import { EMPTY_SELECTION, selectOnly, type ListSelection } from "@/utils/list-selection";
import {
    differingObservables,
    fileLabels,
    isV2Doc,
    withReferences,
    type PlateDoc,
    type PlateFile,
} from "@/utils/plate-import";
import { LinksAudit } from "./spectrometer-shared";
import { useDocumentLinks, useSpectrometerLinks } from "./spectrometer-data";
import { PlateImportWells } from "./PlateImportWells";
import { PlateImportWhole } from "./PlateImportWhole";

export interface PlateFileOption extends PlateFile {
    /** Instrument. */
    type?: string;
}

/** The document the canvas has open: edits go through its context. */
interface OpenDocument {
    id: string;
    data: PlateDoc;
    canEdit: boolean;
    onChange: (updater: (prev: PlateDoc) => PlateDoc) => void;
}

interface PlateImportModalProps {
    open: boolean;
    onClose: () => void;
    /** Stored files to choose from. With `preloaded`, just that file. */
    files: PlateFileOption[];
    /** The structured export of the one file given, when already at hand. */
    preloaded?: UnifiedPlateReaderOutput;
    /** Without it the user picks a document of the workspace. */
    openDocument?: OpenDocument;
    workspaceId?: string | null;
}

/** An edit of the target document; `error` leaves the document alone. */
export interface PlateEdit {
    links: SpectrometerLinkInput[];
    apply: (doc: PlateDoc) => { doc: PlateDoc; error?: string };
}

/** What the two panels share. */
export interface PlatePanelProps {
    active: boolean;
    files: PlateFileOption[];
    labels: Map<string, string>;
    targetDoc: PlateDoc | null;
    canEdit: boolean;
    busy: boolean;
    setBusy: (busy: boolean) => void;
    /** Resolves to whether the edit went in. */
    commit: (edit: PlateEdit) => Promise<boolean>;
    onClose: () => void;
    /** Goes above the panel's own fields. */
    children: React.ReactNode;
    /** Goes below them. */
    after: React.ReactNode;
}

const NO_DOC_ID = "";

const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

/** The dialog for the document open on the canvas. */
export function PlateImportForOpenDocument({
    onClose,
    files,
}: {
    onClose: () => void;
    files: PlateFileOption[];
}) {
    const { selectedOmexId } = useOmexShell();
    const { omexData, setOmexData, accessLevel } = useOmexData();
    const { active_workspace } = useWorkspaces();
    const openDocument = useMemo<OpenDocument | undefined>(
        () =>
            selectedOmexId && omexData
                ? {
                      id: selectedOmexId,
                      data: omexData as unknown as PlateDoc,
                      canEdit: accessLevel !== "view",
                      onChange: (updater) =>
                          setOmexData((prev: unknown) => updater(prev as PlateDoc) as never),
                  }
                : undefined,
        [selectedOmexId, omexData, accessLevel, setOmexData],
    );
    return (
        <PlateImportModal
            open
            onClose={onClose}
            files={files}
            openDocument={openDocument}
            workspaceId={active_workspace}
        />
    );
}

export default function PlateImportModal({ open, onClose, ...rest }: PlateImportModalProps) {
    const [busy, setBusy] = useState(false);
    return (
        <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
            <DialogContent size="lg" id="plate-import-modal">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <FileSpreadsheet className="size-4" />
                        Add plate-reader data
                    </DialogTitle>
                    <DialogDescription>
                        Convert whole plates, or assign chosen wells to species. A plate reader records where and how
                        much, never what, so the species are yours to name.
                    </DialogDescription>
                </DialogHeader>
                {/* Mounted only while open, so every opening starts afresh. */}
                <PlateImport {...rest} onClose={onClose} busy={busy} setBusy={setBusy} />
            </DialogContent>
        </Dialog>
    );
}

function PlateImport({
    onClose,
    files,
    preloaded,
    openDocument,
    workspaceId,
    busy,
    setBusy,
}: Omit<PlateImportModalProps, "open"> & { busy: boolean; setBusy: (busy: boolean) => void }) {
    const { workspaces } = useWorkspaces();

    // ── files ──
    const [selection, setSelection] = useState<ListSelection>(() =>
        files.length === 1 ? selectOnly(files[0].id) : EMPTY_SELECTION,
    );
    const [step, setStep] = useState<"files" | "setup">(preloaded ? "setup" : "files");
    const selected = useMemo(() => files.filter((f) => selection.selected.has(f.id)), [files, selection]);
    const labels = useMemo(() => fileLabels(selected), [selected]);
    const inSetup = step === "setup" && selected.length > 0;

    const leaveOut = (ids: string[]) =>
        setSelection((prev) => {
            const rest = new Set(prev.selected);
            for (const id of ids) rest.delete(id);
            return { selected: rest, base: rest, anchor: null, active: prev.active };
        });

    // ── target document ──
    const [pickedId, setPickedId] = useState(NO_DOC_ID);
    const [pickedDoc, setPickedDoc] = useState<PlateDoc | null>(null);
    const [docFailed, setDocFailed] = useState(false);
    const beginDocLoad = useLatestRequest();
    const targetId = openDocument?.id ?? pickedId;
    const targetDoc = openDocument ? openDocument.data : pickedDoc;

    const loadPicked = useCallback(
        async (id: string) => {
            const isCurrent = beginDocLoad();
            setPickedId(id);
            setPickedDoc(null);
            setDocFailed(false);
            try {
                const { data } = prepareLoadedOmexData(await fetchOmexData(id));
                if (isCurrent()) setPickedDoc(data);
            } catch {
                if (isCurrent()) setDocFailed(true);
            }
        },
        [beginDocLoad],
    );

    const documents = useMemo(() => {
        const scoped = workspaceId ? workspaces?.filter((w) => w.id === workspaceId) : undefined;
        const pool = scoped?.length ? scoped : (workspaces ?? []);
        const byId = new Map(
            pool.flatMap((ws) => ws.files.filter((f) => f.is_enzymeml).map((f) => [f.id, f.file_name || f.id])),
        );
        return [...byId];
    }, [workspaces, workspaceId]);

    // ── whole plates or wells ──
    const [chosenMode, setMode] = useState<"whole" | "wells" | null>(null);
    const mode = chosenMode ?? (preloaded || (targetDoc && !isV2Doc(targetDoc)) ? "wells" : "whole");

    // ── what each file holds ──
    const [inspections, setInspections] = useState<Map<string, FileMapping>>(new Map());
    const [inspecting, setInspecting] = useState(false);
    const beginInspect = useLatestRequest();
    const inspect = useCallback(
        async (ids: string[]) => {
            const isCurrent = beginInspect();
            setInspecting(true);
            const found = await mapSpectrometerFiles(
                ids.map((specId) => ({ specId, request: { include_document: false } })),
            );
            if (!isCurrent()) return;
            setInspections((prev) => new Map([...prev, ...found]));
            setInspecting(false);
        },
        [beginInspect],
    );
    const wantsInspection = inSetup && (mode === "whole" || selected.length > 1);
    useEffect(() => {
        if (!wantsInspection) return;
        const missing = selected.filter((f) => !inspections.has(f.id)).map((f) => f.id);
        if (missing.length > 0) void inspect(missing);
        // Runs once per selection; `inspections` grows as a result of it.
    }, [wantsInspection, selected, inspect]); // eslint-disable-line react-hooks/exhaustive-deps

    // ── links ──
    const docLinks = useDocumentLinks(targetId);
    const onlyFile = inSetup && selected.length === 1 ? selected[0].id : "";
    const fileLinks = useSpectrometerLinks(onlyFile, true);
    const linkedIds = useMemo(() => new Set(docLinks.links.map((l) => l.spectrometer_file_id)), [docLinks.links]);
    const linked = selected.filter((f) => linkedIds.has(f.id));

    const { common, differing } = useMemo(
        () =>
            differingObservables(
                selected.flatMap((f) => {
                    const species = inspections.get(f.id)?.result?.species;
                    return species ? [{ id: f.id, species }] : [];
                }),
            ),
        [selected, inspections],
    );

    const commit = useCallback(
        async ({ links, apply }: PlateEdit): Promise<boolean> => {
            if (!targetId || !targetDoc) return false;
            setBusy(true);
            try {
                // Anything picked from the list may have been edited since.
                const current = openDocument
                    ? openDocument.data
                    : prepareLoadedOmexData(await fetchOmexData(targetId)).data;
                const trial = apply(current);
                if (trial.error) {
                    toast.error(trial.error);
                    return false;
                }
                const references = await linkSpectrometerFiles(targetId, links, false);
                if (openDocument) {
                    openDocument.onChange((prev) => {
                        const next = apply(prev);
                        return next.error ? prev : withReferences(next.doc, references);
                    });
                } else {
                    const next = withReferences(trial.doc, references);
                    await saveDocumentState(targetId, next);
                    setPickedDoc(next);
                }
                void docLinks.fetchLinks();
                void fileLinks.fetchLinks();
                return true;
            } catch (err) {
                toast.error(errorText(err, "Could not add the plate data."));
                return false;
            } finally {
                setBusy(false);
            }
        },
        [targetId, targetDoc, openDocument, docLinks.fetchLinks, fileLinks.fetchLinks, setBusy], // eslint-disable-line react-hooks/exhaustive-deps
    );

    const documentName = (id: string) => {
        for (const ws of workspaces ?? []) {
            const file = ws.files.find((f) => f.id === id);
            if (file?.file_name) return file.file_name;
        }
        return id;
    };

    const nameOf = (id: string) => files.find((f) => f.id === id)?.file_name ?? id;

    const above = (
        <>
            {!preloaded && (
                <div className="flex items-center gap-2 text-[13px]">
                    <span className="min-w-0 flex-1 truncate" title={selected.map((f) => f.file_name).join(", ")}>
                        <span className="font-semibold">
                            {selected.length} file{selected.length === 1 ? "" : "s"}
                        </span>{" "}
                        <span className="text-subtle-foreground">
                            {selected.map((f) => f.file_name ?? f.id).join(", ")}
                        </span>
                    </span>
                    <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => setStep("files")}>
                        <ArrowLeft />
                        Change files
                    </Button>
                </div>
            )}

            {!openDocument && (
                <Field>
                    <FieldLabel htmlFor="plate-target">EnzymeML document</FieldLabel>
                    <Select value={pickedId} onValueChange={(id) => void loadPicked(id)} disabled={busy}>
                        <SelectTrigger id="plate-target">
                            <SelectValue placeholder="Select document…" />
                        </SelectTrigger>
                        <SelectContent>
                            {documents.length === 0 ? (
                                <SelectItem value="__none" disabled>No EnzymeML files available</SelectItem>
                            ) : (
                                documents.map(([id, name]) => (
                                    <SelectItem key={id} value={id}>{name}</SelectItem>
                                ))
                            )}
                        </SelectContent>
                    </Select>
                    {docFailed ? (
                        <LoadError message="Could not load this document." onRetry={() => void loadPicked(pickedId)} />
                    ) : (
                        pickedId && !pickedDoc && (
                            <p className="text-muted-foreground flex items-center gap-2 text-xs">
                                <Spinner className="size-3.5" /> Loading document…
                            </p>
                        )
                    )}
                </Field>
            )}

            {linked.length > 0 && (
                <Notice
                    action={
                        linked.length < selected.length && (
                            <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => leaveOut(linked.map((f) => f.id))}>
                                Leave out {linked.length}
                            </Button>
                        )
                    }
                >
                    Already linked to this document: {linked.map((f) => f.file_name ?? f.id).join(", ")}. Adding{" "}
                    {linked.length === 1 ? "it" : "them"} again adds the measurements a second time.
                </Notice>
            )}
            {differing.size > 0 && (
                <Notice
                    action={
                        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => leaveOut([...differing.keys()])}>
                            Leave out {differing.size}
                        </Button>
                    }
                >
                    Not the same readings in every file. Most have {common.join(", ")}; but{" "}
                    {[...differing].map(([id, species]) => `${nameOf(id)} has ${species.join(", ") || "none"}`).join("; ")}.
                </Notice>
            )}

            <Tabs value={mode} onValueChange={(v) => setMode(v as "whole" | "wells")}>
                <TabsList className="w-full" aria-label="What to add">
                    <TabsTrigger value="whole" disabled={busy}>Whole plate{selected.length === 1 ? "" : "s"}</TabsTrigger>
                    <TabsTrigger value="wells" disabled={busy}>Choose wells</TabsTrigger>
                </TabsList>
            </Tabs>
        </>
    );

    const after = onlyFile ? (
        <LinksAudit
            links={fileLinks.links}
            loadingLinks={fileLinks.loadingLinks}
            nameLink={(link) => documentName(link.omex_file_id)}
            onDelete={(id) => void fileLinks.deleteLink(id).then(docLinks.fetchLinks)}
            deletingId={fileLinks.deletingId}
        />
    ) : (
        <LinksAudit
            links={docLinks.links.filter((l) => selection.selected.has(l.spectrometer_file_id))}
            loadingLinks={docLinks.loadingLinks}
            nameLink={(link) => nameOf(link.spectrometer_file_id)}
            onDelete={(id) => void docLinks.deleteLink(id)}
            deletingId={docLinks.deletingId}
        />
    );

    const panel = {
        files: selected,
        labels,
        targetDoc,
        canEdit: openDocument?.canEdit ?? true,
        busy,
        setBusy,
        commit,
        onClose,
        children: above,
        after,
    };

    return (
        <>
            {!inSetup && (
                <>
                    <DialogBody>
                        {files.length === 0 ? (
                            <p className="text-subtle-foreground text-sm">
                                No plate-reader files in this workspace yet. Upload some from Import → Plate reader.
                            </p>
                        ) : (
                            <FileSelectionList
                                label="Plate-reader files in this workspace"
                                files={files.map((f) => ({
                                    id: f.id,
                                    name: f.file_name ?? f.id,
                                    note: [f.type, linkedIds.has(f.id) ? "already linked" : null].filter(Boolean).join(" · "),
                                }))}
                                selection={selection}
                                onSelectionChange={setSelection}
                                onConfirm={() => setStep("setup")}
                            />
                        )}
                    </DialogBody>
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={onClose}>Close</Button>
                        <Button type="button" disabled={selected.length === 0} onClick={() => setStep("setup")}>
                            Continue{selected.length > 0 && ` with ${selected.length} file${selected.length === 1 ? "" : "s"}`}
                        </Button>
                    </DialogFooter>
                </>
            )}
            {/* Both stay mounted, so switching between them keeps what was set up. */}
            <PlateImportWhole
                {...panel}
                active={inSetup && mode === "whole"}
                inspections={inspections}
                inspecting={inspecting}
                onInspect={inspect}
                workspaceId={workspaceId ?? null}
            />
            <PlateImportWells {...panel} active={inSetup && mode === "wells"} preloaded={preloaded} />
        </>
    );
}

function Notice({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
    return (
        <div role="status" className="bg-warning-wash ring-state flex items-start gap-2 rounded-lg px-3 py-2.5 text-xs">
            <TriangleAlert className="text-warning mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0 flex-1">{children}</span>
            {action}
        </div>
    );
}
