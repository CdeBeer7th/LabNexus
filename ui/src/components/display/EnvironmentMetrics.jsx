import { memo, useState, useEffect } from "react";
import { Thermometer, Droplet, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import UnitDefinitionEditor from "@/components/common/UnitDefinitionEditor";

// V1 documents carry temperature_unit as a plain string; V2 documents carry a
// structured UnitDefinition object. These helpers let the widget accept either
// shape and always hand a UnitDefinition back to the update handler (which
// derives the V1 string from `.name`).
const toUnitDef = (u) => {
    if (!u) return null;
    if (typeof u === "string") return { name: u, base_units: [] };
    return u;
};

const unitLabel = (u) => {
    if (!u) return "";
    if (typeof u === "string") return u;
    if (u.name) return u.name;
    return (u.base_units ?? []).map((b) => b.kind).join("·");
};

/** @type {import("react").FC<any>} */
const EnvironmentMetrics = memo(
    ({ measurement, onUpdateMetrics, readOnly, sourceVersion }) => {
    const isV2 = sourceVersion === "v2";
    const [isEditing, setIsEditing] = useState(false);
    const [metrics, setMetrics] = useState({
        temperature: measurement?.temperature ?? "",
        temperatureUnitDef:
            toUnitDef(measurement?.temperature_unit) ?? { name: "K", base_units: [] },
        ph: measurement?.ph ?? "",
    });

    const handleSubmit = (e) => {
        e.preventDefault();
        onUpdateMetrics({
            temperature:
                metrics.temperature === "" ? null : Number(metrics.temperature),
            ph: metrics.ph === "" ? null : Number(metrics.ph),
            temperatureUnit: metrics.temperatureUnitDef,
        });
        setIsEditing(false);
    };

    useEffect(() => {
        setMetrics({
            temperature: measurement?.temperature ?? "",
            temperatureUnitDef:
                toUnitDef(measurement?.temperature_unit) ?? {
                    name: "K",
                    base_units: [],
                },
            ph: measurement?.ph ?? "",
        });
    }, [measurement?.temperature, measurement?.temperature_unit, measurement?.ph]);

    if (isEditing && !readOnly) {
        return (
            <form
                onSubmit={handleSubmit}
                className="bg-card flex flex-col gap-3 rounded-xl border p-3.5 text-sm shadow-card"
            >
                <div className="flex flex-wrap items-center gap-3 sm:gap-4">
                    <label className="flex flex-wrap items-center gap-2">
                        <Thermometer className="text-subtle-foreground size-4" />
                        <Input
                            type="number"
                            className="font-data h-8 w-24"
                            value={metrics.temperature}
                            onChange={(e) =>
                                setMetrics({ ...metrics, temperature: e.target.value })
                            }
                            placeholder="Temp"
                            aria-label="Temperature"
                        />
                        {!isV2 && (
                            <Select
                                value={metrics.temperatureUnitDef?.name || "K"}
                                onValueChange={(val) =>
                                    setMetrics({
                                        ...metrics,
                                        temperatureUnitDef: { name: val, base_units: [] },
                                    })
                                }
                            >
                                <SelectTrigger className="h-8 w-18" aria-label="Temperature unit">
                                    <SelectValue placeholder="Unit" />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="C">°C</SelectItem>
                                    <SelectItem value="K">K</SelectItem>
                                </SelectContent>
                            </Select>
                        )}
                    </label>

                    <label className="flex items-center gap-2">
                        <Droplet className="text-subtle-foreground size-4" />
                        <Input
                            type="number"
                            min="0"
                            max="14"
                            step="0.01"
                            className="font-data h-8 w-24"
                            value={metrics.ph}
                            onChange={(e) => setMetrics({ ...metrics, ph: e.target.value })}
                            placeholder="pH"
                            aria-label="pH"
                        />
                    </label>

                    <div className="ml-auto flex w-full flex-wrap justify-end gap-2 sm:w-auto">
                        <Button type="button" variant="ghost" size="sm" onClick={() => setIsEditing(false)}>
                            Cancel
                        </Button>
                        <Button type="submit" size="sm">
                            Save
                        </Button>
                    </div>
                </div>

                {isV2 && (
                    <div className="bg-raised rounded-lg border p-2">
                        <UnitDefinitionEditor
                            value={metrics.temperatureUnitDef}
                            onChange={(ud) => setMetrics({ ...metrics, temperatureUnitDef: ud })}
                            label="Temperature unit (v2 structured)"
                            dense
                        />
                    </div>
                )}
            </form>
        );
    }

    return (
        <div className="bg-card flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border px-3.5 py-2 text-[13px] shadow-card">
            <span className="text-subtle-foreground shrink-0 text-xs font-semibold">Conditions</span>

            <span className="flex shrink-0 items-center gap-1.5">
                <Thermometer className="text-subtle-foreground size-3.5" />
                <span className="font-data">
                    {measurement?.temperature != null && measurement?.temperature !== ""
                        ? `${measurement.temperature} ${unitLabel(measurement.temperature_unit)}`
                        : "—"}
                </span>
            </span>

            <span className="flex shrink-0 items-center gap-1.5">
                <Droplet className="text-subtle-foreground size-3.5" />
                <span className="font-data">
                    {measurement?.ph != null && measurement?.ph !== "" ? `pH ${measurement.ph}` : "—"}
                </span>
            </span>

            {!readOnly && (
                <Button
                    variant="ghost"
                    size="icon-xs"
                    className="text-subtle-foreground hover:text-foreground ml-auto size-7"
                    onClick={() => setIsEditing(true)}
                    aria-label="Edit conditions"
                >
                    <Pencil className="size-3.5" />
                </Button>
            )}
        </div>
    );
});

export default EnvironmentMetrics;
