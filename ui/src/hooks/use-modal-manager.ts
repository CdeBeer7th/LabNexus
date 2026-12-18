// src/hooks/use-modal-manager.ts
// Centralized modal state management — replaces 14+ boolean state variables.

import { useState, useCallback, useMemo } from "react";
import type { ModalName } from "@/types/enzymeml";

export interface ModalState {
    activeModal: ModalName;
    modalData: Record<string, any>;
}

export interface ModalManager {
    activeModal: ModalName;
    modalData: Record<string, any>;
    openModal: (name: NonNullable<ModalName>, data?: Record<string, any>) => void;
    closeModal: () => void;
    isOpen: (name: NonNullable<ModalName>) => boolean;
}

const INITIAL_STATE: ModalState = {
    activeModal: null,
    modalData: {},
};

export function useModalManager(): ModalManager {
    const [state, setState] = useState<ModalState>(INITIAL_STATE);

    const openModal = useCallback(
        (name: NonNullable<ModalName>, data?: Record<string, any>) => {
            setState({ activeModal: name, modalData: data ?? {} });
        },
        [],
    );

    const closeModal = useCallback(() => {
        setState(INITIAL_STATE);
    }, []);

    const isOpen = useCallback(
        (name: NonNullable<ModalName>) => state.activeModal === name,
        [state.activeModal],
    );

    return useMemo(
        () => ({
            activeModal: state.activeModal,
            modalData: state.modalData,
            openModal,
            closeModal,
            isOpen,
        }),
        [state.activeModal, state.modalData, openModal, closeModal, isOpen],
    );
}
