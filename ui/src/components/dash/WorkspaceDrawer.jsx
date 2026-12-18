import React, { useState, useMemo, useCallback, memo } from "react";
import { Link, useLocation } from "react-router-dom";
import {
    ArrowRightLeft,
    Crown,
    Download,
    Eye,
    FolderPlus,
    PenLine,
    Pencil,
    Plus,
    Search,
    Upload,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { prefetch } from "@/lib/route-prefetch";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import {
    SidebarMenu,
    SidebarMenuItem,
    SidebarMenuButton,
    SidebarMenuSkeleton,
    SidebarMenuSub,
    SidebarMenuSubButton,
    SidebarMenuSubItem,
    SidebarGroupLabel,
    SidebarSeparator,
    useSidebar,
} from "@/components/ui/sidebar";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "@/components/ui/tooltip";

// Deterministic identity colour per workspace (a dot beside the name when
// expanded, the letter tile's ground when collapsed). Identity, not state —
// so these stay off the semantic tokens on purpose.
const WORKSPACE_COLORS = [
    "bg-blue-600",
    "bg-emerald-600",
    "bg-violet-600",
    "bg-amber-600",
    "bg-rose-600",
    "bg-cyan-600",
    "bg-indigo-600",
    "bg-teal-600",
    "bg-orange-600",
    "bg-pink-600",
];

function colorForName(name) {
    let hash = 0;
    for (let i = 0; i < name.length; i++) {
        hash = name.charCodeAt(i) + ((hash << 5) - hash);
    }
    return WORKSPACE_COLORS[Math.abs(hash) % WORKSPACE_COLORS.length];
}

const ACCESS_CONFIG = {
    owned: { icon: Crown, iconClass: "text-brand" },
    edit: { icon: Pencil, iconClass: "text-subtle-foreground" },
    view: { icon: Eye, iconClass: "text-subtle-foreground" },
};

const TOOLTIP_SUFFIX = {
    owned: "",
    edit: " — edit access",
    view: " — view only",
};

const SECTION_DESCRIPTIONS = {
    owned: "Workspaces you created and fully control",
    edit: "Workspaces shared with you for editing",
    view: "Workspaces you can view but not edit",
};

const NAV_ITEMS = [
    { key: "import", icon: Upload, label: "Import", path: (id) => `/dash/${id}/import`, viewOnly: false },
    { key: "convert", icon: ArrowRightLeft, label: "Convert", path: (id) => `/dash/${id}/convert`, viewOnly: false, requireV1Files: true },
    { key: "canvas", icon: PenLine, label: "Canvas", path: (id) => `/dash/${id}/canvas`, viewOnly: true },
    { key: "analysis", icon: Search, label: "Analysis", badge: "BETA", path: (id) => `/dash/${id}/analysis`, viewOnly: true, requireFiles: true },
    { key: "export", icon: Download, label: "Export", path: (id) => `/dash/${id}/export`, viewOnly: false, requireFiles: true },
];

// Not "EnzymeMLV2 *" and either flagged is_enzymeml or a known v1 spec_type —
// same convention ConvertPage/ExportPage/ManageFiles use to tell v1 and v2
// stored files apart.
const V1_ENZYMEML_TYPES = new Set([
    "enzymeml",
    "fresh_enzymeml",
    "EnzymeML Omex",
    "EnzymeMLV1 Omex",
    "EnzymeML Definition",
    "EnzymeMLV1 JSON",
]);

function hasV1EnzymeMLFile(workspace) {
    return (workspace.files || []).some((f) => {
        const type = f.type ?? "";
        if (type.startsWith("EnzymeMLV2")) return false;
        return f.is_enzymeml === true || V1_ENZYMEML_TYPES.has(type);
    });
}

// Derive per-route active flags from the current pathname once, so they can be
// passed down to the memoized WorkspaceItem as primitives (booleans). Reading
// useLocation() directly inside the memoized item would defeat memoization and
// re-render every item on every navigation.
function computeActiveMap(pathname, id) {
    return {
        import: pathname === `/dash/${id}/import` || pathname === "/dash/import",
        canvas: pathname.startsWith(`/dash/${id}/canvas`) || pathname === "/dash/canvas",
        analysis: pathname === `/dash/${id}/analysis` || pathname === "/dash/analysis",
        convert: pathname === `/dash/${id}/convert` || pathname === "/dash/convert",
        export: pathname === `/dash/${id}/export` || pathname === "/dash/export",
    };
}

const WorkspaceItem = memo(
    ({ workspace, isActive, onSelect, accessType = "owned", activeImport, activeCanvas, activeAnalysis, activeConvert, activeExport }) => {
        const isViewOnly = accessType === "view";
        const isPending = workspace.pending === true;
        const hasFiles = (workspace.files?.length ?? 0) > 0;
        const enzymemlCount = (workspace.files ?? []).filter((f) => f.is_enzymeml).length;
        const hasV1Files = hasV1EnzymeMLFile(workspace);
        const badge = ACCESS_CONFIG[accessType];
        const tooltipText = workspace.name + TOOLTIP_SUFFIX[accessType];
        const activeByKey = { import: activeImport, canvas: activeCanvas, analysis: activeAnalysis, convert: activeConvert, export: activeExport };

        const visibleNavItems = NAV_ITEMS.filter((item) => {
            if (!item.viewOnly && isViewOnly) return false;
            if (item.requireFiles && !hasFiles) return false;
            if (item.requireV1Files && !hasV1Files) return false;
            return true;
        });

        return (
            <Collapsible asChild open={isActive} className="group/collapsible">
                <SidebarMenuItem
                    className={cn(
                        // The active workspace becomes a card: the name row is
                        // its top edge and Import/Canvas/Export sit inside it,
                        // in both the expanded and the icon-rail state.
                        isActive &&
                            "bg-card rounded-lg border p-1 shadow-card group-data-[collapsible=icon]:border-0 group-data-[collapsible=icon]:p-0",
                        isPending && "pointer-events-none opacity-60",
                    )}
                >
                    <SidebarMenuButton
                        isActive={isActive}
                        tooltip={tooltipText}
                        onClick={() => onSelect(workspace.id)}
                        aria-disabled={isPending || undefined}
                        className={cn(
                            "h-9 cursor-pointer rounded-md text-sm",
                            "group-data-[collapsible=icon]:overflow-visible group-data-[collapsible=icon]:p-1!",
                            isActive
                                ? "font-semibold hover:bg-transparent data-[active=true]:bg-transparent"
                                : "text-muted-foreground",
                        )}
                    >
                        {/* Identity: a dot when expanded, the letter tile with
                            collapsed-mode badges when the sidebar is a rail. */}
                        <div className="relative flex shrink-0 items-center justify-center">
                            {isPending ? (
                                <Spinner className="size-3.5" />
                            ) : (
                                <>
                                    <span
                                        aria-hidden
                                        className={cn(
                                            "size-1.5 rounded-full group-data-[collapsible=icon]:hidden",
                                            colorForName(workspace.name),
                                        )}
                                    />
                                    <span
                                        className={cn(
                                            "hidden size-6 items-center justify-center rounded-md text-[11px] font-semibold text-white shadow-sm group-data-[collapsible=icon]:flex",
                                            colorForName(workspace.name),
                                        )}
                                    >
                                        {workspace.name.charAt(0).toUpperCase()}
                                    </span>
                                </>
                            )}
                            {hasFiles && (
                                <span className="bg-primary text-primary-foreground absolute -top-1 -right-1 hidden h-3.5 min-w-3.5 items-center justify-center rounded-full px-0.5 text-[9px] leading-none font-bold group-data-[collapsible=icon]:flex">
                                    {workspace.files.length > 9 ? "9+" : workspace.files.length}
                                </span>
                            )}
                            {badge && (
                                <span className="bg-card border-border absolute -right-1 -bottom-1 hidden size-3.5 items-center justify-center rounded-full border group-data-[collapsible=icon]:flex">
                                    <badge.icon className={cn("size-2", badge.iconClass)} />
                                </span>
                            )}
                        </div>
                        <span className="truncate group-data-[collapsible=icon]:hidden">
                            {workspace.name}
                        </span>
                        {isPending ? (
                            <span className="text-subtle-foreground ml-auto text-[11px] group-data-[collapsible=icon]:hidden">
                                Creating…
                            </span>
                        ) : (
                            hasFiles && (
                                <span
                                    className="font-data text-subtle-foreground ml-auto text-xs group-data-[collapsible=icon]:hidden"
                                    title={`${enzymemlCount} EnzymeML document${enzymemlCount === 1 ? "" : "s"} · ${workspace.files.length} file${workspace.files.length === 1 ? "" : "s"}`}
                                >
                                    {enzymemlCount}
                                </span>
                            )
                        )}
                    </SidebarMenuButton>

                    {/* Collapsed-mode nav icons — visible only when this workspace is
                        active. Full-width border-t so the seam lines up with the
                        card edges, same as the expanded sub-nav divider. */}
                    {isActive && (
                        <SidebarMenu className="border-border-soft hidden items-center border-t py-1 group-data-[collapsible=icon]:flex">
                            {visibleNavItems.map(({ key, icon: Icon, label, badge: itemBadge, path }) => (
                                <SidebarMenuItem key={key}>
                                    <SidebarMenuButton
                                        asChild
                                        tooltip={itemBadge ? `${label} · ${itemBadge}` : label}
                                        isActive={activeByKey[key]}
                                        className={cn(
                                            "text-muted-foreground cursor-pointer [&>svg]:size-3.5 [&>svg]:text-current",
                                            "data-[active=true]:bg-primary data-[active=true]:text-primary-foreground data-[active=true]:hover:bg-primary data-[active=true]:hover:text-primary-foreground",
                                        )}
                                    >
                                        <Link to={path(workspace.id)} onPointerEnter={() => prefetch(key)}>
                                            <Icon />
                                            <span className="sr-only">
                                                {itemBadge ? `${label} (${itemBadge})` : label}
                                            </span>
                                        </Link>
                                    </SidebarMenuButton>
                                </SidebarMenuItem>
                            ))}
                        </SidebarMenu>
                    )}

                    <CollapsibleContent>
                        {/* The card already encloses these rows, so no left rule —
                            just a seam under the name row. */}
                        <SidebarMenuSub className="border-border-soft mx-0 mt-0 mb-0 translate-x-0 gap-0.5 border-t border-l-0 px-0 pt-1 pb-0">
                            {visibleNavItems.map(({ key, icon: Icon, label, badge: itemBadge, path }) => (
                                <SidebarMenuSubItem key={key}>
                                    <SidebarMenuSubButton
                                        asChild
                                        isActive={activeByKey[key]}
                                        className={cn(
                                            "text-muted-foreground h-8 cursor-pointer gap-2.5 rounded-md px-2 text-sm [&>svg]:text-current",
                                            "data-[active=true]:bg-primary data-[active=true]:text-primary-foreground data-[active=true]:font-semibold data-[active=true]:hover:bg-primary data-[active=true]:hover:text-primary-foreground",
                                        )}
                                    >
                                        <Link to={path(workspace.id)} onPointerEnter={() => prefetch(key)}>
                                            <Icon className="size-3.5" />
                                            <span className="truncate">{label}</span>
                                            {itemBadge && (
                                                <Badge
                                                    variant="outline"
                                                    className={cn(
                                                        "ml-auto h-4 px-1.5 py-0 text-[9px] font-semibold tracking-wider uppercase",
                                                        activeByKey[key]
                                                            ? "border-primary-foreground/30 bg-primary-foreground/15 text-primary-foreground"
                                                            : "border-brand/30 bg-brand-wash text-brand",
                                                    )}
                                                >
                                                    {itemBadge}
                                                </Badge>
                                            )}
                                        </Link>
                                    </SidebarMenuSubButton>
                                </SidebarMenuSubItem>
                            ))}
                        </SidebarMenuSub>
                    </CollapsibleContent>
                </SidebarMenuItem>
            </Collapsible>
        );
    },
);

const WorkspaceSection = memo(
    ({ title, workspaces, activeWorkspace, onSelect, accessType }) => {
        const location = useLocation();

        if (!workspaces || workspaces.length === 0) return null;

        const badge = ACCESS_CONFIG[accessType];
        const description = SECTION_DESCRIPTIONS[accessType];

        return (
            <>
                {accessType !== "owned" && (
                    <SidebarSeparator className="mx-auto my-1 hidden w-4 group-data-[collapsible=icon]:block" />
                )}
                <TooltipProvider>
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <SidebarGroupLabel className="text-subtle-foreground h-8 cursor-default px-2 text-xs font-semibold select-none">
                                {title}
                            </SidebarGroupLabel>
                        </TooltipTrigger>
                        <TooltipContent side="right" className="max-w-[200px] text-xs">
                            <p className="font-medium">{title}</p>
                            <p className="text-muted-foreground mt-0.5">{description}</p>
                        </TooltipContent>
                    </Tooltip>
                    {badge && (
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <div
                                    role="img"
                                    aria-label={title}
                                    className="hidden h-8 shrink-0 items-center justify-center group-data-[collapsible=icon]:flex"
                                >
                                    <badge.icon className={cn("size-4 opacity-70", badge.iconClass)} />
                                </div>
                            </TooltipTrigger>
                            <TooltipContent side="right" className="max-w-[200px] text-xs">
                                <p className="font-medium">{title}</p>
                                <p className="text-muted-foreground mt-0.5">{description}</p>
                            </TooltipContent>
                        </Tooltip>
                    )}
                </TooltipProvider>
                <SidebarMenu className="gap-1">
                    {workspaces.map((workspace) => {
                        const active = computeActiveMap(location.pathname, workspace.id);
                        return (
                            <WorkspaceItem
                                key={workspace.id}
                                workspace={workspace}
                                isActive={activeWorkspace === workspace.id}
                                onSelect={onSelect}
                                accessType={accessType}
                                activeImport={active.import}
                                activeCanvas={active.canvas}
                                activeAnalysis={active.analysis}
                                activeConvert={active.convert}
                                activeExport={active.export}
                            />
                        );
                    })}
                </SidebarMenu>
            </>
        );
    },
);

// Shared create-workspace controls — used by both the empty state and the
// populated owned group so the markup stays in one place.
const CreateWorkspaceForm = memo(({ value, onChange, onCreate }) => (
    <div className="flex gap-1.5">
        <Input
            placeholder="New workspace"
            aria-label="New workspace name"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && onCreate()}
            className="bg-card h-8 min-w-0 flex-1 text-[13px]"
        />
        <Button
            size="icon-sm"
            variant="outline"
            aria-label="Create workspace"
            title="Create workspace (Enter)"
            onClick={onCreate}
            disabled={!value.trim()}
            className={cn(
                "shrink-0 transition-colors",
                value.trim() && "border-brand/60 text-brand hover:bg-brand-wash hover:text-brand",
            )}
        >
            <Plus className="size-3.5" />
        </Button>
    </div>
));

