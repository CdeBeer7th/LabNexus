"use client";

import React, { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { UnitDefinition, BaseUnit, UnitType } from "@/types/enzymeml";
import { AlertTriangle, CheckCircle2, Info, Plus, Ruler, Trash2, Wand2 } from "lucide-react";
import {
  UNIT_KINDS,
  formatBaseUnits,
  parseUnit,
  validateUnitDefinition,
} from "@/lib/units";

function InfoTooltip({ content }: { content: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Info className="inline-block h-3.5 w-3.5 cursor-help text-muted-foreground" aria-label="More information" />
      </TooltipTrigger>
      <TooltipContent className="max-w-xs text-xs">{content}</TooltipContent>
    </Tooltip>
  );
}

// SI base units (from v2 spec)
const SI_BASE_UNITS: UnitType[] = [
  "metre", "kilogram", "second", "ampere", "kelvin", "mole", "candela",
];

// Derived / other units (from v2 spec)
const DERIVED_UNITS: UnitType[] = [
  "avogadro", "becquerel", "celsius", "coulomb", "dimensionless", "farad",
  "gram", "gray", "henry", "hertz", "item", "joule", "katal", "litre",
  "lumen", "lux", "newton", "ohm", "pascal", "radian", "siemens",
  "sievert", "steradian", "tesla", "volt", "watt", "weber",
];

// Short display symbols shown alongside each kind in the select — from the
// unit module so the editor and the parser can never disagree.
const UNIT_SYMBOLS: Partial<Record<UnitType, string>> = Object.fromEntries(
  (Object.keys(UNIT_KINDS) as UnitType[]).map((k) => [k, UNIT_KINDS[k].symbol]),
);

function formatUnitDefinition(def: UnitDefinition): string {
  return formatBaseUnits(def.base_units ?? []);
}

interface UnitDefinitionEditorProps {
  value?: UnitDefinition | null;
  onChange: (unit: UnitDefinition) => void;
  label?: string;
  disabled?: boolean;
  /** Tighter spacing/sizing for constrained containers (e.g. parameter tables, small modals). */
  dense?: boolean;
  /**
   * Kind pre-selected on a newly added base unit, for fields whose physical
   * quantity is known from context (e.g. "litre" for a vessel volume,
   * "kelvin" for a temperature). Fields with no fixed physical meaning (a
   * Parameter, a measured concentration/amount) should leave this unset —
   * it falls back to "dimensionless" so nothing is silently guessed.
   */
  defaultKind?: UnitType;
}

export const UnitDefinitionEditor: React.FC<UnitDefinitionEditorProps> = ({
  value,
  onChange,
  label = "Unit Definition Constructor",
  disabled = false,
  dense = false,
  defaultKind = "dimensionless",
}) => {
  const current: UnitDefinition = useMemo(() => value ?? { name: "", base_units: [] }, [value]);
  const baseUnits = current.base_units ?? [];

  const update = (patch: Partial<UnitDefinition>) => {
    onChange({ ...current, ...patch });
  };

  const updateBaseUnit = (index: number, patch: Partial<BaseUnit>) => {
    const next = [...baseUnits];
    next[index] = { ...next[index], ...patch };
    update({ base_units: next });
  };

  const addBaseUnit = () => {
    update({ base_units: [...baseUnits, { kind: defaultKind, exponent: 1 }] });
  };

  const removeBaseUnit = (index: number) => {
    update({ base_units: baseUnits.filter((_, i) => i !== index) });
  };

  const preview = formatUnitDefinition(current);
  // Validate on every change: well-formed base units, and a display name that
  // describes the same unit (spelling, prefix and dimension all checked).
  const validation = useMemo(() => validateUnitDefinition(current), [current]);
  const canBuildFromName = Boolean(validation.baseUnitsFromName) && baseUnits.length === 0;
  const canFixFromName =
    Boolean(validation.baseUnitsFromName) &&
    (validation.nameStatus === "scale-mismatch" || validation.nameStatus === "dimension-mismatch");
  const canNameFromBase = Boolean(validation.suggestedName) && validation.nameStatus !== "match";
  const buildFromName = () => {
    if (validation.baseUnitsFromName) update({ base_units: validation.baseUnitsFromName });
  };
  const nameFromBase = () => {
    if (validation.suggestedName) update({ name: validation.suggestedName });
  };
  const nameParses = current.name ? parseUnit(current.name).ok : false;
  const fieldHeight = dense ? "h-8 text-sm" : "h-9";
  const fieldLabelClass = cn("text-muted-foreground", dense ? "text-[10px]" : "text-xs");

  return (
    <div className={cn("space-y-3", dense && "space-y-2")}>
      {label && <Label className="text-sm font-medium">{label}</Label>}

      <div className="min-w-0">
        <Label htmlFor="unit-name" className={fieldLabelClass}>
          Display name <span className="font-normal">(optional)</span>
        </Label>
        <div className="mt-1 flex items-center gap-2">
          <Input
            id="unit-name"
            value={current.name || ""}
            onChange={(e) => update({ name: e.target.value })}
            placeholder="e.g. mM, mg/mL, millimolar, 1/s"
            disabled={disabled}
            aria-invalid={!validation.valid && validation.nameStatus !== "no-base-units"}
            className={cn("min-w-0 flex-1", fieldHeight)}
          />
          {canBuildFromName && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={buildFromName}
              disabled={disabled}
              className="h-7 shrink-0 gap-1 px-2 text-xs"
              title="Build the base units from the display name"
            >
              <Wand2 className="size-3.5" /> Build base units
            </Button>
          )}
        </div>
        <p className={cn("mt-1 text-[11px]", nameParses ? "text-muted-foreground" : "text-subtle-foreground")}>
          {current.name
            ? nameParses
              ? `Understood as ${formatBaseUnits(parseUnit(current.name).base_units)}`
              : "Not a recognised unit — it will be stored as written and cannot be checked."
            : "Symbols, words, British or American spellings and SI prefixes are all understood."}
        </p>
      </div>

      <div>
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Label className={cn(fieldLabelClass, "font-medium")}>Base units</Label>
            {baseUnits.length > 0 && (
              <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                {baseUnits.length}
              </span>
            )}
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={addBaseUnit}
            disabled={disabled}
            className="h-7 gap-1 px-2 text-xs"
          >
            <Plus className="size-3.5" /> Add base unit
          </Button>
        </div>

        {baseUnits.length === 0 ? (
          <div className="flex flex-col items-center gap-1.5 rounded-md border border-dashed bg-muted/20 px-3 py-4 text-center">
            <Ruler className="size-4 text-muted-foreground" />
            <p className="text-xs text-muted-foreground">
              No base units yet. Add at least one (e.g. mole, litre) to define a valid V2 unit.
            </p>
          </div>
        ) : (
          <div className={cn("space-y-2", dense && "space-y-1.5")}>
            {baseUnits.map((bu, index) => (
              <div
                key={index}
                className={cn("rounded-md border bg-muted/30", dense ? "p-2" : "p-3")}
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-[10px] font-medium text-muted-foreground">
                    Unit {index + 1}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => removeBaseUnit(index)}
                    disabled={disabled}
                    aria-label={`Remove unit ${index + 1}`}
                    className="size-6 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>

                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
                  <div className="min-w-0 flex flex-col gap-1">
                    <Label className={fieldLabelClass}>Kind</Label>
                    <Select
                      value={bu.kind}
                      onValueChange={(val) => updateBaseUnit(index, { kind: val as UnitType })}
                      disabled={disabled}
                    >
                      <SelectTrigger className={cn("w-full", fieldHeight)}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="max-h-72">
                        <SelectGroup>
                          <SelectLabel>SI base units</SelectLabel>
                          {SI_BASE_UNITS.map((k) => (
                            <SelectItem key={k} value={k}>
                              {k}
                              {UNIT_SYMBOLS[k] && (
                                <span className="text-muted-foreground">({UNIT_SYMBOLS[k]})</span>
                              )}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                        <SelectGroup>
                          <SelectLabel>Derived &amp; other units</SelectLabel>
                          {DERIVED_UNITS.map((k) => (
                            <SelectItem key={k} value={k}>
                              {k}
                              {UNIT_SYMBOLS[k] && (
                                <span className="text-muted-foreground">({UNIT_SYMBOLS[k]})</span>
                              )}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="min-w-0 flex flex-col gap-1">
                    <Label className={fieldLabelClass}>Exponent</Label>
                    <Input
                      type="number"
                      value={bu.exponent ?? 1}
                      onChange={(e) =>
                        updateBaseUnit(index, { exponent: parseInt(e.target.value) || 1 })
                      }
                      disabled={disabled}
                      className={fieldHeight}
                    />
                  </div>

                  <div className="min-w-0 flex flex-col gap-1">
                    <div className="flex items-center gap-1">
                      <Label className={fieldLabelClass}>Multiplier</Label>
                      <InfoTooltip content="Multiplies the unit by a constant factor. Rarely needed — leave blank for 1." />
                    </div>
                    <Input
                      type="number"
                      step="any"
                      value={bu.multiplier ?? ""}
                      onChange={(e) =>
                        updateBaseUnit(index, {
                          multiplier: e.target.value === "" ? undefined : parseFloat(e.target.value),
                        })
                      }
                      placeholder="1"
                      disabled={disabled}
                      className={fieldHeight}
                    />
                  </div>

                  <div className="min-w-0 flex flex-col gap-1">
                    <div className="flex items-center gap-1">
                      <Label className={fieldLabelClass}>Scale (10^)</Label>
                      <InfoTooltip content="Power-of-ten exponent, e.g. -3 for milli or 3 for kilo. Leave blank for 0." />
                    </div>
                    <Input
                      type="number"
                      value={bu.scale ?? ""}
                      onChange={(e) =>
                        updateBaseUnit(index, {
                          scale: e.target.value === "" ? undefined : parseInt(e.target.value),
                        })
                      }
                      placeholder="0"
                      disabled={disabled}
                      className={fieldHeight}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div
        className={cn(
          "rounded-md border border-dashed px-3 py-2",
          validation.nameStatus === "match"
            ? "bg-success-wash"
            : validation.valid
              ? "bg-muted/20"
              : baseUnits.length === 0
                ? "bg-muted/20"
                : "bg-danger-wash",
        )}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
            Preview
          </span>
          {validation.nameStatus === "match" && (
            <span className="text-success flex items-center gap-1 text-[11px]">
              <CheckCircle2 className="size-3.5" /> Name matches base units
            </span>
          )}
          {(validation.nameStatus === "scale-mismatch" || validation.nameStatus === "dimension-mismatch") && (
            <span className="text-danger flex items-center gap-1 text-[11px]">
              <AlertTriangle className="size-3.5" /> Name disagrees with base units
            </span>
          )}
        </div>
        <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="font-data text-sm">
            {preview || <span className="italic text-muted-foreground">No base units defined</span>}
          </span>
          {current.name && (
            <span className="text-xs text-muted-foreground">“{current.name}”</span>
          )}
        </div>
        {(validation.errors.length > 0 || validation.warnings.length > 0) && baseUnits.length > 0 && (
          <ul className="mt-1.5 space-y-0.5 text-[11px]">
            {validation.errors.map((m) => (
              <li key={m} className="text-danger">{m}</li>
            ))}
            {validation.warnings.map((m) => (
              <li key={m} className="text-warning">{m}</li>
            ))}
          </ul>
        )}
        {(canFixFromName || canNameFromBase) && baseUnits.length > 0 && !disabled && (
          <div className="mt-2 flex flex-wrap gap-2">
            {canFixFromName && (
              <Button type="button" variant="outline" size="sm" onClick={buildFromName} className="h-7 gap-1 px-2 text-xs">
                <Wand2 className="size-3.5" /> Rebuild base units from “{current.name}”
              </Button>
            )}
            {canNameFromBase && (
              <Button type="button" variant="outline" size="sm" onClick={nameFromBase} className="h-7 gap-1 px-2 text-xs">
                <Wand2 className="size-3.5" /> Use name “{validation.suggestedName}”
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default UnitDefinitionEditor;
