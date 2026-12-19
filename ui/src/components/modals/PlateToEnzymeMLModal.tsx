// src/components/modals/PlateToEnzymeMLModal.tsx
// Server-side plate-reader → EnzymeML v2 conversion, backed by
// POST /api/files/spectrometer/{id}/enzymeml (labnexus_server/plate_bridge).
//
// Unlike SpectrometerLinkModal (which builds measurements client-side from
// selected wells), this runs the audited server mapper over the whole plate:
// one measurement per well, every readable point accounted for, and an
// explicit list of what the instrument could not supply. Two steps:
//
//  1. Inspect — map without the document to learn the observables and the
//     curation gaps.
//  2. Convert — bind observables to species, optionally calibrate optical
//     signal to concentration, then add the wells to the open document or
//     save them as a new one.
//
// The endpoint never writes; the merge goes through `setOmexData`, so it is
// diffed, saved, broadcast and undoable like any other edit.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
    CircleCheck,
    CircleX,
    FilePlus2,
    FileSpreadsheet,
    Info,
    ListPlus,
    ScanSearch,
    TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";

import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogFooterNote,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { HandEditedNotice } from "@/components/common/HandEditedNotice";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useOmexData, useOmexShell } from "@/contexts/OmexContext";
import { useWorkspaces } from "@/contexts/WorkspacesContext";
import { apiFetch } from "@/utils/api-fetch";
import {
    CONCENTRATION_UNITS,
    VOLUME_UNITS,
    mapSpectrometerToEnzymeML,
    type ConcentrationUnit,
    type MapRequest,
    type MapResponse,
    type ObservableBinding,
    type VolumeUnit,
} from "@/utils/kinetics-api";
import { mergeMappedMeasurements } from "@/utils/plate-enzymeml-merge";
import { NONE, cn } from "@/lib/utils";
import { handEditedProvenance } from "@/utils/plate-provenance";

interface FileOption {
    id: string;
    file_name?: string;
}

interface PlateToEnzymeMLModalProps {
    isOpen: boolean;
    modalid?: string;
    closeModal: () => void;
    /** Spectrometer files in the active workspace. */
    fileOptions: FileOption[];
}

type AnyRecord = Record<string, any>;

interface BindingDraft {
    speciesId: string; // "" keeps the synthesised placeholder
    slope: string;
    intercept: string;
    unit: ConcentrationUnit;
}

const PLACEHOLDER = "";

function stem(name: string | undefined): string {
    return (name ?? "").replace(/\.[^.]+$/, "");
}

function AuditList({ title, items, tone }: { title: string; items: string[]; tone: "warning" | "muted" | "danger" }) {
    if (items.length === 0) return null;
    const Icon = tone === "warning" ? TriangleAlert : tone === "danger" ? CircleX : Info;
    return (
        <section className="flex flex-col gap-1.5">
            <h3 className="text-[13px] font-semibold">
                {title} <span className="text-subtle-foreground font-normal">({items.length})</span>
            </h3>
            <ul
                className={cn(
                    "flex flex-col gap-1.5 rounded-lg px-3 py-2.5 text-xs",
                    tone === "warning" && "bg-warning-wash ring-state",
                    tone === "danger" && "bg-danger-wash ring-state",
                    tone === "muted" && "bg-raised border",
                )}
            >
                {items.map((item) => (
                    <li key={item} className="flex items-start gap-2">
                        <Icon
                            className={cn(
                                "mt-0.5 size-3.5 shrink-0",
                                tone === "warning" && "text-warning",
                                tone === "danger" && "text-danger",
                                tone === "muted" && "text-subtle-foreground",
                            )}
                        />
                        <span>{item}</span>
                    </li>
                ))}
            </ul>
        </section>
    );
}

