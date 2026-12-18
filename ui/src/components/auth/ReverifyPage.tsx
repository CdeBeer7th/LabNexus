import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { CapWidgetField } from "@/components/common/CapWidgetField";
import { useAuth } from "@/contexts/auth-context";
import AuthPageLayout from "./AuthPageLayout";

export default function ReverifyPage() {
    const { capEnabled, capConfigLoaded, capSiteKey, reverify, setCaptchaRequired } =
        useAuth();
    const [submitting, setSubmitting] = useState(false);
    const [capToken, setCapToken] = useState<string | null>(null);
    // CapJS tokens are single-use and get redeemed by the backend on
    // verification even when it then rejects the attempt, so clearing
    // capToken alone leaves a stale, already-solved widget behind. Bumping
    // this and using it as the widget's `key` forces a full remount, which
    // is what actually makes it fetch a new challenge on retry.
    const [resetNonce, setResetNonce] = useState(0);

    // require_captcha_valid() only ever sets the reverification requirement
    // when cap_enabled is true, and skips enforcement entirely (no re-check
    // of the DB flag) once it's false — so if CAPTCHA gets disabled after a
    // requirement was flagged, the backend no longer cares, but the client's
    // captchaRequired state is stale and would otherwise strand the user on
    // a widget that can never render (capSiteKey is "" when disabled). Wait
    // for the config fetch to actually settle before concluding "disabled",
    // or this fires during the normal brief loading window too.
    useEffect(() => {
        if (capConfigLoaded && !capEnabled) {
            setCaptchaRequired(false);
        }
    }, [capConfigLoaded, capEnabled, setCaptchaRequired]);

    const handleReverify = async () => {
        if (!capToken) return;
        setSubmitting(true);
        try {
            await toast
                .promise(reverify(capToken), {
                    loading: "Verifying…",
                    success: "Verification successful!",
                    error: (err: Error) => err.message || "Verification failed. Please try again.",
                })
                .unwrap();
        } catch {
            // Error already shown by toast.promise — reset token so user can retry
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
                        Verification Required
                    </CardTitle>
                    <CardDescription>
                        We detected unusual activity on your account. Please
                        complete the verification below to continue.
                    </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-4">
                    {!capConfigLoaded ? (
                        <div className="flex justify-center py-4">
                            <Spinner />
                        </div>
                    ) : capEnabled ? (
                        <>
                            <CapWidgetField
                                key={resetNonce}
                                siteKey={capSiteKey}
                                onSolve={setCapToken}
                            />
                            <Button
                                onClick={handleReverify}
                                disabled={!capToken || submitting}
                                className="w-full"
                            >
                                {submitting && <Spinner data-icon="inline-start" />}
                                {submitting ? "Verifying..." : "Continue"}
                            </Button>
                        </>
                    ) : (
                        // CAPTCHA is disabled — the useEffect above is already
                        // clearing captchaRequired, which sends App.tsx's
                        // redirect effect back where the user came from. This
                        // is only ever visible for a single render.
                        <div className="flex justify-center py-4">
                            <Spinner />
                        </div>
                    )}
                </CardContent>
            </Card>
        </AuthPageLayout>
    );
}