// Collapsed (icon-only) create-workspace button — expands the sidebar on click.
const CollapsedCreateButton = memo(({ onExpand }) => (
    <SidebarMenu>
        <SidebarMenuItem>
            <SidebarMenuButton
                tooltip="Create workspace"
                onClick={onExpand}
                className="cursor-pointer"
            >
                <Plus />
                <span className="group-data-[collapsible=icon]:hidden">Create</span>
            </SidebarMenuButton>
        </SidebarMenuItem>
    </SidebarMenu>
));

// Stacks the expanded form and the collapsed icon button in the same grid
// cell so collapsing the sidebar crossfades between them instead of
// instantly swapping two elements with very different heights. `inert` pulls
// whichever one is faded out of the tab order and AT tree.
const CreateWorkspaceControl = memo(({ value, onChange, onCreate, onExpand, collapsed, className }) => (
    <div className={cn("relative grid", className)}>
        <div
            inert={collapsed}
            className={cn(
                "col-start-1 row-start-1 self-start transition-opacity duration-200 ease-linear",
                "group-data-[collapsible=icon]:pointer-events-none group-data-[collapsible=icon]:opacity-0",
            )}
        >
            <CreateWorkspaceForm value={value} onChange={onChange} onCreate={onCreate} />
        </div>
        <div
            inert={!collapsed}
            className={cn(
                "pointer-events-none col-start-1 row-start-1 self-start opacity-0 transition-opacity duration-200 ease-linear",
                "group-data-[collapsible=icon]:pointer-events-auto group-data-[collapsible=icon]:opacity-100",
            )}
        >
            <CollapsedCreateButton onExpand={onExpand} />
        </div>
    </div>
));

