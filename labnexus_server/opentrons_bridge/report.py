"""What LabNexus keeps and shows about one Opentrons protocol.

The simulator executes uploaded code, so everything it returns is treated as
user input: it is read field by field into a bounded model, never stored as is.
"""

from __future__ import annotations

import ast
import json
import re
from collections import Counter
from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from labnexus_server.opentrons_bridge.tracking import (
    TrackingResult,
    track,
)

MAX_WELLS = 20_000
MAX_RUN_LOG = 5_000

#: The sidecar's own failures (``server.py``) and the client's.
FAILURES = {
    "timeout": "The protocol did not finish simulating in the time allowed.",
    "crashed": "The simulation stopped unexpectedly, so there is no verdict.",
    "busy": "The simulator is busy. Check the protocol again in a moment.",
    "unavailable": "The protocol simulator could not be reached.",
}


class _Model(BaseModel):
    model_config = ConfigDict(extra="ignore")


class Verdict(_Model):
    """Whether Opentrons' own software accepts the protocol."""

    status: Literal["valid", "invalid", "unverified"]
    #: ``simulate`` is ``opentrons.simulate``; ``analysis`` is the Protocol
    #: Engine analysis, used for Protocol Designer files the former cannot read.
    method: Literal["simulate", "analysis"] | None = None
    message: str
    error_type: str | None = None
    engine_version: str | None = None
    checked_at: str


class RunParameter(_Model):
    """A runtime parameter and the value the simulation used (its default)."""

    name: str
    description: str | None = None
    value: str
    unit: str | None = None


class Labware(_Model):
    """A piece of labware on the deck."""

    id: str
    name: str
    load_name: str | None = None
    label: str | None = None
    location: str | None = None
    category: str | None = None
    brand: str | None = None
    #: Largest well, µL.
    well_capacity: float | None = None
    #: Set when the labware sits on a module held at one temperature, °C.
    temperature: float | None = None
    #: Name of the protocol variable holding it.
    variable: str | None = None


class Pipette(_Model):
    """A mounted pipette."""

    name: str
    mount: str


class HardwareModule(_Model):
    """A hardware module."""

    model: str
    location: str | None = None
    temperatures: list[float] = Field(default_factory=list)


class Source(_Model):
    """A liquid entering the protocol: declared, or known only by position."""

    key: str
    name: str
    description: str | None = None
    color: str | None = None
    declared: bool
    #: Name of the protocol variable holding the well, if not declared.
    variable: str | None = None
    #: Default species name: the declared name, the variable, or the position.
    suggested_name: str | None = None
    labware_id: str | None = None
    wells: list[str] = Field(default_factory=list)


class Well(_Model):
    """Final contents of a destination well: source key -> µL."""

    contents: dict[str, float]
    volume: float


class Plate(_Model):
    """Destination labware with the wells the protocol filled."""

    labware_id: str
    wells: dict[str, Well]


class Transfer(_Model):
    """Total moved between two pieces of labware."""

    source: str
    destination: str
    volume: float
    count: int


class LogLine(_Model):
    """One line of the simulated run log."""

    level: int
    text: str


class ProtocolReport(_Model):
    """Everything shown for a protocol; stored as the file's parsed state."""

    kind: Literal["opentrons-protocol"] = "opentrons-protocol"
    verdict: Verdict
    name: str
    author: str | None = None
    description: str | None = None
    extra_metadata: dict[str, str] = Field(default_factory=dict)
    protocol_type: Literal["python", "json"]
    api_level: str | None = None
    robot: str | None = None
    parameters: list[RunParameter] = Field(default_factory=list)
    labware: list[Labware] = Field(default_factory=list)
    pipettes: list[Pipette] = Field(default_factory=list)
    modules: list[HardwareModule] = Field(default_factory=list)
    sources: list[Source] = Field(default_factory=list)
    plates: list[Plate] = Field(default_factory=list)
    transfers: list[Transfer] = Field(default_factory=list)
    command_counts: dict[str, int] = Field(default_factory=dict)
    command_count: int = 0
    #: Programmed delays, seconds.
    delay_seconds: float = 0
    run_log: list[LogLine] = Field(default_factory=list)
    run_log_length: int = 0
    custom_labware: list[str] = Field(default_factory=list)
    notes: list[str] = Field(default_factory=list)


