/* eslint-disable react-hooks/refs -- `last` is written only while open and read only while closing */
import {
    cloneElement,
    useEffect,
    useRef,
    useState,
    type ReactElement,
    type SyntheticEvent,
} from "react";

/** Matches the `duration-200` of `DialogContent`. */
const EXIT_MS = 200;

type ModalElement = ReactElement<{ isOpen?: boolean; open?: boolean }>;

const swallow = (event: SyntheticEvent) => {
    event.preventDefault();
    event.stopPropagation();
};

/**
 * Lets the registry's modal play its closing animation. The registry stops
 * rendering a modal as soon as it is closed, which would cut it off; this
 * keeps the last one a moment longer with its open prop set to false.
 *
 * It is frozen as last rendered, so it does not react to the change it just
 * made (a deleted item's name, say), and ignores input, so a double click
 * cannot confirm twice. Every opening mounts afresh.
 */
export function ModalPresence({ modal }: { modal: ModalElement | null }) {
    const open = modal !== null;
    const [state, setState] = useState({ open, session: 0, exiting: false });
    if (open !== state.open) {
        setState({ open, session: open ? state.session + 1 : state.session, exiting: !open });
    }

    const last = useRef<ModalElement | null>(null);
    useEffect(() => {
        if (modal) last.current = modal;
    }, [modal]);

    useEffect(() => {
        if (!state.exiting) return;
        const timer = setTimeout(() => setState((s) => ({ ...s, exiting: false })), EXIT_MS);
        return () => clearTimeout(timer);
    }, [state.exiting]);

    let shown = modal;
    if (!shown && state.exiting) {
        const closing = last.current;
        shown = closing && cloneElement(closing, "isOpen" in closing.props ? { isOpen: false } : { open: false });
    }
    if (!shown) return null;

    // Events of a portalled dialog still pass through here: React follows its own tree.
    const guard = open
        ? {}
        : { onClickCapture: swallow, onSubmitCapture: swallow, onKeyDownCapture: swallow };
    return (
        <div key={state.session} className="contents" {...guard}>
            {shown}
        </div>
    );
}
