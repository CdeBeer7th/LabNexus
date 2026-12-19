// src/components/modals/spectrometer-data.ts
// Non-component shared logic for the plate-reader → EnzymeML modals
// (PlateImportModal, SpectrometerCreateModal): the file-loading hook that
// derives wavelength groups + plate geometry, the links-audit data hook, and a
// couple of small helpers/types. UI pieces live in ./spectrometer-shared.tsx.

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useLatestRequest } from "@/hooks/use-latest-request";

import {
    absorbanceGroups,
    groupWellData,
    wavelengthToken,
    type WavelengthGroup,
} from "@/utils/spectrometer-adapt";
import type { MeasurementGroup, UnifiedPlateReaderOutput } from "@/types/spectrometer";

export interface SpectrometerLink {
    id: string;
    spectrometer_file_id: string;
    omex_file_id: string;
    well_mapping: string | null;
    group_index: number | null;
    label: string | null;
    created_at: string;
}

export interface FileOption {
    id: string;
    file_name?: string;
}

export function numToRowLetter(n: number): string {
    let result = "";
    let rem = n;
    while (rem > 0) {
        const r = (rem - 1) % 26;
        result = String.fromCharCode(65 + r) + result;
        rem = Math.floor((rem - 1) / 26);
    }
    return result;
}

/** Rows and columns a grid needs to show these wells. */
export function plateSize(wells: Iterable<string>): { maxRow: number; maxCol: number } {
    let maxRow = 1;
    let maxCol = 1;
    for (const loc of wells) {
        const m = /^([A-Za-z]+)(\d+)$/.exec(loc);
        if (!m) continue;
        let row = 0;
        for (const ch of m[1].toUpperCase()) row = row * 26 + (ch.charCodeAt(0) - 64);
        maxRow = Math.max(maxRow, row);
        maxCol = Math.max(maxCol, parseInt(m[2], 10));
    }
    return { maxRow, maxCol };
}

export interface SpectrometerFileState {
    specId: string;
    setSpecId: (id: string) => void;
    specData: UnifiedPlateReaderOutput | null;
    loadingSpec: boolean;
    needsFilePicker: boolean;
    groups: WavelengthGroup[];
    groupForIdx: (idx: string) => MeasurementGroup | null;
    wavelengthIdx: string;
    setWavelengthIdx: (v: string) => void;
    selectedGroup: MeasurementGroup | null;
    wellSet: Set<string>;
    maxRow: number;
    maxCol: number;
    wlToken: string;
}

