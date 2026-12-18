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
    | "checking"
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

export interface SpectrophotometricUploadProps {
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
        case "checking":
            return "Checking reader…";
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

export const SpectrophotometricUpload = ({
    onUploadFile,
    onBatchComplete,
    busy,
    defaultModel = "ThermoFischer Multiskan SkyHigh",
}: SpectrophotometricUploadProps) => {
    const [selectedModel, setSelectedModel] = useState(defaultModel);
    const activeModelRef = useRef(defaultModel);
    const [running, setRunning] = useState(false);
    const [queue, setQueue] = useState<QueueItem[]>([]);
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

    // Every xlsx-capable reader shares the same extensions, so the server
    // cannot tell a wrong pick from the file name. Ask it to read the content
    // first: a wrong pick that parses would put plausible but wrong numbers
    // into the workspace. The check never blocks — if it fails or is
    // inconclusive, the upload proceeds as chosen.
    const handleFiles = useCallback(
        async (acceptedFiles: File[], rejections: FileRejection[]) => {
            if (running) return;

            const currentInstrument =
                INSTRUMENTS.find((i) => i.value === activeModelRef.current) ?? INSTRUMENTS[0];
            const initialFailures: SpecUploadFailure[] = rejections.map((r) => ({
                fileName: r.file.name,
                error: `Unsupported file type for ${currentInstrument.label} (${currentInstrument.ext}).`,
            }));

            if (acceptedFiles.length === 0) {
                if (initialFailures.length > 0) {
                    setQueue(
                        initialFailures.map((f, idx) => ({
                            id: `rejected-${idx}-${f.fileName}`,
                            fileName: f.fileName,
                            status: "error" as const,
                            error: f.error,
                        })),
                    );
                    onBatchComplete?.([], initialFailures);
                }
                return;
            }

            const batchItems: Array<{ id: string; file: File }> = acceptedFiles.map((file, idx) => ({
                id: `${idx}-${file.name}-${file.size}-${file.lastModified}`,
                file,
            }));

            const initialQueue: QueueItem[] = [
                ...batchItems.map((entry) => ({
                    id: entry.id,
                    fileName: entry.file.name,
                    status: "pending" as const,
                })),
                ...initialFailures.map((f, idx) => ({
                    id: `rejected-${idx}-${f.fileName}`,
                    fileName: f.fileName,
                    status: "error" as const,
                    error: f.error,
                })),
            ];

            setMismatch(null);
            setQueue(initialQueue);
            setRunning(true);

            const succeeded: SpectrometerUploadResult[] = [];
            const failures: SpecUploadFailure[] = [...initialFailures];
            let cancelledAll = false;

            for (let i = 0; i < batchItems.length; i++) {
                if (!mountedRef.current || cancelledAll) break;
                const { id, file } = batchItems[i];
                let modelToUse = activeModelRef.current;

                updateQueueItem(id, { status: "checking" });
                try {
                    const { sniffSpectrometerFile } = await import("@/utils/kinetics-api");
                    const sniff = await sniffSpectrometerFile(file, modelToUse);
                    if (!mountedRef.current) break;
                    if (
                        sniff.agrees === false &&
                        sniff.instrument &&
                        INSTRUMENTS.some((opt) => opt.value === sniff.instrument)
                    ) {
                        updateQueueItem(id, { status: "mismatch" });
                        setMismatch({
                            fileName: file.name,
                            detected: sniff.instrument,
                            evidence: sniff.evidence,
                            attemptedModel: modelToUse,
                            remainingCount: batchItems.length - 1 - i,
                        });
                        const decision = await waitForMismatchDecision();
                        if (!mountedRef.current) break;

                        if (decision.action === "cancel_all") {
                            cancelledAll = true;
                            for (let j = i; j < batchItems.length; j++) {
                                updateQueueItem(batchItems[j].id, { status: "skipped" });
                            }
                            break;
                        }
                        if (decision.action === "skip") {
                            updateQueueItem(id, { status: "skipped" });
                            continue;
                        }
                        if (decision.action === "use_all") {
                            handleModelChange(decision.model);
                            modelToUse = decision.model;
                        } else if (decision.action === "use_one") {
                            if (batchItems.length === 1) {
                                handleModelChange(decision.model);
                            }
                            modelToUse = decision.model;
                        }
                    }
                } catch {
                    /* the check is advisory; fall through to the upload */
                }

                if (!mountedRef.current) break;
                updateQueueItem(id, { status: "uploading" });

                const formData = new FormData();
                formData.append("file", file);
                formData.append("model", modelToUse);

                try {
                    const result = await onUploadFile(formData);
                    if (!mountedRef.current) break;
                    succeeded.push(result);
                    updateQueueItem(id, { status: "done" });
                } catch (err: unknown) {
                    if (!mountedRef.current) break;
                    const message =
                        (err as { message?: string } | null)?.message ||
                        "Upload failed. Please check the file format.";
                    failures.push({ fileName: file.name, error: message });
                    updateQueueItem(id, { status: "error", error: message });
                }
            }

            if (!mountedRef.current) return;
            setMismatch(null);
            setRunning(false);
            if (!(cancelledAll && succeeded.length === 0 && failures.length === 0)) {
                onBatchComplete?.(succeeded, failures);
            }
        },
        [running, updateQueueItem, waitForMismatchDecision, handleModelChange, onUploadFile, onBatchComplete],
    );

    const activeIdx = queue.findIndex(
        (item) => item.status === "checking" || item.status === "mismatch" || item.status === "uploading",
    );
    const activeItem = activeIdx >= 0 ? queue[activeIdx] : null;
    const busyLabel = mismatch
        ? "Waiting for instrument confirmation…"
        : activeItem
          ? queue.length > 1
              ? `(${activeIdx + 1}/${queue.length}) ${activeItem.status === "checking" ? "Checking" : "Parsing"} ${activeItem.fileName}…`
              : activeItem.status === "checking"
                ? "Checking which reader produced this file…"
                : "Parsing plate data…"
          : "Parsing plate data…";

    return (
        <div className="flex flex-col gap-3.5">
            <div className="flex flex-col gap-1.5">
                <label htmlFor="instrument-model" className="text-[13px] font-semibold">
                    Instrument
                </label>
                <Select value={selectedModel} onValueChange={handleModelChange} disabled={busy || running}>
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
            <FileDropzone
                onFiles={handleFiles}
                accept={accept}
                multiple
                icon={Table2}
                label="Drop spectrophotometric data files here, or click to select"
                hint={
                    <>
                        {instrument.label}
                        {instrument.software ? ` (${instrument.software})` : ""} · <span className="font-data">{instrument.ext}</span> · single or multiple files
                    </>
                }
                busy={busy || running}
                busyLabel={busyLabel}
            />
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
                                {item.status === "checking" || item.status === "uploading" ? (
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
