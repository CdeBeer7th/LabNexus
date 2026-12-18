import {
    ArrowRightLeft,
    Beaker,
    CheckCircle2,
    Copy,
    Download,
    ExternalLink,
    FileWarning,
    Info,
    LoaderCircle,
    Plus,
    ShieldCheck,
    Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { useWorkspaces } from "../../contexts/WorkspacesContext";
import { fetchOmexData, convertOmexV1ToV2 } from "../../utils/api";
import type { ValidationError } from "../../utils/jsonschema-enzymeml-validator";
import {
    addCreator,
    addVessel,
    analyzeConversionRequirements,
    assignVesselToAllUnassigned,
    assignVesselToSpecies,
    beginV1ToV2Conversion,
    completeVessel,
    finalizeV1ToV2Conversion,
    listCreators,
    setCreatorField,
    type ConversionIssue,
} from "../../utils/v1-to-v2-convert";
import type { EnzymeMLDocument } from "@/types/enzymeml";
import { ValidationWarningsDrawer } from "../display/ValidationWarningsDrawer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";

// Not "EnzymeMLV2 *" and either flagged is_enzymeml or a known v1 spec_type —
// same convention ExportPage/ManageFiles use to tell v1 and v2 stored files apart.
const V1_ENZYMEML_TYPES = new Set([
    "enzymeml",
    "fresh_enzymeml",
    "EnzymeML Omex",
    "EnzymeMLV1 Omex",
    "EnzymeML Definition",
    "EnzymeMLV1 JSON",
]);

function isV1EnzymeMLFile(file: { type?: string; is_enzymeml?: boolean }): boolean {
    const type = file.type ?? "";
    if (type.startsWith("EnzymeMLV2")) return false;
    return file.is_enzymeml === true || V1_ENZYMEML_TYPES.has(type);
}

interface AddVesselFormProps {
    onAdd: (vessel: { name: string; volume: number; unit: string }) => void;
    label: string;
}

function AddVesselForm({ onAdd, label }: AddVesselFormProps) {
    const [name, setName] = useState("");
    const [volume, setVolume] = useState("");
    const [unit, setUnit] = useState("mL");
    const canAdd = name.trim() !== "" && volume.trim() !== "" && !Number.isNaN(Number(volume));

    return (
        <div className="flex flex-col gap-2 rounded-md border border-dashed border-border p-3">
            <p className="text-xs font-medium text-muted-foreground">{label}</p>
            <div className="grid grid-cols-3 gap-2">
                <Input
                    placeholder="Name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="h-8 text-xs"
                />
                <Input
                    placeholder="Volume"
                    type="number"
                    value={volume}
                    onChange={(e) => setVolume(e.target.value)}
                    className="h-8 text-xs"
                />
                <Input
                    placeholder="Unit (e.g. mL)"
                    value={unit}
                    onChange={(e) => setUnit(e.target.value)}
                    className="h-8 text-xs"
                />
            </div>
            <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canAdd}
                onClick={() => {
                    onAdd({ name: name.trim(), volume: Number(volume), unit: unit.trim() || "mL" });
                    setName("");
                    setVolume("");
                }}
            >
                <Plus className="size-3.5 mr-1.5" />
                Create vessel
            </Button>
        </div>
    );
}

function AddCreatorForm({
    onAdd,
}: {
    onAdd: (creator: { given_name: string; family_name: string; mail: string }) => void;
}) {
    const [given, setGiven] = useState("");
    const [family, setFamily] = useState("");
    const [mail, setMail] = useState("");
    const canAdd = given.trim() !== "" && family.trim() !== "" && mail.trim() !== "";

    return (
        <div className="flex flex-col gap-2 rounded-md border border-dashed border-border p-3">
            <p className="text-xs font-medium text-muted-foreground">Add a creator</p>
            <div className="grid grid-cols-3 gap-2">
                <Input
                    placeholder="First name"
                    value={given}
                    onChange={(e) => setGiven(e.target.value)}
                    className="h-8 text-xs"
                />
                <Input
                    placeholder="Last name"
                    value={family}
                    onChange={(e) => setFamily(e.target.value)}
                    className="h-8 text-xs"
                />
                <Input
                    placeholder="Email"
                    type="email"
                    value={mail}
                    onChange={(e) => setMail(e.target.value)}
                    className="h-8 text-xs"
                />
            </div>
            <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canAdd}
                onClick={() => {
                    onAdd({ given_name: given.trim(), family_name: family.trim(), mail: mail.trim() });
                    setGiven("");
                    setFamily("");
                    setMail("");
                }}
            >
                <Plus className="size-3.5 mr-1.5" />
                Add creator
            </Button>
        </div>
    );
}