// Loads the structured plate export (when only an id is known), derives the
// wavelength groups, tracks the selected wavelength and exposes the geometry
// (wellSet + maxRow/maxCol) both modals' plate grids need.
export function useSpectrometerFile(
    open: boolean,
    specFileId: string | undefined,
    spectrometerData: UnifiedPlateReaderOutput | undefined,
): SpectrometerFileState {
    const [specId, setSpecId] = useState<string>(specFileId ?? "");
    const [specData, setSpecData] = useState<UnifiedPlateReaderOutput | null>(
        spectrometerData ?? null,
    );
    const [loadingSpec, setLoadingSpec] = useState(false);
    const [wavelengthIdx, setWavelengthIdx] = useState<string>("");

    // Reset the source when (re)opened.
    useEffect(() => {
        if (!open) return;
        setSpecId(specFileId ?? "");
        setSpecData(spectrometerData ?? null);
    }, [open, specFileId, spectrometerData]);

    // Fetch structured data when only an id is known (or the picked file changes).
    useEffect(() => {
        if (!open || spectrometerData) return;
        if (!specId) {
            setSpecData(null);
            return;
        }
        let cancelled = false;
        setLoadingSpec(true);
        (async () => {
            try {
                const resp = await fetch(`/api/files/spectrometer/${specId}`, {
                    credentials: "same-origin",
                });
                if (!resp.ok) throw new Error("Failed to load plate data");
                const data = (await resp.json()) as UnifiedPlateReaderOutput;
                if (!cancelled) setSpecData(data);
            } catch {
                if (!cancelled) {
                    setSpecData(null);
                    toast.error("Could not load the plate-reader file.");
                }
            } finally {
                if (!cancelled) setLoadingSpec(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [open, specId, spectrometerData]);

    const groups = useMemo(
        () => (specData ? absorbanceGroups(specData) : []),
        [specData],
    );

    // Auto-select the only wavelength group when there's just one.
    useEffect(() => {
        if (groups.length === 1) setWavelengthIdx(String(groups[0].index));
        else setWavelengthIdx("");
    }, [groups]);

    const groupForIdx = useCallback(
        (idx: string): MeasurementGroup | null =>
            // Look up via `groups`, not `specData.measurement_groups[idx]` directly —
            // groups sharing the same wavelength are merged into one synthetic group
            // by absorbanceGroups, and re-indexing the raw array would bypass that.
            groups.find((g) => String(g.index) === idx)?.group ?? null,
        [groups],
    );

    const selectedGroup = useMemo(
        () => (wavelengthIdx === "" ? null : groupForIdx(wavelengthIdx)),
        [wavelengthIdx, groupForIdx],
    );

    const wellInfo = useMemo(
        () => (selectedGroup ? groupWellData(selectedGroup) : null),
        [selectedGroup],
    );

    const wlToken = useMemo(
        () => (selectedGroup ? wavelengthToken(selectedGroup) : ""),
        [selectedGroup],
    );

    const wellSet = useMemo(() => new Set(wellInfo?.wells ?? []), [wellInfo]);

    const { maxRow, maxCol } = useMemo(() => plateSize(wellSet), [wellSet]);

    const needsFilePicker = !specFileId && !spectrometerData;

    return {
        specId,
        setSpecId,
        specData,
        loadingSpec,
        needsFilePicker,
        groups,
        groupForIdx,
        wavelengthIdx,
        setWavelengthIdx,
        selectedGroup,
        wellSet,
        maxRow,
        maxCol,
        wlToken,
    };
}

export interface SpectrometerLinksState {
    links: SpectrometerLink[];
    loadingLinks: boolean;
    fetchLinks: () => Promise<void>;
    deletingId: string | null;
    deleteLink: (id: string) => Promise<void>;
}

/** The links of one data file, to any document. */
export function useSpectrometerLinks(specId: string, open: boolean): SpectrometerLinksState {
    return useLinks(open && specId ? `/api/files/spectrometer/${specId}/links` : null);
}

/** The links of one document, to any data file. */
export function useDocumentLinks(omexId: string): SpectrometerLinksState {
    return useLinks(omexId ? `/api/files/enzymeml/${omexId}/spectrometer-links` : null);
}

function useLinks(url: string | null): SpectrometerLinksState {
    const [links, setLinks] = useState<SpectrometerLink[]>([]);
    const [loadingLinks, setLoadingLinks] = useState(false);
    const [deletingId, setDeletingId] = useState<string | null>(null);

    const beginLoad = useLatestRequest();
    const fetchLinks = useCallback(async () => {
        if (!url) return;
        const isCurrent = beginLoad();
        setLoadingLinks(true);
        try {
            const resp = await fetch(url, {
                credentials: "same-origin",
            });
            if (!resp.ok) throw new Error("Failed to load links");
            const data: SpectrometerLink[] = await resp.json();
            if (isCurrent()) setLinks(data);
        } catch {
            /* non-fatal — the audit list is best-effort */
        } finally {
            if (isCurrent()) setLoadingLinks(false);
        }
    }, [url, beginLoad]);

    useEffect(() => {
        setLinks([]); // never list one file's links under another
        if (url) void fetchLinks();
    }, [url, fetchLinks]);

    const deleteLink = useCallback(async (linkId: string) => {
        setDeletingId(linkId);
        try {
            const resp = await fetch(`/api/files/spectrometer-link/${linkId}`, {
                method: "DELETE",
                credentials: "same-origin",
            });
            if (!resp.ok && resp.status !== 204)
                throw new Error("Failed to delete link");
            setLinks((prev) => prev.filter((l) => l.id !== linkId));
        } catch {
            toast.error("Failed to delete link.");
        } finally {
            setDeletingId(null);
        }
    }, []);

    return { links, loadingLinks, fetchLinks, deletingId, deleteLink };
}
