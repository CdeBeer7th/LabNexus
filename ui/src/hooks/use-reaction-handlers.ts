// src/hooks/use-reaction-handlers.ts
import { useCallback } from "react";
import type { ModalManager } from "./use-modal-manager";
import type { EnzymeMLDocument, EnzymeMLV2Document, V2Reaction } from "@/types/enzymeml";
import { getNextId } from "@/utils/enzymeml-utils";
import { useLatestRef } from "./use-latest-ref";

type AnyDoc = EnzymeMLDocument | EnzymeMLV2Document;

function isV2Doc(doc: AnyDoc): doc is EnzymeMLV2Document {
    return Array.isArray((doc as EnzymeMLV2Document).reactions);
}

function getNextReactionIdV2(items: V2Reaction[]): string {
    let max = 0;
    items.forEach((r) => {
        const num = parseInt(r.id.substring(1));
        if (!isNaN(num) && num > max) max = num;
    });
    return `r${max + 1}`;
}

export function useReactionHandlers(
    omexData: AnyDoc,
    setOmexData: (updater: any) => void,
    modal: ModalManager,
) {
    // Live-doc ref keeps the lookup/create handlers stable across edits — see
    // the matching comment in use-author-handlers.ts.
    const docRef = useLatestRef(omexData);

    const openEditReactionModal = useCallback(
        (reactionId: string) => {
            const omexData = docRef.current;
            if (isV2Doc(omexData)) {
                const reaction = (omexData.reactions ?? []).find((r) => r.id === reactionId);
                if (!reaction) return;
                modal.openModal("editReaction", { reaction });
                return;
            }
            modal.openModal("editReaction", {
                reaction: omexData.reactions[reactionId],
            });
        },
        [docRef, modal],
    );

    const openNewReactionModal = useCallback(() => {
        const omexData = docRef.current;
        if (isV2Doc(omexData)) {
            const newId = getNextReactionIdV2(omexData.reactions ?? []);
            modal.openModal("editReaction", {
                reaction: {
                    id: newId,
                    name: "",
                    reversible: false,
                    reactants: [],
                    products: [],
                    modifiers: [],
                    kinetic_law: undefined,
                } satisfies V2Reaction,
            });
            return;
        }
        const newId = getNextId(omexData.reactions, "r");
        modal.openModal("editReaction", {
            reaction: {
                name: "",
                reversible: false,
                temperature: "",
                temperature_unit: "",
                ph: "",
                ontology: "",
                meta_id: "",
                id: newId,
                uri: "",
                creator_id: "",
                model: { name: "", equation: "", parameters: [] },
                educts: [],
                products: [],
                modifiers: [],
            },
        });
    }, [docRef, modal]);

    const handleEditReaction = useCallback(
        (updatedReaction: any) => {
            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    const existing = prev.reactions ?? [];
                    const found = existing.some((r) => r.id === updatedReaction.id);
                    return {
                        ...prev,
                        reactions: found
                            ? existing.map((r) =>
                                  r.id === updatedReaction.id ? updatedReaction : r,
                              )
                            : [...existing, updatedReaction],
                    };
                }
                return {
                    ...prev,
                    reactions: {
                        ...prev.reactions,
                        [updatedReaction.id]: updatedReaction,
                    },
                };
            });
        },
        [setOmexData],
    );

    const handleDeleteReaction = useCallback(
        (reactionID: string) => {
            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    return {
                        ...prev,
                        reactions: (prev.reactions ?? []).filter((r) => r.id !== reactionID),
                    };
                }
                const { [reactionID]: _, ...restReactions } = prev.reactions;
                return { ...prev, reactions: restReactions };
            });
        },
        [setOmexData],
    );

    return {
        openEditReactionModal,
        openNewReactionModal,
        handleEditReaction,
        handleDeleteReaction,
    };
}