function CompleteVesselRow({
    name,
    volume: initialVolume,
    unit: initialUnit,
    onSave,
}: {
    name: string;
    volume?: number | null;
    unit?: unknown;
    onSave: (volume: number, unit: string) => void;
}) {
    const [volume, setVolume] = useState(initialVolume == null ? "" : String(initialVolume));
    const [unit, setUnit] = useState(
        typeof initialUnit === "string" && initialUnit ? initialUnit : "mL",
    );
    const canSave =
        volume.trim() !== "" && Number.isFinite(Number(volume)) && unit.trim() !== "";

    return (
        <div className="grid grid-cols-[1fr_6rem_6rem_auto] items-center gap-2 text-sm">
            <span className="truncate">{name}</span>
            <Input
                aria-label={`Volume of ${name}`}
                placeholder="Volume"
                type="number"
                value={volume}
                onChange={(e) => setVolume(e.target.value)}
                className="h-8 text-xs"
            />
            <Input
                aria-label={`Volume unit of ${name}`}
                placeholder="Unit"
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                className="h-8 text-xs"
            />
            <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canSave}
                onClick={() => onSave(Number(volume), unit.trim())}
            >
                Set
            </Button>
        </div>
    );
}

interface ConvertResult {
    new_id: string;
    file_name: string;
    jsonld: string;
}

