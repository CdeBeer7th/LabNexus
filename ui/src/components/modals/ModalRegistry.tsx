// src/components/modals/ModalRegistry.tsx
// Renders only the active modal to avoid mounting 16+ dialog trees on Canvas.

import React, { Suspense, lazy, useCallback, useEffect, useMemo } from "react";
import { Atom, ChartSpline, FileText } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import type { ModalManager } from "@/hooks/use-modal-manager";
import { ModalPresence } from "./ModalPresence";
import type {
    Complex,
    Equation,
    EnzymeMLV1RawDocument,
    EnzymeMLV2Document,
    Measurement,
    Parameter,
    Protein,
    Reactant,
    SmallMolecule,
    SpeciesType,
    V2Complex,
    V2Measurement,
    V2Protein,
    V2SmallMolecule,
    V2Vessel,
    Vessel,
} from "@/types/enzymeml";
import type { Workspace } from "@/contexts/WorkspacesContext";
import type { PlateHandlers } from "@/hooks/use-plate-integration";

import type { ExistingSpeciesFormData } from "./AddExistingSpeciesModal";
import type { VesselData } from "./AddNewVesselModal";
import type { SmallMoleculePayload } from "./SmallMoleculeModal";
import type { ProteinPayload } from "./ProteinModal";
import type { ReactantPayload } from "./ReactantModal";
import type { AuthorFormData } from "./AuthorInformationModal";
import type { ComplexFormData } from "./EditComplexModal";
import type { NewMeasurementFormData } from "./AddNewMeasurementModal";

// Lazy-loaded so the modals' code (and its dependencies — notably
// 3dmol/smiles-drawer pulled in via MolViewer for the Protein/Reactant/
// SmallMolecule/EditReaction modals) stays out of the Canvas route chunk and
// off the critical path. The loaders live in one table so `preloadModals()`
// can warm every chunk once the canvas is idle: `import()` caches its
// promise, so the `lazy()` wrappers then resolve without a network round
// trip and the first open no longer flashes the Suspense spinner.
const modalLoaders = {
    AddExistingSpeciesModal: () => import("./AddExistingSpeciesModal"),
    AddNewVesselModal: () => import("./AddNewVesselModal"),
    SmallMoleculeModal: () => import("./SmallMoleculeModal"),
    ProteinModal: () => import("./ProteinModal"),
    ReactantModal: () => import("./ReactantModal"),
    ConfirmDestructiveModal: () => import("./ConfirmDestructiveModal"),
    FileModal: () => import("./FileModal"),
    PlateModal: () => import("./PlateModal"),
    SpectrometerLinkModal: () => import("./SpectrometerLinkModal"),
    SpectrometerLinksForDocModal: () => import("./SpectrometerLinksForDocModal"),
    AuthorInformationModal: () => import("./AuthorInformationModal"),
    EditComplexModal: () => import("./EditComplexModal"),
    EditReactionModal: () => import("./EditReactionModal"),
    EditEquationModal: () => import("./EditEquationModal"),
    EditParameterModal: () => import("./EditParameterModal"),
    DocumentHistoryModal: () => import("./DocumentHistoryModal"),
    EditDocumentModal: () => import("./EditDocumentModal"),
    WarningModal: () => import("./WarningModal"),
    AddNewMeasurementModal: () => import("./AddNewMeasurementModal"),
    KineticFitModal: () => import("./KineticFitModal"),
    PlateToEnzymeMLModal: () => import("./PlateToEnzymeMLModal"),
    OpentronsProtocolModal: () => import("./OpentronsProtocolModal"),
} as const;

