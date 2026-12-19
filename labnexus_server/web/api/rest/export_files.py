"""Supporting data files for EnzymeML exports.

An EnzymeML export is a COMBINE archive, so the raw plate-reader files a
document was built from belong *inside* it, not just as links. This module
gathers those files — every spectrometer file linked to the document plus any
``./files/*`` members carried by the originally uploaded archive — and writes
them into the exported archive:

* **v1 (PyEnzyme 1.x)** — registered in the document's ``file_dict`` so the
  writer stores them under ``./files/<name>`` with a manifest entry, exactly as
  ``EnzymeMLDocument.addFile`` would; a re-import restores them to ``file_dict``.
* **v2 (PyEnzyme 2.x)** — added as ``./files/<name>`` manifest entries next to
  the SBML master and the time-course TSV. PyEnzyme 2.x has no notion of
  attached files, and its SBML serialiser drops the document's ``references``
  entirely, so the archive would not say which files it carries. Each bundled
  file is therefore named in ``model.xml`` as a URL: a MIRIAM
  ``bqmodel:isDerivedFrom`` annotation on the model pointing at
  ``./files/<name>`` (relative to ``model.xml``, so it resolves inside the
  archive). The document's own ``references`` ride along as
  ``bqmodel:isDescribedBy``.
"""

from __future__ import annotations

import io
import posixpath
import tempfile
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any
from urllib.parse import quote
from uuid import UUID

import libsbml
from loguru import logger
from pymetadata.omex import PURL_PREFIX, EntryFormat, ManifestEntry, Omex

if TYPE_CHECKING:  # pragma: no cover
    import pandas as pd

    from labnexus_server.db.dao.experiments_dao import DataStoreDAO


@dataclass(frozen=True)
class DataFile:
    """One supporting file to bundle: its archive name, bytes and provenance."""

    name: str
    content: bytes
    description: str


_MEDIA_TYPES: dict[str, str] = {
    ".csv": EntryFormat.CSV,
    ".tsv": EntryFormat.TSV,
    ".txt": EntryFormat.PLAIN,
    ".xls": EntryFormat.XLS,
    ".xlsx": PURL_PREFIX
    + "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".xml": EntryFormat.XML,
    ".json": PURL_PREFIX + "application/json",
    ".zip": EntryFormat.ZIP,
}


def media_type_for(name: str) -> str:
    """COMBINE manifest format URI for a file name (falls back to octet-stream)."""
    return _MEDIA_TYPES.get(
        Path(name).suffix.lower(), PURL_PREFIX + "application/octet-stream"
    )


def unique_names(files: list[DataFile]) -> list[DataFile]:
    """Disambiguate clashing archive names (``a.xlsx`` → ``a (2).xlsx``)."""
    seen: dict[str, int] = {}
    out: list[DataFile] = []
    for f in files:
        base = Path(f.name).name or "data"
        n = seen.get(base, 0) + 1
        seen[base] = n
        if n == 1:
            out.append(DataFile(base, f.content, f.description))
        else:
            stem, suffix = Path(base).stem, Path(base).suffix
            out.append(DataFile(f"{stem} ({n}){suffix}", f.content, f.description))
    return out


def files_from_uploaded_archive(archive: bytes | None) -> list[DataFile]:
    """``./files/*`` members of an uploaded OMEX, so a round trip keeps them."""
    if not archive or not archive.startswith(b"PK"):
        return []
    out: list[DataFile] = []
    try:
        with zipfile.ZipFile(io.BytesIO(archive)) as zf:
            for member in zf.namelist():
                norm = posixpath.normpath(member.lstrip("./"))
                if not norm.startswith("files/") or member.endswith("/"):
                    continue
                out.append(
                    DataFile(
                        name=posixpath.basename(norm),
                        content=zf.read(member),
                        description="Carried over from the uploaded archive",
                    )
                )
    except zipfile.BadZipFile:
        logger.warning("Uploaded archive is not a readable zip; skipping its files")
    return out


async def collect_linked_data_files(
    datastore_dao: DataStoreDAO, omex_id: UUID
) -> list[DataFile]:
    """Raw bytes of every plate-reader file linked to ``omex_id``, once each."""
    links = await datastore_dao.get_spectrometer_links_for_omex(omex_id)
    out: list[DataFile] = []
    seen: set[UUID] = set()
    for link in links:
        spec_id = link.spectrometer_file_id
        if spec_id in seen:
            continue
        seen.add(spec_id)
        row = await datastore_dao.get_file_by_id(spec_id)
        if row is None or not row.file_content:
            logger.warning(
                "Linked data file {} has no stored content; skipped", spec_id
            )
            continue
        model = f" ({row.spec_type})" if getattr(row, "spec_type", None) else ""
        kind = (
            "Protocol" if row.spec_type == "Opentrons Protocol" else "Plate-reader data"
        )
        out.append(
            DataFile(
                name=row.file_name,
                content=bytes(row.file_content),
                description=f"{kind} file{model}, LabNexus file {spec_id}",
            )
        )
    return out


