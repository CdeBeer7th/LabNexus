import { FileWarning } from "lucide-react";

import { cn } from "@/lib/utils";
import type { HandEditedProvenance } from "@/utils/plate-provenance";

/**
 * Labels a plate-reader file whose export was edited by hand.
 *
 * `compact` renders a small badge for lists and headers; the default renders
 * the full explanation, including which sheet was changed and where the
 * readings were recovered from.
 */
export function HandEditedNotice({
    provenance,
    compact = false,
    className,
}: {
    provenance: HandEditedProvenance;
    compact?: boolean;
    className?: string;
}) {
    const edited = provenance.edited_sheets.join(", ") || "a results sheet";
    const recovered = provenance.data_recovered_from.join(", ") || "the raw-data sheet";
    if (compact) {
        return (
            <span
                className={cn(
                    "ring-state bg-warning-wash text-warning inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-xs font-semibold",
                    className,
                )}
                title={`Hand-edited source: ${edited} was changed after export. Readings recovered from ${recovered}.`}
            >
                <FileWarning className="size-3.5" />
                Hand-edited source
            </span>
        );
    }
    return (
        <div
            role="note"
            className={cn("bg-warning-wash text-warning flex gap-2 rounded-lg px-3 py-2.5 text-xs", className)}
        >
            <FileWarning className="mt-0.5 size-4 shrink-0" />
            <div className="flex flex-col gap-1">
                <p className="font-semibold">Hand-edited source: provenance chain broken</p>
                <p>
                    This file is not the export the instrument wrote: <strong>{edited}</strong> was changed by hand
                    {provenance.missing_sheets.length > 0 ? ` and ${provenance.missing_sheets.join(", ")} removed` : ""}.
                    The readings were recovered from <strong>{recovered}</strong>, but anything that existed only in the
                    edited sheet is lost and nothing records who changed what. Upload the original export if it still
                    exists.
                </p>
            </div>
        </div>
    );
}
