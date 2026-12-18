import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";

import {
    AuthContext,
    type AuthContextType,
    type AuthUser,
    type MFAMethod,
    type MFAStatus,
    type OAuthMfaCheckResult,
    type PasswordLoginResult,
    type ResetPasswordMfaCheck,
    type TOTPSetupData,
} from "./auth-context";
import { apiFetch, CAPTCHA_REVERIFICATION_EVENT } from "@/utils/api-fetch";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const generateCodeVerifier = () => {
    const array = new Uint32Array(28);
    window.crypto.getRandomValues(array);
    return Array.from(array, (dec) => ("0" + dec.toString(16)).substr(-2)).join("");
};

const generateState = () => {
    const array = new Uint32Array(16);
    window.crypto.getRandomValues(array);
    return Array.from(array, (dec) => ("0" + dec.toString(16)).substr(-2)).join("");
};

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

/** Seconds the server asked us to wait, from the Retry-After header. */
function retryAfterSeconds(response: Response): number {
    const raw = Number(response.headers.get("Retry-After"));
    return Number.isFinite(raw) && raw > 0 ? Math.ceil(raw) : 0;
}

const AuthProvider = ({ children }: { children: React.ReactNode }) => {
    const [user, setUser] = useState<AuthUser | null>(null);
    const [loading, setLoading] = useState(true);
    const [linkedAccounts, setLinkedAccounts] = useState<Record<string, unknown>>({});
    const [existsButNotVerified, setExistsButNotVerified] = useState(false);
    const [captchaRequired, setCaptchaRequired] = useState(false);
    const [capEnabled, setCapEnabled] = useState(false);
    const [capConfigLoaded, setCapConfigLoaded] = useState(false);
    const [capSiteKey, setCapSiteKey] = useState("");
    const [capToken, setCapToken] = useState<string | null>(null);
    const [capResetNonce, setCapResetNonce] = useState(0);

    const sessionCheckInFlight = useRef(false);
    // True once a /users/me round-trip has completed in this document. Until
    // then the localStorage debounce below must not short-circuit: on a fresh
    // page load `user` is always null, so skipping the request would report
    // "logged out" (loading=false, user=null) without ever asking the server.
    const sessionResolved = useRef(false);

    // Clears the (possibly already-redeemed) token AND bumps capResetNonce so
    // consumers keying <CapWidgetField> on it force a full remount — see the
    // capResetNonce doc comment in auth-context.ts for why clearing the token
    // string alone isn't enough.
    const resetCaptcha = useCallback(() => {
        setCapToken(null);
        setCapResetNonce((n) => n + 1);
    }, []);

    // -----------------------------------------------------------------------
    // Fetch captcha config once on mount
    // -----------------------------------------------------------------------
    useEffect(() => {
        const controller = new AbortController();
        fetch("/captcha/config", { signal: controller.signal })
            .then((r) => r.json())
            .then((data: { enabled: boolean; site_key: string }) => {
                setCapEnabled(data.enabled && !!data.site_key);
                setCapSiteKey(data.enabled ? data.site_key : "");
                setCapConfigLoaded(true);
            })
            .catch((e) => {
                if (e instanceof DOMException && e.name === "AbortError") return;
                setCapEnabled(false);
                setCapSiteKey("");
                setCapConfigLoaded(true);
            });
        return () => controller.abort();
    }, []);

    // -----------------------------------------------------------------------
    // apiFetch — intercepts 403 CAPTCHA_REVERIFICATION_REQUIRED
    //
    // The actual fetch-and-detect logic lives in utils/api-fetch.ts so that
    // plain (non-hook) modules — e.g. utils/api.js, called from OmexContext —
    // can trigger the same reverify redirect without needing useAuth(). It
    // broadcasts a window event on a 403 CAPTCHA_REVERIFICATION_REQUIRED
    // response; this is the one place that turns that into captchaRequired.
    // -----------------------------------------------------------------------
    useEffect(() => {
        const handleReverificationRequired = () => setCaptchaRequired(true);
        window.addEventListener(
            CAPTCHA_REVERIFICATION_EVENT,
            handleReverificationRequired,
        );
        return () =>
            window.removeEventListener(
                CAPTCHA_REVERIFICATION_EVENT,
                handleReverificationRequired,
            );
    }, []);

    // -----------------------------------------------------------------------
    // Session check (debounced)
    // -----------------------------------------------------------------------
    const checkSession = useCallback(async () => {
        if (sessionCheckInFlight.current) return;

        try {
            const lastCheck = localStorage.getItem("lastSessionCheck");
            const lastHost = localStorage.getItem("lastSessionHost");
            const currentHost = window.location.hostname;
            const now = Date.now();

            // The debounce collapses repeated in-page calls (OAuthCallback,
            // post-login) into one request. It is only valid once this
            // document already knows who the user is: a reload within the
            // window used to land here with user=null and then set
            // loading=false, so PrivateRoute bounced to /login, whose
            // lastLogin heuristic bounced straight back — an endless loop
            // that remounted a <cap-widget> (and its worker pool) on every
            // hop and never re-ran this check to break out.
            if (
                sessionResolved.current &&
                lastCheck &&
                now - Number(lastCheck) < 3_000 &&
                lastHost === currentHost
            ) {
                setLoading(false);
                return;
            }
            localStorage.setItem("lastSessionCheck", String(now));
            localStorage.setItem("lastSessionHost", currentHost);
        } catch (error) {
            console.error("Session check debounce failed:", error);
        }

        sessionCheckInFlight.current = true;

        try {
            const response = await fetch("/users/me", { credentials: "include" });
            if (response.ok) {
                const data = await response.json();
                setUser(data);
                localStorage.setItem("lastLogin", new Date().toISOString());
            } else {
                setUser(null);
                localStorage.removeItem("lastLogin");
            }
        } catch (error) {
            console.error("Session check failed:", error);
            setUser(null);
        } finally {
            sessionCheckInFlight.current = false;
            sessionResolved.current = true;
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void checkSession();
    }, [checkSession]);

    // -----------------------------------------------------------------------
    // Auth actions — no toasts; callers wrap in toast.promise()
    // -----------------------------------------------------------------------

    const login = useCallback(async (email: string, password: string, token?: string): Promise<boolean> => {
        const params = new URLSearchParams();
        params.append("username", email);
        params.append("password", password);
        if (token) params.append("cap_token", token);

        const response = await fetch("/auth/cookie/login", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: params.toString(),
        });

        if (response.ok) {
            localStorage.setItem("lastLogin", new Date().toISOString());
            localStorage.removeItem("lastSessionCheck");
            await checkSession();
            return true;
        }

        const error = await response.json().catch(() => ({ detail: "UNKNOWN" }));
        if (error.detail === "LOGIN_USER_NOT_VERIFIED") {
            setExistsButNotVerified(true);
            throw new Error("LOGIN_USER_NOT_VERIFIED");
        }
        throw new Error(error.detail ?? "Login failed");
    }, [checkSession]);

    const loginPassword = useCallback(async (
        email: string,
        password: string,
        capToken?: string,
    ): Promise<PasswordLoginResult> => {
        const response = await fetch("/auth/login", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email, password, cap_token: capToken ?? null }),
        });

        if (!response.ok) {
            // Brute-force lockout. Told apart from bad credentials so the form
            // can say "wait", not "check your password" — otherwise the user
            // keeps retrying and keeps extending the lockout.
            if (response.status === 429) {
                throw new Error(`LOGIN_RATE_LIMITED:${retryAfterSeconds(response)}`);
            }
            const error = await response.json().catch(() => ({ detail: "UNKNOWN" }));
            if (error.detail === "LOGIN_USER_NOT_VERIFIED") {
                setExistsButNotVerified(true);
                throw new Error("LOGIN_USER_NOT_VERIFIED");
            }
            throw new Error(error.detail ?? "Login failed");
        }

        const data = await response.json();
        if (data.mfa_required) {
            return {
                mfaRequired: true,
                challenge: {
                    challengeToken: data.challenge_token as string,
                    methods: data.methods as MFAMethod[],
                    email,
                },
            };
        }

        localStorage.setItem("lastLogin", new Date().toISOString());
        localStorage.removeItem("lastSessionCheck");
        await checkSession();
        return { mfaRequired: false };
    }, [checkSession]);

    const completeMfaChallenge = useCallback(async (
        challengeToken: string,
        code: string,
        method: MFAMethod,
    ): Promise<boolean> => {
        const response = await fetch("/auth/mfa/challenge", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ challenge_token: challengeToken, code, method }),
        });
        if (!response.ok) {
            if (response.status === 429) {
                throw new Error(`LOGIN_RATE_LIMITED:${retryAfterSeconds(response)}`);
            }
            const error = await response.json().catch(() => ({ detail: "UNKNOWN" }));
            throw new Error(error.detail ?? "MFA verification failed");
        }
        localStorage.setItem("lastLogin", new Date().toISOString());
        localStorage.removeItem("lastSessionCheck");
        await checkSession();
        return true;
    }, [checkSession]);

    const sendMfaEmailOtp = useCallback(async (challengeToken: string, capToken?: string): Promise<void> => {
        const response = await fetch("/auth/mfa/email-otp/send", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ challenge_token: challengeToken, cap_token: capToken ?? null }),
        });
        if (!response.ok) {
            const error = await response.json().catch(() => ({ detail: "UNKNOWN" }));
            throw new Error(error.detail ?? "Failed to send code");
        }
    }, []);

    const getMfaStatus = useCallback(async (): Promise<MFAStatus> => {
        const response = await fetch("/auth/mfa/status", { credentials: "include" });
        if (!response.ok) throw new Error("Failed to fetch MFA status");
        return response.json() as Promise<MFAStatus>;
    }, []);

    const sendEnableEmailOtpCode = useCallback(async (): Promise<void> => {
        const response = await fetch("/auth/mfa/email-otp/enable/send", {
            method: "POST",
            credentials: "include",
        });
        if (!response.ok) {
            const error = await response.json().catch(() => ({ detail: "UNKNOWN" }));
            throw new Error(error.detail ?? "Failed to send code");
        }
    }, []);

    const confirmEnableEmailOtp = useCallback(async (code: string, currentPassword: string): Promise<MFAStatus> => {
        const response = await fetch("/auth/mfa/email-otp/enable/confirm", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code, current_password: currentPassword }),
        });
        if (!response.ok) {
            const error = await response.json().catch(() => ({ detail: "UNKNOWN" }));
            throw new Error(error.detail ?? "Invalid code");
        }
        return response.json() as Promise<MFAStatus>;
    }, []);

    const sendDisableCode = useCallback(async (): Promise<void> => {
        const response = await fetch("/auth/mfa/disable/send", {
            method: "POST",
            credentials: "include",
        });
        if (!response.ok) {
            const error = await response.json().catch(() => ({ detail: "UNKNOWN" }));
            throw new Error(error.detail ?? "Failed to send code");
        }
    }, []);

    const disableEmailOtp = useCallback(async (code: string, currentPassword: string): Promise<MFAStatus> => {
        const response = await fetch("/auth/mfa/email-otp/disable", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code, current_password: currentPassword }),
        });
        if (!response.ok) {
            const error = await response.json().catch(() => ({ detail: "UNKNOWN" }));
            throw new Error(error.detail ?? "Invalid code");
        }
        return response.json() as Promise<MFAStatus>;
    }, []);

    const initiateTotpSetup = useCallback(async (): Promise<TOTPSetupData> => {
        const response = await fetch("/auth/mfa/totp/setup", {
            method: "POST",
            credentials: "include",
        });
        if (!response.ok) {
            const error = await response.json().catch(() => ({ detail: "UNKNOWN" }));
            throw new Error(error.detail ?? "Failed to initiate TOTP setup");
        }
        return response.json() as Promise<TOTPSetupData>;
    }, []);

    const confirmTotpSetup = useCallback(async (
        challengeId: string,
        totpCode: string,
        emailCode: string,
        currentPassword: string,
    ): Promise<string[]> => {
        const response = await fetch("/auth/mfa/totp/setup/confirm", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                challenge_id: challengeId,
                totp_code: totpCode,
                email_code: emailCode,
                current_password: currentPassword,
            }),
        });
        if (!response.ok) {
            const error = await response.json().catch(() => ({ detail: "UNKNOWN" }));
            throw new Error(error.detail ?? "Setup failed");
        }
        const data = await response.json() as { backup_codes: string[] };
        return data.backup_codes;
    }, []);

    const disableTotp = useCallback(async (emailCode: string, currentPassword: string): Promise<MFAStatus> => {
        const response = await fetch("/auth/mfa/totp/disable", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code: emailCode, current_password: currentPassword }),
        });
        if (!response.ok) {
            const error = await response.json().catch(() => ({ detail: "UNKNOWN" }));
            throw new Error(error.detail ?? "Invalid code");
        }
        return response.json() as Promise<MFAStatus>;
    }, []);

    const regenerateBackupCodes = useCallback(async (emailCode: string, currentPassword: string): Promise<string[]> => {
        const response = await fetch("/auth/mfa/totp/backup-codes/regenerate", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code: emailCode, current_password: currentPassword }),
        });
        if (!response.ok) {
            const error = await response.json().catch(() => ({ detail: "UNKNOWN" }));
            throw new Error(error.detail ?? "Invalid code");
        }
        const data = await response.json() as { backup_codes: string[] };
        return data.backup_codes;
    }, []);

    const register = useCallback(async (
        email: string,
        password: string,
        displayname: string,
        token?: string,
    ): Promise<boolean> => {
        const payload: Record<string, unknown> = {
            email,
            password,
            is_active: true,
            is_superuser: false,
            is_verified: false,
            display_name: displayname,
        };
        if (token) payload.cap_token = token;

        const response = await fetch("/auth/register", {
            method: "POST",
            mode: "cors",
            headers: { "Content-Type": "application/json" },
            credentials: "omit",
            body: JSON.stringify(payload),
        });

        if (response.ok) return true;

        const errorData = await response.json().catch(() => ({ detail: "UNKNOWN" }));
        if (errorData.detail === "REGISTER_USER_ALREADY_EXISTS") {
            throw new Error("REGISTER_USER_ALREADY_EXISTS");
        }
        // The server-side password policy answers with an object detail
        // ({code, reason}); passing that straight to Error() would show the
        // user "[object Object]" instead of the rule they missed.
        if (errorData.detail?.code === "REGISTER_INVALID_PASSWORD") {
            throw new Error(errorData.detail.reason ?? "Password does not meet the requirements");
        }
        throw new Error(
            typeof errorData.detail === "string" ? errorData.detail : "Registration failed",
        );
    }, []);

    const forgotPassword = useCallback(async (email: string, token?: string): Promise<boolean> => {
        const payload: Record<string, string> = { email };
        if (token) payload.cap_token = token;

        const response = await fetch("/auth/forgot-password", {
            method: "POST",
            mode: "cors",
            headers: { "Content-Type": "application/json" },
            credentials: "omit",
            body: JSON.stringify(payload),
        });

        if (response.ok) return true;
        throw new Error("Failed to send password reset email");
    }, []);

    const checkResetPasswordMfa = useCallback(async (token: string): Promise<ResetPasswordMfaCheck> => {
        const response = await fetch("/auth/reset-password/check", {
            method: "POST",
            mode: "cors",
            headers: { "Content-Type": "application/json" },
            credentials: "omit",
            body: JSON.stringify({ token }),
        });

        if (!response.ok) throw new Error("Invalid or expired reset link");
        const data = await response.json();
        return { mfaRequired: data.mfa_required, methods: data.methods };
    }, []);

    const sendResetPasswordEmailOtp = useCallback(async (token: string): Promise<void> => {
        const response = await fetch("/auth/reset-password/send-email-otp", {
            method: "POST",
            mode: "cors",
            headers: { "Content-Type": "application/json" },
            credentials: "omit",
            body: JSON.stringify({ token }),
        });
        if (!response.ok) {
            const error = await response.json().catch(() => ({ detail: "UNKNOWN" }));
            throw new Error(error.detail ?? "Failed to send code");
        }
    }, []);

    const resetPassword = useCallback(async (
        pass: string,
        token: string,
        method?: MFAMethod,
        code?: string,
    ): Promise<boolean> => {
        const response = await fetch("/auth/reset-password", {
            method: "POST",
            mode: "cors",
            headers: { "Content-Type": "application/json" },
            credentials: "omit",
            body: JSON.stringify({ password: pass, token, method, code }),
        });

        if (response.ok) return true;
        const error = await response.json().catch(() => ({ detail: "UNKNOWN" }));
        const detail = error?.detail;
        if (typeof detail === "string") throw new Error(detail);
        // The password policy answers with an object detail ({code, reason});
        // the reason names the rule that was missed, so pass it through rather
        // than collapsing it into a generic failure.
        if (detail?.code === "RESET_PASSWORD_INVALID_PASSWORD") {
            throw new Error(detail.reason ?? "Password does not meet the requirements");
        }
        throw new Error("Failed to reset password");
    }, []);

    const verifyUser = useCallback(async (token: string): Promise<boolean> => {
        const response = await fetch("/auth/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token }),
        });

        if (response.ok) return true;

        const data = await response.json().catch(() => ({ detail: "UNKNOWN" }));
        if (data.detail === "VERIFY_USER_ALREADY_VERIFIED") {
            throw new Error("VERIFY_USER_ALREADY_VERIFIED");
        }
        throw new Error("Verification failed");
    }, []);

    const requestVerifyUser = useCallback(async (email: string, capToken?: string): Promise<boolean> => {
        const response = await fetch("/auth/request-verify-token", {
            method: "POST",
            mode: "cors",
            headers: { "Content-Type": "application/json" },
            credentials: "omit",
            body: JSON.stringify({ email, cap_token: capToken ?? null }),
        });

        if (response.ok) return true;
        throw new Error("Failed to send verification email");
    }, []);

    const verifyEmailForRegistration = useCallback(async (
        email: string,
    ): Promise<boolean> => {
        // Pre-flight email availability check. Not captcha-gated — the single
        // solved Cap token is single-use and reserved for /auth/register.
        const response = await fetch("/auth/user/email/verify", {
            method: "POST",
            mode: "cors",
            headers: { "Content-Type": "application/json" },
            credentials: "omit",
            body: JSON.stringify({ email }),
        });

        if (response.ok) return true;
        throw new Error("Please enter a valid email");
    }, []);

    const reverify = useCallback(async (token: string): Promise<void> => {
        const response = await fetch("/captcha/reverify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ cap_token: token }),
        });

        if (!response.ok) {
            const data = await response.json().catch(() => null);
            resetCaptcha();
            throw new Error(data?.detail ?? "Verification failed");
        }

        setCaptchaRequired(false);
        resetCaptcha();
    }, [resetCaptcha]);

    const loginWithOAuth = useCallback(async (provider: string): Promise<boolean> => {
        const codeVerifier = generateCodeVerifier();
        localStorage.setItem("code_verifier", codeVerifier);

        const state = generateState();
        localStorage.setItem("oauth_state", state);
        const redirectParam = new URLSearchParams(window.location.search).get(
            "redirect",
        );
        const returnTo =
            redirectParam &&
            redirectParam.startsWith("/") &&
            !redirectParam.startsWith("//")
                ? redirectParam
                : window.location.pathname === "/login" ||
                    window.location.pathname === "/register"
                  ? "/dash"
                  : window.location.pathname;
        localStorage.setItem("returnTo", returnTo);

        const response = await fetch(
            `/auth/${provider}/cookie/authorize?` +
                new URLSearchParams({ code_verifier: codeVerifier, state }),
        );
        const data = await response.json();

        if (data.authorization_url) {
            window.location.href = data.authorization_url;
            return true;
        }
        throw new Error("No authorization URL received");
    }, []);

    // OAuth callbacks mint a session cookie with no MFA claim (see
    // MFAAwareJWTStrategy's docstring), so the very next authenticated
    // request 401s for MFA-enabled accounts with no explanation. This reads
    // that same cookie server-side (ignoring the MFA gate, purely to identify
    // who just signed in) and — if the account has MFA enabled — returns a
    // challenge_token via the same shape as loginPassword's MFA branch, so
    // callers can hand off straight into the existing MFA challenge UI.
    const checkOAuthMfa = useCallback(async (): Promise<OAuthMfaCheckResult> => {
        const response = await fetch("/auth/oauth/mfa-check", {
            method: "POST",
            credentials: "include",
        });
        if (!response.ok) return { mfaRequired: false };

        const data = await response.json();
        if (!data.mfa_required) return { mfaRequired: false };

        return {
            mfaRequired: true,
            challenge: {
                challengeToken: data.challenge_token as string,
                methods: data.methods as MFAMethod[],
                email: data.email as string,
            },
        };
    }, []);

    const associateWithOAuth = useCallback(async (provider: string): Promise<boolean> => {
        const codeVerifier = generateCodeVerifier();
        localStorage.setItem("code_verifier", codeVerifier);

        const state = generateState();
        localStorage.setItem("oauth_state", state);

        const response = await fetch(
            `/auth/${provider}/cookie/associate/authorize?` +
                new URLSearchParams({ code_verifier: codeVerifier, state }),
        );
        const data = await response.json();

        if (data.authorization_url) {
            window.location.href = data.authorization_url;
            return true;
        }
        throw new Error("No authorization URL received");
    }, []);

    const logout = useCallback(async (): Promise<boolean> => {
        await fetch("/auth/cookie/logout", {
            method: "POST",
            credentials: "include",
        });
        setUser(null);
        localStorage.removeItem("lastLogin");
        localStorage.removeItem("lastSessionCheck");
        setLinkedAccounts({});
        return true;
    }, []);

    const contextValue = useMemo<AuthContextType>(
        () => ({
            user,
            loading,
            linkedAccounts,
            existsButNotVerified,
            setExistsButNotVerified,
            captchaRequired,
            setCaptchaRequired,
            capEnabled,
            capConfigLoaded,
            capSiteKey,
            capToken,
            setCapToken,
            capResetNonce,
            resetCaptcha,
            apiFetch,
            login,
            loginPassword,
            completeMfaChallenge,
            sendMfaEmailOtp,
            loginWithOAuth,
            checkOAuthMfa,
            logout,
            checkSession,
            setUser,
            register,
            associateWithOAuth,
            forgotPassword,
            checkResetPasswordMfa,
            sendResetPasswordEmailOtp,
            resetPassword,
            requestVerifyUser,
            verifyUser,
            verifyEmailForRegistration,
            reverify,
            getMfaStatus,
            sendEnableEmailOtpCode,
            confirmEnableEmailOtp,
            sendDisableCode,
            disableEmailOtp,
            initiateTotpSetup,
            confirmTotpSetup,
            disableTotp,
            regenerateBackupCodes,
        }),
        [
            user,
            loading,
            linkedAccounts,
            existsButNotVerified,
            captchaRequired,
            capEnabled,
            capConfigLoaded,
            capSiteKey,
            capToken,
            capResetNonce,
            resetCaptcha,
            login,
            loginPassword,
            completeMfaChallenge,
            sendMfaEmailOtp,
            loginWithOAuth,
            checkOAuthMfa,
            logout,
            checkSession,
            register,
            associateWithOAuth,
            forgotPassword,
            checkResetPasswordMfa,
            sendResetPasswordEmailOtp,
            resetPassword,
            requestVerifyUser,
            verifyUser,
            verifyEmailForRegistration,
            reverify,
            getMfaStatus,
            sendEnableEmailOtpCode,
            confirmEnableEmailOtp,
            sendDisableCode,
            disableEmailOtp,
            initiateTotpSetup,
            confirmTotpSetup,
            disableTotp,
            regenerateBackupCodes,
        ],
    );

    // -----------------------------------------------------------------------
    // Provider value
    // -----------------------------------------------------------------------

    return (
        <AuthContext.Provider value={contextValue}>
            {children}
        </AuthContext.Provider>
    );
};

export default AuthProvider;
