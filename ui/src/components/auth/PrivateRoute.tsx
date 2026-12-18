import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "@/contexts/auth-context";
import { Spinner } from "@/components/ui/spinner";

const PrivateRoute = () => {
    const { user, loading } = useAuth();
    const location = useLocation();

    if (loading) {
        return (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-background">
                <div className="flex flex-col items-center gap-4">
                    <Spinner className="size-16 text-primary" />
                    <p className="text-lg text-muted-foreground">Loading...</p>
                </div>
            </div>
        );
    }

    if (!user) {
        // Preserve the destination so login-form's `redirect` handling can
        // send the user back here afterward, instead of always landing on
        // "/" regardless of which protected page they were actually after.
        const dest = `${location.pathname}${location.search}`;
        return (
            <Navigate
                to={`/login?redirect=${encodeURIComponent(dest)}`}
                replace
            />
        );
    }

    return <Outlet />;
};

export default PrivateRoute;
