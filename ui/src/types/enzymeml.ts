// src/types/enzymeml.ts
// Internal EnzymeML data model (dict-based, v2 semantics) plus shared types.
// Both v1 and v2 data are converted to this format at load boundaries by the
// adapter layer. Saves always produce v2 output.
//
// V1 raw types:  see enzymeml-v1-types.ts
// V2 raw types:  see enzymeml-v2-types.ts

import type { StrendaDocumentProvenance, StrendaSpeciesProvenance } from "./strenda";

export type EnzymeMLVersion = "v1" | "v2";

// ── Modal system ──

export type ModalName =
    | "editReaction"
    | "editComplex"
    | "protein"
    | "reactant"
    | "addSpecies"
    | "addVessel"
    | "smallMolecule"
    | "creators"
    | "plate"
    | "spectrometerLink"
    | "spectrometerLinksForDoc"
    | "file"
    | "reset"
    | "warning"
    | "deleteSpecies"
    | "deleteMeasurement"
    | "addMeasurement"
    | "editEquation"
    | "editParameter"
    | "deleteEquation"
    | "deleteParameter"
    | "documentHistory"
    | "editDocument"
    | "kineticFit"
    | "plateToEnzymeML"
    | "opentronsProtocol"
    | null;

// Species kind for the "add existing species" flow (use-species-handlers.ts,
// AddExistingSpeciesModal.tsx) — a single source of truth instead of two
// identical local type aliases.
export type SpeciesType = "protein" | "reactant" | "small_molecule" | "complex";

// ── Shared unit types (used by both V1 internal and V2 raw) ──

export type BaseUnit = {
    kind: string;
    exponent: number;
    multiplier?: number;
    scale?: number;
};

export type UnitDefinition = {
    id?: string;
    name?: string;
    base_units?: BaseUnit[];
};

// ── Core entities (internal dict-based format, v2 semantics) ──

export type Author = {
    id: string;
    anonymity?: boolean;
    given_name: string;
    family_name: string;
    mail: string;
    uri?: string[];
};

export type Vessel = {
    id: string;
    name: string;
    volume: number;
    unit: string;
    /** v2 lossless unit representation; when present the adapter prefers this over `unit`. */
    unit_def?: UnitDefinition;
    constant?: boolean;
    uri?: string | null;
    meta_id?: string;
    creator_id?: string | null;
};

export type AbstractSpecies = {
    id: string;
    name: string;
    meta_id?: string;
    vessel_id?: string;
    init_conc?: number | null;
    constant?: boolean;
    boundary?: boolean;
    unit?: string;
    ontology?: string;
    uri?: string | null;
    creator_id?: string | null;
    molecular_mass?: number | null;
    reaction_role?: string;
    /** LabNexus extension, not EnzymeML; never exported. */
    strenda?: StrendaSpeciesProvenance;
};

export type Protein = AbstractSpecies & {
    sequence?: string;
    ecnumber?: string;
    organism?: string;
    organism_tax_id?: string;
    uniprotid?: string;
    references?: string[];
    lightPathLength?: number | null;
    extinctionCoefficient?: number | null;
};

export type Reactant = AbstractSpecies & {
    smiles?: string;
    inchi?: string;
    chebi_id?: string;
    lightPathLength?: number | null;
    extinctionCoefficient?: number | null;
};

export type SmallMolecule = {
    id: string;
    name: string;
    constant?: boolean;
    canonical_smiles?: string;
    inchi?: string;
    inchikey?: string;
    synonymous_names?: string[];
    references?: string[];
    vessel_id?: string;
};

export type Complex = {
    id: string;
    name: string;
    vessel_id?: string;
    init_conc?: number;
    constant?: boolean;
    boundary?: boolean;
    unit?: string;
    ontology?: string;
    uri?: string | null;
    creator_id?: string | null;
    participants: string[];
};

export type ReactionElement = {
    species_id: string;
    stoichiometry?: number;
    constant?: boolean;
    ontology?: string;
    role?: string; // v2 modifier role
};

export type KineticParameter = {
    name: string;
    value?: number | null;
    unit?: string;
    initial_value?: number | null;
    upper?: number | null;
    lower?: number | null;
    is_global?: boolean;
    stdev?: number | null;
    constant?: boolean;
    ontology?: string | null;
};

