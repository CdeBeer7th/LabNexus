// src/components/dash/Canvas.tsx
// The Edit/Create canvas — all workspace editing functionality.
// Import/Export functionality lives in ImportPage.tsx and ExportPage.tsx.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";

import { toast } from "sonner";
import { useOmex } from "../../contexts/OmexContext";
import { useWorkspaces } from "../../contexts/WorkspacesContext";

// Hooks
import { useModalManager } from "@/hooks/use-modal-manager";
import { useVesselHandlers } from "@/hooks/use-vessel-handlers";
import { useAuthorHandlers } from "@/hooks/use-author-handlers";
import { useReactionHandlers } from "@/hooks/use-reaction-handlers";
import { useComplexHandlers } from "@/hooks/use-complex-handlers";
import { useSmallMoleculeHandlers } from "@/hooks/use-small-molecule-handlers";
import { useSpeciesHandlers } from "@/hooks/use-species-handlers";
import { useProteinHandlers } from "@/hooks/use-protein-handlers";
import { useReactantHandlers } from "@/hooks/use-reactant-handlers";
import { useMeasurementHandlers } from "@/hooks/use-measurement-handlers";
import { usePlateIntegration } from "@/hooks/use-plate-integration";
import { useEquationHandlers } from "@/hooks/use-equation-handlers";
import { useParameterHandlers } from "@/hooks/use-parameter-handlers";
import { useLatestRef } from "@/hooks/use-latest-ref";

// Components
import EditCreateTab from "../display/EditCreateTab";
import ModalRegistry from "../modals/ModalRegistry";
import { ValidationWarningsDrawer } from "../display/ValidationWarningsDrawer";
import { isOpentronsFile } from "@/utils/opentrons-api";
import { measurementUnitWarnings } from "@/utils/measurement-unit-warnings";
import type {
    EnzymeMLDocument,
    EnzymeMLV1RawDocument,
    EnzymeMLV2Document,
} from "@/types/enzymeml";

// ── Derived data ──
const ENZYMEML_TYPES = new Set([
    "enzymeml",
    "fresh_enzymeml",
    "EnzymeML Omex",
    "EnzymeMLV1 Omex",
    "EnzymeMLV2 Omex",
    "EnzymeMLV2 Definition",
    "EnzymeML Definition",
    "EnzymeMLV2 JSON",
    "EnzymeMLV1 JSON",
]);

// Mirrors labnexus_server/web/api/spectrometers/schema.py's SpectrometerModel
// enum values (file.type == spec_type for a spectrometer upload).
const SPECTROMETER_TYPES = new Set([
    "ThermoFischer Multiskan SkyHigh",
    "BMG Labtech SPECTROStar Nano",
    "Tecan Spark",
    "Tecan Spark (SparkControl)",
    "Tecan Magellan",
    "Molecular Devices SpectraMax 190",
    "Agilent Biotek Epoch 2",
    "ThermoFischer Multiskan Spectrum 1500",
]);

