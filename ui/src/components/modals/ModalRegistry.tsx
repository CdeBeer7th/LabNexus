// src/components/modals/ModalRegistry.tsx
// Renders only the active modal to avoid mounting 16+ dialog trees on Canvas.
//
// The modals are imported statically on purpose: together they are ~70 kB
// gzipped, and behind React.lazy every first open cost ~300 ms even with the
// code preloaded (see lib/lazy-preload.ts). Keep heavy libraries out of them
// with an `import()` at the point of use, as MolViewer does for 3dmol.

import React, { useCallback, useMemo } from "react";
import { Atom, ChartSpline, FileText } from "lucide-react";
import type { ModalManager } from "@/hooks/use-modal-manager";
import ConfirmDestructiveModal from "./ConfirmDestructiveModal";
import FileModal from "./FileModal";
import PlateModal from "./PlateModal";
import SpectrometerLinkModal from "./SpectrometerLinkModal";
import SpectrometerLinksForDocModal from "./SpectrometerLinksForDocModal";
import EditReactionModal from "./EditReactionModal";
import EditEquationModal from "./EditEquationModal";
import EditParameterModal from "./EditParameterModal";
import DocumentHistoryModal from "./DocumentHistoryModal";
import EditDocumentModal from "./EditDocumentModal";
import WarningModal from "./WarningModal";
import KineticFitModal from "./KineticFitModal";
import PlateToEnzymeMLModal from "./PlateToEnzymeMLModal";
import OpentronsProtocolModal from "./OpentronsProtocolModal";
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

import AddExistingSpeciesModal, { type ExistingSpeciesFormData } from "./AddExistingSpeciesModal";
import AddNewVesselModal, { type VesselData } from "./AddNewVesselModal";
import SmallMoleculeModal, { type SmallMoleculePayload } from "./SmallMoleculeModal";
import ProteinModal, { type ProteinPayload } from "./ProteinModal";
import ReactantModal, { type ReactantPayload } from "./ReactantModal";
import AuthorInformationModal, { type AuthorFormData } from "./AuthorInformationModal";
import EditComplexModal, { type ComplexFormData } from "./EditComplexModal";
import AddNewMeasurementModal, { type NewMeasurementFormData } from "./AddNewMeasurementModal";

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

    return <ModalPresence modal={renderModal()} />;
};

export default ModalRegistry;