const AddExistingSpeciesModal = lazy(modalLoaders.AddExistingSpeciesModal);
const AddNewVesselModal = lazy(modalLoaders.AddNewVesselModal);
const SmallMoleculeModal = lazy(modalLoaders.SmallMoleculeModal);
const ProteinModal = lazy(modalLoaders.ProteinModal);
const ReactantModal = lazy(modalLoaders.ReactantModal);
const ConfirmDestructiveModal = lazy(modalLoaders.ConfirmDestructiveModal);
const FileModal = lazy(modalLoaders.FileModal);
const PlateModal = lazy(modalLoaders.PlateModal);
const SpectrometerLinkModal = lazy(modalLoaders.SpectrometerLinkModal);
const SpectrometerLinksForDocModal = lazy(modalLoaders.SpectrometerLinksForDocModal);
const AuthorInformationModal = lazy(modalLoaders.AuthorInformationModal);
const EditComplexModal = lazy(modalLoaders.EditComplexModal);
const EditReactionModal = lazy(modalLoaders.EditReactionModal);
const EditEquationModal = lazy(modalLoaders.EditEquationModal);
const EditParameterModal = lazy(modalLoaders.EditParameterModal);
const DocumentHistoryModal = lazy(modalLoaders.DocumentHistoryModal);
const EditDocumentModal = lazy(modalLoaders.EditDocumentModal);
const WarningModal = lazy(modalLoaders.WarningModal);
const AddNewMeasurementModal = lazy(modalLoaders.AddNewMeasurementModal);
const KineticFitModal = lazy(modalLoaders.KineticFitModal);
const PlateToEnzymeMLModal = lazy(modalLoaders.PlateToEnzymeMLModal);
const OpentronsProtocolModal = lazy(modalLoaders.OpentronsProtocolModal);

let modalsPreloaded = false;

/**
 * Warm every modal chunk in the background, once per page load. Waits for the
 * browser to go idle so it never competes with the canvas's own render and
 * data fetches, and is skipped under Data Saver. A failed chunk is left for
 * its `lazy()` import to retry when the modal is actually opened.
 * Returns a cleanup that cancels a not-yet-started preload.
 */
function preloadModals(): () => void {
    const noop = () => undefined;
    if (modalsPreloaded) return noop;
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } })
        .connection;
    if (connection?.saveData) return noop;

    const run = () => {
        if (modalsPreloaded) return;
        modalsPreloaded = true;
        for (const load of Object.values(modalLoaders)) {
            void load().catch(noop);
        }
    };

    if (typeof window.requestIdleCallback === "function") {
        const id = window.requestIdleCallback(run, { timeout: 4_000 });
        return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(run, 1_500);
    return () => window.clearTimeout(id);
}

const EMPTY_ARRAY: never[] = [];

// The true union of species shapes findable across v1 (dict-keyed, internal
// Protein/Reactant/Complex types) and v2 (array-keyed, V2*-prefixed types)
// documents. EditReactionModal/EditComplexModal/EditEquationModal currently
// only declare their `allSpecies` prop against the v1-internal subset (plus
// SmallMolecule for the equation modal) — narrowed to each at its call site
// below via an explicit cast, since widening those three modals' own prop
// types to formally cover v2 shapes is a separate, cross-file change.
type AnySpeciesRecord = Record<
    string,
    Protein | Reactant | Complex | SmallMolecule | V2Protein | V2SmallMolecule | V2Complex
>;

