import * as React from "react";
import { cn } from "@/lib/utils";
import { useTheme } from "@/hooks/use-theme";
import { isDarkTheme } from "@/contexts/theme-context";
import markLight from "@/assets/logo-mark.webp";
import markDark from "@/assets/logo-mark-dark.webp";
import fullLight from "@/assets/logo-full.webp";
import fullDark from "@/assets/logo-full-dark.webp";

/**
 * The theme actually painted on the page — `system` resolved against the
 * OS preference, and kept current when that preference flips.
 */
export function useResolvedTheme(): "light" | "dark" {
    const { theme } = useTheme();
    const [systemDark, setSystemDark] = React.useState(() =>
        typeof window !== "undefined"
            ? window.matchMedia("(prefers-color-scheme: dark)").matches
            : false,
    );

    React.useEffect(() => {
        if (theme !== "system") return;
        const mq = window.matchMedia("(prefers-color-scheme: dark)");
        const update = () => setSystemDark(mq.matches);
        update();
        mq.addEventListener("change", update);
        return () => mq.removeEventListener("change", update);
    }, [theme]);

    if (isDarkTheme(theme)) return "dark";
    if (theme === "light") return "light";
    return systemDark ? "dark" : "light";
}

type LogoProps = Omit<React.ComponentProps<"img">, "src" | "srcSet">;

/**
 * One `<img>` per logo, choosing the light or dark artwork from the resolved
 * theme. The previous `dark:hidden` / `hidden dark:block` pair downloaded
 * both variants (~950 KB of PNG for a 32 px mark); these are ~14 KB WebP.
 */
export function LogoMark({ className, alt = "", ...props }: LogoProps) {
    const dark = useResolvedTheme() === "dark";
    return (
        <img
            src={dark ? markDark : markLight}
            alt={alt}
            width={160}
            height={121}
            decoding="async"
            className={cn("object-contain", className)}
            {...props}
        />
    );
}

export function LogoFull({ className, alt = "LabNexus", ...props }: LogoProps) {
    const dark = useResolvedTheme() === "dark";
    return (
        <img
            src={dark ? fullDark : fullLight}
            alt={alt}
            width={640}
            height={485}
            decoding="async"
            className={cn("object-contain", className)}
            {...props}
        />
    );
}
