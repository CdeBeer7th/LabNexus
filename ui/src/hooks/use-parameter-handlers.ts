// src/hooks/use-parameter-handlers.ts
// CRUD handlers for top-level EnzymeML parameters.
// Supports both the internal dict-keyed shape (v1, keyed by id) and the raw
// EnzymeML v2 array shape (Parameter[], identified by id).
import { useCallback } from "react";
import type { ModalManager } from "./use-modal-manager";
import type { EnzymeMLDocument, EnzymeMLV2Document, Parameter } from "@/types/enzymeml";
import { getNextId } from "@/utils/enzymeml-utils";
import { findParameterLinks } from "@/utils/find-deletion-links";
import { useLatestRef } from "./use-latest-ref";

type AnyDoc = EnzymeMLDocument | EnzymeMLV2Document;

function isV2Doc(doc: AnyDoc): doc is EnzymeMLV2Document {
    return Array.isArray((doc as EnzymeMLV2Document).parameters);
}

function getNextParamIdV2(items: Parameter[]): string {
    let max = 0;
    items.forEach((p) => {
        const num = parseInt(p.id.substring(1));
        if (!isNaN(num) && num > max) max = num;
    });
    return `p${max + 1}`;
}

export function useParameterHandlers(
    omexData: AnyDoc,
    setOmexData: (updater: any) => void,
    modal: ModalManager,
) {
    // Live-doc ref keeps the lookup/create/delete handlers stable across edits
    // — see the matching comment in use-author-handlers.ts.
    const docRef = useLatestRef(omexData);

    const openEditParameterModal = useCallback(
        (parameterId: string) => {
            const omexData = docRef.current;
            const parameter = isV2Doc(omexData)
                ? (omexData.parameters ?? []).find((p) => p.id === parameterId)
                : (omexData.parameters ?? {})[parameterId];
            if (!parameter) return;
            modal.openModal("editParameter", { parameter });
        },
        [docRef, modal],
    );

    const openNewParameterModal = useCallback(() => {
        const omexData = docRef.current;
        const newId = isV2Doc(omexData)
            ? getNextParamIdV2(omexData.parameters ?? [])
            : getNextId(omexData.parameters ?? {}, "p");
        modal.openModal("editParameter", {
            parameter: {
                id: newId,
                name: "",
                symbol: "",
                constant: true,
            } satisfies Parameter,
        });
    }, [docRef, modal]);

    const handleEditParameter = useCallback(
        (updated: Parameter) => {
            // v2 params are keyed by id; v1 (dict) params are keyed by name and
            // carry no id, so fall back to name for the prior key.
            const priorParam = modal.modalData?.parameter as Parameter | undefined;
            const priorKey = priorParam?.id || priorParam?.name;
            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    const existing = prev.parameters ?? [];
                    if (priorKey && priorKey !== updated.id) {
                        const filtered = existing.filter((p) => p.id !== priorKey);
                        const alreadyExists = filtered.some(
                            (p) => p.id === updated.id,
                        );
                        return {
                            ...prev,
                            parameters: alreadyExists
                                ? filtered.map((p) =>
                                      p.id === updated.id ? updated : p,
                                  )
                                : [...filtered, updated],
                        };
                    }
                    const found = existing.some((p) => p.id === updated.id);
                    return {
                        ...prev,
                        parameters: found
                            ? existing.map((p) => (p.id === updated.id ? updated : p))
                            : [...existing, updated],
                    };
                }
                const parameters = { ...(prev.parameters ?? {}) };
                if (priorKey && priorKey !== updated.id) {
                    delete parameters[priorKey];
                }
                parameters[updated.id] = updated;
                return { ...prev, parameters };
            });
        },
        [modal.modalData, setOmexData],
    );

    // Bulk-creates parameters that don't already exist (matched by id) —
    // used when saving an equation whose variable list introduces symbols
    // that aren't species and aren't yet defined as document parameters.
    const handleCreateParameters = useCallback(
        (parameters: Parameter[]) => {
            if (parameters.length === 0) return;
            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    const existing = prev.parameters ?? [];
                    const existingIds = new Set(existing.map((p) => p.id));
                    const additions = parameters.filter(
                        (p) => !existingIds.has(p.id),
                    );
                    if (additions.length === 0) return prev;
                    return { ...prev, parameters: [...existing, ...additions] };
                }
                const existing = prev.parameters ?? {};
                const additions = parameters.filter((p) => !(p.id in existing));
                if (additions.length === 0) return prev;
                const next = { ...existing };
                for (const p of additions) next[p.id] = p;
                return { ...prev, parameters: next };
            });
        },
        [setOmexData],
    );

    const handleDeleteParameter = useCallback(
        (parameterId: string) => {
            // Parameters are linked by symbol (no FK). Block deletion when a
            // reaction's kinetic law depends on the parameter; see find-deletion-links.
            const links = findParameterLinks(
                docRef.current as EnzymeMLDocument,
                parameterId,
            );
            if (!links.canDelete) {
                modal.openModal("warning", {
                    title: "Cannot Delete Parameter",
                    message: [
                        "This parameter is used by a reaction's kinetic law. Update the rate law before deleting:",
                        ...links.blockers,
                    ],
                });
                return;
            }
            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    return {
                        ...prev,
                        parameters: (prev.parameters ?? []).filter(
                            (p) => p.id !== parameterId,
                        ),
                    };
                }
                const parameters = { ...(prev.parameters ?? {}) };
                delete parameters[parameterId];
                return { ...prev, parameters };
            });
        },
        [docRef, setOmexData, modal],
    );

    return {
        openEditParameterModal,
        openNewParameterModal,
        handleEditParameter,
        handleCreateParameters,
        handleDeleteParameter,
    };
}
