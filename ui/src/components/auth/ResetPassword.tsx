import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { toast } from "sonner";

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
import { PasswordRequirements } from "@/components/common/PasswordRequirements";
import { useAuth, type MFAMethod } from "@/contexts/auth-context";
import { passwordPolicyErrors } from "@/utils/password-policy";
import { cn } from "@/lib/utils";
import AuthPageLayout from "./AuthPageLayout";

const ResetPassword = () => {
    const { checkResetPasswordMfa, sendResetPasswordEmailOtp, resetPassword } = useAuth();
    const [pass, setPass] = useState("");
    const [pass2, setPass2] = useState("");
    const navigate = useNavigate();
    const [submitting, setSubmitting] = useState(false);
    const [success, setSuccess] = useState(false);
    const { token } = useParams();

    // Token check — resolves whether this account needs a second factor
    // before the reset form (with its optional code field) can be shown.
    const [checking, setChecking] = useState(true);
    const [checkError, setCheckError] = useState(false);
    const [methods, setMethods] = useState<MFAMethod[]>([]);
    const [mfaMethod, setMfaMethod] = useState<MFAMethod>("totp");
    const [mfaCode, setMfaCode] = useState("");
    const [useBackupCode, setUseBackupCode] = useState(false);
    const [backupCode, setBackupCode] = useState("");

    useEffect(() => {
        if (!token) {
            setCheckError(true);
            setChecking(false);
            return;
        }
        checkResetPasswordMfa(token)
            .then(async (result) => {
                setMethods(result.methods);
                if (result.mfaRequired) {
                    const defaultMethod: MFAMethod = result.methods.includes("totp")
                        ? "totp"
                        : "email_otp";
                    setMfaMethod(defaultMethod);
                    if (defaultMethod === "email_otp") {
                        await sendResetPasswordEmailOtp(token).catch(() => {});
                    }
                }
            })
            .catch(() => setCheckError(true))
            .finally(() => setChecking(false));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [token]);

    const mfaRequired = methods.length > 0;

    const handleResendEmailOtp = async () => {
        if (!token) return;
        try {
            await sendResetPasswordEmailOtp(token);
            toast.success("Check your email for a new code.");
        } catch {
            toast.error("Failed to send code.");
        }
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        // The reset token is single-use on the server, so a password the policy
        // rejects must not be spent on a doomed request.
        const policyErrors = passwordPolicyErrors(pass);
        if (policyErrors.length > 0) {
            toast.warning(policyErrors[0]);
            return;
        }
        if (pass !== pass2) {
            toast.warning("Passwords do not match. Try again.");
            return;
        }

        const code = useBackupCode ? backupCode : mfaCode;
        const method: MFAMethod = useBackupCode ? "backup" : mfaMethod;
        if (mfaRequired && !code) {
            toast.warning("Enter your two-factor code to continue.");
            return;
        }

        setSubmitting(true);
        try {
            await toast
                .promise(
                    resetPassword(
                        pass,
                        token!,
                        mfaRequired ? method : undefined,
                        mfaRequired ? code : undefined,
                    ),
                    {
                        loading: "Saving new password…",
                        success: "Password updated!",
                        error: (err: unknown) => {
                            const msg = err instanceof Error ? err.message : "";
                            if (msg === "INVALID_MFA_CODE") return "Invalid or expired code.";
                            if (msg === "MFA_REQUIRED") return "Enter your two-factor code to continue.";
                            return "Failed to reset password";
                        },
                    },
                )
                .unwrap();
            setSuccess(true);
        } catch {
            // Error already shown by toast.promise
            setMfaCode("");
            setBackupCode("");
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <AuthPageLayout>
            <Card>
                <CardHeader className="text-center">
                    <CardTitle className="text-xl">Reset Password</CardTitle>
                    <CardDescription>
                        {success
                            ? "Your password has been updated."
                            : "Choose a new password for your account."}
                    </CardDescription>
                </CardHeader>
                <CardContent>
                    {checking ? (
                        <div className="flex justify-center py-8">
                            <Spinner />
                        </div>
                    ) : checkError ? (
                        <p className="text-center text-sm text-muted-foreground">
                            This reset link is invalid or has expired. Please request a new one.
                        </p>
                    ) : success ? (
                        <Button
                            type="button"
                            onClick={() => navigate("/login")}
                            className="w-full"
                        >
                            Go to Login
                        </Button>
                    ) : (
                        <form onSubmit={handleSubmit}>
                            <FieldGroup>
                                <Field>
                                    <FieldLabel htmlFor="new-password">
                                        New Password
                                    </FieldLabel>
                                    <Input
                                        id="new-password"
                                        type="password"
                                        value={pass}
                                        onChange={(e) =>
                                            setPass(e.target.value)
                                        }
                                        required
                                        placeholder="••••••••"
                                        autoComplete="new-password"
                                        aria-describedby="new-password-requirements"
                                    />
                                    <PasswordRequirements
                                        id="new-password-requirements"
                                        password={pass}
                                    />
                                </Field>
                                <Field>
                                    <FieldLabel htmlFor="confirm-new-password">
                                        Confirm Password
                                    </FieldLabel>
                                    <Input
                                        id="confirm-new-password"
                                        type="password"
                                        value={pass2}
                                        onChange={(e) =>
                                            setPass2(e.target.value)
                                        }
                                        required
                                        placeholder="••••••••"
                                        autoComplete="new-password"
                                    />
                                </Field>

                                {mfaRequired && (
                                    <>
                                        <Field>
                                            <FieldLabel>Two-factor authentication</FieldLabel>
                                        </Field>

                                        {methods.length > 1 && !useBackupCode && (
                                            <div className="flex rounded-lg bg-muted p-1 gap-1">
                                                {methods.includes("totp") && (
                                                    <button
                                                        type="button"
                                                        onClick={() => setMfaMethod("totp")}
                                                        className={cn(
                                                            "flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                                                            mfaMethod === "totp"
                                                                ? "bg-background text-foreground shadow-sm"
                                                                : "text-muted-foreground hover:text-foreground",
                                                        )}
                                                    >
                                                        Authenticator
                                                    </button>
                                                )}
                                                {methods.includes("email_otp") && (
                                                    <button
                                                        type="button"
                                                        onClick={async () => {
                                                            setMfaMethod("email_otp");
                                                            setMfaCode("");
                                                            await sendResetPasswordEmailOtp(token!).catch(() => {});
                                                        }}
                                                        className={cn(
                                                            "flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                                                            mfaMethod === "email_otp"
                                                                ? "bg-background text-foreground shadow-sm"
                                                                : "text-muted-foreground hover:text-foreground",
                                                        )}
                                                    >
                                                        Email Code
                                                    </button>
                                                )}
                                            </div>
                                        )}

                                        {useBackupCode ? (
                                            <Field>
                                                <FieldLabel htmlFor="backup-code">Backup code</FieldLabel>
                                                <Input
                                                    id="backup-code"
                                                    value={backupCode}
                                                    onChange={(e) =>
                                                        setBackupCode(e.target.value.toUpperCase())
                                                    }
                                                    placeholder="XXXXXXXXXXXXXXXX"
                                                    autoComplete="off"
                                                    maxLength={16}
                                                />
                                            </Field>
                                        ) : (
                                            <Field>
                                                <FieldLabel>
                                                    {mfaMethod === "totp"
                                                        ? "Code from authenticator app"
                                                        : "Code sent to your email"}
                                                </FieldLabel>
                                                <InputOTP maxLength={6} value={mfaCode} onChange={setMfaCode}>
                                                    <InputOTPGroup>
                                                        {[0, 1, 2, 3, 4, 5].map((i) => (
                                                            <InputOTPSlot key={i} index={i} />
                                                        ))}
                                                    </InputOTPGroup>
                                                </InputOTP>
                                            </Field>
                                        )}

                                        <div className="flex justify-between text-sm">
                                            {mfaMethod === "email_otp" && !useBackupCode && (
                                                <button
                                                    type="button"
                                                    onClick={handleResendEmailOtp}
                                                    className="text-muted-foreground hover:text-foreground"
                                                >
                                                    Resend code
                                                </button>
                                            )}
                                            {methods.includes("totp") && (
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setUseBackupCode((v) => !v);
                                                        setMfaCode("");
                                                        setBackupCode("");
                                                    }}
                                                    className="text-muted-foreground hover:text-foreground ml-auto"
                                                >
                                                    {useBackupCode ? "Use authenticator" : "Use backup code"}
                                                </button>
                                            )}
                                        </div>
                                    </>
                                )}

                                <Field>
                                    <Button
                                        type="submit"
                                        disabled={submitting}
                                        className="w-full"
                                    >
                                        {submitting && (
                                            <Spinner data-icon="inline-start" />
                                        )}
                                        {submitting
                                            ? "Saving…"
                                            : "Set Password"}
                                    </Button>
                                </Field>
                            </FieldGroup>
                        </form>
                    )}
                </CardContent>
            </Card>
        </AuthPageLayout>
    );
};

export default ResetPassword;
