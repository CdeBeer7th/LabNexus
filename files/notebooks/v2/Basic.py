# %% [markdown]
# # Basic PyEnzyme usage
#
# <a target="_blank" href="https://colab.research.google.com/github/EnzymeML/PyEnzyme/blob/main/examples/Basic.ipynb">
#   <img src="https://colab.research.google.com/assets/colab-badge.svg" alt="Open In Colab"/>
# </a>
#
# This notebook demonstrates the basic usage of PyEnzyme:
#
# * Creating an EnzymeML document from scratch
# * Enriching metadata through composition and fetchers
# * Adding kinetic models and measurements
# * Converting to SBML and PeTab

# %%
# %pip install pyenzyme

# %%
import pyenzyme as pe
import rich  # Used for pretty printing
import matplotlib

matplotlib.use("svg")

# %% [markdown]
# ## Example: Ethanol degradation
#
# In this example, we want to model the degradation of ethanol based on the Rhea DB entry ([RHEA:25290](https://www.rhea-db.org/rhea/25290)) and the UniProt entry ([P07327](https://www.uniprot.org/uniprotkb/P07327/entry)). Furthermore, we want to add an example measurement.
#
# $$\text{Ethanol} + \text{NAD}^+ \leftrightarrow \text{Acetaldehyde} + \text{NADH} + \text{H}^+$$
#
#
# **How to do it the EnzymeML way?**
#
# In its most basic form, we can create a fresh EnzymeML document and manually add the information from the Rhea DB entry and the UniProt entry, using a browser. However, this is tedious and potentially error prone, and thus we can utilize the built-in fetchers to do the work for us.
#
# **Sketching our workflow**
#
# 1. Initialize an empty EnzymeML document
# 2. Fetch the information from the Rhea DB entry and the UniProt entry
# 3. Add the information to the EnzymeML document
# 4. Add an example measurement
# 5. Convert the EnzymeML document to SBML and PeTab

# %%
# Step 1: Initialize an empty EnzymeML document
enzmldoc = pe.EnzymeMLDocument(name="Ethanol degradation")

# %%
# For good practice, we add a vessel to the document
vessel = enzmldoc.add_to_vessels(
    id="v1",
    name="Eppendorf tube",
    volume=10,
    unit="ml",
)

# Lets check the content of the vessel!
rich.print(vessel)

# %% [markdown]
# ## Unit handling
#
# You may notice, that the unit of the vessel looks much different than what we have passed. This is because PyEnzyme decomposes the unit into its components utilizing [py-mdmodels](https://github.com/py-mdmodels/py-mdmodels) and [astro-units](https://github.com/astro-units/astro-units) and follows an SBML-like format.
#
# Handling it this way makes unit definitions far more rigorous and precise, while allowing you to simply pass the unit as a string. Any object you'll encounter in PyEnzyme that involves a unit will provide this mechanism. This includes non-trivial composite units like `1/s` or `1/s/mM`.
#
# If you prefer to compose units yourself, simply utilize the `UnitDefinition` and `BaseUnit` classes and pass the container to the corresponding `unit` attribute of the object. However, in most cases, the automatic decomposition is sufficient.
#
# Let's move on to the next step!

# %% [markdown]
# ## Fetching metadata from databases
#
# While we could manually add the information from the Rhea DB entry and the UniProt entry, we can also utilize the built-in fetchers to do the work for us. These fetchers are designed to consume a string identifier and return the corresponding EnzymeML objects, which we can then add to our document.
#
# This has several advantages over manual addition, including ease of use, consistency, and the ability to reuse the same fetchers for multiple documents. The fetcher will take care to extract all EnzymeML-relevant information from the database entry and add pre-populated objects for you.
#
# The following fetchers are available:
#
# - `fetch_rhea`: Fetch a reaction and its reactants and products from the [Rhea DB](https://www.rhea-db.org/)
# - `fetch_uniprot`: Fetch a protein from the [UniProt](https://www.uniprot.org/) database
# - `fetch_pdb`: Fetch a protein from the [PDB](https://www.rcsb.org/) database
# - `fetch_chebi`: Fetch a small molecule from the [ChEBI](https://www.ebi.ac.uk/chebi/) database
# - `fetch_pubchem`: Fetch a small molecule from the [PubChem](https://pubchem.ncbi.nlm.nih.gov/) database
#
# In the following, we will use the fetcher to add the information from the Rhea DB entry and the UniProt entry to our document.

# %%
# Step 2: Fetch all the information from the Rhea DB entry and the UniProt entry
reaction, molecules = pe.fetch_rhea("RHEA:25290", vessel_id=vessel.id)
protein = pe.fetch_uniprot("P07327", vessel_id=vessel.id)

# Add the information to the EnzymeML document
enzmldoc.reactions += [reaction]
enzmldoc.small_molecules += molecules
enzmldoc.proteins += [protein]

# %%
# Due to GitHub's rendering we need to disable the interactive summary
# but locally you can enable it by setting `interactive=True` to make
# use of the interactive widgets.
pe.summary(enzmldoc, interactive=False)

