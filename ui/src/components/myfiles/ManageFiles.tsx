// My files: every workspace the user owns or was given access to, and its files.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Clock, CloudOff, Crown, FileIcon, Filter, NotebookPen, RotateCw, SearchX, Users, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
    Drawer,
    DrawerContent,
    DrawerDescription,
    DrawerHeader,
    DrawerTitle,
} from "@/components/ui/drawer";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useWorkspaces, type Workspace } from "@/contexts/WorkspacesContext";
import { useLatestRequest } from "@/hooks/use-latest-request";
import { useRetained } from "@/hooks/use-retained";
import { cn } from "@/lib/utils";
import { getProtocol, isOpentronsFile, type StoredProtocol } from "@/utils/opentrons-api";
import SpectrometerSummary, { type SpectrometerUploadResult } from "../dash/SpectrometerSummary";
import ConfirmDestructiveModal from "../modals/ConfirmDestructiveModal";
import ManageAccessModal from "../modals/ManageAccessModal";
import { ProtocolSummary } from "../opentrons/ProtocolSummary";
import type { FileActions } from "./FilesTable";
import { deleteFile, downloadFile, isEnzymeMLFile, type FileRow } from "./files";
import { COLLAPSE_MS } from "./list-utils";
import { WorkspaceTable, WorkspaceTableSkeleton } from "./WorkspaceTable";

type TabId = "owned" | "shared";

type DeleteTarget =
    | { type: "workspace"; id: string; name: string; fileCount: number }
    | { type: "file"; id: string; name: string; wsName: string; fileType?: string };

type OpenFile =
    | { kind: "plate"; workspaceId: string; result: SpectrometerUploadResult }
    | { kind: "protocol"; readOnly: boolean; stored: StoredProtocol };

const HIGHLIGHT_MS = 1600;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const loadPlate = async (fileId: string): Promise<SpectrometerUploadResult> => {
    const response = await fetch(`/api/files/spectrometer/${fileId}`, { credentials: "same-origin" });
    if (!response.ok) throw new Error("Could not load spectrometer data for editing");
    return { file_id: fileId, data: await response.json() };
};

function ListMessage({
    icon,
    title,
    children,
    action,
}: {
    icon: ReactNode;
    title: string;
    children: ReactNode;
    action?: ReactNode;
}) {
    return (
        <Empty className="gap-4 py-12">
            <EmptyHeader>
                <EmptyMedia variant="icon">{icon}</EmptyMedia>
                <EmptyTitle className="text-base">{title}</EmptyTitle>
                <EmptyDescription>{children}</EmptyDescription>
            </EmptyHeader>
            {action && <EmptyContent>{action}</EmptyContent>}
        </Empty>
    );
}

