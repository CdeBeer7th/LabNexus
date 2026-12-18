// src/components/modals/SpectrometerCreateModal.tsx
//
// Creates a brand-new EnzymeML document seeded from a plate-reader file. This
// was formerly the "New document" tab of SpectrometerLinkModal; it now stands
// alone so that modal can be a focused, link-only flow.
//
// The species is a disabled "Plate species" placeholder (type chosen by the
// user) meant to be edited later; scientist, container, temperature and the
// data/time units are taken from the file. Wells are selected on a plate-map
// grid; when a file holds more than one detector wavelength, a wavelength
// selector divides the plate.

import React, { useEffect, useState } from "react";
import { Loader2, FilePlus2 } from "lucide-react";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import {
    Field,
    FieldGroup,
    FieldLabel,
} from "@/components/ui/field";
import { useWorkspaces } from "@/contexts/WorkspacesContext";
import { fetchOmexData, saveDocumentState, createOmexFile } from "@/utils/api";
import {
    buildNewPlateDoc,
    PLATE_SPECIES_NAME,
    type PlaceholderSpeciesKind,
} from "@/utils/spectrometer-adapt";
import type { UnifiedPlateReaderOutput } from "@/types/spectrometer";
import type { EnzymeMLV2Document } from "@/types/enzymeml";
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

interface Props {
    open: boolean;
    onClose: () => void;

    /** Spec file id when already known (SpectrometerSummary). */
    specFileId?: string;
    /** Pre-fetched structured data when already known (SpectrometerSummary). */
    spectrometerData?: UnifiedPlateReaderOutput;
    /** Spectrometer files to choose from when no specFileId is given (Canvas). */
    fileOptions?: FileOption[];

    /** Workspace the new document is created in. */
    workspaceId?: string | null;
    onDocCreated?: (id: string) => void;
}

