// src/types/enzymeml-v2-types.ts
// Raw V2 document shape and V2-specific entity types for EnzymeML v2 (array-based format).
// Based on the GraphQL schema at ui/src/specs/enzymeml-v2.graphql and
// the JSON Schema at ui/src/specs/enzymeml-v2.json.

import type { UnitDefinition } from "./enzymeml";
import type { StrendaDocumentProvenance, StrendaSpeciesProvenance } from "./strenda";

// ── Enum union types (from GraphQL schema) ──

export type ModifierRole =
    | "ACTIVATOR"
    | "ADDITIVE"
    | "BIOCATALYST"
    | "BUFFER"
    | "CATALYST"
    | "INHIBITOR"
    | "SOLVENT";

export type EquationType =
    | "assignment"
    | "initialAssignment"
    | "ode"
    | "rateLaw";

export type DataType =
    | "absorbance"
    | "amount"
    | "concentration"
    | "conversion"
    | "fluorescence"
    | "peakarea"
    | "transmittance"
    | "turnover"
    | "yield";

export type UnitType =
    | "ampere" | "avogadro" | "becquerel" | "candela" | "celsius"
    | "coulomb" | "dimensionless" | "farad" | "gram" | "gray"
    | "henry" | "hertz" | "item" | "joule" | "katal" | "kelvin"
    | "kilogram" | "litre" | "lumen" | "lux" | "metre" | "mole"
    | "newton" | "ohm" | "pascal" | "radian" | "second" | "siemens"
    | "sievert" | "steradian" | "tesla" | "volt" | "watt" | "weber";

// ── V2-specific top-level entity types ──

export type Variable = {
    id: string;
    name: string;
    symbol: string;
};

export type Equation = {
    species_id: string;
    equation: string;
    equation_type: EquationType;
    variables?: Variable[];
};

export type Parameter = {
    id: string;
    name: string;
    symbol: string;
    value?: number | null;
    unit?: UnitDefinition | null;
    initial_value?: number | null;
    upper_bound?: number | null;
    lower_bound?: number | null;
    stderr?: number | null;
    constant?: boolean;
    /**
     * Estimate this parameter in a kinetic fit. Only an explicit `false` holds
     * it at `value`; absent or null means fit (PyEnzyme's default is true).
     */
    fit?: boolean | null;
};

// ── V2 raw document component types ──

export type V2Creator = {
    given_name: string;
    family_name: string;
    mail: string;
};

export type V2Vessel = {
    id: string;
    name: string;
    volume: number;
    unit: UnitDefinition;
    constant: boolean;
};

export type V2Protein = {
    id: string;
    name: string;
    constant: boolean;
    sequence?: string;
    vessel_id?: string;
    ecnumber?: string;
    organism?: string;
    organism_tax_id?: string;
    references?: string[];
    /** LabNexus extension, not EnzymeML; never exported. */
    strenda?: StrendaSpeciesProvenance;
};

export type V2SmallMolecule = {
    id: string;
    name: string;
    constant: boolean;
    vessel_id?: string;
    canonical_smiles?: string;
    inchi?: string;
    inchikey?: string;
    synonymous_names?: string[];
    references?: string[];
    /** LabNexus extension, not EnzymeML; never exported. */
    strenda?: StrendaSpeciesProvenance;
};

export type V2Complex = {
    id: string;
    name: string;
    constant: boolean;
    vessel_id?: string;
    participants?: string[];
};

export type V2ReactionElement = {
    species_id: string;
    stoichiometry: number;
};

export type V2ModifierElement = {
    species_id: string;
    role: ModifierRole;
};

export type V2Reaction = {
    id: string;
    name: string;
    reversible: boolean;
    kinetic_law?: Equation;
    reactants?: V2ReactionElement[];
    products?: V2ReactionElement[];
    modifiers?: V2ModifierElement[];
};

export type V2MeasurementData = {
    species_id: string;
    initial?: number;
    prepared?: number;
    data?: number[];
    time?: number[];
    data_type?: DataType;
    data_unit?: UnitDefinition;
    time_unit?: UnitDefinition;
    is_simulated?: boolean;
};

export type V2Measurement = {
    id: string;
    name: string;
    ph?: number;
    temperature?: number;
    temperature_unit?: UnitDefinition;
    group_id?: string;
    species_data?: V2MeasurementData[];
};

// ── V2 root document (array-based, as received from JSON / API) ──

export type EnzymeMLV2Document = {
    name: string;
    version: string;
    description?: string;
    created?: string;
    modified?: string;
    references?: string[];
    creators: V2Creator[];
    vessels: V2Vessel[];
    proteins?: V2Protein[];
    small_molecules?: V2SmallMolecule[];
    complexes?: V2Complex[];
    reactions?: V2Reaction[];
    measurements?: V2Measurement[];
    equations?: Equation[];
    parameters?: Parameter[];
    /** LabNexus extension, not EnzymeML; never exported. */
    strenda?: StrendaDocumentProvenance;
};