def _text(value: Any, limit: int = 500) -> str | None:
    if value is None:
        return None
    text = str(value).replace("\0", "").strip()
    return text[:limit] or None


def _number(value: Any) -> float | None:
    return float(value) if isinstance(value, int | float) else None


# ── without executing anything ──────────────────────────────────────────────


def _literal_dicts(source: str) -> dict[str, Any]:
    """``metadata`` and ``requirements`` of a Python protocol, if literal.

    The Opentrons API requires both to be plain literals, so reading them never
    needs the protocol to run.
    """
    found: dict[str, Any] = {}
    try:
        tree = ast.parse(source)
        for node in tree.body:
            if isinstance(node, ast.Assign):
                names = [t.id for t in node.targets if isinstance(t, ast.Name)]
            elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
                names = [node.target.id]
            else:
                continue
            if node.value is None or not {"metadata", "requirements"} & set(names):
                continue
            try:
                value = ast.literal_eval(node.value)
            except ValueError, TypeError:
                continue
            if isinstance(value, dict):
                found[names[0]] = value
    except SyntaxError, ValueError, RecursionError, MemoryError:
        pass
    return found


def read_static(
    file_name: str, text: str
) -> tuple[Literal["python", "json"], dict[str, Any]]:
    """Protocol type and declared metadata, read without running the file."""
    if file_name.lower().endswith(".json"):
        try:
            data = json.loads(text)
        except ValueError, RecursionError:
            return "json", {}
        if not isinstance(data, dict):
            return "json", {}
        robot = data.get("robot")
        return "json", {
            "metadata": data.get("metadata") or {},
            "requirements": {
                "robotType": robot.get("model") if isinstance(robot, dict) else None
            },
        }
    return "python", _literal_dicts(text)


def looks_like_protocol(file_name: str, text: str) -> bool:
    """Cheap check that a file is worth simulating at all."""
    if file_name.lower().endswith(".json"):
        try:
            data = json.loads(text)
        except ValueError, RecursionError:
            return False
        return isinstance(data, dict) and (
            "commands" in data
            or "designerApplication" in data
            or "opentrons" in str(data.get("$otSharedSchema", "")).lower()
        )
    return bool(re.search(r"^\s*(async\s+)?def\s+run\s*\(|opentrons", text, re.M))


# ── verdict ─────────────────────────────────────────────────────────────────


def _clean_detail(detail: str) -> str:
    """Drop the wrapper names Opentrons puts in front of the real message."""
    return re.sub(
        r"(ProtocolCommandFailedError( \[line \d+\])?: )?Error 4000 GENERAL_ERROR "
        r"\((\w+)\): ",
        lambda m: f"{m[2].strip().strip('[]').capitalize()}: " if m[2] else "",
        detail,
    ).strip()


def _verdict(raw: dict[str, Any]) -> Verdict:
    now = datetime.now(UTC).isoformat(timespec="seconds")
    version = _text(raw.get("engine_version"), 40)
    failure = raw.get("failure")
    if failure:
        kind = failure if failure in FAILURES else "crashed"
        return Verdict(
            status="unverified",
            message=FAILURES[kind],
            error_type=kind,
            checked_at=now,
        )

    simulate = raw.get("simulate") or {}
    analysis = raw.get("analysis") or {}
    if simulate.get("ok") is True:
        return Verdict(
            status="valid",
            method="simulate",
            message="The protocol runs to the end in the Opentrons simulator.",
            engine_version=version,
            checked_at=now,
        )

    method: Literal["simulate", "analysis"] = "simulate"
    error = simulate.get("error") or {}
    if simulate.get("supported") is False:
        method = "analysis"
        if analysis.get("result") == "ok":
            return Verdict(
                status="valid",
                method=method,
                message=(
                    "The protocol passes Opentrons protocol analysis. The simulate "
                    "API does not read Protocol Designer files, so analysis was "
                    "used instead."
                ),
                engine_version=version,
                checked_at=now,
            )
        errors = analysis.get("errors") or [analysis.get("error") or {}]
        error = errors[0] or {}

    detail = _clean_detail(_text(error.get("detail"), 4_000) or "")
    error_type = _text(error.get("type"), 120)
    too_new = "not supported by this robot software" in detail or re.search(
        r"API version \S+ is not supported", detail
    )
    if too_new:
        return Verdict(
            status="unverified",
            method=method,
            message=(
                f"This protocol needs a newer Opentrons release than the {version} "
                "simulator on this server, so it could not be checked."
            ),
            error_type=error_type,
            engine_version=version,
            checked_at=now,
        )
    return Verdict(
        status="invalid",
        method=method,
        message=detail or f"The simulation failed with {error_type or 'an error'}.",
        error_type=error_type,
        engine_version=version,
        checked_at=now,
    )


