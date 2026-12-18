import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import tailwindcss from "@tailwindcss/vite";

// Keep proxied paths in sync with LABNEXUS_TRAEFIK_API_PATH_RULE in compose / production_example.env
const apiProxyTarget =
    process.env.VITE_API_PROXY_TARGET ?? "http://localhost:8000";
const capProxyTarget =
    process.env.VITE_CAP_PROXY_TARGET ?? "http://localhost:3333";

// Bind-mounted sources in the ui_dev container do not always deliver inotify
// events, so the dev server falls back to polling when asked. Set by the
// ui_dev stage in the Dockerfile; unset (and therefore off) for local runs.
const usePolling = process.env.VITE_USE_POLLING === "true";

// https://vite.dev/config/
export default defineConfig({
    plugins: [react(), tailwindcss()],
    build: {
        // Vite 8's default oxc minifier re-emits KaTeX's lone-surrogate escapes
        // ("\uD800") as literal code units. Those cannot be encoded in UTF-8, so
        // they land in the bundle as U+FFFD and corrupt KaTeX's lexer regex --
        // [\uD800-\uDBFF][\uDC00-\uDFFF] degenerates into a class matching almost
        // any character, which then out-matches the control-word branch ahead of
        // it. Every command lexes as a backslash plus one letter, so \rightarrow
        // becomes the accent \r applied to "i", and formulas render as mangled
        // source. terser with ascii_only escapes non-ASCII instead of emitting it.
        minify: "terser",
        terserOptions: {
            format: { ascii_only: true },
        },
    },
    resolve: {
        alias: {
            "@": path.resolve(__dirname, "./src"),
        },
    },
    server: {
        watch: usePolling ? { usePolling: true } : undefined,
        proxy: {
            "/users": {
                target: apiProxyTarget,
                changeOrigin: true,
            },
            "/api": {
                target: apiProxyTarget,
                changeOrigin: true,
                ws: true,
            },
            "/auth": {
                target: apiProxyTarget,
                changeOrigin: true,
            },
            "/captcha": {
                target: apiProxyTarget,
                changeOrigin: true,
            },
            "/staticz": {
                target: apiProxyTarget,
                changeOrigin: true,
            },
            "/cap": {
                target: capProxyTarget,
                changeOrigin: true,
                rewrite: (path: string) => path.replace(/^\/cap/, ""),
            },
        },
    },
});
