// The files of one workspace, shown inside its expanded row.
import { useMemo, useState, type ReactNode } from "react";
import {
    Bot,
    DownloadIcon,
    Eye,
    FileArchive,
    FileIcon,
    FileJson,
    PencilLine,
    Table2,
    TrashIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Workspace } from "@/contexts/WorkspacesContext";
import { cn } from "@/lib/utils";
import { isOpentronsFile } from "@/utils/opentrons-api";
import { isEnzymeMLFile, type FileRow } from "./files";
import { nextSort, sortBy, timeValue, type Sort } from "./list-utils";
import { Collapse, DateCell, SortHead } from "./shared";

/** Type and size join at 36rem of table width, the date at 48rem. */
const FILE_COLS =
    "grid grid-cols-[minmax(0,1fr)_92px] items-center gap-x-3.5 px-3.5 @xl:grid-cols-[minmax(0,1fr)_170px_64px_92px] @3xl:grid-cols-[minmax(0,1fr)_190px_64px_120px_92px]";
const FROM_XL = "hidden @xl:flex";
const FROM_3XL = "hidden @3xl:flex";

type FileSortKey = "file_name" | "type" | "size" | "last_modified";

const fileSortValue = (file: FileRow, key: FileSortKey) =>
    key === "last_modified" ? timeValue(file.last_modified) : (file[key] ?? undefined);

const describe = (file: FileRow) => {
    if (isEnzymeMLFile(file)) {
        return {
            icon: (file.type ?? "").includes("JSON") ? FileJson : FileArchive,
            ink: "text-brand",
            tag: (file.type ?? "").startsWith("EnzymeMLV2") ? "v2" : "v1",
            openIcon: PencilLine,
            openLabel: "Open in Canvas",
        };
    }
    if (isOpentronsFile(file)) {
        return { icon: Bot, ink: "text-success", tag: "parsed", openIcon: Eye, openLabel: "View protocol" };
    }
    if (file.is_structured) {
        return {
            icon: Table2,
            ink: "text-success",
            tag: "parsed",
            openIcon: PencilLine,
            openLabel: "Review & edit measurement data",
        };
    }
    return { icon: FileIcon, ink: "text-subtle-foreground", tag: "raw", openIcon: PencilLine, openLabel: null };
};

