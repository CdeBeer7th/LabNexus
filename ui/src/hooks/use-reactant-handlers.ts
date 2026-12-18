// src/hooks/use-reactant-handlers.ts
// CRUD handlers for v1 Reactant entities. V1 only — v2 has no "reactant"
// concept (use-small-molecule-handlers.ts covers V2SmallMolecule instead).
// Entity-only — no measurement linking; attaching a reactant to a
// measurement goes through the separate "Add Existing Species" flow.
import { useCallback } from "react";
import type { ModalManager } from "./use-modal-manager";
import type { EnzymeMLDocument, Reactant } from "@/types/enzymeml";
import { getNextId } from "@/utils/enzymeml-utils";
import { useLatestRef } from "./use-latest-ref";

export function useReactantHandlers(
    omexData: EnzymeMLDocument,
    setOmexData: (updater: (prev: EnzymeMLDocument) => EnzymeMLDocument) => void,
    modal: ModalManager,
) {
    // Live-doc ref keeps the lookup handler stable across edits — see the
    // matching comment in use-author-handlers.ts.
    const docRef = useLatestRef(omexData);

    const handleEditReactant = useCallback(
        (id: string) => {
            const reactant = docRef.current.reactants?.[id];
            if (!reactant) return;
            modal.openModal("reactant", { reactant });
        },
        [docRef, modal],
    );

    const handleNewReactant = useCallback(() => {
        modal.openModal("reactant", { reactant: null });
    }, [modal]);

    const handleSaveReactant = useCallback(
        (payload: Record<string, any>) => {
            setOmexData((prev) => {
                const existing = prev.reactants ?? {};
                const id = payload.id || getNextId(existing, "s");
                const entry: Reactant = {
                    ...(existing[id] ?? { meta_id: `METAID_${id.toUpperCase()}` }),
                    id,
                    name: payload.name,
                    constant: payload.constant,
                    vessel_id: payload.vessel_id,
                    smiles: payload.smiles,
                    inchi: payload.inchi,
                    chebi_id: payload.chebi_id,
                    molecular_mass: payload.molecular_mass,
                    reaction_role: payload.reaction_role,
                    lightPathLength: payload.lightPathLength,
                    extinctionCoefficient: payload.extinctionCoefficient,
                    strenda: payload.strenda,
                };
                // Cleared provenance must not linger from the spread above.
                if (!entry.strenda) delete entry.strenda;
                return {
                    ...prev,
                    reactants: { ...existing, [id]: entry },
                };
            });
            modal.closeModal();
        },
        [setOmexData, modal],
    );

    return { handleEditReactant, handleNewReactant, handleSaveReactant };
}
