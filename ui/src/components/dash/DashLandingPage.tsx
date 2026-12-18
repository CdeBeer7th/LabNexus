import React, { useEffect } from "react";
import { ChevronRight, Download, FlaskConical, PenLine, Upload } from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
import { useWorkspaces } from "../../contexts/WorkspacesContext";
import { Skeleton } from "@/components/ui/skeleton";

const STEPS = [
    {
        icon: Upload,
        label: "Import",
        description: "Upload EnzymeML documents or spectrophotometric data",
    },
    {
        icon: PenLine,
        label: "Canvas",
        description: "Annotate species, reactions, vessels and measurements",
    },
    {
        icon: Download,
        label: "Export",
        description: "Download as OMEX, YAML, JSON or SBML XML",
    },
] as const;

/**
 * Workspace-shaped placeholder: the shape the page will take (a title, a
 * chip row, two cards) rather than a spinner in an empty area.
 */
const DashLandingSkeleton = () => (
    <div
        className="animate-in fade-in mx-auto flex w-full max-w-3xl flex-col gap-6 duration-300"
        aria-busy="true"
        aria-label="Loading workspaces"
    >
        <div className="flex flex-col gap-3">
            <Skeleton className="h-8 w-56" />
            <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <div className="flex gap-2">
            <Skeleton className="h-7 w-24 rounded-md" />
            <Skeleton className="h-7 w-28 rounded-md" />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
            <Skeleton className="h-36 rounded-xl" />
            <Skeleton className="h-36 rounded-xl" />
        </div>
    </div>
);

const DashLandingPage: React.FC = () => {
    const { workspaceId } = useParams<{ workspaceId?: string }>();
    const { workspaces, setActiveWorkspace, active_workspace, loading } =
        useWorkspaces();
    const navigate = useNavigate();

    useEffect(() => {
        if (!loading && workspaces) {
            if (workspaceId) {
                const exists = workspaces.find((ws) => ws.id === workspaceId);
                if (exists) {
                    setActiveWorkspace(workspaceId);
                    navigate(`/dash/${workspaceId}/import`, { replace: true });
                } else {
                    navigate("/dash", { replace: true });
                }
            } else if (active_workspace) {
                navigate(`/dash/${active_workspace}/import`, { replace: true });
            }
        }
    }, [workspaceId, workspaces, active_workspace, loading, setActiveWorkspace, navigate]);

    if (loading) {
        return <DashLandingSkeleton />;
    }

    return (
        <div className="animate-in fade-in slide-in-from-bottom-2 mx-auto flex max-w-md flex-1 flex-col items-center justify-center py-10 text-center duration-300">
            <div className="bg-brand-wash text-brand mb-6 flex size-14 items-center justify-center rounded-xl">
                <FlaskConical className="size-7" />
            </div>

            <h1 className="text-2xl font-semibold tracking-[-0.02em]">Welcome to LabNexus</h1>
            <p className="text-muted-foreground mt-2 mb-9 text-sm leading-relaxed">
                Select a workspace from the sidebar to open it, or create a new
                one with the input under your workspaces. Each workspace is an
                isolated project for your experimental data.
            </p>

            {/* 3-step workflow hint */}
            <div className="flex w-full items-start justify-center gap-1">
                {STEPS.map(({ icon: Icon, label, description }, i) => (
                    <React.Fragment key={label}>
                        {i > 0 && (
                            <ChevronRight className="text-subtle-foreground mt-3 size-4 shrink-0" />
                        )}
                        <div className="group flex w-28 flex-col items-center gap-2" title={description}>
                            <div className="bg-card border-border group-hover:border-brand/40 group-hover:text-brand flex size-10 items-center justify-center rounded-lg border shadow-card transition-colors">
                                <Icon className="size-4" />
                            </div>
                            <span className="text-[13px] font-semibold">{label}</span>
                            <span className="text-subtle-foreground text-[11px] leading-snug">
                                {description}
                            </span>
                        </div>
                    </React.Fragment>
                ))}
            </div>
        </div>
    );
};

export default DashLandingPage;
