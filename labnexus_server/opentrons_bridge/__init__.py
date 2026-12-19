"""Opentrons protocols as a source of EnzymeML metadata.

An Opentrons protocol is a program, so it is never imported or executed in this
process. The pipeline is:

``client``
    Sends the file to the simulator sidecar (``deploy/opentrons``), which runs
    ``opentrons.simulate`` on it in a sandbox and returns plain JSON.
``tracking``
    Replays the simulated liquid handling to find what ended up in each well.
``report``
    Combines both into :class:`ProtocolReport`, which is what is stored and
    displayed.
``mapping``
    Turns a report into EnzymeML v2 vessels, species and measurements.
"""

from labnexus_server.opentrons_bridge.client import SimulatorClient
from labnexus_server.opentrons_bridge.mapping import (
    MappingOptions,
    ProtocolMappingError,
    SourceBinding,
    VesselBinding,
    map_protocol,
    merge_into,
)
from labnexus_server.opentrons_bridge.report import ProtocolReport, build_report

#: ``spec_type`` of a stored protocol file. The UI matches on it
#: (``ui/src/utils/opentrons-api.ts``).
SPEC_TYPE = "Opentrons Protocol"

__all__ = [
    "SPEC_TYPE",
    "MappingOptions",
    "ProtocolMappingError",
    "ProtocolReport",
    "SimulatorClient",
    "SourceBinding",
    "VesselBinding",
    "build_report",
    "map_protocol",
    "merge_into",
]