# %% [markdown]
# As an alternative to explicitly call each fetcher, you can make use of the `compose` function to which you can provide a list of IDs and the fetcher will be called for each ID. This will result in a complete EnzymeML document.
#
# ```python
# enzmldoc = pe.compose(
#     name="enzmldoc",
#     reactions=["RHEA:25290"],
#     proteins=["UNIPROT:P00533"],
# )
# ```

# %% [markdown]
# ### Filtering and extracting objects
#
# We have missed a crucial step the RHEA DB is missing, namely the protein we have just fetched from UniProt. In order to do this, we will use the `filter_xyz` method of the `EnzymeMLDocument` object. This filter function allows you to filter arrays of objects based on their attributes. Hence, we now want to extract the reaction, corresponding to the RHEA ID, and add the protein as a modifier to the reaction.

# %%
fetched_reaction = enzmldoc.filter_reactions(id="RHEA:25290")[0]
fetched_reaction.add_to_modifiers(
    species_id=protein.id, role=pe.ModifierRole.BIOCATALYST
)

# Should display the protein as a modifier to the reaction
rich.print(fetched_reaction.modifiers)

# %% [markdown]
# ## Adding a kinetic model
#
# Now that we have set up the reaction and all accompanying small molecules and proteins, we can now add a kinetic model to the reaction we have just created. PyEnzyme provides a convinient way to parse ASCII equations into an `Equation` object, which can then be added to the reaction. The function also takes care of adding free parameters to the EnzymeML document.

# %%
import pyenzyme.equations as peq

# Create the rate law equation
rate_law = peq.build_equation(
    "v_max * ethanol / (K_m + ethanol)",
    enzmldoc=enzmldoc,
    equation_type=pe.EquationType.RATE_LAW,
)

# Lets also add initial values and boundaries for
# subsequent modelling tasks
K_m = enzmldoc.filter_parameters(symbol="K_m")[0]
K_m.initial_value = 80.0
K_m.upper_bound = 200.0
K_m.lower_bound = 20.0

v_max = enzmldoc.filter_parameters(symbol="v_max")[0]
v_max.initial_value = 7.0
v_max.upper_bound = 20.0
v_max.lower_bound = 2.0

# Add the rate law to the reaction
reaction = enzmldoc.filter_reactions(id="RHEA:25290")[0]
reaction.kinetic_law = rate_law

# %%
# Due to GitHub's rendering we need to disable the interactive summary
# but locally you can enable it by setting `interactive=True` to make
# use of the interactive widgets.
pe.summary(enzmldoc, interactive=False)

# %% [markdown]
# ## Add the measurements to the EnzymeML document
#
# We now want to add measurements to the EnzymeML document. This can be done in multiple ways:
#
# - Directly add the measurements to the EnzymeML document via `enzmldoc.add_to_measurements` or using the `pe.Measurement` class.
# - Parse from a CSV file using `pe.from_csv`.
# - Parse from a pandas DataFrame using `pe.from_dataframe`.
#
# In the following example we will use the `pe.from_csv` function to parse the measurements from a CSV file. The CSV file `./data/alcohol_degradation.tsv` can be found in the `data` folder. Please note, that the TSV does not encode the time and data units, you must specify them manually. As with all other unit attributes, the unit can be passed as a string or as a `pe.UnitDefinition` object.
#
# The next cell also demonstrates how to visualize the data. Here, you have two options:
#
# - `pe.plot` to create a static plot of all measurements.
# - `pe.plot_interactive` to create an interactive Bokeh plot, where you can select individual measurements to be shown and zoom in and out of the data.

# %%
# Directly add the measurements to the EnzymeML document
enzmldoc.measurements += pe.from_csv(
    path="./data/alcohol_degradation.tsv",
    time_unit="min",
    data_unit="mmol/l",
)

# Lets visualize the data
pe.plot(enzmldoc, show=True)

# %% [markdown]
# ## Exporting the EnzymeML Document
#
# The EnzymeML document can be exported to various standardized formats, each serving different purposes in the computational biology ecosystem:
#
# - **JSON-LD**: A linked data format that preserves the semantic structure and metadata of the EnzymeML document, making it suitable for data exchange and storage
# - **SBML XML**: The Systems Biology Markup Language format, widely used for representing biochemical reaction networks and compatible with most modeling tools
# - **OMEX**: The Open Modeling EXchange format that bundles the SBML model with associated metadata and files into a single archive
# - **PEtab**: A standardized format for parameter estimation problems that includes the model, experimental data, and parameter bounds - ideal for model fitting workflows

# %%
# Serialize to JSON-LD
astr = pe.write_enzymeml(enzmldoc)
print(astr)

# %%
# Serialize to SBML XML string
sbmldoc, _ = pe.to_sbml(enzmldoc)
with open("./outputs/ethanol_degradation.xml", "w") as f:
    f.write(sbmldoc)

# Serialize to OMEX
pe.to_sbml(enzmldoc, path="./outputs/ethanol_degradation.omex")

# Serialize to peTab
# pe.to_petab(enzmldoc, path="./outputs/petab")
