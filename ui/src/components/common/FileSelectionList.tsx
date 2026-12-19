import { useEffect, useId, useRef, type Dispatch, type KeyboardEvent, type MouseEvent, type SetStateAction } from "react";
import { CheckIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
    moveActive,
    selectAll,
    selectNone,
    selectOnly,
    selectRange,
    toggle,
    type ListSelection,
} from "@/utils/list-selection";

export interface SelectableFile {
    id: string;
    name: string;
    /** Folder the file was dropped from, if any. */
    folder?: string;
    size?: number;
    /** Shown at the end of the row. */
    note?: string;
    /** Why this file cannot be imported now; it is listed but not selectable. */
    blocked?: string;
}

interface FileSelectionListProps {
    /** What the list is, for screen readers. */
    label: string;
    files: SelectableFile[];
    selection: ListSelection;
    onSelectionChange: Dispatch<SetStateAction<ListSelection>>;
    /** Take files off the list; without it the list is fixed. */
    onRemove?: (ids: string[]) => void;
    /** Enter on the list. */
    onConfirm: () => void;
    disabled?: boolean;
}

const PAGE_ROWS = 8;

function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const Key = ({ children }: { children: string }) => (
    <kbd className="bg-raised rounded border px-1 py-px font-sans text-[11px]">{children}</kbd>
);

/**
 * Files to pick from, selected as in a file manager: click,
 * Ctrl/Cmd+click, Shift+click, drag across rows, and the keyboard equivalents.
 * The listbox holds focus itself and points at the active row, so screen
 * readers follow the keyboard.
 */
