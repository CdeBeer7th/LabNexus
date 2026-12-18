import { useEffect, useRef } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { useAuth } from "@/contexts/auth-context";
import { Loader2 } from "lucide-react";

const OAuthCallback = () => {
    const navigate = useNavigate();
    const location = useLocation();
    const { provider: routeProvider } = useParams<{ provider?: string }>();
    const { checkSession, checkOAuthMfa } = useAuth();
    const handled = useRef(false);

    useEffect(() => {
        if (handled.current) return;
        handled.current = true;

        const handleCallback = async () => {
            try {
                const params = new URLSearchParams(location.search);
                const code = params.get("code");
                const state = params.get("state");
                const error = params.get("error");
                const errorDescription = params.get("error_description");
                const provider =
                    routeProvider || localStorage.getItem("lastProvider");

                localStorage.removeItem("code_verifier");

                if (error) {
                    toast.error(
                        `Authentication failed: ${errorDescription || error}`,
                    );
                    navigate("/login");
                    return;
                }

                if (!code || !state || !provider) {
                    toast.error("Invalid authentication response");
                    navigate("/login");
                    return;
                }

                const response = await fetch(
                    `/auth/${provider}/cookie/callback?` +
                        new URLSearchParams({ code, state }),
                    { credentials: "include" },
                );

                if (!response.ok) {
                    const body = await response.json().catch(() => null);
                    if (body?.detail === "OAUTH_USER_ALREADY_EXISTS") {
                        toast.error(
                            "An account with this email already exists. Sign in with your password and link this provider in Settings.",
                        );
                        navigate("/login");
                        return;
                    }
                    throw new Error("Failed to complete authentication");
                }

                // The OAuth callback always sets a session cookie, but
                // MFAAwareJWTStrategy intentionally rejects it for MFA-enabled
                // accounts (it carries no mfa_authenticated claim) — probe
                // directly rather than trusting checkSession()'s side effects.
                const meResponse = await fetch("/users/me", { credentials: "include" });
                const rawReturnTo = localStorage.getItem("returnTo");
                const returnTo =
                    rawReturnTo &&
                    rawReturnTo.startsWith("/") &&
                    !rawReturnTo.startsWith("//") &&
                    rawReturnTo !== "/login" &&
                    rawReturnTo !== "/register"
                        ? rawReturnTo
                        : "/dash";

                if (meResponse.ok) {
                    localStorage.removeItem("returnTo");
                    await checkSession();
                    navigate(returnTo);
                    toast.success("Successfully logged in!");
                    return;
                }

                const mfaCheck = await checkOAuthMfa();
                if (mfaCheck.mfaRequired && mfaCheck.challenge) {
                    localStorage.removeItem("returnTo");
                    navigate(`/login?redirect=${encodeURIComponent(returnTo)}`, {
                        state: { oauthChallenge: mfaCheck.challenge },
                    });
                    return;
                }

                throw new Error("Failed to complete authentication");
            } catch (error) {
                console.error("OAuth callback error:", error);
                toast.error("Authentication failed");
                navigate("/login");
            }
        };

        handleCallback();
    }, [navigate, checkSession, checkOAuthMfa, location, routeProvider]);

    return (
        <div className="min-h-screen flex items-center justify-center bg-muted/50">
            <div className="text-center">
                <Loader2 className="size-8 animate-spin" />
                <p className="mt-4 text-foreground">
                    Completing authentication...
                </p>
            </div>
        </div>
    );
};

export default OAuthCallback;
