import { Link } from "react-router-dom";
import { LogoMark } from "@/components/brand-logo";

/**
 * Centred auth card on the sidebar-toned ground (mockup 9C / 9E): the mark
 * above, the card below, everything within one narrow column.
 */
const AuthPageLayout = ({ children }: { children: React.ReactNode }) => {
    return (
        <div className="bg-sidebar flex min-h-svh flex-col items-center justify-center gap-6 p-6 md:p-10">
            <div className="flex w-full max-w-sm flex-col gap-6">
                <Link to="/" className="flex justify-center self-center" aria-label="LabNexus home">
                    <LogoMark className="size-14" />
                </Link>
                {children}
            </div>
        </div>
    );
};

export default AuthPageLayout;
