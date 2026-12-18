import { useEffect, useRef } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useWorkspaces } from "../../contexts/WorkspacesContext";
import { useAuth } from "@/contexts/auth-context";

const WorkspaceShareCallback = () => {
    const { setShareToken } = useWorkspaces();
    const { user, loading } = useAuth();
    const navigate = useNavigate();
    const { token } = useParams();
    const tokenSet = useRef(false);

    useEffect(() => {
        if (loading || tokenSet.current) return;

        if (!token) {
            navigate("/myfiles");
            return;
        }

        if (user) {
            tokenSet.current = true;
            setShareToken(token ?? null);
            navigate("/myfiles");
        } else {
            // Not logged in — redirect to login, preserving the claim path
            const claimPath = encodeURIComponent(`/workspaces/claim/${token}`);
            navigate(`/login?redirect=${claimPath}&sharer=Someone`);
        }
    }, [user, loading, token, setShareToken, navigate]);

    return null;
};

export default WorkspaceShareCallback;
