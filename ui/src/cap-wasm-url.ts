// CapJS looks for `window.CAP_CUSTOM_WASM_URL` when it starts a solve and,
// if set, loads its proof-of-work module from there instead of the CDN. It
// used to be set by an inline <script> in index.html, which the CSP
// (`script-src 'self' 'wasm-unsafe-eval'`, no nonce or hash) reports as a
// violation. Setting it from the bundle is CSP-clean and needs no hash that
// would have to be re-derived whenever the line changes.
//
// This module must be evaluated before `@cap.js/widget` is imported anywhere,
// so it is the first import in main.tsx (ES modules evaluate in import order,
// depth first). The file itself lives in public/wasm and is served by Vite in
// dev and by nginx in prod.

declare global {
    interface Window {
        CAP_CUSTOM_WASM_URL?: string;
    }
}

window.CAP_CUSTOM_WASM_URL = "/wasm/cap_wasm_bg.wasm";

export {};
