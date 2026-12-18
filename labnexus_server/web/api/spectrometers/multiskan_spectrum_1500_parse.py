"""Re-export shim for the multiskan_spectrum_1500 parser.

The implementation moved to ``labnexus_plate_parsers.parsers.multiskan_spectrum_1500``.
"""

from labnexus_plate_parsers.parsers.multiskan_spectrum_1500 import (
    parse_multiskan_spectrum_file,
)

__all__ = ["parse_multiskan_spectrum_file"]
