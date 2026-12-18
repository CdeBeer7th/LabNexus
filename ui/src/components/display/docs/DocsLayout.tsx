import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { Menu } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
    Sheet,
    SheetContent,
    SheetHeader,
    SheetTitle,
    SheetTrigger,
} from "@/components/ui/sheet";
import { useScrollSpy } from "@/hooks/use-scroll-spy";
import { DocsSidebarNav } from "./DocsSidebarNav";
import { docsNav, docsNavFlat } from "./docs-nav";

interface DocsLayoutProps {
    children: React.ReactNode;
}

const docsNavIds = docsNavFlat.map((item) => item.href);

/**
 * Docs shell: a scroll-spied group rail on the left (native overflow — no
 * ScrollArea measurement wrapper to fight `position: sticky`), the article in
 * the middle, and an "on this page" rail on the right that lists the entries
 * of the group the reader is in.
 */
export function DocsLayout({ children }: DocsLayoutProps) {
    const activeId = useScrollSpy(docsNavIds);
    const [mobileOpen, setMobileOpen] = useState(false);
    const { hash } = useLocation();

    // Arriving at /docs#section (from the search palette, a shared link):
    // the page is lazy-loaded, so the browser's own anchor jump fires before
    // the section exists. Scroll once the article has rendered, and again
    // whenever the hash changes while already here.
    useEffect(() => {
        const id = hash.replace(/^#/, "");
        if (!id) return;
        const frame = requestAnimationFrame(() => {
            document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
        });
        return () => cancelAnimationFrame(frame);
    }, [hash]);

    const activeItem = docsNavFlat.find((item) => item.href === activeId);
    const activeTitle = activeItem?.title ?? "Documentation";
    const activeGroup = docsNav.find((g) => g.items.some((i) => i.href === activeId));

    const jump = (href: string) => {
        const el = document.getElementById(href);
        if (el) {
            el.scrollIntoView({ behavior: "smooth", block: "start" });
            window.history.replaceState(null, "", `#${href}`);
        }
    };

    return (
        <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:gap-10">
            {/* Mobile: collapsible nav behind a Sheet trigger */}
            <div className="bg-background/85 sticky top-16 z-20 -mx-3 border-b px-3 py-2 backdrop-blur-xl sm:-mx-5 sm:px-5 lg:hidden">
                <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
                    <SheetTrigger asChild>
                        <Button variant="outline" size="sm" className="w-full justify-start gap-2">
                            <Menu className="size-4" />
                            <span className="truncate">{activeTitle}</span>
                        </Button>
                    </SheetTrigger>
                    <SheetContent side="left" className="w-[280px] p-0">
                        <SheetHeader className="border-b p-4">
                            <SheetTitle>Documentation</SheetTitle>
                        </SheetHeader>
                        <div className="content-scroll h-[calc(100svh-5rem)] overflow-y-auto px-3 py-4">
                            <DocsSidebarNav activeId={activeId} onNavigate={() => setMobileOpen(false)} />
                        </div>
                    </SheetContent>
                </Sheet>
            </div>

            {/* Desktop: static sticky group rail */}
            <aside className="hidden lg:sticky lg:top-20 lg:block lg:h-[calc(100svh-6rem)] lg:w-60 lg:shrink-0">
                <div className="content-scroll bg-sidebar h-full overflow-y-auto rounded-xl border px-2.5 py-4">
                    <DocsSidebarNav activeId={activeId} />
                </div>
            </aside>

            <article className="min-w-0 flex-1">{children}</article>

            {/* Desktop: on-this-page rail */}
            {activeGroup && (
                <nav
                    aria-label="On this page"
                    className="hidden xl:sticky xl:top-20 xl:block xl:w-48 xl:shrink-0"
                >
                    <div className="text-subtle-foreground mb-2 text-xs font-semibold">On this page</div>
                    <div className="text-subtle-foreground mb-2 text-[11px] font-semibold tracking-wide uppercase">
                        {activeGroup.title}
                    </div>
                    <div className="border-border-soft flex flex-col gap-0.5 border-l pl-3">
                        {activeGroup.items.map((item) => {
                            const isActive = item.href === activeId;
                            return (
                                <a
                                    key={item.href}
                                    href={`#${item.href}`}
                                    onClick={(e) => {
                                        e.preventDefault();
                                        jump(item.href);
                                    }}
                                    aria-current={isActive ? "location" : undefined}
                                    className={
                                        isActive
                                            ? "text-brand py-1 text-[13px] font-semibold"
                                            : "text-muted-foreground hover:text-foreground py-1 text-[13px]"
                                    }
                                >
                                    {item.title}
                                </a>
                            );
                        })}
                    </div>
                </nav>
            )}
        </div>
    );
}
