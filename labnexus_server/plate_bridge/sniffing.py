"""Identify the instrument that produced an export, from its content.

``SpectrometerModel`` is supplied by the caller on upload, and the registry
cannot check it: all six xlsx-capable models advertise the same
``('*.xlsx', '*.xls')`` patterns, so ``models_for_extension('xlsx')`` returns
six candidates and the submitted ``model`` is taken on trust.

A wrong pick that *raises* is harmless. The damaging case is a wrong pick that
succeeds and returns plausible numbers into a document nobody re-checks. This
module exists to catch the mismatch before that happens, and it is also the
cheapest way to spot a mislabelled file: ``sparkcontrol_megellan_highthroughput.xlsx``
in ``files/readers`` is named for SparkControl but is a Magellan grid export,
and parses only as ``tecanMagellan``.

Markers are taken from the real exports in ``files/readers``, not from vendor
documentation, so each one is known to hold for at least one genuine file. The
sniffer never overrides the caller -- it reports, and the caller decides.
"""

from __future__ import annotations

import io
from dataclasses import dataclass, field
from typing import Any

from labnexus_plate_parsers import SpectrometerModel

#: How many leading rows/columns of the first worksheet to scan for markers.
_SCAN_ROWS = 12
_SCAN_COLS = 8

#: Models that resolve to the same parser, so choosing either is correct.
#: ``tecanSpark`` is the legacy alias kept for backward compatibility and
#: dispatches to the same ``SparkControlParser`` as ``tecanSparkControl``;
#: reporting one as a mismatch for the other would be a false alarm.
_EQUIVALENT: tuple[frozenset[SpectrometerModel], ...] = (
    frozenset({SpectrometerModel.tecanSpark, SpectrometerModel.tecanSparkControl}),
)


@dataclass(frozen=True)
class SniffResult:
    """What the content says about which parser should handle a file."""

    model: SpectrometerModel | None
    """Best guess, or ``None`` when no marker matched."""
    confidence: str
    """``"strong"`` (a discriminating marker), ``"weak"`` (narrowed by
    extension only) or ``"unknown"``."""
    evidence: str
    """The marker that decided it, for logging and for the operator."""
    candidates: list[SpectrometerModel] = field(default_factory=list)
    """Every model whose extension admits this file."""

    def agrees_with(self, submitted: SpectrometerModel) -> bool:
        """Whether a submitted model is consistent with the content.

        A ``weak`` or ``unknown`` sniff agrees with anything -- absence of
        evidence is not evidence of a mismatch. Models that share a parser are
        treated as equivalent, so picking either of the Spark entries for a
        Spark export is not reported as a mismatch.
        """
        if self.confidence != "strong" or self.model is None:
            return True
        if self.model is submitted:
            return True
        return any(
            self.model in group and submitted in group for group in _EQUIVALENT
        )

    def as_dict(self) -> dict[str, Any]:
        """JSON-serialisable form for an API response."""
        return {
            "model": self.model.name if self.model else None,
            "instrument": self.model.value if self.model else None,
            "confidence": self.confidence,
            "evidence": self.evidence,
            "candidates": [m.name for m in self.candidates],
        }


def _candidates_for(extension: str) -> list[SpectrometerModel]:
    """Every model that accepts this file extension."""
    from labnexus_plate_parsers import extensions_for

    return [m for m in SpectrometerModel if extension in extensions_for(m)]


def _sniff_text(contents: bytes) -> tuple[SpectrometerModel | None, str]:
    """Discriminate the two supported ``.txt`` exports."""
    # SoftMax Pro writes Latin-1 (degree signs in the temperature header), so a
    # strict UTF-8 decode would raise on exactly the file we need to identify.
    head = contents[:4096].decode("latin-1", errors="replace")
    if head.lstrip().startswith("##BLOCKS=") or "PlateFormat" in head:
        return SpectrometerModel.spectraMax190, "SoftMax Pro '##BLOCKS=' header"
    if "Results of Photometric" in head or "Iteration:" in head:
        return (
            SpectrometerModel.multiskanSpectrum1500,
            "Multiskan Spectrum 'Results of Photometric' / 'Iteration:' blocks",
        )
    return None, ""


