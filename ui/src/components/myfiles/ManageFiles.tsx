import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
    type ColumnDef,
    type ColumnFiltersState,
    type SortingState,
    type ExpandedState,
    flexRender,
    getCoreRowModel,
    getFilteredRowModel,
    getSortedRowModel,
    getExpandedRowModel,
    useReactTable,
} from "@tanstack/react-table";
import {
    ArrowUpDown,
    ChevronRight,
    Clock,
    Crown,
    DownloadIcon,
    Eye,
    FileArchive,
    FileIcon,
    FileJson,
    Filter,
    Info,
    MoreHorizontal,
    NotebookPen,
    PencilLine,
    Pencil,
    ShareIcon,
    Table2,
    TrashIcon,
    Users,
} from "lucide-react";
import { toast } from "sonner";
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "@/components/ui/tooltip";
import {
    Drawer,
    DrawerContent,
    DrawerHeader,
    DrawerTitle,
    DrawerDescription,
} from "@/components/ui/drawer";

import { useWorkspaces, type Workspace } from "../../contexts/WorkspacesContext";
import ConfirmDestructiveModal from "../modals/ConfirmDestructiveModal";
import ManageAccessModal from "../modals/ManageAccessModal";
import SpectrometerSummary, {
    type SpectrometerUploadResult,
} from "../dash/SpectrometerSummary";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

// ---------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------

const downloadFile = async (file: { id: string; file_name?: string }) => {
    try {
        const response = await fetch("/api/files/download", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({ file_id: file.id }),
        });
        if (!response.ok) throw new Error(`Download failed: ${response.statusText}`);
        const blob = await response.blob();
        const link = document.createElement("a");
        link.download = file.file_name ?? "download";
        link.href = URL.createObjectURL(blob);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(link.href);
    } catch (error) {
        toast.error("Error downloading file");
        console.error(error);
    }
};

const deleteFileApi = async (fileId: string) => {
    const response = await fetch("/api/files/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ id: fileId }),
    });
    if (!response.ok) throw new Error("Failed to delete file");
};

// Mirrors _ENZYMEML_SPEC_TYPES in the backend. Used as a fallback when
// is_enzymeml is absent (legacy records) or the backend hasn't restarted yet.
const ENZYMEML_SPEC_TYPES = new Set([
    "enzymeml",
    "fresh_enzymeml",
    "EnzymeML Omex",
    "EnzymeMLV1 Omex",
    "EnzymeMLV2 Definition",
    "EnzymeML Definition",
    "EnzymeMLV2 JSON",
    "EnzymeMLV1 JSON",
]);

const isEnzymeMLFile = (file: { type?: string; is_enzymeml?: boolean }): boolean =>
    file.is_enzymeml === true || ENZYMEML_SPEC_TYPES.has(file.type ?? "");

type FileRow = {
    id: string;
    file_name?: string;
    type?: string;
    last_modified?: string;
    size?: number;
    is_structured?: boolean;
    is_enzymeml?: boolean;
};

const fileIconFor = (file: FileRow) => {
    if (isEnzymeMLFile(file)) {
        return (file.type ?? "").includes("JSON") ? FileJson : FileArchive;
    }
    if (file.is_structured) return Table2;
    return FileIcon;
};

