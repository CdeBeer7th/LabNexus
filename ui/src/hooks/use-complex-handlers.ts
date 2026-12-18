// src/hooks/use-complex-handlers.ts
import { useCallback } from "react";
import type { ModalManager } from "./use-modal-manager";
import type { EnzymeMLDocument, EnzymeMLV2Document, V2Complex } from "@/types/enzymeml";
import { getNextId } from "@/utils/enzymeml-utils";
import { findComplexLinks } from "@/utils/find-deletion-links";
import { useLatestRef } from "./use-latest-ref";

type AnyDoc = EnzymeMLDocument | EnzymeMLV2Document;

function isV2Doc(doc: AnyDoc): doc is EnzymeMLV2Document {
    return Array.isArray((doc as EnzymeMLV2Document).complexes);
}

function getNextComplexIdV2(items: V2Complex[]): string {
    let max = 0;
    items.forEach((c) => {
        const num = parseInt(c.id.substring(1));
        if (!isNaN(num) && num > max) max = num;
    });
    return `c${max + 1}`;
}

export function useComplexHandlers(
    omexData: AnyDoc,
    setOmexData: (updater: any) => void,
    modal: ModalManager,
) {
    // Live-doc ref keeps the lookup/create/delete handlers stable across edits
    // — see the matching comment in use-author-handlers.ts.
    const docRef = useLatestRef(omexData);

    const openEditComplexModal = useCallback(
        (complexId: string) => {
            const omexData = docRef.current;
            if (isV2Doc(omexData)) {
                const complex = (omexData.complexes ?? []).find((c) => c.id === complexId);
                if (!complex) return;
                modal.openModal("editComplex", { complex });
                return;
            }
            modal.openModal("editComplex", {
                complex: omexData.complexes[complexId],
            });
        },
        [docRef, modal],
    );

    const openNewComplexModal = useCallback(() => {
        const omexData = docRef.current;
        if (isV2Doc(omexData)) {
            const newId = getNextComplexIdV2(omexData.complexes ?? []);
            modal.openModal("editComplex", {
                complex: {
                    id: newId,
                    name: "",
                    constant: false,
                    participants: [],
                    vessel_id: "",
                } satisfies V2Complex,
            });
            return;
        }
        const newId = getNextId(omexData.complexes, "c");
        modal.openModal("editComplex", {
            complex: {
                id: newId,
                name: "",
                vessel_id: "",
                init_conc: 0,
                constant: false,
                boundary: false,
                unit: "mmole / l",
                ontology: "",
                uri: null,
                creator_id: null,
                participants: [],
            },
        });
    }, [docRef, modal]);

    const handleEditComplex = useCallback(
        (updatedComplex: any) => {
            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    const existing = prev.complexes ?? [];
                    const found = existing.some((c) => c.id === updatedComplex.id);
                    return {
                        ...prev,
                        complexes: found
                            ? existing.map((c) =>
                                  c.id === updatedComplex.id ? updatedComplex : c,
                              )
                            : [...existing, updatedComplex],
                    };
                }
                return {
                    ...prev,
                    complexes: {
                        ...prev.complexes,
                        [updatedComplex.id]: updatedComplex,
                    },
                };
            });
        },
        [setOmexData],
    );

    const handleDeleteComplex = useCallback(
        (complexID: string) => {
            const omexData = docRef.current;
            if (isV2Doc(omexData)) {
                const complex = (omexData.complexes ?? []).find((c) => c.id === complexID);
                const links = findComplexLinks(omexData, complexID);

                if (links.blockers.length > 0) {
                    modal.openModal("warning", {
                        title: `Cannot Delete Complex "${complex?.name || complexID}"`,
                        message: [
                            "This complex is linked to other objects that require it. Unlink it before deleting:",
                            ...links.blockers,
                        ],
                    });
                    return;
                }

                setOmexData((prev: EnzymeMLV2Document) => ({
                    ...prev,
                    complexes: (prev.complexes ?? []).filter((c) => c.id !== complexID),
                }));
                return;
            }

            const complex = omexData.complexes[complexID];
            const links = findComplexLinks(omexData, complexID);

            if (!links.canDelete) {
                modal.openModal("warning", {
                    title: `Cannot Delete Complex "${complex?.name || complexID}"`,
                    message: [
                        "This complex is linked to other objects that require it. Unlink it before deleting:",
                        ...links.blockers,
                    ],
                });
                return;
            }

            setOmexData((prev: EnzymeMLDocument) => {
                const { [complexID]: _, ...restComplexes } = prev.complexes;
                return { ...prev, complexes: restComplexes };
            });
        },
        [docRef, setOmexData, modal],
    );

    return {
        openEditComplexModal,
        openNewComplexModal,
        handleEditComplex,
        handleDeleteComplex,
    };
}