/** Workspace-shaped placeholder while the list is still loading. */
const WorkspaceListSkeleton = () => (
    <div className="mt-1 flex flex-col gap-1" aria-busy="true" aria-label="Loading workspaces">
        <div className="text-subtle-foreground h-8 px-2 text-xs font-semibold group-data-[collapsible=icon]:hidden">
            My Workspaces
        </div>
        <SidebarMenuSkeleton showIcon className="h-9" />
        <SidebarMenuSkeleton showIcon className="h-9" />
        <SidebarMenuSkeleton showIcon className="h-9" />
        <SidebarMenuSkeleton showIcon className="h-9" />
    </div>
);

const WorkspaceSections = ({
    workspaces,
    activeWorkspace,
    setActiveWorkspace,
    createWorkspace,
}) => {
    const [newWorkspaceName, setNewWorkspaceName] = useState("");
    const { setOpen, state } = useSidebar();
    const collapsed = state === "collapsed";

    const ownedWorkspaces = useMemo(
        () => workspaces?.filter((w) => w.owned === true) || [],
        [workspaces],
    );
    const editableWorkspaces = useMemo(
        () => workspaces?.filter((w) => w.edit_access === true) || [],
        [workspaces],
    );
    const viewableWorkspaces = useMemo(
        () =>
            workspaces?.filter(
                (w) => w.view_access === true && w.edit_access === false,
            ) || [],
        [workspaces],
    );

    const hasAny =
        ownedWorkspaces.length > 0 ||
        editableWorkspaces.length > 0 ||
        viewableWorkspaces.length > 0;

    const handleSelect = useCallback(
        (workspaceId) => {
            setActiveWorkspace(workspaceId);
        },
        [setActiveWorkspace],
    );

    const handleCreate = useCallback(() => {
        if (newWorkspaceName.trim()) {
            createWorkspace(newWorkspaceName.trim());
            setNewWorkspaceName("");
        }
    }, [newWorkspaceName, createWorkspace]);

    const handleExpand = useCallback(() => setOpen(true), [setOpen]);

    if (!workspaces) return <WorkspaceListSkeleton />;

    if (!hasAny) {
        return (
            <div className="animate-in fade-in flex flex-col gap-4 duration-300">
                <div className="text-muted-foreground flex flex-1 flex-col items-center justify-center gap-3 px-4 py-6 group-data-[collapsible=icon]:hidden">
                    <FolderPlus className="text-subtle-foreground size-7" />
                    <div className="flex flex-col items-center gap-1">
                        <p className="text-foreground text-[13px] font-semibold">No workspaces yet</p>
                        <p className="text-subtle-foreground max-w-[170px] text-center text-xs leading-relaxed">
                            Create a workspace below to start organising your experimental data.
                        </p>
                    </div>
                </div>

                <CreateWorkspaceControl
                    value={newWorkspaceName}
                    onChange={setNewWorkspaceName}
                    onCreate={handleCreate}
                    onExpand={handleExpand}
                    collapsed={collapsed}
                />
            </div>
        );
    }

    return (
        <div className="mt-1 flex flex-col gap-1">
            <WorkspaceSection
                title="My Workspaces"
                workspaces={ownedWorkspaces}
                activeWorkspace={activeWorkspace}
                onSelect={handleSelect}
                accessType="owned"
            />

            <CreateWorkspaceControl
                value={newWorkspaceName}
                onChange={setNewWorkspaceName}
                onCreate={handleCreate}
                onExpand={handleExpand}
                collapsed={collapsed}
                className="mt-2 group-data-[collapsible=icon]:mt-0"
            />

            {(editableWorkspaces.length > 0 || viewableWorkspaces.length > 0) && (
                <>
                    <WorkspaceSection
                        title="Edit Access"
                        workspaces={editableWorkspaces}
                        activeWorkspace={activeWorkspace}
                        onSelect={handleSelect}
                        accessType="edit"
                    />
                    <WorkspaceSection
                        title="View Access"
                        workspaces={viewableWorkspaces}
                        activeWorkspace={activeWorkspace}
                        onSelect={handleSelect}
                        accessType="view"
                    />
                </>
            )}
        </div>
    );
};

export default WorkspaceSections;
