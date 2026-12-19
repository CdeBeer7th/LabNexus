// src/components/opentrons/ProtocolSummary.tsx
// Everything LabNexus knows about an Opentrons protocol: the simulator's
// verdict, the declared metadata, the deck, the liquids and what ends up in
// each well. Shown after upload (ImportPage), from My Files (ManageFiles) and
// on the canvas (OpentronsProtocolModal).

import { useState, type ReactNode } from "react";
import { ChevronDown, CircleCheck, CircleHelp, CircleX, FilePlus2, Info, RefreshCw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import {
    labwareLabel,
    sourceLabel,
    verifyProtocol,
    type ProtocolDocumentResult,
    type ProtocolVerdict,
    type StoredProtocol,
} from "@/utils/opentrons-api";
import { ProtocolPlate } from "./ProtocolPlate";
import { ProtocolToDocument } from "./ProtocolToDocument";

const VERDICTS: Record<ProtocolVerdict["status"], { label: string; icon: typeof CircleCheck; cls: string }> = {
    valid: { label: "Valid protocol", icon: CircleCheck, cls: "bg-success-wash text-success" },
    invalid: { label: "Fails simulation", icon: CircleX, cls: "bg-danger-wash text-danger" },
    unverified: { label: "Not verified", icon: CircleHelp, cls: "bg-warning-wash text-warning" },
};

function Verdict({ verdict, action }: { verdict: ProtocolVerdict; action: ReactNode }) {
    const spec = VERDICTS[verdict.status];
    const checked = new Date(verdict.checked_at);
    return (
        <div className={cn("ring-state flex items-start gap-3 rounded-lg px-3.5 py-3", spec.cls)} role="status">
            <spec.icon className="mt-0.5 size-5 shrink-0" />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="text-sm font-semibold">{spec.label}</span>
                <span className="text-foreground text-[13px] break-words whitespace-pre-wrap">{verdict.message}</span>
                <span className="text-muted-foreground text-xs">
                    {verdict.engine_version && `Opentrons ${verdict.engine_version} · `}
                    checked {Number.isNaN(checked.getTime()) ? "" : checked.toLocaleString()}
                </span>
            </div>
            {action}
        </div>
    );
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
    return (
        <section className="flex flex-col gap-2.5">
            <h3 className="text-sm font-semibold">
                {title}
                {note && <span className="text-subtle-foreground ml-2 text-xs font-normal">{note}</span>}
            </h3>
            {children}
        </section>
    );
}

function Facts({ items }: { items: [string, ReactNode][] }) {
    const shown = items.filter(([, value]) => value !== null && value !== undefined && value !== "");
    return (
        <dl className="grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-2">
            {shown.map(([label, value]) => (
                <div key={label} className="flex min-w-0 flex-col">
                    <dt className="text-subtle-foreground text-xs">{label}</dt>
                    <dd className="break-words">{value}</dd>
                </div>
            ))}
        </dl>
    );
}

function Rows({ rows }: { rows: { key: string; name: ReactNode; detail?: ReactNode; aside?: ReactNode }[] }) {
    return (
        <ul className="divide-border-soft bg-card divide-y rounded-lg border text-[13px]">
            {rows.map((row) => (
                <li key={row.key} className="flex items-baseline gap-3 px-3 py-2">
                    <span className="min-w-0 flex-1 break-words">
                        {row.name}
                        {row.detail && <span className="text-subtle-foreground"> · {row.detail}</span>}
                    </span>
                    {row.aside && <span className="font-data text-muted-foreground shrink-0 text-xs">{row.aside}</span>}
                </li>
            ))}
        </ul>
    );
}

const duration = (seconds: number) =>
    seconds >= 60 ? `${Number((seconds / 60).toFixed(1))} min` : `${Number(seconds.toFixed(1))} s`;

function wellList(wells: string[]): string {
    return wells.length > 8 ? `${wells.slice(0, 8).join(", ")}… (${wells.length})` : wells.join(", ");
}

interface Props {
    protocol: StoredProtocol;
    readOnly?: boolean;
    /** Preselected target document, e.g. the one open on the canvas. */
    targetId?: string | null;
    onUpdated: (protocol: StoredProtocol) => void;
    onDocumentWritten: (result: ProtocolDocumentResult) => void;
}

export function ProtocolSummary({ protocol, readOnly = false, targetId, onUpdated, onDocumentWritten }: Props) {
    const { report } = protocol;
    const [verifying, setVerifying] = useState(false);
    const [converting, setConverting] = useState(false);

    const labware = new Map(report.labware.map((l) => [l.id, l]));
    const deck = report.labware.filter((l) => l.category !== "trash" && !l.load_name?.includes("_trash_"));
    const canConvert = !readOnly && report.verdict.status !== "invalid" && report.plates.length > 0;

    const verify = async () => {
        setVerifying(true);
        try {
            onUpdated(await verifyProtocol(protocol.file_id));
        } catch (err) {
            toast.error(err instanceof Error ? err.message : "Could not check the protocol.");
        } finally {
            setVerifying(false);
        }
    };

    return (
        <div className="flex min-w-0 flex-col gap-5">
            <div className="flex flex-wrap items-start gap-3">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <h2 className="text-lg font-semibold break-words">{report.name}</h2>
                    <span className="font-data text-subtle-foreground text-xs break-all">{protocol.file_name}</span>
                </div>
                {canConvert && !converting && (
                    <Button type="button" onClick={() => setConverting(true)}>
                        <FilePlus2 />
                        Use in a document
                    </Button>
                )}
            </div>

            <Verdict
                verdict={report.verdict}
                action={
                    !readOnly && (
                        <Button type="button" variant="outline" size="sm" onClick={verify} disabled={verifying || converting}>
                            {verifying ? <Spinner /> : <RefreshCw />}
                            Check again
                        </Button>
                    )
                }
            />

            {!readOnly && !canConvert && (
                <p className="text-muted-foreground flex items-start gap-2 text-[13px]">
                    <Info className="text-subtle-foreground mt-0.5 size-4 shrink-0" />
                    {report.verdict.status === "invalid"
                        ? "A protocol that fails simulation cannot be turned into a document. Fix it and upload it again."
                        : "No destination wells are known for this protocol, so there is nothing to add to a document."}
                </p>
            )}

            {converting && (
                <ProtocolToDocument
                    protocol={protocol}
                    targetId={targetId}
                    onCancel={() => setConverting(false)}
                    onDone={(result) => {
                        setConverting(false);
                        onDocumentWritten(result);
                    }}
                />
            )}

            <Section title="Protocol">
                {report.description && (
                    <p className="text-muted-foreground text-[13px] whitespace-pre-wrap">{report.description}</p>
                )}
                <Facts
                    items={[
                        ["Author", report.author],
                        ["Robot", report.robot],
                        ["API level", report.api_level],
                        ["Written as", report.protocol_type === "json" ? "Protocol Designer (JSON)" : "Python"],
                        ["Pipettes", report.pipettes.map((p) => `${p.name} (${p.mount})`).join(", ")],
                        ["Steps", report.command_count || null],
                        ["Programmed delays", report.delay_seconds ? duration(report.delay_seconds) : null],
                        ["Custom labware files", report.custom_labware.join(", ")],
                        ...Object.entries(report.extra_metadata),
                    ]}
                />
            </Section>

            {report.parameters.length > 0 && (
                <Section title="Runtime parameters" note="default values, as simulated">
                    <Rows
                        rows={report.parameters.map((p, i) => ({
                            key: `${p.name}-${i}`,
                            name: p.name,
                            detail: p.description,
                            aside: [p.value, p.unit].filter(Boolean).join(" "),
                        }))}
                    />
                </Section>
            )}

            {report.sources.length > 0 && (
                <Section
                    title="Liquids"
                    note={report.sources.some((s) => !s.declared) ? "undeclared ones are named after the protocol's variables" : undefined}
                >
                    <Rows
                        rows={report.sources.map((s) => ({
                            key: s.key,
                            name: (
                                <>
                                    {s.color && (
                                        <span
                                            className="mr-2 inline-block size-2.5 rounded-full border align-baseline"
                                            style={{ background: s.color }}
                                        />
                                    )}
                                    {sourceLabel(s)}
                                </>
                            ),
                            detail: s.declared || sourceLabel(s) === s.name ? s.description : s.name,
                            aside: s.declared ? wellList(s.wells) : undefined,
                        }))}
                    />
                </Section>
            )}

            {report.plates.length > 0 && (
                <Section title="Final well contents" note="from the simulated pipetting">
                    {report.plates.map((p) => (
                        <ProtocolPlate
                            key={p.labware_id}
                            plate={p}
                            sources={report.sources}
                            title={labwareLabel(labware.get(p.labware_id))}
                        />
                    ))}
                </Section>
            )}

            {(deck.length > 0 || report.modules.length > 0) && (
                <Section title="Deck">
                    <Rows
                        rows={[
                            ...report.modules.map((m, i) => ({
                                key: `module-${i}`,
                                name: m.model,
                                detail: m.temperatures.length ? `set to ${m.temperatures.join(", ")} °C` : "module",
                                aside: m.location,
                            })),
                            ...deck.map((l) => ({
                                key: l.id,
                                name: labwareLabel(l),
                                detail: l.label ? l.name : l.brand,
                                aside: l.location,
                            })),
                        ]}
                    />
                </Section>
            )}

            {report.transfers.length > 0 && (
                <Section title="Transfers">
                    <Rows
                        rows={report.transfers.map((t) => ({
                            key: `${t.source}>${t.destination}`,
                            name: `${labwareLabel(labware.get(t.source))} → ${labwareLabel(labware.get(t.destination))}`,
                            aside: `${t.volume} µL in ${t.count} dispense${t.count === 1 ? "" : "s"}`,
                        }))}
                    />
                </Section>
            )}

            {report.notes.length > 0 && (
                <ul className="bg-warning-wash ring-state flex flex-col gap-1.5 rounded-lg px-3 py-2.5 text-[13px]">
                    {report.notes.map((note) => (
                        <li key={note} className="flex items-start gap-2">
                            <TriangleAlert className="text-warning mt-0.5 size-3.5 shrink-0" />
                            {note}
                        </li>
                    ))}
                </ul>
            )}

            {report.run_log.length > 0 && (
                <details className="group bg-card rounded-lg border">
                    <summary className="flex cursor-pointer items-center gap-2 px-3 py-2.5 text-[13px] font-semibold select-none">
                        <ChevronDown className="text-subtle-foreground size-4 -rotate-90 transition-transform group-open:rotate-0" />
                        Run log
                        <span className="text-subtle-foreground font-normal">
                            {report.run_log.length < report.run_log_length
                                ? `first ${report.run_log.length} of ${report.run_log_length} steps`
                                : `${report.run_log_length} steps`}
                        </span>
                    </summary>
                    <ol className="font-data text-muted-foreground border-border-soft max-h-96 overflow-auto border-t px-3 py-2.5 text-xs leading-relaxed">
                        {report.run_log.map((line, i) => (
                            <li key={i} style={{ paddingLeft: `${Math.min(line.level, 6) * 1.25}rem` }}>
                                {line.text}
                            </li>
                        ))}
                    </ol>
                </details>
            )}
        </div>
    );
}
