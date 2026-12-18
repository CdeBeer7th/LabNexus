// src/components/modals/SpectrometerLinkModal.tsx
//
// Links plate-reader (spectrometer) wells into an existing EnzymeML document.
// (Creating a brand-new document from a plate file lives in its sibling,
// SpectrometerCreateModal.)
//
// It always reads the structured export from GET /api/files/spectrometer/{id}
// (works for v1 and v2 target documents).
//
// Wells are binned to species: a bin is one (species, wavelength) pair, and
// several bins — across different species AND different detector wavelengths —
// can be staged and linked in one go. Wells are selected on a plate-map grid
// (click or drag); when a file holds more than one detector wavelength, a
// wavelength selector divides the plate.

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, Loader2, Trash2, FlaskConical } from "lucide-react";
import { toast } from "sonner";

import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
import {
    Field,
    FieldGroup,
    FieldLabel,
    FieldDescription,
} from "@/components/ui/field";
import { useWorkspaces } from "@/contexts/WorkspacesContext";
import { fetchOmexData, saveDocumentState } from "@/utils/api";
import { prepareLoadedOmexData } from "@/utils/enzymeml-adapter";
import { wavelengthToken } from "@/utils/spectrometer-adapt";
import {
    linkSpectrometerWells,
    linkSpectrometerWellsShared,
    type SharedBinInput,
    type SpeciesKind,
} from "@/utils/spectrometer-link";
import type { UnifiedPlateReaderOutput } from "@/types/spectrometer";
import type { EnzymeMLDocument, EnzymeMLV2Document } from "@/types/enzymeml";
import {
    PlateMap,
    WavelengthSelector,
    FilePicker,
    LoadingPlateRow,
    LinksAudit,
} from "./spectrometer-shared";
import {
    useSpectrometerFile,
    useSpectrometerLinks,
    type FileOption,
} from "./spectrometer-data";

type AnyDoc = EnzymeMLDocument | EnzymeMLV2Document;

function isV2Doc(doc: AnyDoc): doc is EnzymeMLV2Document {
    return Array.isArray((doc as EnzymeMLV2Document).vessels);
}

/**
 * A staged bin: the set of wells assigned to one species at one detector
 * wavelength. `id` is the composite `${speciesId}::${wavelengthIdx}` key, so
 * the same species at two wavelengths — or two species at one wavelength — are
 * distinct bins, while re-selecting the same pair edits the existing one.
 */
interface Allotment {
    id: string;
    speciesType: SpeciesKind;
    speciesId: string;
    wavelengthIdx: string;
    wells: string[];
}

interface Props {
    open: boolean;
    onClose: () => void;

    /** Spec file id when already known (SpectrometerSummary). */
    specFileId?: string;
    /** Pre-fetched structured data when already known (SpectrometerSummary). */
    spectrometerData?: UnifiedPlateReaderOutput;
    /** Spectrometer files to choose from when no specFileId is given (Canvas). */
    fileOptions?: FileOption[];

    /** Workspace used for the document list. */
    workspaceId?: string | null;
    /** Lock the link target to this document and hide the doc picker (Canvas). */
    fixedTargetOmexId?: string;

    /**
     * When linking into `fixedTargetOmexId`, that document is also the live,
     * in-memory doc a host Canvas is editing (via OmexContext) — routing the
     * update through here (instead of only `saveDocumentState`) keeps that
     * context's state, and therefore MeasurementPanel, in sync immediately
     * rather than only after some unrelated refetch. Not used (and not
     * needed) when linking to a document picked from the dropdown, since
     * that target isn't the currently-open doc.
     */
    onOmexDataChange?: (updater: (prev: AnyDoc) => AnyDoc) => void;
    onLinked?: () => void;
}