const Canvas = () => {
    const { workspaceId, fileId } = useParams();
    const navigate = useNavigate();
    const {
        isConnected,
        socketArmed,
        isLoading,
        omexData,
        setOmexData,
        selectedOmexId,
        selectOmex,
        resetOmex,
        setSelectedOmexId,
        loadorcreateOmex,
        refreshSocket,
        createNewOmex,
        suspendOmexSession,
        resumeOmexSession,
        sourceVersion,
        validationWarnings,
    } = useOmex();
    const { active_workspace, workspaces } = useWorkspaces();

    const activeWs = useMemo(
        () => workspaces?.find((ws) => ws.id === active_workspace),
        [workspaces, active_workspace],
    );
    // Default true (read-only) while workspace list is still loading
    const readOnly = activeWs ? !activeWs.owned && !activeWs.edit_access : true;

    // ── URL sync & lifecycle ──

    // Stable refs — always reflect the latest value without re-triggering effects
    const activeWorkspaceRef = useLatestRef(active_workspace);
    const selectOmexRef = useLatestRef(selectOmex);
    const resumeOmexSessionRef = useLatestRef(resumeOmexSession);
    const suspendOmexSessionRef = useLatestRef(suspendOmexSession);

    // Combines: initial mount, fileId navigation, and workspace switch
    const prevFileIdRef = useRef<string | undefined>(undefined);
    const prevWorkspaceRef = useRef<string | null>(null);
    useEffect(() => {
        if (!active_workspace) return;
        const prevWorkspace = prevWorkspaceRef.current;
        const isMounting = prevFileIdRef.current === undefined;
        const workspaceSwitched =
            prevWorkspace !== null && prevWorkspace !== active_workspace;

        prevWorkspaceRef.current = active_workspace;

        if (workspaceSwitched) {
            // Suspend the old workspace before switching so it can be resumed later
            suspendOmexSessionRef.current(prevWorkspace!);
        }

        if (isMounting || workspaceSwitched) {
            prevFileIdRef.current = fileId;
            if (fileId) {
                selectOmexRef.current(fileId);
            } else {
                resumeOmexSessionRef.current(active_workspace);
            }
        } else if (fileId && fileId !== prevFileIdRef.current) {
            prevFileIdRef.current = fileId;
            selectOmexRef.current(fileId);
        }
    }, [active_workspace, fileId]);

    // Suspend the session when Canvas unmounts
    useEffect(() => {
        return () => {
            const ws = activeWorkspaceRef.current;
            if (ws) suspendOmexSessionRef.current(ws);
        };
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // Sync URL when selectedOmexId changes (e.g. after createNewOmex or resumeSession)
    useEffect(() => {
        if (selectedOmexId && workspaceId && selectedOmexId !== fileId) {
            prevFileIdRef.current = selectedOmexId;
            navigate(`/dash/${workspaceId}/canvas/${selectedOmexId}`, {
                replace: true,
            });
        }
    }, [selectedOmexId, workspaceId, fileId, navigate]);

    // ── Local UI state ──

    const [newOmexName, setNewOmexName] = useState("");

    // Dismissing the warnings drawer hides it but keeps the warnings, so the
    // count stays in the document header and the list can be reopened. A new
    // batch of warnings (new identity) reopens the drawer automatically.
    const [warningsOpen, setWarningsOpen] = useState(true);
    useEffect(() => {
        setWarningsOpen(true);
    }, [validationWarnings]);
    const showWarnings = useCallback(() => setWarningsOpen(true), []);
    const hideWarnings = useCallback(() => setWarningsOpen(false), []);

    // ── Modal manager ──

    const modal = useModalManager();

    // The live editable document. The context keeps a nullable OmexData union, but
    // at runtime omexData is always initialised (EMPTY_OMEX). Different domain hooks
    // type their doc param as v1-only (EnzymeMLDocument), v2-only (EnzymeMLV2Document),
    // or the union — it is the same object at runtime, so present it as the
    // intersection. setDoc likewise erases the context's nullable OmexData updater to
    // what each hook's setter expects.
    const doc = omexData as unknown as EnzymeMLDocument & EnzymeMLV2Document;
    // Schema warnings come from the validator on load; unit-vs-data-type
    // warnings are derived from the live document so they follow every edit.
    const allWarnings = useMemo(
        () => [...validationWarnings, ...measurementUnitWarnings(omexData)],
        [validationWarnings, omexData],
    );
    const setDoc = setOmexData as unknown as (updater: any) => void;

    // ── Domain hooks ──

    const measurementHandlers = useMeasurementHandlers(doc, setDoc, modal);

    // Auto-select the first measurement once a document finishes loading
    useEffect(() => {
        if (!selectedOmexId || isLoading) return;
        const measurements = omexData?.measurements;
        const firstKey = Array.isArray(measurements)
            ? (measurements[0]?.id ?? null)
            : (Object.keys(measurements || {})[0] ?? null);
        measurementHandlers.setSelectedMeasurementKey(firstKey);
    }, [selectedOmexId, isLoading]); // eslint-disable-line react-hooks/exhaustive-deps
    const { selectedMeasurementKey } = measurementHandlers;

    const vesselHandlers = useVesselHandlers(doc, setDoc, modal);
    const authorHandlers = useAuthorHandlers(doc, setDoc, modal);
    const reactionHandlers = useReactionHandlers(doc, setDoc, modal);
    const complexHandlers = useComplexHandlers(doc, setDoc, modal);
    const smallMoleculeHandlers = useSmallMoleculeHandlers(
        doc,
        setDoc,
        modal,
    );
    const speciesHandlers = useSpeciesHandlers(
        doc,
        setDoc,
        modal,
        selectedMeasurementKey,
    );
    const proteinHandlers = useProteinHandlers(doc, setDoc, modal);
    const reactantHandlers = useReactantHandlers(doc, setDoc, modal);
    const plateHandlers = usePlateIntegration(doc, setDoc, modal);
    const equationHandlers = useEquationHandlers(doc, setDoc, modal);
    const parameterHandlers = useParameterHandlers(doc, setDoc, modal);

    // ── OMEX lifecycle ──

    const handleCreateNewOmex = useCallback(async () => {
        if (!newOmexName?.trim()) throw new Error("Name is required.");
        if (!active_workspace) throw new Error("Please select a workspace first.");
        await createNewOmex(newOmexName, active_workspace);
    }, [newOmexName, active_workspace, createNewOmex]);

    // ── File/Reset handlers ──

    const handleSaveFileDataConfirm = useCallback(() => {
        const storedData: any[] = JSON.parse(
            localStorage.getItem("working_files") ?? "[]",
        );
        const data = {
            file_name: doc.currentWorkingFile,
            readings: doc.readings || [],
            time: doc.time || [],
            t_indexed: doc.t_indexed || {},
            r_indexed: doc.r_indexed || {},
        };
        const updatedStoredData = storedData.filter(
            (item: any) => item.file_name !== doc.currentWorkingFile,
        );
        updatedStoredData.push(data);
        localStorage.setItem("working_files", JSON.stringify(updatedStoredData));
        toast.success("File data saved successfully!");
        modal.closeModal();
    }, [
        doc.currentWorkingFile,
        doc.readings,
        doc.time,
        doc.t_indexed,
        doc.r_indexed,
        modal,
    ]);

    const openResetModal = useCallback(() => {
        modal.openModal("reset");
    }, [modal]);

    const openHistoryModal = useCallback(() => {
        modal.openModal("documentHistory");
    }, [modal]);

    // "Create Measurements from file" needs the wells → auto-created-measurements
    // flow (species/measurement picker, batch-create), not the per-species
    // replicate importer PlateModal provides — that one expects a measurement
    // and species to already be selected, which this entry point doesn't have.
    const handleCreateMeasurementsFromFile = useCallback(() => {
        modal.openModal("spectrometerLink");
    }, [modal]);

    const handleManagePlateLinks = useCallback(() => {
        modal.openModal("spectrometerLinksForDoc");
    }, [modal]);

    // Server-side plate mapping (whole plate, audited) — complements the
    // client-side well picker above.
    const handleConvertPlateOnServer = useCallback(() => {
        modal.openModal("plateToEnzymeML");
    }, [modal]);

    const handleAddFromProtocol = useCallback(() => {
        modal.openModal("opentronsProtocol");
    }, [modal]);

    const handleFitKinetics = useCallback(() => {
        modal.openModal("kineticFit");
    }, [modal]);

    const handleResetConfirm = useCallback(async () => {
        if (!selectedOmexId) {
            toast.error("No file selected.");
            modal.closeModal();
            return;
        }
        modal.closeModal();
        await resetOmex(selectedOmexId);
    }, [selectedOmexId, resetOmex, modal]);

    const omexFiles = useMemo(() => {
        if (!activeWs) return [];
        const filtered =
            activeWs.files?.filter((f) => ENZYMEML_TYPES.has(f.type ?? "")) ?? [];
        return filtered.sort((a, b) =>
            (b.last_modified ?? "").localeCompare(a.last_modified ?? ""),
        );
    }, [activeWs]);

    const dataFiles = useMemo(() => {
        if (!activeWs) return [];
        return (
            activeWs.files?.filter((file) => SPECTROMETER_TYPES.has(file.type ?? "")) ??
            []
        );
    }, [activeWs]);

    const protocolFiles = useMemo(
        () => activeWs?.files?.filter(isOpentronsFile) ?? [],
        [activeWs],
    );

    // Normalize v2 `creators` / v1 `author` to a single field
    const authorData = doc.creators ?? doc.author;

    // ── JSX ──

    return (
        <div className="w-full min-w-0 max-w-full pb-6 animate-in fade-in duration-300">
            {active_workspace === null ? (
                <div className="flex flex-col items-center justify-center h-64 gap-3 text-muted-foreground">
                    <p className="text-sm">
                        Select or create a workspace from the sidebar to get started.
                    </p>
                </div>
            ) : (
                <EditCreateTab
                    readOnly={readOnly}
                    refreshSocket={refreshSocket}
                    isConnected={isConnected}
                    socketArmed={socketArmed}
                    isLoading={isLoading}
                    active_workspace={active_workspace}
                    measurementsData={doc.measurements}
                    selectedMeasurementKey={selectedMeasurementKey}
                    handleSelectMeasurement={
                        measurementHandlers.handleSelectMeasurement
                    }
                    handleCopyMeasurement={measurementHandlers.handleCopyMeasurement}
                    handleDeleteMeasurement={
                        measurementHandlers.handleDeleteMeasurement
                    }
                    handleAddMeasurement={measurementHandlers.handleAddMeasurement}
                    handleRenameMeasurement={
                        measurementHandlers.handleRenameMeasurement
                    }
                    handleAddExistNewSpecies={speciesHandlers.handleAddExistNewSpecies}
                    handleUpdateSpeciesData={speciesHandlers.handleUpdateSpeciesData}
                    handleApplyPeakAnalysis={speciesHandlers.handleApplyPeakAnalysis}
                    handleDeriveSpeciesSeries={speciesHandlers.handleDeriveSpeciesSeries}
                    handleSaveAnalysisParameter={speciesHandlers.handleSaveAnalysisParameter}
                    handleNewProtein={proteinHandlers.handleNewProtein}
                    handleEditProtein={proteinHandlers.handleEditProtein}
                    handleNewReactant={reactantHandlers.handleNewReactant}
                    handleEditReactant={reactantHandlers.handleEditReactant}
                    openImportPlateReplicatesModal={plateHandlers.onOpenPlateModal}
                    onCreateMeasurementsFromFile={handleCreateMeasurementsFromFile}
                    onManagePlateLinks={handleManagePlateLinks}
                    onConvertPlateOnServer={handleConvertPlateOnServer}
                    onAddFromProtocol={handleAddFromProtocol}
                    onFitKinetics={handleFitKinetics}
                    handleDeleteSpeciesModal={speciesHandlers.handleDeleteSpeciesModal}
                    handleDeleteReplicate={speciesHandlers.handleDeleteReplicate}
                    workspaces={workspaces}
                    omexFiles={omexFiles}
                    loadorcreateOmex={loadorcreateOmex}
                    newOmexName={newOmexName}
                    setNewOmexName={setNewOmexName}
                    handleCreateNewOmex={handleCreateNewOmex}
                    selectedOmexId={selectedOmexId}
                    setSelectedOmexId={setSelectedOmexId}
                    selectOmex={selectOmex}
                    setIsResetModalOpen={openResetModal}
                    setIsHistoryModalOpen={openHistoryModal}
                    authorData={authorData}
                    handleNewAuthor={authorHandlers.handleNewAuthor}
                    handleEditAuthor={authorHandlers.handleEditAuthor}
                    handleDeleteAuthor={authorHandlers.handleDeleteAuthor}
                    vesselData={doc.vessels}
                    handleNewVessel={vesselHandlers.handleNewVessel}
                    handleEditVessel={vesselHandlers.handleEditVessel}
                    handleDeleteVessel={vesselHandlers.handleDeleteVessel}
                    smallMoleculeData={doc.small_molecules}
                    handleNewSmallMolecule={
                        smallMoleculeHandlers.handleNewSmallMolecule
                    }
                    handleEditSmallMolecule={
                        smallMoleculeHandlers.handleEditSmallMolecule
                    }
                    complexData={doc.complexes}
                    openNewComplexModal={complexHandlers.openNewComplexModal}
                    openEditComplexModal={complexHandlers.openEditComplexModal}
                    onDeleteComplex={complexHandlers.handleDeleteComplex}
                    proteinData={doc.proteins}
                    reactantData={doc.reactants}
                    reactionData={doc.reactions}
                    openNewReactionModal={reactionHandlers.openNewReactionModal}
                    openEditReactionModal={reactionHandlers.openEditReactionModal}
                    onDeleteReaction={reactionHandlers.handleDeleteReaction}
                    updateEnvMetrics={measurementHandlers.updateEnvMetrics}
                    sourceVersion={sourceVersion}
                    equationData={doc.equations}
                    openNewEquationModal={equationHandlers.openNewEquationModal}
                    openEditEquationModal={equationHandlers.openEditEquationModal}
                    handleDeleteEquation={equationHandlers.handleDeleteEquation}
                    parameterData={doc.parameters}
                    openNewParameterModal={parameterHandlers.openNewParameterModal}
                    openEditParameterModal={parameterHandlers.openEditParameterModal}
                    handleDeleteParameter={parameterHandlers.handleDeleteParameter}
                    validationWarnings={allWarnings}
                    onShowWarnings={showWarnings}
                    documentMeta={{
                        name: doc.name,
                        version: doc.version,
                        created: doc.created,
                        modified: doc.modified,
                    }}
                    onEditDocument={() => modal.openModal("editDocument")}
                />
            )}

            <ModalRegistry
                modal={modal}
                omexData={omexData as EnzymeMLV1RawDocument | EnzymeMLV2Document}
                reactionHandlers={reactionHandlers}
                complexHandlers={complexHandlers}
                speciesHandlers={speciesHandlers}
                proteinHandlers={proteinHandlers}
                reactantHandlers={reactantHandlers}
                measurementHandlers={measurementHandlers}
                vesselHandlers={vesselHandlers}
                authorHandlers={authorHandlers}
                smallMoleculeHandlers={smallMoleculeHandlers}
                equationHandlers={equationHandlers}
                parameterHandlers={parameterHandlers}
                plateHandlers={plateHandlers}
                handleSaveFileDataConfirm={handleSaveFileDataConfirm}
                handleResetConfirm={handleResetConfirm}
                dataFiles={dataFiles}
                protocolFiles={protocolFiles}
                sourceVersion={sourceVersion}
                selectedOmexId={selectedOmexId}
                activeWorkspaceId={active_workspace}
                setOmexData={setDoc}
            />

            <ValidationWarningsDrawer
                warnings={allWarnings}
                open={warningsOpen}
                onClose={hideWarnings}
            />
        </div>
    );
};

export default Canvas;
