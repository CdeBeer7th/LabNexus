// src/hooks/use-author-handlers.ts
// CRUD handlers for top-level EnzymeML authors/creators.
// Supports both the internal dict-keyed shape (v1, keyed by id) and the raw
// EnzymeML v2 array shape (V2Creator[], which has no id field — array index
// doubles as the identifier). The index is round-tripped through the
// existing AuthorFormData.id field so AuthorInformationModal/ModalRegistry
// need no v2-specific wiring.
import { useCallback } from "react";
import type { ModalManager } from "./use-modal-manager";
import type { Author, EnzymeMLDocument, EnzymeMLV2Document, V2Creator } from "@/types/enzymeml";
import type { AuthorFormData } from "@/components/modals/AuthorInformationModal";
import { getNextId } from "@/utils/enzymeml-utils";
import { useLatestRef } from "./use-latest-ref";

type AnyDoc = EnzymeMLDocument | EnzymeMLV2Document;

function isV2Doc(doc: AnyDoc): doc is EnzymeMLV2Document {
    return Array.isArray((doc as EnzymeMLV2Document).creators);
}

export function useAuthorHandlers(
    omexData: AnyDoc,
    setOmexData: (updater: any) => void,
    modal: ModalManager,
) {
    // Read the live doc through a ref so the lookup handlers below stay
    // referentially stable across document updates — otherwise every edit
    // hands new handler identities to the memoised display components and
    // defeats their memoisation.
    const docRef = useLatestRef(omexData);

    const handleEditAuthor = useCallback(
        (id: string) => {
            const omexData = docRef.current;
            if (isV2Doc(omexData)) {
                const index = Number(id);
                const creator = omexData.creators[index];
                if (!creator) return;
                // Round-trip the array index through the id field so
                // handleSaveAuthor can tell an edit from a new entry.
                modal.openModal("creators", { creators: { ...creator, id: String(index) } });
                return;
            }
            modal.openModal("creators", { creators: omexData.creators?.[id] });
        },
        [docRef, modal],
    );

    const handleNewAuthor = useCallback(() => {
        modal.openModal("creators", { creators: null });
    }, [modal]);

    const handleDeleteAuthor = useCallback(
        (id: string) => {
            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    const index = Number(id);
                    return {
                        ...prev,
                        creators: prev.creators.filter((_, i) => i !== index),
                    };
                }
                const creators = prev.creators ?? {};
                const { [id]: _, ...restAuthors } = creators;
                return { ...prev, creators: restAuthors };
            });
        },
        [setOmexData],
    );

    const handleSaveAuthor = useCallback(
        (updatedAuthor: AuthorFormData) => {
            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    const existing = prev.creators ?? [];
                    const entry: V2Creator = updatedAuthor.anonymity
                        ? {
                              given_name: "Anonymous",
                              family_name: "Anonymous",
                              mail: "Anonymous",
                          }
                        : {
                              given_name: updatedAuthor.firstName,
                              family_name: updatedAuthor.lastName,
                              mail: updatedAuthor.email,
                          };
                    const priorIndex =
                        updatedAuthor.id != null ? Number(updatedAuthor.id) : NaN;
                    if (
                        !Number.isNaN(priorIndex) &&
                        priorIndex >= 0 &&
                        priorIndex < existing.length
                    ) {
                        const next = [...existing];
                        next[priorIndex] = entry;
                        return { ...prev, creators: next };
                    }
                    return { ...prev, creators: [...existing, entry] };
                }

                const creators = prev.creators ?? {};
                const newId = getNextId(creators, "a");
                const creatorsId = updatedAuthor.id || newId;
                const uri = updatedAuthor.uri?.filter((u) => u.trim().length > 0);
                const creatorsEntry: Author = updatedAuthor.anonymity
                    ? {
                          id: creatorsId,
                          anonymity: updatedAuthor.anonymity,
                          given_name: "Anonymous",
                          family_name: "Anonymous",
                          mail: "Anonymous",
                      }
                    : {
                          id: creatorsId,
                          anonymity: updatedAuthor.anonymity,
                          given_name: updatedAuthor.firstName,
                          family_name: updatedAuthor.lastName,
                          mail: updatedAuthor.email,
                          ...(uri && uri.length > 0 ? { uri } : {}),
                      };
                return {
                    ...prev,
                    creators: { ...creators, [creatorsId]: creatorsEntry },
                };
            });
            modal.closeModal();
        },
        [setOmexData, modal],
    );

    return {
        handleEditAuthor,
        handleNewAuthor,
        handleDeleteAuthor,
        handleSaveAuthor,
    };
}
