"""Simulate ONE Opentrons protocol, then exit. Runs uploaded code.

Simulating a protocol means executing it: an Opentrons protocol is an ordinary
Python program. This script is therefore only ever started by ``server.py``, as
a fresh process under a uid of its own inside a container with no network, and
nothing it returns is trusted by the API (see ``opentrons_bridge/report.py``).

Job on stdin (JSON): ``{"file_name", "protocol", "labware": {name: text}}``.
Result on stdout (JSON): the verdict and run log of ``opentrons.simulate``, plus
a compacted copy of the Protocol Engine's analysis -- the run log is prose, the
analysis has the labware, liquids and per-command wells and volumes.
"""

import ast
import json
import os
import resource
import sys
import tempfile
from pathlib import Path

MAX_RUN_LOG = 5_000
MAX_COMMANDS = 60_000
MAX_VARIABLES = 2_000

#: The command parameters the API reads; everything else is dropped here, which
#: keeps a full-plate protocol at kilobytes instead of tens of megabytes.
KEEP_PARAMS = (
    "pipetteId",
    "labwareId",
    "wellName",
    "volume",
    "liquidId",
    "volumeByWell",
    "configurationParams",
    "moduleId",
    "celsius",
    "blockTargetTemp",
    "rpm",
    "seconds",
    "message",
)


def limit_resources() -> None:
    """Cap this process before any uploaded code runs (hard limits stick)."""
    for name, value in (
        (resource.RLIMIT_AS, 2 * 1024**3),
        (resource.RLIMIT_CPU, int(os.environ.get("SIMULATOR_TIMEOUT", "60"))),
        (resource.RLIMIT_FSIZE, 32 * 1024**2),
        (resource.RLIMIT_NPROC, 64),
        (resource.RLIMIT_NOFILE, 256),
        (resource.RLIMIT_CORE, 0),
    ):
        resource.setrlimit(name, (value, value))


def describe(error: BaseException) -> dict:
    """Reduce an exception to what a user can act on."""
    occurrences = getattr(error, "args", ())
    if occurrences and isinstance(occurrences[0], list):
        # ProtocolEngineExecuteError carries ErrorOccurrence models.
        detail = "; ".join(
            str(getattr(e, "detail", e) or getattr(e, "errorType", ""))
            for e in occurrences[0]
        )
    else:
        detail = str(error)
    return {"type": type(error).__name__, "detail": detail[:4_000]}


def simulate(protocol: Path, labware_dir: Path | None) -> dict:
    """The verdict: ``opentrons.simulate.simulate`` on the file."""
    from opentrons import simulate as ot_simulate

    try:
        with protocol.open("rb") as handle:
            run_log, _ = ot_simulate.simulate(
                handle,
                protocol.name,
                custom_labware_paths=[str(labware_dir)] if labware_dir else None,
            )
    except NotImplementedError as error:
        # Protocol Designer JSON, schema 6+: the simulate API cannot read it.
        return {"ok": False, "supported": False, "error": describe(error)}
    except BaseException as error:  # noqa: BLE001 - uploaded code raises anything
        return {"ok": False, "supported": True, "error": describe(error)}

    # An air gap is logged as "Air gap of 10 uL" and then, one level deeper, as
    # an ordinary aspirate. Analyses of apiLevel < 2.14 carry no trace of it, so
    # remember which aspirates (by order) drew air rather than liquid.
    air: list[int] = []
    aspirates = 0
    previous = ""
    for entry in run_log:
        text = str(entry["payload"].get("text", ""))
        if text.startswith("Aspirating"):
            if previous.startswith("Air gap"):
                air.append(aspirates)
            aspirates += 1
        previous = text
    return {
        "ok": True,
        "supported": True,
        "run_log": [
            {"level": e["level"], "text": str(e["payload"].get("text", ""))[:500]}
            for e in run_log[:MAX_RUN_LOG]
        ],
        "run_log_length": len(run_log),
        "air_aspirates": air,
        "aspirate_count": aspirates,
    }


