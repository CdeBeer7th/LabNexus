// src/components/display/VersionBadge.tsx
// Displays the EnzymeML version (v1 or v2) as a small badge.

import { useOmexShell } from "../../contexts/OmexContext";
import { Badge } from "@/components/ui/badge";

const VersionBadge = () => {
    const { sourceVersion } = useOmexShell();

    if (!sourceVersion) return null;

    return (
        <Badge variant={sourceVersion === "v2" ? "default" : "secondary"} className="text-xs">
            EnzymeML {sourceVersion === "v1" ? "v1 → v2" : "v2"}
        </Badge>
    );
};

export default VersionBadge;
