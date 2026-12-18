import { CheckCircle, Mail, ShieldCheck } from "lucide-react";
import { useNavigate } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuth } from "@/contexts/auth-context";

const MFA_SETTINGS_PATH = "/settings/mfa";

const MFASetupPrompt = () => {
    const navigate = useNavigate();
    // /auth/verify (the endpoint that landed the user here) confirms the
    // account but does not establish a session — register() doesn't log the
    // user in either, so this is normally reached signed out. /settings/mfa
    // sits behind PrivateRoute, which would otherwise silently redirect to
    // /login and drop the intended destination. Route through /login with a
    // redirect back here when there's no session yet.
    const { user } = useAuth();

    const goToMfaSettings = () => {
        if (user) {
            navigate(MFA_SETTINGS_PATH);
        } else {
            navigate(`/login?redirect=${encodeURIComponent(MFA_SETTINGS_PATH)}`);
        }
    };

    return (
        <div className="min-h-screen flex items-center justify-center bg-muted/50 p-4">
            <Card className="w-full max-w-md">
                <CardHeader className="text-center">
                    <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-full bg-green-100 dark:bg-green-900/30">
                        <CheckCircle className="size-6 text-green-600 dark:text-green-400" />
                    </div>
                    <CardTitle className="text-xl">Email verified!</CardTitle>
                    <CardDescription>
                        Secure your account with two-factor authentication. You can always change this in Settings.
                    </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                    <div className="rounded-lg border bg-card p-4 space-y-3">
                        <div className="flex items-start gap-3">
                            <ShieldCheck className="size-5 text-muted-foreground mt-0.5 shrink-0" />
                            <div>
                                <p className="text-sm font-medium">Authenticator app (TOTP)</p>
                                <p className="text-xs text-muted-foreground">Works offline. Use Google Authenticator, Authy, or any TOTP app.</p>
                            </div>
                        </div>
                        <div className="flex items-start gap-3">
                            <Mail className="size-5 text-muted-foreground mt-0.5 shrink-0" />
                            <div>
                                <p className="text-sm font-medium">Email verification codes</p>
                                <p className="text-xs text-muted-foreground">Receive a one-time code by email as a second factor.</p>
                            </div>
                        </div>
                    </div>

                    <Button className="w-full" onClick={goToMfaSettings}>
                        Set up two-factor authentication
                    </Button>
                    <Button variant="ghost" className="w-full" onClick={() => navigate("/login")}>
                        Skip for now
                    </Button>
                </CardContent>
            </Card>
        </div>
    );
};

export default MFASetupPrompt;
