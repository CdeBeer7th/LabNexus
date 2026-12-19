import { useEffect, useState } from "react";
import { Copy, Loader2, ShieldCheck, ShieldOff, Mail } from "lucide-react";
import { toast } from "sonner";
import { LoadError } from "@/components/common/LoadError";

import { useAuth, type MFAStatus, type TOTPSetupData } from "@/contexts/auth-context";
import { Button } from "@/components/ui/button";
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
    FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
    InputOTP,
    InputOTPGroup,
    InputOTPSlot,
} from "@/components/ui/input-otp";
import { cn } from "@/lib/utils";

type TOTPSetupStep = "idle" | "scanning" | "confirm-sent";

export function MFATab() {
    const {
        getMfaStatus,
        sendEnableEmailOtpCode,
        confirmEnableEmailOtp,
        sendDisableCode,
        disableEmailOtp,
        initiateTotpSetup,
        confirmTotpSetup,
        disableTotp,
        regenerateBackupCodes,
    } = useAuth();

    const [status, setStatus] = useState<MFAStatus | null>(null);
    const [loading, setLoading] = useState(true);

    // Email OTP enable/disable flow
    const [emailOtpStep, setEmailOtpStep] = useState<"idle" | "confirming-enable" | "confirming-disable">("idle");
    const [emailOtpCode, setEmailOtpCode] = useState("");
    const [emailOtpPassword, setEmailOtpPassword] = useState("");
    const [emailOtpSaving, setEmailOtpSaving] = useState(false);

    // TOTP setup flow
    const [totpStep, setTotpStep] = useState<TOTPSetupStep>("idle");
    const [totpSetupData, setTotpSetupData] = useState<TOTPSetupData | null>(null);
    const [totpConfirmCode, setTotpConfirmCode] = useState("");
    const [totpEmailCode, setTotpEmailCode] = useState("");
    const [totpSetupPassword, setTotpSetupPassword] = useState("");
    const [totpSaving, setTotpSaving] = useState(false);

    // TOTP disable / backup code regen flow
    const [totpDisableStep, setTotpDisableStep] = useState<"idle" | "disabling" | "regenerating">("idle");
    const [totpGateCode, setTotpGateCode] = useState("");
    const [totpGatePassword, setTotpGatePassword] = useState("");
    const [totpGateSaving, setTotpGateSaving] = useState(false);

    // Backup codes reveal (shown once after setup or regen)
    const [backupCodesReveal, setBackupCodesReveal] = useState<string[] | null>(null);

    const loadStatus = () =>
        getMfaStatus()
            .then(setStatus)
            .catch(() => toast.error("Failed to load MFA status"))
            .finally(() => setLoading(false));
    useEffect(() => {
        void loadStatus();
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // -----------------------------------------------------------------------
    // Email OTP handlers
    // -----------------------------------------------------------------------

    const handleStartEnableEmailOtp = async () => {
        setEmailOtpSaving(true);
        try {
            await sendEnableEmailOtpCode();
            setEmailOtpCode("");
            setEmailOtpPassword("");
            setEmailOtpStep("confirming-enable");
            toast.success("Check your email for a verification code.");
        } catch {
            toast.error("Failed to send code.");
        } finally {
            setEmailOtpSaving(false);
        }
    };

    const handleConfirmEnableEmailOtp = async (e: React.FormEvent) => {
        e.preventDefault();
        setEmailOtpSaving(true);
        try {
            const updated = await confirmEnableEmailOtp(emailOtpCode, emailOtpPassword);
            setStatus(updated);
            setEmailOtpStep("idle");
            setEmailOtpCode("");
            setEmailOtpPassword("");
            toast.success("Email verification codes enabled.");
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : "";
            toast.error(msg === "INVALID_PASSWORD" ? "Incorrect password." : "Invalid or expired code.");
            setEmailOtpCode("");
        } finally {
            setEmailOtpSaving(false);
        }
    };

    const handleStartDisableEmailOtp = async () => {
        setEmailOtpSaving(true);
        try {
            await sendDisableCode();
            setEmailOtpCode("");
            setEmailOtpPassword("");
            setEmailOtpStep("confirming-disable");
            toast.success("Check your email for a verification code.");
        } catch {
            toast.error("Failed to send code.");
        } finally {
            setEmailOtpSaving(false);
        }
    };

    const handleConfirmDisableEmailOtp = async (e: React.FormEvent) => {
        e.preventDefault();
        setEmailOtpSaving(true);
        try {
            const updated = await disableEmailOtp(emailOtpCode, emailOtpPassword);
            setStatus(updated);
            setEmailOtpStep("idle");
            setEmailOtpCode("");
            setEmailOtpPassword("");
            toast.success("Email verification codes disabled.");
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : "";
            toast.error(msg === "INVALID_PASSWORD" ? "Incorrect password." : "Invalid or expired code.");
            setEmailOtpCode("");
        } finally {
            setEmailOtpSaving(false);
        }
    };

    // -----------------------------------------------------------------------
    // TOTP setup handlers
    // -----------------------------------------------------------------------

    const handleInitTotpSetup = async () => {
        setTotpSaving(true);
        try {
            const data = await initiateTotpSetup();
            setTotpSetupData(data);
            setTotpConfirmCode("");
            setTotpEmailCode("");
            setTotpSetupPassword("");
            setTotpStep("scanning");
            toast.success("Check your email for a verification code.");
        } catch {
            toast.error("Failed to initiate setup.");
        } finally {
            setTotpSaving(false);
        }
    };

    const handleConfirmTotpSetup = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!totpSetupData) return;
        setTotpSaving(true);
        try {
            const codes = await confirmTotpSetup(
                totpSetupData.challenge_id,
                totpConfirmCode,
                totpEmailCode,
                totpSetupPassword,
            );
            const updated = await getMfaStatus();
            setStatus(updated);
            setTotpStep("idle");
            setTotpSetupData(null);
            setBackupCodesReveal(codes);
            toast.success("Authenticator app enabled.");
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : "Setup failed";
            if (msg === "INVALID_TOTP_CODE") toast.error("Invalid authenticator code.");
            else if (msg === "INVALID_EMAIL_CODE") toast.error("Invalid email code.");
            else if (msg === "INVALID_PASSWORD") toast.error("Incorrect password.");
            else toast.error("Setup failed. Please try again.");
            setTotpConfirmCode("");
            setTotpEmailCode("");
        } finally {
            setTotpSaving(false);
        }
    };

    // -----------------------------------------------------------------------
    // TOTP disable / backup code regen handlers
    // -----------------------------------------------------------------------

    const handleStartTotpDisable = async () => {
        setTotpGateSaving(true);
        try {
            await sendDisableCode();
            setTotpGateCode("");
            setTotpGatePassword("");
            setTotpDisableStep("disabling");
            toast.success("Check your email for a verification code.");
        } catch {
            toast.error("Failed to send code.");
        } finally {
            setTotpGateSaving(false);
        }
    };

    const handleConfirmTotpDisable = async (e: React.FormEvent) => {
        e.preventDefault();
        setTotpGateSaving(true);
        try {
            const updated = await disableTotp(totpGateCode, totpGatePassword);
            setStatus(updated);
            setTotpDisableStep("idle");
            setTotpGateCode("");
            setTotpGatePassword("");
            setBackupCodesReveal(null);
            toast.success("Authenticator app removed.");
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : "";
            toast.error(msg === "INVALID_PASSWORD" ? "Incorrect password." : "Invalid or expired code.");
            setTotpGateCode("");
        } finally {
            setTotpGateSaving(false);
        }
    };

    const handleStartRegenBackup = async () => {
        setTotpGateSaving(true);
        try {
            await sendDisableCode();
            setTotpGateCode("");
            setTotpGatePassword("");
            setTotpDisableStep("regenerating");
            toast.success("Check your email for a verification code.");
        } catch {
            toast.error("Failed to send code.");
        } finally {
            setTotpGateSaving(false);
        }
    };

    const handleConfirmRegenBackup = async (e: React.FormEvent) => {
        e.preventDefault();
        setTotpGateSaving(true);
        try {
            const codes = await regenerateBackupCodes(totpGateCode, totpGatePassword);
            const updated = await getMfaStatus();
            setStatus(updated);
            setTotpDisableStep("idle");
            setTotpGateCode("");
            setTotpGatePassword("");
            setBackupCodesReveal(codes);
            toast.success("Backup codes regenerated.");
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : "";
            toast.error(msg === "INVALID_PASSWORD" ? "Incorrect password." : "Invalid or expired code.");
            setTotpGateCode("");
        } finally {
            setTotpGateSaving(false);
        }
    };

    // -----------------------------------------------------------------------
    // Render
    // -----------------------------------------------------------------------

    if (loading) {
        return (
            <div className="flex justify-center py-16">
                <Loader2 className="size-8 animate-spin text-muted-foreground" />
            </div>
        );
    }

    if (!status) {
        return (
            <LoadError
                message="Your two-factor settings could not be loaded."
                onRetry={() => {
                    setLoading(true);
                    void loadStatus();
                }}
            />
        );
    }

    return (
        <div className="space-y-6">
            {/* Backup codes reveal — shown once after TOTP setup or regeneration */}
            {backupCodesReveal && (
                <Card className="border-amber-500/50 bg-amber-50 dark:bg-amber-950/20">
                    <CardHeader>
                        <CardTitle className="text-base text-amber-800 dark:text-amber-200">
                            Save your backup codes
                        </CardTitle>
                        <CardDescription className="text-amber-700 dark:text-amber-300">
                            These codes are shown only once. Store them somewhere safe — each can be used once if you lose access to your authenticator.
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        <div className="grid grid-cols-2 gap-2 rounded-lg bg-amber-100/50 dark:bg-amber-900/20 p-4 font-mono text-sm">
                            {backupCodesReveal.map((code, i) => (
                                <span key={i} className="tracking-widest">{code}</span>
                            ))}
                        </div>
                        <Button
                            variant="outline"
                            size="sm"
                            className="mt-3"
                            onClick={() => {
                                void navigator.clipboard.writeText(backupCodesReveal.join("\n"));
                                toast.success("Copied to clipboard");
                            }}
                        >
                            <Copy className="mr-1.5 size-3.5" />
                            Copy all
                        </Button>
                        <Button
                            variant="ghost"
                            size="sm"
                            className="mt-3 ml-2"
                            onClick={() => setBackupCodesReveal(null)}
                        >
                            Done
                        </Button>
                    </CardContent>
                </Card>
            )}

            {/* Email verification codes card */}
            <Card>
                <CardHeader>
                    <div className="flex items-start justify-between gap-4">
                        <div className="space-y-1">
                            <CardTitle className="flex items-center gap-2 text-base">
                                <Mail className="size-4 text-muted-foreground" />
                                Email verification codes
                            </CardTitle>
                            <CardDescription>
                                Receive a one-time code by email as a second factor on login.
                            </CardDescription>
                        </div>
                        <StatusBadge enabled={status.email_otp_enabled} />
                    </div>
                </CardHeader>
                <CardContent className="space-y-4">
                    {emailOtpStep === "idle" && (
                        status.email_otp_enabled ? (
                            <Button variant="outline" size="sm" onClick={handleStartDisableEmailOtp} disabled={emailOtpSaving}>
                                {emailOtpSaving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
                                Disable
                            </Button>
                        ) : (
                            <Button size="sm" onClick={handleStartEnableEmailOtp} disabled={emailOtpSaving}>
                                {emailOtpSaving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
                                Enable
                            </Button>
                        )
                    )}

                    {emailOtpStep !== "idle" && (
                        <form onSubmit={emailOtpStep === "confirming-enable" ? handleConfirmEnableEmailOtp : handleConfirmDisableEmailOtp} className="space-y-3">
                            <Field>
                                <FieldLabel>Verification code</FieldLabel>
                                <FieldDescription>
                                    Enter the 6-digit code sent to your email.
                                </FieldDescription>
                                <InputOTP maxLength={6} value={emailOtpCode} onChange={setEmailOtpCode}>
                                    <InputOTPGroup>
                                        {[0,1,2,3,4,5].map(i => <InputOTPSlot key={i} index={i} />)}
                                    </InputOTPGroup>
                                </InputOTP>
                            </Field>
                            <Field>
                                <FieldLabel htmlFor="email-otp-password">Current password</FieldLabel>
                                <Input
                                    id="email-otp-password"
                                    type="password"
                                    value={emailOtpPassword}
                                    onChange={(e) => setEmailOtpPassword(e.target.value)}
                                    autoComplete="current-password"
                                />
                            </Field>
                            <div className="flex gap-2">
                                <Button type="submit" size="sm" disabled={emailOtpSaving || emailOtpCode.length < 6 || !emailOtpPassword}>
                                    {emailOtpSaving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
                                    {emailOtpStep === "confirming-enable" ? "Confirm & enable" : "Confirm & disable"}
                                </Button>
                                <Button type="button" size="sm" variant="ghost" onClick={() => { setEmailOtpStep("idle"); setEmailOtpCode(""); setEmailOtpPassword(""); }}>
                                    Cancel
                                </Button>
                            </div>
                        </form>
                    )}
                </CardContent>
            </Card>

            {/* TOTP / Authenticator app card */}
            <Card>
                <CardHeader>
                    <div className="flex items-start justify-between gap-4">
                        <div className="space-y-1">
                            <CardTitle className="flex items-center gap-2 text-base">
                                <ShieldCheck className="size-4 text-muted-foreground" />
                                Authenticator app (TOTP)
                            </CardTitle>
                            <CardDescription>
                                Use Google Authenticator, Authy, or any TOTP-compatible app.
                            </CardDescription>
                        </div>
                        <StatusBadge enabled={status.totp_enabled} />
                    </div>
                </CardHeader>
                <CardContent className="space-y-4">
                    {/* Not yet set up */}
                    {!status.totp_enabled && totpStep === "idle" && (
                        <Button size="sm" onClick={handleInitTotpSetup} disabled={totpSaving}>
                            {totpSaving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
                            Set up authenticator
                        </Button>
                    )}

                    {/* QR code scanning + confirmation */}
                    {totpStep === "scanning" && totpSetupData && (
                        <form onSubmit={handleConfirmTotpSetup} className="space-y-4">
                            <p className="text-sm text-muted-foreground">
                                Scan this QR code with your authenticator app, then enter the 6-digit code it shows.
                            </p>
                            <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-start">
                                <img
                                    src={totpSetupData.qr_code_url}
                                    alt="TOTP QR code"
                                    className="size-40 rounded-lg border bg-white p-2"
                                />
                                <div className="space-y-2 text-sm">
                                    <p className="font-medium">Can't scan?</p>
                                    <p className="text-muted-foreground text-xs">Enter this code manually in your app:</p>
                                    <code className="block rounded bg-muted px-2 py-1 text-xs font-mono tracking-widest break-all">
                                        {totpSetupData.secret}
                                    </code>
                                </div>
                            </div>
                            <Field>
                                <FieldLabel>Code from authenticator app</FieldLabel>
                                <InputOTP maxLength={6} value={totpConfirmCode} onChange={setTotpConfirmCode}>
                                    <InputOTPGroup>
                                        {[0,1,2,3,4,5].map(i => <InputOTPSlot key={i} index={i} />)}
                                    </InputOTPGroup>
                                </InputOTP>
                            </Field>
                            <Field>
                                <FieldLabel>Email verification code</FieldLabel>
                                <FieldDescription>Check your email for a 6-digit code.</FieldDescription>
                                <InputOTP maxLength={6} value={totpEmailCode} onChange={setTotpEmailCode}>
                                    <InputOTPGroup>
                                        {[0,1,2,3,4,5].map(i => <InputOTPSlot key={i} index={i} />)}
                                    </InputOTPGroup>
                                </InputOTP>
                            </Field>
                            <Field>
                                <FieldLabel htmlFor="totp-setup-password">Current password</FieldLabel>
                                <Input
                                    id="totp-setup-password"
                                    type="password"
                                    value={totpSetupPassword}
                                    onChange={(e) => setTotpSetupPassword(e.target.value)}
                                    autoComplete="current-password"
                                />
                            </Field>
                            <div className="flex gap-2">
                                <Button
                                    type="submit"
                                    size="sm"
                                    disabled={totpSaving || totpConfirmCode.length < 6 || totpEmailCode.length < 6 || !totpSetupPassword}
                                >
                                    {totpSaving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
                                    Confirm setup
                                </Button>
                                <Button type="button" size="sm" variant="ghost" onClick={() => { setTotpStep("idle"); setTotpSetupData(null); setTotpSetupPassword(""); }}>
                                    Cancel
                                </Button>
                            </div>
                        </form>
                    )}

                    {/* TOTP enabled — manage options */}
                    {status.totp_enabled && totpStep === "idle" && totpDisableStep === "idle" && (
                        <div className="space-y-3">
                            <p className="text-sm text-muted-foreground">
                                Backup codes remaining: <strong>{status.totp_backup_codes_remaining}</strong>
                            </p>
                            <div className="flex flex-wrap gap-2">
                                <Button size="sm" variant="outline" onClick={handleStartRegenBackup} disabled={totpGateSaving}>
                                    {totpGateSaving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
                                    Regenerate backup codes
                                </Button>
                                <Button size="sm" variant="outline" onClick={handleStartTotpDisable} disabled={totpGateSaving}>
                                    <ShieldOff className="mr-1.5 size-3.5" />
                                    Remove authenticator
                                </Button>
                            </div>
                        </div>
                    )}

                    {/* Gate form — disable TOTP or regen backup codes */}
                    {totpDisableStep !== "idle" && (
                        <form
                            onSubmit={totpDisableStep === "disabling" ? handleConfirmTotpDisable : handleConfirmRegenBackup}
                            className="space-y-3"
                        >
                            <Field>
                                <FieldLabel>
                                    {totpDisableStep === "disabling" ? "Confirm removal" : "Confirm regeneration"}
                                </FieldLabel>
                                <FieldDescription>
                                    Enter the 6-digit code sent to your email.
                                </FieldDescription>
                                <InputOTP maxLength={6} value={totpGateCode} onChange={setTotpGateCode}>
                                    <InputOTPGroup>
                                        {[0,1,2,3,4,5].map(i => <InputOTPSlot key={i} index={i} />)}
                                    </InputOTPGroup>
                                </InputOTP>
                            </Field>
                            <Field>
                                <FieldLabel htmlFor="totp-gate-password">Current password</FieldLabel>
                                <Input
                                    id="totp-gate-password"
                                    type="password"
                                    value={totpGatePassword}
                                    onChange={(e) => setTotpGatePassword(e.target.value)}
                                    autoComplete="current-password"
                                />
                            </Field>
                            <div className="flex gap-2">
                                <Button
                                    type="submit"
                                    size="sm"
                                    variant={totpDisableStep === "disabling" ? "destructive" : "default"}
                                    disabled={totpGateSaving || totpGateCode.length < 6 || !totpGatePassword}
                                >
                                    {totpGateSaving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
                                    {totpDisableStep === "disabling" ? "Remove authenticator" : "Generate new codes"}
                                </Button>
                                <Button type="button" size="sm" variant="ghost" onClick={() => { setTotpDisableStep("idle"); setTotpGateCode(""); setTotpGatePassword(""); }}>
                                    Cancel
                                </Button>
                            </div>
                        </form>
                    )}
                </CardContent>
            </Card>
        </div>
    );
}

function StatusBadge({ enabled }: { enabled: boolean }) {
    return (
        <span className={cn(
            "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium",
            enabled
                ? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400"
                : "bg-muted text-muted-foreground",
        )}>
            {enabled ? (
                <><ShieldCheck className="size-3" /> Enabled</>
            ) : (
                <><ShieldOff className="size-3" /> Disabled</>
            )}
        </span>
    );
}
