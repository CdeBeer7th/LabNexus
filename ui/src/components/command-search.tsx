// src/components/command-search.tsx
// The ⌘K palette. One index of everything reachable in the app — pages,
// the current workspace's tools and canvas sections, every documentation
// section, the settings tabs, messaging and admin — plus the user's own
// workspaces and files, read straight from WorkspacesContext (the sidebar
// already holds them, so no request is made).
//
// A workspace result opens the Manage & Share page with that workspace
// expanded; an EnzymeML file result opens the file itself on the canvas.
import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import {
    ArrowRightLeft,
    Atom,
    BookOpen,
    BookText,
    Download,
    FileBox,
    FileSpreadsheet,
    FileText,
    FlaskConical,
    Folder,
    LayoutDashboard,
    LayoutTemplate,
    MailPlus,
    MessageSquare,
    NotebookPen,
    Orbit,
    Pencil,
    Scale,
    Search,
    ShieldCheck,
    TestTubes,
    Upload,
    Users,
    Activity,
    type LucideIcon } from "lucide-react";

import {
    CommandDialog,
    CommandEmpty,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandList,
} from "@/components/ui/command";
import { docsNav } from "@/components/display/docs/docs-nav";
import { SETTINGS_TABS } from "@/components/auth/settings-tabs";
import { isAdminUser, useAuth } from "@/contexts/auth-context";
import { useMessaging } from "@/contexts/messaging-context";
import { useWorkspaces, type Workspace } from "@/contexts/WorkspacesContext";
import { prefetch, type PrefetchableRoute } from "@/lib/route-prefetch";
import { cn } from "@/lib/utils";

export interface SearchEntry {
    id: string;
    title: string;
    /** One line under the title: what the page holds or does. */
    description?: string;
    group: string;
    icon?: LucideIcon;
    /** Extra words the entry should match on (synonyms, parent titles). */
    keywords?: string[];
    /** Small right-aligned label, e.g. the workspace a file belongs to. */
    meta?: string;
    to: string;
    prefetch?: PrefetchableRoute;
}

const GROUP = {
    workspace: "Current workspace",
    files: "Files",
    workspaces: "Workspaces",
    pages: "Pages",
    messaging: "Messaging",
    docs: "Documentation",
    settings: "Settings",
    admin: "Administration",
} as const;

// ── static index ────────────────────────────────────────────────────────────

const PAGES: SearchEntry[] = [
    {
        id: "page-dash",
        title: "Dashboard",
        description: "Your workspaces, files and the EnzymeML canvas",
        group: GROUP.pages,
        icon: LayoutDashboard,
        keywords: ["home", "overview", "dash"],
        to: "/dash",
    },
    {
        id: "page-myfiles",
        title: "Manage & Share Workspaces",
        description: "Rename, share, transfer and delete workspaces and their files",
        group: GROUP.pages,
        icon: NotebookPen,
        keywords: ["files", "workspaces", "share", "invite", "collaborators", "permissions", "delete"],
        to: "/myfiles",
        prefetch: "myfiles",
    },
    {
        id: "page-landing",
        title: "Landing page",
        description: "The public front page",
        group: GROUP.pages,
        icon: LayoutTemplate,
        keywords: ["home", "start"],
        to: "/",
    },
    {
        id: "page-prober",
        title: "pyProbe",
        description: "Download and set up the pyProbe bench client",
        group: GROUP.pages,
        icon: FlaskConical,
        keywords: ["pyprobe", "instrument", "plate reader", "bench", "download", "python"],
        to: "/prober",
        prefetch: "prober",
    },
    {
        id: "page-refs",
        title: "References",
        description: "Publications, standards and libraries LabNexus builds on",
        group: GROUP.pages,
        icon: BookOpen,
        keywords: ["citations", "papers", "enzymeml", "pyenzyme", "3dmol", "bibliography"],
        to: "/refs",
        prefetch: "refs",
    },
    {
        id: "page-docs",
        title: "Documentation",
        description: "User guide: getting started, workspaces, importing, the canvas, exporting",
        group: GROUP.pages,
        icon: FileText,
        keywords: ["help", "guide", "manual", "how to", "faq"],
        to: "/docs",
        prefetch: "docs",
    },
    {
        id: "page-eula",
        title: "Terms of use",
        description: "End-user licence agreement",
        group: GROUP.pages,
        icon: Scale,
        keywords: ["eula", "licence", "license", "legal", "terms"],
        to: "/eula",
    },
];

