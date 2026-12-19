// src/components/modals/PlateImportWhole.tsx
// The "Whole plates" half of PlateImportModal: the audited server mapper
// (labnexus_server/plate_bridge) over every well of every selected file. One
// measurement per well, every readable point accounted for, and a list of what
// the instrument could not supply. Species, calibration and well volume are set
// once for all files; a file can have its own where it needs to.

import { useEffect, useMemo, useState } from "react";
import { CircleCheck, CircleX, FilePlus2, Info, ListPlus, ScanSearch, TriangleAlert } from "lucide-react";
import { toast } from "sonner";

import { HandEditedNotice } from "@/components/common/HandEditedNotice";
import { Button } from "@/components/ui/button";
import { DialogBody, DialogFooter, DialogFooterNote } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useWorkspaces } from "@/contexts/WorkspacesContext";
import { NONE, cn } from "@/lib/utils";
import { apiFetch } from "@/utils/api-fetch";
import {
    CONCENTRATION_UNITS,
    VOLUME_UNITS,
    linkSpectrometerFiles,
    mapSpectrometerFiles,
    type ConcentrationUnit,
    type FileMapping,
    type MapRequest,
    type MapResponse,
    type VolumeUnit,
} from "@/utils/kinetics-api";
import {
    bindingFor,
    buildMapRequest,
    combineRemarks,
    documentFromPlates,
    isV2Doc,
    mergePlates,
    type BindingDraft,
    type MappedPlate,
    type PlateDoc,
    type PlateSettings,
    type PlatesMerge,
} from "@/utils/plate-import";
import { handEditedProvenance } from "@/utils/plate-provenance";
import type { PlatePanelProps } from "./PlateImportModal";

const EVERY_FILE = "__all";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

interface Props extends PlatePanelProps {
    inspections: Map<string, FileMapping>;
    inspecting: boolean;
    onInspect: (ids: string[]) => Promise<void>;
    workspaceId: string | null;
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
                        <span className="min-w-0 break-words">{item}</span>
                    </li>
                ))}
            </ul>
        </section>
    );
}

