"""Unit tests for structural EnzymeML document validation.

These are pure-function tests — no database or HTTP client required.
"""

import pytest
from fastapi import HTTPException

from labnexus_server.web.api.rest.enzymeml_validation import (
    Severity,
    detect_version,
    hard_validate,
    soft_validate,
    validate_state,
)

# ── version / shape detection ────────────────────────────────────────────────


def test_detect_version_v2_by_array_shape() -> None:
    assert detect_version({"version": "2.0", "vessels": []}) == "v2"


def test_detect_version_v1_by_dict_shape_even_when_tagged_v2() -> None:
    # The internal editing format for v1-sourced docs carries version "2.0" but
    # dict-shaped collections. Shape wins — this is the key regression.
    assert detect_version({"version": "2.0", "vessels": {"v0": {"id": "v0"}}}) == "v1"


def test_detect_version_ignores_deprecated_meas_data() -> None:
    # `meas_data` is a deprecated key and is not a collection: with nothing else
    # to go on, detection defaults to v2.
    assert detect_version({"meas_data": {}}) == "v2"


def test_detect_version_defaults_v2_when_ambiguous() -> None:
    assert detect_version({"name": "x"}) == "v2"


# ── fixtures ─────────────────────────────────────────────────────────────────


def _valid_v2() -> dict:
    return {
        "name": "doc",
        "version": "2.0",
        "vessels": [{"id": "v1"}],
        "small_molecules": [{"id": "s1", "vessel_id": "v1"}],
        "proteins": [{"id": "p1", "vessel_id": "v1"}],
        "complexes": [],
        "reactions": [],
        "parameters": [{"id": "k1"}],
        "equations": [],
        "measurements": [
            {"id": "m1", "species_data": [{"species_id": "s1"}, {"species_id": "p1"}]}
        ],
    }


def _valid_v1() -> dict:
    """A dict-shaped internal document modelled on a real stored blob."""
    return {
        "name": "EnzymeML_Lagerman",
        "version": "2.0",
        "_enzymemlVersion": "v2",
        "vessels": {"v0": {"id": "v0", "name": "Tube"}},
        "proteins": {"p0": {"id": "p0", "name": "E", "vessel_id": "v0"}},
        "reactants": {
            "s0": {"id": "s0", "name": "PGME", "vessel_id": "v0"},
            "s1": {"id": "s1", "name": "7-ADCA", "vessel_id": "v0"},
        },
        "small_molecules": {
            "s0": {"id": "s0", "name": "PGME", "vessel_id": "v0"},
            "s1": {"id": "s1", "name": "7-ADCA", "vessel_id": "v0"},
        },
        "complexes": {
            "c0": {"id": "c0", "vessel_id": "v0", "participants": ["p0", "s0"]}
        },
        "reactions": {
            "r0": {
                "id": "r0",
                "model": {"equation": "k * c0", "parameters": [{"name": "k"}]},
                "educts": [{"species_id": "c0"}],
                "products": [{"species_id": "p0"}, {"species_id": "s0"}],
                "modifiers": [],
            }
        },
        "measurements": {
            "m0": {
                "id": "m0",
                "species_dict": {
                    "proteins": {
                        "p0": {"protein_id": "p0", "replicates": []},
                    },
                    "reactants": {
                        "s0": {
                            "reactant_id": "s0",
                            "replicates": [
                                {"id": "r1", "species_id": "s0", "data": [1, 2]}
                            ],
                        },
                    },
                },
            }
        },
        "equations": {},
        "parameters": {"k": {"name": "k"}},
        "creators": {"a1": {"id": "a1", "given_name": "A"}},
    }


def test_valid_v2_has_no_issues() -> None:
    assert validate_state(_valid_v2()) == []


def test_valid_v1_internal_doc_has_no_issues() -> None:
    # The real-world dict-shaped, version-"2.0"-tagged document must validate
    # clean (it previously 422'd because it was mis-detected as v2 arrays).
    assert validate_state(_valid_v1()) == []


# ── error-level issues (block download) ──────────────────────────────────────


def test_non_object_state_is_error() -> None:
    issues = validate_state(["not", "a", "dict"])
    assert len(issues) == 1
    assert issues[0].code == "NOT_AN_OBJECT"
    assert issues[0].severity is Severity.ERROR


