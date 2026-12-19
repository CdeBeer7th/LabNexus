import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useDropzone, type Accept, type FileRejection } from "react-dropzone";
import {
    CheckCircle2,
    Clock,
    FileArchive,
    FileJson,
    MinusCircle,
    Radio,
    Table2,
    TriangleAlert,
    Upload,
    type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { SpectrometerUploadResult } from "@/types/spectrometer";
import { checkSpectrometerDuplicates, InstrumentMismatchError } from "@/utils/kinetics-api";
import { EMPTY_SELECTION, keepListed, selectAll, type ListSelection } from "@/utils/list-selection";
import { findClashes, sha256Hex, type Clash } from "@/utils/upload-clashes";
import { UploadClashReview } from "./UploadClashReview";
import { FileSelectionList } from "./FileSelectionList";

export type UploadHandler = (formData: FormData) => void | Promise<unknown>;

interface FileDropzoneProps {
    onUpload?: UploadHandler;
    /** Called with raw files when handling multi-file drops/selections. */
    onFiles?: (files: File[], rejections: FileRejection[]) => void | Promise<unknown>;
    /** react-dropzone accept map; omit to accept anything. */
    accept?: Accept;
    /** Allow selecting or dropping multiple files at once. */
    multiple?: boolean;
    icon?: LucideIcon;
    /** Resting label, e.g. "Drop an OMEX archive". */
    label: string;
    /** Accepted extensions / size hint shown under the label. */
    hint?: ReactNode;
    /** Show a spinner instead of the prompt while the upload runs. */
    busy?: boolean;
    busyLabel?: string;
    /** Extra fields appended to the FormData before `onUpload`. */
    extraFields?: Record<string, string>;
    className?: string;
    compact?: boolean;
}

/**
 * The one dropzone. Every import surface — OMEX, JSON, JSON-LD, plate-reader
 * spreadsheets — is this component with a different `accept` and label.
 */
export function FileDropzone({
    onUpload,
    onFiles,
    accept,
    multiple = false,
    icon: Icon = Upload,
    label,
    hint,
    busy = false,
    busyLabel = "Uploading…",
    extraFields,
    className,
    compact = false,
}: FileDropzoneProps) {
    const onDrop = useCallback(
        (acceptedFiles: File[], fileRejections: FileRejection[]) => {
            if (onFiles) {
                if (acceptedFiles.length === 0 && fileRejections.length === 0) return;
                void onFiles(acceptedFiles, fileRejections);
                return;
            }
            if (acceptedFiles.length === 0 || !onUpload) return;
            const formData = new FormData();
            formData.append("file", acceptedFiles[0]);
            for (const [k, v] of Object.entries(extraFields ?? {})) formData.append(k, v);
            void onUpload(formData);
        },
        [onFiles, onUpload, extraFields],
    );

    const { getRootProps, getInputProps, isDragActive, isDragReject } = useDropzone({
        onDrop,
        accept,
        multiple,
        disabled: busy,
    });

    return (
        <div
            {...getRootProps()}
            className={cn(
                "bg-card flex cursor-pointer flex-col items-center justify-center gap-2.5 rounded-xl border-2 border-dashed text-center transition-colors",
                compact ? "px-4 py-6" : "px-6 py-8",
                isDragActive && !isDragReject && "border-brand bg-brand-wash",
                isDragReject && "border-danger bg-danger-wash",
                !isDragActive && "hover:border-brand/60",
                busy && "cursor-progress opacity-70",
                className,
            )}
            aria-busy={busy}
        >
            <input {...getInputProps()} />
            <span
                className={cn(
                    "bg-brand-wash text-brand flex items-center justify-center rounded-xl",
                    compact ? "size-10" : "size-11",
                )}
            >
                {busy ? <Spinner className="size-5" /> : <Icon className="size-5" />}
            </span>
            <span className={cn("font-semibold", compact ? "text-sm" : "text-[15px]")}>
                {busy
                    ? busyLabel
                    : isDragReject
                      ? multiple
                          ? "One or more files aren't accepted here"
                          : "That file type isn't accepted here"
                      : isDragActive
                        ? "Drop to upload"
                        : label}
            </span>
            {hint && <span className="text-subtle-foreground text-[13px]">{hint}</span>}
        </div>
    );
}

// ── Thin named wrappers kept for the existing import surfaces ──

const OMEX_ACCEPT: Accept = {
    "application/zip": [".omex"],
    "application/octet-stream": [".omex"],
};
const JSON_ACCEPT: Accept = { "application/json": [".json"] };
const JSON_LD_ACCEPT: Accept = { "application/json": [".json", ".jsonld"], "application/ld+json": [".jsonld"] };

type WrapperProps = { onUpload: UploadHandler; busy?: boolean; compact?: boolean };

export const OmexFileUpload = ({ onUpload, busy, compact }: WrapperProps) => (
    <FileDropzone
        onUpload={onUpload}
        accept={OMEX_ACCEPT}
        icon={FileArchive}
        label="Drop an OMEX archive"
        hint=".omex · parsed with PyEnzyme v1"
        busy={busy}
        compact={compact}
    />
);

export const Omex2FileUpload = ({ onUpload, busy, compact }: WrapperProps) => (
    <FileDropzone
        onUpload={onUpload}
        accept={OMEX_ACCEPT}
        icon={FileArchive}
        label="Drop an OMEX archive"
        hint=".omex · v2-native or SBML-master"
        busy={busy}
        compact={compact}
    />
);

export const EnzymeMLJsonUpload = ({ onUpload, busy, compact }: WrapperProps) => (
    <FileDropzone
        onUpload={onUpload}
        accept={JSON_ACCEPT}
        icon={FileJson}
        label="Drop an EnzymeML v1 JSON document"
        hint=".json"
        busy={busy}
        compact={compact}
    />
);

export const EnzymeML2JsonUpload = ({ onUpload, busy, compact }: WrapperProps) => (
    <FileDropzone
        onUpload={onUpload}
        accept={JSON_LD_ACCEPT}
        icon={FileJson}
        label="Drop EnzymeML v2 JSON or JSON-LD"
        hint=".json · .jsonld"
        busy={busy}
        compact={compact}
    />
);

// ── Plate-reader spreadsheets ──

export interface InstrumentOption {
    /** Value sent to the parser registry (`model` form field). */
    value: string;
    label: string;
    software?: string;
    ext: ".xlsx" | ".txt";
}

/** Mirrors labnexus_server/web/api/spectrometers/schema.py's SpectrometerModel enum. */
export const INSTRUMENTS: InstrumentOption[] = [
    { value: "ThermoFischer Multiskan SkyHigh", label: "ThermoFischer Multiskan SkyHigh", software: "SkanIt", ext: ".xlsx" },
    { value: "ThermoFischer Multiskan Spectrum 1500", label: "ThermoFischer Multiskan Spectrum 1500", software: "SkanIt", ext: ".txt" },
    { value: "Tecan Spark", label: "Tecan Spark", software: "raw export", ext: ".xlsx" },
    { value: "Tecan Spark (SparkControl)", label: "Tecan Spark", software: "SparkControl", ext: ".xlsx" },
    { value: "Tecan Magellan", label: "Tecan Spark", software: "Magellan", ext: ".xlsx" },
    { value: "BMG Labtech SPECTROStar Nano", label: "BMG Labtech SPECTROStar Nano", software: "Reader Control / MARS", ext: ".xlsx" },
    { value: "Molecular Devices SpectraMax 190", label: "Molecular Devices SpectraMax 190", software: "SoftMax Pro GxP", ext: ".txt" },
    { value: "Agilent Biotek Epoch 2", label: "Agilent Biotek Epoch 2", software: "raw report", ext: ".xlsx" },
];

const XLSX_ACCEPT: Accept = {
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
    "application/vnd.ms-excel": [".xls"],
};
const TXT_ACCEPT: Accept = { "text/plain": [".txt"] };

function instrumentLabel(value: string | null | undefined): string {
    const i = INSTRUMENTS.find((opt) => opt.value === value);
    if (!i) return value ?? "an unknown instrument";
    return i.software ? `${i.label} (${i.software})` : i.label;
}

/** A sniff that contradicts the chosen reader, held until the user decides. */
interface InstrumentMismatch {
    fileName: string;
    detected: string;
    evidence: string;
    attemptedModel: string;
    remainingCount: number;
}

type MismatchDecision =
    | { action: "use_all"; model: string }
    | { action: "use_one"; model: string }
    | { action: "keep" }
    | { action: "skip" }
    | { action: "cancel_all" };

type QueueItemStatus =
    | "pending"
    | "mismatch"
    | "uploading"
    | "done"
    | "error"
    | "skipped";

interface QueueItem {
    id: string;
    fileName: string;
    status: QueueItemStatus;
    error?: string;
}

export interface SpecUploadFailure {
    fileName: string;
    error: string;
}

/** A file on the list, waiting to be selected and imported. */
interface StagedFile {
    id: string;
    file: File;
    /** Folder it was dropped from, with a trailing slash; empty for loose files. */
    folder: string;
}

function stageFile(file: File): StagedFile {
    // react-dropzone sets `path`: "/folder/name" for a dropped folder, "./name" otherwise.
    const path = ((file as File & { path?: string }).path ?? file.name).replace(/^\.?\//, "");
    const folder = path.slice(0, path.lastIndexOf("/") + 1);
    return { id: `${path}|${file.name}|${file.size}|${file.lastModified}`, file, folder };
}

function extensionMatches(fileName: string, ext: InstrumentOption["ext"]): boolean {
    const name = fileName.toLowerCase();
    return name.endsWith(ext) || (ext === ".xlsx" && name.endsWith(".xls"));
}

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** Clashes of a checked selection, held until the user decides. */
interface ClashReview {
    files: StagedFile[];
    clashes: Map<string, Clash>;
    takenNames: string[];
    namesOnly: boolean;
}

export interface SpectrophotometricUploadProps {
    /** Workspace the files go to; duplicates are looked up in it. */
    workspaceId: string;
    /** Rejects with `InstrumentMismatchError` when the server refuses the reader. */
    onUploadFile: (formData: FormData) => Promise<SpectrometerUploadResult>;
    onBatchComplete?: (
        results: SpectrometerUploadResult[],
        failures: SpecUploadFailure[],
    ) => void;
    busy?: boolean;
    defaultModel?: string;
}

function queueStatusText(item: QueueItem): string {
    switch (item.status) {
        case "pending":
            return "Queued";
        case "mismatch":
            return "Needs confirmation";
        case "uploading":
            return "Parsing…";
        case "done":
            return "Parsed";
        case "skipped":
            return "Skipped";
        case "error":
            return item.error || "Failed";
    }
}

/**
 * Batch import of plate-reader exports: collect files, select some, check the
 * selection for duplicates and name clashes, then upload one after another. A
 * single file dropped on an empty list skips the selection step.
 */
export const SpectrophotometricUpload = ({
    workspaceId,
    onUploadFile,
    onBatchComplete,
    busy,
    defaultModel = "ThermoFischer Multiskan SkyHigh",
}: SpectrophotometricUploadProps) => {
    const [selectedModel, setSelectedModel] = useState(defaultModel);
    const activeModelRef = useRef(defaultModel);
    const [running, setRunning] = useState(false);
    const [queue, setQueue] = useState<QueueItem[]>([]);
    const [staged, setStaged] = useState<StagedFile[]>([]);
    const [selection, setSelection] = useState<ListSelection>(EMPTY_SELECTION);
    /** About files that did not make it onto the list. */
    const [notice, setNotice] = useState<string | null>(null);
    const [checking, setChecking] = useState(false);
    const [checkError, setCheckError] = useState<string | null>(null);
    const [review, setReview] = useState<ClashReview | null>(null);
    const [mismatch, setMismatch] = useState<InstrumentMismatch | null>(null);
    const mismatchResolverRef = useRef<((decision: MismatchDecision) => void) | null>(null);
    const mountedRef = useRef(true);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            mismatchResolverRef.current?.({ action: "cancel_all" });
            mismatchResolverRef.current = null;
        };
    }, []);

    const handleModelChange = useCallback((model: string) => {
        activeModelRef.current = model;
        setSelectedModel(model);
    }, []);

    const instrument = INSTRUMENTS.find((i) => i.value === selectedModel) ?? INSTRUMENTS[0];
    const accept = instrument.ext === ".xlsx" ? XLSX_ACCEPT : TXT_ACCEPT;

    const updateQueueItem = useCallback((id: string, patch: Partial<QueueItem>) => {
        if (!mountedRef.current) return;
        setQueue((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
    }, []);

    const waitForMismatchDecision = useCallback(
        () =>
            new Promise<MismatchDecision>((resolve) => {
                mismatchResolverRef.current = resolve;
            }),
        [],
    );

    const resolveMismatch = useCallback((decision: MismatchDecision) => {
        const resolver = mismatchResolverRef.current;
        mismatchResolverRef.current = null;
        setMismatch(null);
        resolver?.(decision);
    }, []);

    // Every xlsx-capable reader shares the same extensions, so a wrong pick
    // cannot be told from the file name, and one that parses would put plausible
    // but wrong numbers into the workspace. `reject_mismatch` has the server
    // refuse such a file instead of storing it, and the user decides here.
    const runBatch = useCallback(
        async (batch: { id: string; file: File; name: string }[], skippedIds: string[]) => {
            setMismatch(null);
            setQueue(batch.map(({ id, name }) => ({ id, fileName: name, status: "pending" })));
            setRunning(true);

            const succeeded: SpectrometerUploadResult[] = [];
            const failures: SpecUploadFailure[] = [];
            const doneIds = new Set<string>();
            const failedIds: string[] = [];
            let cancelledAll = false;

            for (let i = 0; i < batch.length && !cancelledAll; i++) {
                const { id, file, name } = batch[i];
                let model = activeModelRef.current;
                let settled = false; // the user has confirmed the reader for this file

                for (;;) {
                    updateQueueItem(id, { status: "uploading" });
                    const formData = new FormData();
                    formData.append("file", file, name);
                    formData.append("model", model);
                    if (!settled) formData.append("reject_mismatch", "true");

                    try {
                        const result = await onUploadFile(formData);
                        if (!mountedRef.current) return;
                        succeeded.push(result);
                        doneIds.add(id);
                        updateQueueItem(id, { status: "done" });
                        break;
                    } catch (err: unknown) {
                        if (!mountedRef.current) return;
                        if (!(err instanceof InstrumentMismatchError) || settled) {
                            const message =
                                (err as { message?: string } | null)?.message ||
                                "Upload failed. Please check the file format.";
                            failures.push({ fileName: name, error: message });
                            failedIds.push(id);
                            updateQueueItem(id, { status: "error", error: message });
                            break;
                        }
                        settled = true;
                        const detected = err.sniff.instrument;
                        // A reader this page does not offer: keep the user's choice.
                        if (!detected || !INSTRUMENTS.some((opt) => opt.value === detected)) continue;

                        updateQueueItem(id, { status: "mismatch" });
                        setMismatch({
                            fileName: name,
                            detected,
                            evidence: err.sniff.evidence,
                            attemptedModel: model,
                            remainingCount: batch.length - 1 - i,
                        });
                        const decision = await waitForMismatchDecision();
                        if (!mountedRef.current) return;

                        if (decision.action === "cancel_all") {
                            cancelledAll = true;
                            for (const rest of batch.slice(i)) updateQueueItem(rest.id, { status: "skipped" });
                            break;
                        }
                        if (decision.action === "skip") {
                            updateQueueItem(id, { status: "skipped" });
                            break;
                        }
                        if (decision.action !== "keep") {
                            model = decision.model;
                            if (decision.action === "use_all" || batch.length === 1) handleModelChange(model);
                        }
                    }
                }
            }

            // What was not imported stays on the list. Failed files stay
            // selected for another try; duplicates the user skipped do not.
            const attempted = new Set([...batch.map((f) => f.id), ...skippedIds]);
            const failed = new Set(failedIds);
            setStaged((prev) => prev.filter((f) => !doneIds.has(f.id)));
            setSelection((prev) =>
                selectAll(
                    prev,
                    [...prev.selected].filter(
                        (id) => !doneIds.has(id) && (cancelledAll || failed.has(id) || !attempted.has(id)),
                    ),
                ),
            );
            setMismatch(null);
            setRunning(false);
            if (doneIds.size === batch.length) setQueue([]);
            if (succeeded.length > 0 || failures.length > 0) onBatchComplete?.(succeeded, failures);
        },
        [updateQueueItem, waitForMismatchDecision, handleModelChange, onUploadFile, onBatchComplete],
    );

    /** Look the files up in the workspace, then import them or ask about clashes. */
    const checkAndImport = async (files: StagedFile[]) => {
        if (files.length === 0 || checking || running) return;
        setQueue([]);
        setCheckError(null);
        setChecking(true);
        try {
            const hashed: { id: string; name: string; size: number; sha256: string | null }[] = [];
            for (const { id, file } of files) {
                const sha256 = await sha256Hex(file).catch(() => {
                    throw new Error(`Could not read ${file.name}. Was it moved or changed? Add it again.`);
                });
                if (!mountedRef.current) return;
                hashed.push({ id, name: file.name, size: file.size, sha256 });
            }
            const check = await checkSpectrometerDuplicates(
                workspaceId,
                hashed.flatMap(({ size, sha256 }) => (sha256 ? [{ size, sha256 }] : [])),
            );
            if (!mountedRef.current) return;
            const clashes = findClashes(hashed, check);
            if (clashes.size > 0) {
                setReview({
                    files,
                    clashes,
                    takenNames: check.file_names,
                    namesOnly: hashed.some((f) => f.sha256 === null),
                });
            } else {
                void runBatch(files.map(({ id, file }) => ({ id, file, name: file.name })), []);
            }
        } catch (err: unknown) {
            if (!mountedRef.current) return;
            const reason = err instanceof Error ? err.message : String(err);
            setCheckError(`The duplicate check failed, so nothing was uploaded. ${reason}`);
        } finally {
            if (mountedRef.current) setChecking(false);
        }
    };

    const handleReviewConfirm = (names: Map<string, string>, skipped: string[]) => {
        if (!review) return;
        const batch = review.files.flatMap(({ id, file }) => {
            const name = names.get(id);
            return name === undefined ? [] : [{ id, file, name }];
        });
        setReview(null);
        void runBatch(batch, skipped);
    };

    const handleFiles = (accepted: File[], rejections: FileRejection[]) => {
        const known = new Set(staged.map((f) => f.id));
        const added: StagedFile[] = [];
        for (const entry of accepted.map(stageFile)) {
            if (known.has(entry.id)) continue;
            known.add(entry.id);
            added.push(entry);
        }
        const repeated = accepted.length - added.length;
        setNotice(
            [
                rejections.length > 0 &&
                    `${plural(rejections.length, "file")} not added, wrong type for ${instrument.label} (${instrument.ext}): ${rejections.map((r) => r.file.name).join(", ")}.`,
                repeated > 0 && `${plural(repeated, "file")} already on the list.`,
            ]
                .filter(Boolean)
                .join(" ") || null,
        );
        setCheckError(null);
        setQueue([]);
        if (added.length === 0) return;

        const addedIds = added.map((f) => f.id);
        setStaged([...staged, ...added]);
        setSelection((prev) => selectAll(prev, [...prev.selected, ...addedIds]));
        if (staged.length === 0 && added.length === 1) void checkAndImport(added);
    };

    const handleRemove = (ids: string[]) => {
        const gone = new Set(ids);
        const rest = staged.filter((f) => !gone.has(f.id));
        setStaged(rest);
        setSelection((prev) => keepListed(prev, rest.map((f) => f.id)));
        setCheckError(null);
        if (rest.length === 0) setNotice(null);
    };

    const toImport = staged.filter(
        (f) => selection.selected.has(f.id) && extensionMatches(f.file.name, instrument.ext),
    );

    const activeIdx = queue.findIndex(
        (item) => item.status === "mismatch" || item.status === "uploading",
    );
    const activeItem = activeIdx >= 0 ? queue[activeIdx] : null;
    const busyLabel = checking
        ? "Checking for duplicates…"
        : mismatch
          ? "Waiting for instrument confirmation…"
          : activeItem && queue.length > 1
            ? `(${activeIdx + 1}/${queue.length}) Parsing ${activeItem.fileName}…`
            : "Parsing plate data…";
    const locked = busy || running || checking;

    return (
        <div className="flex flex-col gap-3.5">
            <div className="flex flex-col gap-1.5">
                <label htmlFor="instrument-model" className="text-[13px] font-semibold">
                    Instrument
                </label>
                <Select value={selectedModel} onValueChange={handleModelChange} disabled={locked || review !== null}>
                    <SelectTrigger id="instrument-model" className="bg-card h-10 w-full shadow-card [&_svg:not([class*='text-'])]:text-subtle-foreground">
                        <Radio className="size-4 shrink-0" />
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {INSTRUMENTS.map((i) => (
                            <SelectItem key={i.value} value={i.value}>
                                <span className="flex w-full items-center gap-3">
                                    <span className="truncate">
                                        {i.label}
                                        {i.software && (
                                            <span className="text-subtle-foreground"> · {i.software}</span>
                                        )}
                                    </span>
                                    <span className="font-data text-subtle-foreground ml-auto text-xs">{i.ext}</span>
                                </span>
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <p className="text-subtle-foreground text-xs">
                    {INSTRUMENTS.length} supported readers. The accepted extension follows the reader, so a wrong
                    file is rejected before upload.
                </p>
            </div>
            {review ? (
                <UploadClashReview
                    files={review.files.map(({ id, file }) => ({ id, name: file.name }))}
                    clashes={review.clashes}
                    takenNames={review.takenNames}
                    namesOnly={review.namesOnly}
                    onConfirm={handleReviewConfirm}
                    onBack={() => setReview(null)}
                />
            ) : (
                <FileDropzone
                    onFiles={handleFiles}
                    accept={accept}
                    multiple
                    icon={Table2}
                    label={
                        staged.length > 0
                            ? "Drop more files, or click to add"
                            : "Drop spectrophotometric data files here, or click to select"
                    }
                    hint={
                        <>
                            {instrument.label}
                            {instrument.software ? ` (${instrument.software})` : ""} ·{" "}
                            <span className="font-data">{instrument.ext}</span> · files or whole folders
                        </>
                    }
                    busy={locked}
                    busyLabel={busyLabel}
                    compact={staged.length > 0}
                />
            )}
            {notice && !review && !running && (
                <p role="status" className="text-warning text-[13px] break-words">{notice}</p>
            )}
            {checkError && (
                <p role="alert" className="bg-danger-wash text-danger ring-state rounded-lg px-4 py-3 text-[13px]">
                    {checkError}
                </p>
            )}
            {staged.length > 0 && !review && !running && (
                <>
                    <FileSelectionList
                        label="Files to import"
                        files={staged.map(({ id, file, folder }) => ({
                            id,
                            name: file.name,
                            folder,
                            size: file.size,
                            blocked: extensionMatches(file.name, instrument.ext)
                                ? undefined
                                : `Not a ${instrument.ext} file`,
                        }))}
                        selection={selection}
                        onSelectionChange={setSelection}
                        onRemove={handleRemove}
                        onConfirm={() => void checkAndImport(toImport)}
                        disabled={locked}
                    />
                    <Button
                        type="button"
                        className="self-end"
                        disabled={locked || toImport.length === 0}
                        onClick={() => void checkAndImport(toImport)}
                    >
                        {checking && <Spinner />}
                        {checking
                            ? "Checking for duplicates…"
                            : toImport.length === 0
                              ? "Select files to import"
                              : `Check and import ${plural(toImport.length, "file")}`}
                    </Button>
                </>
            )}
            {mismatch && (
                <div
                    role="alert"
                    className="bg-warning-wash ring-state text-foreground flex flex-col gap-2.5 rounded-lg px-4 py-3 text-[13px]"
                >
                    <p className="flex items-start gap-2">
                        <TriangleAlert className="text-warning mt-0.5 size-4 shrink-0" />
                        <span>
                            <span className="font-semibold">{mismatch.fileName}</span> looks like an export from{" "}
                            <span className="font-semibold">{instrumentLabel(mismatch.detected)}</span>, not{" "}
                            {instrumentLabel(mismatch.attemptedModel)}. A wrong reader can parse without error and still
                            produce wrong numbers.
                        </span>
                    </p>
                    <p className="text-subtle-foreground pl-6 text-xs">
                        Evidence: <span className="font-data">{mismatch.evidence}</span>
                    </p>
                    <div className="flex flex-wrap gap-2 pl-6">
                        {mismatch.remainingCount > 0 ? (
                            <>
                                <Button
                                    type="button"
                                    size="sm"
                                    onClick={() => resolveMismatch({ action: "use_all", model: mismatch.detected })}
                                >
                                    Use {instrumentLabel(mismatch.detected)} for all
                                </Button>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => resolveMismatch({ action: "use_one", model: mismatch.detected })}
                                >
                                    Only this file
                                </Button>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => resolveMismatch({ action: "keep" })}
                                >
                                    Keep {instrumentLabel(mismatch.attemptedModel)}
                                </Button>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => resolveMismatch({ action: "skip" })}
                                >
                                    Skip
                                </Button>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => resolveMismatch({ action: "cancel_all" })}
                                >
                                    Cancel remaining
                                </Button>
                            </>
                        ) : (
                            <>
                                <Button
                                    type="button"
                                    size="sm"
                                    onClick={() => resolveMismatch({ action: "use_one", model: mismatch.detected })}
                                >
                                    Use {instrumentLabel(mismatch.detected)}
                                </Button>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => resolveMismatch({ action: "keep" })}
                                >
                                    Keep {instrumentLabel(mismatch.attemptedModel)}
                                </Button>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => resolveMismatch({ action: "cancel_all" })}
                                >
                                    Cancel
                                </Button>
                            </>
                        )}
                    </div>
                </div>
            )}
            {queue.length > 1 && (
                <div className="bg-card overflow-hidden rounded-xl border shadow-card">
                    <div className="border-border-soft flex items-center justify-between border-b px-3.5 py-2 text-xs font-semibold">
                        <span>Upload queue ({queue.length} files)</span>
                        {running && activeIdx >= 0 && (
                            <span className="text-subtle-foreground">
                                {activeIdx + 1} of {queue.length}
                            </span>
                        )}
                    </div>
                    <ul className="divide-border-soft max-h-56 divide-y overflow-auto">
                        {queue.map((item) => (
                            <li
                                key={item.id}
                                className="flex items-center gap-2.5 px-3.5 py-2 text-[13px]"
                            >
                                {item.status === "uploading" ? (
                                    <Spinner className="text-brand size-3.5 shrink-0" />
                                ) : item.status === "done" ? (
                                    <CheckCircle2 className="text-success size-3.5 shrink-0" />
                                ) : item.status === "error" ? (
                                    <TriangleAlert className="text-danger size-3.5 shrink-0" />
                                ) : item.status === "mismatch" ? (
                                    <TriangleAlert className="text-warning size-3.5 shrink-0" />
                                ) : item.status === "skipped" ? (
                                    <MinusCircle className="text-subtle-foreground size-3.5 shrink-0" />
                                ) : (
                                    <Clock className="text-subtle-foreground size-3.5 shrink-0" />
                                )}
                                <span className="min-w-0 flex-1 truncate" title={item.fileName}>
                                    {item.fileName}
                                </span>
                                <span
                                    className={cn(
                                        "max-w-52 shrink-0 truncate text-xs",
                                        item.status === "error"
                                            ? "text-danger"
                                            : item.status === "done"
                                              ? "text-success"
                                              : item.status === "mismatch"
                                                ? "text-warning"
                                                : "text-subtle-foreground",
                                    )}
                                    title={item.error}
                                >
                                    {queueStatusText(item)}
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </div>
    );
};
