import { lazyPreload } from "./lazy-preload";

/**
 * The pages with a chunk of their own, rendered by App.tsx. Sidebar rows and
 * links warm them on hover, the dashboard warms its own while idle, and a page
 * that is already loaded renders without showing its `<Suspense>` fallback.
 */
export const pages = {
    import: lazyPreload(() => import("@/components/dash/ImportPage")),
    canvas: lazyPreload(() => import("@/components/dash/Canvas")),
    export: lazyPreload(() => import("@/components/dash/ExportPage")),
    convert: lazyPreload(() => import("@/components/dash/ConvertPage")),
    analysis: lazyPreload(() => import("@/components/analysis/AnalysisPage")),
    myfiles: lazyPreload(() => import("@/components/myfiles/ManageFiles")),
    messages: lazyPreload(() => import("@/components/messaging/MessagesPage")),
    settings: lazyPreload(() => import("@/components/auth/SettingsPage")),
    admin: lazyPreload(() => import("@/components/auth/AdminPage")),
    docs: lazyPreload(() => import("@/components/display/DocsPage")),
    refs: lazyPreload(() => import("@/components/display/Refs")),
    prober: lazyPreload(() => import("@/components/display/PyProbe")),
} as const;

export type PrefetchableRoute = keyof typeof pages;

export function prefetch(route: PrefetchableRoute): void {
    void pages[route].preload();
}

/**
 * On a direct visit, fetch the page's chunk alongside the session check instead
 * of after it.
 */
export function prefetchCurrentPage(): void {
    const segments = window.location.pathname.split("/");
    const route = segments.find((s): s is PrefetchableRoute => Object.hasOwn(pages, s));
    if (route) prefetch(route);
}

const DASHBOARD_PAGES: PrefetchableRoute[] = [
    "canvas",
    "import",
    "analysis",
    "export",
    "myfiles",
    "messages",
    "convert",
];

/**
 * Warm the dashboard's pages one at a time while the browser is idle, so they
 * never compete with the open page. Skipped under Data Saver. Returns a cancel.
 */
export function prefetchDashboardWhenIdle(): () => void {
    const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } };
    if (connection?.saveData) return () => undefined;

    let cancelled = false;
    const idle = () =>
        new Promise<void>((resolve) => {
            if (typeof window.requestIdleCallback === "function") {
                window.requestIdleCallback(() => resolve(), { timeout: 3_000 });
            } else {
                window.setTimeout(resolve, 500); // Safari
            }
        });
    void (async () => {
        for (const route of DASHBOARD_PAGES) {
            await idle();
            if (cancelled) return;
            await pages[route].preload();
        }
    })();
    return () => {
        cancelled = true;
    };
}
