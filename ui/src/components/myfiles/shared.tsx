// Building blocks shared by the workspace list and the file lists inside it.
import { useEffect, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";

import { cn } from "@/lib/utils";
import { COLLAPSE_MS, timeValue, type Sort } from "./list-utils";

/**
 * Animated disclosure. The children stay mounted until the closing transition
 * is over. A transition rather than Radix's keyframes, because keyframes
 * replay whenever sorting moves an open row in the DOM.
 */
export function Collapse({
    open,
    id,
    className,
    children,
}: {
    open: boolean;
    id?: string;
    className?: string;
    children: ReactNode;
}) {
    const [mounted, setMounted] = useState(open);
    if (open && !mounted) setMounted(true);

    useEffect(() => {
        if (open) return;
        const timer = setTimeout(() => setMounted(false), COLLAPSE_MS);
        return () => clearTimeout(timer);
    }, [open]);

    return (
        <div
            id={id}
            inert={!open}
            className={cn(
                "grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
                open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
                className,
            )}
        >
            <div className="min-h-0 min-w-0 overflow-hidden">{mounted && children}</div>
        </div>
    );
}

export function SortHead<K extends string>({
    label,
    column,
    sort,
    onSort,
    className,
}: {
    label: string;
    column: K;
    sort: Sort<K>;
    onSort: (key: K) => void;
    className?: string;
}) {
    const active = sort?.key === column;
    const Icon = !active ? ArrowUpDown : sort.desc ? ArrowDown : ArrowUp;
    return (
        <div
            role="columnheader"
            aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"}
            className={cn("flex min-w-0", className)}
        >
            <button
                type="button"
                onClick={() => onSort(column)}
                className={cn(
                    "hover:text-foreground focus-visible:ring-ring/50 inline-flex items-center gap-1 rounded-xs whitespace-nowrap transition-colors outline-none focus-visible:ring-2",
                    active && "text-foreground",
                )}
            >
                {label}
                <Icon className={cn("size-3 transition-opacity", !active && "opacity-50")} />
            </button>
        </div>
    );
}

const dateFormat = (withYear: boolean) =>
    new Intl.DateTimeFormat(undefined, {
        day: "2-digit",
        month: "short",
        ...(withYear ? { year: "numeric" } : { hour: "2-digit", minute: "2-digit" }),
    });
const THIS_YEAR = dateFormat(false);
const OTHER_YEAR = dateFormat(true);

/** Day and time this year, day and year before that; the full date on hover. */
export function DateCell({ value, className }: { value?: string; className?: string }) {
    const time = timeValue(value);
    const date = time === undefined ? null : new Date(time);
    return (
        <span
            role="cell"
            title={date?.toLocaleString()}
            className={cn("font-data text-subtle-foreground text-xs whitespace-nowrap", className)}
        >
            {date
                ? (date.getFullYear() === new Date().getFullYear() ? THIS_YEAR : OTHER_YEAR).format(date)
                : "—"}
        </span>
    );
}
