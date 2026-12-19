// src/components/modals/PlateImportWells.tsx
// The "Choose wells" half of PlateImportModal: assign wells to species in the
// browser, for v1 and v2 documents. A bin is one (file, species, wavelength)
// triple; several can be staged and added in one go, and the bins of one file
// copied to the other selected files.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CopyCheck, FlaskConical, Link, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { LoadError } from "@/components/common/LoadError";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogBody, DialogFooter, DialogFooterNote } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { UnifiedPlateReaderOutput } from "@/types/spectrometer";
import { apiFetch } from "@/utils/api-fetch";
import {
    binId,
    copyBins,
    isV2Doc,
    linkBins,
    setBinWells,
    type LinkWellsOptions,
    type LinkWellsResult,
    type PlateDoc,
    type PlateWells,
    type WellBin,
} from "@/utils/plate-import";
import { absorbanceGroups, groupWellData, wavelengthToken } from "@/utils/spectrometer-adapt";
import type { SpeciesKind } from "@/utils/spectrometer-link";
import type { PlatePanelProps } from "./PlateImportModal";
import { plateSize } from "./spectrometer-data";
import { LoadingPlateRow, PlateMap, WavelengthSelector } from "./spectrometer-shared";

const LOADS_AT_ONCE = 3;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function speciesOf(doc: PlateDoc, kind: SpeciesKind): { id: string; name: string }[] {
    const collection = kind === "protein" ? doc.proteins : isV2Doc(doc) ? doc.small_molecules : doc.reactants;
    if (!collection) return [];
    const entries = Array.isArray(collection)
        ? collection.map((s) => [s.id, s] as const)
        : Object.entries(collection);
    return entries.map(([id, s]) => ({ id, name: (s as { name?: string }).name || id }));
}

function measurementsOf(doc: PlateDoc): { id: string; name: string }[] {
    if (isV2Doc(doc)) return (doc.measurements ?? []).map((m) => ({ id: m.id, name: m.name || m.id }));
    return Object.entries(doc.measurements ?? {}).map(([id, m]) => ({ id, name: m.name || id }));
}

const BUILDS = [
    {
        value: "shared",
        title: "Shared measurement per well",
        text: "Every species/wavelength read in the same well is combined into one measurement. Wells that weren't measured for some species/wavelength still get a measurement, with those series left empty (no data).",
    },
    {
        value: "auto",
        title: "Separate measurement per species/wavelength",
        text: "Each bin you assigned becomes its own new measurement (one per well): species and wavelengths are kept apart.",
    },
    {
        value: "existing",
        title: "Add to an existing measurement",
        text: "Append the assigned wells into a measurement already in the document.",
    },
] as const;

