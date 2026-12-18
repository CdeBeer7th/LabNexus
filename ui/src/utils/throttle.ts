/**
 * Throttles `fn` to at most once per `ms`, with a trailing call so the last
 * invocation in a burst still fires once things quiet down. Built for
 * ResizeObserver callbacks: a live CSS size transition (e.g. an accordion
 * expanding) fires the observer on every intermediate layout frame, and
 * forwarding each one straight through causes visible work (canvas
 * reallocation, chart redraws) on every frame instead of once per resize.
 */
export function throttleWithTrailing<Args extends unknown[]>(
    fn: (...args: Args) => void,
    ms: number,
) {
    let lastRun = 0;
    let trailingTimeout: ReturnType<typeof setTimeout> | null = null;

    const run = (...args: Args) => {
        if (trailingTimeout != null) clearTimeout(trailingTimeout);

        const elapsed = performance.now() - lastRun;
        if (elapsed >= ms) {
            lastRun = performance.now();
            fn(...args);
        } else {
            trailingTimeout = setTimeout(() => {
                lastRun = performance.now();
                fn(...args);
            }, ms - elapsed);
        }
    };

    const cancel = () => {
        if (trailingTimeout != null) {
            clearTimeout(trailingTimeout);
            trailingTimeout = null;
        }
    };

    return { run, cancel };
}

/**
 * Coalesces bursts of synchronous calls (native pointermove/wheel events can
 * fire far faster than the display can paint) down to at most one `fn`
 * invocation per animation frame, using only the most recent call's args.
 * Built for continuous drag/zoom handlers: without this, every raw browser
 * event drives its own React state update and full chart redraw, which is
 * what causes low framerate and high CPU usage while panning/zooming.
 */
export function rafThrottle<Args extends unknown[]>(
    fn: (...args: Args) => void,
) {
    let rafId: number | null = null;
    let latestArgs: Args;

    const run = (...args: Args) => {
        latestArgs = args;
        if (rafId != null) return;
        rafId = window.requestAnimationFrame(() => {
            rafId = null;
            fn(...latestArgs);
        });
    };

    const cancel = () => {
        if (rafId != null) {
            window.cancelAnimationFrame(rafId);
            rafId = null;
        }
    };

    return { run, cancel };
}
