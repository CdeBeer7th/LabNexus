import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { assignNames, type Clash } from "@/utils/upload-clashes";

export interface ClashReviewFile {
    id: string;
    name: string;
}

interface UploadClashReviewProps {
    /** The whole selection, in upload order. */
    files: ClashReviewFile[];
    clashes: Map<string, Clash>;
    /** Names in use in the workspace. */
    takenNames: string[];
    /** Contents could not be hashed, so only names were compared. */
    namesOnly: boolean;
    /** The files to import with the name to store each under, and those skipped. */
    onConfirm: (names: Map<string, string>, skipped: string[]) => void;
    onBack: () => void;
}

function describe(clash: Clash): string {
    switch (clash.kind) {
        case "stored":
            return `Same content as ${clash.other}, already in this workspace`;
        case "batch":
            return `Same content as ${clash.other} in this selection`;
        case "name":
            return clash.inBatch
                ? "Another file in this selection has this name, with different content"
                : "This workspace has a file with this name, with different content";
    }
}

/**
 * Asked once per batch, before anything is uploaded. Copies are skipped and
 * files that only share a name are imported under a free one, unless the user
 * says otherwise. Nothing already stored is ever replaced.
 */
export function UploadClashReview({
    files,
    clashes,
    takenNames,
    namesOnly,
    onConfirm,
    onBack,
}: UploadClashReviewProps) {
    const [skipped, setSkipped] = useState<ReadonlySet<string>>(
        () => new Set([...clashes].filter(([, c]) => c.kind !== "name").map(([id]) => id)),
    );
    const panelRef = useRef<HTMLDivElement>(null);
    useEffect(() => panelRef.current?.focus(), []);

    const clashing = files.filter((f) => clashes.has(f.id));
    const names = useMemo(
        () => assignNames(files.filter((f) => !skipped.has(f.id)), takenNames),
        [files, skipped, takenNames],
    );
    const copies = [...clashes.values()].filter((c) => c.kind !== "name").length;
    const sameName = clashes.size - copies;

    const setSkip = (id: string, skip: boolean) =>
        setSkipped((prev) => {
            const next = new Set(prev);
            if (skip) next.add(id);
            else next.delete(id);
            return next;
        });

    return (
        <div
            ref={panelRef}
            tabIndex={-1}
            role="region"
            aria-label="Duplicate files"
            className="bg-card overflow-hidden rounded-xl border shadow-card outline-none"
        >
            <div className="border-border-soft flex flex-col gap-2.5 border-b px-3.5 py-3">
                <p className="flex items-start gap-2 text-sm font-semibold">
                    <TriangleAlert className="text-warning mt-0.5 size-4 shrink-0" />
                    {[
                        copies > 0 && `${copies} duplicate ${copies === 1 ? "file" : "files"}`,
                        sameName > 0 && `${sameName} name ${sameName === 1 ? "clash" : "clashes"}`,
                    ]
                        .filter(Boolean)
                        .join(" and ")}{" "}
                    in {files.length} selected {files.length === 1 ? "file" : "files"}
                </p>
                <p className="text-muted-foreground pl-6 text-[13px]">
                    Nothing has been uploaded yet. Files already in the workspace are never replaced.
                    {namesOnly &&
                        " Only names were compared: the browser can compare contents only over HTTPS."}
                </p>
                {clashing.length > 1 && (
                    <div className="flex flex-wrap gap-2 pl-6">
                        <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => setSkipped(new Set(clashes.keys()))}
                        >
                            Skip all {clashing.length}
                        </Button>
                        <Button type="button" size="xs" variant="outline" onClick={() => setSkipped(new Set())}>
                            Import all {clashing.length}
                        </Button>
                    </div>
                )}
            </div>
            <ul className="divide-border-soft max-h-80 divide-y overflow-auto">
                {clashing.map((file) => {
                    const clash = clashes.get(file.id)!;
                    const skip = skipped.has(file.id);
                    const storedAs = names.get(file.id);
                    return (
                        <li key={file.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2.5 text-[13px]">
                            <Copy className="text-subtle-foreground size-4 shrink-0" />
                            <div className="min-w-48 flex-1">
                                <p className="truncate font-medium" title={file.name}>{file.name}</p>
                                <p className="text-subtle-foreground text-xs break-words">
                                    {describe(clash)}
                                    {storedAs && storedAs !== file.name && (
                                        <>
                                            . Will be imported as{" "}
                                            <span className="text-foreground font-medium">{storedAs}</span>
                                        </>
                                    )}
                                </p>
                            </div>
                            <div className="flex gap-1" role="group" aria-label={`What to do with ${file.name}`}>
                                <Button
                                    type="button"
                                    size="xs"
                                    variant={skip ? "default" : "outline"}
                                    aria-pressed={skip}
                                    onClick={() => setSkip(file.id, true)}
                                >
                                    Skip
                                </Button>
                                <Button
                                    type="button"
                                    size="xs"
                                    variant={skip ? "outline" : "default"}
                                    aria-pressed={!skip}
                                    onClick={() => setSkip(file.id, false)}
                                >
                                    Import
                                </Button>
                            </div>
                        </li>
                    );
                })}
            </ul>
            <div className="border-border-soft flex flex-wrap justify-end gap-2 border-t px-3.5 py-3">
                <Button type="button" size="sm" variant="outline" onClick={onBack}>
                    Back to selection
                </Button>
                <Button
                    type="button"
                    size="sm"
                    disabled={names.size === 0}
                    onClick={() => onConfirm(names, [...skipped])}
                >
                    {names.size === 0
                        ? "Nothing to import"
                        : `Import ${names.size} ${names.size === 1 ? "file" : "files"}`}
                </Button>
            </div>
        </div>
    );
}
