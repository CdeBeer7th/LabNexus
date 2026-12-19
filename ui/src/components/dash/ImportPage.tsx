import {
    ArrowRightLeft,
    Bot,
    ChevronDown,
    CircleCheck,
    ClipboardPaste,
    FileArchive,
    FileJson,
    FileJson2,
    Info,
    Link2,
    Table2,
    TriangleAlert,
    Upload,
} from "lucide-react";
import { Link as RouterLink } from "react-router-dom";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useMemo, useState, useRef, useEffect, type ReactNode } from "react";
import { toast } from "sonner";
import { useWorkspaces, type Workspace } from "../../contexts/WorkspacesContext";
import {
    OmexFileUpload,
    Omex2FileUpload,
    EnzymeMLJsonUpload,
    EnzymeML2JsonUpload,
    SpectrophotometricUpload,
    type SpecUploadFailure,
} from "../common/FileUpload";
import SpectrometerSummary, {
    type SpectrometerUploadResult,
} from "./SpectrometerSummary";
import type { UnifiedPlateReaderOutput } from "@/types/spectrometer";
import { apiFetch } from "../../utils/api-fetch";
import { InstrumentMismatchError, type SniffResponse } from "../../utils/kinetics-api";
import { isOpentronsFile } from "../../utils/opentrons-api";
import { ProtocolImport } from "../opentrons/ProtocolImport";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type {
    JsonLdExpansionResult,
    ValidationError,
    ValidationErrorCode,
} from "../../utils/jsonschema-enzymeml-validator";
import { validateEnzymeMLV1 } from "../../types/enzymeml";
import { cn } from "@/lib/utils";

// The schema validator (AJV + the embedded v2 schema) and the JSON-LD
// expander are large and only needed at validate time — load them then, not
// with the route.
const loadSchemaValidator = () => import("../../utils/jsonschema-enzymeml-validator");
const loadJsonLdValidator = () => import("../../utils/jsonld-enzymeml-validator");

type ImportTab = "v2" | "v1" | "spec" | "opentrons";

const V1_TYPES = new Set([
    "enzymeml",
    "fresh_enzymeml",
    "EnzymeML Omex",
    "EnzymeMLV1 Omex",
    "EnzymeML Definition",
    "EnzymeMLV1 JSON",
]);

type WorkspaceFile = Workspace["files"][number];

const isV1Doc = (f: WorkspaceFile) => {
    const type = f.type ?? "";
    if (type.startsWith("EnzymeMLV2")) return false;
    return f.is_enzymeml === true || V1_TYPES.has(type);
};
const isV2Doc = (f: WorkspaceFile) => (f.type ?? "").startsWith("EnzymeMLV2");

const V2_EXAMPLE = `{
  "name": "My Experiment",
  "vessels": [{
    "id": "v0", "name": "Reaction Tube",
    "volume": 10.0, "unit": "ml"
  }],
  "proteins": [{
    "id": "p0", "name": "Enzyme",
    "vessel_id": "v0"
  }],
  "small_molecules": [{
    "id": "s0", "name": "Substrate",
    "vessel_id": "v0"
  }],
  "reactions": [{
    "id": "r0", "name": "Reaction 1",
    "reversible": false,
    "species": [
      { "species_id": "s0", "stoichiometry": 1.0,
        "role": "substrate" },
      { "species_id": "p0", "stoichiometry": 1.0,
        "role": "catalyst" }
    ]
  }],
  "measurements": [{
    "id": "m0", "name": "Run 1",
    "temperature": 310.15,
    "temperature_unit": "K", "ph": 7.4
  }]
}`;

const V1_EXAMPLE = `{
  "name": "Experiment",
  "level": 3, "version": 2,
  "vessels": {
    "v0": { "id": "v0", "name": "Tube",
      "volume": 10.0, "unit": "ml",
      "constant": true }
  },
  "proteins": {
    "p0": { "id": "p0", "name": "Enzyme",
      "vessel_id": "v0", "constant": false,
      "ontology": "SBO:0000252" }
  },
  "reactants": {
    "s0": { "id": "s0", "name": "Substrate",
      "vessel_id": "v0", "constant": false,
      "ontology": "SBO:0000247" }
  },
  "reactions": {
    "r0": { "id": "r0", "name": "reaction-1",
      "reversible": true,
      "ontology": "SBO:0000176",
      "educts": [{ "species_id": "s0",
        "stoichiometry": 1.0, "constant": false }],
      "products": [], "modifiers": [] }
  },
  "measurements": {
    "m0": { "id": "m0", "name": "Run 1",
      "temperature": 310.15,
      "temperature_unit": "K", "ph": 7.4,
      "global_time": [1.0, 2.0, 3.0],
      "global_time_unit": "min" }
  }
}`;

// ── Small pieces ──

function ExampleSchemaTooltip({ example }: { example: string }) {
    return (
        <TooltipProvider>
            <Tooltip>
                <TooltipTrigger asChild>
                    <button
                        type="button"
                        className="text-subtle-foreground hover:text-foreground flex items-center gap-1 text-xs transition-colors"
                    >
                        <Info className="size-3.5" />
                        Example schema
                    </button>
                </TooltipTrigger>
                <TooltipContent side="left" align="end" className="max-w-sm p-0">
                    <pre className="font-data max-h-80 overflow-auto p-3 text-xs leading-relaxed">{example}</pre>
                </TooltipContent>
            </Tooltip>
        </TooltipProvider>
    );
}

