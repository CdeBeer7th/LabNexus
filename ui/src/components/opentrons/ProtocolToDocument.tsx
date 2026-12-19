// src/components/opentrons/ProtocolToDocument.tsx
// Turn a simulated protocol into EnzymeML v2 content: a new document, or one
// revision of an existing one. The user picks which parts to add (vessels,
// species, measurements) and what each plate and liquid is: something new, or
// an entry the document already has. Names start as the protocol's own.

import { useEffect, useMemo, useState } from "react";
import { CircleX, FilePlus2, ListPlus } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useWorkspaces } from "@/contexts/WorkspacesContext";
import { apiFetch } from "@/utils/api-fetch";
import {
    STOCK_UNITS,
    labwareLabel,
    sourceLabel,
    writeProtocolDocument,
    type ProtocolDocumentResult,
    type ProtocolPart,
    type SourceBinding,
    type StockUnit,
    type StoredProtocol,
} from "@/utils/opentrons-api";

const NEW_DOCUMENT = "new";
const SKIP = "skip";
/** Values of existing entries carry a prefix, so no id can equal a role. */
const EXISTING = "id:";

const PARTS: { id: ProtocolPart; label: string; hint: string }[] = [
    { id: "vessels", label: "Vessels", hint: "one per plate" },
    { id: "species", label: "Species", hint: "one per liquid" },
    { id: "measurements", label: "Measurements", hint: "one per filled well" },
];

interface Draft {
    /** "small_molecule" | "protein" | "new", SKIP, or EXISTING + id. */
    choice: string;
    name: string;
    stock: string;
    unit: StockUnit;
}

interface Entry {
    id: string;
    name: string;
}

interface Existing {
    species: { label: string; entries: Entry[] }[];
    vessels: Entry[];
}

const NOTHING: Existing = { species: [], vessels: [] };

const entriesOf = (list: unknown): Entry[] =>
    (Array.isArray(list) ? list : []).map((e) => ({ id: String(e.id), name: String(e.name || e.id) }));

const existingId = (choice: string) => (choice.startsWith(EXISTING) ? choice.slice(EXISTING.length) : null);

const sameName = (entries: Entry[], name: string) =>
    entries.find((e) => e.name.toLowerCase() === name.trim().toLowerCase());

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function summary(result: ProtocolDocumentResult): string {
    const counts = [
        result.vessels_added && plural(result.vessels_added, "vessel"),
        result.species_added && plural(result.species_added, "species", "species"),
        result.measurements_added && plural(result.measurements_added, "measurement"),
    ].filter(Boolean);
    const list = counts.length > 1 ? `${counts.slice(0, -1).join(", ")} and ${counts.at(-1)}` : counts[0];
    return `${result.created ? "Created a document with" : "Added"} ${list}.`;
}

interface Props {
    protocol: StoredProtocol;
    /** Preselected target, e.g. the document open on the canvas. */
    targetId?: string | null;
    onDone: (result: ProtocolDocumentResult) => void;
    onCancel: () => void;
}

