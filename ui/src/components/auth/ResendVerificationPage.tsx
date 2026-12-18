import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@/components/ui/card";
import { CapWidgetField } from "@/components/common/CapWidgetField";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useAuth } from "@/contexts/auth-context";
import AuthPageLayout from "./AuthPageLayout";

/**
 * Standalone page for resending an account-verification email — used both
 * from the login page (existing-but-unverified account) and from the
 * post-signup success screen. Kept off both of those pages rather than
 * shown inline so this page's CapWidgetField is never a second, simultaneous
 * challenge alongside whatever widget the calling page already has mounted.
 */
export default function ResendVerificationPage() {
    const location = useLocation();
    const { capEnabled, capSiteKey, requestVerifyUser } = useAuth();

    const [email, setEmail] = useState(
        (location.state as { email?: string } | null)?.email ?? "",
    );
    const [capToken, setCapToken] = useState<string | null>(null);
    // Same reasoning as ReverifyPage: a redeemed-but-cleared token still
    // leaves a stale, already-solved widget behind — bumping this and using
    // it as the widget's `key` forces a full remount so retry gets a
    // genuinely new challenge.
    const [resetNonce, setResetNonce] = useState(0);
    const [submitting, setSubmitting] = useState(false);
    const [sent, setSent] = useState(false);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setSubmitting(true);
        try {
            await toast
                .promise(requestVerifyUser(email, capToken ?? undefined), {
                    loading: "Sending verification email…",
                    success: "Verification email sent!",
                    error: "Failed to send verification email",
                })
                .unwrap();
            setSent(true);
        } catch {
            // Error already shown by toast.promise — captcha token is
            // single-use and already redeemed by the backend even on
            // failure, so a fresh one is required before retrying.
            setCapToken(null);
            setResetNonce((n) => n + 1);
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <AuthPageLayout>
            <Card>
                <CardHeader className="text-center">
                    <CardTitle className="text-xl">
                        Resend verification email
                    </CardTitle>
                    <CardDescription>
                        {sent
                            ? "Check your inbox for the verification link."
                            : "Enter your account email and we'll send a new verification link."}
                    </CardDescription>
                </CardHeader>
                <CardContent>
                    {sent ? (
                        <Button asChild className="w-full">
                            <Link to="/login">Return to Login</Link>
                        </Button>
                    ) : (
                        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
                            <Field>
                                <FieldLabel htmlFor="resend-verify-email">
                                    Email
                                </FieldLabel>
                                <Input
                                    id="resend-verify-email"
                                    type="email"
                                    value={email}
                                    onChange={(e) => setEmail(e.target.value)}
                                    required
                                    placeholder="you@example.com"
                                    autoComplete="email"
                                />
                            </Field>
                            {capEnabled && (
                                <CapWidgetField
                                    key={resetNonce}
                                    siteKey={capSiteKey}
                                    onSolve={setCapToken}
                                />
                            )}
                            <Button
                                type="submit"
                                disabled={submitting || (capEnabled && !capToken)}
                                className="w-full"
                            >
                                {submitting && <Spinner data-icon="inline-start" />}
                                {submitting ? "Sending…" : "Send Verification Email"}
                            </Button>
                            <FieldDescription className="text-center">
                                <Link
                                    to="/login"
                                    className="underline underline-offset-4 hover:text-primary"
                                >
                                    Return to Login
                                </Link>
                            </FieldDescription>
                        </form>
                    )}
                </CardContent>
            </Card>
        </AuthPageLayout>
    );
}
