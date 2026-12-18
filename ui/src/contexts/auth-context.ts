import { createContext, useContext } from "react";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AuthUser {
    id: string;
    email: string;
    display_name?: string;
    is_active: boolean;
    is_superuser: boolean;
    is_verified: boolean;
    totp_enabled?: boolean;
    email_otp_enabled?: boolean;
    [key: string]: unknown;
}

export type MFAMethod = "totp" | "email_otp" | "backup";

export interface MFAChallengeState {
    challengeToken: string;
    methods: MFAMethod[];
    email: string;
}

export interface MFAStatus {
    totp_enabled: boolean;
    email_otp_enabled: boolean;
    totp_backup_codes_remaining: number;
}

export interface TOTPSetupData {
    qr_code_url: string;
    secret: string;
    challenge_id: string;
}

export interface PasswordLoginResult {
    mfaRequired: boolean;
    challenge?: MFAChallengeState;
}

export type OAuthMfaCheckResult = PasswordLoginResult;

export interface ResetPasswordMfaCheck {
    mfaRequired: boolean;
    methods: MFAMethod[];
}

export function isAdminUser(user: AuthUser | null | undefined): boolean {
    return !!user && user.is_superuser;
}

export interface AuthContextType {
    /* user state */
    user: AuthUser | null;
    loading: boolean;
    linkedAccounts: Record<string, unknown>;
    existsButNotVerified: boolean;
    setExistsButNotVerified: (v: boolean) => void;

    /* captcha */
    capEnabled: boolean;
    /**
     * True once the /captcha/config fetch has settled (success or failure).
     * capEnabled starts false and only becomes meaningful after this flips —
     * consumers that react to "captcha is off" (e.g. ReverifyPage bailing out
     * of a stale requirement) must gate on this too, or they'll misfire
     * during the brief window before the fetch resolves.
     */
    capConfigLoaded: boolean;
    capSiteKey: string;
    capToken: string | null;
    setCapToken: (token: string | null) => void;
    /**
     * Bumped by resetCaptcha() on every call. CapJS tokens are single-use —
     * the backend redeems them on verification even when the request fails
     * for an unrelated reason (wrong password, duplicate email, etc.), so
     * after any failed attempt the widget must fetch a brand-new challenge,
     * not just have its stale token cleared. Consumers pass this as the
     * `key` on <CapWidgetField>/<CapWidget> to force a full remount (the
     * only reliable way to make the underlying <cap-widget> custom element
     * re-run its challenge-fetch lifecycle).
     */
    capResetNonce: number;
    resetCaptcha: () => void;
    captchaRequired: boolean;
    setCaptchaRequired: (v: boolean) => void;

    /* auth actions — return true/data on success, throw on failure */
    login: (email: string, password: string, capToken?: string) => Promise<boolean>;
    loginPassword: (email: string, password: string, capToken?: string) => Promise<PasswordLoginResult>;
    completeMfaChallenge: (challengeToken: string, code: string, method: MFAMethod) => Promise<boolean>;
    sendMfaEmailOtp: (challengeToken: string, capToken?: string) => Promise<void>;
    loginWithOAuth: (provider: string) => Promise<boolean>;
    checkOAuthMfa: () => Promise<OAuthMfaCheckResult>;
    logout: () => Promise<boolean>;
    checkSession: () => Promise<void>;
    setUser: (user: AuthUser | null) => void;
    register: (email: string, password: string, displayName: string, capToken?: string) => Promise<boolean>;
    forgotPassword: (email: string, capToken?: string) => Promise<boolean>;
    checkResetPasswordMfa: (token: string) => Promise<ResetPasswordMfaCheck>;
    sendResetPasswordEmailOtp: (token: string) => Promise<void>;
    resetPassword: (
        pass: string,
        token: string,
        method?: MFAMethod,
        code?: string,
    ) => Promise<boolean>;
    requestVerifyUser: (email: string, capToken?: string) => Promise<boolean>;
    verifyUser: (token: string) => Promise<boolean>;
    verifyEmailForRegistration: (email: string) => Promise<boolean>;
    associateWithOAuth: (provider: string) => Promise<boolean>;
    reverify: (token: string) => Promise<void>;

    /* MFA settings */
    getMfaStatus: () => Promise<MFAStatus>;
    sendEnableEmailOtpCode: () => Promise<void>;
    confirmEnableEmailOtp: (code: string, currentPassword: string) => Promise<MFAStatus>;
    sendDisableCode: () => Promise<void>;
    disableEmailOtp: (code: string, currentPassword: string) => Promise<MFAStatus>;
    initiateTotpSetup: () => Promise<TOTPSetupData>;
    confirmTotpSetup: (
        challengeId: string,
        totpCode: string,
        emailCode: string,
        currentPassword: string,
    ) => Promise<string[]>;
    disableTotp: (emailCode: string, currentPassword: string) => Promise<MFAStatus>;
    regenerateBackupCodes: (emailCode: string, currentPassword: string) => Promise<string[]>;

    /* fetch wrapper */
    apiFetch: (url: string, options?: RequestInit) => Promise<Response>;
}

export const AuthContext = createContext<AuthContextType | null>(null);

/**
 * Convenience hook — throws if used outside AuthProvider so consumers always
 * get a non-null value without needing to assert.
 */
export function useAuth(): AuthContextType {
    const ctx = useContext(AuthContext);
    if (!ctx) throw new Error("useAuth must be used within an AuthProvider");
    return ctx;
}
