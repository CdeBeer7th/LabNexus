import { CloudOff, RotateCw } from "lucide-react";

import { Button } from "@/components/ui/button";

/** Shown in place of a list or panel whose data could not be fetched. */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
    return (
        <div role="alert" className="flex flex-col items-center gap-3 px-4 py-8 text-center">
            <CloudOff className="text-subtle-foreground size-6" />
            <p className="text-muted-foreground text-sm">{message}</p>
            <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                <RotateCw />
                Try again
            </Button>
        </div>
    );
}