export type KineticModel = {
    name: string;
    equation: string;
    parameters: KineticParameter[];
    ontology?: string;
    /** v2 only: equation type on the reaction's kinetic_law Equation. */
    equation_type?: "assignment" | "initialAssignment" | "ode" | "rateLaw";
    /** v2 only: variables referenced in the kinetic_law Equation. */
    variables?: Variable[];
};

export type Reaction = {
    id: string;
    name: string;
    reversible?: boolean;
    temperature?: number | string;
    temperature_unit?: string;
    ph?: number | string;
    ontology?: string;
    meta_id?: string;
    uri?: string;
    creator_id?: string;
    model?: KineticModel | null;
    educts: ReactionElement[];
    products: ReactionElement[];
    modifiers: ReactionElement[];
};

export type Replicate = {
    id: string;
    species_id?: string;
    measurement_id?: string;
    data_type?: string;
    data_unit?: string;
    time_unit?: string;
    time: number[];
    data: number[];
    is_calculated?: boolean;
    uri?: string;
    creator_id?: string;
    /** v2 lossless unit representations. */
    data_unit_def?: UnitDefinition;
    time_unit_def?: UnitDefinition;
};

export type MeasurementSpeciesData = {
    init_conc?: number | null;
    measurement_id?: string;
    protein_id?: string;
    reactant_id?: string;
    species_id?: string;
    replicates: Replicate[];
    unit?: string;
    /** v2 lossless unit representation. */
    unit_def?: UnitDefinition;
    /** v2: amount prepared before the measurement started. */
    prepared?: number;
    lightPathLength?: number | null;
    extinctionCoefficient?: number | null;
};

export type SpeciesDict = {
    proteins: Record<string, MeasurementSpeciesData>;
    reactants: Record<string, MeasurementSpeciesData>;
};

export type Measurement = {
    id: string;
    name: string;
    temperature?: number | null;
    temperature_unit?: string | null;
    /** v2 lossless unit representation of temperature_unit. */
    temperature_unit_def?: UnitDefinition;
    ph?: number | null;
    global_time: number[];
    global_time_unit?: string | null;
    species_dict: SpeciesDict;
    uri?: string | null;
    creator_id?: string | null;
    group_id?: string; // v2
};

// ── V2-specific top-level entity types (also used internally) ──
// Re-exported from enzymeml-v2-types for convenience.

import type { Equation, Parameter, Variable } from "./enzymeml-v2-types";

export type { Variable, Equation, Parameter, EquationType, DataType, ModifierRole, UnitType } from "./enzymeml-v2-types";
export type { V2Creator, V2Vessel, V2Protein, V2SmallMolecule, V2Complex, V2ReactionElement, V2ModifierElement, V2Reaction, V2MeasurementData, V2Measurement, EnzymeMLV2Document } from "./enzymeml-v2-types";
export type { EnzymeMLV1RawDocument } from "./enzymeml-v1-types";
export { V1_COLLECTION_KEYS, validateEnzymeMLV1 } from "./enzymeml-v1-types";

// ── Root document (internal format) ──

export type EnzymeMLDocument = {
    // Core data (dict-based)
    vessels: Record<string, Vessel>;
    measurements: Record<string, Measurement>;
    proteins: Record<string, Protein>;
    reactants: Record<string, Reactant>;
    author?: Record<string, Author>;
    creators?: Record<string, Author>;
    complexes: Record<string, Complex>;
    reactions: Record<string, Reaction>;
    small_molecules?: Record<string, SmallMolecule>;

    // Document metadata
    name?: string;
    description?: string;
    pubmedid?: string;
    url?: string;
    doi?: string;
    created?: string;
    modified?: string;
    references?: string[];
    /** LabNexus extension, not EnzymeML; never exported. */
    strenda?: StrendaDocumentProvenance;

    // V2-specific top-level entities (dict-keyed for uniformity with other collections)
    // equations keyed by species_id; parameters keyed by id
    equations?: Record<string, Equation>;
    parameters?: Record<string, Parameter>;

    // Version tracking (set by adapter)
    version?: string;
    _enzymemlVersion?: EnzymeMLVersion;

    // File-related (transient state)
    currentWorkingFile?: string;
    readings?: any[];
    time?: any[];
    t_indexed?: Record<string, any>;
    r_indexed?: Record<string, any>;

    // Allow additional properties for flexibility
    [key: string]: any;
};
