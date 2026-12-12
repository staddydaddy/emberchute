"""Android launcher icons for the EmberChute app from its square PNG.
Writes legacy + round PNGs per density and an adaptive icon (foreground = the logo, background = its flat colour)."""
import os, sys
from PIL import Image, ImageDraw
src, res = sys.argv[1], sys.argv[2]
im = Image.open(src).convert("RGBA")
bg = im.getpixel((2, 2))
for d, px in {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}.items():
    out = os.path.join(res, f"mipmap-{d}")
    os.makedirs(out, exist_ok=True)
    sq = im.resize((px, px), Image.LANCZOS)
    sq.save(os.path.join(out, "ic_launcher.png"))
    m = Image.new("L", (px, px), 0); ImageDraw.Draw(m).ellipse((0, 0, px - 1, px - 1), fill=255)
    rd = Image.new("RGBA", (px, px), (0, 0, 0, 0)); rd.paste(sq, (0, 0), m); rd.save(os.path.join(out, "ic_launcher_round.png"))
    fg = int(px * 108 / 48)                      # adaptive layer is 108dp; the maskable art already has its own safe margin
    im.resize((fg, fg), Image.LANCZOS).save(os.path.join(out, "ic_launcher_foreground.png"))
col = os.path.join(res, "values", "ic_launcher_background.xml")
os.makedirs(os.path.dirname(col), exist_ok=True)
open(col, "w").write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#%02X%02X%02X</color>\n</resources>\n' % bg[:3])
print("icons written, background #%02X%02X%02X" % bg[:3])