const MESSAGING: SearchEntry[] = [
    {
        id: "msg-inbox",
        title: "Messages",
        description: "Direct messages with your contacts",
        group: GROUP.messaging,
        icon: MessageSquare,
        keywords: ["chat", "inbox", "dm", "conversation", "unread"],
        to: "/messages",
        prefetch: "messages",
    },
    {
        id: "msg-invite",
        title: "Invite a contact",
        description: "Send a contact request to an email address",
        group: GROUP.messaging,
        icon: MailPlus,
        keywords: ["add contact", "friend request", "email", "connect"],
        to: "/messages",
        prefetch: "messages",
    },
];

const DOCS: SearchEntry[] = docsNav.flatMap((group) =>
    group.items.map((item) => ({
        id: `doc-${item.href}`,
        title: item.title,
        description: `Documentation · ${group.title}`,
        group: GROUP.docs,
        icon: BookText,
        keywords: ["docs", "documentation", "help", "guide", group.title],
        to: `/docs#${item.href}`,
        prefetch: "docs" as const,
    })),
);

const SETTINGS: SearchEntry[] = SETTINGS_TABS.map((tab) => ({
    id: `settings-${tab.id}`,
    title: `Settings · ${tab.title}`,
    description: tab.blurb,
    group: GROUP.settings,
    icon: tab.icon as LucideIcon,
    keywords: ["settings", "preferences", "account", tab.label],
    to: `/settings/${tab.id}`,
    prefetch: "settings" as const,
}));

const ADMIN: SearchEntry = {
    id: "admin",
    title: "Admin panel",
    description: "Users, verification overrides, password resets, anonymous API access",
    group: GROUP.admin,
    icon: ShieldCheck,
    keywords: ["administration", "users", "superuser", "verify", "anonymous"],
    to: "/admin",
    prefetch: "admin",
};

/** Tools of the active workspace, gated the way the sidebar gates them. */
const WORKSPACE_TOOLS: {
    key: "import" | "convert" | "canvas" | "analysis" | "export";
    title: string;
    description: string;
    icon: LucideIcon;
    keywords: string[];
    viewOnly: boolean;
    requireFiles?: boolean;
}[] = [
    { key: "import", title: "Import", description: "Upload EnzymeML, OMEX and plate-reader files into this workspace", icon: Upload, keywords: ["upload", "omex", "json", "spectrometer", "plate"], viewOnly: false },
    { key: "canvas", title: "Canvas", description: "Edit the open EnzymeML document", icon: Pencil, keywords: ["edit", "editor", "document", "enzymeml"], viewOnly: true },
    { key: "convert", title: "Convert v1 → v2", description: "Upgrade a v1 EnzymeML document to v2 as a new file", icon: ArrowRightLeft, keywords: ["upgrade", "v1", "v2", "migrate"], viewOnly: false, requireFiles: true },
    { key: "analysis", title: "Analysis workbench", description: "Plate design, initial rates, rate-law comparison, profiles and simulation", icon: FlaskConical, keywords: ["kinetics", "fit", "rates", "michaelis", "profile", "simulate", "layout", "aic"], viewOnly: true, requireFiles: true },
    { key: "export", title: "Export", description: "Download documents as OMEX, JSON or XLSX", icon: Download, keywords: ["download", "omex", "xlsx", "json"], viewOnly: false, requireFiles: true },
];

