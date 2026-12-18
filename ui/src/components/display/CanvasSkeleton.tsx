import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

function CardSkeleton({
    lines = 3,
    className,
}: {
    lines?: number;
    className?: string;
}) {
    return (
        <Card className={cn("min-w-0 overflow-hidden", className)}>
            <CardHeader>
                <div className="flex items-center gap-2">
                    <Skeleton className="size-5 rounded-full" />
                    <Skeleton className="h-5 w-32" />
                </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 min-w-0">
                {Array.from({ length: lines }).map((_, i) => (
                    <Skeleton key={i} className="h-9 w-full rounded-md" />
                ))}
            </CardContent>
        </Card>
    );
}

function SectionHeadingSkeleton() {
    return <Skeleton className="h-6 w-40" />;
}

/**
 * Placeholder shown in place of the canvas editing area while the OMEX
 * document is loading or the live-sync websocket is disconnected.
 * Mirrors EditCreateTab's card layout (Authors, Containers, Species,
 * Measurements, Reactions) so the swap-in/swap-out doesn't jolt the page.
 */
function CanvasSkeleton() {
    return (
        <div className="flex flex-1 flex-col gap-6 min-w-0 animate-in fade-in duration-300">
            {/* Authors & Containers side-by-side */}
            <div className="grid grid-cols-1 @4xl/main:grid-cols-2 gap-6">
                <div className="flex flex-col gap-6">
                    <SectionHeadingSkeleton />
                    <Card className="min-w-0 overflow-hidden">
                        <CardContent className="flex flex-col gap-3 min-w-0 pt-6">
                            <Skeleton className="h-9 w-full rounded-md" />
                            <Skeleton className="h-9 w-2/3 rounded-md" />
                        </CardContent>
                    </Card>
                </div>
                <div className="flex flex-col gap-6">
                    <SectionHeadingSkeleton />
                    <Card className="min-w-0 overflow-hidden">
                        <CardContent className="flex flex-col gap-3 min-w-0 pt-6">
                            <Skeleton className="h-9 w-full rounded-md" />
                            <Skeleton className="h-9 w-2/3 rounded-md" />
                        </CardContent>
                    </Card>
                </div>
            </div>

            {/* Species: Proteins / Small Molecules / Reactants / Complexes */}
            <div className="flex flex-col gap-6">
                <SectionHeadingSkeleton />
                <div className="grid grid-cols-1 @4xl/main:grid-cols-2 gap-6">
                    <CardSkeleton />
                    <CardSkeleton />
                    <CardSkeleton />
                    <CardSkeleton />
                </div>
            </div>

            {/* Measurements */}
            <div className="flex flex-col gap-6">
                <SectionHeadingSkeleton />
                <Card className="min-w-0 overflow-hidden">
                    <CardContent className="flex flex-col gap-3 min-w-0 pt-6">
                        <Skeleton className="h-32 w-full rounded-md" />
                        <Skeleton className="h-9 w-2/3 rounded-md" />
                    </CardContent>
                </Card>
            </div>

            {/* Reactions: Equations / Parameters + full-width Reaction List */}
            <div className="flex flex-col gap-6">
                <SectionHeadingSkeleton />
                <div className="grid grid-cols-1 @4xl/main:grid-cols-2 gap-6">
                    <CardSkeleton />
                    <CardSkeleton />
                    <CardSkeleton lines={4} className="@4xl/main:col-span-2" />
                </div>
            </div>
        </div>
    );
}

export default CanvasSkeleton;
