// src/components/modals/spectrometer-shared.tsx
// Shared UI components for the plate-reader → EnzymeML modals
// (PlateImportModal, SpectrometerCreateModal): the plate-map grid, the
// wavelength selector, the file picker, the loading row, and the "existing
// links" audit list. Non-component logic (hooks, helpers, types) lives in
// ./spectrometer-data.ts.

import React, { useState } from "react";
import type { MouseEvent } from "react";
import { Loader2, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Field, FieldLabel, FieldDescription } from "@/components/ui/field";
import type { WavelengthGroup } from "@/utils/spectrometer-adapt";
import { numToRowLetter, type FileOption, type SpectrometerLink } from "./spectrometer-data";

// ── Plate map grid ───────────────────────────────────────────────────────────

interface PlateMapProps {
    wellSet: Set<string>;
    maxRow: number;
    maxCol: number;
    selected: Set<string>;
    onToggle: (loc: string) => void;
    onSelectAll: () => void;
    onClear: () => void;
    disabled?: boolean;
    disabledHint?: string;
}

export const PlateMap: React.FC<PlateMapProps> = ({
    wellSet,
    maxRow,
    maxCol,
    selected,
    onToggle,
    onSelectAll,
    onClear,
    disabled = false,
    disabledHint,
}) => {
    const [isDragging, setIsDragging] = useState(false);

    const handleMouseDown = (e: MouseEvent<HTMLButtonElement>, loc: string) => {
        e.preventDefault();
        if (disabled || !wellSet.has(loc)) return;
        setIsDragging(true);
        onToggle(loc);
    };
    const handleMouseOver = (loc: string) => {
        if (!disabled && isDragging) onToggle(loc);
    };

    return (
        <Field>
            <FieldLabel>
                Wells{" "}
                <span className="text-muted-foreground font-normal">
                    ({selected.size} selected)
                </span>
            </FieldLabel>
            <div className="relative overflow-x-auto pb-1 rounded-md border bg-muted/20 p-3">
                <table
                    className={[
                        "border-collapse select-none mx-auto",
                        disabled ? "opacity-40 pointer-events-none" : "",
                    ].join(" ")}
                    onMouseUp={() => setIsDragging(false)}
                    onMouseLeave={() => setIsDragging(false)}
                >
                    <thead>
                        <tr>
                            <th className="w-5" />
                            {Array.from({ length: maxCol || 0 }, (_, i) => i + 1).map(
                                (c) => (
                                    <th
                                        key={c}
                                        className="w-8 text-center text-[10px] text-muted-foreground font-normal pb-1"
                                    >
                                        {c}
                                    </th>
                                ),
                            )}
                        </tr>
                    </thead>
                    <tbody>
                        {Array.from({ length: maxRow || 0 }, (_, i) =>
                            numToRowLetter(i + 1),
                        ).map((row) => (
                            <tr key={row}>
                                <td className="text-[10px] text-muted-foreground text-right pr-1.5 font-normal leading-none">
                                    {row}
                                </td>
                                {Array.from(
                                    { length: maxCol || 0 },
                                    (_, i) => i + 1,
                                ).map((col) => {
                                    const loc = `${row}${col}`;
                                    const hasData = wellSet.has(loc);
                                    const isSel = selected.has(loc);
                                    return (
                                        <td key={col} className="p-[2px]">
                                            <button
                                                type="button"
                                                onMouseDown={(e) =>
                                                    handleMouseDown(e, loc)
                                                }
                                                onMouseOver={() => handleMouseOver(loc)}
                                                aria-label={loc}
                                                aria-pressed={isSel}
                                                title={
                                                    hasData
                                                        ? `Click or drag to ${isSel ? "deselect" : "select"} ${loc}`
                                                        : undefined
                                                }
                                                className={[
                                                    "w-7 h-7 rounded border text-[9px] font-bold transition-all duration-150 leading-none flex items-center justify-center",
                                                    !hasData
                                                        ? "bg-muted/20 border-border/25 text-transparent cursor-default"
                                                        : isSel
                                                          ? "bg-primary/15 border-primary/40 text-primary cursor-pointer hover:bg-destructive/15 hover:border-destructive/30 hover:text-destructive"
                                                          : "bg-background border-border/60 text-foreground/70 cursor-pointer hover:bg-primary/15 hover:border-primary/40 hover:text-primary",
                                                ].join(" ")}
                                            >
                                                {hasData ? (
                                                    <span className="font-mono text-[8px]">
                                                        {loc}
                                                    </span>
                                                ) : null}
                                            </button>
                                        </td>
                                    );
                                })}
                            </tr>
                        ))}
                    </tbody>
                </table>
                {disabled && disabledHint && (
                    <div className="absolute inset-0 flex items-center justify-center rounded-md bg-background/40">
                        <p className="text-xs text-muted-foreground text-center max-w-[16rem] px-4">
                            {disabledHint}
                        </p>
                    </div>
                )}
            </div>
            <div className="flex items-center justify-between">
                <FieldDescription>
                    Click or drag across wells containing data (outlined) to select
                    them.
                </FieldDescription>
                <div className="flex gap-2 shrink-0">
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={onSelectAll}
                        disabled={disabled || wellSet.size === 0}
                    >
                        Select all
                    </Button>
                    <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={onClear}
                        disabled={disabled || selected.size === 0}
                    >
                        Clear
                    </Button>
                </div>
            </div>
        </Field>
    );
};