const SpectrometerLinkModal: React.FC<Props> = ({
    open,
    onClose,
    specFileId,
    spectrometerData,
    fileOptions,
    workspaceId,
    fixedTargetOmexId,
    onOmexDataChange,
    onLinked,
}) => {
    const { workspaces, active_workspace } = useWorkspaces();

    const {
        specId,
        setSpecId,
        specData,
        loadingSpec,
        needsFilePicker,
        groups,
        groupForIdx,
        wavelengthIdx,
        setWavelengthIdx,
        wellSet,
        maxRow,
        maxCol,
        wlToken,
    } = useSpectrometerFile(open, specFileId, spectrometerData);

    const { links, loadingLinks, fetchLinks, deletingId, deleteLink } =
        useSpectrometerLinks(specId, open);

    // ── Link state ──
    const [selectedOmexId, setSelectedOmexId] = useState("");
    const [targetDoc, setTargetDoc] = useState<AnyDoc | null>(null);
    const [loadingDoc, setLoadingDoc] = useState(false);
    const [speciesType, setSpeciesType] = useState<SpeciesKind>("protein");
    const [speciesId, setSpeciesId] = useState("");
    // Staged bins: (species, wavelength) → wells. The plate grid edits the bin
    // matching the currently-active species + wavelength; the summary lists them
    // all and lets the user switch back to any bin to add, remove or delete it.
    const [allotments, setAllotments] = useState<Allotment[]>([]);
    // How the staged bins map onto measurements:
    //   • "auto"     — one measurement per well, per species/wavelength bin
    //   • "shared"   — one measurement per well, combining every species/wavelength
    //                  measured there (missing ones left as empty series)
    //   • "existing" — append into a measurement already in the document
    const [target, setTarget] = useState<"auto" | "shared" | "existing">("auto");
    const [existingMeasurementId, setExistingMeasurementId] = useState("");
    const [namePrefix, setNamePrefix] = useState("Well");
    const [oneMeasurementPerWell, setOneMeasurementPerWell] = useState(true);
    // Name auto-created measurements "<well>_<wavelength>_<id>", e.g. A2_420nm_m1.
    const [nameByWavelength, setNameByWavelength] = useState(true);
    const [submitting, setSubmitting] = useState(false);

    const effectiveOmexId = fixedTargetOmexId ?? selectedOmexId;
    const effectiveWorkspaceId = workspaceId ?? active_workspace ?? null;

    // Reset per-open transient state.
    useEffect(() => {
        if (!open) return;
        setAllotments([]);
        setSelectedOmexId("");
        setExistingMeasurementId("");
        setSpeciesId("");
    }, [open]);

    // Default to the shared-per-well strategy when the file has more than one
    // detector wavelength — that's the case where wells line up across
    // wavelengths and a combined measurement is usually what's wanted. A single
    // wavelength has nothing to share, so fall back to the per-bin default.
    useEffect(() => {
        setTarget(groups.length > 1 ? "shared" : "auto");
    }, [groups.length]);

    // ── Target document(s) for linking ──
    const enzymemlFiles = useMemo(() => {
        if (!workspaces) return [];
        const scoped = effectiveWorkspaceId
            ? workspaces.filter((w) => w.id === effectiveWorkspaceId)
            : workspaces;
        const pool = scoped.length ? scoped : workspaces;
        const seen = new Set<string>();
        const out: { id: string; file_name?: string }[] = [];
        for (const ws of pool) {
            for (const f of ws.files) {
                if (f.is_enzymeml && !seen.has(f.id)) {
                    seen.add(f.id);
                    out.push({ id: f.id, file_name: f.file_name });
                }
            }
        }
        return out;
    }, [workspaces, effectiveWorkspaceId]);

    // Load the target document when it changes.
    useEffect(() => {
        if (!effectiveOmexId) {
            setTargetDoc(null);
            return;
        }
        let cancelled = false;
        setLoadingDoc(true);
        setSpeciesId("");
        setExistingMeasurementId("");
        setAllotments([]);
        (async () => {
            try {
                const raw = await fetchOmexData(effectiveOmexId);
                const { data } = prepareLoadedOmexData(raw);
                if (!cancelled) setTargetDoc(data as AnyDoc);
            } catch {
                if (!cancelled) {
                    setTargetDoc(null);
                    toast.error("Failed to load the selected EnzymeML document.");
                }
            } finally {
                if (!cancelled) setLoadingDoc(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [effectiveOmexId]);

    const isV2Target = targetDoc ? isV2Doc(targetDoc) : false;

    const speciesOptions = useMemo(() => {
        if (!targetDoc) return [];
        const v2 = isV2Doc(targetDoc);
        const collection =
            speciesType === "protein"
                ? targetDoc.proteins
                : v2
                  ? (targetDoc as EnzymeMLV2Document).small_molecules
                  : (targetDoc as EnzymeMLDocument).reactants;
        if (!collection) return [];
        const entries = Array.isArray(collection)
            ? collection.map((s) => [s.id, s] as const)
            : Object.entries(collection);
        return entries.map(([id, s]) => ({
            id,
            name: (s as { name?: string }).name || id,
        }));
    }, [targetDoc, speciesType]);

    // Resolve a species display name for any (type, id) — used by the bin summary,
    // whose rows may reference a different species type than the active picker.
    const speciesNameFor = useCallback(
        (type: SpeciesKind, id: string): string => {
            if (!targetDoc) return id;
            const v2 = isV2Doc(targetDoc);
            const collection =
                type === "protein"
                    ? targetDoc.proteins
                    : v2
                      ? (targetDoc as EnzymeMLV2Document).small_molecules
                      : (targetDoc as EnzymeMLDocument).reactants;
            if (!collection) return id;
            const entries = Array.isArray(collection)
                ? collection.map((s) => [s.id, s] as const)
                : Object.entries(collection);
            const found = entries.find(([sid]) => sid === id);
            return found ? (found[1] as { name?: string }).name || id : id;
        },
        [targetDoc],
    );

    const wavelengthLabelFor = useCallback(
        (idx: string) => groups.find((g) => String(g.index) === idx)?.label ?? idx,
        [groups],
    );

    const measurementOptions = useMemo(() => {
        if (!targetDoc) return [];
        if (isV2Doc(targetDoc)) {
            return (targetDoc.measurements ?? []).map((m) => ({
                id: m.id,
                name: m.name || m.id,
            }));
        }
        return Object.entries(targetDoc.measurements).map(([id, m]) => ({
            id,
            name: m.name || id,
        }));
    }, [targetDoc]);

    // ── Active bin ──
    // The plate grid edits the bin for the current (species, wavelength) pair.
    const activeAllotmentKey =
        speciesId && wavelengthIdx ? `${speciesId}::${wavelengthIdx}` : "";
    const activeAllotment = useMemo(
        () => allotments.find((a) => a.id === activeAllotmentKey),
        [allotments, activeAllotmentKey],
    );
    const activeSelectedWells = useMemo(
        () => new Set(activeAllotment?.wells ?? []),
        [activeAllotment],
    );

    // Upsert the active bin's wells (empty removes the bin).
    const setActiveWells = useCallback(
        (wells: string[]) => {
            if (!activeAllotmentKey) return;
            setAllotments((prev) => {
                const idx = prev.findIndex((a) => a.id === activeAllotmentKey);
                if (wells.length === 0)
                    return idx === -1 ? prev : prev.filter((_, i) => i !== idx);
                if (idx === -1)
                    return [
                        ...prev,
                        {
                            id: activeAllotmentKey,
                            speciesType,
                            speciesId,
                            wavelengthIdx,
                            wells,
                        },
                    ];
                return prev.map((a, i) => (i === idx ? { ...a, wells } : a));
            });
        },
        [activeAllotmentKey, speciesType, speciesId, wavelengthIdx],
    );

    const toggleActiveWell = useCallback(
        (loc: string) => {
            if (!activeAllotmentKey || !wellSet.has(loc)) return;
            setAllotments((prev) => {
                const idx = prev.findIndex((a) => a.id === activeAllotmentKey);
                if (idx === -1)
                    return [
                        ...prev,
                        {
                            id: activeAllotmentKey,
                            speciesType,
                            speciesId,
                            wavelengthIdx,
                            wells: [loc],
                        },
                    ];
                const cur = prev[idx];
                const wells = cur.wells.includes(loc)
                    ? cur.wells.filter((w) => w !== loc)
                    : [...cur.wells, loc];
                if (wells.length === 0) return prev.filter((_, i) => i !== idx);
                return prev.map((a, i) => (i === idx ? { ...a, wells } : a));
            });
        },
        [activeAllotmentKey, wellSet, speciesType, speciesId, wavelengthIdx],
    );

    const selectAllotment = useCallback((a: Allotment) => {
        setSpeciesType(a.speciesType);
        setSpeciesId(a.speciesId);
        setWavelengthIdx(a.wavelengthIdx);
    }, [setWavelengthIdx]);

    const removeAllotment = useCallback((id: string) => {
        setAllotments((prev) => prev.filter((a) => a.id !== id));
    }, []);

    const totalAllottedWells = useMemo(
        () => allotments.reduce((n, a) => n + a.wells.length, 0),
        [allotments],
    );

    const getFileName = (fileId: string): string => {
        if (!workspaces) return fileId;
        for (const ws of workspaces) {
            const f = ws.files.find((wf) => wf.id === fileId);
            if (f?.file_name) return f.file_name;
        }
        return fileId;
    };

    // ── Submit: link into existing document ──
    const canLink =
        !!targetDoc &&
        totalAllottedWells > 0 &&
        (target === "existing"
            ? !!existingMeasurementId
            : target === "auto"
              ? nameByWavelength || namePrefix.trim().length > 0
              : true);

    const handleLink = async () => {
        if (!targetDoc || !canLink) return;
        setSubmitting(true);
        try {
            let doc: AnyDoc = targetDoc;
            let totalWells = 0;
            let totalCreated = 0;
            const speciesTouched = new Set<string>();

            if (target === "shared") {
                // One call: combine every species/wavelength measured in the
                // same well into a single measurement, filling missing ones with
                // empty series (see linkSpectrometerWellsShared).
                const bins: SharedBinInput[] = [];
                for (const bin of allotments) {
                    if (bin.wells.length === 0) continue;
                    const group = groupForIdx(bin.wavelengthIdx);
                    if (!group) continue;
                    bins.push({
                        group,
                        speciesType: bin.speciesType,
                        speciesId: bin.speciesId,
                        wells: bin.wells,
                    });
                    speciesTouched.add(bin.speciesId);
                }
                const result = linkSpectrometerWellsShared(doc, {
                    bins,
                    namePrefix: namePrefix.trim() || "Well",
                });
                if (result.error) {
                    toast.error(result.error);
                    return;
                }
                doc = result.doc;
                totalWells = result.wellsLinked;
                totalCreated = result.measurementsCreated;
            } else {
                for (const bin of allotments) {
                    if (bin.wells.length === 0) continue;
                    const group = groupForIdx(bin.wavelengthIdx);
                    if (!group) continue;
                    const result = linkSpectrometerWells(doc, {
                        group,
                        wellLocations: bin.wells,
                        speciesType: bin.speciesType,
                        speciesId: bin.speciesId,
                        target:
                            target === "existing"
                                ? {
                                      mode: "existing",
                                      measurementId: existingMeasurementId,
                                  }
                                : {
                                      mode: "auto",
                                      namePrefix: namePrefix.trim(),
                                      oneMeasurementPerWell,
                                  },
                        naming: {
                            byWellWavelength: nameByWavelength,
                            wavelengthToken: wavelengthToken(group),
                        },
                    });
                    if (result.error) {
                        toast.error(
                            `${speciesNameFor(bin.speciesType, bin.speciesId)} @ ${wavelengthLabelFor(bin.wavelengthIdx)}: ${result.error}`,
                        );
                        return;
                    }
                    doc = result.doc;
                    totalWells += result.wellsLinked;
                    totalCreated += result.measurementsCreated;
                    speciesTouched.add(bin.speciesId);
                }
            }

            if (totalWells === 0) {
                toast.error("No wells to link.");
                return;
            }

            // If we're linking into the document a host Canvas already has open
            // (fixedTargetOmexId), route the update through its own OmexContext
            // setter so it persists AND keeps that live doc — and therefore
            // MeasurementPanel — in sync immediately. Otherwise (a document
            // picked from the dropdown, not the currently-open one) there's no
            // live context for it, so persist directly.
            if (fixedTargetOmexId && onOmexDataChange) {
                onOmexDataChange(() => doc);
            } else {
                await saveDocumentState(effectiveOmexId, doc);
            }
            setTargetDoc(doc);

            if (specId) {
                await Promise.all(
                    allotments
                        .filter((b) => b.wells.length > 0)
                        .map((bin) =>
                            fetch(`/api/files/spectrometer/${specId}/links`, {
                                method: "POST",
                                credentials: "same-origin",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                    omex_file_id: effectiveOmexId,
                                    well_mapping: JSON.stringify({
                                        wells: bin.wells,
                                        speciesType: bin.speciesType,
                                        speciesId: bin.speciesId,
                                    }),
                                    group_index: Number(bin.wavelengthIdx),
                                    label: `${speciesNameFor(bin.speciesType, bin.speciesId)} @ ${wavelengthLabelFor(bin.wavelengthIdx)}`,
                                }),
                            }).catch(() => {
                                /* bookkeeping only */
                            }),
                        ),
                );
            }

            toast.success(
                totalCreated > 0
                    ? `Linked ${totalWells} well${totalWells === 1 ? "" : "s"} across ${speciesTouched.size} species into ${totalCreated} new measurement${totalCreated === 1 ? "" : "s"}.`
                    : `Linked ${totalWells} well${totalWells === 1 ? "" : "s"} across ${speciesTouched.size} species into the selected measurement.`,
            );
            setAllotments([]);
            onLinked?.();
            void fetchLinks();
        } catch (e: unknown) {
            toast.error((e as { message?: string }).message ?? "Failed to link wells.");
        } finally {
            setSubmitting(false);
        }
    };

    // Plate-map disabled hint (species + wavelength required before assigning).
    const linkPlateHint = !speciesId
        ? "Choose a species above to start assigning its wells."
        : !wavelengthIdx
          ? "Choose a wavelength above to assign wells at that detector."
          : undefined;

    return (
        <Dialog
            open={open}
            onOpenChange={(isOpen) => {
                if (!isOpen) onClose();
            }}
        >
            <DialogContent size="lg">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <Link className="size-4" />
                        Link plate data to EnzymeML
                    </DialogTitle>
                    <DialogDescription>
                        Bin plate-reader wells to species — across one or more detector
                        wavelengths — and add them to an existing EnzymeML document.
                    </DialogDescription>
                </DialogHeader>

                <FieldGroup>
                    {needsFilePicker && (
                        <FilePicker
                            fileOptions={fileOptions}
                            value={specId}
                            onChange={setSpecId}
                        />
                    )}

                    {loadingSpec && <LoadingPlateRow />}

                    {specData && (
                        <>
                            {!fixedTargetOmexId && (
                                <Field>
                                    <FieldLabel htmlFor="sp-omex">
                                        EnzymeML document
                                    </FieldLabel>
                                    <Select
                                        value={selectedOmexId}
                                        onValueChange={setSelectedOmexId}
                                    >
                                        <SelectTrigger id="sp-omex">
                                            <SelectValue placeholder="Select document…" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {enzymemlFiles.length === 0 ? (
                                                <SelectItem value="__none" disabled>
                                                    No EnzymeML files available
                                                </SelectItem>
                                            ) : (
                                                enzymemlFiles.map((f) => (
                                                    <SelectItem key={f.id} value={f.id}>
                                                        {f.file_name || f.id}
                                                    </SelectItem>
                                                ))
                                            )}
                                        </SelectContent>
                                    </Select>
                                </Field>
                            )}

                            {loadingDoc && (
                                <p className="flex items-center gap-2 text-xs text-muted-foreground">
                                    <Loader2 className="size-3.5 animate-spin" /> Loading
                                    document…
                                </p>
                            )}

                            {targetDoc && (
                                <div className="flex flex-col gap-5">
                                    {/* Choose the active species + wavelength */}
                                    <div className="flex flex-col gap-4">
                                        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                                            <Field>
                                                <FieldLabel htmlFor="sp-species-type">
                                                    Species type
                                                </FieldLabel>
                                                <Select
                                                    value={speciesType}
                                                    onValueChange={(v) => {
                                                        setSpeciesType(v as SpeciesKind);
                                                        setSpeciesId("");
                                                    }}
                                                >
                                                    <SelectTrigger id="sp-species-type">
                                                        <SelectValue />
                                                    </SelectTrigger>
                                                    <SelectContent>
                                                        <SelectItem value="protein">
                                                            Protein
                                                        </SelectItem>
                                                        <SelectItem value="reactant">
                                                            {isV2Target
                                                                ? "Small Molecule"
                                                                : "Reactant"}
                                                        </SelectItem>
                                                    </SelectContent>
                                                </Select>
                                            </Field>

                                            <Field>
                                                <FieldLabel htmlFor="sp-species">
                                                    Species
                                                </FieldLabel>
                                                <Select
                                                    value={speciesId}
                                                    onValueChange={setSpeciesId}
                                                >
                                                    <SelectTrigger id="sp-species">
                                                        <SelectValue placeholder="Select species…" />
                                                    </SelectTrigger>
                                                    <SelectContent>
                                                        {speciesOptions.length === 0 ? (
                                                            <SelectItem
                                                                value="__none"
                                                                disabled
                                                            >
                                                                None defined
                                                            </SelectItem>
                                                        ) : (
                                                            speciesOptions.map((s) => (
                                                                <SelectItem
                                                                    key={s.id}
                                                                    value={s.id}
                                                                >
                                                                    {s.name}
                                                                </SelectItem>
                                                            ))
                                                        )}
                                                    </SelectContent>
                                                </Select>
                                            </Field>

                                            <WavelengthSelector
                                                groups={groups}
                                                value={wavelengthIdx}
                                                onChange={setWavelengthIdx}
                                            />
                                        </div>

                                        {speciesId && wavelengthIdx && (
                                            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                                                <FlaskConical className="size-3.5" />
                                                Assigning wells to{" "}
                                                <span className="font-medium text-foreground">
                                                    {speciesNameFor(
                                                        speciesType,
                                                        speciesId,
                                                    )}
                                                </span>{" "}
                                                at{" "}
                                                <span className="font-medium text-foreground">
                                                    {wavelengthLabelFor(wavelengthIdx)}
                                                </span>
                                            </p>
                                        )}

                                    </div>

                                    <PlateMap
                                        wellSet={wellSet}
                                        maxRow={maxRow}
                                        maxCol={maxCol}
                                        selected={activeSelectedWells}
                                        onToggle={toggleActiveWell}
                                        onSelectAll={() => setActiveWells([...wellSet])}
                                        onClear={() => setActiveWells([])}
                                        disabled={!activeAllotmentKey}
                                        disabledHint={linkPlateHint}
                                    />

                                    <Separator />

                                    {/* Staged bins + how to build measurements */}
                                    <div className="flex flex-col gap-4">
                                        <div className="flex flex-col gap-2">
                                            <div className="flex items-center justify-between">
                                                <FieldLabel>Assigned bins</FieldLabel>
                                                {allotments.length > 0 && (
                                                    <span className="text-xs text-muted-foreground">
                                                        {totalAllottedWells} well
                                                        {totalAllottedWells === 1
                                                            ? ""
                                                            : "s"}
                                                    </span>
                                                )}
                                            </div>
                                            {allotments.length === 0 ? (
                                                <div className="rounded-md border border-dashed bg-muted/20 px-3 py-6 text-center">
                                                    <p className="text-xs text-muted-foreground">
                                                        No wells assigned yet. Pick a
                                                        species and wavelength, then
                                                        select wells on the plate.
                                                    </p>
                                                </div>
                                            ) : (
                                                <ul className="flex flex-col gap-1.5">
                                                    {allotments.map((a) => {
                                                        const isActive =
                                                            a.id === activeAllotmentKey;
                                                        return (
                                                            <li key={a.id}>
                                                                <div
                                                                    className={[
                                                                        "flex items-center gap-2 rounded-md border px-2.5 py-2 transition-colors",
                                                                        isActive
                                                                            ? "border-primary/50 bg-primary/5 ring-1 ring-primary/20"
                                                                            : "border-border/60 bg-muted/30 hover:bg-muted/50",
                                                                    ].join(" ")}
                                                                >
                                                                    <button
                                                                        type="button"
                                                                        onClick={() =>
                                                                            selectAllotment(
                                                                                a,
                                                                            )
                                                                        }
                                                                        className="flex min-w-0 flex-1 flex-col items-start gap-1 text-left"
                                                                        title="Edit this bin"
                                                                    >
                                                                        <span className="truncate text-xs font-medium max-w-full">
                                                                            {speciesNameFor(
                                                                                a.speciesType,
                                                                                a.speciesId,
                                                                            )}
                                                                        </span>
                                                                        <span className="flex items-center gap-1.5">
                                                                            <Badge
                                                                                variant="secondary"
                                                                                className="px-1.5 py-0 text-[10px] font-normal"
                                                                            >
                                                                                {wavelengthLabelFor(
                                                                                    a.wavelengthIdx,
                                                                                )}
                                                                            </Badge>
                                                                            <span className="text-[11px] text-muted-foreground">
                                                                                {
                                                                                    a
                                                                                        .wells
                                                                                        .length
                                                                                }{" "}
                                                                                well
                                                                                {a.wells
                                                                                    .length ===
                                                                                1
                                                                                    ? ""
                                                                                    : "s"}
                                                                            </span>
                                                                        </span>
                                                                    </button>
                                                                    <Button
                                                                        type="button"
                                                                        variant="ghost"
                                                                        size="icon"
                                                                        className="size-7 shrink-0 text-destructive hover:text-destructive hover:bg-destructive/10"
                                                                        onClick={() =>
                                                                            removeAllotment(
                                                                                a.id,
                                                                            )
                                                                        }
                                                                        title="Delete all wells for this bin"
                                                                        aria-label={`Delete ${speciesNameFor(a.speciesType, a.speciesId)} at ${wavelengthLabelFor(a.wavelengthIdx)}`}
                                                                    >
                                                                        <Trash2 className="size-3.5" />
                                                                    </Button>
                                                                </div>
                                                            </li>
                                                        );
                                                    })}
                                                </ul>
                                            )}
                                        </div>

                                        <Separator />

                                        <Field>
                                            <FieldLabel>
                                                How to build measurements
                                            </FieldLabel>
                                            <RadioGroup
                                                value={target}
                                                onValueChange={(v) =>
                                                    setTarget(
                                                        v as
                                                            | "auto"
                                                            | "shared"
                                                            | "existing",
                                                    )
                                                }
                                                className="gap-3"
                                            >
                                                <div className="flex items-start gap-2">
                                                    <RadioGroupItem
                                                        value="shared"
                                                        id="sp-shared"
                                                        className="mt-0.5"
                                                    />
                                                    <div className="flex flex-col gap-0.5">
                                                        <Label
                                                            htmlFor="sp-shared"
                                                            className="font-normal"
                                                        >
                                                            Shared measurement per well
                                                        </Label>
                                                        <span className="text-xs text-muted-foreground leading-snug">
                                                            Every species/wavelength read
                                                            in the same well is combined
                                                            into one measurement. Wells
                                                            that weren&apos;t measured for
                                                            some species/wavelength still
                                                            get a measurement, with those
                                                            series left empty (no data).
                                                        </span>
                                                    </div>
                                                </div>
                                                <div className="flex items-start gap-2">
                                                    <RadioGroupItem
                                                        value="auto"
                                                        id="sp-auto"
                                                        className="mt-0.5"
                                                    />
                                                    <div className="flex flex-col gap-0.5">
                                                        <Label
                                                            htmlFor="sp-auto"
                                                            className="font-normal"
                                                        >
                                                            Separate measurement per
                                                            species/wavelength
                                                        </Label>
                                                        <span className="text-xs text-muted-foreground leading-snug">
                                                            Each bin you assigned becomes
                                                            its own new measurement (one
                                                            per well) — species and
                                                            wavelengths are kept apart.
                                                        </span>
                                                    </div>
                                                </div>
                                                <div className="flex items-start gap-2">
                                                    <RadioGroupItem
                                                        value="existing"
                                                        id="sp-existing"
                                                        className="mt-0.5"
                                                    />
                                                    <div className="flex flex-col gap-0.5">
                                                        <Label
                                                            htmlFor="sp-existing"
                                                            className="font-normal"
                                                        >
                                                            Add to an existing measurement
                                                        </Label>
                                                        <span className="text-xs text-muted-foreground leading-snug">
                                                            Append the assigned wells into
                                                            a measurement already in the
                                                            document.
                                                        </span>
                                                    </div>
                                                </div>
                                            </RadioGroup>

                                            {target === "shared" && (
                                                <div className="flex flex-col gap-2 mt-2">
                                                    <Input
                                                        value={namePrefix}
                                                        onChange={(e) =>
                                                            setNamePrefix(e.target.value)
                                                        }
                                                        placeholder="Measurement name prefix, e.g. Well"
                                                    />
                                                    <FieldDescription>
                                                        One measurement per well, named
                                                        &ldquo;{namePrefix.trim() || "Well"}{" "}
                                                        A1&rdquo;. Combine multiple
                                                        wavelengths of the same species
                                                        with care — a v2 measurement holds
                                                        a single series per species.
                                                    </FieldDescription>
                                                </div>
                                            )}

                                            {target === "auto" && (
                                                <div className="flex flex-col gap-2 mt-2">
                                                    <div className="flex items-start gap-2">
                                                        <Checkbox
                                                            id="sp-name-wl"
                                                            checked={nameByWavelength}
                                                            onCheckedChange={(v) =>
                                                                setNameByWavelength(
                                                                    v === true,
                                                                )
                                                            }
                                                        />
                                                        <Label
                                                            htmlFor="sp-name-wl"
                                                            className="font-normal text-sm leading-snug"
                                                        >
                                                            Name by well + wavelength
                                                            {wlToken
                                                                ? ` (e.g. A2_${wlToken}_m1)`
                                                                : ""}
                                                        </Label>
                                                    </div>
                                                    {!nameByWavelength && (
                                                        <Input
                                                            value={namePrefix}
                                                            onChange={(e) =>
                                                                setNamePrefix(
                                                                    e.target.value,
                                                                )
                                                            }
                                                            placeholder="Measurement name prefix, e.g. Well"
                                                        />
                                                    )}
                                                    {isV2Target ? (
                                                        <FieldDescription>
                                                            This document has no replicate
                                                            concept (v2) — each selected
                                                            well becomes its own
                                                            measurement.
                                                        </FieldDescription>
                                                    ) : (
                                                        <div className="flex items-start gap-2">
                                                            <Checkbox
                                                                id="sp-one-per-well"
                                                                checked={
                                                                    oneMeasurementPerWell
                                                                }
                                                                onCheckedChange={(v) =>
                                                                    setOneMeasurementPerWell(
                                                                        v === true,
                                                                    )
                                                                }
                                                            />
                                                            <Label
                                                                htmlFor="sp-one-per-well"
                                                                className="font-normal text-sm leading-snug"
                                                            >
                                                                One measurement per well
                                                                (unchecked: a bin&apos;s
                                                                wells become replicates of
                                                                one measurement)
                                                            </Label>
                                                        </div>
                                                    )}
                                                </div>
                                            )}

                                            {target === "existing" && (
                                                <div className="mt-2">
                                                    <Select
                                                        value={existingMeasurementId}
                                                        onValueChange={
                                                            setExistingMeasurementId
                                                        }
                                                    >
                                                        <SelectTrigger>
                                                            <SelectValue placeholder="Select measurement…" />
                                                        </SelectTrigger>
                                                        <SelectContent>
                                                            {measurementOptions.length ===
                                                            0 ? (
                                                                <SelectItem
                                                                    value="__none"
                                                                    disabled
                                                                >
                                                                    No measurements yet
                                                                </SelectItem>
                                                            ) : (
                                                                measurementOptions.map(
                                                                    (m) => (
                                                                        <SelectItem
                                                                            key={m.id}
                                                                            value={m.id}
                                                                        >
                                                                            {m.name} (
                                                                            {m.id})
                                                                        </SelectItem>
                                                                    ),
                                                                )
                                                            )}
                                                        </SelectContent>
                                                    </Select>
                                                    {isV2Target && (
                                                        <FieldDescription className="text-destructive">
                                                            A v2 measurement holds one
                                                            series per species — each bin
                                                            targeting an existing
                                                            measurement may hold only one
                                                            well. Use one of the
                                                            auto-create options for
                                                            multi-well bins.
                                                        </FieldDescription>
                                                    )}
                                                </div>
                                            )}
                                        </Field>

                                        <Button
                                            type="button"
                                            onClick={() => void handleLink()}
                                            disabled={!canLink || submitting}
                                            size="sm"
                                            className="gap-1.5"
                                        >
                                            {submitting ? (
                                                <Loader2 className="size-3.5 animate-spin" />
                                            ) : (
                                                <Link className="size-3.5" />
                                            )}
                                            {submitting
                                                ? "Linking…"
                                                : `Link ${totalAllottedWells || ""} well${totalAllottedWells === 1 ? "" : "s"}`}
                                        </Button>
                                    </div>
                                </div>
                            )}
                        </>
                    )}
                </FieldGroup>

                <LinksAudit
                    links={links}
                    loadingLinks={loadingLinks}
                    getFileName={getFileName}
                    onDelete={deleteLink}
                    deletingId={deletingId}
                />

                <DialogFooter>
                    <Button type="button" variant="outline" onClick={onClose}>
                        Close
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};

export default SpectrometerLinkModal;
