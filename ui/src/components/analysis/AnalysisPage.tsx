// src/components/analysis/AnalysisPage.tsx
// The analysis workbench: one page per EnzymeML v2 document that walks the
// case-study pipeline (plate design → initial rates → rate-law comparison →
// identifiability → progress-curve fit → simulation), plus transforms, the
// generic table import and the stored analyses. It reads the stored document
// over REST, so it works without the canvas's live editing context.

import { useCallback, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWorkspaces } from "@/contexts/WorkspacesContext";
import type { RateFit, RateModelSpec } from "@/utils/analysis-api";

import DesignTab from "./DesignTab";
import HistoryTab from "./HistoryTab";
import ProfileTab, { type ProfileTarget } from "./ProfileTab";
import ProgressFitTab from "./ProgressFitTab";
import RateLawTab, { DEFAULT_RATE_SETTINGS, type RateFitSettings } from "./RateLawTab";
import RateSourcePicker, { type RateSource } from "./RateSource";
import RatesTab from "./RatesTab";
import SimulateTab from "./SimulateTab";
import TableImportTab from "./TableImportTab";
import TransformTab from "./TransformTab";
import { ErrorBox, MessageList, Section, useStoredDocument, type AnalysisDocument } from "./shared";

const TABS = [
    { value: "design", label: "Plate design" },
    { value: "rates", label: "Initial rates" },
    { value: "ratelaws", label: "Rate laws" },
    { value: "profile", label: "Identifiability" },
    { value: "progress", label: "Progress fit" },
    { value: "simulate", label: "Simulate" },
    { value: "transforms", label: "Transforms" },
    { value: "import", label: "Table import" },
    { value: "history", label: "Stored analyses" },
] as const;

type TabValue = (typeof TABS)[number]["value"];

function isV2File(file: { type?: string }): boolean {
    return (file.type ?? "").startsWith("EnzymeMLV2");
}

