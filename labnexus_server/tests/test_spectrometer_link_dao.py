"""Tests for SpectrometerMeasurementLink (db/models/file_meta_models.py) and
its DAO methods (create/get/delete) in experiments_dao.py — this model has had
no test coverage since it was introduced.
"""

from uuid import uuid4

import pytest

from labnexus_server.db.dao.experiments_dao import DataStoreDAO
from labnexus_server.db.models.file_meta_models import FileDataStoreModel
from labnexus_server.db.models.users import User


async def _make_user(dbsession) -> User:
    user = User(
        id=uuid4(),
        email=f"speclink-{uuid4()}@test.com",
        hashed_password="hashed",
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    dbsession.add(user)
    await dbsession.flush()
    return user


async def _make_file(dbsession, owner: User, file_type: str) -> FileDataStoreModel:
    file_row = FileDataStoreModel(
        id=uuid4(),
        uploaded_date="2026-01-01",
        last_modified="2026-01-01",
        file_name=f"{file_type}.dat",
        file_type=file_type,
        file_size=1.0,
        user_id=owner.id,
    )
    dbsession.add(file_row)
    await dbsession.flush()
    return file_row


@pytest.mark.anyio
async def test_create_and_fetch_by_id(dbsession) -> None:
    owner = await _make_user(dbsession)
    spec_file = await _make_file(dbsession, owner, "spectrometer")
    omex_file = await _make_file(dbsession, owner, "omex")
    dao = DataStoreDAO(dbsession)

    link = await dao.create_spectrometer_link(
        spectrometer_file_id=spec_file.id,
        omex_file_id=omex_file.id,
        well_mapping="A1",
        group_index=0,
        label="Well A1 -> measurement m1",
    )

    fetched = await dao.get_spectrometer_link_by_id(link.id)
    assert fetched is not None
    assert fetched.spectrometer_file_id == spec_file.id
    assert fetched.omex_file_id == omex_file.id
    assert fetched.well_mapping == "A1"
    assert fetched.group_index == 0
    assert fetched.label == "Well A1 -> measurement m1"


@pytest.mark.anyio
async def test_get_by_id_returns_none_for_missing(dbsession) -> None:
    dao = DataStoreDAO(dbsession)
    assert await dao.get_spectrometer_link_by_id(uuid4()) is None


@pytest.mark.anyio
async def test_get_links_for_spec_scoped_to_that_file(dbsession) -> None:
    owner = await _make_user(dbsession)
    spec_file_a = await _make_file(dbsession, owner, "spectrometer")
    spec_file_b = await _make_file(dbsession, owner, "spectrometer")
    omex_file = await _make_file(dbsession, owner, "omex")
    dao = DataStoreDAO(dbsession)

    link_a1 = await dao.create_spectrometer_link(
        spectrometer_file_id=spec_file_a.id,
        omex_file_id=omex_file.id,
        well_mapping="A1",
        group_index=0,
        label=None,
    )
    await dao.create_spectrometer_link(
        spectrometer_file_id=spec_file_a.id,
        omex_file_id=omex_file.id,
        well_mapping="A2",
        group_index=1,
        label=None,
    )
    await dao.create_spectrometer_link(
        spectrometer_file_id=spec_file_b.id,
        omex_file_id=omex_file.id,
        well_mapping="B1",
        group_index=0,
        label=None,
    )

    links_for_a = await dao.get_spectrometer_links_for_spec(spec_file_a.id)
    assert len(links_for_a) == 2
    assert link_a1.id in {link.id for link in links_for_a}
    assert {link.well_mapping for link in links_for_a} == {"A1", "A2"}
    assert all(link.spectrometer_file_id == spec_file_a.id for link in links_for_a)

    links_for_b = await dao.get_spectrometer_links_for_spec(spec_file_b.id)
    assert len(links_for_b) == 1
    assert links_for_b[0].well_mapping == "B1"


@pytest.mark.anyio
async def test_get_links_for_omex_scoped_to_that_file(dbsession) -> None:
    owner = await _make_user(dbsession)
    spec_file = await _make_file(dbsession, owner, "spectrometer")
    omex_file_a = await _make_file(dbsession, owner, "omex")
    omex_file_b = await _make_file(dbsession, owner, "omex")
    dao = DataStoreDAO(dbsession)

    await dao.create_spectrometer_link(
        spectrometer_file_id=spec_file.id,
        omex_file_id=omex_file_a.id,
        well_mapping="A1",
        group_index=0,
        label=None,
    )
    await dao.create_spectrometer_link(
        spectrometer_file_id=spec_file.id,
        omex_file_id=omex_file_b.id,
        well_mapping="A1",
        group_index=0,
        label=None,
    )

    links_for_a = await dao.get_spectrometer_links_for_omex(omex_file_a.id)
    assert len(links_for_a) == 1
    assert links_for_a[0].omex_file_id == omex_file_a.id


@pytest.mark.anyio
async def test_delete_spectrometer_link(dbsession) -> None:
    owner = await _make_user(dbsession)
    spec_file = await _make_file(dbsession, owner, "spectrometer")
    omex_file = await _make_file(dbsession, owner, "omex")
    dao = DataStoreDAO(dbsession)

    link = await dao.create_spectrometer_link(
        spectrometer_file_id=spec_file.id,
        omex_file_id=omex_file.id,
        well_mapping="A1",
        group_index=0,
        label=None,
    )
    assert await dao.get_spectrometer_link_by_id(link.id) is not None

    await dao.delete_spectrometer_link(link.id)

    assert await dao.get_spectrometer_link_by_id(link.id) is None
