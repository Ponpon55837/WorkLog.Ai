"""Assembles the animations and the overview sheets from the frames of both languages.

`<frames root> <out dir> <locale>…`. Each animation has one palette over every language, so the same interface
colour is the same in both.
"""
import glob
import os
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageSequence

# Half the palette goes to the commonest colours, half to the colours furthest from those already chosen.
COLOURS = 256
# A colour on fewer pixels than this is the edge of a glyph, not a colour of the interface.
NOISE = 20


def pack(image):
    pixels = np.asarray(image.convert("RGB"), dtype=np.uint32)
    return (pixels[..., 0] << 16) | (pixels[..., 1] << 8) | pixels[..., 2]


def unpack(packed):
    return np.stack([packed >> 16, (packed >> 8) & 255, packed & 255], axis=-1).astype(np.int32)


def palette(packed_images):
    """The commonest colours, then farthest-point traversal (Gonzalez), which bounds the error of the rest."""
    values, counts = np.unique(np.concatenate([image.ravel() for image in packed_images]), return_counts=True)
    colours = unpack(values)
    chosen = list(np.argsort(-counts, kind="stable")[: COLOURS // 2])
    distance = np.full(len(values), np.iinfo(np.int32).max)
    for index in chosen:
        distance = np.minimum(distance, ((colours - colours[index]) ** 2).sum(axis=1))
    eligible = counts >= NOISE
    while len(chosen) < min(COLOURS, len(values)):
        index = int(np.argmax(np.where(eligible, distance, -1)))
        if distance[index] == 0 or not eligible[index]:
            break
        chosen.append(index)
        distance = np.minimum(distance, ((colours - colours[index]) ** 2).sum(axis=1))
    return colours[chosen]


def indexed(packed, colours):
    """Each pixel as its nearest palette colour, and the largest distance of a colour that covers 0.1 % of them."""
    values, inverse, counts = np.unique(packed, return_inverse=True, return_counts=True)
    source = unpack(values)
    nearest = np.zeros(len(values), dtype=np.uint8)
    error = np.zeros(len(values))
    for start in range(0, len(values), 4096):
        block = source[start : start + 4096]
        distance = ((block[:, None, :] - colours[None, :, :]) ** 2).sum(axis=2)
        nearest[start : start + 4096] = distance.argmin(axis=1)
        error[start : start + 4096] = np.sqrt(distance.min(axis=1))
    image = Image.fromarray(nearest[inverse.reshape(packed.shape)], "P")
    image.putpalette(colours.astype(np.uint8).tobytes())
    return image, float(error[counts >= packed.size / 1000].max(initial=0))


def animations(root, out, locales):
    worst = 0.0
    for name in sorted({os.path.basename(path) for path in glob.glob(f"{root}/*/*")}):
        frames = {
            locale: [pack(Image.open(path)) for path in sorted(glob.glob(f"{root}/{locale}/{name}/*.png"))]
            for locale in locales
        }
        colours = palette([frame for shots in frames.values() for frame in shots])
        for locale, shots in frames.items():
            images = []
            for frame in shots:
                image, error = indexed(frame, colours)
                images.append(image)
                worst = max(worst, error)
            folder = f"{out}/{locale}/walkthroughs"
            os.makedirs(folder, exist_ok=True)
            images[0].save(
                f"{folder}/{name}.gif", save_all=True, append_images=images[1:], duration=1200, loop=0, optimize=True
            )
    print(f"largest colour error on 0.1 % of a frame or more: {worst:.1f}")


def sheet(folder):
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
    return image


def main(root, out, *locales):
    animations(root, out, locales)
    sheets = {locale: pack(sheet(f"{out}/{locale}")) for locale in locales}
    colours = palette(list(sheets.values()))
    for locale, packed in sheets.items():
        indexed(packed, colours)[0].save(f"{out}/overview-{locale}.png", optimize=True)


main(*sys.argv[1:])
