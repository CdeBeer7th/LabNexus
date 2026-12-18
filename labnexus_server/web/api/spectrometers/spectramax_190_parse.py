"""Re-export shim for the spectramax_190 parser.

The implementation moved to ``labnexus_plate_parsers.parsers.spectramax_190``.
"""

from labnexus_plate_parsers.parsers.spectramax_190 import (
    parse_spectramax_file,
)

__all__ = ["parse_spectramax_file"]
