"""No declared liquids; the variables say what the wells hold."""

metadata = {"protocolName": "Named wells", "apiLevel": "2.15"}


def run(ctx):
    tips = ctx.load_labware("opentrons_96_tiprack_300ul", 1)
    rack = ctx.load_labware("opentrons_24_tuberack_nest_1.5ml_snapcap", 2)
    assay = ctx.load_labware("corning_96_wellplate_360ul_flat", 3)
    p300 = ctx.load_instrument("p300_single_gen2", "left", tip_racks=[tips])
    enzyme, nadh = rack["A1"], rack["A2"]
    reagents = {"buffer": rack["A3"]}
    substrates = rack.rows()[1][:2]
    for source in [enzyme, nadh, reagents["buffer"], *substrates, rack["D6"]]:
        p300.transfer(30, source, assay["A1"])
