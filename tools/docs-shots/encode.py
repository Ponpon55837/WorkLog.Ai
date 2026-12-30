"""Assembles the animations in indexed colour, no larger than the committed file of the name.

`gif <frames dir> <out file> <committed dir>` or `sheet <locale dir> <out file>`.
"""
import glob
import os
import sys

from PIL import Image, ImageDraw, ImageFont, ImageSequence

COLOURS = (256, 128, 64, 32)


def indexed(path, colours):
    image = Image.open(path).convert("RGB")
    return image.quantize(colors=colours, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)


def write_within(out, committed, write):
    limit = os.path.getsize(committed) if os.path.exists(committed) else None
    for colours in COLOURS:
        write(colours)
        if limit is None or os.path.getsize(out) <= limit:
            return
    print(f"{out} is larger than {committed} even at {COLOURS[-1]} colours", file=sys.stderr)
    sys.exit(1)


def sheet(folder, out):
    """One row of frames for each animation, so a whole run is looked over in one picture."""
    width, gap, head = 420, 8, 24
    font = ImageFont.load_default(16)
    rows = []
    for path in sorted(glob.glob(f"{folder}/walkthroughs/*.gif")):
        cells = [frame.convert("RGB") for frame in ImageSequence.Iterator(Image.open(path))]
        cells = [cell.resize((width, round(cell.height * width / cell.width))) for cell in cells]
        row = Image.new("RGB", (len(cells) * (width + gap), cells[0].height + head), "white")
        ImageDraw.Draw(row).text((4, 2), os.path.basename(path), fill="black", font=font)
        for index, cell in enumerate(cells):
            row.paste(cell, (index * (width + gap), head))
        rows.append(row)
    size = (max(row.width for row in rows), sum(row.height + gap for row in rows))
    image = Image.new("RGB", size, "white")
    top = 0
    for row in rows:
        image.paste(row, (0, top))
        top += row.height + gap
    image.quantize(colors=128, dither=Image.Dither.NONE).save(out, optimize=True)


def animation(folder, out, committed):
    shots = sorted(glob.glob(f"{folder}/*.png"))

    def save(colours):
        frames = [indexed(path, colours) for path in shots]
        frames[0].save(out, save_all=True, append_images=frames[1:], duration=1200, loop=0, optimize=True)

    write_within(out, os.path.join(committed, os.path.basename(out)), save)


if sys.argv[1] == "sheet":
    sheet(*sys.argv[2:])
else:
    animation(*sys.argv[2:])
