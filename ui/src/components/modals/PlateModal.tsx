// src/components/modals/PlateModal.tsx
// Imports replicate data from an uploaded plate-reader file into a specific
// species/measurement in the document currently being edited. Visually
// upgraded to match PlateReaderLinkModal's conventions (Field/FieldGroup,
// table-based well grid) — see use-plate-integration.ts for the v1/v2-aware
// logic this feeds into.

import { memo, useEffect, useMemo, useState } from "react";
import type { MouseEvent } from "react";
import { Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Field, FieldGroup, FieldLabel, FieldDescription } from "@/components/ui/field";
import { numberToLetter, letterToNumber } from "@/utils/plate-layout";
import {
  absorbanceGroups,
  groupWellData,
  type WavelengthGroup,
} from "@/utils/spectrometer-adapt";
import type { UnifiedPlateReaderOutput } from "@/types/spectrometer";
import { HandEditedNotice } from "@/components/common/HandEditedNotice";
import { handEditedProvenance } from "@/utils/plate-provenance";
import type { AddReplicateRequest } from "@/hooks/use-plate-integration";

interface FileData {
  id: string;
  file_name?: string;
}

interface PlateModalProps {
  modalid?: string;
  species_specifier: AddReplicateRequest;
  isOpen: boolean;
  closeModal: () => void;
  title: string;
  file_data: FileData[];
  onSubmit: (
    wells: Set<string> | string[],
    file: string | null,
    name: string | null,
    groupIndex: number
  ) => void;
}