function UploadNotes({ items }: { items: { ok?: boolean; text: ReactNode }[] }) {
    return (
        <div className="bg-card flex flex-col gap-2.5 rounded-xl border p-4 shadow-card">
            <div className="text-sm font-semibold">What happens on upload</div>
            <ul className="text-muted-foreground flex flex-col gap-2 text-[13px]">
                {items.map((item, i) => (
                    <li key={i} className="flex items-start gap-2">
                        {item.ok === false ? (
                            <TriangleAlert className="text-warning mt-0.5 size-3.5 shrink-0" />
                        ) : (
                            <CircleCheck className="text-success mt-0.5 size-3.5 shrink-0" />
                        )}
                        <span>{item.text}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
}

function PasteDisclosure({
    open,
    onToggle,
    label,
    children,
}: {
    open: boolean;
    onToggle: () => void;
    label: string;
    children: ReactNode;
}) {
    return (
        <div className="bg-card overflow-hidden rounded-xl border shadow-card">
            <button
                type="button"
                onClick={onToggle}
                aria-expanded={open}
                className="hover:bg-raised flex w-full items-center gap-2.5 px-4 py-3 text-left text-sm font-semibold transition-colors"
            >
                <ClipboardPaste className="text-subtle-foreground size-4" />
                {label}
                <ChevronDown className={cn("text-subtle-foreground ml-auto size-4 transition-transform", open && "rotate-180")} />
            </button>
            {open && <div className="border-border-soft flex flex-col gap-3 border-t p-4">{children}</div>}
        </div>
    );
}

function ErrorList({
    title,
    children,
    innerRef,
}: {
    title: string;
    children: ReactNode;
    innerRef?: React.RefObject<HTMLDivElement | null>;
}) {
    return (
        <div
            ref={innerRef}
            role="alert"
            className="bg-danger-wash text-danger ring-state flex max-h-60 flex-col gap-2 overflow-auto rounded-lg p-3.5"
        >
            <p className="text-sm font-semibold">{title}</p>
            {children}
        </div>
    );
}

// ── Page ──

const ImportPage = () => {
    const { active_workspace, workspaces, setRefresh } = useWorkspaces();
    const [tab, setTab] = useState<ImportTab>("v2");
    const [v2PasteOpen, setV2PasteOpen] = useState(false);
    const [v1PasteOpen, setV1PasteOpen] = useState(false);

    const workspace = useMemo(
        () => (workspaces ?? []).find((ws) => ws.id === active_workspace) ?? null,
        [workspaces, active_workspace],
    );
    const workspaceFiles = useMemo(
        () =>
            [...(workspace?.files ?? [])].sort((a, b) =>
                (b.last_modified ?? "").localeCompare(a.last_modified ?? ""),
            ),
        [workspace],
    );
    const hasV1EnzymeMLDoc = workspaceFiles.some(isV1Doc);
    const v1Count = workspaceFiles.filter(isV1Doc).length;

    const [emlloading, setEMLLoading] = useState(false);
    const [jsonloading, setJsonLoading] = useState(false);
    const [jsonPaste, setJsonPaste] = useState("");
    const [v1Errors, setV1Errors] = useState<string[]>([]);
    const [specResults, setSpecResults] = useState<SpectrometerUploadResult[]>([]);
    const [activeSpecFileId, setActiveSpecFileId] = useState<string | null>(null);
    const [reviewedSpecIds, setReviewedSpecIds] = useState<Set<string>>(() => new Set());
    const [specFailures, setSpecFailures] = useState<SpecUploadFailure[]>([]);
    const [v2loading, setV2Loading] = useState(false);
    const [v2Paste, setV2Paste] = useState("");
    const [v2Errors, setV2Errors] = useState<ValidationError[]>([]);
    const [v2ExpandedOutput, setV2ExpandedOutput] = useState<string | null>(null);
    const [v2ConvertedOutput, setV2ConvertedOutput] = useState<string | null>(null);
    const [v2ConversionReport, setV2ConversionReport] = useState<Pick<
        JsonLdExpansionResult,
        "warnings" | "unmappedKeys" | "extraData" | "keyMappings"
    > | null>(null);
    const [v2InputFormat, setV2InputFormat] = useState<"json" | "jsonld" | null>(null);
    const [v2JsonLdConverting, setV2JsonLdConverting] = useState(false);

    const v1ErrorsRef = useRef<HTMLDivElement>(null);
    const v2ErrorsRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (v1Errors.length > 0 && v1ErrorsRef.current) {
            setV1PasteOpen(true);
            const t = setTimeout(() => {
                v1ErrorsRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
            }, 70);
            return () => clearTimeout(t);
        }
    }, [v1Errors]);

    // When v2 validation produces errors, scroll them into view. The small
    // timeout lets the new error DOM + any output blocks paint first.
    useEffect(() => {
        if (v2Errors.length > 0) {
            setV2PasteOpen(true);
            const t = setTimeout(() => {
                v2ErrorsRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
            }, 70);
            return () => clearTimeout(t);
        }
    }, [v2Errors]);

    useEffect(() => {
        setSpecResults([]);
        setActiveSpecFileId(null);
        setReviewedSpecIds(new Set());
        setSpecFailures([]);
    }, [active_workspace]);

    const activeSpecResult = useMemo(() => {
        if (specResults.length === 0) return null;
        return specResults.find((r) => r.file_id === activeSpecFileId) ?? specResults[0];
    }, [specResults, activeSpecFileId]);

    if (!active_workspace) {
        return (
            <div className="text-muted-foreground animate-in fade-in flex h-64 flex-col items-center justify-center gap-4 duration-300">
                <Upload className="text-subtle-foreground size-8" />
                <div className="flex flex-col items-center gap-1 text-center">
                    <p className="text-foreground text-sm font-semibold">No workspace selected</p>
                    <p className="max-w-xs text-xs leading-relaxed">
                        Select or create a workspace from the sidebar to start importing data.
                    </p>
                </div>
            </div>
        );
    }

    // ── Upload handlers (unchanged behaviour) ──

    const upload_omex = async (formData: FormData) => {
        setEMLLoading(true);
        const promise = (async () => {
            const response = await fetch(
                `/api/files/upload/omex?workspace_id=${encodeURIComponent(active_workspace)}`,
                { method: "POST", credentials: "same-origin", body: formData },
            );
            if (!response.ok)
                throw new Error("Upload failed. Please check your connection.");
            setRefresh(true);
        })();
        toast.promise(promise, {
            loading: "Uploading OMEX archive…",
            success: "File uploaded successfully!",
            error: (err) => err?.message || "Upload failed.",
        });
        try {
            await promise;
        } catch {
            /* handled by toast */
        } finally {
            setEMLLoading(false);
        }
    };

    const upload_omex2 = async (formData: FormData) => {
        setEMLLoading(true);
        const promise = (async () => {
            const response = await fetch(
                `/api/files/upload/omex2?workspace_id=${encodeURIComponent(active_workspace)}`,
                { method: "POST", credentials: "same-origin", body: formData },
            );
            if (!response.ok) {
                const body = await response.json().catch(() => null);
                throw new Error(body?.detail || "Upload failed. Please check your connection.");
            }
            setRefresh(true);
        })();
        toast.promise(promise, {
            loading: "Uploading EnzymeML v2 OMEX archive…",
            success: "File uploaded successfully!",
            error: (err) => err?.message || "Upload failed.",
        });
        try {
            await promise;
        } catch {
            /* handled by toast */
        } finally {
            setEMLLoading(false);
        }
    };

    const upload_enzymeml_json = async (formData: FormData): Promise<boolean> => {
        setJsonLoading(true);

        // --- 1. Parse & validate ---
        const file = formData.get("file") as File;
        const text = await file.text();
        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch {
            toast.error("Could not parse the file as JSON. Check for syntax errors.");
            setJsonLoading(false);
            return false;
        }

        const result = validateEnzymeMLV1(parsed);
        if (!result.valid) {
            setV1Errors([result.error]);
            setJsonLoading(false);
            return false;
        }
        setV1Errors([]);

        // --- 2. Upload ---
        const promise = (async () => {
            const response = await fetch(
                `/api/files/upload/enzymeml-json?workspace_id=${encodeURIComponent(active_workspace)}`,
                { method: "POST", credentials: "same-origin", body: formData },
            );
            if (!response.ok)
                throw new Error("Upload failed. Please check your connection.");
            setRefresh(true);
        })();
        toast.promise(promise, {
            loading: "Uploading EnzymeML JSON…",
            success: "File uploaded successfully!",
            error: (err) => err?.message || "Upload failed.",
        });
        try {
            await promise;
            return true;
        } catch {
            return false; // reported by the toast
        } finally {
            setJsonLoading(false);
        }
    };

    const submit_pasted_json = async () => {
        const trimmed = jsonPaste.trim();
        setV1Errors([]);
        if (!trimmed) {
            setV1Errors(["Please paste an EnzymeML JSON string first."]);
            return;
        }

        let parsed: unknown;
        try {
            parsed = JSON.parse(trimmed);
        } catch {
            setV1Errors(["Invalid JSON. Please check for syntax errors."]);
            return;
        }

        const result = validateEnzymeMLV1(parsed);
        if (!result.valid) {
            setV1Errors([result.error]);
            return;
        }

        const jsonname =
            (result.doc.name && `${result.doc.name.replaceAll(" ", "_")}.json`) ??
            "pasted_enzymeml.json";
        const blob = new Blob([trimmed], { type: "application/json" });
        const formData = new FormData();
        formData.append("file", blob, jsonname);
        // Keep the pasted text when the upload fails, so it can be sent again.
        if (!(await upload_enzymeml_json(formData))) return;
        setJsonPaste("");
        setV1Errors([]);
    };

    const upload_enzymeml_v2 = async (formData: FormData): Promise<boolean> => {
        setV2Loading(true);
        setV2Errors([]);
        setV2ExpandedOutput(null);
        setV2ConvertedOutput(null);
        setV2ConversionReport(null);
        setV2InputFormat(null);

        // --- 1. Parse JSON ---
        const file = formData.get("file") as File;
        const text = await file.text();
        const filename = file.name;
        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
            setV2Paste(text);
        } catch {
            setV2Errors([
                {
                    code: "INVALID_JSON",
                    message: "Could not parse the document as JSON. Check for syntax errors.",
                },
            ]);
            setV2Loading(false);
            return false;
        }

        const { isJsonLd, stripNulls, getEnzymeMLValidator } = await loadSchemaValidator();

        // --- 2. Branch: JSON-LD path uses spec-compliant jsonld validator ---
        let dataToValidate: unknown = parsed;
        if (isJsonLd(parsed)) {
            setV2InputFormat("jsonld");
            const { validateEnzymeMLJsonLd } = await loadJsonLdValidator();
            const result = await validateEnzymeMLJsonLd(parsed);
            if (result.expansion) {
                setV2ExpandedOutput(JSON.stringify(result.expansion.expanded, null, 2));
                setV2ConvertedOutput(JSON.stringify(result.expansion.mapped, null, 2));
                setV2ConversionReport({
                    warnings: result.expansion.warnings,
                    unmappedKeys: result.expansion.unmappedKeys,
                    extraData: result.expansion.extraData,
                    keyMappings: result.expansion.keyMappings,
                });
            }
            if (!result.valid) {
                setV2Errors(result.errors);
                toast.error("JSON-LD validation failed. See errors below.");
                setV2Loading(false);
                return false;
            }
            dataToValidate = result.expansion!.mapped;
        } else {
            setV2InputFormat("json");
        }

        // --- 3. Strip nulls, normalize known edge-cases, then AJV schema-validate ---
        dataToValidate = stripNulls(dataToValidate);

        // Some exporters emit a bare major version (e.g. "2") instead of "2.0".
        if (dataToValidate && typeof dataToValidate === "object" && !Array.isArray(dataToValidate)) {
            const obj = dataToValidate as Record<string, unknown>;
            const version = obj.version;
            if (version === "2" || version === 2) {
                dataToValidate = { ...obj, version: "2.0" };
                toast.warning('Detected EnzymeML version "2". Treating it as "2.0" and continuing the upload.');
            }
        }

        let validator;
        try {
            validator = await getEnzymeMLValidator();
        } catch {
            setV2Errors([
                {
                    code: "SCHEMA_LOAD_FAILED",
                    message: "Could not load the EnzymeML v2 schema. Please try again.",
                },
            ]);
            setV2Loading(false);
            return false;
        }

        const valid = validator.validate(dataToValidate);
        if (!valid && validator.errors) {
            const errors: ValidationError[] = validator.errors.map((e) => ({
                code: "SCHEMA_VALIDATION_FAILED" as ValidationErrorCode,
                message: `${e.instancePath || "/"} ${e.message}`,
                path: e.instancePath || "/",
                keyword: e.keyword,
            }));
            setV2Errors(errors);
            toast.error("EnzymeML v2 validation failed. See errors below.");
            setV2Loading(false);
            return false;
        }

        // --- 4. Upload (tracked by toast.promise) ---
        const name_filename =
            filename && filename == "pasted_enzymeml_v2.json"
                ? `${(dataToValidate as { name?: string }).name?.replaceAll(" ", "_") ?? "pasted_enzymeml_v2"}.json`
                : filename;

        let success = false;
        const promise = (async () => {
            const response = await fetch(
                `/api/files/upload/enzymeml-json2?workspace_id=${encodeURIComponent(active_workspace)}&filename=${encodeURIComponent(name_filename)}`,
                {
                    method: "POST",
                    credentials: "same-origin",
                    body: JSON.stringify(dataToValidate),
                    headers: { "Content-Type": "application/json" },
                },
            );
            if (!response.ok)
                throw new Error("Upload failed. Please check your connection.");
            setRefresh(true);
            success = true;
        })();
        toast.promise(promise, {
            loading: "Uploading EnzymeML v2 document…",
            success: "EnzymeML v2 document uploaded!",
            error: (err) => err?.message || "Upload failed.",
        });
        try {
            await promise;
        } catch {
            /* handled by toast */
        } finally {
            setV2Loading(false);
        }
        return success;
    };

    // Converts plain JSON to JSON-LD by injecting the EnzymeML context, then expands it.
    const handleViewAsJsonLd = async () => {
        const trimmed = v2Paste.trim();
        if (!trimmed) return;
        let parsed: unknown;
        try {
            parsed = JSON.parse(trimmed);
        } catch {
            toast.error("Cannot convert: invalid JSON in the textarea.");
            return;
        }
        setV2JsonLdConverting(true);
        setV2ExpandedOutput(null);
        setV2ConvertedOutput(null);
        setV2ConversionReport(null);
        try {
            const withCtx = {
                "@context": "http://www.enzymeml.org/v2/",
                ...(parsed as Record<string, unknown>),
            };
            const { expandJsonLdProper } = await loadJsonLdValidator();
            const result = await expandJsonLdProper(withCtx);
            setV2ExpandedOutput(JSON.stringify(result.expanded, null, 2));
            setV2ConvertedOutput(JSON.stringify(withCtx, null, 2));
            setV2ConversionReport({
                warnings: result.warnings,
                unmappedKeys: result.unmappedKeys,
                extraData: result.extraData,
                keyMappings: result.keyMappings,
            });
        } catch (err: unknown) {
            const e = err as { message?: string };
            toast.error(`JSON-LD conversion failed: ${e.message ?? "unknown error"}`);
        } finally {
            setV2JsonLdConverting(false);
        }
    };

    const submit_pasted_v2_json = async () => {
        const trimmed = v2Paste.trim();
        if (!trimmed) {
            toast.error("Please paste an EnzymeML v2 JSON string first.");
            return;
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(trimmed);
        } catch {
            toast.error("Invalid JSON. Please check for syntax errors.");
            return;
        }
        setV2ExpandedOutput(null);
        const blob = new Blob([trimmed], { type: "application/json" });
        const formData = new FormData();
        const parsedName = (parsed as Record<string, unknown>).name;
        const jsonname = parsedName
            ? `${String(parsedName).replaceAll(" ", "_")}.json`
            : "pasted_enzymeml.json";

        formData.append("file", blob, jsonname);
        const success = await upload_enzymeml_v2(formData);
        if (success) {
            setV2Paste("");
            setV2ExpandedOutput(null);
            setV2ConvertedOutput(null);
            setV2ConversionReport(null);
            setV2InputFormat(null);
        }
    };

    const upload_spreadsheet_file = async (formData: FormData): Promise<SpectrometerUploadResult> => {
        const response = await apiFetch(
            `/api/files/spectrometer/upload?workspace_id=${encodeURIComponent(active_workspace)}`,
            { method: "POST", credentials: "same-origin", body: formData },
        );
        if (!response.ok) {
            const err = await response.json().catch(() => null);
            const message =
                typeof err === "string"
                    ? err
                    : (err as { error?: string; detail?: string } | null)?.error ||
                      (err as { error?: string; detail?: string } | null)?.detail ||
                      "Upload failed. Please check the file format.";
            const sniff = (err as { sniff?: SniffResponse } | null)?.sniff;
            if (response.status === 409 && sniff) throw new InstrumentMismatchError(message, sniff);
            throw new Error(message);
        }
        const body = await response.json();
        if (body && typeof body === "object" && "file_id" in body && "data" in body) {
            return body as SpectrometerUploadResult;
        }
        throw new Error("Unexpected response from server.");
    };

    const handleSpecBatchComplete = (
        results: SpectrometerUploadResult[],
        failures: SpecUploadFailure[],
    ) => {
        setSpecFailures(failures);
        if (results.length > 0) {
            setSpecResults(results);
            setActiveSpecFileId(results[0].file_id);
            setReviewedSpecIds(new Set());
            setRefresh(true);
        }
        if (results.length > 0 && failures.length === 0) {
            toast.success(
                results.length === 1
                    ? "File processed successfully — review the results below."
                    : `${results.length} files processed successfully — review the results below.`,
            );
        } else if (results.length > 0 && failures.length > 0) {
            toast.warning(
                `${results.length} of ${results.length + failures.length} files processed; ${failures.length} failed.`,
            );
        } else if (failures.length > 0) {
            toast.error(
                failures.length === 1
                    ? failures[0].error
                    : `Failed to process ${failures.length} files.`,
            );
        }
    };

    const clearSpecReview = () => {
        setSpecResults([]);
        setActiveSpecFileId(null);
        setReviewedSpecIds(new Set());
        setSpecFailures([]);
    };

    const markSpecReviewedAndAdvance = (fileId: string, updatedData?: UnifiedPlateReaderOutput) => {
        const nextResults = updatedData
            ? specResults.map((r) => (r.file_id === fileId ? { ...r, data: updatedData } : r))
            : specResults;
        if (updatedData) {
            setSpecResults(nextResults);
        }
        if (nextResults.length <= 1) {
            clearSpecReview();
            return;
        }
        const nextReviewed = new Set(reviewedSpecIds);
        nextReviewed.add(fileId);
        setReviewedSpecIds(nextReviewed);

        const currentIdx = nextResults.findIndex((r) => r.file_id === fileId);
        const orderedCandidates = [
            ...nextResults.slice(currentIdx + 1),
            ...nextResults.slice(0, currentIdx),
        ];
        const nextUnreviewed = orderedCandidates.find((r) => !nextReviewed.has(r.file_id));
        if (nextUnreviewed) {
            setActiveSpecFileId(nextUnreviewed.file_id);
        } else {
            clearSpecReview();
        }
    };

    const handleSpecDeleted = (fileId: string) => {
        const idx = specResults.findIndex((r) => r.file_id === fileId);
        const nextResults = specResults.filter((r) => r.file_id !== fileId);
        const nextReviewed = new Set(reviewedSpecIds);
        nextReviewed.delete(fileId);
        setRefresh(true);
        if (nextResults.length === 0) {
            clearSpecReview();
            return;
        }
        setSpecResults(nextResults);
        setReviewedSpecIds(nextReviewed);
        const nextIdx = Math.min(Math.max(idx, 0), nextResults.length - 1);
        setActiveSpecFileId(nextResults[nextIdx].file_id);
    };

    // ── Tab content ──

    const v2Tab = (
        <div className="flex flex-col gap-3.5">
            <div className="grid gap-3 @2xl/main:grid-cols-2">
                <EnzymeML2JsonUpload onUpload={upload_enzymeml_v2} busy={v2loading} compact />
                <Omex2FileUpload onUpload={upload_omex2} busy={emlloading} compact />
            </div>
            <p className="text-muted-foreground text-[13px]">
                EnzymeML v2 is the current standard, with schema validation on the way in. JSON
                documents are checked client-side before upload; OMEX archives are parsed by PyEnzyme v2
                (an SBML-master archive is converted to v2 automatically).
            </p>
            <UploadNotes
                items={[
                    { text: "Validated against the EnzymeML v2 schema before it is stored" },
                    { text: "Species, vessels and measurements are indexed for the Canvas" },
                    {
                        ok: false,
                        text: "JSON-LD is expanded and mapped to the schema first — keys the schema does not know are reported, not stored",
                    },
                ]}
            />

            <PasteDisclosure
                open={v2PasteOpen}
                onToggle={() => setV2PasteOpen((o) => !o)}
                label="Paste JSON or JSON-LD instead"
            >
                <div className="flex items-center justify-between">
                    <span className="text-subtle-foreground text-xs font-semibold">JSON or JSON-LD input</span>
                    <ExampleSchemaTooltip example={V2_EXAMPLE} />
                </div>
                <Textarea
                    placeholder="Paste your EnzymeML v2 JSON or JSON-LD string here…"
                    value={v2Paste}
                    onChange={(e) => {
                        setV2Paste(e.target.value);
                        setV2Errors([]);
                        setV2ExpandedOutput(null);
                        setV2ConvertedOutput(null);
                        setV2ConversionReport(null);
                        setV2InputFormat(null);
                    }}
                    rows={8}
                    className="font-data bg-raised max-h-[280px] min-h-[120px] resize-y overflow-auto text-[13px]"
                />

                {v2InputFormat && (
                    <div className="flex items-center gap-2 text-xs">
                        <span className="text-subtle-foreground">Detected format:</span>
                        {v2InputFormat === "jsonld" ? (
                            <span className="bg-brand-wash text-brand inline-flex items-center gap-1 rounded-sm px-2 py-0.5 font-semibold">
                                <Link2 className="size-3" /> JSON-LD
                            </span>
                        ) : (
                            <span className="bg-muted text-muted-foreground inline-flex items-center gap-1 rounded-sm px-2 py-0.5 font-semibold">
                                <FileJson2 className="size-3" /> Plain JSON
                            </span>
                        )}
                    </div>
                )}

                {v2InputFormat === "json" && v2Paste.trim() && (
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleViewAsJsonLd}
                        disabled={v2JsonLdConverting}
                        className="w-fit"
                    >
                        {v2JsonLdConverting ? <Spinner /> : <Link2 />}
                        {v2JsonLdConverting ? "Converting…" : "View as JSON-LD"}
                    </Button>
                )}

                {v2ConvertedOutput && (
                    <div className="bg-brand-wash border-brand/30 rounded-lg border">
                        <div className="border-brand/20 flex items-center justify-between border-b px-3 py-2">
                            <span className="flex items-center gap-1.5 text-sm font-semibold">
                                <FileJson2 className="text-brand size-4" />
                                {v2InputFormat === "jsonld" ? "Converted JSON output" : "JSON-LD representation"}
                            </span>
                            <span className="font-data text-brand text-[11px] font-semibold">
                                {v2InputFormat === "jsonld" ? "JSON-LD → JSON" : "JSON → JSON-LD"}
                            </span>
                        </div>
                        <pre className="font-data max-h-80 overflow-auto px-3 py-3 text-xs leading-relaxed">{v2ConvertedOutput}</pre>
                    </div>
                )}

                {v2ConversionReport &&
                    (v2ConversionReport.keyMappings.length > 0 || v2ConversionReport.unmappedKeys.length > 0) && (
                        <div className="bg-card flex max-h-[200px] flex-col gap-3 overflow-auto rounded-lg border p-3.5 text-sm">
                            {v2ConversionReport.keyMappings.length > 0 && (
                                <div>
                                    <p className="text-muted-foreground mb-1 font-semibold">Key mappings</p>
                                    <ul className="font-data text-muted-foreground list-inside list-disc text-xs">
                                        {v2ConversionReport.keyMappings.map((m, i) => (
                                            <li key={i}>{m}</li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                            {v2ConversionReport.unmappedKeys.length > 0 && (
                                <div>
                                    <p className="text-warning mb-1 font-semibold">Unmapped keys (not in schema)</p>
                                    <ul className="font-data text-muted-foreground list-inside list-disc text-xs">
                                        {v2ConversionReport.unmappedKeys.map((k) => (
                                            <li key={k}>
                                                {k}: {JSON.stringify(v2ConversionReport.extraData[k])}
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </div>
                    )}

                {v2ExpandedOutput && (
                    <details className="bg-raised rounded-lg border">
                        <summary className="text-muted-foreground hover:text-foreground flex cursor-pointer items-center gap-1.5 px-3 py-2 text-sm font-semibold transition-colors select-none">
                            <ChevronDown className="size-4 transition-transform [[open]>&]:rotate-180" />
                            Raw JSON-LD expansion
                        </summary>
                        <pre className="font-data text-muted-foreground max-h-64 overflow-auto px-3 pb-3 text-xs leading-relaxed">{v2ExpandedOutput}</pre>
                    </details>
                )}

                {v2Errors.length > 0 && (
                    <ErrorList title="Validation errors" innerRef={v2ErrorsRef}>
                        <ul className="font-data flex flex-col gap-1.5 text-xs">
                            {v2Errors.map((err, i) => (
                                <li key={i} className="flex flex-col gap-0.5">
                                    <span>
                                        <span className="bg-card mr-1.5 inline-block rounded-xs px-1 py-0.5 text-[10px] font-semibold tracking-wider uppercase">
                                            {err.code}
                                        </span>
                                        {err.message}
                                    </span>
                                    {err.path && err.path !== "/" && (
                                        <span className="ml-4 text-[11px] opacity-80">
                                            at {err.path}
                                            {err.keyword && ` (${err.keyword})`}
                                        </span>
                                    )}
                                </li>
                            ))}
                        </ul>
                    </ErrorList>
                )}

                <Button onClick={submit_pasted_v2_json} disabled={!v2Paste.trim() || v2loading} className="w-full">
                    {v2loading && <Spinner />}
                    Validate &amp; upload
                </Button>
            </PasteDisclosure>
        </div>
    );

    const v1Tab = (
        <div className="flex flex-col gap-3.5">
            <div className="grid gap-3 @2xl/main:grid-cols-2">
                <EnzymeMLJsonUpload onUpload={upload_enzymeml_json} busy={jsonloading} compact />
                <OmexFileUpload onUpload={upload_omex} busy={emlloading} compact />
            </div>
            <p className="text-muted-foreground text-[13px]">
                Legacy EnzymeML v1 documents and OMEX archives are parsed with PyEnzyme v1. They stay
                editable, but many newer features and stricter validation are only available in v2 —
                convert a v1 document to v2 once it is uploaded.
            </p>
            {hasV1EnzymeMLDoc && (
                <RouterLink
                    to={`/dash/${active_workspace}/convert`}
                    className="bg-brand-wash text-brand hover:bg-brand/15 flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-medium transition-colors"
                >
                    <ArrowRightLeft className="size-4 shrink-0" />
                    Already have a v1 document uploaded? Convert it to v2 →
                </RouterLink>
            )}
            <UploadNotes
                items={[
                    { text: "Checked for the v1 document shape before upload (limited), then parsed by PyEnzyme v1" },
                    { text: "Species, vessels and measurements are indexed for the Canvas in their v1 shape" },
                    { ok: false, text: "v1 documents have no JSON-LD form; export defaults to OMEX until converted" },
                ]}
            />

            <PasteDisclosure
                open={v1PasteOpen}
                onToggle={() => setV1PasteOpen((o) => !o)}
                label="Paste JSON instead"
            >
                <div className="flex items-center justify-between">
                    <span className="text-subtle-foreground text-xs font-semibold">JSON input</span>
                    <ExampleSchemaTooltip example={V1_EXAMPLE} />
                </div>
                <Textarea
                    placeholder="Paste your EnzymeML JSON string here…"
                    value={jsonPaste}
                    onChange={(e) => {
                        setJsonPaste(e.target.value);
                        if (v1Errors.length > 0) setV1Errors([]);
                    }}
                    rows={8}
                    className="font-data bg-raised max-h-[280px] min-h-[120px] resize-y overflow-auto text-[13px]"
                    aria-invalid={v1Errors.length > 0}
                />
                {v1Errors.length > 0 && (
                    <ErrorList title="Validation errors" innerRef={v1ErrorsRef}>
                        <ul className="font-data flex list-inside list-disc flex-col gap-1 text-xs">
                            {v1Errors.map((err, i) => (
                                <li key={i}>{err}</li>
                            ))}
                        </ul>
                    </ErrorList>
                )}
                <Button onClick={submit_pasted_json} disabled={!jsonPaste.trim() || jsonloading} className="w-full">
                    {jsonloading && <Spinner />}
                    Upload pasted JSON
                </Button>
            </PasteDisclosure>
        </div>
    );

    const specTab = (
        <div className="flex flex-col gap-3.5">
            {specFailures.length > 0 && (
                <ErrorList
                    title={
                        specFailures.length === 1
                            ? "1 file failed to upload"
                            : `${specFailures.length} files failed to upload`
                    }
                >
                    <ul className="font-data flex list-inside list-disc flex-col gap-1 text-xs">
                        {specFailures.map((f, i) => (
                            <li key={`${f.fileName}-${i}`}>
                                <span className="font-semibold">{f.fileName}:</span> {f.error}
                            </li>
                        ))}
                    </ul>
                    <div>
                        <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setSpecFailures([])}
                            className="h-7 px-2 text-xs"
                        >
                            Dismiss
                        </Button>
                    </div>
                </ErrorList>
            )}
            {activeSpecResult ? (
                <div className="bg-card rounded-xl border p-4 shadow-card">
                    {specResults.length > 1 && (
                        <div className="border-border-soft mb-4 flex flex-col gap-2.5 border-b pb-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2 text-xs">
                                    <span className="text-foreground font-semibold">
                                        {specResults.length} files uploaded
                                    </span>
                                    <span className="text-subtle-foreground">
                                        · {reviewedSpecIds.size}/{specResults.length} reviewed
                                    </span>
                                </div>
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={clearSpecReview}
                                    className="h-7 gap-1.5 text-xs"
                                >
                                    <Upload className="size-3.5" />
                                    Upload more files
                                </Button>
                            </div>
                            <div
                                className="flex flex-wrap gap-1.5"
                                role="tablist"
                                aria-label="Uploaded spectrometer files"
                            >
                                {specResults.map((res) => {
                                    const isActive = res.file_id === activeSpecResult.file_id;
                                    const isReviewed = reviewedSpecIds.has(res.file_id);
                                    const name =
                                        res.data.metadata.file.file_name ?? "Processed file";
                                    return (
                                        <button
                                            key={res.file_id}
                                            type="button"
                                            role="tab"
                                            aria-selected={isActive}
                                            onClick={() => setActiveSpecFileId(res.file_id)}
                                            title={name}
                                            className={cn(
                                                "flex max-w-56 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors",
                                                isActive
                                                    ? "border-brand bg-brand-wash text-brand"
                                                    : "bg-raised text-muted-foreground hover:text-foreground border-transparent",
                                            )}
                                        >
                                            {isReviewed ? (
                                                <CircleCheck className="text-success size-3.5 shrink-0" />
                                            ) : (
                                                <Table2 className="size-3.5 shrink-0 opacity-70" />
                                            )}
                                            <span className="truncate">{name}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                    <SpectrometerSummary
                        key={activeSpecResult.file_id}
                        result={activeSpecResult}
                        workspaceId={active_workspace}
                        onClose={() => markSpecReviewedAndAdvance(activeSpecResult.file_id)}
                        onSaved={(updatedData) => {
                            setRefresh(true);
                            markSpecReviewedAndAdvance(activeSpecResult.file_id, updatedData);
                        }}
                        onDeleted={() => handleSpecDeleted(activeSpecResult.file_id)}
                        onDocCreated={() => setRefresh(true)}
                    />
                </div>
            ) : null}
            {/* Stays mounted during the review: files left unimported are still on its list. */}
            <div className={cn("flex flex-col gap-3.5", activeSpecResult && "hidden")}>
                <SpectrophotometricUpload
                    key={active_workspace}
                    workspaceId={active_workspace}
                    onUploadFile={upload_spreadsheet_file}
                    onBatchComplete={handleSpecBatchComplete}
                />
                <p className="text-muted-foreground text-[13px]">
                    Add one or more spreadsheets, select which to import, and each is parsed into a
                    structured, per-well representation. The selection is checked for duplicates
                    first. You will be shown a review panel to check the extracted wells, annotate
                    sample roles, and correct any metadata before saving — and to turn wells into
                    measurements.
                </p>
            </div>
        </div>
    );

    const tabs: { id: ImportTab; label: string }[] = [
        { id: "v2", label: "EnzymeML v2" },
        { id: "v1", label: "EnzymeML v1" },
        { id: "spec", label: "Spectrophotometric" },
        { id: "opentrons", label: "Opentrons" },
    ];

    return (
        <div className="animate-in fade-in flex min-w-0 flex-col gap-6 duration-300 @4xl/main:flex-row @4xl/main:items-start @4xl/main:gap-7">
            <div className="flex min-w-0 flex-1 flex-col gap-5 @4xl/main:max-w-3xl">
                <div className="flex flex-col gap-2">
                    <h1 className="text-[26px] font-semibold tracking-[-0.02em]">Import data</h1>
                    <p className="text-muted-foreground text-sm leading-relaxed">
                        Add an EnzymeML document, a plate-reader export to parse into measurements, or an
                        Opentrons protocol.
                        We recommend <span className="text-foreground font-medium">EnzymeML v2</span> —
                        the current standard with schema validation.
                    </p>
                </div>

                <div className="bg-sidebar flex gap-1.5 rounded-xl border p-1" role="tablist" aria-label="Import format">
                    {tabs.map((t) => (
                        <button
                            key={t.id}
                            type="button"
                            role="tab"
                            aria-selected={tab === t.id}
                            onClick={() => setTab(t.id)}
                            className={cn(
                                "h-9 min-w-0 flex-1 truncate rounded-lg px-1 text-sm font-semibold transition-colors",
                                tab === t.id ? "bg-card text-foreground shadow-card" : "text-muted-foreground hover:text-foreground",
                            )}
                        >
                            {t.label}
                        </button>
                    ))}
                </div>

                <div key={tab} className="animate-in fade-in slide-in-from-bottom-1 duration-200">
                    {tab === "v2" ? v2Tab : tab === "v1" ? v1Tab : tab === "spec" ? specTab : (
                        <ProtocolImport key={active_workspace} workspaceId={active_workspace} />
                    )}
                </div>
            </div>

            <aside className="flex w-full flex-col gap-3.5 @4xl/main:sticky @4xl/main:top-4 @4xl/main:w-72 @4xl/main:shrink-0">
                <div className="text-subtle-foreground text-[13px] font-semibold">In this workspace</div>
                <div className="bg-card overflow-hidden rounded-xl border shadow-card">
                    {workspaceFiles.length === 0 ? (
                        <p className="text-subtle-foreground px-3.5 py-4 text-[13px]">
                            No files yet. Whatever you upload appears here.
                        </p>
                    ) : (
                        workspaceFiles.slice(0, 8).map((f) => {
                            const v2 = isV2Doc(f);
                            const v1 = isV1Doc(f);
                            const Icon = v2 || v1 ? ((f.type ?? "").includes("JSON") ? FileJson : FileArchive) : isOpentronsFile(f) ? Bot : Table2;
                            return (
                                <div
                                    key={f.id}
                                    className="border-border-soft flex items-center gap-2.5 border-b px-3.5 py-2.5 text-[13px] last:border-b-0"
                                >
                                    <Icon className="text-subtle-foreground size-4 shrink-0" />
                                    <span className="min-w-0 flex-1 truncate" title={f.file_name}>
                                        {f.file_name}
                                    </span>
                                    <span
                                        className={cn(
                                            "shrink-0 text-[11px] font-semibold",
                                            v2 ? "text-subtle-foreground" : v1 ? "text-warning" : f.is_structured ? "text-success" : "text-subtle-foreground",
                                        )}
                                    >
                                        {v2 ? "v2" : v1 ? "v1" : f.is_structured ? "parsed" : "raw"}
                                    </span>
                                </div>
                            );
                        })
                    )}
                    {workspaceFiles.length > 8 && (
                        <RouterLink
                            to="/myfiles"
                            className="text-brand block px-3.5 py-2.5 text-xs font-semibold"
                        >
                            All {workspaceFiles.length} files →
                        </RouterLink>
                    )}
                </div>
                {hasV1EnzymeMLDoc && (
                    <div className="flex flex-col gap-2 rounded-xl border border-dashed p-3.5">
                        <div className="text-[13px] font-semibold">
                            {v1Count === 1 ? "One v1 document found" : `${v1Count} v1 documents found`}
                        </div>
                        <p className="text-muted-foreground text-xs leading-relaxed">
                            Convert to v2 to edit natively on the Canvas. The original file is kept.
                        </p>
                        <Button variant="outline" size="sm" className="w-fit" asChild>
                            <RouterLink to={`/dash/${active_workspace}/convert`}>
                                <ArrowRightLeft />
                                Convert
                            </RouterLink>
                        </Button>
                    </div>
                )}
            </aside>
        </div>
    );
};

export default ImportPage;
