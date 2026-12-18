"""Re-export of the shared spectrometer enum.

The canonical definition moved to ``labnexus_plate_parsers.models`` so the
pyProbe bench client and this server agree on the supported-instrument list.
Kept here as a shim for existing imports.
"""

from labnexus_plate_parsers import SpectrometerModel

__all__ = ["SpectrometerModel"]
