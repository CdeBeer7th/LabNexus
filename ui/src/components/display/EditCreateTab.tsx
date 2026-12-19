import {
    Bot,
    Plus,
    Users,
    ActivityIcon,
    Boxes,
    Orbit,
    TestTubes,
    History,
    RefreshCw,
    FolderOpen,
    Eye,
    Fingerprint,
    Sigma,
    FunctionSquare,
    Atom,
    FileSpreadsheet,
    Link2,
    ArrowRightLeft,
    Download,
    TriangleAlert,
    RotateCcw,
    ChevronDown,
    type LucideIcon, PencilLine, Clock, ScanSearch, FlaskConical } from "lucide-react";
import { toast } from "sonner";
import {
    CanvasSectionNav,
    CanvasSectionNavMobile,
    type CanvasSection,
} from "./CanvasSectionNav";
import AuthorDisplay from "./AuthorDisplay";
import ComplexData from "./ComplexData";
import MeasurementPanel from "./MeasurementPanel";
import ReactionData from "./ReactionData";
import VesselsDisplay from "./VesselsDisplay";
import SmallMoleculeDisplay from "./SmallMoleculeDisplay";
import EquationsDisplay from "./EquationsDisplay";
import ParametersDisplay from "./ParametersDisplay";
import ReactantsDisplay from "./ReactantsDisplay";
import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { scrollToSection } from "@/hooks/use-scroll-spy";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Field, FieldLabel } from "@/components/ui/field";
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "@/components/ui/tooltip";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { InlineMath } from "react-katex";
import "katex/dist/katex.min.css";
import { unitToLatex } from "@/utils/equation-expression";
import ProteinDisplay from "./ProteinDisplay";
import CanvasSkeleton from "./CanvasSkeleton";
import type { ValidationError } from "@/utils/jsonschema-enzymeml-validator";

export const NucleusamdcIcon = ({
    size = undefined,
    color = "#000000",
    strokeWidth = 2,
    background = "transparent",
    opacity = 1,
    rotation = 0,
    shadow = 0,
    flipHorizontal = false,
    flipVertical = false,
    padding = 0,
    className = undefined,
}: {
    size?: number | string;
    color?: string;
    strokeWidth?: number;
    background?: string;
    opacity?: number;
    rotation?: number;
    shadow?: number;
    flipHorizontal?: boolean;
    flipVertical?: boolean;
    padding?: number;
    className?: string;
}) => {
    const transforms = [];
    if (rotation !== 0) transforms.push(`rotate(${rotation}deg)`);
    if (flipHorizontal) transforms.push("scaleX(-1)");
    if (flipVertical) transforms.push("scaleY(-1)");

    const viewBoxSize = 48 + padding * 2;
    const viewBoxOffset = -padding;
    const viewBox = `${viewBoxOffset} ${viewBoxOffset} ${viewBoxSize} ${viewBoxSize}`;

    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox={viewBox}
            width={size}
            height={size}
            fill="none"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={className}
            style={{
                opacity,
                transform: transforms.join(" ") || undefined,
                filter:
                    shadow > 0
                        ? `drop-shadow(0 ${shadow}px ${shadow * 2}px rgba(0,0,0,0.3))`
                        : undefined,
                backgroundColor: background !== "transparent" ? background : undefined,
            }}
        >
            <circle cx="23.024" cy="18.143" r="5.857" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
            <path fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" d="M17.169 17.551a5.857 5.857 0 1 1 .46-1.785m3.004-3.098a5.857 5.857 0 1 1 7.429 1.939m.054.384a5.857 5.857 0 1 1-3.146 8.82" />
            <path fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" d="M35.03 17.437a5.857 5.857 0 1 1-1.374 7.683" />
            <path fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" d="M31.306 10.374a5.857 5.857 0 0 1 9.501 6.127m1.751 10.064a5.857 5.857 0 0 1-4.305 8.074" />
            <path fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" d="M26.444 34.55a5.857 5.857 0 1 1 1.563 4.174" />
            <path fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" d="M24.603 33.373a5.857 5.857 0 1 1-8.329 4.283" />
            <path fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" d="M22.42 23.993a5.857 5.857 0 1 1-1.664-.444" />
            <path fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" d="M17.527 34.978a5.857 5.857 0 1 1-3.342-6.565" />
            <path fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" d="M6.931 30.307a5.857 5.857 0 0 1 .676-10.92m4.881-10.091a5.857 5.857 0 0 1 8.279-3.71m-7.182 15.337a5.86 5.86 0 0 1 1.475 5.386m16.262 2.617a5.86 5.86 0 0 1 .753-2.917" />
        </svg>
    );
};

// ---------------------------------------------------------------------------
// Shared Formatting Functions
// ---------------------------------------------------------------------------

export const formatScientificString = (
    value: number | string | null | undefined,
): string => {
    if (value == null) return "-";
    const num = Number(value);
    if (isNaN(num)) return "-";

    const absNum = Math.abs(num);
    if (absNum === 0 || (absNum >= 0.01 && absNum < 1000)) {
        return new Intl.NumberFormat("en-US", {
            maximumFractionDigits: 3,
        }).format(num);
    }

    const formatter = new Intl.NumberFormat("en-US", {
        notation: "scientific",
        maximumFractionDigits: 3,
    });
    const formatted = formatter.format(num);
    const [coef, exp] = formatted.split("E");
    if (!exp || parseInt(exp, 10) === 0) return coef;
    return `${coef}e${exp}`;
};