export default function PlateToEnzymeMLModal({
    isOpen,
    modalid = "plate-to-enzymeml-modal",
    closeModal,
    fileOptions,
}: PlateToEnzymeMLModalProps) {
    const { selectedOmexId, sourceVersion } = useOmexShell();
    const { omexData, setOmexData, accessLevel } = useOmexData();
    const { active_workspace, setRefresh } = useWorkspaces();

    const [specId, setSpecId] = useState<string>(fileOptions[0]?.id ?? "");
    const [inspection, setInspection] = useState<MapResponse | null>(null);
    const [converted, setConverted] = useState<MapResponse | null>(null);
    const [bindings, setBindings] = useState<Record<string, BindingDraft>>({});
    const [wellVolume, setWellVolume] = useState("");
    const [wellVolumeUnit, setWellVolumeUnit] = useState<VolumeUnit>("ul");
    const [namePrefix, setNamePrefix] = useState("");
    const [busy, setBusy] = useState<"inspect" | "convert" | "merge" | "save" | null>(null);
    const [error, setError] = useState<string | null>(null);

    const specFile = fileOptions.find((f) => f.id === specId);
    const doc = (omexData ?? {}) as AnyRecord;
    const canMerge = sourceVersion === "v2" && !!selectedOmexId && accessLevel !== "view";

    // Any change to inputs invalidates a previous conversion.
    useEffect(() => {
        setConverted(null);
    }, [bindings, wellVolume, wellVolumeUnit]);

    useEffect(() => {
        setInspection(null);
        setConverted(null);
        setBindings({});
        setError(null);
        setNamePrefix(stem(specFile?.file_name));
    }, [specId]); // eslint-disable-line react-hooks/exhaustive-deps

    const speciesOptions = useMemo(() => {
        const out: { id: string; label: string }[] = [];
        for (const [kind, list] of [
            ["small molecule", doc.small_molecules],
            ["protein", doc.proteins],
            ["complex", doc.complexes],
        ] as const) {
            for (const s of (Array.isArray(list) ? list : []) as AnyRecord[]) {
                if (s?.id) out.push({ id: s.id, label: `${s.name || s.id} · ${kind}` });
            }
        }
        return out;
    }, [doc.small_molecules, doc.proteins, doc.complexes]);

    const buildRequest = useCallback(
        (includeDocument: boolean): MapRequest | string => {
            const out: ObservableBinding[] = [];
            for (const observable of inspection?.species ?? []) {
                const b = bindings[observable];
                if (!b) continue;
                const slopeText = b.slope.trim();
                if (!b.speciesId && !slopeText) continue;
                const species_id = b.speciesId || observable;
                if (slopeText) {
                    const slope = Number(slopeText);
                    const intercept = b.intercept.trim() ? Number(b.intercept) : 0;
                    if (!Number.isFinite(slope) || slope === 0) return `Calibration slope for ${observable} must be a non-zero number.`;
                    if (!Number.isFinite(intercept)) return `Calibration intercept for ${observable} must be a number.`;
                    out.push({ observable, species_id, slope, intercept, concentration_unit: b.unit });
                } else {
                    out.push({ observable, species_id });
                }
            }
            let well_volume: number | null = null;
            if (wellVolume.trim()) {
                well_volume = Number(wellVolume);
                if (!Number.isFinite(well_volume) || well_volume <= 0) return "Well volume must be a positive number.";
            }
            return {
                bindings: out,
                well_volume,
                well_volume_unit: wellVolumeUnit,
                document_name: namePrefix.trim() || stem(specFile?.file_name) || null,
                include_document: includeDocument,
            };
        },
        [inspection, bindings, wellVolume, wellVolumeUnit, namePrefix, specFile],
    );

    const inspect = useCallback(async () => {
        if (!specId) return;
        setBusy("inspect");
        setError(null);
        setConverted(null);
        try {
            const res = await mapSpectrometerToEnzymeML(specId, { include_document: false });
            setInspection(res);
            setBindings(
                Object.fromEntries(
                    res.species.map((o) => [o, { speciesId: PLACEHOLDER, slope: "", intercept: "", unit: "umol / l" as ConcentrationUnit }]),
                ),
            );
        } catch (err) {
            setInspection(null);
            setError(err instanceof Error ? err.message : "Could not read this plate file.");
        } finally {
            setBusy(null);
        }
    }, [specId]);

    const convert = useCallback(async () => {
        const request = buildRequest(true);
        if (typeof request === "string") {
            setError(request);
            return;
        }
        setBusy("convert");
        setError(null);
        try {
            setConverted(await mapSpectrometerToEnzymeML(specId, request));
        } catch (err) {
            setConverted(null);
            setError(err instanceof Error ? err.message : "Conversion failed.");
        } finally {
            setBusy(null);
        }
    }, [buildRequest, specId]);

    const mergeIntoDocument = useCallback(() => {
        if (!converted?.document) return;
        setBusy("merge");
        let summary: ReturnType<typeof mergeMappedMeasurements> | null = null;
        setOmexData((prev: unknown) => {
            summary = mergeMappedMeasurements((prev ?? {}) as AnyRecord, converted.document!, { namePrefix });
            return summary.document as never;
        });
        setBusy(null);
        const s = summary as ReturnType<typeof mergeMappedMeasurements> | null;
        if (s) {
            const extras = [
                s.speciesAdded.length ? `${s.speciesAdded.length} new species (${s.speciesAdded.join(", ")})` : null,
                s.vesselAdded ? "a plate vessel" : null,
            ].filter(Boolean);
            toast.success(`Added ${s.measurementsAdded} measurement${s.measurementsAdded === 1 ? "" : "s"}.`, {
                description: extras.length ? `Also added ${extras.join(" and ")}.` : undefined,
            });
        }
        closeModal();
    }, [converted, namePrefix, setOmexData, closeModal]);

    const saveAsNewDocument = useCallback(async () => {
        if (!converted?.document || !active_workspace) return;
        setBusy("save");
        try {
            const filename = `${(namePrefix.trim() || stem(specFile?.file_name) || "plate").replaceAll(" ", "_")}.json`;
            const response = await apiFetch(
                `/api/files/upload/enzymeml-json2?workspace_id=${encodeURIComponent(active_workspace)}&filename=${encodeURIComponent(filename)}`,
                {
                    method: "POST",
                    credentials: "same-origin",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(converted.document),
                },
            );
            if (!response.ok) {
                const body = await response.json().catch(() => null);
                throw new Error(typeof body?.detail === "string" ? body.detail : "Upload failed.");
            }
            setRefresh(true);
            toast.success(`Saved ${filename} as a new EnzymeML v2 document.`, {
                description: "Open it from the document picker. Species identities and the vessel still need curation.",
            });
            closeModal();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : "Could not save the document.");
        } finally {
            setBusy(null);
        }
    }, [converted, active_workspace, namePrefix, specFile, setRefresh, closeModal]);

    const updateBinding = (observable: string, patch: Partial<BindingDraft>) =>
        setBindings((prev) => ({ ...prev, [observable]: { ...prev[observable], ...patch } }));

    const audit = converted?.audit ?? inspection?.audit;
    const calibratedCount = Object.values(bindings).filter((b) => b.slope.trim()).length;

    return (
        <Dialog open={isOpen} onOpenChange={(open) => { if (!open && !busy) closeModal(); }}>
            <DialogContent size="lg" id={modalid}>
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <FileSpreadsheet className="size-4" />
                        Convert a plate file on the server
                    </DialogTitle>
                    <DialogDescription>
                        Maps a whole plate to EnzymeML v2: one measurement per well, with an audit of every point and
                        of what the instrument could not tell us. A plate reader records where and how much, never
                        what — bind each observable to a species, and calibrate optical signal if you want to fit it.
                    </DialogDescription>
                </DialogHeader>

                <DialogBody>
                    {fileOptions.length === 0 ? (
                        <p className="text-subtle-foreground text-sm">
                            No plate-reader files in this workspace yet. Upload one from Import → Plate reader.
                        </p>
                    ) : (
                        <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
                            <Field>
                                <FieldLabel htmlFor="plate-file">Plate-reader file</FieldLabel>
                                <Select value={specId} onValueChange={setSpecId} disabled={!!busy}>
                                    <SelectTrigger id="plate-file">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {fileOptions.map((f) => (
                                            <SelectItem key={f.id} value={f.id}>
                                                {f.file_name ?? f.id}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </Field>
                            <Button type="button" variant={inspection ? "outline" : "default"} onClick={inspect} disabled={!specId || !!busy}>
                                {busy === "inspect" ? <Spinner /> : <ScanSearch />}
                                {inspection ? "Inspect again" : "Inspect"}
                            </Button>
                        </div>
                    )}

                    {error && (
                        <div role="alert" className="bg-danger-wash ring-state text-danger flex items-start gap-2 rounded-lg px-3 py-2.5 text-[13px]">
                            <CircleX className="mt-0.5 size-4 shrink-0" />
                            <span>{error}</span>
                        </div>
                    )}

                    {inspection && (
                        <>
                            <p className="text-subtle-foreground text-xs">
                                {inspection.measurement_count} well{inspection.measurement_count === 1 ? "" : "s"} ·{" "}
                                {inspection.species.length} observable{inspection.species.length === 1 ? "" : "s"} ·{" "}
                                {inspection.audit.points_in} readings
                            </p>

                            <section className="flex flex-col gap-2">
                                <h3 className="text-[13px] font-semibold">Observables</h3>
                                {inspection.species.map((observable) => {
                                    const b = bindings[observable];
                                    if (!b) return null;
                                    return (
                                        <div key={observable} className="bg-raised flex flex-col gap-2.5 rounded-lg border px-3 py-3">
                                            <span className="font-data text-xs font-semibold">{observable}</span>
                                            <div className="grid gap-2 sm:grid-cols-2">
                                                <Field>
                                                    <FieldLabel htmlFor={`sp-${observable}`} className="text-xs">Species</FieldLabel>
                                                    <Select
                                                        value={b.speciesId || NONE}
                                                        onValueChange={(v) => updateBinding(observable, { speciesId: v === NONE ? PLACEHOLDER : v })}
                                                        disabled={!!busy}
                                                    >
                                                        <SelectTrigger id={`sp-${observable}`}>
                                                            <SelectValue />
                                                        </SelectTrigger>
                                                        <SelectContent>
                                                            <SelectItem value={NONE}>
                                                                Placeholder “{observable}” (identity not curated)
                                                            </SelectItem>
                                                            {speciesOptions.map((s) => (
                                                                <SelectItem key={s.id} value={s.id}>{s.label}</SelectItem>
                                                            ))}
                                                        </SelectContent>
                                                    </Select>
                                                </Field>
                                                <div className="grid grid-cols-[1fr_1fr_auto] gap-2">
                                                    <Field>
                                                        <FieldLabel htmlFor={`sl-${observable}`} className="text-xs">Slope</FieldLabel>
                                                        <Input
                                                            id={`sl-${observable}`}
                                                            inputMode="decimal"
                                                            placeholder="uncalibrated"
                                                            value={b.slope}
                                                            onChange={(e) => updateBinding(observable, { slope: e.target.value })}
                                                            disabled={!!busy}
                                                        />
                                                    </Field>
                                                    <Field>
                                                        <FieldLabel htmlFor={`ic-${observable}`} className="text-xs">Intercept</FieldLabel>
                                                        <Input
                                                            id={`ic-${observable}`}
                                                            inputMode="decimal"
                                                            placeholder="0"
                                                            value={b.intercept}
                                                            onChange={(e) => updateBinding(observable, { intercept: e.target.value })}
                                                            disabled={!!busy || !b.slope.trim()}
                                                        />
                                                    </Field>
                                                    <Field>
                                                        <FieldLabel htmlFor={`un-${observable}`} className="text-xs">Unit</FieldLabel>
                                                        <Select
                                                            value={b.unit}
                                                            onValueChange={(v) => updateBinding(observable, { unit: v as ConcentrationUnit })}
                                                            disabled={!!busy || !b.slope.trim()}
                                                        >
                                                            <SelectTrigger id={`un-${observable}`}>
                                                                <SelectValue />
                                                            </SelectTrigger>
                                                            <SelectContent>
                                                                {CONCENTRATION_UNITS.map((u) => (
                                                                    <SelectItem key={u} value={u}>{u}</SelectItem>
                                                                ))}
                                                            </SelectContent>
                                                        </Select>
                                                    </Field>
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })}
                                <FieldDescription>
                                    Calibration: signal = slope × concentration + intercept, from a standard curve on your
                                    own plates (the path length depends on fill volume and is not in the export). Without
                                    one the series stays optical and the kinetic fit will skip it.
                                </FieldDescription>
                            </section>

                            <div className="grid gap-3 sm:grid-cols-2">
                                <Field>
                                    <FieldLabel htmlFor="well-volume">Well volume</FieldLabel>
                                    <div className="flex gap-2">
                                        <Input
                                            id="well-volume"
                                            inputMode="decimal"
                                            placeholder="unknown"
                                            value={wellVolume}
                                            onChange={(e) => setWellVolume(e.target.value)}
                                            disabled={!!busy}
                                            className="min-w-0 flex-1"
                                        />
                                        <Select
                                            value={wellVolumeUnit}
                                            onValueChange={(v) => setWellVolumeUnit(v as VolumeUnit)}
                                            disabled={!!busy}
                                        >
                                            <SelectTrigger aria-label="Well volume unit" className="shrink-0">
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                {VOLUME_UNITS.map((u) => (
                                                    <SelectItem key={u} value={u}>{u}</SelectItem>
                                                ))}
                                            </SelectContent>
                                        </Select>
                                    </div>
                                    <FieldDescription>Only used when a new vessel is created.</FieldDescription>
                                </Field>
                                <Field>
                                    <FieldLabel htmlFor="name-prefix">Name prefix / document name</FieldLabel>
                                    <Input
                                        id="name-prefix"
                                        value={namePrefix}
                                        onChange={(e) => setNamePrefix(e.target.value)}
                                        disabled={!!busy}
                                    />
                                    <FieldDescription>Prefixes well names when adding to this document.</FieldDescription>
                                </Field>
                            </div>
                        </>
                    )}

                    {converted && (
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span
                                className={cn(
                                    "ring-state inline-flex h-6 items-center gap-1.5 rounded-md px-2 font-semibold",
                                    converted.audit.lossless ? "bg-success-wash text-success" : "bg-danger-wash text-danger",
                                )}
                            >
                                {converted.audit.lossless ? <CircleCheck className="size-3.5" /> : <CircleX className="size-3.5" />}
                                {converted.audit.lossless ? "Lossless" : "Points unaccounted for"}
                            </span>
                            {handEditedProvenance({ provenance: converted.audit.provenance }) && (
                                <HandEditedNotice
                                    compact
                                    provenance={handEditedProvenance({ provenance: converted.audit.provenance })!}
                                />
                            )}
                            {converted.schema.checked && (
                                <span
                                    className={cn(
                                        "ring-state inline-flex h-6 items-center gap-1.5 rounded-md px-2 font-semibold",
                                        converted.schema.valid ? "bg-success-wash text-success" : "bg-warning-wash text-warning",
                                    )}
                                >
                                    {converted.schema.valid ? "Schema valid" : `${converted.schema.errors.length} schema issue(s)`}
                                </span>
                            )}
                            <span className="text-subtle-foreground">
                                {converted.audit.points_out} of {converted.audit.points_in} readings mapped
                                {converted.audit.points_dropped ? `, ${converted.audit.points_dropped} null dropped` : ""} ·{" "}
                                {converted.measurement_count} measurements · {calibratedCount} calibrated
                            </span>
                        </div>
                    )}

                    {converted && converted.schema.errors.length > 0 && (
                        <AuditList
                            title="Schema issues"
                            tone="danger"
                            items={converted.schema.errors.map((e) => `/${e.path.join("/")}: ${e.message}`)}
                        />
                    )}

                    {audit && handEditedProvenance({ provenance: audit.provenance }) && (
                        <HandEditedNotice provenance={handEditedProvenance({ provenance: audit.provenance })!} />
                    )}

                    {audit && (
                        <>
                            <AuditList title="Needs curation" tone="warning" items={audit.requires_curation} />
                            <AuditList title="Not mapped" tone="danger" items={audit.refusals} />
                            <AuditList title="Notes" tone="muted" items={audit.notes} />
                        </>
                    )}
                </DialogBody>

                <DialogFooter>
                    <DialogFooterNote tone="muted">
                        {converted && !canMerge
                            ? sourceVersion === "v1"
                                ? "The open document is v1 — save as a new v2 document instead."
                                : "Open an editable v2 document to add these wells to it."
                            : null}
                    </DialogFooterNote>
                    <Button type="button" variant="outline" onClick={closeModal} disabled={!!busy}>
                        Close
                    </Button>
                    {inspection && !converted && (
                        <Button type="button" onClick={convert} disabled={!!busy}>
                            {busy === "convert" ? <Spinner /> : <ScanSearch />}
                            Convert
                        </Button>
                    )}
                    {converted && (
                        <>
                            <Button type="button" variant="outline" onClick={saveAsNewDocument} disabled={!!busy || !active_workspace}>
                                {busy === "save" ? <Spinner /> : <FilePlus2 />}
                                Save as new document
                            </Button>
                            {canMerge && (
                                <Button type="button" onClick={mergeIntoDocument} disabled={!!busy}>
                                    <ListPlus />
                                    Add {converted.measurement_count} to this document
                                </Button>
                            )}
                        </>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
