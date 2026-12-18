"""Blocking parse/serialise work must not run on the event loop (pentest #7).

Each test swaps the heavy call for one that blocks its thread for ``BLOCK_S``
and, while the request is in flight, measures the longest gap between ticks of
a 10 ms heartbeat on the same loop. Run inline, the heartbeat would stall for
the whole ``BLOCK_S``; run in the threadpool, it keeps ticking.
"""

import json
import time
from collections.abc import Awaitable, Callable
from typing import Any
from uuid import uuid4

import anyio
import pytest
from fastapi import FastAPI
from httpx import AsyncClient, Response
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.models.users import User, current_active_user
from labnexus_server.tests.test_export_files import _seed_linked_export

BLOCK_S = 0.5
# Generous: CI runners are noisy, but an inline block is the full BLOCK_S.
MAX_STALL_S = 0.25


async def _max_loop_stall(
    request: Callable[[], Awaitable[Response]],
) -> tuple[Response, float]:
    """Run ``request`` while timing the loop's longest unresponsive stretch."""
    worst = 0.0
    done = anyio.Event()
    result: dict[str, Response] = {}

    async def heartbeat() -> None:
        nonlocal worst
        last = time.perf_counter()
        while not done.is_set():
            await anyio.sleep(0.01)
            now = time.perf_counter()
            worst = max(worst, now - last)
            last = now

    async def run() -> None:
        result["response"] = await request()
        done.set()

    async with anyio.create_task_group() as tg:
        tg.start_soon(heartbeat)
        tg.start_soon(run)
    return result["response"], worst


async def _make_user(dbsession: AsyncSession) -> User:
    user = User(
        id=uuid4(),
        email=f"offload-{uuid4()}@test.com",
        hashed_password="hashed",  # noqa: S106 - placeholder, never checked
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    dbsession.add(user)
    await dbsession.flush()
    return user


@pytest.mark.anyio
async def test_spectrometer_parse_does_not_block_the_loop(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A plate parse runs in a thread; the loop keeps serving meanwhile."""
    from labnexus_plate_parsers import UnifiedPlateReaderOutput

    from labnexus_server.web.api.spectrometers import views as spec_views

    def slow_parse(*_: Any, **__: Any) -> UnifiedPlateReaderOutput:
        time.sleep(BLOCK_S)
        return UnifiedPlateReaderOutput()

    monkeypatch.setattr(spec_views, "parse_plate_reader", slow_parse)
    user = await _make_user(dbsession)
    fastapi_app.dependency_overrides[current_active_user] = lambda: user

    response, stall = await _max_loop_stall(
        lambda: client.post(
            "/api/files/spectrometer/upload",
            data={"model": "Tecan Spark"},
            files={"file": ("run.xlsx", b"raw-bytes", "application/vnd.ms-excel")},
        )
    )

    assert response.status_code == 200, response.text
    assert "file_id" in response.json()
    assert stall < MAX_STALL_S, f"event loop stalled {stall:.3f}s during parse"


@pytest.mark.anyio
async def test_export_serialisation_does_not_block_the_loop(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Building/serialising an export runs in a thread, not on the loop."""
    import pyenzyme as pe

    from labnexus_server.web.api.rest import views as rest_views

    real_build = rest_views._build_export_response  # noqa: SLF001

    def slow_build(*args: Any, **kwargs: Any) -> Any:
        time.sleep(BLOCK_S)
        return real_build(*args, **kwargs)

    monkeypatch.setattr(rest_views, "_build_export_response", slow_build)

    v2 = pe.EnzymeMLDocument(name="offload export")
    v2.add_to_vessels(id="v0", name="beaker", volume=1.0, unit="ml")
    doc_id = await _seed_linked_export(
        dbsession, client, fastapi_app, json.loads(v2.model_dump_json())
    )

    response, stall = await _max_loop_stall(
        lambda: client.post(
            fastapi_app.url_path_for("create_entire_omex_file_from_state"),
            json={"file_id": str(doc_id), "file_format": "json"},
        )
    )

    assert response.status_code == 200, response.text
    assert json.loads(response.content)["name"] == "offload export"
    assert stall < MAX_STALL_S, f"event loop stalled {stall:.3f}s during export"