def attach_files_to_v1_document(enzmldoc: Any, files: list[DataFile]) -> list[str]:
    """Register files in a PyEnzyme 1.x document's ``file_dict``.

    ``EnzymeMLDocument.addFile`` wants a file handle with a ``name``; an
    in-memory ``BytesIO`` with ``name`` set satisfies the writer, which reads
    the handle and stores it under ``./files/<name>`` with a manifest entry.
    Returns the generated file ids.
    """
    ids: list[str] = []
    for f in unique_names(files):
        handle = io.BytesIO(f.content)
        handle.name = f.name  # type: ignore[attr-defined]
        ids.append(enzmldoc.addFile(file_handle=handle, description=f.description))
    return ids


def data_file_uri(name: str) -> str:
    """URL of a bundled file, relative to ``./model.xml`` at the archive root."""
    return f"./files/{quote(name)}"


_MODEL_METAID = "enzymeml_model"


def annotate_sbml_references(
    sbml_doc: str,
    file_names: list[str],
    references: list[str] | None = None,
) -> str:
    """Name bundled files (and document references) on the SBML model as URLs.

    Adds MIRIAM model-qualifier CVTerms: ``bqmodel:isDerivedFrom`` →
    :func:`data_file_uri` for every bundled file, ``bqmodel:isDescribedBy`` for
    every document reference. libsbml merges the RDF block into the model's
    existing ``<annotation>``, beside PyEnzyme's own ``enzymeml:data`` element,
    which its reader still finds. Returns ``sbml_doc`` unchanged when there is
    nothing to add or the SBML cannot be parsed.
    """
    refs = [r for r in dict.fromkeys(references or []) if r]
    if not file_names and not refs:
        return sbml_doc
    sbml = libsbml.readSBMLFromString(sbml_doc)
    model = sbml.getModel() if sbml is not None else None
    if model is None:
        logger.warning("v2 export: SBML has no model; data-file URLs not annotated")
        return sbml_doc
    if not model.isSetMetaId():  # CVTerms need an rdf:about target
        model.setMetaId(_MODEL_METAID)

    def _add(qualifier: int, uri: str) -> None:
        term = libsbml.CVTerm(libsbml.MODEL_QUALIFIER)
        term.setModelQualifierType(qualifier)
        term.addResource(uri)
        if model.addCVTerm(term) != libsbml.LIBSBML_OPERATION_SUCCESS:
            logger.warning("v2 export: could not annotate model with {}", uri)

    for name in file_names:
        _add(libsbml.BQM_IS_DERIVED_FROM, data_file_uri(name))
    for ref in refs:
        _add(libsbml.BQM_IS_DESCRIBED_BY, ref)
    return libsbml.writeSBMLToString(sbml)


def write_v2_omex(
    sbml_doc: str,
    data: pd.DataFrame | None,
    out: Path,
    files: list[DataFile] | None = None,
    references: list[str] | None = None,
) -> None:
    """``pyenzyme.sbml.create_sbml_omex`` plus ``./files/*`` members.

    Kept structurally identical to PyEnzyme's writer (SBML master at
    ``./model.xml``, time-course data at ``./data.tsv``) so readers that expect
    its layout, including PyEnzyme's own ``read_sbml_omex``, are unaffected.
    Bundled files are named in ``model.xml`` by URL, together with the
    document's ``references`` (see :func:`annotate_sbml_references`).
    """
    bundled = unique_names(files or [])
    sbml_doc = annotate_sbml_references(sbml_doc, [f.name for f in bundled], references)
    with tempfile.TemporaryDirectory() as temp_dir:
        omex = Omex()

        sbml_path = Path(temp_dir) / "model.xml"
        sbml_path.write_text(sbml_doc)
        omex.add_entry(
            entry_path=sbml_path,
            entry=ManifestEntry(
                location="./model.xml", format=EntryFormat.SBML, master=True
            ),
        )

        if data is not None:
            data_path = Path(temp_dir) / "data.tsv"
            data.to_csv(data_path, sep="\t", index=False)
            omex.add_entry(
                entry_path=data_path,
                entry=ManifestEntry(location="./data.tsv", format=EntryFormat.TSV),
            )

        files_dir = Path(temp_dir) / "files"
        files_dir.mkdir()
        for f in bundled:
            path = files_dir / f.name
            path.write_bytes(f.content)
            omex.add_entry(
                entry_path=path,
                entry=ManifestEntry(
                    location=f"./files/{f.name}", format=media_type_for(f.name)
                ),
            )

        omex.to_omex(out)
