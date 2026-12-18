// src/hooks/use-vessel-handlers.ts
import { useCallback } from "react";
import type { ModalManager } from "./use-modal-manager";
import type { EnzymeMLDocument, EnzymeMLV2Document, V2Vessel } from "@/types/enzymeml";
import { getNextId } from "@/utils/enzymeml-utils";
import { findVesselLinks } from "@/utils/find-deletion-links";
import { useLatestRef } from "./use-latest-ref";

type AnyDoc = EnzymeMLDocument | EnzymeMLV2Document;

function isV2Doc(doc: AnyDoc): doc is EnzymeMLV2Document {
    return Array.isArray((doc as EnzymeMLV2Document).vessels);
}

function getNextVesselIdV2(items: V2Vessel[]): string {
    let max = 0;
    items.forEach((v) => {
        const num = parseInt(v.id.substring(1));
        if (!isNaN(num) && num > max) max = num;
    });
    return `v${max + 1}`;
}

export function useVesselHandlers(
    omexData: AnyDoc,
    setOmexData: (updater: any) => void,
    modal: ModalManager,
) {
    // Live-doc ref keeps the lookup/delete handlers stable across edits — see
    // the matching comment in use-author-handlers.ts.
    const docRef = useLatestRef(omexData);

    const handleEditVessel = useCallback(
        (id: string) => {
            const omexData = docRef.current;
            if (isV2Doc(omexData)) {
                const vessel = omexData.vessels.find((v) => v.id === id) ?? null;
                modal.openModal("addVessel", { vessel });
                return;
            }
            modal.openModal("addVessel", { vessel: omexData.vessels[id] });
        },
        [docRef, modal],
    );

    const handleNewVessel = useCallback(() => {
        modal.openModal("addVessel", { vessel: null });
    }, [modal]);

    const handleDeleteVessel = useCallback(
        (id: string) => {
            const omexData = docRef.current;
            if (isV2Doc(omexData)) {
                const vessel = omexData.vessels.find((v) => v.id === id);
                const links = findVesselLinks(omexData, id);

                const doDelete = () =>
                    setOmexData((prev: EnzymeMLV2Document) => ({
                        ...prev,
                        vessels: prev.vessels.filter((v) => v.id !== id),
                    }));

                if (links.blockers.length > 0) {
                    const otherVessels = omexData.vessels.filter((v) => v.id !== id);
                    if (otherVessels.length > 0 && links.blockingItems) {
                        modal.openModal("warning", {
                            title: `Cannot delete vessel "${vessel?.name || id}"`,
                            message: [
                                "The following objects are still assigned to this vessel:",
                                ...links.blockers,
                                "Pick a replacement vessel to reassign them, or unlink manually and retry.",
                            ],
                            options: [
                                {
                                    id: "replacementVesselId",
                                    label: "Reassign to vessel",
                                    type: "select",
                                    required: true,
                                    choices: otherVessels.map((v) => ({
                                        value: v.id,
                                        label: v.name || v.id,
                                    })),
                                },
                            ],
                            confirmLabel: "Reassign & Delete",
                            onConfirm: (payload: {
                                selectedOptions: Record<string, string | boolean | number>;
                            }) => {
                                const replacementId = String(
                                    payload.selectedOptions.replacementVesselId || "",
                                );
                                if (!replacementId) return;
                                setOmexData((prev: EnzymeMLV2Document) => ({
                                    ...prev,
                                    proteins: (prev.proteins ?? []).map((p) =>
                                        p.vessel_id === id
                                            ? { ...p, vessel_id: replacementId }
                                            : p,
                                    ),
                                    small_molecules: (prev.small_molecules ?? []).map((sm) =>
                                        sm.vessel_id === id
                                            ? { ...sm, vessel_id: replacementId }
                                            : sm,
                                    ),
                                    complexes: (prev.complexes ?? []).map((c) =>
                                        c.vessel_id === id
                                            ? { ...c, vessel_id: replacementId }
                                            : c,
                                    ),
                                    vessels: prev.vessels.filter((v) => v.id !== id),
                                }));
                            },
                        });
                        return;
                    }

                    modal.openModal("warning", {
                        title: `Cannot delete vessel "${vessel?.name || id}"`,
                        message: [
                            "The following objects are still assigned to this vessel:",
                            ...links.blockers,
                            "Re-assign each to a different vessel (via Edit Species/Complex/etc), then retry delete.",
                        ],
                        // no confirm: informational only; deletion blocked per requirements
                    });
                    return;
                }

                doDelete();
                return;
            }

            const links = findVesselLinks(omexData, id);
            const vessel = omexData.vessels[id];
            const doDelete = () =>
                setOmexData((prev: EnzymeMLDocument) => {
                    const { [id]: _, ...restVessels } = prev.vessels;
                    return { ...prev, vessels: restVessels };
                });

            if (links.blockers.length > 0) {
                const otherVessels = Object.values(omexData.vessels).filter(
                    (v) => v.id !== id,
                );
                if (otherVessels.length > 0 && links.blockingItems) {
                    modal.openModal("warning", {
                        title: `Cannot delete vessel "${vessel?.name || id}"`,
                        message: [
                            "The following objects are still assigned to this vessel:",
                            ...links.blockers,
                            "Pick a replacement vessel to reassign them, or unlink manually and retry.",
                        ],
                        options: [
                            {
                                id: "replacementVesselId",
                                label: "Reassign to vessel",
                                type: "select",
                                required: true,
                                choices: otherVessels.map((v) => ({
                                    value: v.id,
                                    label: v.name || v.id,
                                })),
                            },
                        ],
                        confirmLabel: "Reassign & Delete",
                        onConfirm: (payload: {
                            selectedOptions: Record<string, string | boolean | number>;
                        }) => {
                            const replacementId = String(
                                payload.selectedOptions.replacementVesselId || "",
                            );
                            if (!replacementId) return;
                            setOmexData((prev: EnzymeMLDocument) => {
                                const reassign = <T extends { vessel_id?: string }>(
                                    coll: Record<string, T> | undefined,
                                ) => {
                                    if (!coll) return coll;
                                    const next = { ...coll };
                                    for (const key of Object.keys(next)) {
                                        if (next[key].vessel_id === id) {
                                            next[key] = {
                                                ...next[key],
                                                vessel_id: replacementId,
                                            };
                                        }
                                    }
                                    return next;
                                };
                                const { [id]: _, ...restVessels } = prev.vessels;
                                return {
                                    ...prev,
                                    proteins: reassign(prev.proteins),
                                    reactants: reassign(prev.reactants),
                                    complexes: reassign(prev.complexes),
                                    small_molecules: reassign(prev.small_molecules),
                                    vessels: restVessels,
                                };
                            });
                        },
                    });
                    return;
                }

                modal.openModal("warning", {
                    title: `Cannot delete vessel "${vessel?.name || id}"`,
                    message: [
                        "The following objects are still assigned to this vessel:",
                        ...links.blockers,
                        "Re-assign each to a different vessel first, then retry the delete.",
                    ],
                    // informational only — deletion blocked to prevent orphans (per spec)
                });
                return;
            }

            doDelete();
        },
        [docRef, setOmexData, modal],
    );

    const handleSaveVessel = useCallback(
        (updatedVessel: any) => {
            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    const existing = prev.vessels;
                    const vesselId = updatedVessel.id || getNextVesselIdV2(existing);
                    // V2 unit is a UnitDefinition, passed via unitDef or unit field
                    const unitDef = updatedVessel.unitDef || updatedVessel.unit;
                    const entry: V2Vessel = {
                        id: vesselId,
                        name: updatedVessel.name,
                        volume: updatedVessel.volume,
                        unit: unitDef,
                        constant: updatedVessel.constant,
                    };
                    const found = existing.some((v) => v.id === vesselId);
                    return {
                        ...prev,
                        vessels: found
                            ? existing.map((v) => (v.id === vesselId ? entry : v))
                            : [...existing, entry],
                    };
                }
                const vesselId = updatedVessel.id || getNextId(prev.vessels, "v");
                const vesselEntry = {
                    id: vesselId,
                    name: updatedVessel.name,
                    volume: updatedVessel.volume,
                    unit: updatedVessel.unit,
                    unit_def: updatedVessel.unitDef ?? updatedVessel.unit_def,
                    constant: updatedVessel.constant,
                    uri: updatedVessel.uri,
                };
                return {
                    ...prev,
                    vessels: { ...prev.vessels, [vesselId]: vesselEntry },
                };
            });
            modal.closeModal();
        },
        [setOmexData, modal],
    );

    return {
        handleEditVessel,
        handleNewVessel,
        handleDeleteVessel,
        handleSaveVessel,
    };
}