# ── assembly ────────────────────────────────────────────────────────────────


def _location(
    raw: Any,
    modules: dict[str, HardwareModule],
    labware: dict[str, Any],
    depth: int = 0,
) -> tuple[str | None, str | None]:
    """(human-readable location, module id) of a deck location."""
    if isinstance(raw, str):
        return "Off deck" if raw == "offDeck" else raw, None
    if not isinstance(raw, dict) or depth > 8:
        return None, None
    if raw.get("slotName") or raw.get("addressableAreaName"):
        slot = _text(raw.get("slotName"), 20)
        area = _text(raw.get("addressableAreaName"), 60)
        return f"Slot {slot}" if slot else area, None
    if raw.get("moduleId"):
        module_id = str(raw["moduleId"])
        module = modules.get(module_id)
        if module is None:
            return "Module", None
        return f"{module.model}, {module.location}", module_id
    if raw.get("labwareId"):
        below = labware.get(str(raw["labwareId"])) or {}
        return _location(below.get("location"), modules, labware, depth + 1)
    return None, None


_TEMPERATURE_COMMANDS = {
    "temperatureModule/setTargetTemperature": "celsius",
    "heaterShaker/setTargetTemperature": "celsius",
    "thermocycler/setTargetBlockTemperature": "blockTargetTemp",
}


def _module_temperatures(commands: list[dict[str, Any]]) -> dict[str, list[float]]:
    out: dict[str, list[float]] = {}
    for command in commands:
        field = _TEMPERATURE_COMMANDS.get(command.get("type", ""))
        value = _number(command.get(field)) if field else None
        if value is not None and command.get("status") == "succeeded":
            values = out.setdefault(str(command.get("moduleId")), [])
            if value not in values and len(values) < 50:
                values.append(value)
    return out


def _sources(
    tracked: TrackingResult,
    liquids: list[dict[str, Any]],
    labware: dict[str, Labware],
    variables: dict[str, dict[str, str]],
) -> list[Source]:
    declared = {str(x.get("id")): x for x in liquids}
    used = {key for contents in tracked.wells.values() for key in contents}
    out = []
    for key, places in tracked.source_wells.items():
        liquid = declared.get(key)
        # Wells that were drawn from but whose liquid went nowhere (a mix in an
        # untouched well, a tip rinse) are not inputs of any reaction.
        if liquid is None and key not in used:
            continue
        home = labware.get(places[0][0]) if places else None
        wells = [well for _, well in places]
        variable = None
        if liquid:
            name = suggested = _text(liquid.get("displayName"), 200) or "Liquid"
        else:
            name = f"{home.label or home.name if home else 'Labware'} {wells[0]}"
            variable = _text((variables.get(places[0][0]) or {}).get(wells[0]), 200)
            holder = home and (home.label or home.variable)
            suggested = variable or (f"{holder} {wells[0]}" if holder else name)
        out.append(
            Source(
                key=key,
                name=name,
                variable=variable,
                suggested_name=suggested[:200],
                description=_text(liquid.get("description"), 1_000) if liquid else None,
                color=(
                    c
                    if liquid
                    and re.fullmatch(
                        r"#[0-9A-Fa-f]{6}", c := str(liquid.get("displayColor") or "")
                    )
                    else None
                ),
                declared=liquid is not None,
                labware_id=places[0][0] if places else None,
                wells=wells[:384],
            )
        )
    return out


