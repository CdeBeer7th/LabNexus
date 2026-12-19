"""Replay simulated liquid handling to get the composition of every well.

The Protocol Engine analysis lists each aspirate and dispense but keeps no
account of *what* is in a well. This module does: volumes are followed from the
source through the tip to the destination.

Model
-----

* A **source** is a liquid the protocol declares (``define_liquid`` +
  ``load_liquid``), or, for protocols that declare none, any well that is drawn
  from while nothing is known to be in it. The latter is identified by position.
* A tip holds layers: the last thing drawn in is the first pushed out. Air gaps
  are layers too, so they do not count as liquid.
* Wells are ideally mixed: an aspirate takes every component in proportion.
* A multichannel command names one well; the others follow from the 9 mm nozzle
  pitch and the labware geometry.
"""

from __future__ import annotations

import re
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any

#: Below this a volume is float noise, in µL.
EPSILON = 1e-6
PITCH = 9.0
AIR = "\0air"

Composition = dict[str, float]


@dataclass
class Tip:
    """One nozzle's tip; ``layers[-1]`` leaves first."""

    layers: list[Composition] = field(default_factory=list)

    def push(self, layer: Composition) -> None:
        """Draw a layer in."""
        if sum(layer.values()) > EPSILON:
            self.layers.append(layer)

    def pop(self, volume: float) -> Composition:
        """Push ``volume`` out; returns the liquid part of it."""
        out: Composition = defaultdict(float)
        while volume > EPSILON and self.layers:
            layer = self.layers[-1]
            held = sum(layer.values())
            share = min(1.0, volume / held)
            for key, amount in layer.items():
                out[key] += amount * share
                layer[key] = amount * (1 - share)
            volume -= held * share
            if share >= 1.0:
                self.layers.pop()
        out.pop(AIR, None)
        return out


@dataclass
class TrackingResult:
    """Where every microlitre went."""

    #: ``(labware id, well)`` -> composition in µL at the end of the protocol.
    wells: dict[tuple[str, str], Composition]
    #: Wells that received liquid from a tip.
    received: set[tuple[str, str]]
    #: Source key -> wells it was drawn from or loaded into.
    source_wells: dict[str, list[tuple[str, str]]]
    #: ``(from labware, to labware)`` -> total volume and number of dispenses.
    transfers: dict[tuple[str, str], list[float]]
    notes: list[str]


def position_key(labware_id: str, well: str) -> str:
    """Key of a source known only by its position."""
    return f"well:{labware_id}:{well}"


def _channels(pipette_name: str) -> tuple[int, int]:
    """(rows, columns) of nozzles."""
    if re.search(r"(^|_)96($|_)", pipette_name) or "_96" in pipette_name:
        return 8, 12
    return (8, 1) if "multi" in pipette_name else (1, 1)


def _nozzle(name: str) -> tuple[int, int]:
    match = re.fullmatch(r"([A-H])(\d{1,2})", name)
    if not match:
        raise ValueError(name)
    return ord(match[1]) - ord("A"), int(match[2]) - 1


def _active_nozzles(
    pipette_name: str, config: dict[str, Any] | None
) -> list[tuple[int, int]]:
    """Offsets (rows down, columns right) of the nozzles in use.

    Relative to the nozzle that goes to the named well: the primary one in a
    partial layout, ``A1`` otherwise.
    """
    rows, columns = _channels(pipette_name)
    style = str((config or {}).get("style", "ALL")).upper()
    if style == "ALL" or rows * columns == 1:
        return [(r, c) for c in range(columns) for r in range(rows)]
    if style == "SINGLE":
        return [(0, 0)]
    assert config is not None  # noqa: S101 - style came from it
    primary = _nozzle(str(config.get("primaryNozzle", "A1")))
    if style == "COLUMN":
        corners = [(0, primary[1]), (rows - 1, primary[1])]
    elif style == "ROW":
        corners = [(primary[0], 0), (primary[0], columns - 1)]
    else:  # QUADRANT: a rectangle given by its corners
        corners = [primary]
        for key in ("frontRightNozzle", "backLeftNozzle"):
            if config.get(key):
                corners.append(_nozzle(str(config[key])))
    r0, r1 = min(r for r, _ in corners), max(r for r, _ in corners)
    c0, c1 = min(c for _, c in corners), max(c for _, c in corners)
    return [
        (r - primary[0], c - primary[1])
        for c in range(c0, c1 + 1)
        for r in range(r0, r1 + 1)
    ]


