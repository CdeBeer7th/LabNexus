import { useEffect, useRef } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { useAuth } from "@/contexts/auth-context";
import { Loader2 } from "lucide-react";

const VerifyCallback = () => {
    const navigate = useNavigate();
    const { verifyUser } = useAuth();
    const { token } = useParams();
    const hasRun = useRef(false);

    useEffect(() => {
        if (hasRun.current) return;
        hasRun.current = true;

        const handleCallback = async () => {
            try {
                await verifyUser(token ?? "");
                navigate("/mfa-setup-prompt");
                return;
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : "Verification failed";
                if (msg === "VERIFY_USER_ALREADY_VERIFIED") {
                    toast.info("Email already verified — please log in.");
                } else {
                    toast.error("Verification failed");
                }
            }
            navigate("/login");
        };

        handleCallback();
    }, []);

    return (
        <div className="min-h-screen flex items-center justify-center bg-muted/50">
            <div className="text-center">
                <Loader2 className="size-8 animate-spin" />
                <p className="mt-4 text-foreground">Verifying...</p>
            </div>
        </div>
    );
};

export default VerifyCallback;
