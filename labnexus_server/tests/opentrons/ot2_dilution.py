"""Declared liquids, an 8-channel serial dilution and a temperature module."""

metadata = {"protocolName": "Serial dilution", "author": "Lab"}
requirements = {"robotType": "OT-2", "apiLevel": "2.19"}


def add_parameters(parameters):
    parameters.add_int(
        variable_name="cols",
        display_name="Columns",
        default=3,
        minimum=1,
        maximum=10,
        description="Dilution steps",
    )


def run(ctx):
    tips = ctx.load_labware("opentrons_96_tiprack_300ul", 1)
    reservoir = ctx.load_labware("nest_12_reservoir_15ml", 2)
    module = ctx.load_module("temperature module gen2", 3)
    plate = module.load_labware("corning_96_wellplate_360ul_flat")
    buffer = ctx.define_liquid("Buffer", "50 mM Tris pH 7.5", "#0000FF")
    nadh = ctx.define_liquid("NADH", "2 mM NADH", "#FF0000")
    reservoir["A1"].load_liquid(buffer, 10000)
    reservoir["A2"].load_liquid(nadh, 5000)
    m300 = ctx.load_instrument("p300_multi_gen2", "right", tip_racks=[tips])
    module.set_temperature(37)
    row, n = plate.rows()[0], ctx.params.cols
    m300.transfer(100, reservoir["A1"], row[1 : n + 1])
    m300.transfer(200, reservoir["A2"], row[0])
    m300.transfer(100, row[0:n], row[1 : n + 1], mix_after=(3, 50))
    ctx.delay(minutes=5, msg="Incubate")
