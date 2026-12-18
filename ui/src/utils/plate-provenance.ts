/**
 * Provenance of a parsed plate-reader file.
 *
 * A parser reads the file the instrument wrote. When a user has reworked that
 * file by hand (for example replaced SkanIt's results sheet with their own
 * Time_min table), the parser recovers the readings from an untouched sheet
 * and records the interference in `metadata.custom_info.provenance`. The
 * readings survive, but the file is no longer the instrument's primary record:
 * anything that existed only in the reworked sheet is gone and nothing says who
 * changed what. The UI labels such files rather than treating them as raw data.
 */

export interface HandEditedProvenance {
    status: "hand_edited";
    edited_sheets: string[];
    missing_sheets: string[];
    evidence: string;
    data_recovered_from: string[];
}

/** The hand-edit record in a parser's `custom_info`, or null for an untouched file. */
export function handEditedProvenance(customInfo: Record<string, unknown> | null | undefined): HandEditedProvenance | null {
    const raw = customInfo?.provenance;
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Partial<HandEditedProvenance>;
    if (record.status !== "hand_edited") return null;
    return {
        status: "hand_edited",
        edited_sheets: Array.isArray(record.edited_sheets) ? record.edited_sheets : [],
        missing_sheets: Array.isArray(record.missing_sheets) ? record.missing_sheets : [],
        evidence: typeof record.evidence === "string" ? record.evidence : "",
        data_recovered_from: Array.isArray(record.data_recovered_from) ? record.data_recovered_from : [],
    };
}