const formatSize = (size?: number) => {
    if (!size || size <= 0) return "—";
    if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(size / 1024))} KB`;
};

const formatDate = (value?: string, withTime = true) => {
    if (!value) return "—";
    const d = new Date(value);
    if (isNaN(d.getTime())) return "—";
    return d.toLocaleString(undefined, {
        day: "2-digit",
        month: "short",
        year: withTime ? undefined : "numeric",
        hour: withTime ? "2-digit" : undefined,
        minute: withTime ? "2-digit" : undefined,
    });
};

/** Access chip — wash + ink, opaque `bg-card` ground so it never sits wash-on-wash. */
function AccessChip({ ws }: { ws: Workspace }) {
    const spec = ws.owned
        ? { icon: Crown, label: "Owner", cls: "text-brand" }
        : ws.edit_access
          ? { icon: Pencil, label: "Can edit", cls: "text-success" }
          : { icon: Eye, label: "View only", cls: "text-warning" };
    return (
        <span
            className={cn(
                "bg-card ring-state inline-flex h-5.5 items-center gap-1 rounded-sm px-2 text-xs font-semibold",
                spec.cls,
            )}
        >
            <spec.icon className="size-3" />
            {spec.label}
        </span>
    );
}

// ---------------------------------------------------------------------------
// Expanded-row sub-table showing files for a workspace
// ---------------------------------------------------------------------------

const FILE_COLS = "grid-cols-[minmax(0,1fr)_170px_72px_140px_88px]";

function SortHead({
    label,
    onSort,
    className,
}: {
    label: string;
    onSort: () => void;
    className?: string;
}) {
    return (
        <button
            type="button"
            onClick={onSort}
            className={cn("hover:text-foreground inline-flex items-center gap-1 text-left uppercase", className)}
        >
            {label}
            <ArrowUpDown className="size-3" />
        </button>
    );
}

const FilesSubTable = ({
    workspace,
    readOnly,
    onDeleteFile,
    onEditFile,
    loadingFileId,
}: {
    workspace: Workspace;
    readOnly: boolean;
    onDeleteFile: (ws: Workspace, fileId: string) => void;
    onEditFile: (ws: Workspace, file: FileRow) => void;
    loadingFileId: string | null;
}) => {
    const [sortConfig, setSortConfig] = useState<{
        key: keyof FileRow;
        direction: "asc" | "desc";
    } | null>(null);

    const sortedFiles = useMemo(() => {
        const sortableFiles = [...workspace.files] as FileRow[];
        if (sortConfig !== null) {
            sortableFiles.sort((a, b) => {
                const aValue = a[sortConfig.key] ?? "";
                const bValue = b[sortConfig.key] ?? "";
                if (aValue < bValue) return sortConfig.direction === "asc" ? -1 : 1;
                if (aValue > bValue) return sortConfig.direction === "asc" ? 1 : -1;
                return 0;
            });
        }
        return sortableFiles;
    }, [workspace.files, sortConfig]);

    const requestSort = (key: keyof FileRow) => {
        setSortConfig((prev) =>
            prev?.key === key && prev.direction === "asc"
                ? { key, direction: "desc" }
                : { key, direction: "asc" },
        );
    };

    if (workspace.files.length === 0) {
        return (
            <div className="text-muted-foreground flex flex-col items-center justify-center gap-1.5 py-8">
                <FileIcon className="text-subtle-foreground size-6" />
                <p className="text-sm">No files in this workspace yet.</p>
                <p className="text-xs">
                    Upload data from the <span className="font-semibold">Import</span> page inside this workspace.
                </p>
            </div>
        );
    }

    return (
        <div className="bg-card animate-in fade-in overflow-hidden rounded-lg border duration-200">
            <div className="overflow-x-auto">
                <div className="min-w-[640px]">
                    <div
                        className={cn(
                            "border-border-soft text-subtle-foreground grid h-9 items-center gap-3.5 border-b px-3.5 text-[11px] font-semibold tracking-wide",
                            FILE_COLS,
                        )}
                    >
                        <SortHead label="File" onSort={() => requestSort("file_name")} />
                        <SortHead label="Type" onSort={() => requestSort("type")} />
                        <SortHead label="Size" onSort={() => requestSort("size")} className="justify-end" />
                        <SortHead label="Modified" onSort={() => requestSort("last_modified")} />
                        <span className="text-right uppercase">Actions</span>
                    </div>
                    <TooltipProvider>
                        {sortedFiles.map((file) => {
                            const Icon = fileIconFor(file);
                            const enzymeml = isEnzymeMLFile(file);
                            const editable = enzymeml || file.is_structured;
                            return (
                                <div
                                    key={file.id}
                                    className={cn(
                                        "border-border-soft grid min-h-11 items-center gap-3.5 border-b px-3.5 text-[13px] last:border-b-0",
                                        FILE_COLS,
                                    )}
                                >
                                    <span className="flex min-w-0 items-center gap-2">
                                        <Icon className="text-subtle-foreground size-4 shrink-0" />
                                        <span className="truncate" title={file.file_name}>
                                            {file.file_name}
                                        </span>
                                    </span>
                                    <span className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
                                        <span className="truncate" title={file.type}>
                                            {file.type ?? "—"}
                                        </span>
                                        {enzymeml ? (
                                            <span className="text-brand shrink-0 text-[11px] font-semibold">
                                                {(file.type ?? "").startsWith("EnzymeMLV2") ? "v2" : "v1"}
                                            </span>
                                        ) : file.is_structured ? (
                                            <span className="text-success shrink-0 text-[11px] font-semibold">parsed</span>
                                        ) : (
                                            <span className="text-subtle-foreground shrink-0 text-[11px]">raw</span>
                                        )}
                                    </span>
                                    <span className="font-data text-muted-foreground text-right text-xs">
                                        {formatSize(file.size)}
                                    </span>
                                    <span className="font-data text-subtle-foreground text-xs">
                                        {formatDate(file.last_modified)}
                                    </span>
                                    <span className="flex justify-end gap-0.5">
                                        <Tooltip>
                                            <TooltipTrigger asChild>
                                                <Button
                                                    variant="ghost"
                                                    size="icon-xs"
                                                    className="text-subtle-foreground hover:text-foreground size-7"
                                                    onClick={() => downloadFile(file)}
                                                    aria-label="Download"
                                                >
                                                    <DownloadIcon className="size-3.5" />
                                                </Button>
                                            </TooltipTrigger>
                                            <TooltipContent>Download raw file</TooltipContent>
                                        </Tooltip>
                                        <Tooltip>
                                            <TooltipTrigger asChild>
                                                <Button
                                                    variant="ghost"
                                                    size="icon-xs"
                                                    className="text-subtle-foreground hover:text-foreground size-7"
                                                    disabled={loadingFileId === file.id || !editable}
                                                    onClick={() => onEditFile(workspace, file)}
                                                    aria-label={
                                                        enzymeml
                                                            ? "Open in Canvas"
                                                            : file.is_structured
                                                              ? "Review & edit measurement data"
                                                              : "No editor available"
                                                    }
                                                >
                                                    {loadingFileId === file.id ? (
                                                        <Spinner className="size-3.5" />
                                                    ) : (
                                                        <PencilLine className="size-3.5" />
                                                    )}
                                                </Button>
                                            </TooltipTrigger>
                                            <TooltipContent>
                                                {enzymeml
                                                    ? "Open in Canvas"
                                                    : file.is_structured
                                                      ? "Review & edit measurement data"
                                                      : "No editor available for this file type"}
                                            </TooltipContent>
                                        </Tooltip>
                                        {!readOnly && (
                                            <Tooltip>
                                                <TooltipTrigger asChild>
                                                    <Button
                                                        variant="ghost"
                                                        size="icon-xs"
                                                        className="text-subtle-foreground hover:text-danger size-7"
                                                        onClick={() => onDeleteFile(workspace, file.id)}
                                                        aria-label="Delete"
                                                    >
                                                        <TrashIcon className="size-3.5" />
                                                    </Button>
                                                </TooltipTrigger>
                                                <TooltipContent>Delete file</TooltipContent>
                                            </Tooltip>
                                        )}
                                    </span>
                                </div>
                            );
                        })}
                    </TooltipProvider>
                    <div className="text-subtle-foreground flex items-center gap-2 px-3.5 py-2.5 text-xs">
                        <Info className="size-3.5" />
                        EnzymeML documents open in Canvas; parsed plate reader files open in the measurement summary.
                    </div>
                </div>
            </div>
        </div>
    );
};

// ---------------------------------------------------------------------------
// Column definitions factory
// ---------------------------------------------------------------------------

function latestModified(row: Workspace): string | undefined {
    let latestDate = row.last_modified as string | undefined;
    for (const f of row.files || []) {
        const fDate = f.last_modified;
        if (fDate && (!latestDate || new Date(fDate) > new Date(latestDate))) {
            latestDate = fDate;
        }
    }
    return latestDate;
}

function shareSummary(ws: Workspace & { edit_emails?: string[]; view_emails?: string[] }) {
    if (!ws.owned) {
        return { label: ws.owner ? `Shared by ${ws.owner}` : "Shared with you", muted: false, pending: 0 };
    }
    const accepted = (ws.edit_emails?.length ?? 0) + (ws.view_emails?.length ?? 0);
    const pending = ws.pending_invitations?.length ?? 0;
    if (accepted + pending === 0) return { label: "Not shared", muted: true, pending };
    return {
        label: `${accepted} ${accepted === 1 ? "person" : "people"}`,
        muted: false,
        pending,
    };
}

function buildColumns(
    readOnly: boolean,
    onShare: (ws: Workspace) => void,
    onDelete: (ws: Workspace) => void,
): ColumnDef<Workspace>[] {
    const SortButton = ({ label, column }: { label: string; column: { toggleSorting: (desc?: boolean) => void; getIsSorted: () => false | "asc" | "desc" } }) => (
        <button
            type="button"
            onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
            className="hover:text-foreground inline-flex items-center gap-1"
        >
            {label}
            <ArrowUpDown className="size-3" />
        </button>
    );

    const cols: ColumnDef<Workspace>[] = [
        {
            id: "expand",
            header: () => null,
            cell: ({ row }) => (
                <ChevronRight
                    className={cn(
                        "text-subtle-foreground size-4 transition-transform duration-200",
                        row.getIsExpanded() && "rotate-90",
                    )}
                />
            ),
            enableSorting: false,
            meta: { className: "w-8" },
        },
        {
            accessorKey: "name",
            header: ({ column }) => <SortButton label="Name" column={column} />,
            cell: ({ row }) => (
                <div className="flex min-w-0 items-center gap-2.5">
                    <span className="truncate text-sm font-semibold">{row.getValue("name")}</span>
                    <TooltipProvider>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <button
                                    type="button"
                                    className="font-data text-subtle-foreground hover:text-foreground shrink-0 text-[11px] transition-colors"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        navigator.clipboard.writeText(row.original.id);
                                        toast.success("Workspace ID copied");
                                    }}
                                >
                                    {row.original.id.slice(0, 8)}…
                                </button>
                            </TooltipTrigger>
                            <TooltipContent>Click to copy the full workspace ID</TooltipContent>
                        </Tooltip>
                    </TooltipProvider>
                </div>
            ),
            meta: { className: "min-w-0" },
        },
        {
            id: "files",
            accessorFn: (row) => row.files.length,
            header: ({ column }) => <SortButton label="Files" column={column} />,
            cell: ({ row }) => (
                <span className="font-data text-muted-foreground text-[13px]">{row.original.files.length}</span>
            ),
            meta: { className: "w-16 text-right" },
        },
        {
            id: "last_modified",
            accessorFn: latestModified,
            header: ({ column }) => <SortButton label="Last modified" column={column} />,
            cell: ({ row }) => (
                <span className="font-data text-muted-foreground text-xs">
                    {formatDate(row.getValue("last_modified") as string | undefined)}
                </span>
            ),
            meta: { className: "w-40" },
        },
        {
            id: "shares",
            header: "Shares",
            cell: ({ row }) => {
                const s = shareSummary(row.original);
                return (
                    <span className={cn("flex items-center gap-1.5 text-xs", s.muted ? "text-subtle-foreground" : "text-muted-foreground")}>
                        <span className="truncate">{s.label}</span>
                        {s.pending > 0 && (
                            <span className="text-warning inline-flex shrink-0 items-center gap-1" title={`${s.pending} invitation${s.pending === 1 ? "" : "s"} pending`}>
                                <Clock className="size-3" />
                                {s.pending}
                            </span>
                        )}
                    </span>
                );
            },
            enableSorting: false,
            meta: { className: "w-36" },
        },
        {
            id: "permission",
            header: "Access",
            cell: ({ row }) => <AccessChip ws={row.original} />,
            enableSorting: false,
            meta: { className: "w-28" },
        },
    ];

    if (!readOnly) {
        cols.push({
            id: "actions",
            header: () => <span className="sr-only">Actions</span>,
            cell: ({ row }) => {
                const ws = row.original;
                return (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="ghost"
                                size="icon-xs"
                                className="text-subtle-foreground hover:text-foreground size-7"
                                onClick={(e) => e.stopPropagation()}
                                aria-label="Workspace actions"
                            >
                                <MoreHorizontal className="size-4" />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
                            <DropdownMenuLabel>Workspace actions</DropdownMenuLabel>
                            <DropdownMenuItem
                                onClick={() => {
                                    navigator.clipboard.writeText(ws.id);
                                    toast.success("Workspace ID copied");
                                }}
                            >
                                Copy workspace ID
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onClick={() => onShare(ws)}>
                                <ShareIcon className="size-4" />
                                Share &amp; manage access
                            </DropdownMenuItem>
                            <DropdownMenuItem
                                className="text-danger focus:text-danger"
                                onClick={() => onDelete(ws)}
                            >
                                <TrashIcon className="size-4" />
                                Delete workspace
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                );
            },
            enableSorting: false,
            meta: { className: "w-10 text-right" },
        });
    }

    return cols;
}

// ---------------------------------------------------------------------------
// Reusable data table
// ---------------------------------------------------------------------------

function WorkspaceDataTable({
    data,
    readOnly,
    filter,
    onShare,
    onDelete,
    onDeleteFile,
    onEditFile,
    loadingFileId,
    emptyMessage,
    footerExtra,
}: {
    data: Workspace[];
    readOnly: boolean;
    filter: string;
    onShare: (ws: Workspace) => void;
    onDelete: (ws: Workspace) => void;
    onDeleteFile: (ws: Workspace, fileId: string) => void;
    onEditFile: (ws: Workspace, file: FileRow) => void;
    loadingFileId: string | null;
    emptyMessage: string;
    footerExtra?: React.ReactNode;
}) {
    const [sorting, setSorting] = useState<SortingState>([]);
    const [expanded, setExpanded] = useState<ExpandedState>({});
    // `?workspace=<id>` (the search palette's workspace results) expands that
    // row and scrolls it into view. Rows are keyed by workspace id below so
    // the expanded state can be addressed by id rather than by position.
    const [searchParams] = useSearchParams();
    const focusWorkspaceId = searchParams.get("workspace");
    useEffect(() => {
        if (!focusWorkspaceId || !data.some((ws) => ws.id === focusWorkspaceId)) return;
        setExpanded((prev) =>
            prev === true ? prev : { ...prev, [focusWorkspaceId]: true },
        );
        const frame = requestAnimationFrame(() => {
            document
                .getElementById(`workspace-row-${focusWorkspaceId}`)
                ?.scrollIntoView({ behavior: "smooth", block: "center" });
        });
        return () => cancelAnimationFrame(frame);
    }, [focusWorkspaceId, data]);
    const columnFilters = useMemo<ColumnFiltersState>(
        () => (filter ? [{ id: "name", value: filter }] : []),
        [filter],
    );

    const columns = useMemo(
        () => buildColumns(readOnly, onShare, onDelete),
        [readOnly, onShare, onDelete],
    );

    const table = useReactTable({
        data,
        columns,
        state: { sorting, columnFilters, expanded },
        onSortingChange: setSorting,
        onExpandedChange: setExpanded,
        getCoreRowModel: getCoreRowModel(),
        getSortedRowModel: getSortedRowModel(),
        getFilteredRowModel: getFilteredRowModel(),
        getExpandedRowModel: getExpandedRowModel(),
        getRowCanExpand: () => true,
        getRowId: (row) => row.id,
    });

    const rows = table.getRowModel().rows;
    const total = table.getFilteredRowModel().rows.length;

    return (
        <div className="bg-card flex min-w-0 flex-col overflow-hidden rounded-xl border shadow-card">
            <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] border-collapse text-sm">
                    <thead className="bg-sidebar text-subtle-foreground text-xs font-semibold tracking-wide">
                        {table.getHeaderGroups().map((headerGroup) => (
                            <tr key={headerGroup.id} className="h-10.5 border-b">
                                {headerGroup.headers.map((header) => (
                                    <th
                                        key={header.id}
                                        className={cn(
                                            "px-3 text-left font-semibold first:pl-4 last:pr-4",
                                            (header.column.columnDef.meta as { className?: string } | undefined)?.className,
                                        )}
                                    >
                                        {header.isPlaceholder
                                            ? null
                                            : flexRender(header.column.columnDef.header, header.getContext())}
                                    </th>
                                ))}
                            </tr>
                        ))}
                    </thead>
                    <tbody>
                        {rows.length ? (
                            rows.map((row) => (
                                <Fragment key={row.id}>
                                    <tr
                                        id={`workspace-row-${row.original.id}`}
                                        className={cn(
                                            "border-border-soft hover:bg-raised h-13 cursor-pointer border-b transition-colors",
                                            row.getIsExpanded() && "bg-raised",
                                        )}
                                        onClick={row.getToggleExpandedHandler()}
                                        aria-expanded={row.getIsExpanded()}
                                    >
                                        {row.getVisibleCells().map((cell) => (
                                            <td
                                                key={cell.id}
                                                className={cn(
                                                    "px-3 align-middle first:pl-4 last:pr-4",
                                                    (cell.column.columnDef.meta as { className?: string } | undefined)?.className,
                                                )}
                                            >
                                                {flexRender(cell.column.columnDef.cell, cell.getContext())}
                                            </td>
                                        ))}
                                    </tr>
                                    {row.getIsExpanded() && (
                                        <tr className="border-border-soft border-b">
                                            <td colSpan={row.getVisibleCells().length} className="bg-raised px-4 pt-1 pb-4 pl-12">
                                                <FilesSubTable
                                                    workspace={row.original}
                                                    readOnly={readOnly}
                                                    onDeleteFile={onDeleteFile}
                                                    onEditFile={onEditFile}
                                                    loadingFileId={loadingFileId}
                                                />
                                            </td>
                                        </tr>
                                    )}
                                </Fragment>
                            ))
                        ) : (
                            <tr>
                                <td colSpan={columns.length} className="text-muted-foreground h-28 text-center text-sm">
                                    {emptyMessage}
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>
            <div className="bg-sidebar text-subtle-foreground flex items-center gap-3 border-t px-4 py-2.5 text-[13px]">
                <span>
                    {total} workspace{total === 1 ? "" : "s"}
                    {filter && ` matching “${filter}”`}
                </span>
                <span className="ml-auto">{footerExtra}</span>
            </div>
        </div>
    );
}

function TableSkeleton() {
    return (
        <div className="bg-card flex flex-col overflow-hidden rounded-xl border shadow-card" aria-busy="true" aria-label="Loading workspaces">
            <div className="bg-sidebar h-10.5 border-b" />
            {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="border-border-soft flex h-13 items-center gap-4 border-b px-4">
                    <Skeleton className="size-4" />
                    <Skeleton className="h-4 w-48" />
                    <Skeleton className="ml-auto h-4 w-10" />
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-5 w-20 rounded-sm" />
                </div>
            ))}
        </div>
    );
}

// ---------------------------------------------------------------------------
// Main page component
// ---------------------------------------------------------------------------

const ManageFiles = () => {
    const { workspaces, setRefresh, shareWorkspace, revokeWorkspace, deleteWorkspace } =
        useWorkspaces();
    const navigate = useNavigate();

    const [tab, setTab] = useState<"owned" | "shared">("owned");
    const [filter, setFilter] = useState("");

    // ---- Modal state ----
    const [deleteTarget, setDeleteTarget] = useState<{
        type: "workspace" | "file";
        name: string;
        wsId?: string;
        wsName?: string;
        fileId?: string;
        fileType?: string;
        fileCount?: number;
    } | null>(null);
    const [isDeleting, setIsDeleting] = useState(false);

    const [showAccessModal, setShowAccessModal] = useState(false);
    const [accessTarget, setAccessTarget] = useState<Workspace | null>(null);
    const [isSharing, setIsSharing] = useState(false);
    const [revokeLoading, setRevokeLoading] = useState<string | null>(null);

    // ---- Spectrometer edit drawer state ----
    const [spectroResult, setSpectroResult] = useState<SpectrometerUploadResult | null>(null);
    const [spectroWorkspaceId, setSpectroWorkspaceId] = useState<string | null>(null);
    const [loadingFileId, setLoadingFileId] = useState<string | null>(null);

    const onRefresh = useCallback(() => setRefresh(true), [setRefresh]);

    // Keep modal workspace in sync after refresh
    useEffect(() => {
        if (accessTarget && workspaces) {
            const updated = workspaces.find((ws) => ws.id === accessTarget.id);
            if (updated && updated !== accessTarget) setAccessTarget(updated);
        }
    }, [workspaces, accessTarget]);

    useEffect(() => {
        setRefresh(true);
    }, [setRefresh]);

    const ownedWorkspaces = useMemo(
        () => workspaces?.filter((ws) => ws.owned === true && !ws.pending) ?? [],
        [workspaces],
    );
    const sharedWorkspaces = useMemo(
        () => workspaces?.filter((ws) => ws.owned !== true) ?? [],
        [workspaces],
    );
    const pendingInvitations = useMemo(
        () => ownedWorkspaces.reduce((n, ws) => n + (ws.pending_invitations?.length ?? 0), 0),
        [ownedWorkspaces],
    );

    // ---- Handlers ----

    const handleShareClick = useCallback((ws: Workspace) => {
        setAccessTarget(ws);
        setShowAccessModal(true);
    }, []);

    const handleDeleteWorkspaceClick = useCallback((ws: Workspace) => {
        setDeleteTarget({ type: "workspace", name: ws.name, wsId: ws.id, fileCount: ws.files.length });
    }, []);

    const handleDeleteFileClick = useCallback((ws: Workspace, fileId: string) => {
        const file = ws.files.find((f) => f.id === fileId);
        setDeleteTarget({
            type: "file",
            name: file?.file_name ?? fileId,
            wsId: ws.id,
            wsName: ws.name,
            fileId,
            fileType: file?.type,
        });
    }, []);

    const handleEditFile = useCallback(
        async (ws: Workspace, file: FileRow) => {
            if (isEnzymeMLFile(file)) {
                navigate(`/dash/${ws.id}/canvas/${file.id}`);
                toast.info("Workspace opened in Canvas — select your file to edit it");
            } else if (file.is_structured) {
                setLoadingFileId(file.id);
                try {
                    const resp = await fetch(`/api/files/spectrometer/${file.id}`, {
                        credentials: "same-origin",
                    });
                    if (!resp.ok) throw new Error("Failed to load file data");
                    const data = await resp.json();
                    setSpectroResult({ file_id: file.id, data });
                    setSpectroWorkspaceId(ws.id);
                } catch {
                    toast.error("Could not load spectrometer data for editing");
                } finally {
                    setLoadingFileId(null);
                }
            }
            // Files that are neither EnzymeML nor structured have the button disabled.
        },
        [navigate],
    );

    const handleConfirmDelete = useCallback(async () => {
        if (!deleteTarget) return;
        setIsDeleting(true);
        try {
            if (deleteTarget.type === "workspace" && deleteTarget.wsId) {
                await deleteWorkspace(deleteTarget.wsId);
            } else if (deleteTarget.fileId) {
                await deleteFileApi(deleteTarget.fileId);
                onRefresh();
                toast.success("File deleted");
            }
        } catch {
            toast.error(`Failed to delete ${deleteTarget.type}`);
        } finally {
            setIsDeleting(false);
            setDeleteTarget(null);
        }
    }, [deleteTarget, deleteWorkspace, onRefresh]);

    const handleShare = useCallback(
        async (recipientEmail: string, editPermission: boolean) => {
            if (!accessTarget) return;
            setIsSharing(true);
            try {
                await shareWorkspace(recipientEmail, accessTarget.id, editPermission);
                onRefresh();
            } catch {
                /* toast handled inside shareWorkspace */
            } finally {
                setIsSharing(false);
            }
        },
        [accessTarget, shareWorkspace, onRefresh],
    );

    const handleRevokePermissions = useCallback(
        async (
            recipientEmail: string,
            editPermission: boolean,
            viewPermission: boolean,
        ) => {
            if (!accessTarget) return;
            setRevokeLoading(recipientEmail);
            try {
                await revokeWorkspace(
                    recipientEmail,
                    accessTarget.id,
                    editPermission,
                    viewPermission,
                );
                onRefresh();
            } catch {
                /* toast handled inside revokeWorkspace */
            } finally {
                setRevokeLoading(null);
            }
        },
        [accessTarget, revokeWorkspace, onRefresh],
    );

    const tabs = [
        { id: "owned" as const, label: "Owned", icon: Crown, count: ownedWorkspaces.length },
        { id: "shared" as const, label: "Shared with me", icon: Users, count: sharedWorkspaces.length },
    ];

    return (
        <div className="animate-in fade-in flex min-w-0 flex-col gap-5 duration-300">
            <div className="flex flex-col gap-2">
                <h1 className="text-[26px] font-semibold tracking-[-0.02em]">Manage &amp; Share Workspaces</h1>
                <p className="text-muted-foreground max-w-2xl text-sm leading-relaxed">
                    Every workspace you own or have been given access to, with the files inside it.
                    Click a row to see its files — each file can be opened, downloaded, or deleted from there.
                </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
                <div className="bg-sidebar flex gap-1 rounded-lg border p-1" role="tablist" aria-label="Workspace lists">
                    {tabs.map((t) => (
                        <button
                            key={t.id}
                            type="button"
                            role="tab"
                            aria-selected={tab === t.id}
                            onClick={() => setTab(t.id)}
                            className={cn(
                                "inline-flex h-8.5 items-center gap-2 rounded-md px-3.5 text-sm font-semibold transition-colors",
                                tab === t.id ? "bg-card text-foreground shadow-card" : "text-muted-foreground hover:text-foreground",
                            )}
                        >
                            <t.icon className="size-3.5" />
                            {t.label}
                            <span className="font-data text-subtle-foreground text-xs">{t.count}</span>
                        </button>
                    ))}
                </div>
                <div className="relative w-64 max-w-full">
                    <Filter className="text-subtle-foreground pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2" />
                    <Input
                        placeholder="Filter workspaces…"
                        aria-label="Filter workspaces"
                        value={filter}
                        onChange={(e) => setFilter(e.target.value)}
                        className="bg-card h-9 pl-8.5 shadow-card"
                    />
                </div>
            </div>

            {workspaces === null ? (
                <TableSkeleton />
            ) : tab === "owned" ? (
                <WorkspaceDataTable
                    key="owned"
                    data={ownedWorkspaces}
                    readOnly={false}
                    filter={filter}
                    onShare={handleShareClick}
                    onDelete={handleDeleteWorkspaceClick}
                    onDeleteFile={handleDeleteFileClick}
                    onEditFile={handleEditFile}
                    loadingFileId={loadingFileId}
                    emptyMessage="No owned workspaces yet. Create one from the sidebar on the dashboard."
                    footerExtra={
                        pendingInvitations > 0 && (
                            <span className="inline-flex items-center gap-1.5">
                                <Clock className="size-3.5" />
                                {pendingInvitations} invitation{pendingInvitations === 1 ? "" : "s"} pending
                            </span>
                        )
                    }
                />
            ) : (
                <WorkspaceDataTable
                    key="shared"
                    data={sharedWorkspaces}
                    readOnly={true}
                    filter={filter}
                    onShare={handleShareClick}
                    onDelete={handleDeleteWorkspaceClick}
                    onDeleteFile={handleDeleteFileClick}
                    onEditFile={handleEditFile}
                    loadingFileId={loadingFileId}
                    emptyMessage="No shared workspaces. When someone shares a workspace with you, it appears here."
                />
            )}

            {/* Modals */}
            <ConfirmDestructiveModal
                isOpen={deleteTarget !== null}
                onClose={() => setDeleteTarget(null)}
                loading={isDeleting}
                severity={deleteTarget?.type === "workspace" ? "cascading" : "permanent"}
                title={deleteTarget?.type === "workspace" ? "Delete this workspace?" : "Delete this file?"}
                description={
                    deleteTarget?.type === "workspace"
                        ? "The workspace, every file in it, and every share granted on it are removed for everyone."
                        : "The file is removed from the workspace. Documents that were created from it are not affected."
                }
                object={
                    deleteTarget
                        ? {
                              name: deleteTarget.name,
                              meta:
                                  deleteTarget.type === "workspace"
                                      ? `${deleteTarget.fileCount ?? 0} file${deleteTarget.fileCount === 1 ? "" : "s"}`
                                      : deleteTarget.fileType,
                              icon: deleteTarget.type === "workspace" ? NotebookPen : FileIcon,
                          }
                        : undefined
                }
                consequences={
                    deleteTarget?.type === "workspace"
                        ? [
                              { text: "All files and EnzymeML documents in the workspace" },
                              { text: "Access for everyone it was shared with" },
                          ]
                        : [
                              { text: "This file and, if it was parsed, its structured plate data" },
                              { text: `Kept: everything else in ${deleteTarget?.wsName ?? "the workspace"}`, kept: true },
                          ]
                }
                actions={[
                    {
                        label: deleteTarget?.type === "workspace" ? "Delete workspace" : "Delete file",
                        onClick: handleConfirmDelete,
                    },
                ]}
            />

            {accessTarget && (
                <ManageAccessModal
                    isOpen={showAccessModal}
                    onClose={() => {
                        setShowAccessModal(false);
                        setAccessTarget(null);
                    }}
                    workspace={accessTarget}
                    onShare={handleShare}
                    shareLoading={isSharing}
                    handleRevokeAccess={handleRevokePermissions}
                    revokeLoading={revokeLoading}
                />
            )}

            {/* Spectrometer review — bottom drawer */}
            <Drawer
                open={spectroResult !== null}
                onOpenChange={(open) => !open && setSpectroResult(null)}
                direction="bottom"
            >
                <DrawerContent className="border-border flex h-[78vh] max-h-[78vh] flex-col border-x">
                    <DrawerHeader className="sr-only">
                        <DrawerTitle>Review &amp; Edit Spectrometer Data</DrawerTitle>
                        <DrawerDescription>
                            Review parsed well data, edit metadata, exclude outlier wells, or
                            delete the file.
                        </DrawerDescription>
                    </DrawerHeader>
                    {spectroResult && (
                        <div className="content-scroll border-border-soft mx-4 mt-1 mb-4 min-h-0 flex-1 overflow-y-auto rounded-lg border p-5">
                            <SpectrometerSummary
                                result={spectroResult}
                                workspaceId={spectroWorkspaceId}
                                onClose={() => setSpectroResult(null)}
                                onSaved={() => {
                                    onRefresh();
                                    toast.success("Changes saved");
                                }}
                                onDeleted={() => {
                                    onRefresh();
                                    setSpectroResult(null);
                                }}
                                onDocCreated={() => {
                                    onRefresh();
                                }}
                            />
                        </div>
                    )}
                </DrawerContent>
            </Drawer>
        </div>
    );
};

export default ManageFiles;