// ── Wavelength selector (only rendered when a file has >1 detector wavelength) ─

export function WavelengthSelector({
    groups,
    value,
    onChange,
}: {
    groups: WavelengthGroup[];
    value: string;
    onChange: (v: string) => void;
}) {
    if (groups.length <= 1) return null;
    return (
        <Field>
            <FieldLabel htmlFor="sp-wavelength">Wavelength</FieldLabel>
            <Select value={value} onValueChange={onChange}>
                <SelectTrigger id="sp-wavelength">
                    <SelectValue placeholder="Select a wavelength…" />
                </SelectTrigger>
                <SelectContent>
                    {groups.map((g) => (
                        <SelectItem key={g.index} value={String(g.index)}>
                            {g.label} ({g.group.series.length} wells)
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
            <FieldDescription>
                This file has multiple detector wavelengths — pick one to assign its
                wells.
            </FieldDescription>
        </Field>
    );
}

// The "select a plate-reader file" picker, shown only when neither a spec file
// id nor pre-fetched data was handed in (Canvas entry point).
export function FilePicker({
    fileOptions,
    value,
    onChange,
}: {
    fileOptions?: FileOption[];
    value: string;
    onChange: (v: string) => void;
}) {
    return (
        <Field>
            <FieldLabel htmlFor="sp-file">Plate-reader file</FieldLabel>
            <Select value={value} onValueChange={onChange}>
                <SelectTrigger id="sp-file">
                    <SelectValue placeholder="Select a file…" />
                </SelectTrigger>
                <SelectContent>
                    {(fileOptions ?? []).length === 0 ? (
                        <SelectItem value="__none" disabled>
                            No plate-reader files in this workspace
                        </SelectItem>
                    ) : (
                        (fileOptions ?? []).map((f) => (
                            <SelectItem key={f.id} value={f.id}>
                                {f.file_name ?? f.id}
                            </SelectItem>
                        ))
                    )}
                </SelectContent>
            </Select>
        </Field>
    );
}

// A small loading row reused by both modals while the plate file loads.
export function LoadingPlateRow() {
    return (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> Loading plate data…
        </p>
    );
}

// ── Existing-links audit list ────────────────────────────────────────────────

export function LinksAudit({
    links,
    loadingLinks,
    nameLink,
    onDelete,
    deletingId,
}: {
    links: SpectrometerLink[];
    loadingLinks: boolean;
    /** Name of what the link leads to: the document, or the data file. */
    nameLink: (link: SpectrometerLink) => string;
    onDelete: (id: string) => void;
    deletingId: string | null;
}) {
    if (loadingLinks) {
        return (
            <p className="text-xs text-muted-foreground text-center py-2">
                Loading links…
            </p>
        );
    }
    if (links.length === 0) return null;
    return (
        <>
            <Separator />
            <div className="space-y-2">
                <h4 className="text-sm font-medium">Existing links</h4>
                <ul className="space-y-2">
                    {links.map((lnk) => (
                        <li
                            key={lnk.id}
                            className="flex items-start justify-between gap-2 rounded-md border border-border/60 bg-muted/30 px-3 py-2"
                        >
                            <div className="min-w-0">
                                <p className="text-xs font-medium truncate">
                                    {nameLink(lnk)}
                                </p>
                                {lnk.label && (
                                    <p className="text-xs text-muted-foreground">
                                        {lnk.label}
                                    </p>
                                )}
                            </div>
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="shrink-0 h-7 text-destructive hover:text-destructive hover:bg-destructive/10"
                                onClick={() => onDelete(lnk.id)}
                                disabled={deletingId === lnk.id}
                            >
                                <Trash2 className="size-3.5" />
                            </Button>
                        </li>
                    ))}
                </ul>
            </div>
        </>
    );
}