export function FileSelectionList({
    label,
    files,
    selection,
    onSelectionChange,
    onRemove,
    onConfirm,
    disabled = false,
}: FileSelectionListProps) {
    const baseId = useId();
    const listRef = useRef<HTMLUListElement>(null);
    /** Set while the button is down on a row; tells what dragging does. */
    const dragRef = useRef<{ additive: boolean } | null>(null);

    const order = files.filter((f) => !f.blocked).map((f) => f.id);
    const selectedIds = order.filter((id) => selection.selected.has(id));
    const activeIndex = files.findIndex((f) => f.id === selection.active);

    useEffect(() => {
        const endDrag = () => {
            dragRef.current = null;
        };
        window.addEventListener("mouseup", endDrag);
        return () => window.removeEventListener("mouseup", endDrag);
    }, []);

    useEffect(() => {
        if (activeIndex >= 0) listRef.current?.children[activeIndex]?.scrollIntoView({ block: "nearest" });
    }, [activeIndex]);

    const handleMouseDown = (event: MouseEvent, id: string, onCheckbox: boolean) => {
        if (event.button !== 0 || disabled) return;
        event.preventDefault(); // no text selection while dragging
        listRef.current?.focus({ preventScroll: true });
        const additive = event.ctrlKey || event.metaKey || onCheckbox;
        dragRef.current = { additive };
        if (event.shiftKey) onSelectionChange((prev) => selectRange(prev, order, id, additive));
        else if (additive) onSelectionChange((prev) => toggle(prev, id));
        else onSelectionChange(selectOnly(id));
    };

    const handleMouseEnter = (event: MouseEvent, id: string) => {
        const drag = dragRef.current;
        if (!drag || disabled || !(event.buttons & 1)) return;
        onSelectionChange((prev) => selectRange(prev, order, id, drag.additive));
    };

    const handleKeyDown = (event: KeyboardEvent) => {
        if (disabled || event.altKey) return;
        const mod = event.ctrlKey || event.metaKey;
        const move = (delta: number) =>
            onSelectionChange((prev) =>
                moveActive(prev, order, delta, { range: event.shiftKey, additive: mod }),
            );
        switch (event.key) {
            case "ArrowDown":
                move(1);
                break;
            case "ArrowUp":
                move(-1);
                break;
            case "PageDown":
                move(PAGE_ROWS);
                break;
            case "PageUp":
                move(-PAGE_ROWS);
                break;
            case "Home":
                move(-files.length);
                break;
            case "End":
                move(files.length);
                break;
            case " ":
                onSelectionChange((prev) => {
                    const id = prev.active ?? order[0];
                    if (id === undefined) return prev;
                    return event.shiftKey ? selectRange(prev, order, id, mod) : toggle(prev, id);
                });
                break;
            case "Escape":
                onSelectionChange(selectNone);
                break;
            case "Delete":
            case "Backspace":
                if (selectedIds.length > 0) onRemove?.(selectedIds);
                break;
            case "Enter":
                if (selectedIds.length > 0) onConfirm();
                break;
            case "a":
            case "A":
                if (!mod) return;
                onSelectionChange((prev) => (event.shiftKey ? selectNone(prev) : selectAll(prev, order)));
                break;
            default:
                return;
        }
        event.preventDefault();
    };

    return (
        <div className="bg-card overflow-hidden rounded-xl border shadow-card">
            <div className="border-border-soft flex flex-wrap items-center gap-1.5 border-b px-3.5 py-2 text-xs">
                <span className="mr-auto font-semibold" aria-live="polite">
                    {selectedIds.length} of {files.length} selected
                </span>
                <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={disabled || selectedIds.length === order.length}
                    onClick={() => onSelectionChange((prev) => selectAll(prev, order))}
                >
                    Select all
                </Button>
                <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={disabled || selectedIds.length === 0}
                    onClick={() => onSelectionChange(selectNone)}
                >
                    Select none
                </Button>
                {onRemove && (
                    <>
                        <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={disabled || selectedIds.length === 0}
                            onClick={() => onRemove(selectedIds)}
                        >
                            Remove selected
                        </Button>
                        <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={disabled}
                            onClick={() => onRemove(files.map((f) => f.id))}
                        >
                            Clear list
                        </Button>
                    </>
                )}
            </div>
            <ul
                ref={listRef}
                role="listbox"
                aria-multiselectable
                aria-label={label}
                aria-disabled={disabled}
                aria-activedescendant={activeIndex >= 0 ? `${baseId}-${activeIndex}` : undefined}
                tabIndex={0}
                onKeyDown={handleKeyDown}
                className={cn(
                    "group focus-visible:ring-ring/50 max-h-80 overflow-auto outline-none select-none focus-visible:ring-[3px] focus-visible:ring-inset",
                    disabled && "opacity-60",
                )}
            >
                {files.map((file, index) => {
                    const selected = !file.blocked && selection.selected.has(file.id);
                    return (
                        <li
                            key={file.id}
                            id={`${baseId}-${index}`}
                            role="option"
                            aria-selected={selected}
                            aria-disabled={file.blocked ? true : undefined}
                            onMouseDown={file.blocked ? undefined : (e) => handleMouseDown(e, file.id, false)}
                            onMouseEnter={file.blocked ? undefined : (e) => handleMouseEnter(e, file.id)}
                            className={cn(
                                "border-border-soft flex items-center gap-2.5 border-b px-3.5 py-2 text-[13px] last:border-b-0",
                                file.blocked ? "opacity-55" : "cursor-default",
                                selected ? "bg-brand-wash" : !file.blocked && "hover:bg-raised",
                                index === activeIndex && "group-focus:outline-brand group-focus:outline-2 group-focus:-outline-offset-2",
                            )}
                        >
                            <span
                                aria-hidden
                                onMouseDown={
                                    file.blocked
                                        ? undefined
                                        : (e) => {
                                              e.stopPropagation();
                                              handleMouseDown(e, file.id, true);
                                          }
                                }
                                className="-my-2 -ml-3.5 flex shrink-0 self-stretch py-2 pl-3.5"
                            >
                                <span
                                    className={cn(
                                        "flex size-4 items-center justify-center self-center rounded-[4px] border",
                                        selected
                                            ? "bg-primary border-primary text-primary-foreground"
                                            : "border-input bg-card",
                                    )}
                                >
                                    {selected && <CheckIcon className="size-3.5" />}
                                </span>
                            </span>
                            <span className="min-w-0 flex-1 truncate" title={`${file.folder ?? ""}${file.name}`}>
                                {file.folder && <span className="text-subtle-foreground">{file.folder}</span>}
                                {file.name}
                            </span>
                            <span className="text-subtle-foreground shrink-0 text-xs">
                                {file.blocked ??
                                    [file.note, file.size === undefined ? null : formatSize(file.size)]
                                        .filter(Boolean)
                                        .join(" · ")}
                            </span>
                        </li>
                    );
                })}
            </ul>
            <p className="border-border-soft text-subtle-foreground hidden flex-wrap gap-x-3 gap-y-1 border-t px-3.5 py-2 text-xs sm:flex">
                <span><Key>Ctrl</Key>/<Key>⌘</Key> click to toggle</span>
                <span><Key>Shift</Key> click or drag for a range</span>
                <span><Key>↑</Key> <Key>↓</Key> <Key>Space</Key> by keyboard</span>
                <span><Key>Ctrl</Key>/<Key>⌘</Key> <Key>A</Key> all</span>
                <span><Key>Esc</Key> none</span>
            </p>
        </div>
    );
}