const SpectrometerCreateModal: React.FC<Props> = ({
    open,
    onClose,
    specFileId,
    spectrometerData,
    fileOptions,
    workspaceId,
    onDocCreated,
}) => {
    const { workspaces, active_workspace } = useWorkspaces();

    const {
        specId,
        setSpecId,
        specData,
        loadingSpec,
        needsFilePicker,
        groups,
        wavelengthIdx,
        setWavelengthIdx,
        selectedGroup,
        wellSet,
        maxRow,
        maxCol,
        wlToken,
    } = useSpectrometerFile(open, specFileId, spectrometerData);

    const { links, loadingLinks, fetchLinks, deletingId, deleteLink } =
        useSpectrometerLinks(specId, open);

    const [selectedWells, setSelectedWells] = useState<Set<string>>(new Set());
    const [docName, setDocName] = useState("");
    const [nameByWavelength, setNameByWavelength] = useState(true);
    const [placeholderKind, setPlaceholderKind] =
        useState<PlaceholderSpeciesKind>("small_molecule");
    const [submitting, setSubmitting] = useState(false);

    const effectiveWorkspaceId = workspaceId ?? active_workspace ?? null;

    // Reset per-open transient state + seed the document name from the file.
    useEffect(() => {
        if (!open) return;
        setSelectedWells(new Set());
        setDocName(spectrometerData?.metadata.file.file_name ?? "");
    }, [open, spectrometerData]);

    // Seed the name once structured data arrives (id-only entry point).
    useEffect(() => {
        if (specData) setDocName((prev) => prev || specData.metadata.file.file_name || "");
    }, [specData]);

    // Reset the well selection whenever the wavelength or file changes.
    useEffect(() => {
        setSelectedWells(new Set());
    }, [wavelengthIdx, specId]);

    const toggleWell = (loc: string) => {
        if (!wellSet.has(loc)) return;
        setSelectedWells((prev) => {
            const next = new Set(prev);
            if (next.has(loc)) next.delete(loc);
            else next.add(loc);
            return next;
        });
    };

    const getFileName = (fileId: string): string => {
        if (!workspaces) return fileId;
        for (const ws of workspaces) {
            const f = ws.files.find((wf) => wf.id === fileId);
            if (f?.file_name) return f.file_name;
        }
        return fileId;
    };

    const canCreate =
        !!selectedGroup &&
        selectedWells.size > 0 &&
        docName.trim().length > 0 &&
        !!effectiveWorkspaceId;

    const handleCreate = async () => {
        if (!selectedGroup || !specData || !canCreate || !effectiveWorkspaceId) return;
        setSubmitting(true);
        try {
            const newId = await createOmexFile(docName.trim(), effectiveWorkspaceId);
            const skeleton = (await fetchOmexData(newId)) as EnzymeMLV2Document;
            const { doc, measurementsCreated } = buildNewPlateDoc(skeleton, {
                group: selectedGroup,
                wellLocations: Array.from(selectedWells),
                speciesKind: placeholderKind,
                docName: docName.trim(),
                analyst: specData.metadata.experiment.analyst,
                containerType: specData.metadata.experiment.container_type,
                compartmentTemp:
                    selectedGroup.device_control.compartment_temperature ?? null,
                nameByWellWavelength: nameByWavelength,
                wavelengthToken: wlToken,
            });
            await saveDocumentState(newId, doc);

            if (specId) {
                await fetch(`/api/files/spectrometer/${specId}/links`, {
                    method: "POST",
                    credentials: "same-origin",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        omex_file_id: newId,
                        well_mapping: JSON.stringify({
                            wells: Array.from(selectedWells),
                            created: true,
                        }),
                        group_index: Number(wavelengthIdx),
                        label: `New document: ${docName.trim()}`,
                    }),
                }).catch(() => {
                    /* bookkeeping only */
                });
            }

            toast.success(
                `Created “${docName.trim()}” with ${measurementsCreated} measurement${measurementsCreated === 1 ? "" : "s"}.`,
            );
            onDocCreated?.(newId);
            void fetchLinks();
        } catch (e: unknown) {
            toast.error(
                (e as { message?: string }).message ?? "Failed to create document.",
            );
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <Dialog
            open={open}
            onOpenChange={(isOpen) => {
                if (!isOpen) onClose();
            }}
        >
            <DialogContent size="md">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <FilePlus2 className="size-4" />
                        New EnzymeML from plate data
                    </DialogTitle>
                    <DialogDescription>
                        Select wells from a plate-reader file to seed a fresh EnzymeML
                        document. Species and vessel are placeholders you complete later
                        in the canvas.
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
                            {!effectiveWorkspaceId && (
                                <p className="text-xs text-destructive">
                                    No workspace context — open this from a workspace to
                                    create a document.
                                </p>
                            )}

                            <WavelengthSelector
                                groups={groups}
                                value={wavelengthIdx}
                                onChange={setWavelengthIdx}
                            />

                            <PlateMap
                                wellSet={wellSet}
                                maxRow={maxRow}
                                maxCol={maxCol}
                                selected={selectedWells}
                                onToggle={toggleWell}
                                onSelectAll={() => setSelectedWells(new Set(wellSet))}
                                onClear={() => setSelectedWells(new Set())}
                                disabled={!selectedGroup}
                                disabledHint="Choose a wavelength above to select wells."
                            />

                            <Field>
                                <FieldLabel htmlFor="sp-docname">
                                    Document name
                                </FieldLabel>
                                <Input
                                    id="sp-docname"
                                    value={docName}
                                    onChange={(e) => setDocName(e.target.value)}
                                    placeholder="e.g. Kinetics run 2024-05"
                                />
                            </Field>

                            <div className="flex items-center gap-2">
                                <Checkbox
                                    id="sp-create-name-wl"
                                    checked={nameByWavelength}
                                    onCheckedChange={(v) =>
                                        setNameByWavelength(v === true)
                                    }
                                />
                                <Label
                                    htmlFor="sp-create-name-wl"
                                    className="font-normal text-sm"
                                >
                                    Name measurements by well + wavelength
                                    {wlToken ? ` (e.g. A2_${wlToken}_m1)` : ""}
                                </Label>
                            </div>

                            <Field>
                                <FieldLabel htmlFor="sp-placeholder-kind">
                                    Placeholder species type
                                </FieldLabel>
                                <Select
                                    value={placeholderKind}
                                    onValueChange={(v) =>
                                        setPlaceholderKind(v as PlaceholderSpeciesKind)
                                    }
                                >
                                    <SelectTrigger id="sp-placeholder-kind">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="small_molecule">
                                            Small Molecule
                                        </SelectItem>
                                        <SelectItem value="protein">Protein</SelectItem>
                                    </SelectContent>
                                </Select>
                            </Field>

                            <div className="rounded-md border border-amber-500/30 bg-amber-500/8 px-3 py-2">
                                <p className="text-xs text-amber-800 dark:text-amber-300">
                                    The measurements will be attached to a placeholder{" "}
                                    <span className="font-medium">
                                        “{PLATE_SPECIES_NAME}”
                                    </span>{" "}
                                    and a placeholder vessel. These are stand-ins you
                                    should rename and complete in the canvas — the real
                                    species, vessel volume and units aren’t in the plate
                                    file. Scientist, container type, temperature and the
                                    data/time units are filled in from the file where
                                    available.
                                </p>
                            </div>

                            <Button
                                type="button"
                                onClick={() => void handleCreate()}
                                disabled={!canCreate || submitting}
                                size="sm"
                                className="gap-1.5 w-fit"
                            >
                                {submitting ? (
                                    <Loader2 className="size-3.5 animate-spin" />
                                ) : (
                                    <FilePlus2 className="size-3.5" />
                                )}
                                {submitting
                                    ? "Creating…"
                                    : `Create document from ${selectedWells.size || ""} well${selectedWells.size === 1 ? "" : "s"}`}
                            </Button>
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

export default SpectrometerCreateModal;
