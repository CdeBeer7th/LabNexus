# Opentrons protocol simulator

An Opentrons protocol is a Python program, and simulating it means running it.
This container does that for the API, so uploaded code never runs in the API
process or anywhere that can reach the database, secrets or network.

`server.py` starts one `worker.py` process per protocol. The worker runs
`opentrons.simulate` for the verdict, plus the Protocol Engine analysis for the
labware, liquids, wells and volumes. It also reads the local variables of `run` to
learn what the author calls each well and labware. Protocol Designer JSON files are not
supported by `opentrons.simulate`; for those the analysis gives the verdict.

## Isolation

| Layer | Setting |
|-------|---------|
| Network | None (`network_mode: none`). The API connects through a unix socket in the `opentrons-socket` volume |
| Filesystem | Read-only root, 256 MB tmpfs on `/tmp`. The socket directory is `0700 root` |
| Privileges | All capabilities dropped except `SETUID`/`SETGID`, `no-new-privileges` |
| Between jobs | Each protocol gets its own uid. Afterwards all processes and files of that uid are removed; `init: true` reaps orphans |
| Resources | Container: 1 GB memory, 2 CPUs, 256 pids. Worker: rlimits on memory, CPU time, file size, processes and open files |

The API treats the worker's answer as untrusted input, because the protocol
could have written it (`labnexus_server/opentrons_bridge/report.py`).

Keep these settings. In particular, do not put this service on a Docker network
or mount anything else into it.

## Version

`opentrons` is pinned to 9.0.0, the last release whose simulator accepts OT-2
protocols; from 9.1 on they are refused. It covers Flex up to API level 2.28. A
protocol that needs a newer level is reported as unverified, not invalid.
The image uses Python 3.12 because `opentrons` needs `numpy<2`.

After editing `requirements.in`:

```bash
uv pip compile --generate-hashes --python-version 3.12 \
  deploy/opentrons/requirements.in -o deploy/opentrons/requirements.txt
```

The same version is in the API's `dev` dependency group, for writing protocols
and running `uv run opentrons_simulate protocol.py`. That runs the protocol on your
machine without a sandbox, so only use it on protocols you trust. The app must not
import `opentrons`; production images are built without the dev group.

When bumping, change `requirements.in`, the `dev` group and
`[[tool.uv.dependency-metadata]]` in `pyproject.toml` together.

## Settings

| Variable | Default | Purpose |
|----------|---------|---------|
| `SIMULATOR_LISTEN` | `unix:/run/opentrons/simulator.sock` | `unix:/path` or `tcp:host:port` |
| `SIMULATOR_TIMEOUT` | `60` | Seconds allowed per protocol |
| `SIMULATOR_CONCURRENCY` | `2` | Protocols simulated at once. Others wait half the timeout, then get "busy" |

The API waits `LABNEXUS_SERVER_OPENTRONS_SIMULATOR_TIMEOUT` (100 s). Keep it above
1.5 x `SIMULATOR_TIMEOUT`.

## With a natively running API

The socket volume is not reachable from the host, so publish a local port. This
container then has network access, so only simulate protocols you trust. Its
health check looks for the socket and will report unhealthy.

```bash
docker build -t labnexus_opentrons deploy/opentrons
docker run --rm --init --read-only --tmpfs /tmp:mode=1777 \
  --cap-drop ALL --cap-add SETUID --cap-add SETGID \
  --security-opt no-new-privileges --memory 1g --pids-limit 256 \
  -e SIMULATOR_LISTEN=tcp:0.0.0.0:8100 -p 127.0.0.1:8100:8100 labnexus_opentrons
# .env: LABNEXUS_SERVER_OPENTRONS_SIMULATOR_URL=http://127.0.0.1:8100
```
