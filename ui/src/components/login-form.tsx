import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";

import { cn } from "@/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { OAuthButtons } from "@/components/auth/OAuthButtons";
import { Button } from "@/components/ui/button";
import { CapWidgetField } from "@/components/common/CapWidgetField";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@/components/ui/card";
import {
    Field,
    FieldDescription,
    FieldGroup,
    FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
    InputOTP,
    InputOTPGroup,
    InputOTPSlot,
} from "@/components/ui/input-otp";
import { Spinner } from "@/components/ui/spinner";
import { useAuth, type MFAChallengeState, type MFAMethod } from "@/contexts/auth-context";

type LoginStep = "password" | "mfa-code";

const delay = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

/** Turn a LOGIN_RATE_LIMITED:<seconds> error into something a person can act on. */
function lockoutMessage(message: string): string {
    const seconds = Number(message.split(":")[1]);
    if (!Number.isFinite(seconds) || seconds <= 0) {
        return "Too many failed attempts. Please try again later.";
    }
    const minutes = Math.ceil(seconds / 60);
    const wait = seconds < 60 ? `${seconds} seconds` : `${minutes} minute${minutes === 1 ? "" : "s"}`;
    return `Too many failed attempts. Try again in ${wait}.`;
}

export function LoginForm({
    className,
    ...props
}: React.ComponentProps<"div">) {
    const {
        user,
        loading,
        loginPassword,
        completeMfaChallenge,
        sendMfaEmailOtp,
        existsButNotVerified,
        capEnabled,
        capSiteKey,
        capToken,
        setCapToken,
        capResetNonce,
        resetCaptcha,
    } = useAuth();

    const navigate = useNavigate();
    const location = useLocation();
    const [searchParams] = useSearchParams();
    const redirectTo = searchParams.get("redirect");
    const sharerName = searchParams.get("sharer");

    const [loginStep, setLoginStep] = useState<LoginStep>("password");

    // Password step
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [submitting, setSubmitting] = useState(false);

    // MFA challenge step
    const [challenge, setChallenge] = useState<MFAChallengeState | null>(null);
    const [mfaMethod, setMfaMethod] = useState<MFAMethod>("totp");
    const [mfaCode, setMfaCode] = useState("");
    const [useBackupCode, setUseBackupCode] = useState(false);
    const [backupCode, setBackupCode] = useState("");
    const [mfaEmailSent, setMfaEmailSent] = useState(false);
    const [resendCooldown, setResendCooldown] = useState(0);

    const showCaptcha = capEnabled && email.length > 0 && password.length > 0;

    // Whether the email-OTP method still needs an explicit "Send code" click
    // before a verification code can be entered.
    const awaitingEmailOtpSend =
        mfaMethod === "email_otp" && !useBackupCode && !mfaEmailSent;

    useEffect(() => {
        const dest = redirectTo ?? "/";
        if (user) { navigate(dest); return; }
        // Skip the login-form flash for someone who signed in recently — but
        // only while the session check is still in flight. Once it has
        // resolved with no user we know they are logged out (or the API is
        // unreachable); navigating anyway would just be bounced back here by
        // PrivateRoute, forever, mounting a fresh <cap-widget> on every hop.
        if (loading && !submitting) {
            const last = localStorage.getItem("lastLogin");
            if (last && Date.now() - new Date(last).getTime() < 12 * 60 * 60 * 1000) {
                navigate(dest);
            }
        }
    }, [navigate, submitting, user, redirectTo, loading]);

    // Hand-off from OAuthCallback: an OAuth login succeeded but the account
    // has MFA enabled, so the session cookie is intentionally not valid yet.
    // Jump straight into the same MFA challenge step the password flow uses.
    useEffect(() => {
        const oauthChallenge = (
            location.state as { oauthChallenge?: MFAChallengeState } | null
        )?.oauthChallenge;
        if (!oauthChallenge) return;

        setChallenge(oauthChallenge);
        const defaultMethod: MFAMethod = oauthChallenge.methods.includes("totp")
            ? "totp"
            : "email_otp";
        setMfaMethod(defaultMethod);
        setMfaEmailSent(false);
        setLoginStep("mfa-code");

        // Consume once — a refresh/back shouldn't replay a stale challenge token.
        navigate(location.pathname + location.search, { replace: true, state: {} });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        resetCaptcha();
        return () => resetCaptcha();
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // -----------------------------------------------------------------------
    // Password login (with MFA awareness)
    // -----------------------------------------------------------------------

    const handlePasswordSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setSubmitting(true);
        try {
            const result = await loginPassword(email, password, capToken ?? undefined);
            resetCaptcha();
            if (!result.mfaRequired) {
                navigate(redirectTo ?? "/");
                return;
            }
            const ch = result.challenge!;
            setChallenge(ch);
            const defaultMethod: MFAMethod = ch.methods.includes("totp") ? "totp" : "email_otp";
            setMfaMethod(defaultMethod);
            setMfaEmailSent(false);
            setLoginStep("mfa-code");
        } catch (err: unknown) {
            resetCaptcha();
            const msg = err instanceof Error ? err.message : "Login failed";
            if (msg === "LOGIN_USER_NOT_VERIFIED") {
                toast.error("Please verify your email before logging in.");
            } else if (msg.startsWith("LOGIN_RATE_LIMITED")) {
                toast.error(lockoutMessage(msg));
            } else {
                toast.error("Login failed. Check your credentials.");
            }
        } finally {
            setSubmitting(false);
        }
    };

    // -----------------------------------------------------------------------
    // MFA challenge: email-OTP send / resend
    // -----------------------------------------------------------------------

    const handleSendMfaEmailOtp = async () => {
        if (!challenge) return;
        setSubmitting(true);
        try {
            await sendMfaEmailOtp(challenge.challengeToken, capToken ?? undefined);
            resetCaptcha();
            setMfaEmailSent(true);
            toast.success("Code sent to your email.");
        } catch {
            // The captcha token is single-use and already redeemed by the
            // backend even on failure — a fresh one is required before retry.
            resetCaptcha();
            toast.error("Failed to send code. Please try again.");
        } finally {
            setSubmitting(false);
        }
    };

    const handleResendMfaEmailOtp = async () => {
        if (!challenge || resendCooldown > 0) return;
        try {
            await sendMfaEmailOtp(challenge.challengeToken, capToken ?? undefined);
            resetCaptcha();
            toast.success("Code resent to your email.");
        } catch {
            resetCaptcha();
            toast.error("Failed to resend code.");
            return;
        }
        setResendCooldown(10);
        for (let i = 9; i >= 0; i--) {
            await delay(1000);
            setResendCooldown(i);
        }
    };

    // -----------------------------------------------------------------------
    // MFA challenge verification
    // -----------------------------------------------------------------------

    const handleMfaSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!challenge || awaitingEmailOtpSend) return;
        setSubmitting(true);
        const code = useBackupCode ? backupCode : mfaCode;
        const method: MFAMethod = useBackupCode ? "backup" : mfaMethod;
        try {
            await toast
                .promise(completeMfaChallenge(challenge.challengeToken, code, method), {
                    loading: "Verifying…",
                    success: "Welcome back!",
                    error: (err: Error) => {
                        if (err.message.startsWith("LOGIN_RATE_LIMITED")) return lockoutMessage(err.message);
                        return err.message === "INVALID_MFA_CODE" ? "Incorrect code." : "Verification failed.";
                    },
                })
                .unwrap();
            navigate(redirectTo ?? "/");
        } catch {
            setMfaCode(""); setBackupCode("");
        } finally {
            setSubmitting(false);
        }
    };

    // -----------------------------------------------------------------------
    // Render
    // -----------------------------------------------------------------------

    return (
        <div className={cn("flex flex-col gap-6", className)} {...props}>
            {sharerName && (
                <Alert>
                    <AlertTitle>{sharerName} shared a workspace with you</AlertTitle>
                    <AlertDescription>
                        Sign in to accept the invitation and access the shared workspace.
                    </AlertDescription>
                </Alert>
            )}
            <Card className="rounded-2xl shadow-card">
                <CardHeader>
                    <CardTitle className="text-[21px] font-semibold tracking-[-0.015em]">Welcome back</CardTitle>
                    <CardDescription>Sign in to LabNexus</CardDescription>
                </CardHeader>
                <CardContent>
                    <FieldGroup>
                        <OAuthButtons action="sign in" />

                        {/* --- Password step --- */}
                        {loginStep === "password" && (
                            <form onSubmit={handlePasswordSubmit} className="contents">
                                <Field>
                                    <FieldLabel htmlFor="email">Email</FieldLabel>
                                    <Input
                                        id="email"
                                        type="email"
                                        placeholder="you@example.com"
                                        value={email}
                                        onChange={(e) => setEmail(e.target.value)}
                                        required
                                        autoComplete="email"
                                    />
                                </Field>
                                <Field>
                                    <div className="flex items-center">
                                        <FieldLabel htmlFor="password">Password</FieldLabel>
                                        <Link to="/reset" className="text-muted-foreground hover:text-brand ml-auto text-[13px] underline-offset-4 hover:underline">
                                            Forgot password?
                                        </Link>
                                    </div>
                                    <Input
                                        id="password"
                                        type="password"
                                        placeholder="••••••••"
                                        value={password}
                                        onChange={(e) => setPassword(e.target.value)}
                                        required
                                        autoComplete="current-password"
                                    />
                                </Field>
                                {capEnabled && (
                                    <CapWidgetField
                                        key={`password-${capResetNonce}`}
                                        className={showCaptcha ? "" : "hidden"}
                                        siteKey={capSiteKey}
                                        onSolve={setCapToken}
                                    />
                                )}
                                <Field>
                                    <Button
                                        type="submit"
                                        className="w-full"
                                        disabled={submitting || (capEnabled && !capToken)}
                                    >
                                        {submitting && <Spinner data-icon="inline-start" />}
                                        Sign in
                                    </Button>
                                </Field>
                                {existsButNotVerified && (
                                    // /verify/resend has its own CapWidgetField — kept off
                                    // this page so it's never a second, simultaneous
                                    // challenge alongside the password step's widget above.
                                    <Field>
                                        <Button
                                            type="button"
                                            variant="outline"
                                            className="w-full"
                                            asChild
                                        >
                                            <Link to="/verify/resend" state={{ email }}>
                                                Resend Verification Email
                                            </Link>
                                        </Button>
                                    </Field>
                                )}
                            </form>
                        )}

                        {/* --- MFA challenge step --- */}
                        {loginStep === "mfa-code" && challenge && (
                            <form onSubmit={handleMfaSubmit} className="contents">
                                <Field>
                                    <FieldLabel>Two-factor authentication</FieldLabel>
                                    <FieldDescription>
                                        {useBackupCode
                                            ? "Enter one of your backup codes."
                                            : mfaMethod === "totp"
                                                ? "Enter the 6-digit code from your authenticator app."
                                                : mfaEmailSent
                                                    ? "Enter the 6-digit code sent to your email."
                                                    : "Send a 6-digit code to your email to continue."}
                                    </FieldDescription>
                                </Field>

                                {/* Method selector (only if both methods are available) */}
                                {challenge.methods.length > 1 && !useBackupCode && (
                                    <div className="bg-sidebar flex gap-1 rounded-lg border p-1" role="tablist" aria-label="Verification method">
                                        {challenge.methods.includes("totp") && (
                                            <button
                                                type="button"
                                                role="tab"
                                                aria-selected={mfaMethod === "totp"}
                                                onClick={() => setMfaMethod("totp")}
                                                className={cn("h-8 flex-1 rounded-md px-3 text-sm font-semibold transition-colors",
                                                    mfaMethod === "totp" ? "bg-card text-foreground shadow-card" : "text-muted-foreground hover:text-foreground")}
                                            >Authenticator</button>
                                        )}
                                        {challenge.methods.includes("email_otp") && (
                                            <button
                                                type="button"
                                                role="tab"
                                                aria-selected={mfaMethod === "email_otp"}
                                                onClick={() => {
                                                    setMfaMethod("email_otp");
                                                    setMfaCode("");
                                                    setMfaEmailSent(false);
                                                }}
                                                className={cn("h-8 flex-1 rounded-md px-3 text-sm font-semibold transition-colors",
                                                    mfaMethod === "email_otp" ? "bg-card text-foreground shadow-card" : "text-muted-foreground hover:text-foreground")}
                                            >Email code</button>
                                        )}
                                    </div>
                                )}

                                {awaitingEmailOtpSend ? (
                                    <>
                                        {capEnabled && (
                                            <CapWidgetField
                                                key={`mfa-email-send-${capResetNonce}`}
                                                siteKey={capSiteKey}
                                                onSolve={setCapToken}
                                            />
                                        )}
                                        <Field>
                                            <Button
                                                type="button"
                                                className="w-full"
                                                onClick={handleSendMfaEmailOtp}
                                                disabled={submitting || (capEnabled && !capToken)}
                                            >
                                                {submitting && <Spinner data-icon="inline-start" />}
                                                Send code
                                            </Button>
                                        </Field>
                                    </>
                                ) : (
                                    <>
                                        {useBackupCode ? (
                                            <Field>
                                                <FieldLabel htmlFor="backup-code">Backup code</FieldLabel>
                                                <Input
                                                    id="backup-code"
                                                    value={backupCode}
                                                    onChange={(e) => setBackupCode(e.target.value.toUpperCase())}
                                                    placeholder="XXXXXXXXXXXXXXXX"
                                                    autoComplete="off"
                                                    maxLength={16}
                                                />
                                            </Field>
                                        ) : (
                                            <Field>
                                                <InputOTP
                                                    maxLength={6}
                                                    value={mfaCode}
                                                    onChange={setMfaCode}
                                                >
                                                    <InputOTPGroup>
                                                        {[0, 1, 2, 3, 4, 5].map((i) => (
                                                            <InputOTPSlot key={i} index={i} />
                                                        ))}
                                                    </InputOTPGroup>
                                                </InputOTP>
                                            </Field>
                                        )}

                                        <Field>
                                            <Button
                                                type="submit"
                                                className="w-full"
                                                disabled={submitting || (!useBackupCode && mfaCode.length < 6) || (useBackupCode && backupCode.length < 8)}
                                            >
                                                {submitting && <Spinner data-icon="inline-start" />}
                                                Verify
                                            </Button>
                                        </Field>

                                        {mfaMethod === "email_otp" && mfaEmailSent && !useBackupCode && capEnabled && (
                                            <CapWidgetField
                                                key={`mfa-email-resend-${capResetNonce}`}
                                                siteKey={capSiteKey}
                                                onSolve={setCapToken}
                                            />
                                        )}
                                    </>
                                )}

                                <div className="flex justify-between text-sm">
                                    {mfaMethod === "email_otp" && mfaEmailSent && !useBackupCode && (
                                        <button
                                            type="button"
                                            onClick={handleResendMfaEmailOtp}
                                            disabled={resendCooldown > 0 || (capEnabled && !capToken)}
                                            className="text-muted-foreground hover:text-foreground"
                                        >
                                            {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : "Resend code"}
                                        </button>
                                    )}
                                    {challenge.methods.includes("totp") && (
                                        <button type="button" onClick={() => { setUseBackupCode((v) => !v); setMfaCode(""); setBackupCode(""); }} className="text-muted-foreground hover:text-foreground ml-auto">
                                            {useBackupCode ? "Use authenticator" : "Use backup code"}
                                        </button>
                                    )}
                                </div>

                                <button
                                    type="button"
                                    onClick={() => {
                                        setLoginStep("password");
                                        setChallenge(null);
                                        setMfaCode("");
                                        setMfaEmailSent(false);
                                    }}
                                    className="text-sm text-muted-foreground hover:text-foreground text-center"
                                >
                                    ← Back to sign in
                                </button>
                            </form>
                        )}
                    </FieldGroup>
                </CardContent>
            </Card>

            <FieldDescription className="text-center text-[13px]">
                Don&apos;t have an account?{" "}
                <Link
                    to={`/register${redirectTo ? `?redirect=${encodeURIComponent(redirectTo)}${sharerName ? `&sharer=${encodeURIComponent(sharerName)}` : ""}` : ""}`}
                    className="text-brand font-semibold underline-offset-4 hover:underline"
                >
                    Sign up
                </Link>
            </FieldDescription>
        </div>
    );
}
