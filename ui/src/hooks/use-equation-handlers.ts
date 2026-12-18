// src/hooks/use-equation-handlers.ts
// CRUD handlers for top-level EnzymeML equations.
// Supports both the internal dict-keyed shape (v1, keyed by species_id) and
// the raw EnzymeML v2 array shape (Equation[], identified by species_id).
import { useCallback } from "react";
import type { ModalManager } from "./use-modal-manager";
import type { EnzymeMLDocument, EnzymeMLV2Document, Equation } from "@/types/enzymeml";
import { findEquationLinks } from "@/utils/find-deletion-links";
import { useLatestRef } from "./use-latest-ref";

type AnyDoc = EnzymeMLDocument | EnzymeMLV2Document;

function isV2Doc(doc: AnyDoc): doc is EnzymeMLV2Document {
    return Array.isArray((doc as EnzymeMLV2Document).equations);
}

export function useEquationHandlers(
    omexData: AnyDoc,
    setOmexData: (updater: any) => void,
    modal: ModalManager,
) {
    // Live-doc ref keeps the lookup/delete handlers stable across edits — see
    // the matching comment in use-author-handlers.ts.
    const docRef = useLatestRef(omexData);

    const openEditEquationModal = useCallback(
        (speciesId: string) => {
            const omexData = docRef.current;
            const equation = isV2Doc(omexData)
                ? (omexData.equations ?? []).find((eq) => eq.species_id === speciesId)
                : (omexData.equations ?? {})[speciesId];
            if (!equation) return;
            modal.openModal("editEquation", { equation });
        },
        [docRef, modal],
    );

    const openNewEquationModal = useCallback(() => {
        modal.openModal("editEquation", {
            equation: {
                species_id: "",
                equation: "",
                equation_type: "rateLaw",
                variables: [],
            } satisfies Equation,
        });
    }, [modal]);

    const handleEditEquation = useCallback(
        (updated: Equation) => {
            const priorKey = (modal.modalData?.equation as Equation | undefined)
                ?.species_id;
            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    const existing = prev.equations ?? [];
                    if (priorKey && priorKey !== updated.species_id) {
                        const filtered = existing.filter(
                            (eq) => eq.species_id !== priorKey,
                        );
                        const alreadyExists = filtered.some(
                            (eq) => eq.species_id === updated.species_id,
                        );
                        return {
                            ...prev,
                            equations: alreadyExists
                                ? filtered.map((eq) =>
                                      eq.species_id === updated.species_id
                                          ? updated
                                          : eq,
                                  )
                                : [...filtered, updated],
                        };
                    }
                    const found = existing.some(
                        (eq) => eq.species_id === updated.species_id,
                    );
                    return {
                        ...prev,
                        equations: found
                            ? existing.map((eq) =>
                                  eq.species_id === updated.species_id ? updated : eq,
                              )
                            : [...existing, updated],
                    };
                }
                // If the species_id key changed, drop the old entry
                const equations = { ...(prev.equations ?? {}) };
                if (priorKey && priorKey !== updated.species_id) {
                    delete equations[priorKey];
                }
                equations[updated.species_id] = updated;
                return { ...prev, equations };
            });

            // A reaction's kinetic_law can be linked to this equation by
            // species_id (see EditReactionModal's "Linked Equation" select).
            // Renaming the id here would otherwise silently orphan that
            // link, so re-point any reaction that referenced the old id.
            // Second setOmexData call so it resolves against the equations
            // update above via the omexDataRef sync in OmexContext.handleSync.
            if (priorKey && priorKey !== updated.species_id) {
                setOmexData((prev: AnyDoc) => {
                    if (!isV2Doc(prev)) return prev;
                    const reactions = prev.reactions ?? [];
                    const affected = reactions.some(
                        (r) => r.kinetic_law?.species_id === priorKey,
                    );
                    if (!affected) return prev;
                    return {
                        ...prev,
                        reactions: reactions.map((r) => {
                            if (!r.kinetic_law || r.kinetic_law.species_id !== priorKey) {
                                return r;
                            }
                            return {
                                ...r,
                                kinetic_law: {
                                    ...r.kinetic_law,
                                    species_id: updated.species_id,
                                },
                            };
                        }),
                    };
                });
            }
        },
        [modal.modalData, setOmexData],
    );

    const deleteEquation = useCallback(
        (speciesId: string) => {
            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    return {
                        ...prev,
                        equations: (prev.equations ?? []).filter(
                            (eq) => eq.species_id !== speciesId,
                        ),
                    };
                }
                const equations = { ...(prev.equations ?? {}) };
                delete equations[speciesId];
                return { ...prev, equations };
            });
        },
        [setOmexData],
    );

    const handleDeleteEquation = useCallback(
        (speciesId: string) => {
            const links = findEquationLinks(docRef.current, speciesId);
            if (links.warnings.length > 0) {
                modal.openModal("warning", {
                    title: "Delete this equation?",
                    message: [...links.warnings, "Delete anyway?"],
                    confirmLabel: "Delete Equation",
                    onConfirm: () => deleteEquation(speciesId),
                });
                return;
            }
            deleteEquation(speciesId);
        },
        [docRef, modal, deleteEquation],
    );

    return {
        openEditEquationModal,
        openNewEquationModal,
        handleEditEquation,
        handleDeleteEquation,
    };
}