export function ProtocolToDocument({ protocol, targetId, onDone, onCancel }: Props) {
    const { workspaces } = useWorkspaces();
    const { report } = protocol;

    const documents = useMemo(() => {
        const workspace = workspaces?.find((ws) => ws.id === protocol.workspace_id);
        return (workspace?.files ?? []).filter((f) => (f.type ?? "").startsWith("EnzymeMLV2"));
    }, [workspaces, protocol.workspace_id]);

    const labware = useMemo(() => new Map(report.labware.map((l) => [l.id, l])), [report.labware]);
    const [target, setTarget] = useState(targetId ?? NEW_DOCUMENT);
    const [documentName, setDocumentName] = useState(report.name);
    const [parts, setParts] = useState<ReadonlySet<ProtocolPart>>(() => new Set(PARTS.map((p) => p.id)));
    const [plates, setPlates] = useState<ReadonlySet<string>>(() => new Set(report.plates.map((p) => p.labware_id)));
    // Choices for liquids (by source key) and plates (by labware id). A missing
    // `choice` means "not chosen": reuse an entry of the same name, or create one.
    const [drafts, setDrafts] = useState<Record<string, Partial<Draft>>>({});
    const [loaded, setLoaded] = useState<{ target: string; existing: Existing } | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (target === NEW_DOCUMENT) return;
        const abort = new AbortController();
        void (async () => {
            try {
                const response = await apiFetch(`/api/enzymeml/${encodeURIComponent(target)}/document`, {
                    credentials: "same-origin",
                    signal: abort.signal,
                });
                if (!response.ok) throw new Error();
                const doc = (await response.json()).document ?? {};
                setLoaded({
                    target,
                    existing: {
                        species: [
                            { label: "Small molecules in the document", entries: entriesOf(doc.small_molecules) },
                            { label: "Proteins in the document", entries: entriesOf(doc.proteins) },
                            { label: "Complexes in the document", entries: entriesOf(doc.complexes) },
                        ].filter((group) => group.entries.length > 0),
                        vessels: entriesOf(doc.vessels),
                    },
                });
            } catch {
                if (!abort.signal.aborted) setError("Could not read the species and vessels of that document.");
            }
        })();
        return () => abort.abort();
    }, [target]);

    const loading = target !== NEW_DOCUMENT && loaded?.target !== target && !error;
    const existing = loaded && loaded.target === target ? loaded.existing : NOTHING;
    const allSpecies = existing.species.flatMap((group) => group.entries);

    const chosenPlates = report.plates.filter((p) => plates.has(p.labware_id));
    const usedKeys = new Set(chosenPlates.flatMap((p) => Object.values(p.wells).flatMap((w) => Object.keys(w.contents))));
    const sources = report.sources.filter((s) => usedKeys.has(s.key));
    const showVessels = parts.has("vessels");
    const createSpecies = parts.has("species");
    const measure = parts.has("measurements");

    const update = (key: string, patch: Partial<Draft>) =>
        setDrafts((prev) => ({ ...prev, [key]: { ...prev[key], ...patch } }));

    /** The draft of a liquid or plate with its defaults filled in. */
    const resolve = (key: string, defaultName: string, entries: Entry[], fallback: string): Draft => {
        const draft = drafts[key] ?? {};
        const name = draft.name ?? defaultName;
        const match = sameName(entries, name);
        return {
            choice: draft.choice ?? (match ? EXISTING + match.id : fallback),
            name,
            stock: draft.stock ?? "",
            unit: draft.unit ?? "mmol / l",
        };
    };
    const speciesDraft = (source: (typeof sources)[number]): Draft => {
        const draft = resolve(source.key, sourceLabel(source), allSpecies, createSpecies ? "small_molecule" : SKIP);
        // Creating species was switched off after "new" had been chosen.
        return !createSpecies && existingId(draft.choice) === null ? { ...draft, choice: SKIP } : draft;
    };
    const vesselDraft = (labwareId: string): Draft => {
        const item = labware.get(labwareId);
        return resolve(labwareId, item?.label || item?.variable || labwareLabel(item), existing.vessels, "new");
    };

    const changeTarget = (next: string) => {
        setTarget(next);
        setError(null);
        // Entries of one document mean nothing in another; typed names stay.
        setDrafts((prev) =>
            Object.fromEntries(
                Object.entries(prev).map(([key, draft]) => [
                    key,
                    draft.choice?.startsWith(EXISTING) ? { ...draft, choice: undefined } : draft,
                ]),
            ),
        );
    };

    const toggled = <T,>(set: ReadonlySet<T>, value: T, on: boolean): ReadonlySet<T> => {
        const next = new Set(set);
        if (on) next.add(value);
        else next.delete(value);
        return next;
    };

    const submit = async () => {
        const bindings: SourceBinding[] = [];
        for (const source of sources) {
            const draft = speciesDraft(source);
            const speciesId = existingId(draft.choice);
            const stock = measure && draft.choice !== SKIP && draft.stock.trim() ? Number(draft.stock) : null;
            if (stock !== null && (!Number.isFinite(stock) || stock < 0)) {
                setError(`The stock concentration of ${draft.name} must be a positive number.`);
                return;
            }
            bindings.push({
                key: source.key,
                role: speciesId ? "small_molecule" : (draft.choice as SourceBinding["role"]),
                name: draft.name.trim() || null,
                species_id: speciesId,
                stock,
                stock_unit: draft.unit,
            });
        }
        setBusy(true);
        setError(null);
        try {
            const result = await writeProtocolDocument(protocol.file_id, {
                include: [...parts],
                sources: bindings,
                vessels: chosenPlates.map((p) => {
                    const draft = vesselDraft(p.labware_id);
                    return {
                        labware_id: p.labware_id,
                        role: draft.choice === SKIP ? "skip" : "new",
                        name: draft.name.trim() || null,
                        vessel_id: existingId(draft.choice),
                    };
                }),
                labware_ids: [...plates],
                document_name: target === NEW_DOCUMENT ? documentName.trim() || null : null,
                omex_file_id: target === NEW_DOCUMENT ? null : target,
            });
            toast.success(
                summary(result),
                result.measurements_added
                    ? { description: "A protocol has no readings, pH or reactions. Add those on the canvas." }
                    : undefined,
            );
            onDone(result);
        } catch (err) {
            setError(err instanceof Error ? err.message : "Could not save the document.");
        } finally {
            setBusy(false);
        }
    };

    return (
        <section aria-label="Use in a document" className="bg-card flex flex-col gap-4 rounded-xl border p-4">
            <div className="grid gap-3 sm:grid-cols-2">
                <Field>
                    <FieldLabel htmlFor="ot-target">Add to</FieldLabel>
                    <Select value={target} onValueChange={(v) => changeTarget(v)} disabled={busy}>
                        <SelectTrigger id="ot-target">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value={NEW_DOCUMENT}>A new EnzymeML v2 document</SelectItem>
                            {documents.map((d) => (
                                <SelectItem key={d.id} value={d.id}>
                                    {d.file_name ?? d.id}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </Field>
                {target === NEW_DOCUMENT && (
                    <Field>
                        <FieldLabel htmlFor="ot-name">Document name</FieldLabel>
                        <Input
                            id="ot-name"
                            value={documentName}
                            maxLength={200}
                            onChange={(e) => setDocumentName(e.target.value)}
                            disabled={busy}
                        />
                    </Field>
                )}
            </div>

            <fieldset>
                <legend className="mb-2 text-[13px] font-semibold">What to add</legend>
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                    {PARTS.map((part) => (
                        <label key={part.id} className="flex items-center gap-2 text-[13px]">
                            <Checkbox
                                checked={parts.has(part.id)}
                                disabled={busy}
                                onCheckedChange={(on) => setParts((prev) => toggled(prev, part.id, on === true))}
                            />
                            {part.label}
                            <span className="text-subtle-foreground">{part.hint}</span>
                        </label>
                    ))}
                </div>
            </fieldset>

            {report.plates.length > 1 && (
                <fieldset>
                    <legend className="mb-2 text-[13px] font-semibold">From which plates</legend>
                    <div className="flex flex-col gap-2">
                        {report.plates.map((p) => (
                            <label key={p.labware_id} className="flex items-center gap-2 text-[13px]">
                                <Checkbox
                                    checked={plates.has(p.labware_id)}
                                    disabled={busy}
                                    onCheckedChange={(on) =>
                                        setPlates((prev) => toggled(prev, p.labware_id, on === true))
                                    }
                                />
                                {labwareLabel(labware.get(p.labware_id))}
                                <span className="text-subtle-foreground">
                                    {plural(Object.keys(p.wells).length, "well")}
                                </span>
                            </label>
                        ))}
                    </div>
                </fieldset>
            )}

            {loading && <Spinner className="text-muted-foreground mx-auto size-5" />}

            {!loading && showVessels && chosenPlates.length > 0 && (
                <div className="flex flex-col gap-2">
                    <h4 className="text-[13px] font-semibold">Vessels</h4>
                    {chosenPlates.map((p) => {
                        const item = labware.get(p.labware_id);
                        const draft = vesselDraft(p.labware_id);
                        return (
                            <div
                                key={p.labware_id}
                                role="group"
                                aria-label={`Vessel ${labwareLabel(item)}`}
                                className="bg-raised flex flex-col gap-2 rounded-lg border px-3 py-2.5"
                            >
                                <div className="min-w-0 text-xs">
                                    <span className="font-semibold">{item?.name ?? "Labware"}</span>
                                    <span className="text-subtle-foreground">
                                        {[item?.location, item?.well_capacity && `${item.well_capacity} µL per well`]
                                            .filter(Boolean)
                                            .map((fact) => ` · ${fact}`)}
                                    </span>
                                </div>
                                <div className="grid gap-2 sm:grid-cols-2">
                                    <Select
                                        value={draft.choice}
                                        onValueChange={(v) => update(p.labware_id, { choice: v })}
                                        disabled={busy}
                                    >
                                        <SelectTrigger aria-label="Add vessel as" className="w-full">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="new">New vessel</SelectItem>
                                            <SelectItem value={SKIP}>Leave out</SelectItem>
                                            <ExistingOptions label="Vessels in the document" entries={existing.vessels} />
                                        </SelectContent>
                                    </Select>
                                    {draft.choice === "new" && (
                                        <NameInput
                                            label="Vessel name"
                                            value={draft.name}
                                            entries={existing.vessels}
                                            onChange={(name) => update(p.labware_id, { name, choice: "new" })}
                                            disabled={busy}
                                        />
                                    )}
                                    {existingId(draft.choice) && <InDocument />}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {!loading && (createSpecies || measure) && sources.length > 0 && (
                <div className="flex flex-col gap-2">
                    <h4 className="text-[13px] font-semibold">What each liquid is</h4>
                    {sources.map((source) => {
                        const draft = speciesDraft(source);
                        const isNew = draft.choice === "small_molecule" || draft.choice === "protein";
                        const detail = source.declared ? source.description : source.name;
                        return (
                            <div
                                key={source.key}
                                role="group"
                                aria-label={sourceLabel(source)}
                                className="bg-raised flex flex-col gap-2 rounded-lg border px-3 py-2.5"
                            >
                                <div className="min-w-0 text-xs">
                                    <span className="font-semibold">{sourceLabel(source)}</span>
                                    {detail && detail !== sourceLabel(source) && (
                                        <span className="text-subtle-foreground"> · {detail}</span>
                                    )}
                                </div>
                                <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,13rem)]">
                                    <Select
                                        value={draft.choice}
                                        onValueChange={(v) => update(source.key, { choice: v })}
                                        disabled={busy}
                                    >
                                        <SelectTrigger aria-label="Add liquid as" className="w-full">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {createSpecies && (
                                                <>
                                                    <SelectItem value="small_molecule">
                                                        New small molecule
                                                    </SelectItem>
                                                    <SelectItem value="protein">New protein</SelectItem>
                                                </>
                                            )}
                                            <SelectItem value={SKIP}>Leave out</SelectItem>
                                            {existing.species.map((group) => (
                                                <ExistingOptions key={group.label} {...group} />
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    {isNew && (
                                        <NameInput
                                            label="Species name"
                                            value={draft.name}
                                            entries={allSpecies}
                                            onChange={(name) => update(source.key, { name, choice: draft.choice })}
                                            disabled={busy}
                                        />
                                    )}
                                    {existingId(draft.choice) && <InDocument />}
                                    {measure && draft.choice !== SKIP && (
                                        <div className="flex gap-2 sm:col-start-3">
                                            <Input
                                                aria-label="Stock concentration"
                                                inputMode="decimal"
                                                placeholder="Stock conc."
                                                value={draft.stock}
                                                onChange={(e) => update(source.key, { stock: e.target.value })}
                                                disabled={busy}
                                                className="min-w-0 flex-1"
                                            />
                                            <Select value={draft.unit} onValueChange={(v) =>
                                                    update(source.key, { unit: v as StockUnit })
                                                } disabled={busy}>
                                                <SelectTrigger aria-label="Stock unit" className="shrink-0">
                                                    <SelectValue />
                                                </SelectTrigger>
                                                <SelectContent>
                                                    {STOCK_UNITS.map((u) => (
                                                        <SelectItem key={u} value={u}>
                                                            {u}
                                                        </SelectItem>
                                                    ))}
                                                </SelectContent>
                                            </Select>
                                        </div>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                    <FieldDescription>
                        {createSpecies
                            ? "Leave out buffers and water."
                            : "Only liquids matched to a species in the document are put in the measurements."}
                        {measure &&
                            " With a stock concentration, the initial concentration in every well is calculated from the pipetted volumes. Without one it is left empty."}
                    </FieldDescription>
                </div>
            )}

            {error && (
                <div
                    role="alert"
                    className="bg-danger-wash ring-state text-danger flex items-start gap-2 rounded-lg px-3 py-2.5 text-[13px]"
                >
                    <CircleX className="mt-0.5 size-4 shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2">
                <span className="text-subtle-foreground min-w-40 flex-1 text-xs">
                    The protocol file is linked to the document.
                </span>
                <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
                    Cancel
                </Button>
                <Button
                    type="button"
                    onClick={submit}
                    disabled={busy || loading || parts.size === 0 || chosenPlates.length === 0}
                >
                    {busy ? <Spinner /> : target === NEW_DOCUMENT ? <FilePlus2 /> : <ListPlus />}
                    {target === NEW_DOCUMENT ? "Create document" : "Add to document"}
                </Button>
            </div>
        </section>
    );
}

function InDocument() {
    return <span className="text-subtle-foreground self-center text-xs">Already in the document</span>;
}

function ExistingOptions({ label, entries }: { label: string; entries: Entry[] }) {
    if (entries.length === 0) return null;
    return (
        <SelectGroup>
            <SelectLabel>{label}</SelectLabel>
            {entries.map((e) => (
                <SelectItem key={e.id} value={EXISTING + e.id}>
                    {e.name}
                </SelectItem>
            ))}
        </SelectGroup>
    );
}

/** Name of something new. The server reuses an entry of the same name, so say so. */
function NameInput({
    label,
    value,
    entries,
    onChange,
    disabled,
}: {
    label: string;
    value: string;
    entries: Entry[];
    onChange: (name: string) => void;
    disabled: boolean;
}) {
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <Input
                aria-label={label}
                placeholder={label}
                value={value}
                maxLength={200}
                onChange={(e) => onChange(e.target.value)}
                disabled={disabled}
            />
            {sameName(entries, value) && (
                <span className="text-subtle-foreground text-xs">Already in the document, so it will be reused.</span>
            )}
        </div>
    );
}