const ConvertPage = () => {
    const { active_workspace, workspaces, setRefresh } = useWorkspaces();
    const [searchParams] = useSearchParams();

    const [sourceFileId, setSourceFileId] = useState<string | null>(null);
    const [loadingSource, setLoadingSource] = useState(false);
    const [internalDoc, setInternalDoc] = useState<EnzymeMLDocument | null>(null);
    // Ids and names that had to be generated when the document was loaded.
    const [idNotes, setIdNotes] = useState<string[]>([]);
    const [converting, setConverting] = useState(false);
    const [result, setResult] = useState<ConvertResult | null>(null);
    const [drawerErrors, setDrawerErrors] = useState<ValidationError[]>([]);

    const v1Docs = useMemo(() => {
        if (!workspaces || !active_workspace) return [];
        const workspace = workspaces.find((ws) => ws.id === active_workspace);
        const filtered = workspace?.files.filter(isV1EnzymeMLFile) ?? [];
        return filtered.sort((a, b) => (b.last_modified ?? "").localeCompare(a.last_modified ?? ""));
    }, [workspaces, active_workspace]);

    // Preselect a file passed in from the Import/Canvas "Convert this document" links.
    useEffect(() => {
        const fid = searchParams.get("fileId");
        if (fid && sourceFileId === null && v1Docs.some((f) => f.id === fid)) {
            setSourceFileId(fid);
        }
    }, [searchParams, v1Docs, sourceFileId]);

    const selectedFile = useMemo(
        () => v1Docs.find((f) => f.id === sourceFileId) ?? null,
        [v1Docs, sourceFileId],
    );

    // Load + normalize the selected v1 document whenever it changes.
    useEffect(() => {
        if (!sourceFileId) {
            setInternalDoc(null);
            return;
        }
        let cancelled = false;
        setLoadingSource(true);
        // Never leave the previous document convertible under the new file's id.
        setInternalDoc(null);
        setResult(null);
        setDrawerErrors([]);
        (async () => {
            try {
                const raw = await fetchOmexData(sourceFileId);
                if (cancelled) return;
                const { internal, notes } = beginV1ToV2Conversion(raw);
                setIdNotes(notes);
                setInternalDoc(internal);
            } catch {
                if (!cancelled) toast.error("Could not load the selected document.");
            } finally {
                if (!cancelled) setLoadingSource(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [sourceFileId]);

    const issues: ConversionIssue[] = useMemo(
        () => (internalDoc ? analyzeConversionRequirements(internalDoc) : []),
        [internalDoc],
    );
    const vesselIssues = useMemo(
        () => issues.filter((i) => i.kind === "no-vessels" || i.kind === "missing-vessel"),
        [issues],
    );
    const incompleteVessels = useMemo(
        () =>
            issues.flatMap((i) => {
                const vessel = i.vesselId ? internalDoc?.vessels[i.vesselId] : undefined;
                return i.kind === "incomplete-vessel" && vessel ? [vessel] : [];
            }),
        [issues, internalDoc],
    );
    const creatorIssues = useMemo(
        () => issues.filter((i) => i.kind === "no-creators" || i.kind === "missing-creator-field"),
        [issues],
    );

    const vesselOptions = useMemo(
        () => Object.values(internalDoc?.vessels ?? {}),
        [internalDoc],
    );
    const creators = useMemo(() => (internalDoc ? listCreators(internalDoc) : []), [internalDoc]);

    // Preview of what conversion will do — computed even while issues remain
    // outstanding so replicate-expansion/auto-fix counts are visible early.
    const preview = useMemo(
        () => (internalDoc ? finalizeV1ToV2Conversion(internalDoc, idNotes) : null),
        [internalDoc, idNotes],
    );
    const dynamicNotes = preview ? preview.notes.slice(1) : [];

    const handleConvert = useCallback(async () => {
        if (!internalDoc || !sourceFileId || !active_workspace) return;
        setConverting(true);
        setDrawerErrors([]);
        try {
            const { document } = finalizeV1ToV2Conversion(internalDoc);

            const { getEnzymeMLValidator } = await import(
                "../../utils/jsonschema-enzymeml-validator"
            );
            const validator = await getEnzymeMLValidator();
            const valid = validator.validate(document);
            if (!valid && validator.errors) {
                setDrawerErrors(
                    validator.errors.map((e) => ({
                        code: "SCHEMA_VALIDATION_FAILED",
                        message: `${e.instancePath || "/"} ${e.message}`,
                        path: e.instancePath || "/",
                        keyword: e.keyword,
                    })),
                );
                toast.error("The converted document did not pass v2 schema validation.");
                return;
            }

            const res = await convertOmexV1ToV2(active_workspace, sourceFileId, document);
            setResult(res);
            setRefresh(true);
            toast.success("Converted to v2!");
        } catch (err) {
            const message = err instanceof Error ? err.message : "Conversion failed.";
            setDrawerErrors([{ code: "UPLOAD_FAILED", message }]);
            toast.error(message);
        } finally {
            setConverting(false);
        }
    }, [internalDoc, sourceFileId, active_workspace, setRefresh]);

    const handleDownloadJsonLd = useCallback(() => {
        if (!result) return;
        const blob = new Blob([result.jsonld], { type: "application/ld+json" });
        const link = document.createElement("a");
        link.download = result.file_name.replace(/\.json$/, ".jsonld");
        link.href = URL.createObjectURL(blob);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(link.href);
    }, [result]);

    const handleCopyJsonLd = useCallback(() => {
        if (!result) return;
        navigator.clipboard
            .writeText(result.jsonld)
            .then(() => toast.success("Copied JSON-LD to clipboard."))
            .catch(() => toast.error("Could not copy to clipboard."));
    }, [result]);

    const handleStartOver = useCallback(() => {
        setSourceFileId(null);
        setInternalDoc(null);
        setResult(null);
        setDrawerErrors([]);
    }, []);

    if (!active_workspace) {
        return (
            <div className="flex flex-col items-center justify-center h-64 gap-3 text-muted-foreground animate-in fade-in duration-300">
                <ArrowRightLeft className="size-8 opacity-25" />
                <p className="text-sm">
                    Select or create a workspace from the sidebar to get started.
                </p>
            </div>
        );
    }

    return (
        <div className="px-6 pb-6 w-full @3xl/main:max-w-3xl mx-auto animate-in fade-in slide-in-from-bottom-2 duration-300">
            <div className="flex flex-col gap-2 mb-8">
                <div className="flex items-center gap-2">
                    <ArrowRightLeft className="text-primary size-6" />
                    <h1 className="text-3xl font-bold tracking-tight">Convert v1 to v2</h1>
                </div>
                <p className="text-muted-foreground text-sm leading-relaxed">
                    Convert an already-uploaded EnzymeML v1 document into a new v2
                    document. Conversion runs in your browser and only saves once the
                    result validates.
                </p>
            </div>

            {v1Docs.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-4 py-16 rounded-xl border-2 border-dashed border-border/50 text-center text-muted-foreground animate-in fade-in duration-300">
                    <ArrowRightLeft className="size-10 opacity-20" />
                    <div className="flex flex-col gap-1.5 max-w-xs">
                        <p className="text-sm font-medium text-foreground/70">
                            No v1 documents to convert
                        </p>
                        <p className="text-xs leading-relaxed">
                            Import an EnzymeML v1 document first, then come back here to convert it.
                        </p>
                    </div>
                </div>
            ) : (
                <div className="flex flex-col gap-5">
                    <FieldGroup>
                        <Field>
                            <FieldLabel className="text-sm font-medium">
                                v1 document to convert
                            </FieldLabel>
                            <Select value={sourceFileId ?? ""} onValueChange={setSourceFileId}>
                                <SelectTrigger className="w-full">
                                    <SelectValue placeholder="Select a v1 EnzymeML document" />
                                </SelectTrigger>
                                <SelectContent>
                                    {v1Docs.map((file) => (
                                        <SelectItem key={file.id} value={file.id}>
                                            <span className="flex items-center justify-between w-full gap-4">
                                                <span className="truncate">{file.file_name}</span>
                                                {file.last_modified && (
                                                    <span className="text-xs text-muted-foreground shrink-0">
                                                        {new Date(file.last_modified).toLocaleDateString()}
                                                    </span>
                                                )}
                                            </span>
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                            {selectedFile && (
                                <div className="flex items-center gap-2 mt-1.5">
                                    <Badge variant="outline" className="text-[10px] h-5">
                                        {selectedFile.type ?? "EnzymeML v1"}
                                    </Badge>
                                </div>
                            )}
                        </Field>
                    </FieldGroup>

                    {loadingSource && (
                        <div className="flex justify-center items-center h-14 gap-3 text-muted-foreground">
                            <LoaderCircle className="size-5 animate-spin" />
                            <span className="text-sm">Loading document…</span>
                        </div>
                    )}

                    {internalDoc && !result && (
                        <>
                            {/* Explanation — always shown once a document is loaded */}
                            <Card className="shadow-none border-primary/20 bg-primary/3">
                                <CardHeader>
                                    <CardTitle className="text-base flex items-center gap-2">
                                        <Info className="size-4 text-primary" />
                                        What conversion changes
                                    </CardTitle>
                                </CardHeader>
                                <CardContent className="text-sm text-muted-foreground flex flex-col gap-4">
                                    <div className="flex items-start gap-2.5 rounded-md border border-emerald-500/30 bg-emerald-500/5 px-3 py-2.5 text-foreground">
                                        <ShieldCheck className="size-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                                        <p className="text-sm leading-relaxed">
                                            <span className="font-medium">
                                                No data loss is possible here.
                                            </span>{" "}
                                            Converting reads your v1 document and builds a transformed copy
                                            of it in your browser; it never edits or deletes anything.
                                            Nothing is saved until that copy passes validation, and even
                                            then it's written as a brand-new document — your original v1
                                            file is left exactly as it was, and you can convert it again at
                                            any time.
                                        </p>
                                    </div>

                                    <dl className="flex flex-col gap-3">
                                        <div>
                                            <dt className="font-medium text-foreground">Identifiers</dt>
                                            <dd>
                                                Existing ids are kept. v2 requires a unique id and a name on
                                                every entry, so where v1 left one out or used it twice, one is
                                                generated and every reference to it is updated.
                                            </dd>
                                        </div>
                                        <div>
                                            <dt className="font-medium text-foreground">Creators</dt>
                                            <dd>Carried over unchanged — name and email.</dd>
                                        </div>
                                        <div>
                                            <dt className="font-medium text-foreground">Vessels</dt>
                                            <dd>
                                                Carried over unchanged. Volume and unit stay the same value
                                                — the unit is just re-expressed in v2&apos;s structured unit
                                                format instead of a plain text string.
                                            </dd>
                                        </div>
                                        <div>
                                            <dt className="font-medium text-foreground">
                                                Proteins, small molecules &amp; complexes
                                            </dt>
                                            <dd>
                                                Carried over unchanged — name, structure (SMILES/InChI),
                                                sequence, EC number, organism, and vessel assignment. v1
                                                &quot;reactants&quot; are renamed &quot;small molecules&quot;
                                                in v2 — same data, new collection name. A few v1-only
                                                fields with no v2 equivalent at the species level (UniProt
                                                ID, a species-level default concentration, Beer-Lambert
                                                values set directly on the species rather than per
                                                measurement) aren&apos;t part of the new document, since v2
                                                has nowhere to put them there — the actual measured
                                                concentration data lives per-measurement instead (see
                                                Measurements below) and is fully preserved.
                                            </dd>
                                        </div>
                                        <div>
                                            <dt className="font-medium text-foreground">STRENDA provenance</dt>
                                            <dd>
                                                Not carried over. Gene names, preparation and purity notes,
                                                and the assay, analysis and calibration descriptions are
                                                stored by LabNexus alongside a document, but EnzymeML has no
                                                field for them, and the new copy is plain EnzymeML v2. They
                                                remain on your v1 original; re-enter them on the new document
                                                if you need them there.
                                            </dd>
                                        </div>
                                        <div>
                                            <dt className="font-medium text-foreground">Reactions</dt>
                                            <dd>
                                                Carried over unchanged — species, stoichiometry, and any
                                                kinetic law. v1&apos;s &quot;educts&quot; list is renamed
                                                &quot;reactants&quot; in v2 (same stoichiometry data, new
                                                name — not to be confused with small molecules above). A
                                                reaction missing a reversible flag defaults to false, and a
                                                modifier takes its role from its v1 ontology term, or
                                                &quot;catalyst&quot; if it has none — both are required by v2 but not always set in v1.
                                            </dd>
                                        </div>
                                        <div>
                                            <dt className="font-medium text-foreground">Kinetic parameters</dt>
                                            <dd>
                                                v1 stores estimated rate parameters two ways: in a shared
                                                document-level list, or — more commonly — inline on each
                                                reaction&apos;s own kinetic model. Both are collected into
                                                v2&apos;s single top-level parameter list (value, bounds,
                                                and unit all carried over), and each reaction&apos;s equation
                                                is linked back to its parameters by name, so nothing is lost
                                                and every equation keeps working. If two reactions use the
                                                same name for different values, the later one is renamed, in
                                                its equation too.
                                            </dd>
                                        </div>
                                        <div>
                                            <dt className="font-medium text-foreground">
                                                Measurements &amp; replicates
                                            </dt>
                                            <dd>
                                                v2 has no &quot;replicate&quot; concept — one data series per
                                                species per measurement. A species with a single replicate
                                                converts directly, with all of its data and time points
                                                intact. A species with more than one replicate keeps its
                                                first replicate combined with the rest of that measurement,
                                                and every additional replicate becomes its own new
                                                measurement containing just that species and that one
                                                replicate — every data point survives, just reorganised into
                                                more measurements. Data type labels (e.g. &quot;abs&quot;,
                                                &quot;conc&quot;) are renamed to their full v2 equivalents
                                                (&quot;absorbance&quot;, &quot;concentration&quot;) — same
                                                data, new vocabulary. A document-level &quot;global time
                                                axis&quot; some v1 measurements carry as a convenience isn&apos;t
                                                part of v2&apos;s schema and isn&apos;t carried over, but
                                                every replicate&apos;s own time and data values — the actual
                                                measured points — are fully preserved.
                                            </dd>
                                        </div>
                                    </dl>

                                    {dynamicNotes.length > 0 && (
                                        <div>
                                            <p className="text-xs font-medium text-foreground/70 mb-1">
                                                Specific to this document:
                                            </p>
                                            <ul className="text-xs font-mono list-disc list-inside">
                                                {dynamicNotes.map((note, i) => (
                                                    <li key={i}>{note}</li>
                                                ))}
                                            </ul>
                                        </div>
                                    )}
                                </CardContent>
                            </Card>

                            {/* Vessel requirements */}
                            {vesselIssues.length > 0 && (
                                <Card className="border-amber-500/30 bg-amber-500/5">
                                    <CardHeader>
                                        <CardTitle className="text-base flex items-center gap-2">
                                            <Beaker className="size-4 text-amber-600 dark:text-amber-400" />
                                            Species need a vessel
                                        </CardTitle>
                                        <CardDescription>
                                            LabNexus requires every protein, small molecule, and complex to
                                            be placed in a vessel before converting to v2.
                                        </CardDescription>
                                    </CardHeader>
                                    <CardContent className="flex flex-col gap-3">
                                        {vesselOptions.length === 0 ? (
                                            <AddVesselForm
                                                label="This document has no vessels yet — create one to assign to every species below."
                                                onAdd={(v) => {
                                                    setInternalDoc((prev) => {
                                                        if (!prev) return prev;
                                                        const { internal: withVessel, vesselId } = addVessel(prev, v);
                                                        return assignVesselToAllUnassigned(withVessel, vesselId);
                                                    });
                                                }}
                                            />
                                        ) : (
                                            <>
                                                {vesselIssues.map((issue) => (
                                                    <div
                                                        key={issue.id}
                                                        className="flex items-center justify-between gap-3 text-sm"
                                                    >
                                                        <span className="truncate">{issue.speciesName}</span>
                                                        <Select
                                                            onValueChange={(vesselId) =>
                                                                setInternalDoc((prev) =>
                                                                    prev && issue.dictField && issue.speciesId
                                                                        ? assignVesselToSpecies(
                                                                              prev,
                                                                              issue.dictField,
                                                                              issue.speciesId,
                                                                              vesselId,
                                                                          )
                                                                        : prev,
                                                                )
                                                            }
                                                        >
                                                            <SelectTrigger className="w-48 h-8 text-xs">
                                                                <SelectValue placeholder="Choose vessel" />
                                                            </SelectTrigger>
                                                            <SelectContent>
                                                                {vesselOptions.map((v) => (
                                                                    <SelectItem key={v.id} value={v.id}>
                                                                        {v.name}
                                                                    </SelectItem>
                                                                ))}
                                                            </SelectContent>
                                                        </Select>
                                                    </div>
                                                ))}
                                                <details className="text-xs text-muted-foreground">
                                                    <summary className="cursor-pointer select-none">
                                                        + Create another vessel
                                                    </summary>
                                                    <div className="mt-2">
                                                        <AddVesselForm
                                                            label="New vessel"
                                                            onAdd={(v) =>
                                                                setInternalDoc((prev) => {
                                                                    if (!prev) return prev;
                                                                    const { internal: withVessel } = addVessel(prev, v);
                                                                    return withVessel;
                                                                })
                                                            }
                                                        />
                                                    </div>
                                                </details>
                                            </>
                                        )}
                                    </CardContent>
                                </Card>
                            )}

                            {/* Vessels v1 allowed without a volume or unit */}
                            {incompleteVessels.length > 0 && (
                                <Card className="border-amber-500/30 bg-amber-500/5">
                                    <CardHeader>
                                        <CardTitle className="text-base flex items-center gap-2">
                                            <Beaker className="size-4 text-amber-600 dark:text-amber-400" />
                                            Vessels need a volume
                                        </CardTitle>
                                        <CardDescription>
                                            v2 requires a volume and a unit for every vessel; v1 does not.
                                        </CardDescription>
                                    </CardHeader>
                                    <CardContent className="flex flex-col gap-3">
                                        {incompleteVessels.map((v) => (
                                            <CompleteVesselRow
                                                key={`${sourceFileId}:${v.id}`}
                                                name={v.name}
                                                volume={v.volume}
                                                unit={v.unit}
                                                onSave={(volume, unit) =>
                                                    setInternalDoc((prev) =>
                                                        prev ? completeVessel(prev, v.id, volume, unit) : prev,
                                                    )
                                                }
                                            />
                                        ))}
                                    </CardContent>
                                </Card>
                            )}

                            {/* Creator requirements */}
                            {creatorIssues.length > 0 && (
                                <Card className="border-amber-500/30 bg-amber-500/5">
                                    <CardHeader>
                                        <CardTitle className="text-base flex items-center gap-2">
                                            <Users className="size-4 text-amber-600 dark:text-amber-400" />
                                            Creator information
                                        </CardTitle>
                                        <CardDescription>
                                            v2 requires at least one creator with a first name, last name, and
                                            email.
                                        </CardDescription>
                                    </CardHeader>
                                    <CardContent className="flex flex-col gap-3">
                                        {creators.map((c) => (
                                            <div key={c.id} className="grid grid-cols-3 gap-2">
                                                <Input
                                                    placeholder="First name"
                                                    value={c.given_name ?? ""}
                                                    onChange={(e) =>
                                                        setInternalDoc((prev) =>
                                                            prev
                                                                ? setCreatorField(
                                                                      prev,
                                                                      c.id,
                                                                      "given_name",
                                                                      e.target.value,
                                                                  )
                                                                : prev,
                                                        )
                                                    }
                                                    className="h-8 text-xs"
                                                />
                                                <Input
                                                    placeholder="Last name"
                                                    value={c.family_name ?? ""}
                                                    onChange={(e) =>
                                                        setInternalDoc((prev) =>
                                                            prev
                                                                ? setCreatorField(
                                                                      prev,
                                                                      c.id,
                                                                      "family_name",
                                                                      e.target.value,
                                                                  )
                                                                : prev,
                                                        )
                                                    }
                                                    className="h-8 text-xs"
                                                />
                                                <Input
                                                    placeholder="Email"
                                                    value={c.mail ?? ""}
                                                    onChange={(e) =>
                                                        setInternalDoc((prev) =>
                                                            prev
                                                                ? setCreatorField(prev, c.id, "mail", e.target.value)
                                                                : prev,
                                                        )
                                                    }
                                                    className="h-8 text-xs"
                                                />
                                            </div>
                                        ))}
                                        <AddCreatorForm
                                            onAdd={(c) =>
                                                setInternalDoc((prev) => (prev ? addCreator(prev, c) : prev))
                                            }
                                        />
                                    </CardContent>
                                </Card>
                            )}

                            <Separator />

                            {issues.length > 0 && (
                                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                    <FileWarning className="size-3.5 shrink-0" />
                                    {issues.length} requirement{issues.length === 1 ? "" : "s"} left to
                                    resolve before this document can be converted.
                                </div>
                            )}

                            {converting ? (
                                <div className="flex justify-center items-center h-14 gap-3 text-muted-foreground">
                                    <LoaderCircle className="size-5 animate-spin" />
                                    <span className="text-sm">Converting…</span>
                                </div>
                            ) : (
                                <Button
                                    type="button"
                                    className="w-full gap-2"
                                    disabled={issues.length > 0}
                                    onClick={handleConvert}
                                >
                                    <ArrowRightLeft className="size-4" />
                                    Convert to v2
                                </Button>
                            )}
                        </>
                    )}

                    {result && (
                        <Card className="border-emerald-500/30 bg-emerald-500/5">
                            <CardHeader>
                                <CardTitle className="text-base flex items-center gap-2 text-emerald-600 dark:text-emerald-400">
                                    <CheckCircle2 className="size-4" />
                                    Converted to v2
                                </CardTitle>
                                <CardDescription>
                                    Saved as <span className="font-mono">{result.file_name}</span>. The
                                    original v1 document was left untouched.
                                </CardDescription>
                            </CardHeader>
                            <CardContent className="flex flex-col gap-3">
                                <div className="flex flex-wrap gap-2">
                                    <Button asChild size="sm">
                                        <Link to={`/dash/${active_workspace}/canvas/${result.new_id}`}>
                                            <ExternalLink className="size-3.5 mr-1.5" />
                                            Open in Canvas
                                        </Link>
                                    </Button>
                                    <Button size="sm" variant="outline" onClick={handleDownloadJsonLd}>
                                        <Download className="size-3.5 mr-1.5" />
                                        Download JSON-LD
                                    </Button>
                                    <Button size="sm" variant="outline" onClick={handleCopyJsonLd}>
                                        <Copy className="size-3.5 mr-1.5" />
                                        Copy JSON-LD
                                    </Button>
                                    <Button size="sm" variant="ghost" onClick={handleStartOver}>
                                        Convert another document
                                    </Button>
                                </div>
                                <details className="rounded-md border border-border bg-muted/30">
                                    <summary className="px-3 py-2 text-xs font-medium text-muted-foreground cursor-pointer select-none">
                                        View JSON-LD
                                    </summary>
                                    <pre className="px-3 pb-3 text-xs font-mono overflow-auto max-h-80 leading-relaxed">
                                        {result.jsonld}
                                    </pre>
                                </details>
                            </CardContent>
                        </Card>
                    )}
                </div>
            )}

            <ValidationWarningsDrawer
                warnings={drawerErrors}
                open={drawerErrors.length > 0}
                onClose={() => setDrawerErrors([])}
            />
        </div>
    );
};

export default ConvertPage;