class _Tracker:
    def __init__(self, analysis: dict[str, Any], air_aspirates: set[int]) -> None:
        self.definitions: dict[str, Any] = analysis.get("definitions") or {}
        self.commands: list[dict[str, Any]] = analysis.get("commands") or []
        self.air_aspirates = air_aspirates
        self.pipettes = {
            p["id"]: str(p.get("pipetteName", ""))
            for p in analysis.get("pipettes") or []
        }
        self.layouts: dict[str, dict[str, Any] | None] = {}
        self.tips: dict[str, list[Tip]] = {}
        self.location: dict[str, tuple[str, str] | None] = {}
        self.drawn_from: dict[str, str] = {}
        self.wells: dict[tuple[str, str], Composition] = {}
        self.last_known: dict[tuple[str, str], Composition] = {}
        self.received: set[tuple[str, str]] = set()
        self.source_wells: dict[str, list[tuple[str, str]]] = defaultdict(list)
        self.transfers: dict[tuple[str, str], list[float]] = {}
        self.overdrawn: set[tuple[str, str]] = set()
        self.off_labware: set[str] = set()
        self.target_cache: dict[tuple[str, str, str], list[str | None]] = {}

    # ── geometry ────────────────────────────────────────────────────────────

    def _targets(self, pipette: str, labware: str, well: str) -> list[str | None]:
        """The well each active nozzle reaches; ``None`` where there is none."""
        config = self.layouts.get(pipette)
        cache_key = (pipette, labware, well)
        if cache_key in self.target_cache:
            return self.target_cache[cache_key]
        nozzles = _active_nozzles(self.pipettes.get(pipette, ""), config)
        definition = self.definitions.get(labware) or {}
        wells: dict[str, list[float]] = definition.get("wells") or {}
        targets: list[str | None]
        if len(nozzles) == 1:
            targets = [well]
        elif well not in wells:
            targets = [None] * len(nozzles)
        else:
            x, y = wells[well][0], wells[well][1]
            if "centerMultichannelOnWells" in (definition.get("quirks") or []):
                # The whole nozzle array is centred on the named well.
                y += (
                    PITCH
                    * (min(r for r, _ in nozzles) + max(r for r, _ in nozzles))
                    / 2
                )
                if len(wells) == 1:
                    x -= (
                        PITCH
                        * (min(c for _, c in nozzles) + max(c for _, c in nozzles))
                        / 2
                    )
            targets = [
                self._well_at(wells, x + PITCH * c, y - PITCH * r) for r, c in nozzles
            ]
            if None in targets:
                self.off_labware.add(labware)
        self.target_cache[cache_key] = targets
        return targets

    @staticmethod
    def _well_at(wells: dict[str, list[float]], x: float, y: float) -> str | None:
        for name, (wx, wy, half_x, half_y, _) in wells.items():
            if abs(x - wx) <= half_x + 0.1 and abs(y - wy) <= half_y + 0.1:
                return name
        return None

    # ── liquid movement ─────────────────────────────────────────────────────

    def _tips(self, pipette: str) -> list[Tip]:
        count = len(
            _active_nozzles(self.pipettes.get(pipette, ""), self.layouts.get(pipette))
        )
        tips = self.tips.get(pipette)
        if tips is None or len(tips) != count:
            tips = self.tips[pipette] = [Tip() for _ in range(count)]
        return tips

    def _draw(self, place: tuple[str, str], volume: float) -> Composition:
        contents = self.wells.setdefault(place, {})
        held = sum(contents.values())
        if held <= EPSILON and place in self.last_known:
            # Drawn past empty: count the excess as more of the same.
            self.overdrawn.add(place)
            mixture = self.last_known[place]
            held = sum(mixture.values())
            return {key: amount * volume / held for key, amount in mixture.items()}
        if held <= EPSILON:
            # Nothing was ever known to be here: the operator filled it by hand.
            key = position_key(*place)
            if place not in self.source_wells[key]:
                self.source_wells[key].append(place)
            return {key: volume}
        self.last_known[place] = dict(contents)
        taken = {key: amount * volume / held for key, amount in contents.items()}
        if volume > held + EPSILON:
            self.overdrawn.add(place)
        left = max(0.0, 1 - volume / held)
        self.wells[place] = {k: a * left for k, a in contents.items()} if left else {}
        return taken

    def aspirate(self, pipette: str, place: tuple[str, str], volume: float) -> None:
        """Every active nozzle draws ``volume`` from its well."""
        labware, well = place
        self.drawn_from[pipette] = labware
        for tip, target in zip(
            self._tips(pipette), self._targets(pipette, labware, well), strict=True
        ):
            if target is None:
                tip.push({AIR: volume})
            else:
                tip.push(dict(self._draw((labware, target), volume)))

    def dispense(
        self, pipette: str, place: tuple[str, str] | None, volume: float
    ) -> None:
        """Every active nozzle pushes out up to ``volume``; no place = waste."""
        tips = self._tips(pipette)
        # A well without a definition is a trash container.
        if place is not None and not self.definitions.get(place[0], {}).get("wells"):
            place = None
        if place is None:
            for tip in tips:
                tip.pop(volume)
            return
        labware, well = place
        moved = 0.0
        for tip, target in zip(
            tips, self._targets(pipette, labware, well), strict=True
        ):
            liquid = tip.pop(volume)
            amount = sum(liquid.values())
            if target is None or amount <= EPSILON:
                continue
            key = (labware, target)
            contents = self.wells.setdefault(key, {})
            for source, part in liquid.items():
                contents[source] = contents.get(source, 0.0) + part
            self.received.add(key)
            moved += amount
        origin = self.drawn_from.get(pipette)
        if moved > EPSILON and origin and origin != labware:
            total = self.transfers.setdefault((origin, labware), [0.0, 0])
            total[0] += moved
            total[1] += 1

    # ── command dispatch ────────────────────────────────────────────────────

    def run(self) -> TrackingResult:
        """Replay every command that the simulation completed."""
        aspirates = 0
        for command in self.commands:
            kind = command.get("type", "")
            is_aspirate = kind == "aspirate"
            index = aspirates
            aspirates += is_aspirate
            if command.get("status") != "succeeded":
                continue
            if kind == "loadLiquid":
                self._load_liquid(command)
                continue
            pipette = command.get("pipetteId")
            if pipette is None:
                continue
            if kind == "configureNozzleLayout":
                self.layouts[pipette] = command.get("configurationParams")
                self.tips.pop(pipette, None)
                self.target_cache.clear()
                continue
            if command.get("labwareId") and command.get("wellName"):
                self.location[pipette] = (command["labwareId"], command["wellName"])
            elif kind.startswith("moveToAddressableArea"):
                self.location[pipette] = None
            is_air = kind == "airGapInPlace" or (
                is_aspirate
                and (index in self.air_aspirates or bool(command.get("aboveWell")))
            )
            self._move_liquid(
                kind, pipette, float(command.get("volume") or 0), is_air=is_air
            )
        return self._result()

    def _move_liquid(
        self, kind: str, pipette: str, volume: float, *, is_air: bool
    ) -> None:
        place = self.location.get(pipette)
        if kind in ("pickUpTip", "dropTip", "dropTipInPlace"):
            self.tips.pop(pipette, None)
        elif is_air:
            for tip in self._tips(pipette):
                tip.push({AIR: volume})
        elif kind in ("aspirate", "aspirateInPlace") and place:
            self.aspirate(pipette, place, volume)
        elif kind in ("dispense", "dispenseInPlace"):
            self.dispense(pipette, place, volume)
        elif kind in ("blowout", "blowOutInPlace"):
            self.dispense(pipette, place, float("inf"))

    def _load_liquid(self, command: dict[str, Any]) -> None:
        labware = str(command.get("labwareId") or "")
        liquid = str(command.get("liquidId") or "")
        for well, volume in (command.get("volumeByWell") or {}).items():
            place = (labware, well)
            if liquid == "EMPTY" or not labware:
                self.wells[place] = {}
                continue
            self.wells[place] = {liquid: float(volume or 0)}
            self.source_wells[liquid].append(place)

    def _result(self) -> TrackingResult:
        notes = []
        if self.overdrawn:
            notes.append(
                f"{len(self.overdrawn)} well(s) are drawn from beyond the volume the "
                "protocol put or declared there; the excess was counted as the same "
                "liquid."
            )
        for labware in sorted(self.off_labware):
            name = (self.definitions.get(labware) or {}).get("display_name") or labware
            notes.append(
                f"Some channels of a multichannel pipette reach no well of “{name}”; "
                "they were counted as drawing air."
            )
        return TrackingResult(
            wells={
                place: {k: v for k, v in contents.items() if v > 1e-3}
                for place, contents in self.wells.items()
            },
            received=self.received,
            source_wells=dict(self.source_wells),
            transfers=self.transfers,
            notes=notes,
        )


def track(
    analysis: dict[str, Any], air_aspirates: list[int], aspirate_count: int
) -> TrackingResult:
    """Replay a compacted analysis (see ``deploy/opentrons/worker.py``).

    ``air_aspirates`` are positions in the simulator's run log. They are only
    used when that log has as many aspirates as the analysis, so a mismatch
    cannot turn the wrong step into air.
    """
    total = sum(c.get("type") == "aspirate" for c in analysis.get("commands") or [])
    matches = total == aspirate_count
    tracker = _Tracker(analysis, set(air_aspirates) if matches else set())
    result = tracker.run()
    if air_aspirates and not matches:
        result.notes.append(
            "Air gaps could not be matched to the analysis, so some volumes may "
            "include air."
        )
    return result
