import type { ReactNode } from "react";
import { CircleHelp } from "lucide-react";
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

interface InfoTooltipProps {
    /** Tooltip body. `content` and `children` are interchangeable. */
    content?: ReactNode;
    children?: ReactNode;
    className?: string;
}

/**
 * Small "?" affordance for clarifying a field/control whose behaviour isn't
 * obvious from its label alone (e.g. what a permission level actually grants).
 * The one shared implementation — nine modals used to declare their own.
 * Owns its TooltipProvider so it works anywhere.
 */
export function InfoTooltip({ content, children, className }: InfoTooltipProps) {
    return (
        <TooltipProvider>
            <Tooltip>
                <TooltipTrigger asChild>
                    <button
                        type="button"
                        className={cn(
                            "text-subtle-foreground hover:text-foreground inline-flex size-4 shrink-0 cursor-help items-center justify-center align-middle",
                            className,
                        )}
                        aria-label="More information"
                    >
                        <CircleHelp className="size-3.5" />
                    </button>
                </TooltipTrigger>
                <TooltipContent className="max-w-64 text-xs">{content ?? children}</TooltipContent>
            </Tooltip>
        </TooltipProvider>
    );
}

export default InfoTooltip;
