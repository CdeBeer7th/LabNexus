"""Flex: full column, then a single nozzle of the 8-channel, with air gaps."""

from opentrons.protocol_api import SINGLE

requirements = {"robotType": "Flex", "apiLevel": "2.20"}
metadata = {"protocolName": "Flex partial"}


def run(ctx):
    ctx.load_trash_bin("A3")
    tips = ctx.load_labware("opentrons_flex_96_tiprack_200ul", "C2")
    tips2 = ctx.load_labware("opentrons_flex_96_tiprack_200ul", "B3")
    reservoir = ctx.load_labware("nest_1_reservoir_195ml", "D1")
    plate = ctx.load_labware("corning_96_wellplate_360ul_flat", "B1")
    p = ctx.load_instrument("flex_8channel_1000", "left", tip_racks=[tips])
    p.pick_up_tip()
    p.aspirate(50, reservoir["A1"])
    p.dispense(50, plate["A1"])
    p.drop_tip()
    p.transfer(40, reservoir["A1"], plate["A2"], air_gap=10)
    p.configure_nozzle_layout(style=SINGLE, start="H1")
    p.pick_up_tip(tips2["A1"])
    p.aspirate(25, plate["B1"])
    p.air_gap(5)
    p.dispense(30, plate["C5"])
    p.blow_out(plate["C5"])
    p.drop_tip()
