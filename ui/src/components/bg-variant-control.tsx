import * as React from "react";
import { Atom, Dna, Grid3x3, EyeOff, Layers2, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useBiochemBg, type BgVariant } from "@/contexts/BiochemBgContext";

const OPTIONS: { value: BgVariant; label: string; Icon: React.ElementType }[] = [
    { value: "molecules", label: "Molecule Field", Icon: Atom },
    { value: "dna", label: "DNA Helix", Icon: Dna },
    { value: "grid", label: "Paper Grid", Icon: Grid3x3 },
    { value: "none", label: "Off", Icon: EyeOff },
];

interface BgVariantControlProps {
    variant?: "ghost" | "outline";
}

export function BgVariantControl({ variant = "ghost" }: BgVariantControlProps) {
    const { bgVariant, setBgVariant } = useBiochemBg();
    const active = OPTIONS.find((o) => o.value === bgVariant);
    const ActiveIcon = active?.Icon ?? Layers2;

    return (
        <DropdownMenu>
            <Tooltip>
                <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild>
                        <Button variant={variant} size="icon" className="cursor-pointer" aria-label="Background style">
                            <ActiveIcon className="size-4" />
                        </Button>
                    </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent side="bottom">Background style</TooltipContent>
            </Tooltip>

            <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuLabel className="text-xs text-muted-foreground">Background</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {OPTIONS.map(({ value, label, Icon }) => (
                    <DropdownMenuItem
                        key={value}
                        onClick={() => setBgVariant(value)}
                        className="flex items-center gap-2 cursor-pointer"
                    >
                        <Icon className="size-3.5 shrink-0" />
                        <span className="flex-1">{label}</span>
                        {bgVariant === value && <Check className="size-3 opacity-70" />}
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
