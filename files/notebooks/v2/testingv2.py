# %%
import pyenzyme as pe

# %%
outomex = "./outputs/ethanol_degradation.omex"
omexdoc = pe.read_enzymeml(outomex)
# %%
# v2
path2 = "./v2/ethanol_degradation.omex"
path2jsonld = "./v2/ethanol_degradation.jsonld"
path2_from_jsonld = "./v2/ethanol_degradation_from_jsonld.omex"

enzmldocjld = pe.read_enzymeml(path2jsonld)

sbml_string, rdf_data = pe.to_sbml(enzmldocjld, path=path2_from_jsonld, verbose=False)