const formatSize = (size?: number) => {
    if (!size || size <= 0) return "—";
    if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(size / 1024))} KB`;
};

function IconAction({
    label,
    onClick,
    busy = false,
    disabled = false,
    danger = false,
    children,
}: {
    label: string;
    onClick: () => void;
    busy?: boolean;
    disabled?: boolean;
    danger?: boolean;
    children: ReactNode;
}) {
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <Button
                    variant="ghost"
                    size="icon-xs"
                    className={cn(
                        "text-subtle-foreground size-7",
                        danger ? "hover:text-danger" : "hover:text-foreground",
                    )}
                    disabled={busy || disabled}
                    aria-busy={busy}
                    aria-label={label}
                    onClick={onClick}
                >
                    {busy ? <Spinner className="size-3.5" /> : children}
                </Button>
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
        </Tooltip>
    );
}

export interface FileActions {
    onOpen: (ws: Workspace, file: FileRow) => void;
    onDownload: (file: FileRow) => void;
    onDelete: (ws: Workspace, file: FileRow) => void;
    /** File whose contents are being fetched for the drawer. */
    openingId: string | null;
    downloadingIds: ReadonlySet<string>;
    /** Deleted row that is collapsing away. */
    leavingId: string | null;
}

export function FilesTable({
    workspace,
    readOnly,
    actions,
}: {
    workspace: Workspace;
    readOnly: boolean;
    actions: FileActions;
}) {
    const [sort, setSort] = useState<Sort<FileSortKey>>(null);
    const files = useMemo(
        () => sortBy(workspace.files as FileRow[], sort, fileSortValue),
        [workspace.files, sort],
    );
    const onSort = (key: FileSortKey) => setSort((prev) => nextSort(prev, key));

    if (files.length === 0) {
        return (
            <div className="text-muted-foreground bg-card flex flex-col items-center gap-1.5 rounded-lg border border-dashed px-4 py-8 text-center">
                <FileIcon className="text-subtle-foreground size-6" />
                <p className="text-sm">No files in this workspace yet.</p>
                {!readOnly && (
                    <p className="text-xs">
                        Upload data from the <span className="font-semibold">Import</span> page inside this workspace.
                    </p>
                )}
            </div>
        );
    }

    return (
        <div
            role="table"
            aria-label={`Files in ${workspace.name}`}
            className="bg-card @container overflow-hidden rounded-lg border"
        >
            <div
                role="row"
                className={cn(
                    FILE_COLS,
                    "border-border-soft text-subtle-foreground h-9 border-b text-xs font-semibold",
                )}
            >
                <SortHead label="File" column="file_name" sort={sort} onSort={onSort} />
                <SortHead label="Type" column="type" sort={sort} onSort={onSort} className={FROM_XL} />
                <SortHead label="Size" column="size" sort={sort} onSort={onSort} className={cn(FROM_XL, "justify-end")} />
                <SortHead label="Modified" column="last_modified" sort={sort} onSort={onSort} className={FROM_3XL} />
                <span role="columnheader" className="sr-only">
                    Actions
                </span>
            </div>
            <div role="rowgroup" className="[&>*:last-child_[role=row]]:border-b-0">
                {files.map((file) => {
                    const { icon: Icon, ink, tag, openIcon: OpenIcon, openLabel } = describe(file);
                    const opening = actions.openingId === file.id;
                    return (
                        <Collapse key={file.id} open={actions.leavingId !== file.id}>
                            <div
                                role="row"
                                className={cn(
                                    FILE_COLS,
                                    "border-border-soft hover:bg-raised min-h-11 border-b text-[13px] transition-colors",
                                )}
                            >
                                <span role="cell" className="flex min-w-0 items-center gap-2">
                                    <Icon className={cn("size-4 shrink-0", ink)} />
                                    {openLabel ? (
                                        <button
                                            type="button"
                                            title={file.file_name}
                                            disabled={opening}
                                            onClick={() => actions.onOpen(workspace, file)}
                                            className="focus-visible:ring-ring/50 truncate rounded-xs text-left font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset"
                                        >
                                            {file.file_name}
                                        </button>
                                    ) : (
                                        <span className="truncate" title={file.file_name}>
                                            {file.file_name}
                                        </span>
                                    )}
                                </span>
                                <span
                                    role="cell"
                                    className={cn(FROM_XL, "text-muted-foreground min-w-0 items-center gap-1.5 text-xs")}
                                >
                                    <span className="truncate" title={file.type}>
                                        {file.type ?? "—"}
                                    </span>
                                    <span className={cn("shrink-0 text-[11px] font-semibold", ink)}>{tag}</span>
                                </span>
                                <span
                                    role="cell"
                                    className={cn(FROM_XL, "font-data text-muted-foreground justify-end text-xs")}
                                >
                                    {formatSize(file.size)}
                                </span>
                                <DateCell value={file.last_modified} className={FROM_3XL} />
                                <span role="cell" className="flex justify-end gap-0.5">
                                    <IconAction
                                        label="Download raw file"
                                        busy={actions.downloadingIds.has(file.id)}
                                        onClick={() => actions.onDownload(file)}
                                    >
                                        <DownloadIcon className="size-3.5" />
                                    </IconAction>
                                    <IconAction
                                        label={openLabel ?? "No editor available for this file type"}
                                        busy={opening}
                                        disabled={!openLabel}
                                        onClick={() => actions.onOpen(workspace, file)}
                                    >
                                        <OpenIcon className="size-3.5" />
                                    </IconAction>
                                    {!readOnly && (
                                        <IconAction
                                            label="Delete file"
                                            danger
                                            onClick={() => actions.onDelete(workspace, file)}
                                        >
                                            <TrashIcon className="size-3.5" />
                                        </IconAction>
                                    )}
                                </span>
                            </div>
                        </Collapse>
                    );
                })}
            </div>
        </div>
    );
}
