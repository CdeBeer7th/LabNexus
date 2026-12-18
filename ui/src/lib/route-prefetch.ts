/**
 * Warm a lazily-loaded route chunk before the user clicks its link.
 *
 * `import()` is idempotent — the module graph caches the promise — so calling
 * these on `pointerenter` of a sidebar row costs nothing after the first
 * time, and the route's `<Suspense>` fallback rarely gets a chance to show.
 * The specifiers match the `lazy()` calls in App.tsx exactly, so the same
 * chunk is shared.
 */
export const prefetchRoute = {
    import: () => import("@/components/dash/ImportPage"),
    canvas: () => import("@/components/dash/Canvas"),
    export: () => import("@/components/dash/ExportPage"),
    convert: () => import("@/components/dash/ConvertPage"),
    analysis: () => import("@/components/analysis/AnalysisPage"),
    myfiles: () => import("@/components/myfiles/ManageFiles"),
    messages: () => import("@/components/messaging/MessagesPage"),
    settings: () => import("@/components/auth/SettingsPage"),
    admin: () => import("@/components/auth/AdminPage"),
    docs: () => import("@/components/display/DocsPage"),
    refs: () => import("@/components/display/Refs"),
    prober: () => import("@/components/display/PyProbe"),
} as const;

export type PrefetchableRoute = keyof typeof prefetchRoute;

/** Fire-and-forget: swallow the rejection so a flaky network never surfaces here. */
export function prefetch(route: PrefetchableRoute): void {
    void prefetchRoute[route]().catch(() => undefined);
}
