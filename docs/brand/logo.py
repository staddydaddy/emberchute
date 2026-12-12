"""EmberChute logo (2026-12-12), concept C refined:
a steel hopper chute with circuit traces running off its walls (the tech side), full of charcoal and
wood that warms toward the mouth, feeding a glowing ember bed with a few small flames (not a blaze).
Writes out/logo-1024.png (square, dark background, for the app) and out/logo-preview.png (icon sizes)."""
import math, os, random
from PIL import Image, ImageDraw, ImageFilter

S = 4
N = 1024 * S
HERE = os.path.dirname(os.path.abspath(__file__))
BG = (13, 17, 23)
STEEL_L, STEEL_D = (225, 230, 236), (150, 158, 168)
TECH = (88, 166, 255)          # FreeFall's accent blue
COLD, WARM, HOT, WHITE = (110, 52, 36), (232, 66, 28), (255, 140, 40), (255, 228, 160)


def P(x, y):
    return (round(x * S), round(y * S))


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def heat(t):
    if t < 0.5:
        return lerp(COLD, WARM, t / 0.5)
    if t < 0.85:
        return lerp(WARM, HOT, (t - 0.5) / 0.35)
    return lerp(HOT, WHITE, (t - 0.85) / 0.15)


def blur_layer(img, draw_fn, radius):
    g = Image.new("RGBA", img.size, (0, 0, 0, 0))
    draw_fn(ImageDraw.Draw(g))
    return Image.alpha_composite(img, g.filter(ImageFilter.GaussianBlur(radius * S)))


def flame_tongue(d, cx, base, w, h, col, lean=0.0):
    pts = []
    for i in range(61):
        t = i / 60                                  # 0 = left base .. 1 = right base, via the tip
        a = math.pi * t
        x = cx - w / 2 * math.cos(a)
        y = base - h * math.sin(a) ** 1.6
        x += lean * h * math.sin(a) ** 3            # tip leans
        pts.append(P(x, y))
    tip = (cx + lean * h, base - h * 1.18)
    pts.insert(30, P(*tip))
    d.polygon(pts, fill=col)


img = Image.new("RGBA", (N, N), BG + (255,))
CX = 512
L, R = CX - 128, CX + 128           # inner rail lines
TOP, MOUTH = 150, 610
W = 40

# ---- circuit traces off the chute walls (behind everything) ----
def traces(d, glow=False):
    col = TECH + ((90,) if glow else (255,))
    lw = (16 if glow else 9) * S
    for sx in (-1, 1):
        x0 = CX + sx * (128 + W)
        for y, run, drop in ((260, 92, 0), (360, 60, 58), (470, 104, -40)):
            x1 = x0 + sx * run
            pts = [P(x0, y), P(x1, y)]
            if drop:
                pts.append(P(x1 + sx * abs(drop), y + drop))
            d.line(pts, fill=col, width=lw, joint="curve")
            ex, ey = pts[-1][0] / S, pts[-1][1] / S
            r = 17 if glow else 14
            d.ellipse([*P(ex - r, ey - r), *P(ex + r, ey + r)], outline=col, width=lw)


img = blur_layer(img, lambda d: traces(d, True), 6)
d = ImageDraw.Draw(img)
traces(d)

# ---- glow from the ember bed ----
img = blur_layer(img, lambda d: d.ellipse([*P(CX - 250, 640), *P(CX + 250, 900)], fill=(255, 104, 36, 150)), 60)
d = ImageDraw.Draw(img)

# ---- fuel in the hopper: charcoal briquettes and wood chunks, warming toward the mouth ----
fuel = Image.new("RGBA", (N, N), (0, 0, 0, 0))
fd = ImageDraw.Draw(fuel)
frnd = random.Random(800)


