import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { CheckCircle2 } from "lucide-react";

import { OAuthButtons } from "@/components/auth/OAuthButtons";
import { Button } from "@/components/ui/button";
import { CapWidgetField } from "@/components/common/CapWidgetField";
import { PasswordRequirements } from "@/components/common/PasswordRequirements";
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
    FieldError,
    FieldGroup,
    FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useAuth } from "@/contexts/auth-context";
import { isPasswordCompliant } from "@/utils/password-policy";

export function SignupForm({ ...props }: React.ComponentProps<typeof Card>) {
    const {
        register,
        verifyEmailForRegistration,
        capEnabled,
        capSiteKey,
        capToken,
        setCapToken,
        capResetNonce,
        resetCaptcha,
    } = useAuth();

    const [searchParams] = useSearchParams();
    const redirectTo = searchParams.get("redirect");
    const sharerName = searchParams.get("sharer");

    const [name, setName] = useState("");
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [pass2, setPass2] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [pressed, setPressed] = useState<string | null>(null);
    const [registrationSuccess, setRegistrationSuccess] = useState(false);
    const [passwordMismatch, setPasswordMismatch] = useState(false);
    const [passwordInvalid, setPasswordInvalid] = useState(false);
    const showCaptcha = capEnabled && email.length > 0 && password.length > 0;

    // Reset captcha token when this form mounts
    useEffect(() => {
        resetCaptcha();
        return () => resetCaptcha();
    }, []);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        if (!isPasswordCompliant(password, email)) {
            // The checklist under the field already says which rule is missed;
            // this only stops the request that the server would reject anyway.
            setPasswordInvalid(true);
            return;
        }
        setPasswordInvalid(false);

        if (password !== pass2) {
            setPasswordMismatch(true);
            return;
        }
        setPasswordMismatch(false);

        setSubmitting(true);
        try {
            // Validate email first (no toast wrapping — quick validation).
            // This pre-flight check is NOT captcha-gated: the single solved Cap
            // token is single-use and reserved for the /auth/register call below.
            const emailValid = await verifyEmailForRegistration(email).catch(
                (err: Error) => {
                    toast.error(err.message);
                    return false;
                },
            );
            if (!emailValid) return;

            // .unwrap() awaits the underlying register() promise (toast.promise
            // itself resolves immediately with the toast id), so the success
            // screen only renders once the loading toast has resolved.
            await toast
                .promise(register(email, password, name, capToken ?? undefined), {
                    loading: "Creating your account…",
                    success: "Account created! Check your email.",
                    error: (err: Error) => {
                        if (err.message === "REGISTER_USER_ALREADY_EXISTS") {
                            return "An account with this email already exists.";
                        }
                        return "Registration failed";
                    },
                })
                .unwrap();

            // Verification email is sent by the backend during registration.
            setPass2("");
            setName("");
            setRegistrationSuccess(true);
            // The token that just registered the account is spent; clear it
            // rather than leaving the stale-but-truthy value around (e.g. if
            // the user navigates back to this form via the browser's back
            // button, the submit button shouldn't look ready to go).
            resetCaptcha();
        } catch {
            // Error already shown by toast.promise
            resetCaptcha();
        } finally {
            setSubmitting(false);
        }
    };

    const loginLink = `/login${redirectTo ? `?redirect=${encodeURIComponent(redirectTo)}${sharerName ? `&sharer=${encodeURIComponent(sharerName)}` : ""}` : ""}`;

    return (
        <>
            {sharerName && (
                <Alert className="mb-6">
                    <AlertTitle>{sharerName} shared a workspace with you</AlertTitle>
                    <AlertDescription>
                        Create an account to accept the invitation and access the shared workspace.
                    </AlertDescription>
                </Alert>
            )}
            <Card className="rounded-2xl shadow-card" {...props}>
                <CardHeader>
                    <CardTitle className="text-[21px] font-semibold tracking-[-0.015em]">Create an account</CardTitle>
                    <CardDescription>
                        Enter your information below to get started
                    </CardDescription>
                </CardHeader>
                <CardContent>
                    {registrationSuccess ? (
                        <div className="flex flex-col gap-4">
                            <Alert>
                                <CheckCircle2 />
                                <AlertTitle>Registration successful!</AlertTitle>
                                <AlertDescription>
                                    Please check your email to verify your account.
                                </AlertDescription>
                            </Alert>
                            {/* CapWidgetField deliberately lives on /verify/resend, not
                                here — this page already has its own registration-form
                                widget mounted (conditionally hidden) just below, and two
                                <cap-widget> instances should never coexist on one page. */}
                            <Button asChild className="w-full">
                                <Link to="/verify/resend" state={{ email }}>
                                    Resend Verification Email
                                </Link>
                            </Button>
                            <FieldDescription className="text-center">
                                <Link
                                    to={loginLink}
                                    className="text-brand font-semibold underline-offset-4 hover:underline"
                                >
                                    Return to sign in
                                </Link>
                            </FieldDescription>
                        </div>
                    ) : (
                        <form onSubmit={handleSubmit}>
                            <FieldGroup>
                                <OAuthButtons action="sign up" />

                                <Field>
                                    <FieldLabel htmlFor="name">
                                        Display Name
                                    </FieldLabel>
                                    <Input
                                        id="name"
                                        type="text"
                                        placeholder="my_name_without_spaces"
                                        required
                                        value={name}
                                        onChange={(e) => {
                                            if (
                                                e.target.value !== "" &&
                                                !/^[a-zA-Z0-9_]+$/.test(
                                                    e.target.value,
                                                ) &&
                                                pressed !== "Backspace"
                                            ) {
                                                toast.warning(
                                                    "Only letters, numbers and underscores accepted.",
                                                );
                                                return;
                                            }
                                            setName(e.target.value);
                                        }}
                                        onKeyDown={(e) => setPressed(e.key)}
                                    />
                                    <FieldDescription>
                                        Your public alias on the platform.
                                    </FieldDescription>
                                </Field>
                                <Field>
                                    <FieldLabel htmlFor="signup-email">
                                        Email
                                    </FieldLabel>
                                    <Input
                                        id="signup-email"
                                        type="email"
                                        placeholder="you@example.com"
                                        required
                                        value={email}
                                        onChange={(e) => setEmail(e.target.value)}
                                    />
                                    <FieldDescription>
                                        We&apos;ll never share your email with
                                        anyone.
                                    </FieldDescription>
                                </Field>
                                <Field data-invalid={passwordInvalid}>
                                    <FieldLabel htmlFor="signup-password">
                                        Password
                                    </FieldLabel>
                                    <Input
                                        id="signup-password"
                                        type="password"
                                        required
                                        autoComplete="new-password"
                                        value={password}
                                        onChange={(e) => {
                                            setPassword(e.target.value);
                                            if (passwordInvalid) setPasswordInvalid(false);
                                        }}
                                        aria-invalid={passwordInvalid}
                                        aria-describedby="signup-password-requirements"
                                    />
                                    <PasswordRequirements
                                        id="signup-password-requirements"
                                        password={password}
                                        email={email}
                                    />
                                </Field>
                                <Field data-invalid={passwordMismatch}>
                                    <FieldLabel htmlFor="confirm-password">
                                        Confirm Password
                                    </FieldLabel>
                                    <Input
                                        id="confirm-password"
                                        type="password"
                                        required
                                        value={pass2}
                                        onChange={(e) => {
                                            setPass2(e.target.value);
                                            if (passwordMismatch) setPasswordMismatch(false);
                                        }}
                                        aria-invalid={passwordMismatch}
                                    />
                                    <FieldError
                                        errors={
                                            passwordMismatch
                                                ? [{ message: "Passwords do not match." }]
                                                : undefined
                                        }
                                    />
                                </Field>
                                {capEnabled && (
                                    <CapWidgetField
                                        key={`register-${capResetNonce}`}
                                        className={showCaptcha ? "" : "hidden"}
                                        siteKey={capSiteKey}
                                        onSolve={setCapToken}
                                    />
                                )}
                                <Field>
                                    <Button
                                        type="submit"
                                        disabled={submitting || (capEnabled && !capToken)}
                                        className="w-full"
                                    >
                                        {submitting && (
                                            <Spinner data-icon="inline-start" />
                                        )}
                                        {submitting
                                            ? "Creating account…"
                                            : "Create Account"}
                                    </Button>
                                </Field>
                            </FieldGroup>
                        </form>
                    )}
                </CardContent>

                {!registrationSuccess && (
                    <div className="text-muted-foreground pb-6 text-center text-[13px]">
                        Already have an account?{" "}
                        <Link
                            to={loginLink}
                            className="text-brand font-semibold underline-offset-4 hover:underline"
                        >
                            Sign in
                        </Link>
                    </div>
                )}
            </Card>
        </>
    );
}
