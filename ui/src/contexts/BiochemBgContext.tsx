import * as React from "react";

export type BgVariant = "molecules" | "dna" | "grid" | "none";

const STORAGE_KEY = "labnexus-bg-variant";

function readStored(): BgVariant {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === "molecules" || v === "dna" || v === "grid" || v === "none") return v;
    return "molecules";
}

interface BiochemBgContextValue {
    bgVariant: BgVariant;
    setBgVariant: (v: BgVariant) => void;
}

const BiochemBgContext = React.createContext<BiochemBgContextValue>({
    bgVariant: "grid",
    setBgVariant: () => {},
});

export function BiochemBgProvider({ children }: { children: React.ReactNode }) {
    const [bgVariant, setBgVariantState] = React.useState<BgVariant>(readStored);

    const setBgVariant = React.useCallback((v: BgVariant) => {
        setBgVariantState(v);
        localStorage.setItem(STORAGE_KEY, v);
    }, []);

    const value = React.useMemo(
        () => ({ bgVariant, setBgVariant }),
        [bgVariant, setBgVariant],
    );

    return (
        <BiochemBgContext.Provider value={value}>
            {children}
        </BiochemBgContext.Provider>
    );
}

export function useBiochemBg() {
    return React.useContext(BiochemBgContext);
}
