/**
 * Walks up from `el` to the nearest vertically-scrollable ancestor, falling
 * back to `window`. Used to bind scroll-position tracking (BiochemBg's
 * viewport-follow, CanvasSectionNav's sticky rail) to the actual element
 * that scrolls, rather than reacting to every scroll event on the page —
 * important on the dashboard, where content sits inside a Radix ScrollArea
 * instead of the window.
 */
export function getScrollParent(el: HTMLElement): HTMLElement | Window {
    for (let node = el.parentElement; node; node = node.parentElement) {
        const oy = getComputedStyle(node).overflowY;
        if (oy === "auto" || oy === "scroll" || oy === "overlay") return node;
    }
    return window;
}
