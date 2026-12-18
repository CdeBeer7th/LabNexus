import { cn } from "@/lib/utils";
import { docsNav } from "./docs-nav";

interface DocsSidebarNavProps {
    activeId: string;
    onNavigate?: (href: string) => void;
    className?: string;
}

export function DocsSidebarNav({ activeId, onNavigate, className }: DocsSidebarNavProps) {
    const handleClick = (e: React.MouseEvent<HTMLAnchorElement>, href: string) => {
        e.preventDefault();
        const el = document.getElementById(href);
        if (el) {
            el.scrollIntoView({ behavior: "smooth", block: "start" });
            window.history.replaceState(null, "", `#${href}`);
        }
        onNavigate?.(href);
    };

    return (
        <nav className={cn("flex flex-col gap-4", className)}>
            {docsNav.map((group) => (
                <div key={group.title} className="flex flex-col gap-0.5">
                    <h4 className="text-foreground px-2 pb-1 text-xs font-bold tracking-[0.02em]">
                        {group.title}
                    </h4>
                    {group.items.map((item) => {
                        const isActive = activeId === item.href;
                        return (
                            <a
                                key={item.href}
                                href={`#${item.href}`}
                                onClick={(e) => handleClick(e, item.href)}
                                aria-current={isActive ? "location" : undefined}
                                className={cn(
                                    "rounded-md px-2 py-1.5 text-[13px] leading-snug transition-colors",
                                    isActive
                                        ? "bg-brand-wash text-brand font-semibold"
                                        : "text-muted-foreground hover:bg-accent hover:text-foreground",
                                )}
                            >
                                {item.title}
                            </a>
                        );
                    })}
                </div>
            ))}
        </nav>
    );
}
