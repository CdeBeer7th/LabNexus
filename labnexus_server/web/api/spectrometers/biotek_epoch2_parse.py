"""Re-export shim for the biotek_epoch2 parser.

The implementation moved to ``labnexus_plate_parsers.parsers.biotek_epoch2``.
"""

from labnexus_plate_parsers.parsers.biotek_epoch2 import (
    parse_epoch2_file,
)

__all__ = ["parse_epoch2_file"]
