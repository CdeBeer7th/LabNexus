"""Re-export shim for the multiskansky parser.

The implementation moved to ``labnexus_plate_parsers.parsers.multiskansky``.
"""

from labnexus_plate_parsers.parsers.multiskansky import (
    parse_multiskan_file,
)

__all__ = ["parse_multiskan_file"]
