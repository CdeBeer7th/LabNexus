# %%


import json

from pyenzyme import v1 as pe1

# %%
paths = "./My_Experiment.omex"
jsonpath = "./My_Experiment.json"

# path = pathlib.Path("files/omex/Model_4.omex")

# %%
file_text = open(jsonpath, "r").read()
# print(file_text)

# %%
sbml_read1json = pe1.EnzymeMLDocument.fromJSON(file_text)
# Ensure content is the same
# sbml_read1json.toFile("./v1/", name="My_Experiment")


# %%
sbml_read1 = pe1.EnzymeMLDocument.fromFile(paths)

# %%
# use v2 for omex
# sbml_read2 = pe.from_sbml(paths)

# %%
# Check if content is the same

print(sbml_read1.level)
print(sbml_read1.version)

# %%
for key in sbml_read1.__dict__:
    if sbml_read1.__dict__[key] != sbml_read1json.__dict__[key]:
        print(f"{key} differs")
        if key == "log":
            # _io.StringIO seek to the beginning before comparison
            sbml_read1.log.seek(0)
            sbml_read1json.log.seek(0)
            print(f"log in sbml_read1: {sbml_read1.log.read()}")
            print(f"log in sbml_read1json: {sbml_read1json.log.read()}")
            continue
        print(f"{key} in sbml_read1: {sbml_read1.__dict__[key]}")
        print(f"{key} in sbml_read1json: {sbml_read1json.__dict__[key]}")
        print()

# for key1 in sbml_read1.__dict__:
#     print(f"{key1}")

# for key1 in sbml_read1json.__dict__:
#     print(f"{key1}")