export function PlateImportWhole({
    active,
    files,
    labels,
    targetDoc,
    canEdit,
    busy: committing,
    setBusy,
    commit,
    onClose,
    children,
    after,
    inspections,
    inspecting,
    onInspect,
    workspaceId,
}: Props) {
    const { setRefresh } = useWorkspaces();
    const several = files.length > 1;
    const onlyLabel = files.length === 1 ? (labels.get(files[0].id) ?? "") : "";

    const [settings, setSettings] = useState<PlateSettings>({
        shared: {},
        overrides: {},
        wellVolume: "",
        wellVolumeUnit: "ul",
    });
    const [scopeChoice, setScope] = useState(EVERY_FILE);
    const [typedName, setTypedName] = useState<string | null>(null);
    const [converted, setConverted] = useState<Map<string, FileMapping> | null>(null);
    const [working, setWorking] = useState<"convert" | "save" | null>(null);
    const [error, setError] = useState<string | null>(null);
    const busy = committing || working !== null;

    // One file: prefix of its wells and name of a new document, as typed or the
    // file's. Several: only the new document's name; wells are named after files.
    const name =
        typedName ??
        (several ? `${labels.get(files[0].id)} and ${files.length - 1} more` : onlyLabel);

    const selectionKey = files.map((f) => f.id).join();
    useEffect(() => {
        setConverted(null);
        setError(null);
        setTypedName(null);
        setScope(EVERY_FILE);
    }, [selectionKey]);
    // Any change to the settings makes a previous conversion stale.
    useEffect(() => setConverted(null), [settings]);

    const readable = useMemo(
        () =>
            files.flatMap((file) => {
                const result = inspections.get(file.id)?.result;
                return result ? [{ file, result }] : [];
            }),
        [files, inspections],
    );
    const unreadable = files.flatMap((file) => {
        const reason = inspections.get(file.id)?.error;
        return reason ? [{ file, reason }] : [];
    });

    const scope = several && readable.some((r) => r.file.id === scopeChoice) ? scopeChoice : EVERY_FILE;
    const observables = [
        ...new Set(
            readable.filter((r) => scope === EVERY_FILE || r.file.id === scope).flatMap((r) => r.result.species),
        ),
    ];

    const speciesOptions = useMemo(() => {
        if (!targetDoc || !isV2Doc(targetDoc)) return [];
        return (
            [
                ["small molecule", targetDoc.small_molecules],
                ["protein", targetDoc.proteins],
                ["complex", targetDoc.complexes],
            ] as const
        ).flatMap(([kind, list]) =>
            (list ?? []).flatMap((s) => (s?.id ? [{ id: s.id, label: `${s.name || s.id} · ${kind}` }] : [])),
        );
    }, [targetDoc]);

    const updateBinding = (observable: string, patch: Partial<BindingDraft>) =>
        setSettings((prev) => {
            if (scope === EVERY_FILE) {
                const next = { ...bindingFor(prev, EVERY_FILE, observable), ...patch };
                return { ...prev, shared: { ...prev.shared, [observable]: next } };
            }
            const next = { ...bindingFor(prev, scope, observable), ...patch };
            return {
                ...prev,
                overrides: { ...prev.overrides, [scope]: { ...prev.overrides[scope], [observable]: next } },
            };
        });

    const dropOverride = () =>
        setSettings((prev) => {
            const overrides = { ...prev.overrides };
            delete overrides[scope];
            return { ...prev, overrides };
        });

    const convert = async () => {
        const requests: { specId: string; request: MapRequest }[] = [];
        for (const { file, result } of readable) {
            const request = buildMapRequest(settings, file.id, result.species, labels.get(file.id) ?? null);
            if (typeof request === "string") {
                setError(several ? `${labels.get(file.id)}: ${request}` : request);
                return;
            }
            requests.push({ specId: file.id, request });
        }
        setWorking("convert");
        setBusy(true);
        setError(null);
        setConverted(await mapSpectrometerFiles(requests));
        setWorking(null);
        setBusy(false);
    };

    const done = files.flatMap((file) => {
        const result = converted?.get(file.id)?.result;
        return result?.document ? [{ file, result, document: result.document }] : [];
    });
    const failed = converted
        ? readable.flatMap(({ file }) => {
              const reason = converted.get(file.id)?.error;
              return reason ? [{ file, reason }] : [];
          })
        : [];
    const plates: MappedPlate[] = done.map(({ file, document }) => ({
        prefix: several ? (labels.get(file.id) ?? "") : name.trim(),
        document,
    }));
    const links = done.map(({ file }) => ({ spectrometer_file_id: file.id, label: "Whole plate" }));
    const total = done.reduce((n, d) => n + d.result.measurement_count, 0);

    const isV2Target = !!targetDoc && isV2Doc(targetDoc);
    const canAdd = isV2Target && canEdit;

    const addToDocument = async () => {
        let merged: PlatesMerge | null = null;
        const ok = await commit({
            links,
            apply: (doc) => {
                if (!isV2Doc(doc)) return { doc, error: "Whole plates can only be added to a v2 document." };
                merged = mergePlates(doc as unknown as Record<string, unknown>, plates);
                return { doc: merged.document as unknown as PlateDoc };
            },
        });
        const summary = merged as PlatesMerge | null;
        if (!ok || !summary) return;
        const extras = [
            summary.speciesAdded.length
                ? `${summary.speciesAdded.length} new species (${summary.speciesAdded.join(", ")})`
                : null,
            summary.vesselAdded ? "a plate vessel" : null,
        ].filter(Boolean);
        toast.success(
            `Added ${plural(summary.measurementsAdded, "measurement")}${several ? ` from ${plural(done.length, "file")}` : ""}.`,
            { description: extras.length ? `Also added ${extras.join(" and ")}.` : undefined },
        );
        onClose();
    };

    const saveAsNew = async () => {
        if (!workspaceId || done.length === 0) return;
        setWorking("save");
        setBusy(true);
        try {
            const title = name.trim() || "plate";
            const filename = `${title.replaceAll(" ", "_")}.json`;
            // A document of one plate needs no prefix: its name is the document's.
            const document = several ? documentFromPlates(title, plates) : { ...done[0].document, name: title };
            const response = await apiFetch(
                `/api/files/upload/enzymeml-json2?workspace_id=${encodeURIComponent(workspaceId)}&filename=${encodeURIComponent(filename)}`,
                {
                    method: "POST",
                    credentials: "same-origin",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(document),
                },
            );
            const body = await response.json().catch(() => null);
            if (!response.ok) throw new Error(typeof body?.detail === "string" ? body.detail : "Upload failed.");
            setRefresh(true);
            toast.success(`Saved ${filename} as a new EnzymeML v2 document.`, {
                description: "Open it from the document picker. Species identities and the vessel still need curation.",
            });
            await linkSpectrometerFiles(body.new_id, links, true).catch(() =>
                toast.warning("The new document was saved, but not linked to its plate files."),
            );
            onClose();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : "Could not save the document.");
        } finally {
            setWorking(null);
            setBusy(false);
        }
    };

    if (!active) return null;

    const remarksFrom: { label: string; result: MapResponse }[] = (converted ? done : readable).map(
        ({ file, result }) => ({ label: labels.get(file.id) ?? file.id, result }),
    );
    const remarks = (pick: (r: MapResponse) => string[]) =>
        combineRemarks(remarksFrom.map(({ label, result }) => ({ label, items: pick(result) })));
    const handEdited = remarksFrom.flatMap(({ label, result }) => {
        const provenance = handEditedProvenance({ provenance: result.audit.provenance });
        return provenance ? [{ label, provenance }] : [];
    });
    const sum = (pick: (r: MapResponse) => number) => done.reduce((n, d) => n + pick(d.result), 0);
    const lossless = done.every((d) => d.result.audit.lossless);
    const checked = done.filter((d) => d.result.schema.checked);
    const schemaIssues = sum((r) => r.schema.errors.length);

    return (
        <>
            <DialogBody>
                {children}

                {inspecting && (
                    <p className="text-muted-foreground flex items-center gap-2 text-xs">
                        <Spinner className="size-3.5" /> Reading {plural(files.length, "file")}…
                    </p>
                )}

                {error && (
                    <div role="alert" className="bg-danger-wash ring-state text-danger flex items-start gap-2 rounded-lg px-3 py-2.5 text-[13px]">
                        <CircleX className="mt-0.5 size-4 shrink-0" />
                        <span>{error}</span>
                    </div>
                )}

                <AuditList
                    title="Cannot be converted"
                    tone="danger"
                    items={[...unreadable, ...failed].map(({ file, reason }) => `${file.file_name ?? file.id}: ${reason}`)}
                />
                {!inspecting && unreadable.length > 0 && (
                    <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="self-start"
                        disabled={busy}
                        onClick={() => void onInspect(unreadable.map((u) => u.file.id))}
                    >
                        <ScanSearch /> Try again
                    </Button>
                )}

                {readable.length > 0 && (
                    <>
                        <p className="text-subtle-foreground text-xs">
                            {several && `${plural(readable.length, "file")} · `}
                            {plural(readable.reduce((n, r) => n + r.result.measurement_count, 0), "well")} ·{" "}
                            {readable.reduce((n, r) => n + r.result.audit.points_in, 0)} readings
                        </p>

                        <section className="flex flex-col gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                                <h3 className="mr-auto text-[13px] font-semibold">Observables</h3>
                                {scope !== EVERY_FILE && settings.overrides[scope] && (
                                    <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={dropOverride}>
                                        Use the shared settings
                                    </Button>
                                )}
                                {several && (
                                    <Select value={scope} onValueChange={setScope} disabled={busy}>
                                        <SelectTrigger size="sm" aria-label="Settings for" className="max-w-64">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value={EVERY_FILE}>Settings for every file</SelectItem>
                                            {readable.map(({ file }) => (
                                                <SelectItem key={file.id} value={file.id}>
                                                    Only {labels.get(file.id)}
                                                    {settings.overrides[file.id] ? " (own settings)" : ""}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                )}
                            </div>
                            {observables.map((observable) => {
                                const b = bindingFor(settings, scope, observable);
                                return (
                                    <div key={observable} className="bg-raised flex flex-col gap-2.5 rounded-lg border px-3 py-3">
                                        <span className="font-data text-xs font-semibold">{observable}</span>
                                        <div className="grid gap-2 sm:grid-cols-2">
                                            <Field>
                                                <FieldLabel htmlFor={`sp-${observable}`} className="text-xs">Species</FieldLabel>
                                                <Select
                                                    value={b.speciesId || NONE}
                                                    onValueChange={(v) => updateBinding(observable, { speciesId: v === NONE ? "" : v })}
                                                    disabled={busy}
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
                                                        disabled={busy}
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
                                                        disabled={busy || !b.slope.trim()}
                                                    />
                                                </Field>
                                                <Field>
                                                    <FieldLabel htmlFor={`un-${observable}`} className="text-xs">Unit</FieldLabel>
                                                    <Select
                                                        value={b.unit}
                                                        onValueChange={(v) => updateBinding(observable, { unit: v as ConcentrationUnit })}
                                                        disabled={busy || !b.slope.trim()}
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
                                        value={settings.wellVolume}
                                        onChange={(e) => setSettings((prev) => ({ ...prev, wellVolume: e.target.value }))}
                                        disabled={busy}
                                        className="min-w-0 flex-1"
                                    />
                                    <Select
                                        value={settings.wellVolumeUnit}
                                        onValueChange={(v) =>
                                            setSettings((prev) => ({ ...prev, wellVolumeUnit: v as VolumeUnit }))
                                        }
                                        disabled={busy}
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
                                <FieldLabel htmlFor="plate-name">
                                    {several ? "Name of a new document" : "Name prefix / document name"}
                                </FieldLabel>
                                <Input
                                    id="plate-name"
                                    value={name}
                                    onChange={(e) => setTypedName(e.target.value)}
                                    disabled={busy}
                                />
                                <FieldDescription>
                                    {several
                                        ? `Wells are named after their file, e.g. “${labels.get(files[0].id)} A1”.`
                                        : "Prefixes well names when adding to this document."}
                                </FieldDescription>
                            </Field>
                        </div>
                    </>
                )}

                {done.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span
                            className={cn(
                                "ring-state inline-flex h-6 items-center gap-1.5 rounded-md px-2 font-semibold",
                                lossless ? "bg-success-wash text-success" : "bg-danger-wash text-danger",
                            )}
                        >
                            {lossless ? <CircleCheck className="size-3.5" /> : <CircleX className="size-3.5" />}
                            {lossless ? "Lossless" : "Points unaccounted for"}
                        </span>
                        {checked.length > 0 && (
                            <span
                                className={cn(
                                    "ring-state inline-flex h-6 items-center gap-1.5 rounded-md px-2 font-semibold",
                                    checked.every((d) => d.result.schema.valid)
                                        ? "bg-success-wash text-success"
                                        : "bg-warning-wash text-warning",
                                )}
                            >
                                {checked.every((d) => d.result.schema.valid)
                                    ? "Schema valid"
                                    : `${schemaIssues} schema issue(s)`}
                            </span>
                        )}
                        <span className="text-subtle-foreground">
                            {sum((r) => r.audit.points_out)} of {sum((r) => r.audit.points_in)} readings mapped
                            {sum((r) => r.audit.points_dropped) > 0 &&
                                `, ${sum((r) => r.audit.points_dropped)} null dropped`}{" "}
                            · {plural(total, "measurement")}
                            {several && ` from ${plural(done.length, "file")}`}
                        </span>
                    </div>
                )}

                {handEdited.map(({ label, provenance }) => (
                    <div key={label} className="flex flex-col gap-1.5">
                        {several && <span className="text-xs font-semibold">{label}</span>}
                        <HandEditedNotice provenance={provenance} />
                    </div>
                ))}

                {converted && (
                    <AuditList
                        title="Schema issues"
                        tone="danger"
                        items={remarks((r) => r.schema.errors.map((e) => `/${e.path.join("/")}: ${e.message}`))}
                    />
                )}
                <AuditList title="Needs curation" tone="warning" items={remarks((r) => r.audit.requires_curation)} />
                <AuditList title="Not mapped" tone="danger" items={remarks((r) => r.audit.refusals)} />
                <AuditList title="Notes" tone="muted" items={remarks((r) => r.audit.notes)} />
                {after}
            </DialogBody>

            <DialogFooter>
                <DialogFooterNote tone="muted">
                    {done.length > 0 && !canAdd
                        ? targetDoc && !isV2Target
                            ? "This document is v1. Save the plates as a new v2 document instead."
                            : "Pick an editable v2 document to add these wells to it."
                        : null}
                </DialogFooterNote>
                <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
                    Close
                </Button>
                {done.length === 0 ? (
                    <Button type="button" onClick={() => void convert()} disabled={busy || inspecting || readable.length === 0}>
                        {working === "convert" ? <Spinner /> : <ScanSearch />}
                        Convert{several && readable.length > 0 && ` ${plural(readable.length, "file")}`}
                    </Button>
                ) : (
                    <>
                        <Button type="button" variant="outline" onClick={() => void saveAsNew()} disabled={busy || !workspaceId}>
                            {working === "save" ? <Spinner /> : <FilePlus2 />}
                            Save as new document
                        </Button>
                        {canAdd && (
                            <Button type="button" onClick={() => void addToDocument()} disabled={busy}>
                                {committing && working === null ? <Spinner /> : <ListPlus />}
                                Add {total} to this document
                            </Button>
                        )}
                    </>
                )}
            </DialogFooter>
        </>
    );
}
