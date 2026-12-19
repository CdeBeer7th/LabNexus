// Lets the self-check scripts import application modules directly in Node:
// resolves the `@/` alias and the extensionless relative imports Vite accepts.
// Import it before (dynamically) importing anything under src/.
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SRC = new URL("../src/", import.meta.url);

registerHooks({
    resolve(specifier, context, nextResolve) {
        const base = specifier.startsWith("@/")
            ? new URL(specifier.slice(2), SRC)
            : specifier.startsWith(".") && context.parentURL?.startsWith(SRC.href)
              ? new URL(specifier, context.parentURL)
              : null;
        if (base) {
            for (const suffix of ["", ".ts", "/index.ts"]) {
                const candidate = new URL(base.href + suffix);
                if (/\.[a-z]+$/.test(candidate.pathname) && existsSync(fileURLToPath(candidate)))
                    return nextResolve(candidate.href, context);
            }
        }
        return nextResolve(specifier, context);
    },
});