export const formatScientificLatex = (
    value: number | string | null | undefined,
): string => {
    if (value == null) return "-";
    const num = Number(value);
    if (isNaN(num)) return "-";

    const absNum = Math.abs(num);
    if (absNum === 0 || (absNum >= 0.01 && absNum < 1000)) {
        return new Intl.NumberFormat("en-US", {
            maximumFractionDigits: 3,
        }).format(num);
    }

    const formatter = new Intl.NumberFormat("en-US", {
        notation: "scientific",
        maximumFractionDigits: 3,
    });
    const formatted = formatter.format(num);
    const [coef, exp] = formatted.split("E");
    if (!exp || parseInt(exp, 10) === 0) return coef;
    return `${coef} \\times 10^{${parseInt(exp, 10)}}`;
};

export const formatScientific = (value: number | string | null | undefined) => {
    const latex = formatScientificLatex(value);
    if (latex === "-") return "-";
    return <InlineMath math={latex} />;
};

export const formatUnit = (unit: string | null | undefined) => {
    if (!unit) return null;
    const latex = unitToLatex(unit);
    if (!latex) return null;
    return <InlineMath math={latex} />;
};

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------

/** Length of an EnzymeML collection whichever shape it takes (v2 array, v1 dict). */
const countOf = (data: unknown): number =>
    Array.isArray(data)
        ? data.length
        : data && typeof data === "object"
          ? Object.keys(data as object).length
          : 0;

type SectionKey = "authors" | "vessels" | "species" | "measurements" | "reactions";

const SECTION_ID: Record<SectionKey, string> = {
    authors: "canvas-section-authors",
    vessels: "canvas-section-vessels",
    species: "canvas-section-species",
    measurements: "canvas-section-measurements",
    reactions: "canvas-section-reactions",
};

