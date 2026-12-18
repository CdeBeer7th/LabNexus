// Toolbar for the equation editor (see EditEquationModal): inserts symbols,
// operators and function templates into the equation textarea at the caret.
//
// Equations here are plain-text math expressions typed into a single
// Textarea, so this is deliberately not a LaTeX/AST builder — it only edits
// text and keeps the caret where the user can carry on typing.
//
// Caret handling: a textarea that has never been focused reports a selection
// of 0/0, which used to send every toolbar insert to the *start* of an
// existing equation. The last real selection is therefore tracked from the
// textarea's own events and, before the user has ever placed the caret,
// inserts go to the end of the expression.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from "@/components/ui/popover";
import { Search, Sigma } from "lucide-react";
import { cn } from "@/lib/utils";

export interface EquationSymbolOption {
    key: string;
    symbol: string;
    label: string;
}

interface EquationExpressionBuilderProps {
    textareaRef: React.RefObject<HTMLTextAreaElement | null>;
    value: string;
    onChange: (value: string) => void;
    symbols: EquationSymbolOption[];
    className?: string;
}

const OPERATORS: { name: string; display: string; text: string }[] = [
    { name: "Plus", display: "+", text: " + " },
    { name: "Minus", display: "−", text: " - " },
    { name: "Times", display: "×", text: " * " },
    { name: "Divide", display: "÷", text: " / " },
    { name: "Power", display: "^", text: "^" },
];

const FUNCTIONS: { name: string; display: string; before: string; after: string }[] = [
    { name: "Square root", display: "√", before: "sqrt(", after: ")" },
    { name: "Exponential", display: "exp", before: "exp(", after: ")" },
    { name: "Natural logarithm", display: "ln", before: "ln(", after: ")" },
    { name: "Logarithm", display: "log", before: "log(", after: ")" },
    { name: "Absolute value", display: "abs", before: "abs(", after: ")" },
];

type Selection = { start: number; end: number };

/** Touch-first device: no hover, and focusing an input raises the keyboard. */
function useCoarsePointer(): boolean {
    const [coarse, setCoarse] = useState(false);
    useEffect(() => {
        const mql = window.matchMedia("(pointer: coarse)");
        const update = () => setCoarse(mql.matches);
        update();
        mql.addEventListener("change", update);
        return () => mql.removeEventListener("change", update);
    }, []);
    return coarse;
}

const toolButton =
    "h-9 min-w-9 px-2 font-mono text-sm active:bg-accent active:text-accent-foreground";

function SymbolPicker({
    symbols,
    onPick,
    coarsePointer,
}: {
    symbols: EquationSymbolOption[];
    onPick: (symbol: string) => void;
    coarsePointer: boolean;
}) {
    const [open, setOpen] = useState(false);
    const [q, setQ] = useState("");

    const filtered = useMemo(() => {
        const s = q.trim().toLowerCase();
        if (!s) return symbols;
        return symbols.filter(
            (it) =>
                it.symbol.toLowerCase().includes(s) ||
                it.label.toLowerCase().includes(s),
        );
    }, [symbols, q]);

    return (
        <Popover
            open={open}
            onOpenChange={(next) => {
                setOpen(next);
                if (!next) setQ("");
            }}
        >
            <PopoverTrigger asChild>
                <Button
                    type="button"
                    variant="outline"
                    className={cn(toolButton, "gap-1.5 font-sans")}
                    aria-label="Insert a species or variable symbol"
                >
                    <Sigma className="size-4" />
                    <span className="hidden sm:inline">Insert symbol</span>
                    <span className="sm:hidden">Symbol</span>
                </Button>
            </PopoverTrigger>
            <PopoverContent
                className="w-[min(18rem,calc(100vw-2rem))] p-0"
                align="start"
                // Focus goes back to the equation, not to this button: the
                // insert has already placed the caret after the new symbol.
                onCloseAutoFocus={(e) => e.preventDefault()}
            >
                <div className="flex items-center gap-2 border-b px-3 py-2">
                    <Search className="text-muted-foreground size-4 shrink-0" />
                    <input
                        // On touch the keyboard would cover the list; let the
                        // user tap the field if they want to filter.
                        autoFocus={!coarsePointer}
                        value={q}
                        onChange={(e) => setQ(e.target.value)}
                        placeholder="Filter species / variables…"
                        aria-label="Filter symbols"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        className="placeholder:text-muted-foreground h-9 w-full bg-transparent text-sm outline-none"
                    />
                </div>
                <div role="listbox" aria-label="Symbols" className="max-h-64 overflow-y-auto py-1">
                    {filtered.length === 0 && (
                        <p className="text-muted-foreground px-3 py-6 text-center text-sm">
                            {symbols.length === 0
                                ? "No species or variables defined yet."
                                : "No symbol matches."}
                        </p>
                    )}
                    {filtered.map((it) => (
                        <button
                            key={it.key}
                            type="button"
                            role="option"
                            aria-selected={false}
                            onClick={() => {
                                onPick(it.symbol);
                                setOpen(false);
                                setQ("");
                            }}
                            className="hover:bg-accent focus-visible:bg-accent active:bg-accent flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm outline-none"
                        >
                            <span className="text-muted-foreground truncate">{it.label}</span>
                            <span className="bg-primary/10 text-primary shrink-0 rounded px-1.5 py-0.5 font-mono text-xs">
                                {it.symbol}
                            </span>
                        </button>
                    ))}
                </div>
            </PopoverContent>
        </Popover>
    );
}