export default function AnalysisPage() {
    const { active_workspace, workspaces } = useWorkspaces();
    const [searchParams, setSearchParams] = useSearchParams();

    const workspace = useMemo(() => workspaces?.find((ws) => ws.id === active_workspace) ?? null, [workspaces, active_workspace]);
    const files = useMemo(
        () => (workspace?.files ?? []).filter(isV2File).map((f) => ({ id: f.id, name: f.file_name ?? f.id })),
        [workspace],
    );
    const canWrite = !!(workspace?.owned || workspace?.edit_access);

    const requested = searchParams.get("fileId");
    const fileId = requested && files.some((f) => f.id === requested) ? requested : (files[0]?.id ?? null);
    const fileName = files.find((f) => f.id === fileId)?.name ?? "";
    const otherFiles = useMemo(() => files.filter((f) => f.id !== fileId), [files, fileId]);

    const tabParam = searchParams.get("tab");
    const tab: TabValue = TABS.some((t) => t.value === tabParam) ? (tabParam as TabValue) : "design";
    const setParam = useCallback(
        (key: string, value: string) =>
            setSearchParams(
                (prev) => {
                    const next = new URLSearchParams(prev);
                    next.set(key, value);
                    return next;
                },
                { replace: true },
            ),
        [setSearchParams],
    );

    const stored = useStoredDocument(fileId);
    const [analysesVersion, setAnalysesVersion] = useState(0);

    // State shared by the rate-law and identifiability tabs.
    const [rateSource, setRateSource] = useState<RateSource | null>(null);
    const [settings, setSettings] = useState<RateFitSettings>(DEFAULT_RATE_SETTINGS);
    const [profileTarget, setProfileTarget] = useState<ProfileTarget | null>(null);

    // Reset them when the document changes (during render, not in an effect).
    const [stateFor, setStateFor] = useState(fileId);
    if (stateFor !== fileId) {
        setStateFor(fileId);
        setRateSource(null);
        setProfileTarget(null);
    }

    const ctx: AnalysisDocument | null = useMemo(
        () =>
            fileId && stored.state
                ? {
                      fileId,
                      doc: stored.state.doc,
                      revision: stored.state.revision,
                      sourceVersion: stored.state.sourceVersion,
                      canWrite,
                      reload: stored.reload,
                      currentRevision: stored.currentRevision,
                      analysesVersion,
                      analysisStored: () => setAnalysesVersion((v) => v + 1),
                  }
                : null,
        [fileId, stored.state, stored.reload, stored.currentRevision, canWrite, analysesVersion],
    );

    const onProfile = useCallback(
        (model: RateModelSpec, fit: RateFit) => {
            setProfileTarget({ model, symbols: fit.parameters.filter((p) => p.vary).map((p) => p.symbol) });
            setParam("tab", "profile");
        },
        [setParam],
    );

    const sourcePicker =
        ctx && fileId ? (
            <RateSourcePicker
                fileId={fileId}
                documentName={fileName}
                otherFiles={otherFiles}
                analysesVersion={analysesVersion}
                value={rateSource}
                onChange={setRateSource}
            />
        ) : null;

    if (!active_workspace) {
        return <div className="text-muted-foreground p-6 text-sm">Pick a workspace first.</div>;
    }

    return (
        <div className="@container/main flex flex-col gap-4 p-4 lg:p-6">
            <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-0 flex-1">
                    <h1 className="text-lg font-semibold">Analysis workbench</h1>
                    <p className="text-muted-foreground text-sm">
                        Plate design, initial rates, rate-law comparison, identifiability and simulation for one EnzymeML v2 document. Every run is stored with its
                        options; the document itself changes only when you apply or write.
                    </p>
                </div>
                <Field className="w-72">
                    <FieldLabel htmlFor="analysis-file">Document</FieldLabel>
                    <Select
                        value={fileId ?? ""}
                        onValueChange={(v) => setParam("fileId", v)}
                        disabled={files.length === 0}
                    >
                        <SelectTrigger id="analysis-file" className="w-full">
                            <SelectValue placeholder="No EnzymeML v2 documents" />
                        </SelectTrigger>
                        <SelectContent>
                            {files.map((f) => (
                                <SelectItem key={f.id} value={f.id}>
                                    {f.name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </Field>
                <Button variant="outline" size="sm" onClick={() => void stored.reload()} disabled={!fileId || stored.loading}>
                    {stored.loading ? <Spinner /> : <RefreshCw />}
                    Reload
                </Button>
                {fileId && (
                    <Button variant="ghost" size="sm" asChild>
                        <Link to={`/dash/${active_workspace}/canvas/${fileId}`}>
                            <ArrowLeft />
                            Canvas
                        </Link>
                    </Button>
                )}
            </div>

            {files.length === 0 && (
                <p className="text-muted-foreground text-sm">
                    This workspace has no EnzymeML v2 documents. Import one, build one from a plate-reader file, or{" "}
                    <Link className="underline" to={`/dash/${active_workspace}/convert`}>
                        convert a v1 document
                    </Link>
                    .
                </p>
            )}
            <ErrorBox>{stored.error}</ErrorBox>
            {!canWrite && workspace && <p className="text-muted-foreground text-xs">You have view access to this workspace: analyses run and are stored, but nothing is written to the document.</p>}

            {ctx && ctx.sourceVersion === "v1" && (
                <p className="text-sm">
                    This is an EnzymeML v1 document. The analyses work on v2 documents only.{" "}
                    <Link className="underline" to={`/dash/${active_workspace}/convert?fileId=${fileId}`}>
                        Convert it to v2
                    </Link>{" "}
                    first (the original is kept).
                </p>
            )}

            {ctx && ctx.sourceVersion === "v2" && (
                <Tabs value={tab} onValueChange={(v) => setParam("tab", v)} className="gap-4">
                    <div className="overflow-x-auto">
                        <TabsList>
                            {TABS.map((t) => (
                                <TabsTrigger key={t.value} value={t.value}>
                                    {t.label}
                                </TabsTrigger>
                            ))}
                        </TabsList>
                    </div>
                    {/* forceMount keeps each tab's inputs and results while switching */}
                    <TabsContent value="design" forceMount className="data-[state=inactive]:hidden">
                        <DesignTab key={fileId} ctx={ctx} otherFiles={otherFiles} />
                    </TabsContent>
                    <TabsContent value="rates" forceMount className="data-[state=inactive]:hidden">
                        <RatesTab key={fileId} ctx={ctx} />
                    </TabsContent>
                    <TabsContent value="ratelaws" forceMount className="data-[state=inactive]:hidden">
                        <RateLawTab key={fileId} ctx={ctx} source={rateSource} sourcePicker={sourcePicker} settings={settings} onSettings={setSettings} onProfile={onProfile} />
                    </TabsContent>
                    <TabsContent value="profile" forceMount className="data-[state=inactive]:hidden">
                        <ProfileTab
                            key={`${fileId}:${profileTarget ? JSON.stringify(profileTarget) : ""}`}
                            ctx={ctx}
                            target={profileTarget}
                            source={rateSource}
                            sourcePicker={
                                <Section title="Rate table" description="Profiles use the table chosen in the Rate laws tab, so the intervals belong to the fit you compared.">
                                    <p className="text-xs">
                                        {rateSource ? rateSource.description : "No table chosen yet."}{" "}
                                        <button type="button" className="underline" onClick={() => setParam("tab", "ratelaws")}>
                                            Change it in Rate laws
                                        </button>
                                    </p>
                                    {rateSource?.handMade && <MessageList tone="curation" items={["Hand-made table: the chain of provenance back to the raw plate data is broken."]} />}
                                </Section>
                            }
                            settings={settings}
                        />
                    </TabsContent>
                    <TabsContent value="progress" forceMount className="data-[state=inactive]:hidden">
                        <ProgressFitTab key={fileId} ctx={ctx} />
                    </TabsContent>
                    <TabsContent value="simulate" forceMount className="data-[state=inactive]:hidden">
                        <SimulateTab key={fileId} ctx={ctx} />
                    </TabsContent>
                    <TabsContent value="transforms" forceMount className="data-[state=inactive]:hidden">
                        <TransformTab key={fileId} ctx={ctx} />
                    </TabsContent>
                    <TabsContent value="import" forceMount className="data-[state=inactive]:hidden">
                        <TableImportTab key={fileId} ctx={ctx} />
                    </TabsContent>
                    <TabsContent value="history" forceMount className="data-[state=inactive]:hidden">
                        <HistoryTab key={fileId} ctx={ctx} />
                    </TabsContent>
                </Tabs>
            )}
        </div>
    );
}
