import { Link, useLocation } from "react-router-dom";
import {
    BookOpen,
    FileText,
    Radio,
    LayoutTemplate,
    Hammer,
    type LucideIcon,
    MessageSquare,
} from "lucide-react";
import { LogoMark } from "@/components/brand-logo";
import type { Workspace } from "../../contexts/WorkspacesContext";
import { NavUser } from "@/components/nav-user";
import {
    Sidebar,
    SidebarContent,
    SidebarFooter,
    SidebarGroup,
    SidebarGroupContent,
    SidebarHeader,
    SidebarMenu,
    SidebarMenuButton,
    SidebarMenuItem,
    SidebarRail,
} from "@/components/ui/sidebar";
import WorkspaceSections from "./WorkspaceDrawer";
import { prefetch, type PrefetchableRoute } from "@/lib/route-prefetch";
import { cn } from "@/lib/utils";
import { useMessaging } from "@/contexts/messaging-context";

interface PageItem {
    title: string;
    url: string;
    icon: LucideIcon;
    prefetch?: PrefetchableRoute;
    outline?: boolean;
}

const pagesItems: PageItem[] = [
    {
        title: "Manage/Share Workspaces",
        url: "/myfiles",
        icon: Hammer,
        prefetch: "myfiles",
        outline: true,
    },
    { title: "Messages", url: "/messages", icon: MessageSquare, prefetch: "messages" },
    { title: "Landing", url: "/", icon: LayoutTemplate },
    { title: "pyProbe", url: "/prober", icon: Radio, prefetch: "prober" },
    { title: "References", url: "/refs", icon: BookOpen, prefetch: "refs" },
    { title: "Documentation", url: "/docs", icon: FileText, prefetch: "docs" },
];

export interface LabNexusSidebarProps {
    workspaces: Workspace[] | null;
    activeWorkspace: string | null;
    setActiveWorkspace: (id: string | null) => void;
    createWorkspace: (name: string) => Promise<void>;
}

export function LabNexusSidebar({
    workspaces,
    activeWorkspace,
    setActiveWorkspace,
    createWorkspace,
}: LabNexusSidebarProps) {
    const location = useLocation();
    // Live: the app-wide messaging socket bumps this the moment a message lands.
    const { unread } = useMessaging();

    return (
        <Sidebar collapsible="icon">
            {/* ── Brand ── */}
            {/* The rail is 3rem wide and every icon-mode button is 2rem, so
                the horizontal padding has to be 0.5rem there — px-3 leaves
                24px for a 32px button and clips it. */}
            <SidebarHeader className="h-15 justify-center px-3 group-data-[collapsible=icon]:px-2">
                <SidebarMenu>
                    <SidebarMenuItem>
                        <SidebarMenuButton
                            size="lg"
                            asChild
                            className="h-10 rounded-lg hover:bg-transparent active:bg-transparent"
                        >
                            <Link to="/dash" aria-label="LabNexus dashboard">
                                <LogoMark className="size-7 shrink-0" />
                                <span className="truncate text-[15px] font-semibold tracking-[-0.01em] group-data-[collapsible=icon]:hidden">
                                    LabNexus
                                </span>
                            </Link>
                        </SidebarMenuButton>
                    </SidebarMenuItem>
                </SidebarMenu>
            </SidebarHeader>

            <SidebarContent className="overflow-hidden">
                {/* Workspaces (with nested Import/Canvas/Export) — scrolls
                    independently so a long list never pushes the Pages group
                    and the user footer below the fold. */}
                <SidebarGroup className="sidebar-scroll min-h-0 flex-1 overflow-y-auto px-3 pt-0 group-data-[collapsible=icon]:overflow-x-hidden group-data-[collapsible=icon]:px-2">
                    <SidebarGroupContent>
                        <WorkspaceSections
                            workspaces={workspaces}
                            activeWorkspace={activeWorkspace}
                            setActiveWorkspace={setActiveWorkspace}
                            createWorkspace={createWorkspace}
                        />
                    </SidebarGroupContent>
                </SidebarGroup>

                {/* Pages — stays put; never scrolls with the workspace list */}
                <SidebarGroup className="border-border-soft shrink-0 border-t px-3 py-2 group-data-[collapsible=icon]:px-2">
                    <SidebarGroupContent>
                        <SidebarMenu className="gap-0.5">
                            {pagesItems.map((item) => {
                                const isActive = location.pathname === item.url;
                                return (
                                    <SidebarMenuItem
                                        key={item.title}
                                        className={cn(item.outline && "mb-1.5")}
                                    >
                                        <SidebarMenuButton
                                            asChild
                                            tooltip={
                                                item.url === "/messages" && unread > 0
                                                    ? `${item.title} · ${unread} unread`
                                                    : item.title
                                            }
                                            isActive={isActive}
                                            onClick={() => setActiveWorkspace(null)}
                                            onPointerEnter={
                                                item.prefetch
                                                    ? () => prefetch(item.prefetch!)
                                                    : undefined
                                            }
                                            className={cn(
                                                "text-muted-foreground h-8 cursor-pointer rounded-md text-[13px] [&>svg]:text-subtle-foreground",
                                                "data-[active=true]:text-brand data-[active=true]:[&>svg]:text-brand",
                                                item.outline &&
                                                    "bg-card text-foreground border-border h-8.5 border font-semibold shadow-card hover:bg-card hover:text-brand data-[active=true]:bg-card",
                                            )}
                                        >
                                            <Link to={item.url}>
                                                <item.icon />
                                                <span className="group-data-[collapsible=icon]:hidden">
                                                    {item.title}
                                                </span>
                                                {item.url === "/messages" && unread > 0 && (
                                                    <span
                                                        className="bg-brand text-brand-foreground font-data ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold group-data-[collapsible=icon]:hidden"
                                                        aria-label={`${unread} unread messages`}
                                                    >
                                                        {unread}
                                                    </span>
                                                )}
                                            </Link>
                                        </SidebarMenuButton>
                                        {/* Collapsed: the count has nowhere to
                                            go, so a dot on the tile carries the
                                            "you have unread messages" signal. */}
                                        {item.url === "/messages" && unread > 0 && (
                                            <span
                                                aria-hidden
                                                className="bg-brand ring-sidebar pointer-events-none absolute top-1 right-1 hidden size-2 rounded-full ring-2 group-data-[collapsible=icon]:block"
                                            />
                                        )}
                                    </SidebarMenuItem>
                                );
                            })}
                        </SidebarMenu>
                    </SidebarGroupContent>
                </SidebarGroup>
            </SidebarContent>

            {/* ── User ── */}
            <SidebarFooter className="border-border-soft border-t p-2">
                <NavUser />
            </SidebarFooter>

            <SidebarRail />
        </Sidebar>
    );
}