export default function EquationExpressionBuilder({
    textareaRef,
    value,
    onChange,
    symbols,
    className,
}: EquationExpressionBuilderProps) {
    const coarsePointer = useCoarsePointer();
    // Last selection the user actually made in the textarea; null until then.
    const selectionRef = useRef<Selection | null>(null);

    useEffect(() => {
        const el = textareaRef.current;
        if (!el) return;
        const remember = () => {
            selectionRef.current = { start: el.selectionStart, end: el.selectionEnd };
        };
        const events = ["select", "keyup", "mouseup", "touchend", "input", "focus"] as const;
        for (const ev of events) el.addEventListener(ev, remember);
        return () => {
            for (const ev of events) el.removeEventListener(ev, remember);
        };
        // The ref's element is stable for the life of the modal.
    }, [textareaRef]);

    /**
     * Replace the current selection (or insert at the caret) and put the
     * caret back where continued typing makes sense.
     */
    const replaceSelection = useCallback(
        (build: (selected: string) => { text: string; selStart: number; selEnd: number }) => {
            const textarea = textareaRef.current;
            const live =
                textarea && document.activeElement === textarea
                    ? { start: textarea.selectionStart, end: textarea.selectionEnd }
                    : selectionRef.current;
            const start = Math.min(live?.start ?? value.length, value.length);
            const end = Math.min(live?.end ?? value.length, value.length);
            const selected = value.slice(start, end);
            const { text, selStart, selEnd } = build(selected);
            onChange(value.slice(0, start) + text + value.slice(end));
            const caret = { start: start + selStart, end: start + selEnd };
            selectionRef.current = caret;
            requestAnimationFrame(() => {
                const el = textareaRef.current;
                if (!el) return;
                el.focus({ preventScroll: true });
                el.setSelectionRange(caret.start, caret.end);
            });
        },
        [textareaRef, value, onChange],
    );

    const insertPlain = (text: string) =>
        replaceSelection(() => ({ text, selStart: text.length, selEnd: text.length }));

    const wrapSelection = (before: string, after: string) =>
        replaceSelection((selected) => {
            const text = before + selected + after;
            const caret = selected ? text.length : before.length;
            return { text, selStart: caret, selEnd: caret };
        });

    const insertFraction = () =>
        replaceSelection((selected) => {
            if (selected) {
                const prefix = `(${selected})/(`;
                return {
                    text: `${prefix}denominator)`,
                    selStart: prefix.length,
                    selEnd: prefix.length + "denominator".length,
                };
            }
            return {
                text: "(numerator)/(denominator)",
                selStart: 1,
                selEnd: 1 + "numerator".length,
            };
        });

    return (
        <div
            role="toolbar"
            aria-label="Equation tools"
            className={cn(
                "bg-muted/30 flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-md border p-1.5",
                className,
            )}
        >
            <SymbolPicker symbols={symbols} onPick={insertPlain} coarsePointer={coarsePointer} />

            <div className="flex items-center gap-1" aria-label="Operators">
                {OPERATORS.map((op) => (
                    <Button
                        key={op.name}
                        type="button"
                        variant="outline"
                        className={toolButton}
                        aria-label={op.name}
                        title={op.name}
                        onClick={() => insertPlain(op.text)}
                    >
                        {op.display}
                    </Button>
                ))}
            </div>

            <div className="flex flex-wrap items-center gap-1" aria-label="Brackets and functions">
                <Button
                    type="button"
                    variant="outline"
                    className={toolButton}
                    aria-label="Parentheses"
                    title="Parentheses"
                    onClick={() => wrapSelection("(", ")")}
                >
                    ( )
                </Button>
                <Button
                    type="button"
                    variant="outline"
                    className={toolButton}
                    aria-label="Fraction"
                    title="Fraction"
                    onClick={insertFraction}
                >
                    a/b
                </Button>
                {FUNCTIONS.map((fn) => (
                    <Button
                        key={fn.name}
                        type="button"
                        variant="outline"
                        className={toolButton}
                        aria-label={fn.name}
                        title={fn.name}
                        onClick={() => wrapSelection(fn.before, fn.after)}
                    >
                        {fn.display}
                    </Button>
                ))}
            </div>
        </div>
    );
}
