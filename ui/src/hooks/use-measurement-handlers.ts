// src/hooks/use-measurement-handlers.ts
import { useCallback, useState } from "react";
import type { ModalManager } from "./use-modal-manager";
import type {
    EnzymeMLDocument,
    EnzymeMLV2Document,
    V2Measurement,
    UnitDefinition,
} from "@/types/enzymeml";
import { getNextId } from "@/utils/enzymeml-utils";
import {
    applyGroupChange,
    dissolveGroup,
    withoutGroup,
    type GroupChange,
} from "@/utils/measurement-groups";
import { useLatestRef } from "./use-latest-ref";

type AnyDoc = EnzymeMLDocument | EnzymeMLV2Document;

function isV2Doc(doc: AnyDoc): doc is EnzymeMLV2Document {
    return !doc.measurements || Array.isArray((doc as EnzymeMLV2Document).measurements);
}

function getNextMeasurementIdV2(items: V2Measurement[]): string {
    let max = 0;
    items.forEach((m) => {
        const num = parseInt(m.id.substring(1));
        if (!isNaN(num) && num > max) max = num;
    });
    return `m${max + 1}`;
}

const DELETE_MEASUREMENT_MSG = ["Are you sure you want to delete this measurement?"];

export function useMeasurementHandlers(
    omexData: AnyDoc,
    setOmexData: (updater: (prev: AnyDoc) => AnyDoc) => void,
    modal: ModalManager,
) {
    // Live-doc ref keeps the lookup/create handlers stable across edits — see
    // the matching comment in use-author-handlers.ts.
    const docRef = useLatestRef(omexData);

    const [selectedMeasurementKey, setSelectedMeasurementKey] = useState<string | null>(
        null,
    );

    const handleSelectMeasurement = useCallback((measurementKey: string) => {
        setSelectedMeasurementKey(measurementKey);
    }, []);

    const handleCopyMeasurement = useCallback(
        (measurementKey: string) => {
            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    const existing = prev.measurements ?? [];
                    const original = existing.find((m) => m.id === measurementKey);
                    if (!original) return prev;
                    const newId = getNextMeasurementIdV2(existing);
                    const copy: V2Measurement = {
                        ...structuredClone(original),
                        id: newId,
                        name: `${original.name} (Copy)`,
                    };
                    return { ...prev, measurements: [...existing, copy] };
                }

                const prevV1 = prev as EnzymeMLDocument;
                const newId = getNextId(prevV1.measurements, "m");
                const newMeasurement = structuredClone(
                    prevV1.measurements[measurementKey],
                );
                newMeasurement.id = newId;
                newMeasurement.name = `${prevV1.measurements[measurementKey].name} (Copy)`;
                return {
                    ...prevV1,
                    measurements: { ...prevV1.measurements, [newId]: newMeasurement },
                };
            });
        },
        [setOmexData],
    );

    const handleDeleteMeasurement = useCallback(
        (measurementKey: string) => {
            modal.openModal("deleteMeasurement", {
                measurementToDelete: measurementKey,
                title: "Delete Measurement",
                message: DELETE_MEASUREMENT_MSG,
            });
        },
        [modal],
    );

    const confirmDeleteMeasurement = useCallback(() => {
        const measurementToDelete = modal.modalData.measurementToDelete as
            | string
            | undefined;
        if (!measurementToDelete) return;

        setOmexData((prev: AnyDoc) => {
            if (isV2Doc(prev)) {
                const remaining = (prev.measurements ?? []).filter(
                    (m) => m.id !== measurementToDelete,
                );
                return { ...prev, measurements: remaining };
            }

            const prevV1 = prev as EnzymeMLDocument;
            const restMeas = { ...prevV1.measurements };
            delete restMeas[measurementToDelete];
            return { ...prevV1, measurements: restMeas };
        });

        if (selectedMeasurementKey === measurementToDelete) {
            const omexData = docRef.current;
            if (isV2Doc(omexData)) {
                const remaining = (omexData.measurements ?? []).filter(
                    (m) => m.id !== measurementToDelete,
                );
                setSelectedMeasurementKey(remaining[0]?.id ?? null);
            } else {
                const remainingKeys = Object.keys(omexData.measurements).filter(
                    (key) => key !== measurementToDelete,
                );
                setSelectedMeasurementKey(remainingKeys[0] || null);
            }
        }
        modal.closeModal();
    }, [modal, selectedMeasurementKey, docRef, setOmexData]);

    const handleRenameMeasurement = useCallback(
        (measurementId: string, newName: string) => {
            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    return {
                        ...prev,
                        measurements: (prev.measurements ?? []).map((m) =>
                            m.id === measurementId ? { ...m, name: newName } : m,
                        ),
                    };
                }

                const prevV1 = prev as EnzymeMLDocument;
                return {
                    ...prevV1,
                    measurements: {
                        ...prevV1.measurements,
                        [measurementId]: {
                            ...prevV1.measurements[measurementId],
                            name: newName,
                        },
                    },
                };
            });
        },
        [setOmexData],
    );

    const handleAddMeasurement = useCallback(() => {
        const omexData = docRef.current;
        const nextIndex = isV2Doc(omexData)
            ? (omexData.measurements ?? []).length + 1
            : Object.keys(omexData.measurements).length + 1;
        modal.openModal("addMeasurement", {
            defaultName: `New Measurement ${nextIndex}`,
        });
    }, [docRef, modal]);

    const confirmCreateMeasurement = useCallback(
        (formData: {
            name: string;
            temperature: string;
            temperatureUnit: string;
            temperatureUnitDef: UnitDefinition | null;
            ph: string;
        }) => {
            const temperature =
                formData.temperature !== "" ? Number(formData.temperature) : undefined;
            const ph = formData.ph !== "" ? Number(formData.ph) : undefined;

            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    const existing = prev.measurements ?? [];
                    const newId = getNextMeasurementIdV2(existing);
                    const newMeasurement: V2Measurement = {
                        id: newId,
                        name: formData.name.trim() || `New Measurement ${existing.length + 1}`,
                        temperature,
                        temperature_unit: formData.temperatureUnitDef ?? undefined,
                        ph,
                        species_data: [],
                    };
                    return { ...prev, measurements: [...existing, newMeasurement] };
                }

                const prevV1 = prev as EnzymeMLDocument;
                const newMeasurementKey = `m${Object.keys(prevV1.measurements).length + 1}`;
                return {
                    ...prevV1,
                    measurements: {
                        ...prevV1.measurements,
                        [newMeasurementKey]: {
                            id: newMeasurementKey,
                            name:
                                formData.name.trim() ||
                                `New Measurement ${Object.keys(prevV1.measurements).length + 1}`,
                            temperature: temperature ?? null,
                            temperature_unit: formData.temperatureUnit || null,
                            ph: ph ?? null,
                            species_dict: {
                                proteins: {},
                                reactants: {},
                            },
                            global_time: [],
                            global_time_unit: "min",
                            uri: null,
                            creator_id: null,
                        },
                    },
                };
            });
            modal.closeModal();
        },
        [setOmexData, modal],
    );

    const updateEnvMetrics = useCallback(
        (metrics: {
            ph?: number | null;
            temperature?: number | null;
            temperatureUnit?: UnitDefinition | null;
        }) => {
            if (!selectedMeasurementKey) return;
            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    return {
                        ...prev,
                        measurements: (prev.measurements ?? []).map((m) =>
                            m.id === selectedMeasurementKey
                                ? {
                                      ...m,
                                      ph: metrics.ph ?? m.ph,
                                      temperature: metrics.temperature ?? m.temperature,
                                      temperature_unit:
                                          metrics.temperatureUnit ?? m.temperature_unit,
                                  }
                                : m,
                        ),
                    };
                }

                const prevV1 = prev as EnzymeMLDocument;
                const temperatureUnitDef = metrics.temperatureUnit ?? null;
                return {
                    ...prevV1,
                    measurements: {
                        ...prevV1.measurements,
                        [selectedMeasurementKey]: {
                            ...prevV1.measurements[selectedMeasurementKey],
                            ph: metrics.ph ?? null,
                            temperature: metrics.temperature ?? null,
                            temperature_unit: temperatureUnitDef?.name ?? null,
                            temperature_unit_def: temperatureUnitDef ?? undefined,
                        },
                    },
                };
            });
        },
        [selectedMeasurementKey, setOmexData],
    );

    // ── Groups (v2 only: v1 has no group_id) ──

    const updateMeasurementsV2 = useCallback(
        (update: (measurements: V2Measurement[]) => V2Measurement[]) => {
            setOmexData((prev: AnyDoc) =>
                isV2Doc(prev) ? { ...prev, measurements: update(prev.measurements ?? []) } : prev,
            );
        },
        [setOmexData],
    );

    /** Open the group dialog: on an existing group, or to create one. */
    const handleEditMeasurementGroup = useCallback(
        (groupId: string | null) => modal.openModal("measurementGroup", { groupId }),
        [modal],
    );

    const handleSaveMeasurementGroup = useCallback(
        (change: GroupChange) => {
            updateMeasurementsV2((measurements) => applyGroupChange(measurements, change));
            modal.closeModal();
        },
        [updateMeasurementsV2, modal],
    );

    const handleDissolveMeasurementGroup = useCallback(
        (groupId: string) => {
            updateMeasurementsV2((measurements) => dissolveGroup(measurements, groupId));
            modal.closeModal();
        },
        [updateMeasurementsV2, modal],
    );

    const handleRemoveFromGroup = useCallback(
        (measurementKey: string) =>
            updateMeasurementsV2((measurements) =>
                measurements.map((m) => (m.id === measurementKey ? withoutGroup(m) : m)),
            ),
        [updateMeasurementsV2],
    );

    return {
        selectedMeasurementKey,
        setSelectedMeasurementKey,
        handleSelectMeasurement,
        handleCopyMeasurement,
        handleDeleteMeasurement,
        confirmDeleteMeasurement,
        handleRenameMeasurement,
        handleAddMeasurement,
        confirmCreateMeasurement,
        updateEnvMetrics,
        handleEditMeasurementGroup,
        handleSaveMeasurementGroup,
        handleDissolveMeasurementGroup,
        handleRemoveFromGroup,
    };
}
