"""Liquid-class transfers use the in-place commands."""

requirements = {"robotType": "Flex", "apiLevel": "2.24"}
metadata = {"protocolName": "Liquid class"}


def run(ctx):
    ctx.load_trash_bin("A3")
    tips = ctx.load_labware("opentrons_flex_96_tiprack_200ul", "C2")
    reservoir = ctx.load_labware("nest_12_reservoir_15ml", "D1")
    plate = ctx.load_labware("corning_96_wellplate_360ul_flat", "D2")
    p = ctx.load_instrument("flex_1channel_1000", "left", tip_racks=[tips])
    p.transfer_with_liquid_class(
        liquid_class=ctx.get_liquid_class("water"),
        volume=50,
        source=[reservoir["A1"]] * 2,
        dest=plate.columns()[0][:2],
        new_tip="always",
    )
