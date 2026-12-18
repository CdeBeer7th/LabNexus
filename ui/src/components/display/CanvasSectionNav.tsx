import { memo, useCallback, useState } from "react";
import type { LucideIcon } from "lucide-react";
import { Menu } from "lucide-react";
import { getScrollParent } from "@/lib/scroll";
import { Button } from "@/components/ui/button";
import {
    Sheet,
    SheetContent,
    SheetHeader,
    SheetTitle,
    SheetTrigger,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { scrollToSection, useScrollSpy } from "@/hooks/use-scroll-spy";

export interface CanvasSection {
    id: string;
    label: string;
    icon: LucideIcon;
    /** Entity count shown on the right of the row. */
    count?: number | string;
    /** Number of validation issues inside the section; > 0 shows a dot. */
    warn?: number;
}

interface CanvasSectionNavProps {
    sections: CanvasSection[];
}

/**
 * Where `scrollToSection` parks a section, measured down from the top of the
 * scroll container. Must match the `scroll-mt-20` on every
 * `#canvas-section-*` element in EditCreateTab — that class is what the browser
 * actually honours; this constant only has to agree with it. 80px also clears
 * the mobile sticky bar below (~49px), so a snapped section is never parked
 * underneath it.
 */
const SNAP_OFFSET_PX = 80;

/**
 * The scrollspy's activation line, placed 2px *below* where a section comes to
 * rest, so that clicking lands on the section you clicked and not on its
 * predecessor. Both numbers are relative to the same origin — the scroll
 * container — which is why the observer below is given an explicit `root`.
 */
const SPY_MARGIN = `-${SNAP_OFFSET_PX + 2}px 0px 0px 0px`;

function useActiveSection(sections: CanvasSection[]) {
    // The spy's margins are meaningless until they're measured against the
    // element that actually scrolls, so resolve it from a mounted node.
    const [scrollRoot, setScrollRoot] = useState<Element | null>(null);
    const rootRef = useCallback((node: HTMLElement | null) => {
        if (!node) return;
        const scroller = getScrollParent(node);
        setScrollRoot(scroller === window ? null : (scroller as HTMLElement));
    }, []);

    const spyId = useScrollSpy(
        sections.map((section) => section.id),
        { rootMargin: SPY_MARGIN, root: scrollRoot },
    );

    // Authors and Vessels sit side by side in one grid row on wide layouts,
    // so they share a scroll offset and the spy can only ever report Authors.
    // Holding the clicked id means picking Vessels still highlights Vessels;
    // the override is dropped as soon as the spy moves of its own accord.
    const [clickedId, setClickedId] = useState<string | null>(null);
    const [spyAtRender, setSpyAtRender] = useState(spyId);
    if (spyAtRender !== spyId) {
        setSpyAtRender(spyId);
        setClickedId(null);
    }

    const activeId = clickedId ?? spyId;
    const activeIndex = Math.max(
        0,
        sections.findIndex((section) => section.id === activeId),
    );

    const select = useCallback((id: string) => {
        setClickedId(id);
        scrollToSection(id);
    }, []);

    return { activeId: sections[activeIndex]?.id ?? activeId, rootRef, select };
}

function SectionRow({
    section,
    isActive,
    onSelect,
}: {
    section: CanvasSection;
    isActive: boolean;
    onSelect: (id: string) => void;
}) {
    const Icon = section.icon;
    const warn = section.warn ?? 0;
    return (
        <button
            type="button"
            onClick={() => onSelect(section.id)}
            aria-current={isActive ? "location" : undefined}
            className={cn(
                "flex h-8.5 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-sm transition-colors",
                isActive
                    ? "bg-brand-wash text-brand font-semibold"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
        >
            <Icon className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{section.label}</span>
            {warn > 0 ? (
                <span
                    className="bg-warning size-1.5 shrink-0 rounded-full"
                    title={`${warn} issue${warn === 1 ? "" : "s"}`}
                    aria-label={`${warn} issue${warn === 1 ? "" : "s"}`}
                />
            ) : (
                section.count !== undefined && (
                    <span
                        className={cn(
                            "font-data shrink-0 text-xs",
                            isActive ? "text-brand/80" : "text-subtle-foreground",
                        )}
                    >
                        {section.count}
                    </span>
                )
            )}
        </button>
    );
}

/**
 * Desktop "in this document" outline — a named list with entity counts and
 * a warning dot on any section that contains a validation issue, so the
 * count in the header strip is navigable.
 *
 * Pinned with plain `position: sticky` inside the dashboard's native scroll
 * container. Two layout preconditions: `self-start` (a stretched flex item
 * has no room to travel through) and no `overflow` clipping between here and
 * the scroll container.
 */
export const CanvasSectionNav = memo(function CanvasSectionNav({
    sections,
}: CanvasSectionNavProps) {
    const { activeId, rootRef, select } = useActiveSection(sections);

    return (
        <nav
            ref={rootRef}
            aria-label="Section navigation"
            className="sticky top-4 hidden w-44 shrink-0 self-start @5xl/main:block"
        >
            <div className="text-subtle-foreground px-2.5 pb-2 text-xs font-semibold">
                In this document
            </div>
            <div className="flex flex-col gap-0.5">
                {sections.map((section) => (
                    <SectionRow
                        key={section.id}
                        section={section}
                        isActive={section.id === activeId}
                        onSelect={select}
                    />
                ))}
            </div>
        </nav>
    );
});

/**
 * Mobile counterpart: a sticky bar naming the section you are currently in,
 * which opens the full list in a Sheet. Rendered above the document rather
 * than beside it, since the outline's column doesn't exist below `@5xl/main`.
 */
export const CanvasSectionNavMobile = memo(function CanvasSectionNavMobile({
    sections,
}: CanvasSectionNavProps) {
    const [open, setOpen] = useState(false);
    const { activeId, rootRef, select } = useActiveSection(sections);
    const active = sections.find((section) => section.id === activeId);

    const handleSelect = (id: string) => {
        setOpen(false);
        select(id);
    };

    return (
        <div
            ref={rootRef}
            className="bg-background/85 sticky top-0 z-20 border-b py-2 backdrop-blur-xl @5xl/main:hidden"
        >
            <Sheet open={open} onOpenChange={setOpen}>
                <SheetTrigger asChild>
                    <Button variant="outline" size="sm" className="w-full justify-start gap-2">
                        <Menu className="size-4" />
                        <span className="truncate">{active?.label ?? "Sections"}</span>
                    </Button>
                </SheetTrigger>
                {/* Opens from the right: the left edge is where the workspace sidebar lives. */}
                <SheetContent side="right" className="w-[280px] p-0">
                    <SheetHeader className="border-b p-4">
                        <SheetTitle>In this document</SheetTitle>
                    </SheetHeader>
                    <nav aria-label="Section navigation" className="flex flex-col gap-0.5 p-3">
                        {sections.map((section) => (
                            <SectionRow
                                key={section.id}
                                section={section}
                                isActive={section.id === activeId}
                                onSelect={handleSelect}
                            />
                        ))}
                    </nav>
                </SheetContent>
            </Sheet>
        </div>
    );
});
