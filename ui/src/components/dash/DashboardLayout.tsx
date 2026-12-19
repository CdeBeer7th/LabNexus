import React, { useRef, useMemo, useEffect } from "react";
import { Outlet, useLocation, useNavigate, useParams } from "react-router-dom";
import { useWorkspaces } from "../../contexts/WorkspacesContext";
import { useOmexShell } from "../../contexts/OmexContext";
import { LabNexusSidebar } from "./LabNexusSidebar";
import { SiteHeader } from "@/components/dash/site-header";
import { SidebarProvider, SidebarInset } from "@/components/ui/sidebar";
import { BiochemBg } from "@/components/BiochemBg";
import { useBiochemBg } from "@/contexts/BiochemBgContext";
import { MessagingProvider } from "@/contexts/MessagingContext";
import { prefetchDashboardWhenIdle } from "@/lib/route-prefetch";
import { cn } from "@/lib/utils";

const DashboardShell: React.FC = () => {
    const { workspaces, active_workspace, setActiveWorkspace, createWorkspace } =
        useWorkspaces();
    const { clearOmexState, selectedOmexId } = useOmexShell();
    const location = useLocation();
    const navigate = useNavigate();
    const { workspaceId } = useParams<{ workspaceId?: string }>();
    const prevWorkspaceRef = useRef(active_workspace);
    const lastWorkspaceIdRef = useRef(workspaceId);
    const lastActiveWorkspaceRef = useRef(active_workspace);

    // Reset OMEX state when switching between workspaces (not on initial load)
    useEffect(() => {
        const prev = prevWorkspaceRef.current;
        prevWorkspaceRef.current = active_workspace;
        if (prev !== null && prev !== active_workspace) {
            clearOmexState();
        }
    }, [active_workspace, clearOmexState]);

    const isMyFiles = location.pathname === "/myfiles";
    const isMessages =
        location.pathname === "/messages" || location.pathname.startsWith("/messages/");

    // Sync workspaceId param and active_workspace state without fighting
    useEffect(() => {
        if (workspaceId && workspaces && active_workspace === null) {
            // Initial load from URL
            const exists = workspaces.find((ws) => ws.id === workspaceId);
            if (exists) {
                lastWorkspaceIdRef.current = workspaceId;
                lastActiveWorkspaceRef.current = workspaceId;
                setActiveWorkspace(workspaceId);
            }
        } else if (workspaceId !== lastWorkspaceIdRef.current) {
            // URL changed
            lastWorkspaceIdRef.current = workspaceId;
            if (workspaceId && workspaces) {
                const exists = workspaces.find((ws) => ws.id === workspaceId);
                if (exists && active_workspace !== workspaceId) {
                    lastActiveWorkspaceRef.current = workspaceId;
                    setActiveWorkspace(workspaceId);
                }
            } else if (!workspaceId && active_workspace !== null) {
                lastActiveWorkspaceRef.current = null;
                setActiveWorkspace(null);
            }
        } else if (active_workspace !== lastActiveWorkspaceRef.current) {
            // State changed
            lastActiveWorkspaceRef.current = active_workspace;
            if (active_workspace && active_workspace !== workspaceId) {
                const currentSubpath = location.pathname.split("/").pop();
                const validSubpaths = ["import", "canvas", "export", "convert", "analysis"];
                const targetSubpath = validSubpaths.includes(currentSubpath || "")
                    ? currentSubpath
                    : "import";

                lastWorkspaceIdRef.current = active_workspace;
                navigate(`/dash/${active_workspace}/${targetSubpath}`);
            }
        }
    }, [
        workspaceId,
        active_workspace,
        workspaces,
        location.pathname,
        navigate,
        setActiveWorkspace,
    ]);

    const activeWorkspaceData = useMemo(
        () => workspaces?.find((ws) => ws.id === active_workspace) ?? null,
        [workspaces, active_workspace],
    );

    const workspaceName = activeWorkspaceData?.name ?? null;
    const isCanvas = location.pathname.includes("/canvas");
    const activeFile = useMemo(
        () => activeWorkspaceData?.files?.find((f) => f.id === selectedOmexId) ?? null,
        [activeWorkspaceData, selectedOmexId],
    );

    const hasFiles = (activeWorkspaceData?.files?.length ?? 0) > 0;
    const isViewOnly =
        activeWorkspaceData !== null &&
        activeWorkspaceData.view_access === true &&
        activeWorkspaceData.edit_access !== true &&
        activeWorkspaceData.owned !== true;

    // One guard for the two page-access rules, so a navigation runs a single
    // effect instead of two that read the same pathname:
    //  - import / convert need edit access (convert writes a new document);
    //  - export / convert need at least one file in the workspace.
    useEffect(() => {
        if (active_workspace === null) return;
        const page = location.pathname.split("/").pop();
        const onImport = page === "import";
        const onExport = page === "export";
        const onConvert = page === "convert";

        if (isViewOnly && (onImport || onConvert)) {
            navigate(`/dash/${active_workspace}/canvas`, { replace: true });
        } else if (!hasFiles && (onExport || onConvert)) {
            navigate(`/dash/${active_workspace}/${isViewOnly ? "canvas" : "import"}`, {
                replace: true,
            });
        }
    }, [active_workspace, hasFiles, isViewOnly, location.pathname, navigate]);

    useEffect(() => prefetchDashboardWhenIdle(), []);

    const { bgVariant } = useBiochemBg();

    return (
        <SidebarProvider defaultOpen={true} className="h-svh overflow-hidden">
            <LabNexusSidebar
                workspaces={workspaces}
                activeWorkspace={active_workspace}
                setActiveWorkspace={setActiveWorkspace}
                createWorkspace={createWorkspace}
            />

            <SidebarInset className="relative min-h-0 min-w-0 overflow-x-hidden">
                <SiteHeader
                    workspaceName={workspaceName}
                    isCanvas={isCanvas}
                    isMyFiles={isMyFiles}
                    activeFileName={activeFile?.file_name ?? null}
                    activeWorkspaceId={active_workspace}
                />

                {/*
                 * A native scroll container, not a Radix ScrollArea: the only
                 * thing ScrollArea added here was a styled scrollbar, at the
                 * cost of a `display: table` measurement wrapper that broke
                 * `position: sticky` descendants (CanvasSectionNav's rail,
                 * BiochemBg's canvas) and a global CSS override to undo it.
                 *
                 * `min-h-0` is load-bearing: without it this flex item takes
                 * `min-height: auto` (min-content), grows to its content's full
                 * height, and never scrolls — SidebarInset would scroll instead,
                 * and every sticky descendant would anchor to the wrong box.
                 */}
                <div
                    className={cn(
                        "content-scroll relative z-10 min-h-0 min-w-0 flex-1",
                        isMessages ? "overflow-hidden" : "overflow-y-auto overflow-x-hidden",
                    )}
                >
                    {/*
                     * The decorative background lives *inside* the scroll content
                     * so its box tracks the full scrollable height and scrolls
                     * with the page. `min-h` keeps it filling the visible area
                     * when the content is shorter than one screen.
                     */}
                    <div
                        className={cn(
                            "@container/main relative flex min-w-0 flex-1 flex-col",
                            isMessages ? "h-full overflow-hidden" : "min-h-[calc(100svh-3.75rem)]",
                        )}
                    >
                        <BiochemBg variant={bgVariant} />
                        <div
                            className={cn(
                                "relative z-10 flex min-w-0 flex-1 flex-col px-4 py-5 lg:px-8 lg:py-7",
                                isMessages && "min-h-0",
                            )}
                        >
                            <Outlet />
                        </div>
                    </div>
                </div>
            </SidebarInset>
        </SidebarProvider>
    );
};

/**
 * The dashboard chrome with the app-wide messaging socket mounted above it, so
 * every dashboard route — canvas, files, messages — gets live delivery and the
 * sidebar's unread badge, not just /messages.
 */
const DashboardLayout: React.FC = () => (
    <MessagingProvider>
        <DashboardShell />
    </MessagingProvider>
);

export default DashboardLayout;
