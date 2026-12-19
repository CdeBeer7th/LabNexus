"""HTTP client for the Opentrons simulator sidecar (``deploy/opentrons``)."""

from __future__ import annotations

import json
from typing import Any

import httpx
from loguru import logger

from labnexus_server.settings import settings

MAX_RESPONSE_BYTES = 32 * 1024**2


class SimulatorClient:
    """Submits one protocol per call; never raises for a simulator problem.

    An upload must not be lost because the simulator is down or busy, so every
    failure comes back as ``{"failure": kind, "detail": text}`` and the report
    records the protocol as *unverified*. It can be re-checked later.
    """

    def __init__(self) -> None:
        self.url = settings.opentrons_simulator_url
        self.timeout = settings.opentrons_simulator_timeout

    def _open(self) -> httpx.AsyncClient:
        assert self.url  # noqa: S101 - narrowed by the caller
        timeout = httpx.Timeout(self.timeout, connect=5)
        if self.url.startswith("unix:"):
            transport = httpx.AsyncHTTPTransport(uds=self.url.removeprefix("unix:"))
            return httpx.AsyncClient(
                transport=transport, base_url="http://simulator", timeout=timeout
            )
        return httpx.AsyncClient(base_url=self.url, timeout=timeout, trust_env=False)

    async def simulate(
        self, file_name: str, protocol: str, labware: dict[str, str]
    ) -> dict[str, Any]:
        """Run the protocol in the sidecar and return its raw (untrusted) JSON."""
        if not self.url:
            return {
                "failure": "unavailable",
                "detail": "Protocol simulation is not configured on this server.",
            }
        job = {"file_name": file_name, "protocol": protocol, "labware": labware}
        try:
            async with (
                self._open() as http,
                http.stream("POST", "/simulate", json=job) as response,
            ):
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    body += chunk
                    if len(body) > MAX_RESPONSE_BYTES:
                        return {
                            "failure": "crashed",
                            "detail": "The simulation result was too large.",
                        }
            result = json.loads(body)
        except (httpx.HTTPError, OSError, ValueError, RecursionError) as exc:
            logger.warning("Opentrons simulator request failed: {!r}", exc)
            return {
                "failure": "unavailable",
                "detail": "The protocol simulator could not be reached.",
            }
        if not isinstance(result, dict) or not result:
            return {
                "failure": "unavailable",
                "detail": "The protocol simulator gave no result.",
            }
        return result
