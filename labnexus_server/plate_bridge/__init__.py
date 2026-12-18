"""Bridge between ``labnexus_plate_parsers`` output and EnzymeML v2 documents.

Two pieces:

* :mod:`labnexus_plate_bridge.mapping` -- the forward conversion
  ``UnifiedPlateReaderOutput`` to an EnzymeML v2 document, which the platform
  was missing.
* :mod:`labnexus_plate_bridge.conformance` -- the round-trip conformance checks
  run over real vendor exports.

    >>> from labnexus_plate_parsers import SpectrometerModel, parse
    >>> from labnexus_plate_bridge import to_enzymeml_v2
    >>> parsed = parse(SpectrometerModel.tecanSpark, data, "NAD1.xlsx")
    >>> result = to_enzymeml_v2(parsed)
    >>> result.document["measurements"][0]["name"]
    'A2'
    >>> result.requires_curation
    [...]

Always read ``requires_curation``: a plate reader records where and how much,
never what, so the emitted species identities are placeholders until bound via
``species_map``.
"""

from __future__ import annotations

from .conformance import CHECK_NAMES, CheckOutcome, FileReport, check_file
from .mapping import (
    CELSIUS_UNIT,
    DIMENSIONLESS_UNIT,
    SECOND_UNIT,
    Calibration,
    MappingError,
    MappingResult,
    observable_key,
    to_enzymeml_v2,
)

__version__ = "0.1.0"

__all__ = [
    "CELSIUS_UNIT",
    "CHECK_NAMES",
    "DIMENSIONLESS_UNIT",
    "SECOND_UNIT",
    "Calibration",
    "CheckOutcome",
    "FileReport",
    "MappingError",
    "MappingResult",
    "__version__",
    "check_file",
    "observable_key",
    "to_enzymeml_v2",
]
