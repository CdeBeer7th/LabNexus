import { cn } from "@/lib/utils";

export function initialsFor(displayName: string | null | undefined): string {
    if (!displayName) return "U";
    return displayName
        .split(" ")
        .filter(Boolean)
        .map((n) => n[0])
        .join("")
        .slice(0, 2)
        .toUpperCase();
}

/** Brand-washed monogram used for the current user everywhere. */
export function UserMonogram({
    initials,
    className,
}: {
    initials: string;
    className?: string;
}) {
    return (
        <span
            aria-hidden
            className={cn(
                "bg-brand-wash text-brand flex size-8 shrink-0 items-center justify-center rounded-lg text-xs font-bold",
                className,
            )}
        >
            {initials}
        </span>
    );
}
