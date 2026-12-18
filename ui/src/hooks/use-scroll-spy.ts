import { useEffect, useState } from "react";

export interface ScrollSpyOptions {
    /**
     * Shrinks the region a target must reach to count as active. The top value
     * is the one that matters: it is the activation line, and it should sit
     * just below wherever `scrollToSection` parks a target (i.e. just past its
     * `scroll-margin-top`), so that clicking an entry activates that entry
     * rather than the one above it — see `root`.
     */
    rootMargin?: string;
    /**
     * The scroll container the margins are measured against. Leave undefined
     * for window scrolling (docs pages). Pass the actual scrolling element when
     * the targets live inside a nested scroller: `rootMargin` and
     * `scroll-margin-top` are then expressed in the *same* origin, so the two
     * can be lined up exactly. Against the default (document viewport) they are
     * not — a nested scrollport starts partway down the document, and the
     * offset between the two origins is exactly the amount the highlight ends
     * up lagging the scroll position by.
     */
    root?: Element | null;
}

/**
 * Tracks which of the given element ids the reader is currently in, for
 * highlighting the matching entry in an in-page nav (docs sidebar, canvas
 * section rail, …).
 *
 * "Currently in" means: the first target in document order that still extends
 * past the activation line. So a target becomes active exactly when the target
 * above it has scrolled off that line, and stays active until its own bottom
 * does — which is also what makes a click land where the highlight says it
 * will, provided the caller's margins and `scroll-margin-top` agree.
 */
export function useScrollSpy(ids: string[], options: ScrollSpyOptions = {}): string {
    const { rootMargin = "-96px 0px 0px 0px", root = null } = options;
    const [activeId, setActiveId] = useState(ids[0] ?? "");
    const idsKey = ids.join("|");

    useEffect(() => {
        const orderedIds = idsKey.split("|");
        const targets = orderedIds
            .map((id) => document.getElementById(id))
            .filter((el): el is HTMLElement => el !== null);

        if (targets.length === 0) return;

        // An IntersectionObserver callback only reports the targets whose
        // state *changed*, so the running set of what's currently on screen has
        // to be accumulated here. Picking the topmost out of just that batch
        // made the highlight jump around: scrolling one section out of the band
        // delivered a single non-intersecting entry, and any batch that
        // happened to contain a lower section marked it active even though a
        // higher one was still visible.
        //
        // Document order is used to resolve "topmost" rather than each entry's
        // `boundingClientRect`, since a remembered entry's rect is a snapshot
        // from whenever that target last crossed the threshold and is stale by
        // the time a later callback compares against it.
        const visible = new Set<string>();

        const observer = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    if (entry.isIntersecting) visible.add(entry.target.id);
                    else visible.delete(entry.target.id);
                }
                const topmost = orderedIds.find((id) => visible.has(id));
                // Nothing intersecting means every target is above the line —
                // keep the last active id rather than flickering back to the
                // first.
                if (topmost) setActiveId(topmost);
            },
            { root, rootMargin, threshold: 0 },
        );

        targets.forEach((el) => observer.observe(el));
        return () => observer.disconnect();
    }, [idsKey, rootMargin, root]);

    return activeId;
}

/** Smooth-scrolls to an element by id and syncs the URL hash without a router round-trip. */
export function scrollToSection(id: string) {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}