const PlateModal = memo(
  ({
    isOpen,
    closeModal,
    title,
    species_specifier,
    file_data,
    onSubmit,
  }: PlateModalProps) => {
    const [rows, setRows] = useState(8);
    const [rowAsLetter, setRowAsLetter] = useState("H");
    const [columns, setColumns] = useState(12);
    const [selectedCells, setSelectedCells] = useState<Set<string>>(new Set());
    const [isDragging, setIsDragging] = useState(false);
    const [selectedFile, setSelectedFile] = useState<string | null>(null);
    const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
    const [rowLetter, setRowLetter] = useState(false);
    const [structured, setStructured] = useState<UnifiedPlateReaderOutput | null>(null);
    const [wavelengthIdx, setWavelengthIdx] = useState<string>("");
    const [loadingWells, setLoadingWells] = useState(false);

    // Reset transient state whenever the modal opens for a new import.
    useEffect(() => {
      if (isOpen) {
        setSelectedCells(new Set());
        setSelectedFile(null);
        setSelectedFileName(null);
        setStructured(null);
        setWavelengthIdx("");
      }
    }, [isOpen]);

    // Read the structured plate export (works for v1 and v2); the legacy
    // /files/getplatedata endpoint is no longer used.
    useEffect(() => {
      if (!selectedFile) {
        setStructured(null);
        return;
      }
      let cancelled = false;
      setLoadingWells(true);
      (async () => {
        try {
          const resp = await fetch(`/api/files/spectrometer/${selectedFile}`, {
            method: "GET",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
          });
          if (!resp.ok) throw new Error(`HTTP error! Status: ${resp.status}`);
          const body = (await resp.json()) as UnifiedPlateReaderOutput;
          if (!cancelled) setStructured(body);
        } catch {
          if (!cancelled) setStructured(null);
        } finally {
          if (!cancelled) setLoadingWells(false);
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [selectedFile]);

    // Wavelength groups — "wells only divided by wavelength". Auto-select the
    // only group when a file has just one.
    const groups: WavelengthGroup[] = useMemo(
      () => (structured ? absorbanceGroups(structured) : []),
      [structured]
    );
    useEffect(() => {
      if (groups.length >= 1) setWavelengthIdx(String(groups[0].index));
      else setWavelengthIdx("");
    }, [groups]);

    const selectedGroup = useMemo(() => {
      if (wavelengthIdx === "") return null;
      // Look up via `groups`, not `structured.measurement_groups[idx]` directly —
      // groups sharing the same wavelength are merged into one synthetic group
      // by absorbanceGroups, and re-indexing the raw array would bypass that.
      return groups.find((g) => String(g.index) === wavelengthIdx)?.group ?? null;
    }, [wavelengthIdx, groups]);

    const selectableItems = useMemo(
      () => (selectedGroup ? groupWellData(selectedGroup).wells : []),
      [selectedGroup]
    );

    // Deselect wells that aren't present in the newly chosen wavelength group.
    useEffect(() => {
      setSelectedCells(new Set());
    }, [wavelengthIdx]);

    const saveReps = () => {
      onSubmit(
        selectedCells,
        selectedFile,
        selectedFileName,
        wavelengthIdx === "" ? 0 : Number(wavelengthIdx)
      );
    };

    const handleMouseDown = (e: MouseEvent<HTMLButtonElement>, cellId: string) => {
      e.preventDefault();
      if (selectableItems.includes(cellId)) {
        setIsDragging(true);
        toggleCellSelection(cellId);
      }
    };

    const handleMouseOver = (_e: MouseEvent<HTMLButtonElement>, cellId: string) => {
      if (isDragging && selectableItems.includes(cellId)) {
        toggleCellSelection(cellId);
      }
    };

    const handleMouseUp = () => {
      setIsDragging(false);
    };

    const toggleCellSelection = (cellId: string) => {
      setSelectedCells((prev) => {
        const newSet = new Set(prev);
        if (newSet.has(cellId)) {
          newSet.delete(cellId);
        } else {
          newSet.add(cellId);
        }
        return newSet;
      });
    };

    const handleClearSelection = () => {
      setSelectedCells(new Set());
    };

    const selectFile = (value: string) => {
      setSelectedCells(new Set());
      setSelectedFile(value);
      const file = file_data.find((f) => f.id === value);
      setSelectedFileName(file?.file_name ?? null);
    };

    const speciesName = species_specifier?.speciesName;
    const isBatchMode = Boolean(species_specifier?.batchMode);

    return (
      <Dialog open={isOpen} onOpenChange={closeModal}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {isBatchMode
                ? `Select wells from the plate — each one will become its own new measurement${speciesName ? ` for "${speciesName}"` : ""}.`
                : speciesName
                  ? `Select wells from the plate to assign as replicates for "${speciesName}".`
                  : "Select wells from the plate to assign replicates."}
            </DialogDescription>
          </DialogHeader>

          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="platefiles">Assign replicates from file</FieldLabel>
              <Select value={selectedFile ?? ""} onValueChange={selectFile}>
                <SelectTrigger id="platefiles">
                  <SelectValue placeholder="Select a file" />
                </SelectTrigger>
                <SelectContent>
                  {file_data.length === 0 ? (
                    <SelectItem value="__none" disabled>
                      No plate-reader files in this workspace
                    </SelectItem>
                  ) : (
                    file_data.map((file) => (
                      <SelectItem key={file.id} value={file.id}>
                        {file.file_name ?? file.id}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
            </Field>
            {structured && handEditedProvenance(structured.metadata.custom_info) && (
              <HandEditedNotice provenance={handEditedProvenance(structured.metadata.custom_info)!} />
            )}

            {groups.length > 1 && (
              <Field>
                <FieldLabel htmlFor="plate-wavelength">Wavelength</FieldLabel>
                <Select value={wavelengthIdx} onValueChange={setWavelengthIdx}>
                  <SelectTrigger id="plate-wavelength">
                    <SelectValue placeholder="Select a wavelength" />
                  </SelectTrigger>
                  <SelectContent>
                    {groups.map((g) => (
                      <SelectItem key={g.index} value={String(g.index)}>
                        {g.label} ({g.group.series.length} wells)
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldDescription>
                  This file has multiple detector wavelengths — pick one to select its
                  wells.
                </FieldDescription>
              </Field>
            )}

            <div className="grid grid-cols-2 gap-4">
              <Field>
                <FieldLabel htmlFor="columns">Columns</FieldLabel>
                <Input
                  id="columns"
                  type="number"
                  value={columns}
                  onChange={(e) => setColumns(Number(e.target.value))}
                  min="1"
                  max="48"
                  aria-describedby="columns-hint"
                />
                <FieldDescription id="columns-hint">
                  e.g. 12 for a standard 96-well plate.
                </FieldDescription>
              </Field>

              <Field>
                <div className="flex items-center justify-between">
                  <FieldLabel htmlFor="rowLetter" className="mb-0">
                    Rows
                  </FieldLabel>
                  <div className="flex items-center gap-2">
                    <Label htmlFor="rowLetter" className="font-normal text-xs">
                      As letter
                    </Label>
                    <Checkbox
                      id="rowLetter"
                      checked={rowLetter}
                      onCheckedChange={(v) => setRowLetter(v === true)}
                    />
                  </div>
                </div>
                {rowLetter ? (
                  <Input
                    type="text"
                    value={rowAsLetter}
                    onChange={(e) => {
                      const full = e.target.value.toUpperCase();
                      if (full.length > 2) return;

                      if (full.length === 1) {
                        setRows(letterToNumber(full));
                        setRowAsLetter(full);
                      } else if (full.length === 2) {
                        const newRow =
                          letterToNumber(full[0]) * 26 + letterToNumber(full[1]);
                        setRows(newRow);
                        setRowAsLetter(full);
                      } else {
                        setRows(0);
                        setRowAsLetter("");
                      }
                    }}
                    placeholder="e.g. H"
                    maxLength={2}
                  />
                ) : (
                  <Input
                    type="number"
                    value={rows === 0 ? "" : rows}
                    onChange={(e) => {
                      const newRow = parseInt(e.target.value, 10) || 0;
                      setRows(newRow);
                      setRowAsLetter(numberToLetter(newRow));
                    }}
                    placeholder="e.g. 8"
                    min="1"
                    max="1000"
                  />
                )}
              </Field>
            </div>
          </FieldGroup>

          {loadingWells && (
            <p className="flex items-center gap-2 text-xs text-muted-foreground mt-2">
              <Loader2 className="size-3.5 animate-spin" /> Loading plate data…
            </p>
          )}

          {selectedFile && !loadingWells && rows > 0 && columns > 0 && (
            <div className="mt-4 rounded-lg border bg-muted/20 p-4">
              <div className="flex items-center justify-between mb-3">
                <p className="text-xs text-muted-foreground">
                  {selectableItems.length === 0
                    ? "No well data found in this file."
                    : `Click or drag across wells (outlined) to select them — ${selectedCells.size} selected.`}
                </p>
                <div className="flex gap-2 shrink-0">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setSelectedCells(new Set(selectableItems))}
                    disabled={selectableItems.length === 0}
                  >
                    Select All
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={handleClearSelection}
                    disabled={selectedCells.size === 0}
                  >
                    Deselect All
                  </Button>
                </div>
              </div>

              <div className="overflow-x-auto pb-1" onMouseUp={handleMouseUp}>
                <table className="border-collapse select-none mx-auto">
                  <thead>
                    <tr>
                      <th className="w-5" />
                      {Array.from({ length: columns }, (_, i) => i + 1).map((c) => (
                        <th
                          key={c}
                          className="w-8 text-center text-[10px] text-muted-foreground font-normal pb-1"
                        >
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {Array.from({ length: rows }, (_, i) => numberToLetter(i + 1)).map(
                      (row) => (
                        <tr key={row}>
                          <td className="text-[10px] text-muted-foreground text-right pr-1.5 font-normal leading-none">
                            {row}
                          </td>
                          {Array.from({ length: columns }, (_, i) => i + 1).map((col) => {
                            const cellId = `${row}${col}`;
                            const isSelectable = selectableItems.includes(cellId);
                            const isSelected = selectedCells.has(cellId);
                            return (
                              <td key={col} className="p-[2px]">
                                <button
                                  type="button"
                                  onMouseDown={(e) => handleMouseDown(e, cellId)}
                                  onMouseOver={(e) => handleMouseOver(e, cellId)}
                                  aria-label={cellId}
                                  title={
                                    isSelectable
                                      ? `Click to ${isSelected ? "deselect" : "select"} ${cellId}`
                                      : undefined
                                  }
                                  className={[
                                    "w-7 h-7 rounded border text-[9px] font-bold transition-all duration-150 leading-none flex items-center justify-center",
                                    !isSelectable
                                      ? "bg-muted/20 border-border/25 text-transparent cursor-default"
                                      : isSelected
                                        ? "bg-primary/15 border-primary/40 text-primary cursor-pointer hover:bg-destructive/15 hover:border-destructive/30 hover:text-destructive"
                                        : "bg-background border-border/60 text-foreground/70 cursor-pointer hover:bg-primary/15 hover:border-primary/40 hover:text-primary",
                                  ].join(" ")}
                                >
                                  <span className="font-mono text-[8px]">{cellId}</span>
                                </button>
                              </td>
                            );
                          })}
                        </tr>
                      ),
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeModal}>
              Close
            </Button>
            <Button
              type="button"
              onClick={saveReps}
              disabled={selectedCells.size === 0}
            >
              {isBatchMode
                ? `Create ${selectedCells.size} Measurement${selectedCells.size === 1 ? "" : "s"}`
                : `Confirm (${selectedCells.size})`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
);

PlateModal.displayName = "PlateModal";

export default PlateModal;