def _sniff_workbook(contents: bytes) -> tuple[SpectrometerModel | None, str]:
    """Discriminate the xlsx exports by sheet names and leading cell values."""
    try:
        from openpyxl import load_workbook

        workbook = load_workbook(io.BytesIO(contents), read_only=True, data_only=True)
    except Exception:  # noqa: BLE001 - an unreadable workbook is simply unknown
        return None, ""

    try:
        sheets = [str(name) for name in workbook.sheetnames]
        sheets_lower = [name.lower() for name in sheets]
        worksheet = workbook[sheets[0]]
        cells: list[str] = [
            str(value)
            for row in worksheet.iter_rows(
                min_row=1,
                max_row=_SCAN_ROWS,
                max_col=_SCAN_COLS,
                values_only=True,
            )
            for value in row
            if value is not None
        ]
    finally:
        workbook.close()

    blob = " | ".join(cells)

    # SkanIt ships a fixed set of auxiliary sheets; no other export has these.
    if any("general information" in name for name in sheets_lower):
        return (
            SpectrometerModel.multiSkanSkyHigh,
            "SkanIt 'General information' worksheet",
        )

    # Checked before SparkControl on purpose: 'SparkControl magellan Sheet 1'
    # contains both words, and the layout is Magellan's.
    if any("magellan" in name for name in sheets_lower):
        if "Well positions" in blob:
            return (
                SpectrometerModel.tecanMagellan,
                "Magellan worksheet with a 'Well positions' column (long format)",
            )
        if "<>" in blob:
            return (
                SpectrometerModel.tecanMagellan,
                "Magellan worksheet with the '<>' grid marker (grid format)",
            )
        return (
            SpectrometerModel.tecanMagellan,
            "worksheet name contains 'Magellan'",
        )

    if "Well positions" in blob:
        return (
            SpectrometerModel.tecanMagellan,
            "'Well positions' column (Magellan long format)",
        )

    if any("sparkcontrol" in name for name in sheets_lower):
        return (
            SpectrometerModel.tecanSparkControl,
            "worksheet name contains 'SparkControl'",
        )

    if any(name == "result sheet" for name in sheets_lower) or blob.startswith(
        "Time_min",
    ):
        return (
            SpectrometerModel.tecanSpark,
            "'Result sheet' worksheet with a 'Time_min' column",
        )

    if "Software Version" in blob and any(
        "plate" in name for name in sheets_lower
    ):
        return (
            SpectrometerModel.biotekEpoch2,
            "Gen5 'Software Version' header block",
        )

    if "Testname:" in blob or any("microplate" == name for name in sheets_lower):
        return (
            SpectrometerModel.spectroStarNano,
            "MARS 'Microplate' worksheet with a 'Testname:' header",
        )

    return None, ""


def sniff_model(contents: bytes, file_name: str) -> SniffResult:
    """Guess which instrument produced a file, from its bytes.

    Args:
        contents: The raw uploaded bytes.
        file_name: The file name, used only for its extension.

    Returns:
        The best guess with its evidence. ``confidence`` is ``"strong"`` when a
        discriminating marker matched, ``"weak"`` when the extension left
        exactly one possibility, and ``"unknown"`` otherwise. A ``"weak"`` or
        ``"unknown"`` result must not be treated as a contradiction of the
        caller's choice -- see :meth:`SniffResult.agrees_with`.
    """
    extension = file_name.rsplit(".", 1)[-1].lower() if "." in file_name else ""
    candidates = _candidates_for(extension)

    if extension in ("txt",):
        model, evidence = _sniff_text(contents)
    elif extension in ("xlsx", "xls"):
        model, evidence = _sniff_workbook(contents)
    else:
        model, evidence = None, ""

    if model is not None:
        return SniffResult(
            model=model,
            confidence="strong",
            evidence=evidence,
            candidates=candidates,
        )
    if len(candidates) == 1:
        return SniffResult(
            model=candidates[0],
            confidence="weak",
            evidence=f"only supported model for a '.{extension}' file",
            candidates=candidates,
        )
    return SniffResult(
        model=None,
        confidence="unknown",
        evidence=(
            f"no discriminating marker found; {len(candidates)} model(s) accept "
            f"'.{extension}'"
        ),
        candidates=candidates,
    )


__all__ = ["SniffResult", "sniff_model"]
