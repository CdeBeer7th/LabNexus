import { Link as RouterLink } from "react-router-dom";
import { cn } from "@/lib/utils";

/** A titled section anchored for sidebar navigation; `scroll-mt` keeps the
 * heading clear of the sticky landing navbar when jumped to via hash link. */
export function DocSection({
    id,
    title,
    eyebrow,
    children,
}: {
    id: string;
    title: string;
    eyebrow?: string;
    children: React.ReactNode;
}) {
    return (
        <section id={id} className="scroll-mt-24 flex flex-col gap-4">
            <div className="flex flex-col gap-1">
                {eyebrow && (
                    <span className="text-brand text-[13px] font-semibold">
                        {eyebrow}
                    </span>
                )}
                <h2 className="text-[26px] font-semibold tracking-[-0.02em]">{title}</h2>
            </div>
            <div className="[&_p]:text-muted-foreground [&_li]:text-muted-foreground flex flex-col gap-4 text-sm leading-relaxed">
                {children}
            </div>
        </section>
    );
}

export function SubHeading({ children }: { children: React.ReactNode }) {
    return <h3 className="text-foreground text-base font-semibold">{children}</h3>;
}

/** Numbered walkthrough list, e.g. the ideal end-to-end user flow. */
export function Steps({ children }: { children: React.ReactNode }) {
    return (
        <ol className="flex flex-col gap-6 border-l pl-6">{children}</ol>
    );
}

export function Step({
    n,
    title,
    children,
}: {
    n: number;
    title: string;
    children: React.ReactNode;
}) {
    return (
        <li className="relative">
            <span className="bg-brand text-brand-foreground absolute top-0.5 -left-[calc(1.5rem+0.5rem)] flex size-5 items-center justify-center rounded-full text-[11px] font-semibold">
                {n}
            </span>
            <div className="flex flex-col gap-1.5">
                <h4 className="text-foreground text-sm font-semibold">{title}</h4>
                <div className="text-muted-foreground flex flex-col gap-2 text-sm leading-relaxed">
                    {children}
                </div>
            </div>
        </li>
    );
}

export function Link({
    to,
    children,
    className,
}: {
    to: string;
    children: React.ReactNode;
    className?: string;
}) {
    const linkClassName = cn(
        "text-brand font-medium underline underline-offset-4 hover:no-underline",
        className,
    );

    // In-page cross-references (e.g. "#workspaces") smooth-scroll to the
    // target section instead of round-tripping through the router, which
    // doesn't scroll on a same-path hash change.
    if (to.startsWith("#")) {
        const id = to.slice(1);
        return (
            <a
                href={to}
                onClick={(e) => {
                    e.preventDefault();
                    document.getElementById(id)?.scrollIntoView({
                        behavior: "smooth",
                        block: "start",
                    });
                    window.history.replaceState(null, "", to);
                }}
                className={linkClassName}
            >
                {children}
            </a>
        );
    }

    return (
        <RouterLink to={to} className={linkClassName}>
            {children}
        </RouterLink>
    );
}

export function InlineCode({ children }: { children: React.ReactNode }) {
    return (
        <code className="bg-raised text-foreground font-data rounded-sm border px-1.5 py-0.5 text-[13px]">
            {children}
        </code>
    );
}
