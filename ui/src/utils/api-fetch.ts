// src/utils/api-fetch.ts
// Shared `fetch` wrapper that detects a 403 CAPTCHA_REVERIFICATION_REQUIRED
// response from the `/api` REST router (see require_captcha_valid in
// labnexus_server/web/middleware/reverify.py) and broadcasts it via a window
// event. A plain window event — rather than a React callback — is what lets
// this be called from both React contexts (AuthContext) and plain modules
// (utils/api.js) that aren't hooks and can't call useAuth().

export const CAPTCHA_REVERIFICATION_EVENT = "captcha-reverification-required";

export async function apiFetch(
    url: string,
    options?: RequestInit,
): Promise<Response> {
    const response = await fetch(url, options);
    if (response.status === 403) {
        try {
            const cloned = response.clone();
            const data = await cloned.json();
            if (data?.detail === "CAPTCHA_REVERIFICATION_REQUIRED") {
                window.dispatchEvent(new CustomEvent(CAPTCHA_REVERIFICATION_EVENT));
            }
        } catch {
            // Not JSON — ignore
        }
    }
    return response;
}
