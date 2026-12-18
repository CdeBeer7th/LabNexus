import * as React from "react";
import { Link, useLocation } from "react-router-dom";
import { ChevronRight, Github } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { CommandSearch, SearchTrigger } from "@/components/command-search";
import { ModeToggle } from "@/components/mode-toggle";
import { BgVariantControl } from "@/components/bg-variant-control";
import { prefetch } from "@/lib/route-prefetch";

interface SiteHeaderProps {
    workspaceName: string | null;
    isCanvas: boolean;
    isMyFiles: boolean;
    activeFileName: string | null;
    activeWorkspaceId?: string | null;
}

/**
 * Dashboard top bar: sidebar toggle, "workspace › page" crumb on the left,
 * the utilities on the right. 60px tall to match the sidebar's brand row.
 */
export function SiteHeader({
    workspaceName,
    isCanvas,
    isMyFiles,
    activeFileName,
}: SiteHeaderProps) {
    const [searchOpen, setSearchOpen] = React.useState(false);
    const { pathname } = useLocation();

    // ⌘K / Ctrl+K opens the command palette from anywhere on the dashboard.
    React.useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
                e.preventDefault();
                setSearchOpen((open) => !open);
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);

    const pageType = pathname.includes("/import")
        ? "Import"
        : pathname.includes("/export")
          ? "Export"
          : pathname.includes("/convert")
            ? "Convert"
            : pathname.includes("/analysis")
              ? "Analysis"
              : pathname.includes("/canvas")
              ? "Canvas"
              : null;

    // Breadcrumb key changes whenever the route segment changes, triggering re-animation.
    const breadcrumbKey = `${pageType ?? ""}|${workspaceName ?? ""}|${activeFileName ?? ""}`;

    return (
        <>
            <header className="bg-background sticky top-0 z-50 flex h-15 shrink-0 items-center border-b">
                <div className="flex w-full items-center gap-2 px-4 lg:gap-3 lg:px-6">
                    <SidebarTrigger className="text-muted-foreground -ml-1 size-8 rounded-md" />

                    {/* Crumb — re-mounts with animation on every route change */}
                    <div
                        key={breadcrumbKey}
                        className="animate-in fade-in slide-in-from-left-1 hidden min-w-0 items-center gap-2 text-sm duration-200 ease-out sm:flex"
                    >
                        {isMyFiles ? (
                            <span className="font-semibold">Manage Workspaces</span>
                        ) : (
                            <>
                                {workspaceName && (
                                    <span className="text-subtle-foreground max-w-[200px] truncate">
                                        {workspaceName}
                                    </span>
                                )}
                                {workspaceName && (pageType || activeFileName) && (
                                    <ChevronRight className="text-subtle-foreground size-3.5 shrink-0" />
                                )}
                                {isCanvas && activeFileName ? (
                                    <span className="max-w-[240px] truncate font-semibold">
                                        {activeFileName}
                                    </span>
                                ) : (
                                    pageType && <span className="font-semibold">{pageType}</span>
                                )}
                            </>
                        )}
                    </div>

                    <div className="flex-1" />

                    <TooltipProvider>
                        <div className="flex items-center gap-2">
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        variant="outline"
                                        asChild
                                        size="sm"
                                        className="hidden h-8.5 sm:flex"
                                        onPointerEnter={() => {
                                            if (!isMyFiles) prefetch("myfiles");
                                        }}
                                    >
                                        <Link to={isMyFiles ? "/dash" : "/myfiles"}>
                                            {isMyFiles ? "Dashboard" : "Manage & Share"}
                                        </Link>
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent side="bottom">
                                    {isMyFiles
                                        ? "Back to the dashboard"
                                        : "Manage workspaces, share access tokens, and view files"}
                                </TooltipContent>
                            </Tooltip>

                            <SearchTrigger onClick={() => setSearchOpen(true)} />

                            <BgVariantControl />

                            <ModeToggle />

                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        asChild
                                        className="text-muted-foreground hidden sm:flex"
                                    >
                                        <a
                                            href="https://github.com/CdeBeer7th/LabNexus"
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            aria-label="GitHub Repository"
                                        >
                                            <Github className="size-4" />
                                        </a>
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent side="bottom">View on GitHub</TooltipContent>
                            </Tooltip>
                        </div>
                    </TooltipProvider>
                </div>
            </header>
            <CommandSearch open={searchOpen} onOpenChange={setSearchOpen} />
        </>
    );
}
