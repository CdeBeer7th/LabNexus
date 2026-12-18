"""Re-export shim for the spark parser.

The implementation moved to ``labnexus_plate_parsers.parsers.spark``.
"""

from labnexus_plate_parsers.parsers.spark import (
    SparkControlParser,
)

__all__ = ["SparkControlParser"]