def _plates(
    tracked: TrackingResult, analysis: dict[str, Any]
) -> tuple[list[Plate], list[str]]:
    definitions = analysis.get("definitions") or {}
    plates: dict[str, dict[str, Well]] = {}
    overfull: dict[str, list[str]] = {}
    for labware_id, well in list(tracked.received)[:MAX_WELLS]:
        contents = tracked.wells.get((labware_id, well)) or {}
        volume = sum(contents.values())
        if volume <= 0:
            continue  # emptied again: an intermediate, not a destination
        plates.setdefault(labware_id, {})[well] = Well(
            contents={k: round(v, 3) for k, v in contents.items()},
            volume=round(volume, 3),
        )
        definition = definitions.get(labware_id) or {}
        capacity = (definition.get("wells") or {}).get(well, [0] * 5)[4]
        if capacity and volume > capacity + 0.01:
            overfull.setdefault(labware_id, []).append(well)
    notes = [
        f"“{(definitions.get(i) or {}).get('display_name') or i}”: "
        f"{len(wells)} well(s) end up above their capacity "
        f"({', '.join(sorted(wells, key=well_order)[:6])}"
        f"{'…' if len(wells) > 6 else ''})."
        for i, wells in overfull.items()
    ]
    return [
        Plate(labware_id=i, wells={w: wells[w] for w in sorted(wells, key=well_order)})
        for i, wells in plates.items()
    ], notes


def well_order(well: str) -> tuple[str, int]:
    """Sort key: row, then column number."""
    match = re.fullmatch(r"([A-Z]+)(\d+)", well)
    return (match[1], int(match[2])) if match else (well, 0)


def build_report(
    file_name: str, text: str, labware_names: list[str], raw: dict[str, Any]
) -> ProtocolReport:
    """Combine the file's own metadata with the simulator's result.

    Never raises on odd simulator output: what cannot be interpreted is left
    out, with a note. CPU-bound; call through ``run_blocking``.
    """
    protocol_type, static = read_static(file_name, text)
    verdict = _verdict(raw)
    found = raw.get("analysis")
    analysis: dict[str, Any] = found if isinstance(found, dict) else {}
    metadata = analysis.get("metadata") or static.get("metadata") or {}
    requirements = static.get("requirements") or {}
    metadata = metadata if isinstance(metadata, dict) else {}

    api_level: str | None
    api = (analysis.get("config") or {}).get("apiVersion")
    if isinstance(api, list) and api:
        api_level = ".".join(str(part) for part in api[:2])
    else:
        api_level = _text(requirements.get("apiLevel") or metadata.get("apiLevel"), 20)
    robot = str(analysis.get("robot_type") or requirements.get("robotType") or "")
    if robot:
        robot = "Flex" if "OT-3" in robot or "Flex" in robot else "OT-2"

    shown = {"protocolName", "author", "description", "apiLevel"}
    report = ProtocolReport(
        verdict=verdict,
        name=_text(metadata.get("protocolName"), 200)
        or file_name.rsplit(".", 1)[0][:200],
        author=_text(metadata.get("author"), 300),
        description=_text(metadata.get("description"), 5_000),
        extra_metadata={
            str(k)[:80]: _text(v, 300) or ""
            for k, v in list(metadata.items())[:30]
            if k not in shown and isinstance(v, str | int | float) and v != ""
        },
        protocol_type=protocol_type,
        api_level=api_level,
        robot=robot or None,
        custom_labware=labware_names,
    )
    if analysis.get("commands"):
        try:
            _add_structure(report, analysis, raw.get("simulate") or {})
        except (
            KeyError,
            TypeError,
            ValueError,
            AttributeError,
            IndexError,
            AssertionError,
        ):
            report.notes.append(
                "The simulation result could not be interpreted, so the deck and "
                "liquids are not shown."
            )
    return report


def _parameter_value(parameter: dict[str, Any]) -> str:
    value = parameter.get("value")
    if value is None:
        value = parameter.get("file")
    if parameter.get("type") == "int" and isinstance(value, float):
        value = int(value)  # the engine reports integers as floats
    return _text(value, 200) or ""


