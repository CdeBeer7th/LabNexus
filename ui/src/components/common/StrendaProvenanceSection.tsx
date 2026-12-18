// src/components/common/StrendaProvenanceSection.tsx
// Groups the STRENDA provenance inputs (types/strenda.ts) in an editor and
// tells the user, every time they see them, that these values stay in
// LabNexus: EnzymeML has no field for them, so no export carries them.
import type { ReactNode } from "react";
import { ClipboardList } from "lucide-react";

import { STRENDA_EXPORT_NOTICE } from "@/utils/strenda";

interface StrendaProvenanceSectionProps {
    /** What the fields describe, e.g. "this protein". Shown in the heading. */
    subject?: string;
    children: ReactNode;
}

export function StrendaProvenanceSection({ subject, children }: StrendaProvenanceSectionProps) {
    return (
        <section
            aria-labelledby="strenda-provenance-heading"
            className="flex flex-col gap-4 rounded-lg border border-dashed p-3"
        >
            <div className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                    <ClipboardList className="text-subtle-foreground size-4 shrink-0" aria-hidden />
                    <h3 id="strenda-provenance-heading" className="text-[13px] font-semibold">
                        STRENDA provenance{subject ? ` of ${subject}` : ""}
                    </h3>
                    <span className="font-data text-muted-foreground rounded-sm border px-1.5 py-px text-[10px] font-semibold">
                        Not exported
                    </span>
                </div>
                <p className="text-muted-foreground text-[12px] leading-relaxed">{STRENDA_EXPORT_NOTICE}</p>
            </div>
            {children}
        </section>
    );
}

export default StrendaProvenanceSection;
