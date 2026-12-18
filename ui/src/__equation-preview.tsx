// TEMPORARY visual harness for EditEquationModal — deleted after the check.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";

import EditEquationModal from "@/components/modals/EditEquationModal";
import { ThemeProvider } from "@/components/theme-provider";
import type { Equation } from "@/types/enzymeml";

const params = new URLSearchParams(window.location.search);
localStorage.setItem("labnexus-theme", params.get("theme") ?? "light");

const allSpecies = {
    s1: { id: "s1", name: "Substrate", constant: false, vessel_id: "v0" },
    e1: { id: "e1", name: "Enzyme", constant: false, vessel_id: "v0" },
    p1: { id: "p1", name: "Product", constant: false, vessel_id: "v0" },
} as never;
const allParameters = {
    kcat: { id: "kcat", name: "Turnover number", symbol: "kcat", constant: true },
} as never;

const equation: Equation = {
    species_id: "s1",
    equation: "kcat * e1 * s1 / (Km + s1)",
    equation_type: "rateLaw",
    variables: [{ id: "Km", name: "Michaelis constant", symbol: "Km" }],
} as Equation;

function Preview() {
    const [open, setOpen] = useState(true);
    return (
        <div className="p-4">
            <button type="button" onClick={() => setOpen(true)}>open</button>
            <EditEquationModal
                isOpen={open}
                modalid="edit-equation-modal"
                equationData={equation}
                allSpecies={allSpecies}
                allParameters={allParameters}
                onEditEquation={(eq) => console.info("saved", eq)}
                onCreateParameters={(p) => console.info("params", p)}
                closeModal={() => setOpen(false)}
                sourceVersion="v2"
            />
        </div>
    );
}

createRoot(document.getElementById("root")!).render(
    <StrictMode>
        <ThemeProvider>
            <Preview />
        </ThemeProvider>
    </StrictMode>,
);
