// src/hooks/use-protein-handlers.ts
// CRUD handlers for Protein entities (v1 dict-keyed and v2 array-keyed).
// Entity-only — no measurement linking; attaching a protein to a measurement
// goes through the separate "Add Existing Species" flow (use-species-handlers.ts).
import { useCallback } from "react";
import type { ModalManager } from "./use-modal-manager";
import type { EnzymeMLDocument, EnzymeMLV2Document, Protein, V2Protein } from "@/types/enzymeml";
import { getNextId } from "@/utils/enzymeml-utils";
import { useLatestRef } from "./use-latest-ref";

type AnyDoc = EnzymeMLDocument | EnzymeMLV2Document;

function isV2Doc(doc: AnyDoc): doc is EnzymeMLV2Document {
    return Array.isArray((doc as EnzymeMLV2Document).vessels);
}

function getNextV2ProteinId(items: V2Protein[]): string {
    let max = 0;
    items.forEach((p) => {
        const num = parseInt(p.id.replace(/^\D+/, ""));
        if (!isNaN(num) && num > max) max = num;
    });
    return `p${max + 1}`;
}

export function useProteinHandlers(
    omexData: AnyDoc,
    setOmexData: (updater: (prev: AnyDoc) => AnyDoc) => void,
    modal: ModalManager,
) {
    // Live-doc ref keeps the lookup handler stable across edits — see the
    // matching comment in use-author-handlers.ts.
    const docRef = useLatestRef(omexData);

    const handleEditProtein = useCallback(
        (id: string) => {
            const omexData = docRef.current;
            const protein = isV2Doc(omexData)
                ? (omexData.proteins ?? []).find((p) => p.id === id)
                : omexData.proteins?.[id];
            if (!protein) return;
            modal.openModal("protein", { protein });
        },
        [docRef, modal],
    );

    const handleNewProtein = useCallback(() => {
        modal.openModal("protein", { protein: null });
    }, [modal]);

    const handleSaveProtein = useCallback(
        (payload: Record<string, any>) => {
            setOmexData((prev) => {
                if (isV2Doc(prev)) {
                    const existing = prev.proteins ?? [];
                    const id = payload.id || getNextV2ProteinId(existing);
                    const entry: V2Protein = {
                        id,
                        name: payload.name,
                        constant: payload.constant,
                        sequence: payload.sequence,
                        vessel_id: payload.vessel_id,
                        ecnumber: payload.ecnumber,
                        organism: payload.organism,
                        organism_tax_id: payload.organism_tax_id,
                        references: payload.references,
                        // LabNexus-only; omitted rather than undefined so an
                        // unchanged protein still diffs as unchanged.
                        ...(payload.strenda ? { strenda: payload.strenda } : {}),
                    };
                    const found = existing.some((p) => p.id === id);
                    return {
                        ...prev,
                        proteins: found
                            ? existing.map((p) => (p.id === id ? entry : p))
                            : [...existing, entry],
                    };
                }

                const existing = prev.proteins ?? {};
                const id = payload.id || getNextId(existing, "p");
                const entry: Protein = {
                    ...(existing[id] ?? { meta_id: `METAID_${id.toUpperCase()}` }),
                    id,
                    name: payload.name,
                    constant: payload.constant,
                    vessel_id: payload.vessel_id,
                    sequence: payload.sequence,
                    ecnumber: payload.ecnumber,
                    organism: payload.organism,
                    organism_tax_id: payload.organism_tax_id,
                    uniprotid: payload.uniprotid,
                    references: payload.references,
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
                    proteins: { ...existing, [id]: entry },
                };
            });
            modal.closeModal();
        },
        [setOmexData, modal],
    );

    return { handleEditProtein, handleNewProtein, handleSaveProtein };
}
