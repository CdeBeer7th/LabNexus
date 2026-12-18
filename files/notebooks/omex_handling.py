# %%
# %pip install deprecation seaborn numexpr python-libcombine deepdiff rdflib

# %%
from __future__ import annotations

from io import BytesIO
from typing import BinaryIO, Optional, Type, TypeVar
from zipfile import ZipFile, BadZipFile

import json

try:
    import yaml  # type: ignore[import]
except ImportError:  # optional dependency
    yaml = None  # type: ignore[assignment]

from pydantic import BaseModel, ValidationError
import pathlib

ModelT = TypeVar("ModelT", bound=BaseModel)


# %%


class ArchiveValidationError(Exception):
    """Raised when the archive or its contents cannot be validated."""


def _to_bytes_io(data: bytes | BinaryIO) -> BytesIO:
    if isinstance(data, bytes):
        return BytesIO(data)
    # assume BinaryIO
    # rewind if possible
    try:
        data.seek(0)
    except Exception:
        pass
    return BytesIO(data.read())


# %%


path = pathlib.Path("files/omex/Model_4.omex")
# path = pathlib.Path("./enzmldoc.omex")


with open(path, "rb") as fh:
    buf = BytesIO(fh.read())


# %%
bytes_obj = _to_bytes_io(buf)
print(len(bytes_obj.getvalue()))
# %%


def _read_single_member(
    archive: ZipFile, member_name: Optional[str]
) -> tuple[str, bytes]:
    """Return (filename, content_bytes) from the archive."""
    names = [n for n in archive.namelist() if not n.endswith("/")]
    [print(n) for n in archive.namelist() if not n.endswith("/")]
    if not names:
        raise ArchiveValidationError("Archive is empty or contains only directories.")

    if member_name:
        if member_name not in names:
            raise ArchiveValidationError(
                f"Member '{member_name}' not found in archive."
            )
        name = member_name
    else:
        # default to first non-directory entry
        name = names[0]

    return name, archive.read(name)


# ##


# %%
name, content = _read_single_member(ZipFile(bytes_obj), "manifest.xml")
sbml, xml = _read_single_member(ZipFile(bytes_obj), "experiment.xml")

# ##
print(sbml)
print(len(xml))

# %%
import IPython

print(IPython.sys_info())


# %%


import xml.etree.ElementTree as et
from rdflib import Graph
import yaml


def _parse_payload(filename: str, payload: bytes):
    """Parse payload based on file extension (json/yaml/xml/rdp/log)."""
    lower = filename.lower()
    text = payload.decode("utf-8")

    if lower.endswith(".xml"):
        return {filename: et.fromstring(text)}

    if lower.endswith(".log"):
        return {"log": text}

    if lower.endswith(".json"):
        return json.loads(text)
    if lower.endswith((".yml", ".yaml")):
        return yaml.safe_load(text)

    if lower.endswith(".rdf"):
        g = Graph()
        g.parse(data=text, format="application/rdf+xml")
        triples = []
        for s, p, o in g:
            triples.append((str(s), str(p), str(o)))
            print(s, p, o)
            return {"rdf_triples": triples}


# %%
for filename, payload in [(name, content)]:
    parsed = _parse_payload(filename, payload)
    print(parsed)
manifest = parsed.get("manifest.xml")
print(manifest.get("version"))


# %%


def validate_model_from_archive(
    archive: bytes | BinaryIO,
    model_cls: Type[ModelT],
    *,
    member_name: Optional[str] = None,
) -> ModelT:
    """
    Validate and return a Pydantic model instance from an in-memory ZIP archive.

    Parameters
    ----------
    archive:
        The in-memory archive as `bytes` or a binary file-like object.
    model_cls:
        The Pydantic model class to validate against.
    member_name:
        Optional specific file name inside the archive to read. If omitted,
        the first non-directory entry is used.

    Returns
    -------
    ModelT
        The validated Pydantic model instance.

    Raises
    ------
    ArchiveValidationError
        If the archive is invalid, empty, or the content cannot be parsed.
    ValidationError
        If the parsed data does not conform to the Pydantic model.
    """
    buf = _to_bytes_io(archive)

    try:
        with ZipFile(buf, "r") as zf:
            filename, content = _read_single_member(zf, member_name)
    except BadZipFile as exc:
        raise ArchiveValidationError(f"Invalid ZIP archive: {exc}") from exc
    except OSError as exc:
        raise ArchiveValidationError(f"Error reading archive: {exc}") from exc

    data = _parse_payload(filename, content)

    # Let Pydantic handle validation errors
    try:
        return model_cls.model_validate(data)
    except ValidationError:
        # re-raise unchanged so callers can handle ValidationError normally
        raise


# %%
import pyenzyme as pe
import pyenzyme.v1 as pe1
# %%

# Create a simple EnzymeML document
enzmldoc = pe.EnzymeMLDocument(name="Test")

raw = pe.EnzymeMLDocument

vessel = enzmldoc.add_to_vessels(
    id="vessel_1",
    name="Vessel 1",
    volume=1.0,
    unit="l",  # Units are automatically converted to a UnitDefinition
)

# Add a protein from UniProt
protein = pe.fetch_uniprot("P07327", vessel_id=vessel.id)
enzmldoc.proteins.append(protein)

# Add a reaction from RHEA DB
reaction, participants = pe.fetch_rhea("RHEA:22864", vessel_id=vessel.id)
enzmldoc.small_molecules += participants
enzmldoc.reactions.append(reaction)

# Parse a tabular file to a measurement


# Serialize to EnzymeML
pe.write_enzymeml(enzmldoc, "enzmldoc.json")

# Deserialize from EnzymeML
enzmldoc = pe.read_enzymeml("enzmldoc.json")

# Convert to EnzymeML OMEX
pe.write_enzymeml(enzmldoc, "enzmldoc.omex")


# Convert to SBML
sbml_doc = pe.to_sbml(enzmldoc, "enzmldoc.xml")

# %%
# import pyenzyme as pe
# import pyenzyme.v1 as pe1
from pyenzyme import v1 as pe1


# %%
paths = "files/omex/Model_4.omex"
# path = pathlib.Path("files/omex/Model_4.omex")

# sbml_read = pe.read_enzymeml(paths)
sbml_read1 = pe1.EnzymeMLDocument.fromFile(paths)

# %%

print(sbml_read1)
