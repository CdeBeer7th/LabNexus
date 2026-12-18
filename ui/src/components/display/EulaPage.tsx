import { lazy, Suspense, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

// One chunk per language: a reader needs exactly one, and together the six
// translations were ~125 KB of route code.
const LANGUAGES = [
    { value: "en", label: "English", Content: lazy(() => import("./eula/EulaEnglish")) },
    { value: "af", label: "Afrikaans", Content: lazy(() => import("./eula/EulaAfrikaans")) },
    { value: "de", label: "Deutsch", Content: lazy(() => import("./eula/EulaGerman")) },
    { value: "es", label: "Español", Content: lazy(() => import("./eula/EulaSpanish")) },
    { value: "zh", label: "中文", Content: lazy(() => import("./eula/EulaChinese")) },
    { value: "ja", label: "日本語", Content: lazy(() => import("./eula/EulaJapanese")) },
] as const;

type Lang = (typeof LANGUAGES)[number]["value"];

/**
 * End-User License Agreement for the hosted LabNexus Service, with unofficial
 * translations selectable via tabs. The English version is the legally
 * binding one; the source-code licence is separate (see the repository's
 * LICENSE file) and this agreement governs the hosted domains only.
 */
const EulaPage = () => {
    const [lang, setLang] = useState<Lang>("en");
    const active = LANGUAGES.find((l) => l.value === lang) ?? LANGUAGES[0];
    const Content = active.Content;

    return (
        <div className="animate-in fade-in mx-auto flex max-w-3xl flex-col gap-8 pb-16 duration-300">
            <div
                className="bg-sidebar mx-auto flex flex-wrap justify-center gap-1 rounded-lg border p-1"
                role="tablist"
                aria-label="Agreement language"
            >
                {LANGUAGES.map(({ value, label }) => (
                    <button
                        key={value}
                        type="button"
                        role="tab"
                        aria-selected={lang === value}
                        onClick={() => setLang(value)}
                        className={cn(
                            "h-8 rounded-md px-3 text-sm font-medium transition-colors",
                            lang === value ? "bg-card text-foreground shadow-card" : "text-muted-foreground hover:text-foreground",
                        )}
                    >
                        {label}
                    </button>
                ))}
            </div>
            <Suspense
                fallback={
                    <div className="flex flex-col gap-3" aria-busy="true">
                        <Skeleton className="h-8 w-2/3" />
                        <Skeleton className="h-4 w-full" />
                        <Skeleton className="h-4 w-11/12" />
                        <Skeleton className="h-4 w-4/5" />
                    </div>
                }
            >
                <Content />
            </Suspense>
        </div>
    );
};

export default EulaPage;
