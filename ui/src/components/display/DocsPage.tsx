import { FileText } from "lucide-react";
import { DocsContent } from "./docs/DocsContent";
import { DocsLayout } from "./docs/DocsLayout";

export default function DocsPage() {
    return (
        <div className="flex flex-col gap-8">
            <div className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                    <FileText className="text-primary size-6" />
                    <h1 className="text-3xl font-bold tracking-tight">Documentation</h1>
                </div>
                <p className="text-muted-foreground max-w-2xl text-sm leading-relaxed">
                    Everything you need to go from a fresh account to a fully annotated
                    EnzymeML document — prerequisites, the ideal end-to-end workflow,
                    and a reference for every page in the app.
                </p>
            </div>
            <DocsLayout>
                <DocsContent />
            </DocsLayout>
        </div>
    );
}
