import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { ArrowLeft, Info, MailCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import { CapWidgetField } from "@/components/common/CapWidgetField";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useAuth } from "@/contexts/auth-context";
import AuthPageLayout from "./AuthPageLayout";

/**
 * Its own screen (mockup 9E): no OAuth, no sign-in/sign-up switcher, one
 * way back.
 */
const ForgotPassword = () => {
    const {
        forgotPassword,
        capEnabled,
        capSiteKey,
        capToken,
        setCapToken,
        capResetNonce,
        resetCaptcha,
    } = useAuth();

    const [email, setEmail] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [submitted, setSubmitted] = useState(false);
    const showCaptcha = capEnabled && email.length > 0;

    // Reset captcha token when this form mounts
    useEffect(() => {
        resetCaptcha();
        return () => resetCaptcha();
    }, []);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setSubmitting(true);
        try {
            await toast
                .promise(forgotPassword(email, capToken ?? undefined), {
                    loading: "Sending reset link…",
                    success: "Check your inbox for the reset link!",
                    error: "Failed to send reset email",
                })
                .unwrap();
            setSubmitted(true);
        } catch {
            // Error already shown by toast.promise
            resetCaptcha();
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <AuthPageLayout>
            <Card className="rounded-2xl shadow-card">
                <CardHeader>
                    <CardTitle className="text-[21px] font-semibold tracking-[-0.015em]">
                        Forgot your password?
                    </CardTitle>
                    <CardDescription>
                        Enter your account email and we&apos;ll send you a reset link.
                    </CardDescription>
                </CardHeader>
                <CardContent>
                    <form onSubmit={handleSubmit}>
                        <FieldGroup>
                            <Field>
                                <FieldLabel htmlFor="reset-email">Email</FieldLabel>
                                <Input
                                    id="reset-email"
                                    type="email"
                                    value={email}
                                    onChange={(e) => setEmail(e.target.value)}
                                    required
                                    autoComplete="email"
                                    placeholder="you@example.com"
                                    disabled={submitted}
                                />
                            </Field>

                            {/* CAPTCHA — visible once email is entered */}
                            {capEnabled && (
                                <CapWidgetField
                                    key={capResetNonce}
                                    className={showCaptcha && !submitted ? "" : "hidden"}
                                    siteKey={capSiteKey}
                                    onSolve={setCapToken}
                                />
                            )}

                            {submitted ? (
                                <div className="bg-success-wash text-success ring-state flex items-start gap-2.5 rounded-lg p-3">
                                    <MailCheck className="mt-0.5 size-4 shrink-0" />
                                    <p className="text-muted-foreground text-[13px] leading-relaxed">
                                        You&apos;ve got mail. If that address belongs to an account, a reset
                                        link is on its way — check your inbox and spam folder.
                                    </p>
                                </div>
                            ) : (
                                <Field>
                                    <Button
                                        type="submit"
                                        size="lg"
                                        disabled={submitting || (capEnabled && !capToken)}
                                        className="w-full"
                                    >
                                        {submitting && <Spinner />}
                                        {submitting ? "Sending…" : "Send reset link"}
                                    </Button>
                                </Field>
                            )}

                            {!submitted && (
                                <div className="bg-raised text-muted-foreground flex items-start gap-2.5 rounded-lg border p-3 text-[13px] leading-relaxed">
                                    <Info className="text-subtle-foreground mt-0.5 size-4 shrink-0" />
                                    <p>
                                        The response is the same whether or not the address is registered,
                                        so it cannot be used to check for accounts.
                                    </p>
                                </div>
                            )}

                            <Button variant="outline" asChild className="w-full">
                                <Link to="/login">
                                    <ArrowLeft />
                                    Back to sign in
                                </Link>
                            </Button>
                        </FieldGroup>
                    </form>
                </CardContent>
            </Card>
        </AuthPageLayout>
    );
};

export default ForgotPassword;
