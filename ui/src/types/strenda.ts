// src/types/strenda.ts
// STRENDA provenance that EnzymeML (v1 and v2) has no field for.
//
// LabNexus stores these values (server: `strenda_*` columns) and carries them
// in the document JSON under the namespaced `strenda` key, on the document
// root and on each species. The key is a LabNexus extension, not EnzymeML: it
// is stripped before schema validation and from every export
// (`stripStrendaExtension` in utils/strenda.ts; server:
// `enzymeml_mapping.strip_strenda_extension`).

/** Document-level provenance: how the assay was run and analysed. */
export type StrendaDocumentProvenance = {
    assay_method?: string;
    analysis_method?: string;
    instrument_calibration?: string;
};

/** Species-level provenance. Gene names and preparation apply to proteins. */
export type StrendaSpeciesProvenance = {
    gene_names?: string[];
    preparation?: string;
    purity?: string;
};
