import glob, os, sys
from PIL import Image, ImageSequence, ImageDraw, ImageFont
# usage: sheet.py <locale dir> <out.png> [cell width]
root, out = sys.argv[1], sys.argv[2]
W = int(sys.argv[3]) if len(sys.argv) > 3 else 420
font = ImageFont.truetype("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc", 16)
rows = []
for g in sorted(glob.glob(f"{root}/walkthroughs/*.gif")):
    im = Image.open(g)
    cells = [f.convert("RGB") for f in ImageSequence.Iterator(im)]
    cells = [c.resize((W, round(c.height * W / c.width))) for c in cells]
    row = Image.new("RGB", (len(cells) * (W + 8), cells[0].height + 24), "white")
    ImageDraw.Draw(row).text((4, 2), os.path.basename(g), fill="black", font=font)
    for i, c in enumerate(cells):
        row.paste(c, (i * (W + 8), 24))
    rows.append(row)
sheet = Image.new("RGB", (max(r.width for r in rows), sum(r.height + 8 for r in rows)), "white")
y = 0
for r in rows:
    sheet.paste(r, (0, y)); y += r.height + 8
sheet.save(out, optimize=True)
print(sheet.size)
