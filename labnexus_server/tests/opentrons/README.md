Protocols and the simulator's real answer for each (`simulated.json`, from
`labnexus_opentrons`, opentrons 9.0.0), so the tests need no sidecar.
`designer_v8.json` is Opentrons' own fixture (`shared-data/protocol/fixtures/8/simpleV8.json`, Apache-2.0).

Regenerate after changing `deploy/opentrons/worker.py` or a protocol: POST
`{"file_name", "protocol"}` to `/simulate` for each file and store the answers
keyed by file name.