/** Which section a validation warning's JSON path points into. */
function sectionForPath(path: string | undefined): SectionKey | null {
    const head = (path ?? "").replace(/^[/.]+/, "").split(/[/.[]/)[0];
    switch (head) {
        case "creators":
        case "author":
        case "authors":
            return "authors";
        case "vessels":
            return "vessels";
        case "proteins":
        case "small_molecules":
        case "reactants":
        case "complexes":
            return "species";
        case "measurements":
            return "measurements";
        case "reactions":
        case "equations":
        case "parameters":
            return "reactions";
        default:
            return null;
    }
}

/** State chip: ink + wash, optional 1px ring. */
/** "14 Sept 2026, 04:03" for an ISO timestamp; the raw text if unparsable. */
function formatDocumentDate(iso: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString([], { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function Chip({
    tone,
    children,
    className,
    onClick,
    title,
}: {
    tone: "success" | "warning" | "danger" | "muted" | "brand";
    children: ReactNode;
    className?: string;
    onClick?: () => void;
    title?: string;
}) {
    const cls = cn(
        "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-semibold [&_svg]:size-3.5",
        tone === "success" && "bg-success-wash text-success",
        tone === "warning" && "bg-warning-wash text-warning",
        tone === "danger" && "bg-danger-wash text-danger",
        tone === "brand" && "bg-brand-wash text-brand",
        tone === "muted" && "text-muted-foreground border",
        onClick && "cursor-pointer transition-opacity hover:opacity-80",
        className,
    );
    return onClick ? (
        <button type="button" className={cls} onClick={onClick} title={title}>
            {children}
        </button>
    ) : (
        <span className={cls} title={title}>
            {children}
        </span>
    );
}

function SectionHeading({
    icon: Icon,
    title,
    count,
    note,
    children,
}: {
    icon: LucideIcon;
    title: string;
    count?: number | string;
    note?: ReactNode;
    children?: ReactNode;
}) {
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-2">
            <Icon className="text-subtle-foreground size-4 shrink-0" />
            <h2 className="text-[17px] font-semibold tracking-[-0.01em]">{title}</h2>
            {count !== undefined && (
                <span className="font-data text-subtle-foreground text-[13px]">{count}</span>
            )}
            {note && <span className="text-subtle-foreground text-[13px]">{note}</span>}
            {children && <div className="ml-auto flex items-center gap-1.5">{children}</div>}
        </div>
    );
}

/** Card wrapper for a group of entities inside a section. */
function EntityCard({
    icon: Icon,
    title,
    count,
    action,
    className,
    children,
}: {
    icon?: LucideIcon | ((props: { className?: string; padding?: number }) => ReactNode);
    title: string;
    count?: number;
    action?: ReactNode;
    className?: string;
    children: ReactNode;
}) {
    return (
        <section className={cn("bg-card min-w-0 overflow-hidden rounded-xl border shadow-card", className)}>
            <div className="border-border-soft flex items-center gap-2.5 border-b px-4 py-3">
                {Icon && <Icon className="text-subtle-foreground size-4 shrink-0" />}
                <h3 className="text-sm font-semibold">{title}</h3>
                {count !== undefined && (
                    <span className="font-data text-subtle-foreground text-[13px]">{count}</span>
                )}
                {action && <div className="ml-auto flex items-center gap-1">{action}</div>}
            </div>
            <div className="min-w-0 p-4">{children}</div>
        </section>
    );
}

function AddButton({
    label,
    onClick,
    disabled,
}: {
    label: string;
    onClick: () => void;
    disabled?: boolean;
}) {
    return (
        <Button
            variant="outline"
            size="xs"
            onClick={onClick}
            aria-label={label}
            disabled={disabled}
            className="h-7 gap-1 px-2"
        >
            <Plus className="size-3.5" />
            Add
        </Button>
    );
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

const CANVAS_SECTION_META: { key: SectionKey; label: string; icon: LucideIcon }[] = [
    { key: "authors", label: "Authors", icon: Users },
    { key: "vessels", label: "Vessels", icon: TestTubes },
    { key: "species", label: "Species", icon: Atom },
    { key: "measurements", label: "Measurements", icon: ActivityIcon },
    { key: "reactions", label: "Reactions", icon: Orbit },
];

const EditCreateTab = memo(
    ({
        readOnly,
        refreshSocket,
        isConnected,
        socketArmed,
        isLoading,
        active_workspace,
        omexFiles,
        loadorcreateOmex,
        newOmexName,
        setNewOmexName,
        handleCreateNewOmex,
        selectedOmexId,
        selectOmex,
        setIsResetModalOpen,
        setIsHistoryModalOpen,
        authorData,
        handleNewAuthor,
        handleEditAuthor,
        handleDeleteAuthor,
        vesselData,
        handleNewVessel,
        handleEditVessel,
        handleDeleteVessel,
        smallMoleculeData,
        handleNewSmallMolecule,
        handleEditSmallMolecule,
        complexData,
        openNewComplexModal,
        openEditComplexModal,
        proteinData,
        reactantData,
        reactionData,
        openNewReactionModal,
        openEditReactionModal,
        equationData,
        openNewEquationModal,
        openEditEquationModal,
        handleDeleteEquation,
        parameterData,
        openNewParameterModal,
        openEditParameterModal,
        handleDeleteParameter,
        measurementsData,
        selectedMeasurementKey,
        handleSelectMeasurement,
        handleCopyMeasurement,
        handleDeleteMeasurement,
        handleAddMeasurement,
        handleAddExistNewSpecies,
        handleNewProtein,
        handleEditProtein,
        handleNewReactant,
        handleEditReactant,
        handleUpdateSpeciesData,
        handleApplyPeakAnalysis,
        handleDeriveSpeciesSeries,
        handleSaveAnalysisParameter,
        openImportPlateReplicatesModal,
        onCreateMeasurementsFromFile,
        onManagePlateLinks,
        onConvertPlateOnServer,
        onAddFromProtocol,
        onFitKinetics,
        handleDeleteSpeciesModal,
        handleDeleteReplicate,
        updateEnvMetrics,
        onDeleteComplex,
        onDeleteReaction,
        sourceVersion,
        validationWarnings,
        onShowWarnings,
        documentMeta,
        onEditDocument,
    }: Record<string, any>) => {
        const [loadingomex, setLoadingOmex] = useState(false);
        const [selOmex, setSelOmex] = useState<string | null>(null);
        const [pickerOpen, setPickerOpen] = useState(false);

        useEffect(() => {
            setSelOmex(omexFiles?.[0]?.id ?? null);
        }, [omexFiles]);

        const handleCreate = useCallback(async () => {
            setLoadingOmex(true);
            const promise = handleCreateNewOmex();
            toast.promise(promise, {
                loading: "Creating OMEX archive…",
                success: "OMEX archive created!",
                error: (err) => err?.message || "Failed to create OMEX archive.",
            });
            try {
                await promise;
                setPickerOpen(false);
            } catch {
                /* handled by toast */
            } finally {
                setLoadingOmex(false);
            }
        }, [handleCreateNewOmex]);

        const handleLoad = useCallback(async () => {
            setLoadingOmex(true);
            const promise = selectOmex(selOmex);
            toast.promise(promise, {
                loading: "Loading OMEX archive…",
                success: "OMEX archive loaded!",
                error: (err) => err?.message || "Failed to load OMEX archive.",
            });
            try {
                await promise;
                setPickerOpen(false);
            } catch {
                /* handled by toast */
            } finally {
                setLoadingOmex(false);
            }
        }, [selectOmex, selOmex]);

        const handleRefresh = useCallback(() => {
            // refreshSocket() owns the connection-status toast end-to-end.
            void refreshSocket();
        }, [refreshSocket]);

        const handleReset = useCallback(() => {
            setIsResetModalOpen(true);
        }, [setIsResetModalOpen]);

        const handleShowHistory = useCallback(() => {
            setIsHistoryModalOpen(true);
        }, [setIsHistoryModalOpen]);

        // Stable wrappers for the species-delete forwarders so the memoised
        // Protein/SmallMolecule/Reactant displays don't re-render on unrelated
        // edits.
        const handleDeleteProtein = useCallback(
            (proteinId: string) =>
                handleDeleteSpeciesModal("protein", selectedMeasurementKey, proteinId),
            [handleDeleteSpeciesModal, selectedMeasurementKey],
        );
        const handleDeleteSmallMoleculeById = useCallback(
            (id: string) =>
                handleDeleteSpeciesModal("small_molecule", selectedMeasurementKey, id),
            [handleDeleteSpeciesModal, selectedMeasurementKey],
        );
        const handleDeleteReactantById = useCallback(
            (reactantId: string) =>
                handleDeleteSpeciesModal("reactant", selectedMeasurementKey, reactantId),
            [handleDeleteSpeciesModal, selectedMeasurementKey],
        );

        const loadedFile = useMemo(
            () => omexFiles?.find((f: any) => f.id === selectedOmexId) ?? null,
            [selectedOmexId, omexFiles],
        );
        const loadedFileName: string = loadedFile?.file_name ?? (selectedOmexId ? "Unknown" : "None");
        const lastModified = useMemo(() => {
            if (!loadedFile?.last_modified) return null;
            const d = new Date(loadedFile.last_modified);
            return isNaN(d.getTime()) ? null : d;
        }, [loadedFile]);

        // True while a doc is being loaded/created and hasn't settled into
        // the normal connected-or-disconnected states yet — including the gap
        // between the HTTP fetch resolving and the websocket reaching OPEN, and
        // every automatic retry after an unexpected drop (socketArmed stays
        // true for the whole retry loop).
        const docTransitioning =
            isLoading ||
            (loadingomex && !loadorcreateOmex) ||
            (socketArmed && !isConnected);

        const canEdit = !readOnly && isConnected && !isLoading;
        const hasDocs = !!omexFiles && omexFiles.length > 0;

        // ── Counts & warnings per section ──
        const isV1 = sourceVersion === "v1";
        const counts = useMemo(() => {
            const proteins = countOf(proteinData);
            const molecules = countOf(isV1 ? reactantData : smallMoleculeData);
            const complexes = countOf(complexData);
            return {
                authors: countOf(authorData),
                vessels: countOf(vesselData),
                proteins,
                molecules,
                complexes,
                species: proteins + molecules + complexes,
                measurements: countOf(measurementsData),
                reactions: countOf(reactionData),
                equations: isV1 ? 0 : countOf(equationData),
                parameters: countOf(parameterData),
            };
        }, [
            authorData, vesselData, proteinData, reactantData, smallMoleculeData,
            complexData, measurementsData, reactionData, equationData, parameterData, isV1,
        ]);

        const warnings: ValidationError[] = validationWarnings ?? [];
        const warnBySection = useMemo(() => {
            const out: Record<SectionKey, number> = { authors: 0, vessels: 0, species: 0, measurements: 0, reactions: 0 };
            for (const w of warnings) {
                const key = sectionForPath(w.path);
                if (key) out[key] += 1;
            }
            return out;
        }, [warnings]);
        const warnedSections = CANVAS_SECTION_META.filter((s) => warnBySection[s.key] > 0);

        const sections: CanvasSection[] = useMemo(
            () =>
                CANVAS_SECTION_META.map((s) => ({
                    id: SECTION_ID[s.key],
                    label: s.label,
                    icon: s.icon,
                    count: counts[s.key],
                    warn: warnBySection[s.key],
                })),
            [counts, warnBySection],
        );

        const scrollTo = (key: SectionKey) =>
            document.getElementById(SECTION_ID[key])?.scrollIntoView({ behavior: "smooth", block: "start" });

        // ── Pieces ──

        const picker = (
            <section
                className={cn(
                    "bg-card min-w-0 rounded-xl border p-4 shadow-card",
                    "grid gap-4",
                    !readOnly && hasDocs && "@3xl/main:grid-cols-2",
                )}
                aria-label="Open or create a document"
            >
                {!readOnly && (
                    <Field className="min-w-0">
                        <FieldLabel className="text-[13px] font-semibold">Start from scratch</FieldLabel>
                        <div className="flex gap-2">
                            <Input
                                type="text"
                                id="newOmexName"
                                placeholder="New document name"
                                aria-describedby="newOmexName-hint"
                                value={newOmexName}
                                onChange={(e) => {
                                    const val = e.target.value;
                                    if (/^[a-zA-Z0-9\s\-_]*$/.test(val)) setNewOmexName(val);
                                }}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter" && newOmexName?.trim() && !loadingomex && !isLoading)
                                        void handleCreate();
                                }}
                                className="bg-raised min-w-0 flex-1"
                            />
                            <Button
                                type="button"
                                disabled={!newOmexName?.trim() || loadingomex || isLoading}
                                onClick={handleCreate}
                            >
                                {loadingomex ? <Spinner /> : <Plus />}
                                Create
                            </Button>
                        </div>
                        <p id="newOmexName-hint" className="text-subtle-foreground text-xs">
                            Letters, digits, spaces, - and _ only. Creates an empty EnzymeML v2 document.
                        </p>
                    </Field>
                )}

                {hasDocs && (
                    <Field className="min-w-0">
                        <FieldLabel className="text-[13px] font-semibold">
                            {readOnly ? "View a document" : "Open an existing document"}
                        </FieldLabel>
                        <div className="flex gap-2">
                            <Select value={selOmex ?? ""} onValueChange={(val) => setSelOmex(val)}>
                                <SelectTrigger id="fileselexp" className="bg-raised min-w-0 flex-1">
                                    <SelectValue placeholder="Select an EnzymeML document" />
                                </SelectTrigger>
                                <SelectContent>
                                    {omexFiles?.map((file: any) => (
                                        <SelectItem key={file.id} value={file.id}>
                                            <span className="flex w-full items-center justify-between gap-4">
                                                <span className="truncate">{file.file_name}</span>
                                                {file.last_modified && (
                                                    <span className="font-data text-subtle-foreground shrink-0 text-xs">
                                                        {new Date(file.last_modified).toLocaleString()}
                                                    </span>
                                                )}
                                            </span>
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                            <Button
                                type="button"
                                variant={loadorcreateOmex ? "outline" : "default"}
                                disabled={!selOmex || loadingomex || isLoading}
                                onClick={handleLoad}
                            >
                                {loadingomex ? <Spinner /> : <FolderOpen />}
                                Open
                            </Button>
                        </div>
                        <p className="text-subtle-foreground text-xs">
                            {omexFiles.length} EnzymeML document{omexFiles.length === 1 ? "" : "s"} in this workspace.
                        </p>
                    </Field>
                )}
            </section>
        );

        const header = (
            <header className="flex min-w-0 flex-col gap-3">
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
                    <h1
                        className="min-w-0 max-w-full truncate text-[26px] font-semibold tracking-[-0.02em] sm:text-[30px]"
                        title={documentMeta?.name ? `${documentMeta.name} — file ${loadedFileName}` : loadedFileName}
                    >
                        {documentMeta?.name || loadedFileName}
                    </h1>
                    {!docTransitioning && selectedOmexId && !readOnly && onEditDocument && (
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="text-muted-foreground hover:text-foreground size-8 shrink-0"
                            onClick={onEditDocument}
                            aria-label="Rename or edit document details"
                            title="Rename, describe, and add references"
                        >
                            <PencilLine className="size-4" />
                        </Button>
                    )}
                    {sourceVersion && (
                        <span className="text-muted-foreground inline-flex h-6 items-center rounded-md border px-2 text-xs font-semibold">
                            EnzymeML {sourceVersion}
                        </span>
                    )}
                    {isV1 && !docTransitioning && active_workspace && selectedOmexId && !readOnly && (
                        <Chip tone="warning" title="v1 documents are converted on export; convert to edit natively">
                            <Link
                                to={`/dash/${active_workspace}/convert?fileId=${selectedOmexId}`}
                                className="inline-flex items-center gap-1.5"
                            >
                                <ArrowRightLeft />
                                Convert to v2
                            </Link>
                        </Chip>
                    )}
                </div>

                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {docTransitioning ? (
                        <Chip tone="muted">
                            <Spinner className="size-3.5" />
                            {loadorcreateOmex ? "Reconnecting…" : "Loading…"}
                        </Chip>
                    ) : isConnected ? (
                        <Chip tone="success" title="Live sync connected — edits save as you make them">
                            <span className="relative flex size-2">
                                <span className="bg-success absolute inline-flex h-full w-full animate-ping rounded-full opacity-60" />
                                <span className="bg-success relative inline-flex size-2 rounded-full" />
                            </span>
                            Synced
                        </Chip>
                    ) : (
                        <Chip tone="danger" title="Changes won't sync until you reconnect">
                            <span className="bg-danger size-2 rounded-full" />
                            Disconnected
                        </Chip>
                    )}

                    {documentMeta?.modified && (
                        <Chip tone="muted" title={`Document last modified ${new Date(documentMeta.modified).toLocaleString()} (recorded in the document's "modified" field)`}>
                            <Clock className="size-3.5" />
                            Modified {formatDocumentDate(documentMeta.modified)}
                        </Chip>
                    )}

                    {warnings.length > 0 && (
                        <Chip
                            tone="warning"
                            onClick={onShowWarnings}
                            title={`Open the ${warnings.length} validation warning${warnings.length === 1 ? "" : "s"}`}
                        >
                            <TriangleAlert />
                            {warnings.length} warning{warnings.length === 1 ? "" : "s"}
                        </Chip>
                    )}

                    {lastModified && (
                        <span className="text-subtle-foreground font-data text-[13px]">
                            Saved {lastModified.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} ·{" "}
                            {lastModified.toLocaleDateString([], { day: "2-digit", month: "short", year: "numeric" })}
                        </span>
                    )}

                    <div className="ml-auto flex flex-wrap items-center gap-2">
                        {!docTransitioning && (
                            <TooltipProvider>
                                <Tooltip>
                                    <TooltipTrigger asChild>
                                        <Button
                                            id="refresh-socket-btn"
                                            variant={isConnected ? "ghost" : "destructive"}
                                            size={isConnected ? "icon-sm" : "sm"}
                                            aria-label={isConnected ? "Refresh connection" : "Reconnect"}
                                            onClick={handleRefresh}
                                        >
                                            <RefreshCw className="size-3.5" />
                                            {!isConnected && "Reconnect"}
                                        </Button>
                                    </TooltipTrigger>
                                    <TooltipContent>
                                        {isConnected ? "Refresh connection" : "Reconnect live sync"}
                                    </TooltipContent>
                                </Tooltip>
                            </TooltipProvider>
                        )}
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={handleShowHistory}
                            disabled={!selectedOmexId || loadingomex || isLoading}
                        >
                            <History />
                            History
                        </Button>
                        {!readOnly && (
                            <Button
                                variant="outline"
                                size="sm"
                                className="text-danger hover:bg-danger-wash hover:text-danger"
                                onClick={handleReset}
                                disabled={!selectedOmexId || loadingomex || isLoading}
                            >
                                <RotateCcw />
                                Reset
                            </Button>
                        )}
                        <Button
                            variant="outline"
                            size="sm"
                            aria-expanded={pickerOpen}
                            onClick={() => setPickerOpen((v) => !v)}
                        >
                            <FolderOpen />
                            Open
                            <ChevronDown className={cn("size-3.5 transition-transform", pickerOpen && "rotate-180")} />
                        </Button>
                        {active_workspace && selectedOmexId && (
                            <Button size="sm" asChild>
                                <Link to={`/dash/${active_workspace}/export`}>
                                    <Download />
                                    Export
                                </Link>
                            </Button>
                        )}
                    </div>
                </div>
            </header>
        );

        const overview = (
            <div className="bg-card grid min-w-0 grid-cols-2 overflow-hidden rounded-xl border shadow-card @3xl/main:grid-cols-4">
                {[
                    {
                        key: "species" as SectionKey,
                        label: "Entities",
                        value: counts.authors + counts.vessels + counts.species,
                        note: `${counts.authors} author${counts.authors === 1 ? "" : "s"} · ${counts.vessels} vessel${counts.vessels === 1 ? "" : "s"} · ${counts.species} species`,
                    },
                    {
                        key: "measurements" as SectionKey,
                        label: "Measurements",
                        value: counts.measurements,
                        note: counts.measurements === 0 ? "None yet" : "Time-course series",
                    },
                    {
                        key: "reactions" as SectionKey,
                        label: "Reactions",
                        value: counts.reactions,
                        note: isV1
                            ? `${counts.parameters} parameter${counts.parameters === 1 ? "" : "s"}`
                            : `${counts.equations} equation${counts.equations === 1 ? "" : "s"} · ${counts.parameters} parameter${counts.parameters === 1 ? "" : "s"}`,
                    },
                    {
                        key: (warnedSections[0]?.key ?? "authors") as SectionKey,
                        label: "Needs attention",
                        value: warnings.length,
                        note:
                            warnings.length === 0
                                ? "No validation warnings"
                                : warnedSections.length > 0
                                  ? warnedSections.map((s) => s.label).join(" · ")
                                  : "See the warnings list",
                        warn: warnings.length > 0,
                    },
                ].map((tile, i) => (
                    <button
                        key={tile.label}
                        type="button"
                        onClick={() => (tile.label === "Needs attention" && warnings.length > 0 ? onShowWarnings?.() : scrollTo(tile.key))}
                        className={cn(
                            "hover:bg-raised flex min-w-0 flex-col gap-1 px-4 py-3.5 text-left transition-colors",
                            i > 0 && "border-border-soft border-l",
                            i >= 2 && "border-border-soft border-t @3xl/main:border-t-0",
                            i === 2 && "border-l-0 @3xl/main:border-l",
                        )}
                    >
                        <span className="text-subtle-foreground text-xs">{tile.label}</span>
                        <span className={cn("font-data text-[22px] leading-tight font-medium", tile.warn && "text-warning")}>
                            {tile.value}
                        </span>
                        <span className={cn("truncate text-xs", tile.warn ? "text-warning" : "text-subtle-foreground")}>
                            {tile.note}
                        </span>
                    </button>
                ))}
            </div>
        );

        // A `#canvas-section-…` hash (the search palette's section results, a
        // shared link) scrolls to that section once the document is on screen.
        const { hash } = useLocation();
        useEffect(() => {
            const id = hash.replace(/^#/, "");
            if (!id.startsWith("canvas-section-") || docTransitioning || !isConnected) return;
            const frame = requestAnimationFrame(() => scrollToSection(id));
            return () => cancelAnimationFrame(frame);
        }, [hash, docTransitioning, isConnected]);

        // ── JSX ──

        return (
            <div className="flex w-full min-w-0 flex-1 flex-col gap-6">
                {readOnly && (
                    <div className="bg-warning-wash text-warning ring-state flex min-w-0 flex-wrap items-center gap-2 rounded-lg px-4 py-2.5 text-sm">
                        <Eye className="size-4 shrink-0" />
                        <span>
                            You have <strong>view-only</strong> access to this workspace. Editing is disabled.
                        </span>
                    </div>
                )}

                {!loadorcreateOmex && !docTransitioning ? (
                    <div className="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-6">
                        <div className="flex min-w-0 flex-col gap-2">
                            <h1 className="text-[26px] font-semibold tracking-[-0.02em]">
                                {readOnly ? "View documents" : "Canvas"}
                            </h1>
                            <p className="text-muted-foreground text-sm">
                                {readOnly
                                    ? "You are viewing this workspace in read-only mode. Open a document to inspect it."
                                    : "Create a new EnzymeML document, or open one that was uploaded to this workspace, and edit it with the integrated visualisation and analysis tools."}
                                {!readOnly && !hasDocs && (
                                    <>
                                        {" "}
                                        You currently have no documents —{" "}
                                        <Link
                                            to={`/dash/${active_workspace}/import`}
                                            className="text-brand font-medium underline underline-offset-2"
                                        >
                                            import a file
                                        </Link>{" "}
                                        or start from scratch below.
                                    </>
                                )}
                            </p>
                        </div>
                        {picker}
                    </div>
                ) : (
                    <>
                        {header}
                        {pickerOpen && picker}

                        {docTransitioning || !isConnected ? (
                            <CanvasSkeleton />
                        ) : (
                            <div className="flex min-w-0 flex-1 flex-col gap-4">
                                <CanvasSectionNavMobile sections={sections} />
                                {/* `items-start` matters: the outline is sticky and a
                                    stretched flex item has no room to travel through. */}
                                <div className="flex min-w-0 items-start gap-7">
                                    <CanvasSectionNav sections={sections} />

                                    <div className="flex min-w-0 flex-1 flex-col gap-8">
                                        {overview}

                                        {/* Authors & Vessels side by side */}
                                        <div className="grid grid-cols-1 gap-5 @4xl/main:grid-cols-2">
                                            <div id={SECTION_ID.authors} className="flex min-w-0 flex-col gap-3.5 scroll-mt-20">
                                                <SectionHeading icon={Users} title="Authors" count={counts.authors} note="Provenance, exported into the OMEX metadata">
                                                    {!readOnly && (
                                                        <AddButton label="Add author" onClick={handleNewAuthor} disabled={!canEdit} />
                                                    )}
                                                </SectionHeading>
                                                <div className="bg-card min-w-0 overflow-hidden rounded-xl border p-4 shadow-card">
                                                    <AuthorDisplay
                                                        readOnly={readOnly}
                                                        authorData={authorData}
                                                        onEditAuthor={handleEditAuthor}
                                                        onDeleteAuthor={handleDeleteAuthor}
                                                    />
                                                </div>
                                            </div>

                                            <div id={SECTION_ID.vessels} className="flex min-w-0 flex-col gap-3.5 scroll-mt-20">
                                                <SectionHeading
                                                    icon={TestTubes}
                                                    title="Vessels"
                                                    count={counts.vessels}
                                                    note={sourceVersion === "v2" ? "Required · volume and unit" : "Containers and vessels"}
                                                >
                                                    {!readOnly && (
                                                        <AddButton label="Add vessel" onClick={handleNewVessel} disabled={!canEdit} />
                                                    )}
                                                </SectionHeading>
                                                <div className="bg-card min-w-0 overflow-hidden rounded-xl border p-4 shadow-card">
                                                    <VesselsDisplay
                                                        readOnly={readOnly}
                                                        sourceVersion={sourceVersion}
                                                        vessels={vesselData}
                                                        onEditVessel={handleEditVessel}
                                                        onDeleteVessel={handleDeleteVessel}
                                                    />
                                                </div>
                                            </div>
                                        </div>

                                        {/* Species — Proteins / Small molecules (or Reactants) / Complexes */}
                                        <div id={SECTION_ID.species} className="flex min-w-0 flex-col gap-3.5 scroll-mt-20">
                                            <SectionHeading icon={Atom} title="Species" count={counts.species} note="Every entity referenced by a measurement or reaction" />
                                            <div className="grid grid-cols-1 gap-5 @4xl/main:grid-cols-2">
                                                <EntityCard
                                                    icon={Fingerprint}
                                                    title="Proteins"
                                                    count={counts.proteins}
                                                    action={!readOnly && <AddButton label="Add protein" onClick={handleNewProtein} disabled={!canEdit} />}
                                                >
                                                    <ProteinDisplay
                                                        readOnly={readOnly}
                                                        sourceVersion={sourceVersion}
                                                        proteins={proteinData}
                                                        onEditProteins={handleEditProtein}
                                                        onDeleteProtein={handleDeleteProtein}
                                                    />
                                                </EntityCard>

                                                <EntityCard
                                                    icon={isV1 ? Atom : (NucleusamdcIcon as any)}
                                                    title={isV1 ? "Reactants" : "Small molecules"}
                                                    count={counts.molecules}
                                                    action={
                                                        !readOnly && (
                                                            <AddButton
                                                                label={isV1 ? "Add reactant" : "Add small molecule"}
                                                                onClick={isV1 ? handleNewReactant : handleNewSmallMolecule}
                                                                disabled={!canEdit}
                                                            />
                                                        )
                                                    }
                                                >
                                                    {!isV1 ? (
                                                        <SmallMoleculeDisplay
                                                            readOnly={readOnly}
                                                            sourceVersion={sourceVersion}
                                                            smallMolecules={smallMoleculeData}
                                                            onEditSmallMolecule={handleEditSmallMolecule}
                                                            onDeleteSmallMolecule={handleDeleteSmallMoleculeById}
                                                        />
                                                    ) : (
                                                        <ReactantsDisplay
                                                            reactants={reactantData}
                                                            onEditReactant={handleEditReactant}
                                                            onDeleteReactant={handleDeleteReactantById}
                                                            readOnly={readOnly}
                                                        />
                                                    )}
                                                </EntityCard>

                                                <EntityCard
                                                    icon={Boxes}
                                                    title="Complexes"
                                                    count={counts.complexes}
                                                    action={!readOnly && <AddButton label="Add complex" onClick={openNewComplexModal} disabled={!canEdit} />}
                                                >
                                                    <ComplexData
                                                        readOnly={readOnly}
                                                        sourceVersion={sourceVersion}
                                                        complexData={complexData}
                                                        proteins={proteinData}
                                                        reactants={reactantData}
                                                        onEditComplex={openEditComplexModal}
                                                        onDeleteComplex={onDeleteComplex}
                                                    />
                                                </EntityCard>
                                            </div>
                                        </div>

                                        {/* Measurements */}
                                        <div id={SECTION_ID.measurements} className="flex min-w-0 flex-col gap-3.5 scroll-mt-20">
                                            <SectionHeading
                                                icon={ActivityIcon}
                                                title="Measurements"
                                                count={counts.measurements}
                                                note="Time-course series and the plate replicates linked to each one"
                                            >
                                                {!readOnly && (
                                                    <>
                                                        <Button
                                                            variant="outline"
                                                            size="xs"
                                                            className="h-7 gap-1.5 px-2"
                                                            onClick={onCreateMeasurementsFromFile}
                                                            disabled={!canEdit}
                                                        >
                                                            <FileSpreadsheet className="size-3.5" />
                                                            From plate file
                                                        </Button>
                                                        {!isV1 && onConvertPlateOnServer && (
                                                            <TooltipProvider>
                                                                <Tooltip>
                                                                    <TooltipTrigger asChild>
                                                                        <Button
                                                                            variant="outline"
                                                                            size="xs"
                                                                            className="h-7 gap-1.5 px-2"
                                                                            onClick={onConvertPlateOnServer}
                                                                            disabled={!canEdit}
                                                                        >
                                                                            <ScanSearch className="size-3.5" />
                                                                            Convert whole plate
                                                                        </Button>
                                                                    </TooltipTrigger>
                                                                    <TooltipContent>
                                                                        Map every well on the server, with species binding, calibration and a curation audit
                                                                    </TooltipContent>
                                                                </Tooltip>
                                                            </TooltipProvider>
                                                        )}
                                                        {!isV1 && onAddFromProtocol && (
                                                            <Button
                                                                variant="outline"
                                                                size="xs"
                                                                className="h-7 gap-1.5 px-2"
                                                                onClick={onAddFromProtocol}
                                                                disabled={!canEdit}
                                                            >
                                                                <Bot className="size-3.5" />
                                                                From protocol
                                                            </Button>
                                                        )}
                                                        <TooltipProvider>
                                                            <Tooltip>
                                                                <TooltipTrigger asChild>
                                                                    <Button
                                                                        variant="ghost"
                                                                        size="icon-xs"
                                                                        className="size-7"
                                                                        onClick={onManagePlateLinks}
                                                                        aria-label="Manage plate-reader links"
                                                                        disabled={!canEdit}
                                                                    >
                                                                        <Link2 className="size-3.5" />
                                                                    </Button>
                                                                </TooltipTrigger>
                                                                <TooltipContent>
                                                                    Find and remove plate-reader links to this document
                                                                </TooltipContent>
                                                            </Tooltip>
                                                        </TooltipProvider>
                                                        <AddButton label="Add measurement" onClick={handleAddMeasurement} disabled={!canEdit} />
                                                    </>
                                                )}
                                            </SectionHeading>
                                            {/* No wrapper card: MeasurementPanel renders the series list
                                                and the detail pane as its own cards. */}
                                            <MeasurementPanel
                                                readOnly={readOnly}
                                                sourceVersion={sourceVersion}
                                                measurementsData={measurementsData}
                                                selectedMeasurementKey={selectedMeasurementKey}
                                                onSelectMeasurement={handleSelectMeasurement}
                                                onCopyMeasurement={handleCopyMeasurement}
                                                onDeleteMeasurement={handleDeleteMeasurement}
                                                onAddMeasurement={handleAddMeasurement}
                                                proteinData={proteinData}
                                                reactantData={reactantData}
                                                smallMoleculeData={smallMoleculeData}
                                                complexData={complexData}
                                                onAddExistSpecies={handleAddExistNewSpecies}
                                                onUpdateSpeciesData={handleUpdateSpeciesData}
                                                onApplyPeakAnalysis={handleApplyPeakAnalysis}
                                                onDeriveSeries={handleDeriveSpeciesSeries}
                                                onSaveAnalysisParameter={handleSaveAnalysisParameter}
                                                onImportPlateReplicates={openImportPlateReplicatesModal}
                                                onDeleteSpecies={handleDeleteSpeciesModal}
                                                onDeleteReplicate={handleDeleteReplicate}
                                                updateEnvMetrics={updateEnvMetrics}
                                            />
                                        </div>

                                        {/* Reactions — Equations & Parameters side by side, the list below.
                                            `content-auto` lets the browser skip layout and paint for this
                                            section (KaTeX-heavy) while it is off screen. */}
                                        <div id={SECTION_ID.reactions} className="content-auto flex min-w-0 flex-col gap-3.5 scroll-mt-20">
                                            <SectionHeading
                                                icon={Orbit}
                                                title="Reactions"
                                                count={counts.reactions}
                                                note="Reaction network, rate equations and the parameters they fit"
                                            >
                                                {!isV1 && onFitKinetics && selectedOmexId && (
                                                    <Button
                                                        variant="outline"
                                                        size="xs"
                                                        className="h-7 gap-1.5 px-2"
                                                        onClick={onFitKinetics}
                                                        disabled={docTransitioning}
                                                        title="Estimate parameters from all measurements at once"
                                                    >
                                                        <Sigma className="size-3.5" />
                                                        Fit parameters
                                                    </Button>
                                                )}
                                                {!isV1 && active_workspace && selectedOmexId && (
                                                    <Button variant="outline" size="xs" className="h-7 gap-1.5 px-2" asChild title="Plate design, initial rates, rate-law comparison, profiles and simulation">
                                                        <Link to={`/dash/${active_workspace}/analysis?fileId=${selectedOmexId}`}>
                                                            <FlaskConical className="size-3.5" />
                                                            Analysis workbench
                                                        </Link>
                                                    </Button>
                                                )}
                                            </SectionHeading>
                                            <div className="grid grid-cols-1 gap-5 @4xl/main:grid-cols-2">
                                                {!isV1 && (
                                                    <EntityCard
                                                        icon={FunctionSquare}
                                                        title="Equations"
                                                        count={counts.equations}
                                                        action={!readOnly && <AddButton label="Add equation" onClick={openNewEquationModal} disabled={!canEdit} />}
                                                    >
                                                        <EquationsDisplay
                                                            readOnly={readOnly}
                                                            equations={equationData}
                                                            onEditEquation={openEditEquationModal}
                                                            onDeleteEquation={handleDeleteEquation}
                                                        />
                                                    </EntityCard>
                                                )}

                                                <EntityCard
                                                    icon={Sigma}
                                                    title="Parameters"
                                                    count={counts.parameters}
                                                    className={isV1 ? "@4xl/main:col-span-2" : undefined}
                                                    action={!readOnly && <AddButton label="Add parameter" onClick={openNewParameterModal} disabled={!canEdit} />}
                                                >
                                                    <ParametersDisplay
                                                        readOnly={readOnly}
                                                        sourceVersion={sourceVersion}
                                                        parameters={parameterData}
                                                        onEditParameter={openEditParameterModal}
                                                        onDeleteParameter={handleDeleteParameter}
                                                    />
                                                </EntityCard>

                                                <EntityCard
                                                    icon={Orbit}
                                                    title="Reaction list"
                                                    count={counts.reactions}
                                                    className="@4xl/main:col-span-2"
                                                    action={!readOnly && <AddButton label="Add reaction" onClick={openNewReactionModal} disabled={!canEdit} />}
                                                >
                                                    <ReactionData
                                                        readOnly={readOnly}
                                                        sourceVersion={sourceVersion}
                                                        reactions={reactionData}
                                                        proteins={proteinData}
                                                        reactants={reactantData}
                                                        complexes={complexData}
                                                        smallMolecules={smallMoleculeData}
                                                        onEditReaction={openEditReactionModal}
                                                        onDeleteReaction={onDeleteReaction}
                                                    />
                                                </EntityCard>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        )}
                    </>
                )}
            </div>
        );
    },
);

export default EditCreateTab;