def test_mixed_shape_flags_wrong_collection_type() -> None:
    # An array collection marks the doc v2; a dict collection is then wrong-typed.
    doc = {"vessels": {"v0": {"id": "v0"}}, "proteins": [{"id": "p0"}]}
    issues = validate_state(doc)
    assert any(
        i.code == "WRONG_COLLECTION_TYPE" and i.severity is Severity.ERROR
        for i in issues
    )


def test_v2_missing_id_is_error() -> None:
    doc = _valid_v2()
    doc["small_molecules"] = [{"name": "no id"}]
    issues = validate_state(doc)
    assert any(i.code == "MISSING_ID" and i.severity is Severity.ERROR for i in issues)


def test_v1_missing_inner_id_field_is_not_an_error() -> None:
    # Dict-shaped members are identified by their key, so a member lacking an
    # inner `id` field is fine — it must not raise a blocking error.
    doc = _valid_v1()
    doc["vessels"] = {"v0": {"name": "no id field"}}
    issues = validate_state(doc)
    assert not [i for i in issues if i.severity is Severity.ERROR]


def test_duplicate_id_in_array_is_error() -> None:
    doc = _valid_v2()
    doc["small_molecules"] = [{"id": "s1"}, {"id": "s1"}]
    issues = validate_state(doc)
    assert any(i.code == "DUPLICATE_ID" for i in issues)


def test_invalid_item_is_error() -> None:
    doc = _valid_v2()
    doc["proteins"] = ["not-an-object"]
    issues = validate_state(doc)
    assert any(
        i.code == "INVALID_ITEM" and i.severity is Severity.ERROR for i in issues
    )


# ── warning-level issues (do NOT block download) ─────────────────────────────


def test_dangling_vessel_ref_is_warning() -> None:
    doc = _valid_v1()
    doc["proteins"]["p0"]["vessel_id"] = "ghost"
    issues = validate_state(doc)
    assert any(
        i.code == "DANGLING_VESSEL_REF" and i.severity is Severity.WARNING
        for i in issues
    )


def test_dangling_complex_participant_is_warning() -> None:
    doc = _valid_v1()
    doc["complexes"]["c0"]["participants"] = ["p0", "ghost"]
    issues = validate_state(doc)
    assert any(
        i.code == "DANGLING_SPECIES_REF" and i.severity is Severity.WARNING
        for i in issues
    )


def test_dangling_reaction_element_is_warning() -> None:
    doc = _valid_v1()
    doc["reactions"]["r0"]["educts"] = [{"species_id": "ghost"}]
    issues = validate_state(doc)
    assert any(i.code == "DANGLING_SPECIES_REF" for i in issues)


def test_v2_measurement_dangling_species_is_warning() -> None:
    doc = _valid_v2()
    doc["measurements"] = [{"id": "m1", "species_data": [{"species_id": "ghost"}]}]
    issues = validate_state(doc)
    dangling = [i for i in issues if i.code == "DANGLING_SPECIES_REF"]
    assert dangling and all(i.severity is Severity.WARNING for i in dangling)


def test_replicate_species_mismatch_is_warning() -> None:
    doc = _valid_v1()
    reactants = doc["measurements"]["m0"]["species_dict"]["reactants"]
    reactants["s0"]["replicates"][0]["species_id"] = "s1"
    issues = validate_state(doc)
    assert any(
        i.code == "REPLICATE_SPECIES_MISMATCH" and i.severity is Severity.WARNING
        for i in issues
    )


# ── soft vs hard ─────────────────────────────────────────────────────────────


def test_soft_validate_never_raises() -> None:
    issues = soft_validate(["broken"], context="test")
    assert issues and issues[0].severity is Severity.ERROR


def test_hard_validate_passes_on_warnings_only() -> None:
    doc = _valid_v2()
    doc["measurements"] = [{"id": "m1", "species_data": [{"species_id": "ghost"}]}]
    hard_validate(doc, context="test")  # warning-only — must not raise


def test_hard_validate_raises_on_errors() -> None:
    with pytest.raises(HTTPException) as exc:
        hard_validate(["broken"], context="test")
    assert exc.value.status_code == 422
    assert "issues" in exc.value.detail


def test_hard_validate_real_v1_doc_ok() -> None:
    hard_validate(_valid_v1(), context="test")


def test_hard_validate_valid_v2_doc_ok() -> None:
    hard_validate(_valid_v2(), context="test")