interface ModalRegistryProps {
    modal: ModalManager;
    omexData: EnzymeMLV1RawDocument | EnzymeMLV2Document;
    reactionHandlers: {
        // EditReactionModal's own onEditReaction prop is (data: any) => void —
        // matching that here rather than a narrower type that its own file
        // doesn't (yet) commit to.
        handleEditReaction: (data: any) => void;
    };
    complexHandlers: {
        handleEditComplex: (data: ComplexFormData) => void;
    };
    speciesHandlers: {
        addSpeciesType: SpeciesType;
        addExistingSpecies: (data: ExistingSpeciesFormData) => void;
        handleDeleteSpecieMeas: () => void;
        handleDeleteSpecieAll: () => void;
    };
    proteinHandlers: {
        handleSaveProtein: (data: ProteinPayload) => void;
    };
    reactantHandlers: {
        handleSaveReactant: (data: ReactantPayload) => void;
    };
    measurementHandlers: {
        selectedMeasurementKey: string | null;
        confirmDeleteMeasurement: () => void;
        confirmCreateMeasurement: (data: NewMeasurementFormData) => void;
    };
    vesselHandlers: {
        handleSaveVessel: (data: VesselData) => void;
    };
    authorHandlers: {
        handleSaveAuthor: (data: AuthorFormData) => void;
    };
    smallMoleculeHandlers: {
        handleSaveSmallMolecule: (data: SmallMoleculePayload) => void;
    };
    equationHandlers: {
        handleEditEquation: (data: Equation) => void;
    };
    parameterHandlers: {
        handleEditParameter: (data: Parameter) => void;
        handleCreateParameters: (parameters: Parameter[]) => void;
    };
    plateHandlers: PlateHandlers;
    handleSaveFileDataConfirm: () => void;
    handleResetConfirm: () => void;
    dataFiles: Workspace["files"];
    /** Opentrons protocols in the active workspace. */
    protocolFiles: Workspace["files"];
    sourceVersion: "v1" | "v2";
    /** Current open document id — link target for "Create measurements from file". */
    selectedOmexId?: string | null;
    /** Active workspace — scopes the plate-file list and new-doc creation. */
    activeWorkspaceId?: string | null;
    /**
     * Live OmexContext updater for the currently-open document — threaded to
     * SpectrometerLinkModal so linking wells into `selectedOmexId` updates the
     * doc Canvas already has in memory (and therefore MeasurementPanel)
     * immediately, instead of only persisting to the backend.
     */
    // SpectrometerLinkModal's own doc type (its internal, already-adapted
    // `AnyDoc`) doesn't line up with this file's raw v1/v2 `omexData` prop
    // type — same cross-boundary `any` used for `reactionHandlers` above.
    setOmexData?: (updater: (prev: any) => any) => void;
}