/** Canvas sections, mirroring `CANVAS_SECTION_META` in EditCreateTab. */
const CANVAS_SECTIONS: { id: string; title: string; icon: LucideIcon; keywords: string[] }[] = [
    { id: "canvas-section-authors", title: "Authors", icon: Users, keywords: ["creators", "people"] },
    { id: "canvas-section-vessels", title: "Vessels", icon: TestTubes, keywords: ["containers", "volume"] },
    { id: "canvas-section-species", title: "Species", icon: Atom, keywords: ["proteins", "small molecules", "complexes", "reactants"] },
    { id: "canvas-section-measurements", title: "Measurements", icon: Activity, keywords: ["data", "time series", "concentrations", "plate"] },
    { id: "canvas-section-reactions", title: "Reactions", icon: Orbit, keywords: ["kinetics", "equations", "parameters", "rate law"] },
];

const isEnzymeMLFile = (file: { type?: string; is_enzymeml?: boolean }): boolean =>
    file.is_enzymeml === true || /enzymeml/i.test(file.type ?? "");

const accessLabel = (ws: Workspace): string =>
    ws.owned ? "Owned" : ws.edit_access ? "Shared · edit" : "Shared · view";

/** Bound so a document with thousands of files does not stall the palette. */
const MAX_FILE_ENTRIES = 400;

// ── component ───────────────────────────────────────────────────────────────

interface CommandSearchProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