def compact_definition(definition: dict) -> dict:
    """Names, capacity and well geometry of a labware definition."""
    parameters = definition.get("parameters", {})
    is_tiprack = bool(parameters.get("isTiprack"))
    wells = {}
    if not is_tiprack:
        for name, well in definition.get("wells", {}).items():
            radius = (well.get("diameter") or 0) / 2
            wells[name] = [
                well["x"],
                well["y"],
                (well.get("xDimension") or 2 * radius) / 2,
                (well.get("yDimension") or 2 * radius) / 2,
                well.get("totalLiquidVolume", 0),
            ]
    return {
        "display_name": definition.get("metadata", {}).get("displayName"),
        "category": definition.get("metadata", {}).get("displayCategory"),
        "brand": definition.get("brand", {}).get("brand"),
        "namespace": definition.get("namespace"),
        "version": definition.get("version"),
        "is_tiprack": is_tiprack,
        "quirks": parameters.get("quirks") or [],
        "wells": wells,
    }


class Variables:
    """The names ``run`` gives to its wells and labware.

    A protocol that declares no liquids usually still says what a well holds:
    ``enzyme = rack["A1"]``. The locals are read when ``run`` returns, so
    unpacking, slices and computed wells all work. Loop variables are ignored,
    since they name a step and not a liquid.
    """

    def __init__(self, protocol: Path) -> None:
        self.file = protocol.name
        self.labware: list[tuple[str | None, str, str, str]] = []
        self.wells: list[tuple[int, str, str]] = []
        self.assigned: set[str] = set()
        try:
            tree = ast.parse(protocol.read_text())
        except (SyntaxError, ValueError, RecursionError):
            return
        for node in ast.walk(tree):
            if isinstance(node, ast.Assign):
                targets = node.targets
            elif isinstance(node, (ast.AnnAssign, ast.NamedExpr)):
                targets = [node.target]
            else:
                continue
            self.assigned |= {
                n.id for t in targets for n in ast.walk(t) if isinstance(n, ast.Name)
            }

    def __enter__(self) -> "Variables":
        events = sys.monitoring.events
        sys.monitoring.use_tool_id(sys.monitoring.PROFILER_ID, "variables")
        sys.monitoring.register_callback(
            sys.monitoring.PROFILER_ID, events.PY_RETURN, self._returned
        )
        sys.monitoring.set_events(sys.monitoring.PROFILER_ID, events.PY_RETURN)
        return self

    def __exit__(self, *_: object) -> None:
        sys.monitoring.set_events(sys.monitoring.PROFILER_ID, 0)
        sys.monitoring.free_tool_id(sys.monitoring.PROFILER_ID)

    def _returned(self, code, _offset: int, _value: object) -> object:  # noqa: ANN001
        if code.co_qualname == "run" and Path(code.co_filename).name == self.file:
            try:
                self._read(dict(sys._getframe(1).f_locals))
            except Exception:  # noqa: BLE001, S110 - names are a convenience
                pass
        return sys.monitoring.DISABLE  # this return is never reported again

    def _read(self, found: dict) -> None:
        from opentrons.protocol_api.labware import Labware, Well

        found = {k: v for k, v in found.items() if k in self.assigned}
        single, keyed, listed = [], [], []
        for name, value in found.items():
            if isinstance(value, Labware):
                self._labware(value, name)
            elif isinstance(value, Well):
                single.append((value, name))
            elif isinstance(value, dict):
                keyed += [
                    (well, key)
                    for key, well in value.items()
                    if isinstance(well, Well)
                    and isinstance(key, str)
                    and key != well.well_name
                ]
            elif isinstance(value, (list, tuple)):
                wells = [w for w in value if isinstance(w, Well)]
                listed += [
                    (well, name if len(wells) == 1 else f"{name}_{i}")
                    for i, well in enumerate(wells, 1)
                ]
        # The most specific name of a well comes first and wins.
        for well, name in (*single, *keyed, *listed)[:MAX_VARIABLES]:
            self.wells.append((self._labware(well.parent, ""), well.well_name, name))

    def _labware(self, labware, name: str) -> int:  # noqa: ANN001
        # Below apiLevel 2.14 a labware has no engine id, only a place.
        engine_id = getattr(labware._core, "labware_id", None)
        slot = "" if engine_id else str(labware.parent)
        if not engine_id and not isinstance(labware.parent, str):
            slot = str(getattr(labware.parent, "parent", ""))
        self.labware.append((engine_id, labware.load_name, slot, name))
        return len(self.labware) - 1

    def resolve(self, raw: dict) -> dict:
        """Names by the labware ids of the analysis."""
        slots = {m["id"]: (m.get("location") or {}) for m in raw["modules"]}
        by_place = {}
        for item in raw["labware"]:
            place = item.get("location")
            if isinstance(place, dict):
                place = slots.get(place.get("moduleId"), place)
                by_place[item["loadName"], str(place.get("slotName"))] = item["id"]
        ids = [i or by_place.get((load, slot)) for i, load, slot, _ in self.labware]
        labware: dict[str, str] = {}
        for labware_id, (*_, name) in zip(ids, self.labware, strict=True):
            if labware_id and name:
                labware.setdefault(labware_id, name[:200])
        wells: dict[str, dict[str, str]] = {}
        for index, well, name in self.wells:
            if ids[index]:
                wells.setdefault(ids[index], {}).setdefault(well, name[:200])
        return {"labware": labware, "wells": wells}


