import { ExternalLink } from "lucide-react";

/** Body wrapper giving all EULA translations the same typography. */
export function Article({ children }: { children: React.ReactNode }) {
    return (
        <div className="[&_p]:text-muted-foreground [&_li]:text-muted-foreground flex flex-col gap-8 text-sm leading-relaxed">
            {children}
        </div>
    );
}

export function Section({
    n,
    title,
    children,
}: {
    n: number;
    title: string;
    children: React.ReactNode;
}) {
    return (
        <section className="flex flex-col gap-3">
            <h3 className="text-lg font-semibold">
                {n}. {title}
            </h3>
            {children}
        </section>
    );
}

export function Ext({ href, children }: { href: string; children: React.ReactNode }) {
    return (
        <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="text-primary inline-flex items-center gap-1 hover:underline"
        >
            {children}
            <ExternalLink className="size-3 shrink-0" />
        </a>
    );
}
