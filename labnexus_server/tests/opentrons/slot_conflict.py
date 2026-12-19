"""Two pieces of labware in one slot: fails simulation."""

metadata = {"protocolName": "Broken"}
requirements = {"robotType": "OT-2", "apiLevel": "2.15"}


def run(ctx):
    ctx.load_labware("opentrons_96_tiprack_300ul", 1)
    ctx.load_labware("corning_96_wellplate_360ul_flat", 1)