def _add_structure(
    report: ProtocolReport, analysis: dict[str, Any], simulate: dict[str, Any]
) -> None:
    """Fill the parts of ``report`` that come from the simulated run."""
    commands: list[dict[str, Any]] = analysis["commands"]
    definitions = analysis.get("definitions") or {}
    temperatures = _module_temperatures(commands)
    modules = {
        str(m["id"]): HardwareModule(
            model=_text(m.get("model"), 80) or "Module",
            location=_location(m.get("location"), {}, {})[0],
            temperatures=temperatures.get(str(m["id"]), []),
        )
        for m in analysis.get("modules") or []
    }
    variables = analysis.get("variables") or {}
    labware_variables = variables.get("labware") or {}
    raw_labware = {str(x["id"]): x for x in analysis.get("labware") or []}
    labware: dict[str, Labware] = {}
    for labware_id, item in raw_labware.items():
        definition = definitions.get(labware_id) or {}
        location, module_id = _location(item.get("location"), modules, raw_labware)
        held_at = modules[module_id].temperatures if module_id else []
        wells = (definition.get("wells") or {}).values()
        labware[labware_id] = Labware(
            id=labware_id,
            name=_text(definition.get("display_name") or item.get("loadName"), 200)
            or "Labware",
            load_name=_text(item.get("loadName"), 200),
            label=_text(item.get("displayName"), 200),
            location=location,
            category=_text(definition.get("category"), 60),
            brand=_text(definition.get("brand"), 120),
            well_capacity=max((w[4] for w in wells), default=0) or None,
            temperature=held_at[0] if len(held_at) == 1 else None,
            variable=_text(labware_variables.get(labware_id), 200),
        )

    tracked = track(
        analysis,
        [int(i) for i in simulate.get("air_aspirates") or []],
        int(simulate.get("aspirate_count") or 0),
    )
    plates, plate_notes = _plates(tracked, analysis)
    counts = Counter(_text(c.get("type"), 80) or "?" for c in commands)

    report.labware = list(labware.values())[:200]
    report.modules = list(modules.values())[:50]
    report.pipettes = [
        Pipette(
            name=_text(p.get("pipetteName"), 80) or "Pipette",
            mount=_text(p.get("mount"), 20) or "",
        )
        for p in analysis.get("pipettes") or []
    ][:10]
    report.parameters = [
        RunParameter(
            name=_text(p.get("displayName") or p.get("variableName"), 120) or "?",
            description=_text(p.get("description"), 300),
            value=_parameter_value(p),
            unit=_text(p.get("suffix"), 30),
        )
        for p in analysis.get("parameters") or []
    ][:200]
    report.sources = _sources(
        tracked, analysis.get("liquids") or [], labware, variables.get("wells") or {}
    )
    report.plates = plates
    report.transfers = [
        Transfer(source=a, destination=b, volume=round(v, 2), count=int(n))
        for (a, b), (v, n) in tracked.transfers.items()
    ]
    report.command_counts = dict(counts.most_common(60))
    report.command_count = int(analysis.get("command_count") or len(commands))
    report.delay_seconds = round(
        sum(
            _number(c.get("seconds")) or 0
            for c in commands
            if c.get("type") == "waitForDuration"
        ),
        1,
    )
    report.run_log = [
        LogLine(level=int(e.get("level") or 0), text=_text(e.get("text")) or "")
        for e in (simulate.get("run_log") or [])[:MAX_RUN_LOG]
    ]
    report.run_log_length = int(simulate.get("run_log_length") or 0)
    report.notes += [*tracked.notes, *plate_notes]
    if report.command_count > len(commands):
        report.notes.append(
            f"Only the first {len(commands)} of {report.command_count} commands were "
            "read, so the well contents are incomplete."
        )
    if report.parameters:
        report.notes.append(
            "The run used the default value of every runtime parameter. A run started "
            "with other values can differ."
        )


__all__ = [
    "ProtocolReport",
    "build_report",
    "looks_like_protocol",
    "read_static",
    "well_order",
]
