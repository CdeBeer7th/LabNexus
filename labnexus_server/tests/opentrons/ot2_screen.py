"""Pre-2.14 API: no declared liquids, air gaps and mixing."""

from opentrons import protocol_api

metadata = {
    "protocolName": "Substrate screen",
    "author": "Ada Scientist <ada@example.org>",
    "description": "Substrate titration",
    "apiLevel": "2.10",
}


def run(protocol: protocol_api.ProtocolContext):
    tips = protocol.load_labware("opentrons_96_tiprack_300ul", 1)
    rack = protocol.load_labware(
        "opentrons_24_tuberack_eppendorf_1.5ml_safelock_snapcap", 8
    )
    plate = protocol.load_labware(
        "corning_96_wellplate_360ul_flat", 2, label="Assay plate"
    )
    p300 = protocol.load_instrument("p300_single_gen2", "left", tip_racks=[tips])
    p300.distribute(50, rack["A1"], plate.columns()[0], disposal_volume=10)
    for i, well in enumerate(plate.columns()[0]):
        p300.transfer(20 + 10 * i, rack["B1"], well, mix_after=(2, 40), air_gap=10)