export function CommandSearch({ open, onOpenChange }: CommandSearchProps) {
    const navigate = useNavigate();
    const { workspaces, active_workspace } = useWorkspaces();
    const { user } = useAuth();
    const { unread } = useMessaging();

    const entries = useMemo<SearchEntry[]>(() => {
        const out: SearchEntry[] = [];
        const active = workspaces?.find((ws) => ws.id === active_workspace) ?? null;

        if (active) {
            const viewOnly = active.view_access === true && active.edit_access !== true && !active.owned;
            const hasFiles = (active.files?.length ?? 0) > 0;
            for (const tool of WORKSPACE_TOOLS) {
                if (viewOnly && !tool.viewOnly) continue;
                if (tool.requireFiles && !hasFiles) continue;
                out.push({
                    id: `tool-${tool.key}`,
                    title: tool.title,
                    description: tool.description,
                    group: GROUP.workspace,
                    icon: tool.icon,
                    keywords: tool.keywords,
                    meta: active.name,
                    to: `/dash/${active.id}/${tool.key}`,
                    prefetch: tool.key,
                });
            }
            for (const section of CANVAS_SECTIONS) {
                out.push({
                    id: `section-${section.id}`,
                    title: `Canvas · ${section.title}`,
                    description: `Jump to the ${section.title.toLowerCase()} section of the open document`,
                    group: GROUP.workspace,
                    icon: section.icon,
                    keywords: ["canvas", "section", ...section.keywords],
                    meta: active.name,
                    to: `/dash/${active.id}/canvas#${section.id}`,
                    prefetch: "canvas",
                });
            }
        }

        let fileCount = 0;
        for (const ws of workspaces ?? []) {
            if (ws.pending) continue;
            const n = ws.files?.length ?? 0;
            out.push({
                id: `ws-${ws.id}`,
                title: ws.name,
                description: `${accessLabel(ws)} · ${n} file${n === 1 ? "" : "s"} · manage and share`,
                group: GROUP.workspaces,
                icon: Folder,
                keywords: ["workspace", "manage", "share", accessLabel(ws)],
                to: `/myfiles?workspace=${encodeURIComponent(ws.id)}`,
                prefetch: "myfiles",
            });
            for (const file of ws.files ?? []) {
                if (fileCount >= MAX_FILE_ENTRIES) break;
                fileCount += 1;
                const enzymeml = isEnzymeMLFile(file);
                out.push({
                    id: `file-${file.id}`,
                    title: file.file_name ?? file.id,
                    description: enzymeml
                        ? `${file.type ?? "EnzymeML"} · open on the canvas`
                        : `${file.type ?? "File"} · manage in ${ws.name}`,
                    group: GROUP.files,
                    icon: enzymeml ? FileBox : FileSpreadsheet,
                    keywords: ["file", file.type ?? "", ws.name],
                    meta: ws.name,
                    to: enzymeml
                        ? `/dash/${ws.id}/canvas/${file.id}`
                        : `/myfiles?workspace=${encodeURIComponent(ws.id)}`,
                    prefetch: enzymeml ? "canvas" : "myfiles",
                });
            }
        }

        out.push(...PAGES);
        out.push(
            ...MESSAGING.map((e) =>
                e.id === "msg-inbox" && unread > 0
                    ? { ...e, meta: `${unread} unread` }
                    : e,
            ),
        );
        out.push(...DOCS, ...SETTINGS);
        if (isAdminUser(user)) out.push(ADMIN);
        return out;
    }, [workspaces, active_workspace, user, unread]);

    // cmdk keys items by `value`; two files with one name in two workspaces
    // must still be distinct, so the workspace rides along and a counter
    // breaks any remaining tie.
    const grouped = useMemo(() => {
        const seen = new Map<string, number>();
        const groups = new Map<string, { entry: SearchEntry; value: string }[]>();
        for (const entry of entries) {
            const base = [entry.title, entry.meta, entry.description].filter(Boolean).join(" ");
            const n = (seen.get(base) ?? 0) + 1;
            seen.set(base, n);
            const value = n === 1 ? base : `${base} (${n})`;
            const list = groups.get(entry.group) ?? [];
            list.push({ entry, value });
            groups.set(entry.group, list);
        }
        return [...groups.entries()];
    }, [entries]);

    const go = (entry: SearchEntry) => {
        onOpenChange(false);
        navigate(entry.to);
    };

    return (
        <CommandDialog
            open={open}
            onOpenChange={onOpenChange}
            title="Search"
            description="Jump to a page, a documentation section, a workspace or a file."
            className="sm:max-w-xl"
        >
            <CommandInput placeholder="Search pages, docs, workspaces, files…" />
            <CommandList className="max-h-[min(60dvh,28rem)]">
                <CommandEmpty>No results found.</CommandEmpty>
                {grouped.map(([group, items]) => (
                    <CommandGroup key={group} heading={group}>
                        {items.map(({ entry, value }) => {
                            const Icon = entry.icon;
                            return (
                                <CommandItem
                                    key={entry.id}
                                    value={value}
                                    keywords={entry.keywords}
                                    onSelect={() => go(entry)}
                                    onPointerEnter={
                                        entry.prefetch ? () => prefetch(entry.prefetch!) : undefined
                                    }
                                    className="cursor-pointer"
                                >
                                    {Icon && <Icon className="size-4 shrink-0" />}
                                    <span className="flex min-w-0 flex-1 flex-col">
                                        <span className="truncate">{entry.title}</span>
                                        {entry.description && (
                                            <span className="text-subtle-foreground truncate text-xs">
                                                {entry.description}
                                            </span>
                                        )}
                                    </span>
                                    {entry.meta && (
                                        <span className="text-subtle-foreground max-w-[10rem] shrink-0 truncate text-xs">
                                            {entry.meta}
                                        </span>
                                    )}
                                </CommandItem>
                            );
                        })}
                    </CommandGroup>
                ))}
            </CommandList>
        </CommandDialog>
    );
}

const isMac =
    typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export function SearchTrigger({
    onClick,
    className,
}: {
    onClick: () => void;
    className?: string;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            aria-label="Search pages, documentation, workspaces and files"
            className={cn(
                "bg-card text-subtle-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring/50 inline-flex h-8.5 items-center gap-2 rounded-md border px-3 text-sm shadow-xs transition-colors focus-visible:ring-[3px] focus-visible:outline-none",
                "w-9 justify-center px-0 sm:w-36 sm:justify-start sm:px-3 lg:w-50",
                className,
            )}
        >
            <Search className="size-3.5 shrink-0" />
            <span className="hidden flex-1 text-left sm:inline">Search</span>
            <kbd className="font-data text-subtle-foreground hidden rounded-xs border px-1 py-px text-[11px] lg:inline">
                {isMac ? "⌘K" : "Ctrl K"}
            </kbd>
        </button>
    );
}