def briquette(x, y, w, h, hot):
    body = lerp((46, 49, 56), (150, 46, 22), hot)
    fd.rounded_rectangle([*P(x - w / 2, y - h / 2), *P(x + w / 2, y + h / 2)], radius=h * 0.42 * S, fill=body)
    fd.rounded_rectangle([*P(x - w / 2 + 9, y - h / 2 + 6), *P(x + w / 2 - 12, y - h / 2 + 14)], radius=4 * S,
                         fill=lerp((96, 102, 112), (255, 160, 70), hot))


def wood(x, y, w, h, ang, hot):
    bark = lerp((98, 62, 36), (176, 66, 24), hot)
    face = lerp((190, 140, 92), (255, 170, 90), hot)
    ring = lerp((132, 92, 58), (214, 96, 34), hot)
    c, s_ = math.cos(math.radians(ang)), math.sin(math.radians(ang))
    corners = [(-w / 2, -h / 2), (w / 2, -h / 2), (w / 2, h / 2), (-w / 2, h / 2)]
    fd.polygon([P(x + a * c - b * s_, y + a * s_ + b * c) for a, b in corners], fill=bark)
    for k in (-0.22, 0.05, 0.3):
        fd.line([P(x - w * 0.42 * c - h * k * s_, y - w * 0.42 * s_ + h * k * c),
                 P(x + w * 0.25 * c - h * k * s_, y + w * 0.25 * s_ + h * k * c)], fill=lerp(bark, (40, 24, 14), 0.5), width=4 * S)
    ex, ey, r = x + (w / 2) * c, y + (w / 2) * s_, h / 2 - 2
    fd.ellipse([*P(ex - r * 0.55, ey - r), *P(ex + r * 0.55, ey + r)], fill=face)
    fd.ellipse([*P(ex - r * 0.28, ey - r * 0.5), *P(ex + r * 0.28, ey + r * 0.5)], outline=ring, width=4 * S)


rows = [(175, [("b", -70, 86), ("w", 40, 150, -6)]),
        (232, [("b", -78, 80), ("b", 12, 84), ("b", 96, 60)]),
        (290, [("w", -22, 176, 6), ("b", 92, 64)]),
        (348, [("b", -84, 76), ("b", 0, 84), ("b", 86, 80)]),
        (406, [("b", -60, 86), ("w", 50, 132, -8)]),
        (464, [("b", -90, 70), ("b", -6, 84), ("b", 82, 84)]),
        (522, [("w", -30, 170, 5), ("b", 90, 62)]),
        (580, [("b", -82, 78), ("b", 4, 84), ("b", 88, 76)])]
for y, items in rows:
    hot = max(0.0, (y - 400) / 190) ** 1.3
    for it in items:
        if it[0] == "b":
            briquette(CX + it[1], y + frnd.uniform(-3, 3), it[2], 50, hot)
        else:
            wood(CX + it[1], y, it[2], 46, it[3], hot)
# keep the fuel inside the chute
mask = Image.new("L", (N, N), 0)
ImageDraw.Draw(mask).polygon([P(CX - 200 + W, TOP - 40), P(CX + 200 - W, TOP - 40), P(CX + 128, TOP + 60), P(CX + 128, MOUTH),
                              P(CX - 128, MOUTH), P(CX - 128, TOP + 60)], fill=255)
inner = Image.new("RGBA", (N, N), (20, 24, 30, 255))
img.paste(inner, (0, 0), mask)
img.paste(fuel, (0, 0), Image.composite(fuel.getchannel("A"), Image.new("L", (N, N), 0), mask))
d = ImageDraw.Draw(img)

# ---- chute rails (flared top), steel with a light edge ----
for sx in (-1, 1):
    outer = [P(CX + sx * 200, TOP - 40), P(CX + sx * (128 + W), TOP + 60), P(CX + sx * (128 + W), MOUTH),
             P(CX + sx * 128, MOUTH), P(CX + sx * 128, TOP + 60), P(CX + sx * (200 - W), TOP - 40)]
    d.polygon(outer, fill=STEEL_D)
    edge = [P(CX + sx * (200 - W), TOP - 40), P(CX + sx * 128, TOP + 60), P(CX + sx * 128, MOUTH),
            P(CX + sx * (128 + 14), MOUTH), P(CX + sx * (128 + 14), TOP + 64), P(CX + sx * (200 - W + 16), TOP - 40)]
    d.polygon(edge, fill=STEEL_L)

