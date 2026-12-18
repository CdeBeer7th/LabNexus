import { AlertTriangle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
    Drawer,
    DrawerContent,
    DrawerHeader,
    DrawerTitle,
    DrawerClose,
} from "@/components/ui/drawer";
import type { ValidationError } from "@/utils/jsonschema-enzymeml-validator";

interface ValidationWarningsDrawerProps {
    warnings: ValidationError[];
    /** Dismissing hides the drawer; the warnings stay in the document header
     *  so the count remains navigable and the drawer can be reopened. */
    open: boolean;
    onClose: () => void;
}

export function ValidationWarningsDrawer({
    warnings,
    open,
    onClose,
}: ValidationWarningsDrawerProps) {
    return (
        <Drawer
            open={open && warnings.length > 0}
            onOpenChange={(v) => { if (!v) onClose(); }}
            direction="bottom"
        >
            <DrawerContent className="flex max-h-[50dvh] flex-col">
                <DrawerHeader className="flex shrink-0 flex-row items-center gap-2 border-b px-4 pt-3 pb-2">
                    <AlertTriangle className="text-warning size-4 shrink-0" />
                    <DrawerTitle className="flex flex-1 items-center gap-2 text-sm font-semibold">
                        Validation warnings
                        <span className="font-data text-subtle-foreground text-xs font-normal">
                            {warnings.length}
                        </span>
                    </DrawerTitle>
                    <DrawerClose asChild>
                        <Button
                            size="icon"
                            variant="ghost"
                            className="text-muted-foreground hover:text-foreground size-7 shrink-0"
                            aria-label="Dismiss warnings"
                        >
                            <X className="size-4" />
                        </Button>
                    </DrawerClose>
                </DrawerHeader>

                <div className="content-scroll flex-1 overflow-y-auto px-4 py-3">
                    <ul className="flex flex-col gap-2">
                        {warnings.map((w, i) => (
                            <li
                                key={i}
                                className="flex items-start gap-2.5 text-sm"
                            >
                                <span className="text-warning mt-0.5 shrink-0">
                                    <AlertTriangle className="size-3.5" />
                                </span>
                                <div className="min-w-0">
                                    {w.path && (
                                        <code className="font-data text-subtle-foreground mb-0.5 block text-xs">
                                            {w.path}
                                        </code>
                                    )}
                                    <span className="text-foreground">{w.message}</span>
                                    {w.keyword && (
                                        <span className="font-data text-subtle-foreground ml-2 rounded-xs border px-1 py-px text-[11px]">
                                            {w.keyword}
                                        </span>
                                    )}
                                    {w.guidance && w.guidance.length > 0 && (
                                        <details className="mt-1 text-[13px]">
                                            <summary className="text-brand cursor-pointer font-medium select-none">
                                                How to resolve
                                            </summary>
                                            <ol className="text-muted-foreground mt-1 list-decimal space-y-1 pl-5 leading-relaxed">
                                                {w.guidance.map((g, gi) => (
                                                    <li key={gi}>{g}</li>
                                                ))}
                                            </ol>
                                        </details>
                                    )}
                                </div>
                            </li>
                        ))}
                    </ul>
                </div>
            </DrawerContent>
        </Drawer>
    );
}
