import React, { useEffect, useRef, useState, useMemo } from "react";
import { AlertCircle } from "lucide-react";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";

const VIEWER_HEIGHT = 300;

// Stable identity for the optional array props' defaults. Inline `= []`
// defaults mint a fresh array every render, which would make the useMemo'd
// available-id lists recompute each render and, in turn, fire the
// selection-reset effect below on every render — clobbering a user's manual
// InChI/SMILES choice back to the default priority order on the next tick.
const EMPTY_IDS = [];

const MolViewer = ({ pdbId, pdbIds = EMPTY_IDS, inchi, inchiKeys = EMPTY_IDS, smiles }) => {
    const viewerRef = useRef(null);
    const viewerInstance = useRef(null);
    const [status, setStatus] = useState("loading"); // "loading" | "ready" | "error" | "empty"
    const [errorMessage, setErrorMessage] = useState("");

    // Combine single values with arrays for flexibility
    const availablePdbIds = useMemo(() => {
        const ids = [...pdbIds];
        if (pdbId && !ids.includes(pdbId)) {
            ids.unshift(pdbId);
        }
        return ids.filter(Boolean);
    }, [pdbId, pdbIds]);

    const availableInchiKeys = useMemo(() => {
        const keys = [...inchiKeys];
        if (inchi && inchi !== "None" && !keys.includes(inchi)) {
            keys.unshift(inchi);
        }
        return keys.filter((key) => key && key !== "None");
    }, [inchi, inchiKeys]);

    const availableSmiles = useMemo(() => (smiles ? [smiles] : []), [smiles]);

    // Determine the type and set initial selection
    const hasPdbIds = availablePdbIds.length > 0;
    const hasInchiKeys = availableInchiKeys.length > 0;
    const hasSmiles = availableSmiles.length > 0;

    const [selectedType, setSelectedType] = useState(
        hasPdbIds ? "pdb" : hasSmiles ? "smiles" : "inchi",
    );
    const [selectedId, setSelectedId] = useState(
        hasPdbIds
            ? availablePdbIds[0]
            : hasSmiles
              ? availableSmiles[0]
              : hasInchiKeys
                ? availableInchiKeys[0]
                : null,
    );

    // Update selection when props change
    useEffect(() => {
        if (hasPdbIds) {
            setSelectedType("pdb");
            setSelectedId(availablePdbIds[0]);
        } else if (hasSmiles) {
            setSelectedType("smiles");
            setSelectedId(availableSmiles[0]);
        } else if (hasInchiKeys) {
            setSelectedType("inchi");
            setSelectedId(availableInchiKeys[0]);
        } else {
            setSelectedId(null);
        }
    }, [availablePdbIds, availableSmiles, availableInchiKeys, hasPdbIds, hasSmiles, hasInchiKeys]);

    useEffect(() => {
        let cancelled = false;
        setStatus("loading");
        setErrorMessage("");

        const initializeViewer = ($3Dmol) => {
            if (viewerRef.current && !viewerInstance.current) {
                viewerInstance.current = $3Dmol.createViewer(viewerRef.current, {
                    backgroundColor: "white",
                });
            }
            return viewerInstance.current;
        };

        // Delay viewer initialization slightly to ensure component mount
        const timer = setTimeout(() => {
            const loadStructure = async () => {
                // 3Dmol is ~750 KB; it only loads the first time a structure
                // is actually shown, not with the species modals that might.
                let $3Dmol;
                try {
                    $3Dmol = await import("3dmol");
                } catch (error) {
                    console.error("Error loading the 3D viewer:", error);
                    if (!cancelled) {
                        setStatus("error");
                        setErrorMessage("Could not load the 3D viewer.");
                    }
                    return;
                }
                if (cancelled) return;

                // The container div unmounts (see JSX below) whenever status is
                // "error"/"empty", so the viewer instance bound to it must be
                // retired at the same time rather than left dangling until
                // this effect's next run.
                const retireViewer = () => {
                    if (viewerInstance.current) {
                        viewerInstance.current.clear();
                        viewerInstance.current = null;
                    }
                };

                let viewer;
                try {
                    viewer = initializeViewer($3Dmol);
                } catch (error) {
                    console.error("Error initializing WebGL viewer:", error);
                    retireViewer();
                    if (!cancelled) {
                        setStatus("error");
                        setErrorMessage("Could not initialize the 3D viewer (WebGL unavailable).");
                    }
                    return;
                }
                if (!viewer) return;
                viewer.clear();

                try {
                    if (selectedType === "pdb" && selectedId) {
                        // Load PDB structure
                        $3Dmol.download(`pdb:${selectedId}`, viewer, {}, () => {
                            if (cancelled) return;
                            viewer.setStyle({}, { cartoon: { color: "spectrum" } });
                            viewer.zoomTo();
                            viewer.render();
                            setStatus("ready");
                        });
                    } else if (selectedType === "smiles" && selectedId) {
                        // Fetch a real 3D conformer generated from the SMILES
                        // (record_type=3d — the default record is a flat 2D
                        // depiction with every z coordinate at 0).
                        const response = await fetch(
                            `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/smiles/${encodeURIComponent(selectedId)}/SDF?record_type=3d`,
                        );
                        if (!response.ok) throw new Error("Failed to fetch a 3D structure for this SMILES.");
                        const sdfData = await response.text();
                        if (cancelled) return;
                        viewer.addModel(sdfData, "sdf");
                        viewer.setStyle({}, { stick: {} });
                        viewer.zoomTo();
                        viewer.render();
                        setStatus("ready");
                    } else if (selectedType === "inchi" && selectedId) {
                        // Fetch and display structure based on InChI (same
                        // record_type=3d caveat as the SMILES path above).
                        const response = await fetch(
                            `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/inchikey/${selectedId}/SDF?record_type=3d`,
                        );
                        if (!response.ok) throw new Error("Failed to fetch a 3D structure for this InChI.");
                        const sdfData = await response.text();
                        if (cancelled) return;
                        viewer.addModel(sdfData, "sdf");
                        viewer.setStyle({}, { stick: {} });
                        viewer.zoomTo();
                        viewer.render();
                        setStatus("ready");
                    } else if (!cancelled) {
                        retireViewer();
                        setStatus("empty");
                    }
                } catch (error) {
                    console.error(error);
                    if (!cancelled) {
                        retireViewer();
                        setStatus("error");
                        setErrorMessage(
                            error instanceof Error ? error.message : "3D model not available.",
                        );
                    }
                }
            };

            loadStructure();
        }, 100); // 100ms delay to ensure component readiness

        return () => {
            cancelled = true;
            clearTimeout(timer);
            // Cleanup viewer and WebGL context
            if (viewerInstance.current) {
                viewerInstance.current.clear();
                viewerInstance.current = null;
            }
        };
    }, [selectedId, selectedType]);

    // Inside a form, Select can report "" while its options are being replaced.
    const handleTypeChange = (newType) => {
        if (!newType) return;
        setSelectedType(newType);
        // Set the first available ID for the new type
        if (newType === "pdb" && availablePdbIds.length > 0) {
            setSelectedId(availablePdbIds[0]);
        } else if (newType === "smiles" && availableSmiles.length > 0) {
            setSelectedId(availableSmiles[0]);
        } else if (newType === "inchi" && availableInchiKeys.length > 0) {
            setSelectedId(availableInchiKeys[0]);
        }
    };

    const handleIdChange = (id) => {
        if (id) setSelectedId(id);
    };

    const currentOptions =
        selectedType === "pdb"
            ? availablePdbIds
            : selectedType === "smiles"
              ? availableSmiles
              : availableInchiKeys;
    const availableTypeCount = [hasPdbIds, hasSmiles, hasInchiKeys].filter(Boolean).length;
    const showTypeSelector = availableTypeCount > 1;
    const showIdSelector = currentOptions.length > 1;
    const showControls = showTypeSelector || showIdSelector;

    return (
        <div className="flex flex-col gap-2">
            {showControls && (
                <div className="flex flex-wrap gap-2 items-center">
                    {showTypeSelector && (
                        <Select value={selectedType ?? ""} onValueChange={handleTypeChange}>
                            <SelectTrigger size="sm" aria-label="Structure source">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {hasPdbIds && <SelectItem value="pdb">PDB</SelectItem>}
                                {hasSmiles && <SelectItem value="smiles">SMILES</SelectItem>}
                                {hasInchiKeys && <SelectItem value="inchi">InChI Key</SelectItem>}
                            </SelectContent>
                        </Select>
                    )}
                    {showIdSelector && (
                        <Select value={selectedId || ""} onValueChange={handleIdChange}>
                            <SelectTrigger size="sm" aria-label="Structure" className="min-w-0 flex-1">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {currentOptions.map((id) => (
                                    <SelectItem key={id} value={id}>
                                        {id}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    )}
                </div>
            )}

            {status === "error" && (
                <Alert variant="destructive">
                    <AlertCircle />
                    <AlertTitle>3D model not available</AlertTitle>
                    <AlertDescription>{errorMessage}</AlertDescription>
                </Alert>
            )}
            {status === "empty" && (
                <Alert>
                    <AlertCircle />
                    <AlertTitle>No molecular data available</AlertTitle>
                    <AlertDescription>
                        This result has no PDB, SMILES, or InChI to render.
                    </AlertDescription>
                </Alert>
            )}

            {status !== "error" && status !== "empty" && (
                <div className="relative" style={{ width: "100%", height: `${VIEWER_HEIGHT}px` }}>
                    {/* 3Dmol owns this container's DOM directly (injects its own
                        canvas/labels) — it must never have React-rendered
                        children, or the two would fight over the same node. */}
                    <div
                        ref={viewerRef}
                        style={{ width: "100%", height: "100%", position: "relative", overflow: "hidden" }}
                        className="border border-border rounded-lg"
                    />
                    {status === "loading" && (
                        <div className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 rounded-lg bg-background/60 text-sm text-muted-foreground">
                            <Spinner className="h-4 w-4" /> Loading 3D structure...
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default MolViewer;