const ModalRegistry: React.FC<ModalRegistryProps> = ({
    modal,
    omexData,
    reactionHandlers,
    complexHandlers,
    speciesHandlers,
    proteinHandlers,
    reactantHandlers,
    measurementHandlers,
    vesselHandlers,
    authorHandlers,
    smallMoleculeHandlers,
    equationHandlers,
    parameterHandlers,
    plateHandlers,
    handleSaveFileDataConfirm,
    handleResetConfirm,
    dataFiles,
    protocolFiles,
    sourceVersion,
    selectedOmexId,
    activeWorkspaceId,
    setOmexData,
}) => {
    // Fetch the modal chunks ahead of the first click (see preloadModals).
    useEffect(() => preloadModals(), []);

    const measurements = omexData.measurements;
    const { selectedMeasurementKey } = measurementHandlers;
    const active = modal.activeModal;

    const findMeasurementByKey = useCallback(
        (key?: string | null): Measurement | V2Measurement | null => {
            const measurementKey = key ?? selectedMeasurementKey;
            if (!measurementKey) return null;
            if (Array.isArray(measurements)) {
                return measurements.find((m) => m?.id === measurementKey) ?? null;
            }
            if (measurements && typeof measurements === "object") {
                return (measurements as Record<string, Measurement>)[measurementKey] ?? null;
            }
            return null;
        },
        [measurements, selectedMeasurementKey],
    );

    const allSpecies = useMemo((): AnySpeciesRecord => {
        if (sourceVersion === "v2") {
            const data = omexData as EnzymeMLV2Document;
            const out: AnySpeciesRecord = {};
            for (const list of [data.complexes, data.proteins, data.small_molecules]) {
                for (const s of list ?? []) {
                    if (s?.id) out[s.id] = s;
                }
            }
            return out;
        }
        if (sourceVersion === "v1") {
            const data = omexData as EnzymeMLV1RawDocument;
            return {
                ...data.complexes,
                ...data.proteins,
                ...data.reactants,
            };
        }
        return {};
    }, [omexData, sourceVersion]);

    const allEquations = useMemo((): Record<string, Equation> => {
        if (sourceVersion === "v2") {
            const data = omexData as EnzymeMLV2Document;
            const out: Record<string, Equation> = {};
            if (Array.isArray(data.equations)) {
                for (const eq of data.equations) {
                    if (eq?.species_id) out[eq.species_id] = eq;
                }
            }
            return out;
        }
        // v1 documents have no top-level equations collection to link against.
        return {};
    }, [omexData, sourceVersion]);

    const allParameters = useMemo((): Record<string, Parameter> => {
        if (sourceVersion === "v2") {
            const data = omexData as EnzymeMLV2Document;
            const out: Record<string, Parameter> = {};
            if (Array.isArray(data.parameters)) {
                for (const p of data.parameters) {
                    if (p?.id) out[p.id] = p;
                }
            } else if (data.parameters && typeof data.parameters === "object") {
                for (const p of Object.values(data.parameters as Record<string, Parameter>)) {
                    if (p?.id) out[p.id] = p;
                }
            }
            return out;
        }
        if (sourceVersion === "v1") {
            // Raw v1 docs store this under `global_parameters` (see
            // v1ToInternal in enzymeml-adapter.ts), but the parameter handlers
            // (use-parameter-handlers.ts) create/read from the internal
            // `parameters` dict. Merge both so a just-auto-created parameter is
            // recognised as "known" and not created twice on the next save.
            // `global_parameters` is a legacy/raw-adjacent field not modelled on
            // EnzymeMLV1RawDocument or the internal EnzymeMLDocument type (Canvas.tsx
            // passes the internal, already-adapted doc through an `as EnzymeMLV1RawDocument`
            // cast) — read narrowly rather than widen the shared type for one field.
            const data = omexData as unknown as {
                global_parameters?: Record<string, Parameter>;
                parameters?: Record<string, Parameter>;
            };
            return { ...(data.global_parameters ?? {}), ...(data.parameters ?? {}) };
        }
        return {};
    }, [omexData, sourceVersion]);

    // v1's Vessel.unit is a string; v2's V2Vessel.unit is a UnitDefinition object —
    // real, incompatible shapes (not just an `any` placeholder), so this stays a
    // union rather than being narrowed to the v1-only `Vessel` type the consuming
    // modals (EditComplexModal/ProteinModal/ReactantModal/AddExistingSpeciesModal)
    // currently declare; each call site below casts down to what those modals
    // expect, matching their existing (v1-only) prop types.
    const vesselEntries = useMemo((): [string, Vessel | V2Vessel][] => {
        const vesselsRaw = (omexData as EnzymeMLV1RawDocument | EnzymeMLV2Document)?.vessels;
        if (Array.isArray(vesselsRaw)) {
            return vesselsRaw.map((v) => [v.id, v] as [string, V2Vessel]);
        }
        if (vesselsRaw && typeof vesselsRaw === "object") {
            return Object.entries(vesselsRaw);
        }
        return [];
    }, [omexData]);

    const plateModalTitle = useMemo(() => {
        const rep = plateHandlers.onAddReplicate;
        if (!rep.type) return "";
        if (rep.batchMode) {
            return `Auto-create Measurements for ${rep.type} ${rep.speciesName} from Selected Wells`;
        }
        return `Add ${findMeasurementByKey(rep.measurementKey)?.name} (${rep.measurementKey}) Replicates to ${rep.type} ${rep.speciesName}`;
    }, [plateHandlers.onAddReplicate, findMeasurementByKey]);

    const renderModal = (): React.ReactElement<{ isOpen?: boolean; open?: boolean }> | null => {
        if (!active) return null;

        switch (active) {
            case "deleteMeasurement": {
                const key: string | undefined = modal.modalData.measurementToDelete;
                const target = findMeasurementByKey(key);
                return (
                    <ConfirmDestructiveModal
                        isOpen
                        onClose={modal.closeModal}
                        severity="permanent"
                        title="Delete this measurement?"
                        description="Its conditions and every replicate recorded under it go with it."
                        object={{
                            name: target?.name || key || "Measurement",
                            meta: key,
                            icon: ChartSpline,
                        }}
                        consequences={[
                            { text: "The measurement, its conditions and all of its species data" },
                            { text: "Kept: species definitions and the other measurements", kept: true },
                        ]}
                        actions={[
                            {
                                label: "Delete measurement",
                                onClick: measurementHandlers.confirmDeleteMeasurement,
                            },
                        ]}
                    />
                );
            }

            case "addMeasurement":
                return (
                    <AddNewMeasurementModal
                        modalid="add_measurement_modal"
                        isOpen
                        closeModal={modal.closeModal}
                        onCreateMeasurement={measurementHandlers.confirmCreateMeasurement}
                        defaultName={modal.modalData.defaultName || ""}
                        sourceVersion={sourceVersion}
                    />
                );

            case "editReaction":
                return (
                    <EditReactionModal
                        isOpen
                        modalid="edit-reaction-modal"
                        reactionData={modal.modalData.reaction || null}
                        allSpecies={allSpecies}
                        allEquations={allEquations}
                        allParameters={allParameters}
                        onCreateParameters={parameterHandlers.handleCreateParameters}
                        onEditReaction={reactionHandlers.handleEditReaction}
                        closeModal={modal.closeModal}
                        sourceVersion={sourceVersion}
                    />
                );

            case "editComplex":
                return (
                    <EditComplexModal
                        isOpen
                        modalid="edit-complex-modal"
                        complexData={modal.modalData.complex || null}
                        vessels={vesselEntries as [string, Vessel][]}
                        onEditComplex={complexHandlers.handleEditComplex}
                        allSpecies={allSpecies}
                        closeModal={modal.closeModal}
                        sourceVersion={sourceVersion}
                    />
                );

            case "protein":
                return (
                    <ProteinModal
                        isOpen
                        modalid="protein_modal"
                        initialData={modal.modalData.protein ?? null}
                        vessels={vesselEntries as [string, Vessel][]}
                        onSave={proteinHandlers.handleSaveProtein}
                        closeModal={modal.closeModal}
                        sourceVersion={sourceVersion}
                    />
                );

            case "reactant":
                return (
                    <ReactantModal
                        isOpen
                        modalid="reactant_modal"
                        initialData={modal.modalData.reactant ?? null}
                        vessels={vesselEntries as [string, Vessel][]}
                        onSave={reactantHandlers.handleSaveReactant}
                        closeModal={modal.closeModal}
                    />
                );

            case "warning":
                return (
                    <WarningModal
                        modalid="warning_modal"
                        title={modal.modalData.title || "Warning"}
                        isOpen
                        message={modal.modalData.message || EMPTY_ARRAY}
                        options={modal.modalData.options || EMPTY_ARRAY}
                        onConfirm={modal.modalData.onConfirm || null}
                        confirmLabel={modal.modalData.confirmLabel}
                        showReview={modal.modalData.showReview || false}
                        applyToAllOption={modal.modalData.applyToAllOption || false}
                        tempData={modal.modalData.tempData || null}
                        closeModal={modal.closeModal}
                    />
                );

            case "plate":
                return (
                    <PlateModal
                        modalid="plate_modal"
                        title={plateModalTitle}
                        species_specifier={plateHandlers.onAddReplicate}
                        isOpen
                        file_data={dataFiles || EMPTY_ARRAY}
                        closeModal={modal.closeModal}
                        onSubmit={(wells, file, name, groupIndex) =>
                            plateHandlers.handlePlateIntegration(
                                Array.isArray(wells) ? wells : Array.from(wells),
                                file ?? "",
                                name ?? "",
                                groupIndex,
                            )
                        }
                    />
                );

            case "spectrometerLink":
                return (
                    <SpectrometerLinkModal
                        open
                        onClose={modal.closeModal}
                        fileOptions={dataFiles || EMPTY_ARRAY}
                        fixedTargetOmexId={selectedOmexId ?? undefined}
                        workspaceId={activeWorkspaceId}
                        onOmexDataChange={setOmexData}
                    />
                );

            case "spectrometerLinksForDoc":
                return (
                    <SpectrometerLinksForDocModal
                        open
                        onClose={modal.closeModal}
                        omexId={selectedOmexId ?? null}
                        fileOptions={dataFiles || EMPTY_ARRAY}
                    />
                );

            case "creators":
                return (
                    <AuthorInformationModal
                        modalid="creators_modal"
                        isOpen
                        closeModal={modal.closeModal}
                        onSaveAuthor={authorHandlers.handleSaveAuthor}
                        authorData={modal.modalData.creators || null}
                    />
                );

            case "addSpecies":
                return (
                    <AddExistingSpeciesModal
                        modalid="add_exist_species_modal"
                        isOpen
                        closeModal={modal.closeModal}
                        itemType={modal.modalData.speciesType || speciesHandlers.addSpeciesType}
                        vessels={vesselEntries as [string, Vessel][]}
                        onAddExistingSpecies={speciesHandlers.addExistingSpecies}
                        proteins={omexData.proteins}
                        reactants={
                            sourceVersion === "v1"
                                ? (omexData as EnzymeMLV1RawDocument).reactants
                                : undefined
                        }
                        small_molecules={
                            sourceVersion === "v2"
                                ? (omexData as EnzymeMLV2Document).small_molecules
                                : undefined
                        }
                        complexes={
                            sourceVersion === "v2"
                                ? (omexData as EnzymeMLV2Document).complexes
                                : undefined
                        }
                        small_molecule={sourceVersion === "v2"}
                        sourceVersion={sourceVersion}
                        measurements={
                            // AddExistingSpeciesModal's own prop type only covers the
                            // v1-internal Measurement shape; see the AnySpeciesRecord/
                            // vesselEntries comments above for the same v1/v2 gap.
                            (findMeasurementByKey(
                                modal.modalData.measurementKey || selectedMeasurementKey,
                            ) ?? undefined) as Measurement | undefined
                        }
                        measurement_name={
                            findMeasurementByKey(
                                modal.modalData.measurementKey || selectedMeasurementKey,
                            )?.name || ""
                        }
                    />
                );

            case "addVessel":
                return (
                    <AddNewVesselModal
                        modalid="vessel_modal"
                        isOpen
                        closeModal={modal.closeModal}
                        onSaveVessel={vesselHandlers.handleSaveVessel}
                        vesselData={modal.modalData.vessel || null}
                        sourceVersion={sourceVersion}
                    />
                );

            case "smallMolecule":
                return (
                    <SmallMoleculeModal
                        modalid="small_molecule_modal"
                        isOpen
                        closeModal={modal.closeModal}
                        onSave={smallMoleculeHandlers.handleSaveSmallMolecule}
                        initialData={modal.modalData.smallMolecule || null}
                        vessels={vesselEntries as [string, Vessel][]}
                    />
                );

            case "file":
                return (
                    <FileModal
                        modalid="file_modal"
                        isOpen
                        closeModal={modal.closeModal}
                        currentWorkingFile={
                            (omexData as { currentWorkingFile?: string })
                                .currentWorkingFile || ""
                        }
                        onSaveFileModalData={handleSaveFileDataConfirm}
                    />
                );

            case "reset": {
                const docName =
                    (omexData as { currentWorkingFile?: string }).currentWorkingFile ||
                    selectedOmexId ||
                    "this document";
                return (
                    <ConfirmDestructiveModal
                        isOpen
                        onClose={modal.closeModal}
                        severity="cascading"
                        title="Reset this document?"
                        description="Every author, vessel, species, measurement and reaction in the open document is cleared."
                        object={{ name: docName, meta: sourceVersion, icon: FileText }}
                        consequences={[
                            { text: "All entities and measurement data in the document" },
                            { text: "Kept: the file itself, its history, and linked plate files", kept: true },
                        ]}
                        confirmText="reset"
                        actions={[{ label: "Reset document", onClick: handleResetConfirm }]}
                    />
                );
            }

            case "deleteSpecies": {
                const [, measurementKey, speciesKey] = (modal.modalData.speciesMeta ??
                    []) as [string?, string?, string?];
                const speciesName =
                    (speciesKey && allSpecies[speciesKey]?.name) || speciesKey || "Species";
                const messages: string[] = modal.modalData.message || EMPTY_ARRAY;
                const inMeasurement = findMeasurementByKey(measurementKey);
                const measurementLabel = inMeasurement?.name
                    ? `${inMeasurement.name} (${measurementKey})`
                    : (measurementKey ?? "this measurement");
                return (
                    <ConfirmDestructiveModal
                        isOpen
                        onClose={modal.closeModal}
                        severity="permanent"
                        title="Delete this species?"
                        description="Deleting a species also deletes its replicate data. Remove it from one measurement, or from the whole document."
                        object={{ name: speciesName, meta: speciesKey, icon: Atom }}
                        consequences={[
                            ...messages.map((text) => ({ text })),
                            {
                                text: `Remove from ${measurementLabel} keeps the species definition and its data elsewhere`,
                                kept: true,
                            },
                        ]}
                        note="Removing from one measurement is reversible; deleting everywhere is not"
                        actions={[
                            {
                                label: `Remove from ${measurementKey ?? "measurement"}`,
                                onClick: speciesHandlers.handleDeleteSpecieMeas,
                                severity: "reversible",
                            },
                            {
                                label: "Delete everywhere",
                                onClick: speciesHandlers.handleDeleteSpecieAll,
                                severity: "permanent",
                            },
                        ]}
                    />
                );
            }

            case "editEquation":
                return (
                    <EditEquationModal
                        isOpen
                        modalid="edit-equation-modal"
                        equationData={modal.modalData.equation || null}
                        allSpecies={allSpecies}
                        allParameters={allParameters}
                        onEditEquation={equationHandlers.handleEditEquation}
                        onCreateParameters={parameterHandlers.handleCreateParameters}
                        closeModal={modal.closeModal}
                        sourceVersion={sourceVersion}
                    />
                );

            case "editParameter":
                return (
                    <EditParameterModal
                        isOpen
                        modalid="edit-parameter-modal"
                        parameterData={modal.modalData.parameter || null}
                        onEditParameter={parameterHandlers.handleEditParameter}
                        closeModal={modal.closeModal}
                        sourceVersion={sourceVersion}
                    />
                );

            case "documentHistory":
                return (
                    <DocumentHistoryModal
                        isOpen
                        modalid="document-history-modal"
                        closeModal={modal.closeModal}
                    />
                );

            case "editDocument":
                return (
                    <EditDocumentModal
                        isOpen
                        modalid="edit-document-modal"
                        closeModal={modal.closeModal}
                    />
                );

            case "kineticFit":
                return (
                    <KineticFitModal
                        isOpen
                        modalid="kinetic-fit-modal"
                        closeModal={modal.closeModal}
                    />
                );

            case "plateToEnzymeML":
                return (
                    <PlateToEnzymeMLModal
                        isOpen
                        modalid="plate-to-enzymeml-modal"
                        closeModal={modal.closeModal}
                        fileOptions={dataFiles || EMPTY_ARRAY}
                    />
                );

            case "opentronsProtocol":
                return (
                    <OpentronsProtocolModal
                        isOpen
                        modalid="opentrons-protocol-modal"
                        closeModal={modal.closeModal}
                        fileOptions={protocolFiles}
                    />
                );

            default:
                return null;
        }
    };

    return (
        <Suspense
            fallback={
                <div className="fixed inset-0 z-50 flex items-center justify-center">
                    <Spinner className="size-8 text-muted-foreground" />
                </div>
            }
        >
            <ModalPresence modal={renderModal()} />
        </Suspense>
    );
};

export default ModalRegistry;
