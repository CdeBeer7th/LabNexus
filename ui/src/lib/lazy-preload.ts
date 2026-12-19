import { lazy, type ComponentType, type LazyExoticComponent } from "react";

type Module<T> = { default: T };

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the constraint React.lazy itself uses
export type Preloadable<T extends ComponentType<any>> = LazyExoticComponent<T> & {
    /** Fetch the code now. Never rejects: rendering the component retries and reports. */
    preload: () => Promise<void>;
};

/**
 * `React.lazy` that renders at once when its code is already there.
 *
 * Plain `lazy()` suspends on its first render even if the chunk has long been
 * fetched, because it only learns so from a promise callback. The fallback then
 * appears, and React keeps a fallback up for about 300 ms, so preloading alone
 * does not make the first render fast. Handing `lazy` a thenable that resolves
 * synchronously avoids the suspension.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
export function lazyPreload<T extends ComponentType<any>>(load: () => Promise<Module<T>>): Preloadable<T> {
    let loaded: Module<T> | null = null;
    const fetchModule = () =>
        load().then((module) => {
            loaded = module;
            return module;
        });
    const component = lazy(() => {
        const module = loaded;
        if (!module) return fetchModule();
        return { then: (resolve: (m: Module<T>) => void) => resolve(module) } as Promise<Module<T>>;
    });
    return Object.assign(component, {
        preload: () => fetchModule().then(
            () => undefined,
            () => undefined,
        ),
    });
}
