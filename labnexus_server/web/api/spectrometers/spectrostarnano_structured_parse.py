"""Re-export shim for the spectrostarnano parser.

The implementation moved to ``labnexus_plate_parsers.parsers.spectrostarnano``.
"""

from labnexus_plate_parsers.parsers.spectrostarnano import (
    parse_spectrostar_file,
)

__all__ = ["parse_spectrostar_file"]
