import { Github } from "lucide-react";

const Footer = () => {
    return (
        <footer
            className="z-50 border-t bg-background p-0 text-foreground"
            style={{
                paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 0.5rem)",
            }}
        >
            <div className="mx-auto flex w-full max-w-7xl flex-col items-center justify-center gap-3 overflow-x-auto px-3 py-3 text-center sm:flex-row sm:justify-between sm:gap-4 sm:px-5 sm:py-4 sm:text-left lg:px-6">
                <div className="flex flex-nowrap items-center justify-center gap-3 whitespace-nowrap">
                    <p className="text-sm text-muted-foreground">
                        &copy; {new Date().getFullYear()} LabNexus
                    </p>
                </div>
                <div className="flex flex-nowrap items-center justify-center gap-2 overflow-x-auto whitespace-nowrap">
                    <a
                        href="https://github.com/CdeBeer7th/LabNexus"
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="GitHub Repository"
                        className="shrink-0 rounded-lg p-2 transition hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                        <Github className="size-5" />
                    </a>
                </div>
            </div>
        </footer>
    );
};

export default Footer;
