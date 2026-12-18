"""Explicit nulls are dropped from v2 exports before they reach a validator.

PyEnzyme serialises every unset optional as ``null``, but the cached schema in
``files/specs/enzymeml-v2.json`` -- the same one the frontend compiles into AJV
-- types optionals as bare scalars with no ``null`` alternative. An exported
document therefore came back from soft validation with hundreds of ``must be
string`` errors that said nothing about the document:
``files/notebooks/v2/data/abts_reaction.json`` carries 337 explicit nulls and
produced 460 such errors.

Omitting the key expresses exactly what ``null`` expressed, and satisfies both
validators. The risk in a recursive prune is collateral damage to measurement
arrays, so the alignment tests below matter as much as the null count.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from labnexus_server.web.api.rest.views import _drop_null_fields


def _repo_root() -> Path:
    """Locate the checkout, skipping if the sample documents are absent."""
    for candidate in [Path.cwd(), *Path(__file__).resolve().parents]:
        if (candidate / "files" / "specs").is_dir():
            return candidate
    pytest.skip("files/specs not found")
    raise AssertionError  # unreachable


ROOT = _repo_root()


def _count_nulls(node: Any) -> int:
    """Count explicit ``None`` values anywhere in a nested structure."""
    if isinstance(node, dict):
        return sum((v is None) + _count_nulls(v) for v in node.values())
    if isinstance(node, list):
        return sum(_count_nulls(item) for item in node)
    return 0


def test_nulls_are_removed_from_mappings() -> None:
    """Keys whose value is ``None`` are dropped at every depth."""
    payload = {"a": None, "b": {"c": None, "d": 1}, "e": [{"f": None, "g": 2}]}
    assert _drop_null_fields(payload) == {"b": {"d": 1}, "e": [{"g": 2}]}


def test_list_elements_are_never_dropped() -> None:
    """Only mapping entries are pruned; list positions are load-bearing.

    Measurement ``data`` and ``time`` arrays are index-aligned, so removing an
    element would silently shift a time course.
    """
    payload = {"data": [1.0, 2.0, 3.0], "time": [0.0, 1.0, 2.0]}
    assert _drop_null_fields(payload) == payload

    with_none = {"data": [1.0, None, 3.0]}
    assert _drop_null_fields(with_none) == {"data": [1.0, None, 3.0]}


def test_scalars_and_falsy_values_survive() -> None:
    """Only ``None`` is removed -- ``0``, ``False`` and ``""`` are data."""
    payload = {"zero": 0, "false": False, "empty": "", "list": [], "dict": {}}
    assert _drop_null_fields(payload) == payload


def test_reference_document_becomes_null_free() -> None:
    """The repository's own v2 document loses every null and keeps its series."""
    path = ROOT / "files" / "notebooks" / "v2" / "data" / "abts_reaction.json"
    if not path.is_file():
        pytest.skip(f"{path} not present")
    document = json.loads(path.read_text(encoding="utf-8"))
    assert _count_nulls(document) > 0, "expected the reference document to carry nulls"

    cleaned = _drop_null_fields(document)
    assert _count_nulls(cleaned) == 0

    for before, after in zip(
        document["measurements"],
        cleaned["measurements"],
        strict=True,
    ):
        assert len(before["species_data"]) == len(after["species_data"])
        for original, pruned in zip(
            before["species_data"],
            after["species_data"],
            strict=True,
        ):
            assert original.get("data") == pruned.get("data")
            assert original.get("time") == pruned.get("time")


def test_cleaned_document_satisfies_the_shipped_schema() -> None:
    """With nulls gone, the reference document validates as EnzymeML v2.

    ``version`` and ``Vessel.constant`` are supplied here because the stored
    fixture predates them; PyEnzyme emits both on a real export. Everything
    else that used to fail was the null class.
    """
    jsonschema = pytest.importorskip("jsonschema")
    spec_path = ROOT / "files" / "specs" / "enzymeml-v2.json"
    doc_path = ROOT / "files" / "notebooks" / "v2" / "data" / "abts_reaction.json"
    if not doc_path.is_file():
        pytest.skip(f"{doc_path} not present")

    validator = jsonschema.Draft202012Validator(
        json.loads(spec_path.read_text(encoding="utf-8")),
    )
    cleaned = _drop_null_fields(json.loads(doc_path.read_text(encoding="utf-8")))
    cleaned["version"] = "2.0"
    cleaned["vessels"][0]["constant"] = True

    errors = [f"{list(e.path)}: {e.message}" for e in validator.iter_errors(cleaned)]
    assert not errors, errors[:5]