# ---- small flames licking up from the bed (behind the coals) ----
for cx, h, w, lean in ((CX - 95, 95, 70, -0.15), (CX + 10, 140, 88, 0.05), (CX + 110, 85, 64, 0.18)):
    flame_tongue(d, cx, 760, w, h, (236, 72, 30), lean)
    flame_tongue(d, cx, 760, w * 0.62, h * 0.7, (255, 150, 50), lean)
    flame_tongue(d, cx, 760, w * 0.3, h * 0.38, (255, 226, 150), lean)

# ---- ember bed: dark coals with orange glowing in the gaps and cracks ----
rnd = random.Random(11)
coals = []
for row, (y, n, span) in enumerate([(828, 6, 290), (790, 5, 235), (754, 3, 150)]):
    for k in range(n):
        x = CX - span + (2 * span) * (k + 0.5) / n + rnd.uniform(-12, 12)
        coals.append((x, y + rnd.uniform(-5, 5), rnd.uniform(44, 54), row))
# the glow that shows between the coals
img = blur_layer(img, lambda dd: [dd.ellipse([*P(x - r * 1.1, y - r * 0.75), *P(x + r * 1.1, y + r * 0.75)], fill=(255, 96, 30, 255)) for x, y, r, _ in coals], 10)
d = ImageDraw.Draw(img)
for x, y, r, row in coals:
    body = lerp((44, 38, 40), (130, 52, 30), 0.35 + 0.2 * (2 - row) + rnd.uniform(-0.1, 0.1))
    d.rounded_rectangle([*P(x - r * 1.05, y - r * 0.68), *P(x + r * 1.05, y + r * 0.68)], radius=r * 0.5 * S, fill=body)
    # thin ash highlight on top
    d.rounded_rectangle([*P(x - r * 0.75, y - r * 0.62), *P(x + r * 0.55, y - r * 0.46)], radius=3 * S, fill=lerp(body, (150, 150, 150), 0.45))
    # jagged glowing crack
    pts = [P(x - r * 0.8, y + r * rnd.uniform(-0.1, 0.25))]
    for j in range(1, 5):
        pts.append(P(x - r * 0.8 + j * r * 0.4, y + r * rnd.uniform(-0.25, 0.3)))
    d.line(pts, fill=(255, 128, 40), width=7 * S, joint="curve")
    d.line(pts[1:3], fill=(255, 210, 120), width=3 * S)

out = HERE
os.makedirs(out, exist_ok=True)
final = img.resize((1024, 1024), Image.LANCZOS).convert("RGB")
final.save(os.path.join(out, "logo-1024.png"))

sheet = Image.new("RGB", (900, 400), (255, 255, 255))
m = Image.new("L", (1024, 1024), 0)
ImageDraw.Draw(m).rounded_rectangle([0, 0, 1023, 1023], radius=220, fill=255)
rr = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0)); rr.paste(final, (0, 0), m)
sheet.paste(rr.resize((360, 360)), (20, 20), rr.resize((360, 360)))
mc = Image.new("L", (1024, 1024), 0); ImageDraw.Draw(mc).ellipse([0, 0, 1023, 1023], fill=255)
rc = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0)); rc.paste(final, (0, 0), mc)
sheet.paste(rc.resize((220, 220)), (410, 20), rc.resize((220, 220)))
x = 410
for px in (96, 64, 48, 32):
    s = rr.resize((px, px), Image.LANCZOS)
    sheet.paste(s, (x, 280 + (96 - px) // 2), s)
    x += px + 30
sheet.save(os.path.join(out, "logo-preview.png"))
print("ok")
