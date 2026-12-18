// src/hooks/use-small-molecule-handlers-v2.ts
import { useCallback } from "react";
import type { ModalManager } from "./use-modal-manager";
import type { EnzymeMLV2Document, V2SmallMolecule } from "@/types/enzymeml";
import { useLatestRef } from "./use-latest-ref";

function getNextSmId(items: V2SmallMolecule[]): string {
    let max = 0;
    items.forEach((sm) => {
        const num = parseInt(sm.id.replace(/^\D+/, ""));
        if (!isNaN(num) && num > max) max = num;
    });
    return `sm${max + 1}`;
}

export function useSmallMoleculeHandlers(
    omexData: EnzymeMLV2Document,
    setOmexData: (updater: (prev: EnzymeMLV2Document) => EnzymeMLV2Document) => void,
    modal: ModalManager,
) {
    // Live-doc ref keeps the lookup handler stable across edits — see the
    // matching comment in use-author-handlers.ts.
    const docRef = useLatestRef(omexData);

    const handleEditSmallMolecule = useCallback(
        (id: string) => {
            const sm =
                (docRef.current.small_molecules ?? []).find((s) => s.id === id) ?? null;
            modal.openModal("smallMolecule", { smallMolecule: sm });
        },
        [docRef, modal],
    );

    const handleNewSmallMolecule = useCallback(() => {
        modal.openModal("smallMolecule", { smallMolecule: null });
    }, [modal]);

    const handleSaveSmallMolecule = useCallback(
        (smData: Partial<V2SmallMolecule> & { name: string; constant: boolean }) => {
            setOmexData((prev) => {
                const existing = prev.small_molecules ?? [];
                const id = smData.id || getNextSmId(existing);
                const entry: V2SmallMolecule = { ...smData, id, name: smData.name, constant: smData.constant };
                // LabNexus-only STRENDA provenance: omit rather than leave undefined.
                if (!entry.strenda) delete entry.strenda;
                const found = existing.some((s) => s.id === id);
                return {
                    ...prev,
                    small_molecules: found
                        ? existing.map((s) => (s.id === id ? entry : s))
                        : [...existing, entry],
                };
            });
            modal.closeModal();
        },
        [setOmexData, modal],
    );

    return {
        handleEditSmallMolecule,
        handleNewSmallMolecule,
        handleSaveSmallMolecule,
    };
}
