"""Re-export shim for the tecan_magellan parser.

The implementation moved to ``labnexus_plate_parsers.parsers.tecan_magellan``.
"""

from labnexus_plate_parsers.parsers.tecan_magellan import (
    parse_magellan_file,
)

__all__ = ["parse_magellan_file"]