const ManageFiles = () => {
    const { workspaces, loading, error, setRefresh, shareWorkspace, revokeWorkspace, deleteWorkspace } =
        useWorkspaces();
    const navigate = useNavigate();
    const refresh = useCallback(() => setRefresh(true), [setRefresh]);

    const [tab, setTab] = useState<TabId>("owned");
    const [filter, setFilter] = useState("");
    const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

    // Refresh a list that is already loaded. The provider does the first load
    // itself, so asking again here would fetch everything twice.
    const needsRefresh = useRef(workspaces !== null || error !== null);
    useEffect(() => {
        if (needsRefresh.current) refresh();
    }, [refresh]);

    // ---- Deleted rows ----
    // A deleted row collapses, then stays hidden by id, so a list that was
    // requested before the delete cannot bring it back. The list is frozen
    // while the row collapses: the refetch usually lands before it is done.
    const [leaving, setLeaving] = useState<{ id: string; list: Workspace[] } | null>(null);
    const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
    const collapseAway = (id: string, list: Workspace[]) => {
        setLeaving({ id, list });
        setTimeout(() => {
            setRemoved((prev) => new Set(prev).add(id));
            setLeaving(null);
        }, COLLAPSE_MS);
    };

    const list = leaving?.list ?? workspaces;
    const visible = useMemo(
        () =>
            list
                ?.filter((ws) => !ws.pending && !removed.has(ws.id))
                .map((ws) =>
                    ws.files.some((f) => removed.has(f.id))
                        ? { ...ws, files: ws.files.filter((f) => !removed.has(f.id)) }
                        : ws,
                ) ?? null,
        [list, removed],
    );
    const query = filter.trim().toLowerCase();
    const groups = useMemo(() => {
        const group = (owned: boolean) => {
            const all = visible?.filter((ws) => (ws.owned === true) === owned) ?? [];
            return { total: all.length, rows: query ? all.filter((ws) => ws.name.toLowerCase().includes(query)) : all };
        };
        return { owned: group(true), shared: group(false) };
    }, [visible, query]);
    const pendingInvitations = useMemo(
        () =>
            visible?.reduce((n, ws) => n + (ws.owned ? (ws.pending_invitations?.length ?? 0) : 0), 0) ?? 0,
        [visible],
    );

    // ---- Deep link ----
    // `?workspace=<id>` (the search palette) opens that workspace: right tab,
    // no filter, expanded, scrolled into view. Once per navigation, so that a
    // refresh does not scroll the page or reopen a row the user has closed.
    const [searchParams] = useSearchParams();
    const { key: locationKey } = useLocation();
    const wanted = searchParams.get("workspace");
    const [handledLink, setHandledLink] = useState<string | null>(null);
    const [focused, setFocused] = useState<{ id: string } | null>(null);
    const linked = wanted && handledLink !== locationKey ? visible?.find((ws) => ws.id === wanted) : undefined;
    if (linked) {
        setHandledLink(locationKey);
        setTab(linked.owned ? "owned" : "shared");
        setFilter("");
        setExpanded((prev) => new Set(prev).add(linked.id));
        setFocused({ id: linked.id });
    }
    useEffect(() => {
        if (!focused) return;
        const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        document
            .getElementById(`workspace-row-${focused.id}`)
            ?.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "center" });
        const timer = setTimeout(() => setFocused(null), HIGHLIGHT_MS);
        return () => clearTimeout(timer);
    }, [focused]);

    const toggle = (id: string) =>
        setExpanded((prev) => {
            const next = new Set(prev);
            if (!next.delete(id)) next.add(id);
            return next;
        });

    // ---- Opening files ----
    // Only the latest request may open the drawer, and none after leaving the page.
    const beginOpening = useLatestRequest();
    const [openingId, setOpeningId] = useState<string | null>(null);
    const [openFile, setOpenFile] = useState<OpenFile | null>(null);
    const shownFile = useRetained(openFile);
    // For callbacks that arrive after the drawer was closed or shows another file.
    const openFileId = useRef<string | null>(null);
    useEffect(() => {
        openFileId.current =
            openFile === null ? null : openFile.kind === "plate" ? openFile.result.file_id : openFile.stored.file_id;
    }, [openFile]);
    const closeFile = (fileId: string) => {
        if (openFileId.current === fileId) setOpenFile(null);
    };

    const handleOpen = async (ws: Workspace, file: FileRow) => {
        if (isEnzymeMLFile(file)) {
            navigate(`/dash/${ws.id}/canvas/${file.id}`);
            return;
        }
        const isCurrent = beginOpening();
        setOpeningId(file.id);
        try {
            const next: OpenFile = isOpentronsFile(file)
                ? { kind: "protocol", readOnly: !ws.owned && !ws.edit_access, stored: await getProtocol(file.id) }
                : { kind: "plate", workspaceId: ws.id, result: await loadPlate(file.id) };
            if (isCurrent()) setOpenFile(next);
        } catch (err) {
            if (isCurrent()) {
                toast.error(err instanceof Error ? err.message : "Could not open the file");
            }
        } finally {
            if (isCurrent()) setOpeningId(null);
        }
    };

    const [downloadingIds, setDownloadingIds] = useState<ReadonlySet<string>>(new Set());
    const handleDownload = async (file: FileRow) => {
        setDownloadingIds((prev) => new Set(prev).add(file.id));
        try {
            await downloadFile(file);
        } catch (err) {
            console.error(err);
            toast.error(`Could not download ${file.file_name ?? "the file"}`);
        } finally {
            setDownloadingIds((prev) => new Set([...prev].filter((id) => id !== file.id)));
        }
    };

    // ---- Deleting ----
    const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
    const shownDelete = useRetained(deleteTarget);
    const deletingWorkspace = shownDelete?.type === "workspace";
    const [isDeleting, setIsDeleting] = useState(false);
    const handleConfirmDelete = async () => {
        if (!deleteTarget || !workspaces) return;
        setIsDeleting(true);
        try {
            if (deleteTarget.type === "workspace") {
                await deleteWorkspace(deleteTarget.id); // refreshes and reports by itself
            } else {
                await deleteFile(deleteTarget.id);
                refresh();
                toast.success("File deleted");
            }
            collapseAway(deleteTarget.id, workspaces);
        } catch {
            if (deleteTarget.type === "file") toast.error("Failed to delete file");
        } finally {
            setIsDeleting(false);
            setDeleteTarget(null);
        }
    };

    // ---- Sharing ----
    // By id, so the dialog always shows the current list. `session` gives each
    // opening a fresh form.
    const [access, setAccess] = useState<{ id: string; session: number } | null>(null);
    const accessWorkspace = (access && visible?.find((ws) => ws.id === access.id)) || null;
    const shownAccess = useRetained(accessWorkspace);
    const accessSession = useRetained(access)?.session;
    const [isSharing, setIsSharing] = useState(false);
    const [revokeLoading, setRevokeLoading] = useState<string | null>(null);

    const handleShare = async (email: string, edit: boolean) => {
        if (!accessWorkspace) return;
        setIsSharing(true);
        try {
            await shareWorkspace(email, accessWorkspace.id, edit);
        } catch {
            /* toast handled inside shareWorkspace */
        } finally {
            setIsSharing(false);
        }
    };
    const handleRevoke = async (email: string, edit: boolean, view: boolean) => {
        if (!accessWorkspace) return;
        setRevokeLoading(email);
        try {
            await revokeWorkspace(email, accessWorkspace.id, edit, view);
        } catch {
            /* toast handled inside revokeWorkspace */
        } finally {
            setRevokeLoading(null);
        }
    };

    const fileActions: FileActions = {
        onOpen: (ws, file) => void handleOpen(ws, file),
        onDownload: (file) => void handleDownload(file),
        onDelete: (ws, file) =>
            setDeleteTarget({
                type: "file",
                id: file.id,
                name: file.file_name ?? file.id,
                wsName: ws.name,
                fileType: file.type,
            }),
        openingId,
        downloadingIds,
        leavingId: leaving?.id ?? null,
    };

    const tabs = [
        { id: "owned" as const, label: "Owned", icon: Crown },
        { id: "shared" as const, label: "Shared with me", icon: Users },
    ];

    const emptyFor = (id: TabId) => {
        if (groups[id].total > 0) {
            return (
                <ListMessage
                    icon={<SearchX />}
                    title="No matching workspaces"
                    action={
                        <Button variant="outline" size="sm" onClick={() => setFilter("")}>
                            Clear filter
                        </Button>
                    }
                >
                    No workspace name contains “{filter.trim()}”.
                </ListMessage>
            );
        }
        return id === "owned" ? (
            <ListMessage icon={<NotebookPen />} title="No workspaces yet">
                Create one from the sidebar on the dashboard.
            </ListMessage>
        ) : (
            <ListMessage icon={<Users />} title="Nothing shared with you">
                When someone shares a workspace with you, it appears here.
            </ListMessage>
        );
    };

    const footerFor = (id: TabId) => (
        <>
            <span>
                {query
                    ? `${groups[id].rows.length} of ${plural(groups[id].total, "workspace")}`
                    : plural(groups[id].total, "workspace")}
            </span>
            {loading ? (
                <span
                    role="status"
                    className="animate-in fade-in fill-mode-backwards inline-flex items-center gap-1.5 delay-300 duration-200"
                >
                    <Spinner className="size-3.5" />
                    Updating
                </span>
            ) : (
                error && (
                    <span className="text-warning inline-flex items-center gap-1.5">
                        <CloudOff className="size-3.5" />
                        Could not update the list
                        <button type="button" onClick={refresh} className="font-semibold underline underline-offset-4">
                            Try again
                        </button>
                    </span>
                )
            )}
            {id === "owned" && pendingInvitations > 0 && (
                <span className="ml-auto inline-flex items-center gap-1.5">
                    <Clock className="size-3.5" />
                    {plural(pendingInvitations, "invitation")} pending
                </span>
            )}
        </>
    );

    return (
        <TooltipProvider>
            <Tabs
                value={tab}
                onValueChange={(value) => setTab(value as TabId)}
                className="animate-in fade-in min-w-0 gap-5 duration-300 motion-reduce:animate-none"
            >
                <div className="flex flex-col gap-2">
                    <h1 className="text-[26px] font-semibold tracking-[-0.02em]">Manage &amp; Share Workspaces</h1>
                    <p className="text-muted-foreground max-w-2xl text-sm leading-relaxed">
                        Every workspace you own or have been given access to. Select one to see its files, then
                        open, download or delete them from there.
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                    <TabsList
                        aria-label="Workspace lists"
                        className="bg-sidebar relative grid w-full grid-cols-2 border p-1 group-data-[orientation=horizontal]/tabs:h-11 sm:w-auto"
                    >
                        <span
                            aria-hidden
                            className={cn(
                                "bg-card shadow-card absolute inset-y-1 left-1 w-[calc(50%-4px)] rounded-md transition-transform duration-200 ease-out motion-reduce:transition-none",
                                tab === "shared" && "translate-x-full",
                            )}
                        />
                        {tabs.map((t) => (
                            <TabsTrigger
                                key={t.id}
                                value={t.id}
                                className="text-muted-foreground h-full gap-2 px-3.5 font-semibold transition-colors group-data-[variant=default]/tabs-list:data-[state=active]:shadow-none data-[state=active]:bg-transparent dark:data-[state=active]:border-transparent dark:data-[state=active]:bg-transparent"
                            >
                                <t.icon className="size-3.5" />
                                {t.label}
                                <span className="font-data text-subtle-foreground min-w-[2ch] text-left text-xs">
                                    {visible && groups[t.id].total}
                                </span>
                            </TabsTrigger>
                        ))}
                    </TabsList>
                    <div className="relative w-full sm:w-64">
                        <Filter className="text-subtle-foreground pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2" />
                        <Input
                            placeholder="Filter workspaces…"
                            aria-label="Filter workspaces"
                            value={filter}
                            onChange={(e) => setFilter(e.target.value)}
                            onKeyDown={(e) => e.key === "Escape" && setFilter("")}
                            className="bg-card shadow-card h-9 px-8.5"
                        />
                        {filter && (
                            <button
                                type="button"
                                aria-label="Clear filter"
                                onClick={() => setFilter("")}
                                className="text-subtle-foreground hover:text-foreground focus-visible:ring-ring/50 absolute top-1/2 right-2 flex size-6 -translate-y-1/2 items-center justify-center rounded-sm outline-none focus-visible:ring-2"
                            >
                                <X className="size-3.5" />
                            </button>
                        )}
                    </div>
                </div>

                {visible === null ? (
                    error ? (
                        <div className="bg-card shadow-card rounded-xl border">
                            <ListMessage
                                icon={<CloudOff />}
                                title="Could not load your workspaces"
                                action={
                                    <Button variant="outline" size="sm" onClick={refresh}>
                                        <RotateCw />
                                        Try again
                                    </Button>
                                }
                            >
                                The server did not answer as expected. Your files are not affected.
                            </ListMessage>
                        </div>
                    ) : (
                        <WorkspaceTableSkeleton />
                    )
                ) : (
                    // Both stay mounted, so each tab keeps its sorting.
                    tabs.map((t) => (
                        <TabsContent
                            key={t.id}
                            value={t.id}
                            forceMount
                            className="animate-in fade-in min-w-0 duration-200 data-[state=inactive]:hidden motion-reduce:animate-none"
                        >
                            <WorkspaceTable
                                workspaces={groups[t.id].rows}
                                readOnly={t.id === "shared"}
                                expanded={expanded}
                                onToggle={toggle}
                                onShare={(ws) => setAccess((prev) => ({ id: ws.id, session: (prev?.session ?? accessSession ?? 0) + 1 }))}
                                onDelete={(ws) =>
                                    setDeleteTarget({
                                        type: "workspace",
                                        id: ws.id,
                                        name: ws.name,
                                        fileCount: ws.files.length,
                                    })
                                }
                                fileActions={fileActions}
                                highlightId={focused?.id ?? null}
                                empty={emptyFor(t.id)}
                                footer={footerFor(t.id)}
                            />
                        </TabsContent>
                    ))
                )}
            </Tabs>

            <ConfirmDestructiveModal
                isOpen={deleteTarget !== null}
                onClose={() => setDeleteTarget(null)}
                loading={isDeleting}
                severity={deletingWorkspace ? "cascading" : "permanent"}
                title={deletingWorkspace ? "Delete this workspace?" : "Delete this file?"}
                description={
                    deletingWorkspace
                        ? "The workspace, every file in it, and every share granted on it are removed for everyone."
                        : "The file is removed from the workspace. Documents that were created from it are not affected."
                }
                object={
                    shownDelete
                        ? {
                              name: shownDelete.name,
                              meta:
                                  shownDelete.type === "workspace"
                                      ? plural(shownDelete.fileCount, "file")
                                      : shownDelete.fileType,
                              icon: deletingWorkspace ? NotebookPen : FileIcon,
                          }
                        : undefined
                }
                consequences={
                    shownDelete?.type === "file"
                        ? [
                              { text: "This file and, if it was parsed, its structured plate data" },
                              { text: `Kept: everything else in ${shownDelete.wsName}`, kept: true },
                          ]
                        : [
                              { text: "All files and EnzymeML documents in the workspace" },
                              { text: "Access for everyone it was shared with" },
                          ]
                }
                actions={[
                    {
                        label: deletingWorkspace ? "Delete workspace" : "Delete file",
                        onClick: handleConfirmDelete,
                    },
                ]}
            />

            {shownAccess && (
                <ManageAccessModal
                    key={accessSession}
                    isOpen={accessWorkspace !== null}
                    onClose={() => setAccess(null)}
                    workspace={shownAccess}
                    onShare={handleShare}
                    shareLoading={isSharing}
                    handleRevokeAccess={handleRevoke}
                    revokeLoading={revokeLoading}
                />
            )}

            {/* Plate reader data or an Opentrons protocol */}
            <Drawer
                open={openFile !== null}
                onOpenChange={(open) => !open && setOpenFile(null)}
                direction="bottom"
            >
                <DrawerContent className="border-border flex h-[85vh] flex-col border-x data-[vaul-drawer-direction=bottom]:max-h-[85vh]">
                    <DrawerHeader className="sr-only">
                        <DrawerTitle>
                            {shownFile?.kind === "protocol" ? "Opentrons protocol" : "Review & edit spectrometer data"}
                        </DrawerTitle>
                        <DrawerDescription>
                            {shownFile?.kind === "protocol"
                                ? "Validity, metadata, deck, liquids and final well contents of the protocol."
                                : "Review parsed well data, edit metadata, exclude outlier wells, or delete the file."}
                        </DrawerDescription>
                    </DrawerHeader>
                    <div className="content-scroll border-border-soft mx-4 mt-1 mb-4 min-h-0 flex-1 overflow-y-auto rounded-lg border p-5">
                        {shownFile?.kind === "plate" && (
                            <SpectrometerSummary
                                key={shownFile.result.file_id}
                                result={shownFile.result}
                                workspaceId={shownFile.workspaceId}
                                onClose={() => setOpenFile(null)}
                                onSaved={() => {
                                    refresh();
                                    toast.success("Changes saved");
                                }}
                                onDeleted={() => {
                                    closeFile(shownFile.result.file_id);
                                    refresh();
                                    if (workspaces) collapseAway(shownFile.result.file_id, workspaces);
                                }}
                                onDocCreated={refresh}
                            />
                        )}
                        {shownFile?.kind === "protocol" && (
                            <div className="mx-auto max-w-4xl">
                                <ProtocolSummary
                                    key={shownFile.stored.file_id}
                                    protocol={shownFile.stored}
                                    readOnly={shownFile.readOnly}
                                    onUpdated={(stored) =>
                                        setOpenFile((prev) =>
                                            prev?.kind === "protocol" && prev.stored.file_id === stored.file_id
                                                ? { ...prev, stored }
                                                : prev,
                                        )
                                    }
                                    onDocumentWritten={(result) => {
                                        refresh();
                                        // Closed while it was being written: don't pull the user away.
                                        if (openFileId.current !== shownFile.stored.file_id) return;
                                        setOpenFile(null);
                                        navigate(`/dash/${result.workspace_id}/canvas/${result.file_id}`);
                                    }}
                                />
                            </div>
                        )}
                    </div>
                </DrawerContent>
            </Drawer>
        </TooltipProvider>
    );
};

export default ManageFiles;
