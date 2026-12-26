"""Shrinks the images as the committed ones are (indexed colour), no larger than the committed file of the name.

`png <dir> <committed dir>` or `gif <frames dir> <out file> <committed dir>`.
"""
import glob
import os
import sys

from PIL import Image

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


if sys.argv[1] == "png":
    for path in sorted(glob.glob(f"{sys.argv[2]}/*.png")):
        source = Image.open(path).convert("RGB")

        def save(colours, path=path, source=source):
            source.quantize(colors=colours, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).save(
                path, optimize=True
            )

        write_within(path, os.path.join(sys.argv[3], os.path.basename(path)), save)
else:
    shots, out = sorted(glob.glob(f"{sys.argv[2]}/*.png")), sys.argv[3]

    def save(colours):
        frames = [indexed(path, colours) for path in shots]
        frames[0].save(out, save_all=True, append_images=frames[1:], duration=1200, loop=0, optimize=True)

    write_within(out, os.path.join(sys.argv[4], os.path.basename(out)), save)