def analyze(files: list[Path], out: Path) -> dict:
    """The structure: the Protocol Engine's analysis, compacted."""
    from opentrons.cli.analyze import analyze as ot_analyze

    variables = Variables(files[0])
    try:
        with variables:
            ot_analyze(
                ["--json-output", str(out), *map(str, files)], standalone_mode=False
            )
    except SystemExit:
        pass
    except BaseException as error:  # noqa: BLE001
        return {"error": describe(error)}
    if not out.exists() or not out.stat().st_size:
        return {"error": {"type": "AnalysisError", "detail": "no analysis produced"}}
    raw = json.loads(out.read_text())

    definitions: dict[str, dict] = {}
    commands = []
    for command in raw["commands"]:
        params = command.get("params", {})
        result = command.get("result") or {}
        if "definition" in result and "labwareId" in result:
            definitions[result["labwareId"]] = compact_definition(result["definition"])
        location = params.get("wellLocation") or {}
        kept = {k: params[k] for k in KEEP_PARAMS if params.get(k) is not None}
        if (
            location.get("origin") == "top"
            and (location.get("offset") or {}).get("z", 0) > 0
        ):
            kept["aboveWell"] = True
        commands.append(
            {"type": command["commandType"], "status": command["status"], **kept}
        )
    return {
        "result": raw["result"],
        "errors": [
            {"type": e.get("errorType"), "detail": str(e.get("detail", ""))[:4_000]}
            for e in raw["errors"]
        ],
        "config": raw["config"],
        "metadata": raw["metadata"],
        "robot_type": raw["robotType"],
        "parameters": raw["runTimeParameters"],
        "labware": raw["labware"],
        "definitions": definitions,
        "pipettes": raw["pipettes"],
        "modules": raw["modules"],
        "liquids": raw["liquids"],
        "variables": variables.resolve(raw),
        "commands": commands[:MAX_COMMANDS],
        "command_count": len(commands),
    }


def main() -> None:
    """Read a job, run it, write the result to the original stdout."""
    limit_resources()
    job = json.load(sys.stdin)

    # Keep the result channel private; the protocol's own prints go nowhere.
    results = os.fdopen(os.dup(1), "w")
    null = os.open(os.devnull, os.O_RDWR)
    for fd in (0, 1, 2):
        os.dup2(null, fd)

    root = Path(tempfile.mkdtemp(prefix="protocol-"))
    os.environ["HOME"] = os.environ["OT_API_CONFIG_DIR"] = str(root)
    protocol = root / Path(job["file_name"]).name
    protocol.write_text(job["protocol"])
    labware_dir = None
    labware_files = []
    if job.get("labware"):
        labware_dir = root / "labware"
        labware_dir.mkdir()
        for name, text in job["labware"].items():
            path = labware_dir / Path(name).name
            path.write_text(text)
            labware_files.append(path)

    from importlib.metadata import version

    result = {
        "engine_version": version("opentrons"),
        "simulate": simulate(protocol, labware_dir),
        "analysis": analyze([protocol, *labware_files], root / "analysis.json"),
    }
    json.dump(result, results)
    results.flush()
    os._exit(0)  # do not wait for threads the protocol may have left behind


if __name__ == "__main__":
    main()
