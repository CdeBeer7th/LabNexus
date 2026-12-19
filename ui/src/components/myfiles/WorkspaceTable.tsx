// One tab's workspaces: sortable rows that expand to the files inside.
import { useMemo, useState, type ReactNode } from "react";
import {
    ChevronRight,
    Clock,
    Copy,
    Crown,
    Eye,
    MoreHorizontal,
    Pencil,
    ShareIcon,
    TrashIcon,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import type { Workspace } from "@/contexts/WorkspacesContext";
import { cn } from "@/lib/utils";
import { FilesTable, type FileActions } from "./FilesTable";
import { nextSort, sortBy, timeValue, type Sort } from "./list-utils";
import { Collapse, DateCell, SortHead } from "./shared";

/** Last modified and the access label join at 42rem of table width, shares at 56rem. */
const WORKSPACE_COLS =
    "grid grid-cols-[24px_minmax(0,1fr)_52px_24px_28px] items-center gap-x-3 px-4 @2xl:gap-x-5 @2xl:grid-cols-[24px_minmax(0,1fr)_60px_120px_104px_28px] @4xl:grid-cols-[24px_minmax(0,1fr)_60px_130px_170px_104px_28px]";
const FROM_2XL = "hidden @2xl:flex";
const FROM_4XL = "hidden @4xl:flex";
const CARD = "bg-card @container flex min-w-0 flex-col overflow-hidden rounded-xl border shadow-card";

type WorkspaceSortKey = "name" | "files" | "last_modified";

function latestModified(ws: Workspace): string | undefined {
    return [ws.last_modified, ...ws.files.map((f) => f.last_modified)].reduce(
        (latest, value) => ((timeValue(value) ?? -1) > (timeValue(latest) ?? -1) ? value : latest),
        undefined,
    );
}

const workspaceSortValue = (ws: Workspace, key: WorkspaceSortKey) => {
    if (key === "files") return ws.files.length;
    return key === "name" ? ws.name : timeValue(latestModified(ws));
};

function shareSummary(ws: Workspace & { edit_emails?: string[]; view_emails?: string[] }) {
    if (!ws.owned) {
        return { label: ws.owner ? `Shared by ${ws.owner}` : "Shared with you", muted: false, pending: 0 };
    }
    const accepted = (ws.edit_emails?.length ?? 0) + (ws.view_emails?.length ?? 0);
    const pending = ws.pending_invitations?.length ?? 0;
    if (accepted + pending === 0) return { label: "Not shared", muted: true, pending };
    return { label: `${accepted} ${accepted === 1 ? "person" : "people"}`, muted: false, pending };
}

/** Access chip — wash + ink, opaque `bg-card` ground so it never sits wash-on-wash. */
function AccessChip({ ws }: { ws: Workspace }) {
    const spec = ws.owned
        ? { icon: Crown, label: "Owner", cls: "text-brand" }
        : ws.edit_access
          ? { icon: Pencil, label: "Can edit", cls: "text-success" }
          : { icon: Eye, label: "View only", cls: "text-warning" };
    return (
        <span
            title={spec.label}
            className={cn(
                "bg-card ring-state inline-flex h-5.5 items-center gap-1 rounded-sm px-1.5 text-xs font-semibold whitespace-nowrap @2xl:px-2",
                spec.cls,
            )}
        >
            <spec.icon className="size-3" />
            <span className="sr-only @2xl:not-sr-only">{spec.label}</span>
        </span>
    );
}

const copyId = (id: string) =>
    navigator.clipboard.writeText(id).then(
        () => toast.success("Workspace ID copied"),
        () => toast.error("Could not copy the workspace ID"),
    );

export function WorkspaceTable({
    workspaces,
    readOnly,
    expanded,
    onToggle,
    onShare,
    onDelete,
    fileActions,
    highlightId,
    empty,
    footer,
}: {
    workspaces: Workspace[];
    readOnly: boolean;
    expanded: ReadonlySet<string>;
    onToggle: (id: string) => void;
    onShare: (ws: Workspace) => void;
    onDelete: (ws: Workspace) => void;
    fileActions: FileActions;
    highlightId: string | null;
    empty: ReactNode;
    footer: ReactNode;
}) {
    const [sort, setSort] = useState<Sort<WorkspaceSortKey>>(null);
    const rows = useMemo(() => sortBy(workspaces, sort, workspaceSortValue), [workspaces, sort]);
    const onSort = (key: WorkspaceSortKey) => setSort((prev) => nextSort(prev, key));

    return (
        <div className={CARD}>
            <div role="table" aria-label={readOnly ? "Workspaces shared with me" : "Owned workspaces"}>
                <div
                    role="row"
                    className={cn(WORKSPACE_COLS, "bg-sidebar text-subtle-foreground h-10.5 border-b text-xs font-semibold")}
                >
                    <span role="columnheader">
                        <span className="sr-only">Show files</span>
                    </span>
                    <SortHead label="Name" column="name" sort={sort} onSort={onSort} />
                    <SortHead label="Files" column="files" sort={sort} onSort={onSort} className="justify-end" />
                    <SortHead label="Last modified" column="last_modified" sort={sort} onSort={onSort} className={FROM_2XL} />
                    <span role="columnheader" className={FROM_4XL}>
                        Shares
                    </span>
                    <span role="columnheader">
                        <span className="sr-only @2xl:not-sr-only">Access</span>
                    </span>
                    <span role="columnheader">
                        <span className="sr-only">Actions</span>
                    </span>
                </div>

                {rows.map((ws) => {
                    const open = expanded.has(ws.id);
                    const shares = shareSummary(ws);
                    return (
                        <Collapse key={ws.id} open={fileActions.leavingId !== ws.id}>
                            <div
                                role="row"
                                id={`workspace-row-${ws.id}`}
                                onClick={() => onToggle(ws.id)}
                                className={cn(
                                    WORKSPACE_COLS,
                                    "border-border-soft hover:bg-raised h-13 cursor-pointer border-b transition-colors duration-200",
                                    open && "bg-raised",
                                    highlightId === ws.id && "bg-brand-wash hover:bg-brand-wash duration-700",
                                )}
                            >
                                <span role="cell">
                                    <button
                                        type="button"
                                        aria-expanded={open}
                                        aria-controls={`workspace-files-${ws.id}`}
                                        aria-label={`Files in ${ws.name}`}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            onToggle(ws.id);
                                        }}
                                        className="text-subtle-foreground hover:text-foreground focus-visible:ring-ring/50 flex size-6 items-center justify-center rounded-sm outline-none focus-visible:ring-2"
                                    >
                                        <ChevronRight
                                            className={cn(
                                                "size-4 transition-transform duration-200 ease-out motion-reduce:transition-none",
                                                open && "rotate-90",
                                            )}
                                        />
                                    </button>
                                </span>
                                <span role="cell" className="truncate text-sm font-semibold" title={ws.name}>
                                    {ws.name}
                                </span>
                                <span role="cell" className="font-data text-muted-foreground text-right text-[13px]">
                                    {ws.files.length}
                                </span>
                                <DateCell value={latestModified(ws)} className={FROM_2XL} />
                                <span
                                    role="cell"
                                    className={cn(
                                        FROM_4XL,
                                        "min-w-0 items-center gap-1.5 text-xs",
                                        shares.muted ? "text-subtle-foreground" : "text-muted-foreground",
                                    )}
                                >
                                    <span className="truncate" title={shares.label}>
                                        {shares.label}
                                    </span>
                                    {shares.pending > 0 && (
                                        <span
                                            className="text-warning inline-flex shrink-0 items-center gap-1"
                                            title={`${shares.pending} invitation${shares.pending === 1 ? "" : "s"} pending`}
                                        >
                                            <Clock className="size-3" />
                                            {shares.pending}
                                        </span>
                                    )}
                                </span>
                                <span role="cell">
                                    <AccessChip ws={ws} />
                                </span>
                                {/* Menu clicks bubble here through the React tree, not only the DOM. */}
                                <span role="cell" onClick={(e) => e.stopPropagation()}>
                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <Button
                                                variant="ghost"
                                                size="icon-xs"
                                                className="text-subtle-foreground hover:text-foreground size-7"
                                                aria-label={`Actions for ${ws.name}`}
                                            >
                                                <MoreHorizontal className="size-4" />
                                            </Button>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="end">
                                            <DropdownMenuItem onSelect={() => void copyId(ws.id)}>
                                                <Copy className="size-4" />
                                                Copy workspace ID
                                            </DropdownMenuItem>
                                            {!readOnly && (
                                                <>
                                                    <DropdownMenuItem onSelect={() => onShare(ws)}>
                                                        <ShareIcon className="size-4" />
                                                        Share &amp; manage access
                                                    </DropdownMenuItem>
                                                    <DropdownMenuSeparator />
                                                    <DropdownMenuItem
                                                        className="text-danger focus:text-danger"
                                                        onSelect={() => onDelete(ws)}
                                                    >
                                                        <TrashIcon className="size-4" />
                                                        Delete workspace
                                                    </DropdownMenuItem>
                                                </>
                                            )}
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                </span>
                            </div>
                            <Collapse open={open} id={`workspace-files-${ws.id}`}>
                                <div className="border-border-soft bg-raised border-b px-3 pt-1 pb-4 @2xl:pr-4 @2xl:pl-15">
                                    <FilesTable workspace={ws} readOnly={readOnly} actions={fileActions} />
                                </div>
                            </Collapse>
                        </Collapse>
                    );
                })}
            </div>
            {rows.length === 0 && empty}
            <div className="bg-sidebar text-subtle-foreground -mt-px flex min-h-10 items-center gap-3 border-t px-4 py-2 text-[13px]">
                {footer}
            </div>
        </div>
    );
}

/** Same grid as the real rows, and invisible for the first moments so a fast load never flashes it. */
export function WorkspaceTableSkeleton() {
    return (
        <div
            className={cn(CARD, "animate-in fade-in fill-mode-backwards delay-150 duration-200 motion-reduce:animate-none")}
            role="status"
            aria-label="Loading workspaces"
        >
            <div className="bg-sidebar h-10.5 border-b" />
            {["w-48", "w-36", "w-56", "w-40"].map((width) => (
                <div key={width} className={cn(WORKSPACE_COLS, "border-border-soft h-13 border-b")}>
                    <Skeleton className="size-4" />
                    <Skeleton className={cn("h-4 max-w-full", width)} />
                    <Skeleton className="ml-auto h-4 w-5" />
                    <Skeleton className={cn(FROM_2XL, "h-4 w-24")} />
                    <Skeleton className={cn(FROM_4XL, "h-4 w-20")} />
                    <Skeleton className="h-5.5 w-6 rounded-sm @2xl:w-20" />
                    <span />
                </div>
            ))}
            <div className="bg-sidebar -mt-px h-10 border-t" />
        </div>
    );
}
