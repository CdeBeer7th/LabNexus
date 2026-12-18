import { Dna, FlaskConical, Atom, Boxes } from "lucide-react";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";

type SpeciesKind = "protein" | "small_molecule" | "reactant" | "complex";

const COPY: Record<
  SpeciesKind,
  { title: string; description: string; icon: typeof Dna }
> = {
  protein: {
    title: "No proteins defined",
    description:
      "Create a protein using the + button in the Proteins card, then assign it to measurements with Add Existing in the Measurements panel.",
    icon: Dna,
  },
  small_molecule: {
    title: "No small molecules defined",
    description:
      "Create a small molecule using the + button in the Small Molecules card, then assign it to measurements with Add Existing in the Measurements panel.",
    icon: FlaskConical,
  },
  reactant: {
    title: "No reactants defined",
    description:
      "Create a reactant using the + button in the Reactants card, then assign it to measurements with Add Existing in the Measurements panel.",
    icon: Atom,
  },
  complex: {
    title: "No complexes defined",
    description:
      "Create a complex using the + button in the Complexes card, then assign it to measurements with Add Existing in the Measurements panel.",
    icon: Boxes,
  },
};

const ASSIGN_COPY: Record<SpeciesKind, string> = {
  protein:
    "No proteins are linked to this measurement. Define proteins in the sidebar, then use Add Existing to assign them here (or to all measurements).",
  small_molecule:
    "No small molecules are linked to this measurement. Define species in the sidebar, then use Add Existing to assign them here (or to all measurements).",
  reactant:
    "No reactants are linked to this measurement. Define reactants in the sidebar, then use Add Existing to assign them here (or to all measurements).",
  complex:
    "No complexes are linked to this measurement. Define complexes in the sidebar, then use Add Existing to assign them here (or to all measurements).",
};

interface SpeciesEmptyPlaceholderProps {
  kind: SpeciesKind;
  variant?: "document" | "measurement";
  className?: string;
}

export function SpeciesEmptyPlaceholder({
  kind,
  variant = "document",
  className,
}: SpeciesEmptyPlaceholderProps) {
  const meta = COPY[kind];
  const Icon = meta.icon;

  // Per-measurement placeholder: rendered once per species card, so keep it to a
  // single compact row (icon + label + short hint) instead of the tall Empty block.
  if (variant === "measurement") {
    return (
      <div
        className={
          className ??
          "flex items-center gap-2.5 rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground"
        }
      >
        <Icon className="size-4 shrink-0" />
        <span className="font-medium text-foreground">None assigned</span>
        <span className="min-w-0 truncate">{ASSIGN_COPY[kind]}</span>
      </div>
    );
  }

  return (
    <Empty className={className ?? "border border-dashed py-8"}>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon />
        </EmptyMedia>
        <EmptyTitle>{meta.title}</EmptyTitle>
        <EmptyDescription>{meta.description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