export function PlateImportWells({
    active,
    files,
    labels,
    targetDoc,
    canEdit,
    busy,
    commit,
    onClose,
    children,
    after,
    preloaded,
}: PlatePanelProps & { preloaded?: UnifiedPlateReaderOutput }) {
    // ── plate data, loaded when first needed ──
    const [data, setData] = useState<Map<string, UnifiedPlateReaderOutput>>(
        () => new Map(preloaded ? [[files[0].id, preloaded]] : []),
    );
    const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
    const requests = useRef(new Map<string, Promise<UnifiedPlateReaderOutput | null>>());

    const load = useCallback((id: string): Promise<UnifiedPlateReaderOutput | null> => {
        const running = requests.current.get(id);
        if (running) return running;
        const request = (async () => {
            try {
                const response = await apiFetch(`/api/files/spectrometer/${id}`, { credentials: "same-origin" });
                if (!response.ok) throw new Error("Failed to load plate data");
                const plate = (await response.json()) as UnifiedPlateReaderOutput;
                setData((prev) => new Map(prev).set(id, plate));
                return plate;
            } catch {
                requests.current.delete(id); // so it can be tried again
                setFailed((prev) => new Set(prev).add(id));
                return null;
            }
        })();
        requests.current.set(id, request);
        return request;
    }, []);

    const plates = useMemo(() => {
        const out = new Map<string, PlateWells>();
        for (const file of files) {
            const plate = data.get(file.id);
            if (plate) out.set(file.id, { label: labels.get(file.id) ?? file.id, groups: absorbanceGroups(plate) });
        }
        return out;
    }, [files, labels, data]);

    // ── what the grid edits ──
    const [pickedFile, setPickedFile] = useState("");
    const fileId = files.some((f) => f.id === pickedFile) ? pickedFile : (files[0]?.id ?? "");
    const plate = plates.get(fileId);
    const [speciesType, setSpeciesType] = useState<SpeciesKind>("protein");
    const [pickedSpecies, setPickedSpecies] = useState("");
    const [pickedWavelength, setPickedWavelength] = useState<Record<string, string>>({});

    useEffect(() => {
        if (active && fileId && !data.has(fileId) && !failed.has(fileId)) void load(fileId);
    }, [active, fileId, data, failed, load]);

    const groups = plate?.groups ?? [];
    const wavelengthIdx = groups.length === 1 ? String(groups[0].index) : (pickedWavelength[fileId] ?? "");
    const group = groups.find((g) => String(g.index) === wavelengthIdx)?.group ?? null;
    const wellSet = useMemo(() => new Set(group ? groupWellData(group).wells : []), [group]);

    const speciesOptions = targetDoc ? speciesOf(targetDoc, speciesType) : [];
    const speciesId = speciesOptions.some((s) => s.id === pickedSpecies) ? pickedSpecies : "";
    const isV2Target = !!targetDoc && isV2Doc(targetDoc);

    // ── bins ──
    const [allBins, setBins] = useState<WellBin[]>([]);
    // Files can leave the selection and species the document after a bin was made.
    const bins = useMemo(
        () =>
            allBins.filter(
                (b) =>
                    files.some((f) => f.id === b.fileId) &&
                    !!targetDoc &&
                    speciesOf(targetDoc, b.speciesType).some((s) => s.id === b.speciesId),
            ),
        [allBins, files, targetDoc],
    );
    const several = files.length > 1;
    const activeKey = speciesId && wavelengthIdx ? binId(fileId, speciesId, wavelengthIdx) : "";
    const activeWells = new Set(bins.find((b) => b.id === activeKey)?.wells);
    const current = { fileId, speciesType, speciesId, wavelengthIdx };

    const setWells = (wells: string[]) => {
        if (activeKey) setBins((prev) => setBinWells(prev, current, wells));
    };
    const toggleWell = (loc: string) => {
        if (!activeKey || !wellSet.has(loc)) return;
        setBins((prev) => {
            const wells = prev.find((b) => b.id === activeKey)?.wells ?? [];
            return setBinWells(prev, current, wells.includes(loc) ? wells.filter((w) => w !== loc) : [...wells, loc]);
        });
    };
    const editBin = (bin: WellBin) => {
        setPickedFile(bin.fileId);
        setSpeciesType(bin.speciesType);
        setPickedSpecies(bin.speciesId);
        setPickedWavelength((prev) => ({ ...prev, [bin.fileId]: bin.wavelengthIdx }));
    };

    const [copying, setCopying] = useState(false);
    const copyToAll = async () => {
        setCopying(true);
        const queue = files.filter((f) => !data.has(f.id)).map((f) => f.id);
        const loaded = new Map<string, PlateWells>(plates);
        const unread: string[] = [];
        await Promise.all(
            Array.from({ length: LOADS_AT_ONCE }, async () => {
                for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
                    const output = await load(id);
                    const label = labels.get(id) ?? id;
                    if (output) loaded.set(id, { label, groups: absorbanceGroups(output) });
                    else unread.push(`${label} could not be read`);
                }
            }),
        );
        const copied = copyBins(bins, fileId, loaded, files.map((f) => f.id));
        setBins(copied.bins);
        setCopying(false);
        const skipped = [...unread, ...copied.skipped];
        if (skipped.length > 0) toast.warning("Not every well could be assigned.", { description: `${skipped.join("; ")}.` });
        else toast.success(`Same wells assigned in all ${files.length} files.`);
    };

    // ── how to build measurements ──
    const [pickedBuild, setBuild] = useState<LinkWellsOptions["build"] | null>(null);
    // Wells line up across wavelengths, so one combined measurement is the
    // usual wish when there are several; a single one has nothing to share.
    const build = pickedBuild ?? (groups.length > 1 ? "shared" : "auto");
    const [pickedMeasurement, setPickedMeasurement] = useState("");
    const measurements = targetDoc ? measurementsOf(targetDoc) : [];
    const existingMeasurementId = measurements.some((m) => m.id === pickedMeasurement) ? pickedMeasurement : "";
    const [namePrefix, setNamePrefix] = useState("Well");
    const [oneMeasurementPerWell, setOneMeasurementPerWell] = useState(true);
    const [nameByWavelength, setNameByWavelength] = useState(true);

    if (!active) return null;

    const speciesName = (bin: Pick<WellBin, "speciesType" | "speciesId">) =>
        (targetDoc && speciesOf(targetDoc, bin.speciesType).find((s) => s.id === bin.speciesId)?.name) || bin.speciesId;
    const wavelengthName = (bin: Pick<WellBin, "fileId" | "wavelengthIdx">) =>
        plates.get(bin.fileId)?.groups.find((g) => String(g.index) === bin.wavelengthIdx)?.label ?? bin.wavelengthIdx;

    const binFiles = new Set(bins.map((b) => b.fileId)).size;
    const totalWells = bins.reduce((n, b) => n + b.wells.length, 0);
    const prefixNeeded = build === "auto" && !nameByWavelength && binFiles < 2;
    const canLink =
        !!targetDoc &&
        canEdit &&
        totalWells > 0 &&
        (build !== "existing" || !!existingMeasurementId) &&
        (!prefixNeeded || namePrefix.trim().length > 0);

    const link = async () => {
        let outcome: LinkWellsResult | null = null;
        const ok = await commit({
            links: bins.map((bin) => ({
                spectrometer_file_id: bin.fileId,
                well_mapping: JSON.stringify({
                    wells: bin.wells,
                    speciesType: bin.speciesType,
                    speciesId: bin.speciesId,
                }),
                group_index: Number(bin.wavelengthIdx),
                label: `${speciesName(bin)} @ ${wavelengthName(bin)}`,
            })),
            apply: (doc) =>
                (outcome = linkBins(doc, bins, plates, {
                    build,
                    existingMeasurementId,
                    namePrefix,
                    oneMeasurementPerWell,
                    nameByWavelength,
                })),
        });
        const result = outcome as LinkWellsResult | null;
        if (!ok || !result) return;
        const species = new Set(bins.map((b) => b.speciesId)).size;
        toast.success(
            `Linked ${plural(result.wellsLinked, "well")} across ${species} species into ${
                result.measurementsCreated > 0
                    ? plural(result.measurementsCreated, "new measurement")
                    : "the selected measurement"
            }.`,
        );
        setBins([]);
    };

    const exampleToken = group ? wavelengthToken(group) : "";
    const examplePrefix = several ? `${labels.get(files[0].id)}_` : "";

    return (
        <>
            <DialogBody>
                {children}

                {targetDoc && (
                    <>
                        {several && (
                            <div className="flex flex-wrap items-end gap-2">
                                <Field className="min-w-48 flex-1">
                                    <FieldLabel htmlFor="sp-active-file">Plate shown</FieldLabel>
                                    <Select value={fileId} onValueChange={setPickedFile} disabled={busy || copying}>
                                        <SelectTrigger id="sp-active-file">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {files.map((f) => {
                                                const n = bins
                                                    .filter((b) => b.fileId === f.id)
                                                    .reduce((sum, b) => sum + b.wells.length, 0);
                                                return (
                                                    <SelectItem key={f.id} value={f.id}>
                                                        {f.file_name ?? f.id}
                                                        {n > 0 && ` (${plural(n, "well")})`}
                                                    </SelectItem>
                                                );
                                            })}
                                        </SelectContent>
                                    </Select>
                                </Field>
                                <Button
                                    type="button"
                                    variant="outline"
                                    disabled={busy || copying || !bins.some((b) => b.fileId === fileId)}
                                    onClick={() => void copyToAll()}
                                >
                                    {copying ? <Spinner /> : <CopyCheck />}
                                    Same wells in all {files.length} files
                                </Button>
                            </div>
                        )}

                        {failed.has(fileId) && !plate ? (
                            <LoadError
                                message="Could not load this plate-reader file."
                                onRetry={() =>
                                    setFailed((prev) => {
                                        const next = new Set(prev);
                                        next.delete(fileId);
                                        return next;
                                    })
                                }
                            />
                        ) : !plate ? (
                            <LoadingPlateRow />
                        ) : (
                            <>
                                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                                    <Field>
                                        <FieldLabel htmlFor="sp-species-type">Species type</FieldLabel>
                                        <Select
                                            value={speciesType}
                                            onValueChange={(v) => {
                                                setSpeciesType(v as SpeciesKind);
                                                setPickedSpecies("");
                                            }}
                                        >
                                            <SelectTrigger id="sp-species-type">
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                <SelectItem value="protein">Protein</SelectItem>
                                                <SelectItem value="reactant">
                                                    {isV2Target ? "Small Molecule" : "Reactant"}
                                                </SelectItem>
                                            </SelectContent>
                                        </Select>
                                    </Field>
                                    <Field>
                                        <FieldLabel htmlFor="sp-species">Species</FieldLabel>
                                        <Select value={speciesId} onValueChange={setPickedSpecies}>
                                            <SelectTrigger id="sp-species">
                                                <SelectValue placeholder="Select species…" />
                                            </SelectTrigger>
                                            <SelectContent>
                                                {speciesOptions.length === 0 ? (
                                                    <SelectItem value="__none" disabled>None defined</SelectItem>
                                                ) : (
                                                    speciesOptions.map((s) => (
                                                        <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                                                    ))
                                                )}
                                            </SelectContent>
                                        </Select>
                                    </Field>
                                    <WavelengthSelector
                                        groups={groups}
                                        value={wavelengthIdx}
                                        onChange={(v) => setPickedWavelength((prev) => ({ ...prev, [fileId]: v }))}
                                    />
                                </div>

                                {activeKey && (
                                    <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
                                        <FlaskConical className="size-3.5" />
                                        <span>
                                            Assigning wells to{" "}
                                            <span className="text-foreground font-medium">{speciesName(current)}</span> at{" "}
                                            <span className="text-foreground font-medium">{wavelengthName(current)}</span>
                                        </span>
                                    </p>
                                )}

                                <PlateMap
                                    wellSet={wellSet}
                                    {...plateSize(wellSet)}
                                    selected={activeWells}
                                    onToggle={toggleWell}
                                    onSelectAll={() => setWells([...wellSet])}
                                    onClear={() => setWells([])}
                                    disabled={!activeKey || busy}
                                    disabledHint={
                                        !speciesId
                                            ? "Choose a species above to start assigning its wells."
                                            : !wavelengthIdx
                                              ? "Choose a wavelength above to assign wells at that detector."
                                              : undefined
                                    }
                                />
                            </>
                        )}

                        <Separator />

                        <div className="flex flex-col gap-2">
                            <div className="flex items-center justify-between">
                                <FieldLabel>Assigned bins</FieldLabel>
                                {bins.length > 0 && (
                                    <span className="text-muted-foreground text-xs">
                                        {plural(totalWells, "well")}
                                        {several && ` in ${plural(binFiles, "file")}`}
                                    </span>
                                )}
                            </div>
                            {bins.length === 0 ? (
                                <p className="bg-muted/20 text-muted-foreground rounded-md border border-dashed px-3 py-6 text-center text-xs">
                                    No wells assigned yet. Pick a species and wavelength, then select wells on the plate.
                                </p>
                            ) : (
                                <ul className="flex flex-col gap-1.5">
                                    {bins.map((bin) => (
                                        <li
                                            key={bin.id}
                                            className={cn(
                                                "flex items-center gap-2 rounded-md border px-2.5 py-2 transition-colors",
                                                bin.id === activeKey
                                                    ? "border-primary/50 bg-primary/5 ring-primary/20 ring-1"
                                                    : "border-border/60 bg-muted/30 hover:bg-muted/50",
                                            )}
                                        >
                                            <button
                                                type="button"
                                                onClick={() => editBin(bin)}
                                                className="flex min-w-0 flex-1 flex-col items-start gap-1 text-left"
                                                title="Edit this bin"
                                            >
                                                <span className="max-w-full truncate text-xs font-medium">
                                                    {speciesName(bin)}
                                                </span>
                                                <span className="flex max-w-full items-center gap-1.5">
                                                    <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-normal">
                                                        {wavelengthName(bin)}
                                                    </Badge>
                                                    <span className="text-muted-foreground truncate text-[11px]">
                                                        {plural(bin.wells.length, "well")}
                                                        {several && ` · ${labels.get(bin.fileId)}`}
                                                    </span>
                                                </span>
                                            </button>
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="icon"
                                                className="text-destructive hover:text-destructive hover:bg-destructive/10 size-7 shrink-0"
                                                onClick={() => setBins((prev) => prev.filter((b) => b.id !== bin.id))}
                                                disabled={busy}
                                                title="Delete all wells for this bin"
                                                aria-label={`Delete ${speciesName(bin)} at ${wavelengthName(bin)}${several ? ` in ${labels.get(bin.fileId)}` : ""}`}
                                            >
                                                <Trash2 className="size-3.5" />
                                            </Button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>

                        <Separator />

                        <Field>
                            <FieldLabel>How to build measurements</FieldLabel>
                            <RadioGroup
                                value={build}
                                onValueChange={(v) => setBuild(v as LinkWellsOptions["build"])}
                                className="gap-3"
                            >
                                {BUILDS.map((option) => (
                                    <div key={option.value} className="flex items-start gap-2">
                                        <RadioGroupItem value={option.value} id={`sp-${option.value}`} className="mt-0.5" />
                                        <div className="flex flex-col gap-0.5">
                                            <Label htmlFor={`sp-${option.value}`} className="font-normal">{option.title}</Label>
                                            <span className="text-muted-foreground text-xs leading-snug">{option.text}</span>
                                        </div>
                                    </div>
                                ))}
                            </RadioGroup>

                            {build === "shared" && (
                                <div className="mt-2 flex flex-col gap-2">
                                    {binFiles < 2 && (
                                        <Input
                                            value={namePrefix}
                                            onChange={(e) => setNamePrefix(e.target.value)}
                                            aria-label="Measurement name prefix"
                                            placeholder="Measurement name prefix, e.g. Well"
                                        />
                                    )}
                                    <FieldDescription>
                                        One measurement per well, named &ldquo;
                                        {binFiles < 2 ? namePrefix.trim() || "Well" : labels.get(bins[0].fileId)} A1&rdquo;.
                                        Combine multiple wavelengths of the same species with care: a v2 measurement holds
                                        a single series per species.
                                    </FieldDescription>
                                </div>
                            )}

                            {build === "auto" && (
                                <div className="mt-2 flex flex-col gap-2">
                                    <div className="flex items-start gap-2">
                                        <Checkbox
                                            id="sp-name-wl"
                                            checked={nameByWavelength}
                                            onCheckedChange={(v) => setNameByWavelength(v === true)}
                                        />
                                        <Label htmlFor="sp-name-wl" className="text-sm leading-snug font-normal">
                                            Name by well + wavelength
                                            {exampleToken && ` (e.g. ${examplePrefix}A2_${exampleToken}_m1)`}
                                        </Label>
                                    </div>
                                    {prefixNeeded && (
                                        <Input
                                            value={namePrefix}
                                            onChange={(e) => setNamePrefix(e.target.value)}
                                            aria-label="Measurement name prefix"
                                            placeholder="Measurement name prefix, e.g. Well"
                                        />
                                    )}
                                    {isV2Target ? (
                                        <FieldDescription>
                                            This document has no replicate concept (v2): each selected well becomes its own
                                            measurement.
                                        </FieldDescription>
                                    ) : (
                                        <div className="flex items-start gap-2">
                                            <Checkbox
                                                id="sp-one-per-well"
                                                checked={oneMeasurementPerWell}
                                                onCheckedChange={(v) => setOneMeasurementPerWell(v === true)}
                                            />
                                            <Label htmlFor="sp-one-per-well" className="text-sm leading-snug font-normal">
                                                One measurement per well (unchecked: a bin&apos;s wells become replicates of
                                                one measurement)
                                            </Label>
                                        </div>
                                    )}
                                </div>
                            )}

                            {build === "existing" && (
                                <div className="mt-2">
                                    <Select value={existingMeasurementId} onValueChange={setPickedMeasurement}>
                                        <SelectTrigger aria-label="Measurement">
                                            <SelectValue placeholder="Select measurement…" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {measurements.length === 0 ? (
                                                <SelectItem value="__none" disabled>No measurements yet</SelectItem>
                                            ) : (
                                                measurements.map((m) => (
                                                    <SelectItem key={m.id} value={m.id}>{m.name} ({m.id})</SelectItem>
                                                ))
                                            )}
                                        </SelectContent>
                                    </Select>
                                    {isV2Target && (
                                        <FieldDescription className="text-destructive">
                                            A v2 measurement holds one series per species, so each bin may hold only one
                                            well here. Use one of the other options for more.
                                        </FieldDescription>
                                    )}
                                </div>
                            )}
                        </Field>
                    </>
                )}
                {after}
            </DialogBody>

            <DialogFooter>
                <DialogFooterNote tone="muted">
                    {!targetDoc
                        ? "Pick a document to assign wells to its species."
                        : !canEdit
                          ? "You can view this document but not change it."
                          : null}
                </DialogFooterNote>
                <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
                    Close
                </Button>
                <Button type="button" onClick={() => void link()} disabled={!canLink || busy || copying}>
                    {busy ? <Spinner /> : <Link />}
                    Link {totalWells > 0 ? plural(totalWells, "well") : "wells"}
                </Button>
            </DialogFooter>
        </>
    );
}
