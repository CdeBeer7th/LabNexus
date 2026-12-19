// src/components/opentrons/ProtocolPlate.tsx
// Final contents of one piece of destination labware, as a plate map.
// Shade = volume of the chosen liquid (or of everything) relative to the
// fullest well; the exact composition of the pointed-at well is written out.

import { useMemo, useState } from "react";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { NONE, cn } from "@/lib/utils";
import { sourceLabel, type ProtocolPlate as Plate, type ProtocolSource } from "@/utils/opentrons-api";

const WELL = /^([A-Z]+)(\d+)$/;
const ALL = NONE;

const rowIndex = (letters: string) =>
    [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
const rowLabel = (index: number): string =>
    index > 26 ? rowLabel(Math.floor((index - 1) / 26)) + rowLabel(((index - 1) % 26) + 1) : String.fromCharCode(64 + index);

/** Standard plate formats, so a half-used plate still looks like a plate. */
const FORMATS: [rows: number, cols: number][] = [
    [1, 1],
    [1, 12],
    [2, 3],
    [3, 4],
    [4, 6],
    [6, 8],
    [8, 12],
    [16, 24],
];

const volume = (v: number) => `${Number(v.toFixed(2))} µL`;

export function ProtocolPlate({ plate, sources, title }: { plate: Plate; sources: ProtocolSource[]; title: string }) {
    const [shown, setShown] = useState(ALL);
    const [active, setActive] = useState<string | null>(null);

    const names = useMemo(() => new Map(sources.map((s) => [s.key, sourceLabel(s)])), [sources]);
    const present = useMemo(() => {
        const keys = new Set(Object.values(plate.wells).flatMap((w) => Object.keys(w.contents)));
        return sources.filter((s) => keys.has(s.key));
    }, [plate, sources]);

    const amount = (well: string): number => {
        const state = plate.wells[well];
        if (!state) return 0;
        return shown === ALL ? state.volume : (state.contents[shown] ?? 0);
    };
    const wells = Object.keys(plate.wells);
    const max = Math.max(...wells.map(amount), 0);

    const [rows, cols] = useMemo(() => {
        let r = 1;
        let c = 1;
        for (const well of Object.keys(plate.wells)) {
            const m = WELL.exec(well);
            if (!m) continue;
            r = Math.max(r, rowIndex(m[1]));
            c = Math.max(c, Number(m[2]));
        }
        return FORMATS.find(([fr, fc]) => fr >= r && fc >= c) ?? [r, c];
    }, [plate]);

    const state = active ? plate.wells[active] : undefined;
    const dense = cols > 12;

    return (
        <div className="bg-raised flex flex-col gap-3 rounded-lg border p-3.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="min-w-0 flex-1 truncate text-[13px] font-semibold" title={title}>
                    {title}
                </span>
                <span className="text-subtle-foreground text-xs">
                    {wells.length} well{wells.length === 1 ? "" : "s"} filled
                </span>
                {present.length > 1 && (
                    <Select value={shown} onValueChange={setShown}>
                        <SelectTrigger aria-label="Shade wells by" className="max-w-56 min-w-0">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value={ALL}>Total volume</SelectItem>
                            {present.map((s) => (
                                <SelectItem key={s.key} value={s.key}>
                                    {sourceLabel(s)}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                )}
            </div>

            <div className="overflow-x-auto" onPointerLeave={() => setActive(null)}>
                <div
                    className={cn("grid w-fit", dense ? "gap-px" : "gap-1")}
                    style={{ gridTemplateColumns: `1.25rem repeat(${cols}, ${dense ? "1rem" : "1.75rem"})` }}
                >
                    <span />
                    {Array.from({ length: cols }, (_, c) => (
                        <span key={c} className="font-data text-subtle-foreground text-center text-[10px]">
                            {c + 1}
                        </span>
                    ))}
                    {Array.from({ length: rows }, (_, r) => {
                        const letter = rowLabel(r + 1);
                        return [
                            <span key={letter} className="font-data text-subtle-foreground self-center text-[10px]">
                                {letter}
                            </span>,
                            ...Array.from({ length: cols }, (_, c) => {
                                const well = `${letter}${c + 1}`;
                                const filled = well in plate.wells;
                                const share = max > 0 ? amount(well) / max : 0;
                                return (
                                    <button
                                        key={well}
                                        type="button"
                                        disabled={!filled}
                                        onPointerEnter={() => filled && setActive(well)}
                                        onFocus={() => setActive(well)}
                                        onClick={() => setActive(well)}
                                        aria-label={filled ? `${well}, ${volume(amount(well))}` : `${well}, empty`}
                                        className={cn(
                                            "aspect-square rounded-full border transition-shadow",
                                            !filled && "border-foreground/15",
                                            active === well && "ring-brand ring-2",
                                        )}
                                        style={
                                            share > 0
                                                ? { background: `color-mix(in oklab, var(--brand) ${15 + share * 80}%, var(--card))` }
                                                : undefined
                                        }
                                    />
                                );
                            }),
                        ];
                    })}
                </div>
            </div>

            <p className="min-h-5 text-xs" aria-live="polite">
                {active && state ? (
                    <>
                        <span className="font-data font-semibold">{active}</span>{" "}
                        <span className="text-muted-foreground">
                            {volume(state.volume)}:{" "}
                            {Object.entries(state.contents)
                                .map(([key, v]) => `${volume(v)} ${names.get(key) ?? key}`)
                                .join(" + ")}
                        </span>
                    </>
                ) : (
                    <span className="text-subtle-foreground">
                        Strongest colour = {volume(max)}. Point at a well for its composition.
                    </span>
                )}
            </p>
        </div>
    );
}
