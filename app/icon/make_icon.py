"""FreeFall launcher icon (2026-12-12): a gravity chute of charcoal and wood with the fire at its foot.
Drawn with PIL at 4x and scaled down. Writes ../icon-src.png (1024 px, maskable: art stays in the centre circle)
and icon-preview.png (how it looks under a round mask).  Colours follow the FreeFall web UI (#0d1117 background)."""
import math, os, random
from PIL import Image, ImageDraw, ImageFilter

S = 4                      # supersample
N = 1024 * S
HERE = os.path.dirname(os.path.abspath(__file__))
BG = (13, 17, 23)          # FreeFall --bg


def P(x, y):
    return (x * S, y * S)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))


def vgrad(size, top, bot):
    g = Image.new("RGBA", size)
    d = ImageDraw.Draw(g)
    for y in range(size[1]):
        d.line([(0, y), (size[0], y)], fill=lerp(top, bot, y / max(1, size[1] - 1)))
    return g


def hgrad(size, stops):
    g = Image.new("RGBA", size)
    d = ImageDraw.Draw(g)
    for x in range(size[0]):
        t = x / max(1, size[0] - 1)
        for i in range(len(stops) - 1):
            (t0, c0), (t1, c1) = stops[i], stops[i + 1]
            if t0 <= t <= t1:
                d.line([(x, 0), (x, size[1])], fill=lerp(c0, c1, (t - t0) / (t1 - t0)))
                break
    return g


def paint(img, shape_fn, fill_img):
    """Paint fill_img through a mask drawn by shape_fn(ImageDraw)."""
    m = Image.new("L", img.size, 0)
    shape_fn(ImageDraw.Draw(m))
    img.paste(fill_img, (0, 0), m)


img = Image.new("RGBA", (N, N), BG + (255,))

# soft warm glow behind the fire
glow = Image.new("RGBA", (N, N), (0, 0, 0, 0))
ImageDraw.Draw(glow).ellipse([*P(330, 560), *P(694, 880)], fill=(255, 110, 40, 120))
glow = glow.filter(ImageFilter.GaussianBlur(70 * S))
img = Image.alpha_composite(img, glow)

# ---- chute (hopper): slightly flared at the top, open at the bottom ----
L, R, TOP, BOT = 392, 632, 214, 618        # inner walls
W = 22                                      # wall thickness
FL = 26                                     # flare at the top
steel = hgrad((N, N), [(0, (120, 126, 134)), (0.38, (232, 234, 237)), (0.62, (190, 194, 199)), (1, (96, 101, 108))])
inner = vgrad((N, N), (22, 26, 32), (34, 22, 18))


def inside(d):
    d.polygon([P(L - FL, TOP), P(R + FL, TOP), P(R, TOP + 60), P(R, BOT), P(L, BOT), P(L, TOP + 60)], fill=255)


def walls(d):
    d.polygon([P(L - FL - W, TOP - 10), P(L - FL, TOP - 10), P(L, TOP + 60), P(L, BOT), P(L - W, BOT), P(L - W, TOP + 66)], fill=255)
    d.polygon([P(R + FL + W, TOP - 10), P(R + FL, TOP - 10), P(R, TOP + 60), P(R, BOT), P(R + W, BOT), P(R + W, TOP + 66)], fill=255)


paint(img, inside, inner)

# ---- fuel: briquettes and wood chunks stacked in the chute ----
rnd = random.Random(800)
lay = ImageDraw.Draw(img)


def briquette(cx, cy, w, h, hot):
    base = lerp((44, 47, 54), (150, 40, 18), hot)
    hi = lerp((84, 89, 98), (255, 150, 60), hot)
    lay.rounded_rectangle([*P(cx - w / 2, cy - h / 2), *P(cx + w / 2, cy + h / 2)], radius=h * 0.42 * S, fill=base)
    lay.rounded_rectangle([*P(cx - w / 2 + 7, cy - h / 2 + 5), *P(cx + w / 2 - 9, cy - h / 2 + 12)],
                          radius=4 * S, fill=hi)


def wood(cx, cy, w, h, ang, hot):
    bark = lerp((92, 58, 34), (170, 62, 22), hot)
    face = lerp((176, 128, 84), (255, 160, 80), hot)
    ring = lerp((128, 88, 54), (210, 90, 30), hot)
    c, s = math.cos(math.radians(ang)), math.sin(math.radians(ang))
    pts = [(-w / 2, -h / 2), (w / 2, -h / 2), (w / 2, h / 2), (-w / 2, h / 2)]
    poly = [P(cx + x * c - y * s, cy + x * s + y * c) for x, y in pts]
    lay.polygon(poly, fill=bark)
    ex, ey = cx + (w / 2) * c, cy + (w / 2) * s       # end grain on the right end
    r = h / 2 - 2
    lay.ellipse([*P(ex - r * 0.55, ey - r), *P(ex + r * 0.55, ey + r)], fill=face)
    lay.ellipse([*P(ex - r * 0.3, ey - r * 0.55), *P(ex + r * 0.3, ey + r * 0.55)], outline=ring, width=3 * S)
    for k in range(3):                                 # bark lines
        t = -0.3 + k * 0.25
        lay.line([P(cx - w * 0.38 * c - h * t * s, cy - w * 0.38 * s + h * t * c),
                  P(cx + w * 0.2 * c - h * t * s, cy + w * 0.2 * s + h * t * c)], fill=lerp(bark, (40, 24, 14), 0.5), width=3 * S)


rows = [  # (y, items) items: ('b', dx, w) or ('w', dx, w, angle)
    (262, [('b', -78, 76), ('w', 18, 150, -6)]),
    (310, [('b', -62, 82), ('b', 28, 78), ('b', 96, 56)]),
    (360, [('w', -30, 168, 7), ('b', 86, 66)]),
    (410, [('b', -84, 72), ('b', -6, 80), ('b', 76, 78)]),
    (460, [('b', -54, 82), ('w', 46, 128, -9)]),
    (510, [('b', -86, 66), ('b', -8, 78), ('b', 74, 80)]),
    (560, [('b', -50, 84), ('b', 36, 80), ('b', 98, 40)]),
    (604, [('b', -80, 72), ('b', -2, 80), ('b', 78, 74)]),
]
cx0 = (L + R) / 2
for y, items in rows:
    hot = max(0.0, (y - 470) / 140) ** 1.4
    for it in items:
        if it[0] == 'b':
            _, dx, w = it
            briquette(cx0 + dx, y + rnd.uniform(-3, 3), w, 44, hot)
        else:
            _, dx, w, a = it
            wood(cx0 + dx, y, w, 46, a, hot)

paint(img, walls, steel)
# rivets on the walls
for y in (290, 420, 550):
    for x in (L - W / 2, R + W / 2):
        lay.ellipse([*P(x - 5, y - 5), *P(x + 5, y + 5)], fill=(70, 74, 80))

# ---- the fire at the foot of the chute ----
FLAME = [  # cubic bezier flame in a unit box (x 0..1, y 0 = tip .. 1 = base): three tongues
    (0.5, 1.0),
    ((0.15, 1.0), (0.0, 0.75), (0.08, 0.55)),
    ((0.13, 0.42), (0.24, 0.36), (0.20, 0.20)),
    ((0.32, 0.30), (0.37, 0.40), (0.38, 0.47)),
    ((0.40, 0.30), (0.46, 0.14), (0.53, 0.0)),
    ((0.63, 0.16), (0.71, 0.29), (0.66, 0.43)),
    ((0.74, 0.37), (0.79, 0.31), (0.82, 0.24)),
    ((0.97, 0.42), (1.0, 0.70), (0.90, 0.85)),
    ((0.82, 0.97), (0.68, 1.0), (0.5, 1.0)),
]


def flame(cx, base, w, h, col):
    x0, y0 = FLAME[0]
    pts = []
    for c1, c2, p in FLAME[1:]:
        for i in range(1, 41):
            t = i / 40
            a, b, c, d = (1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t * t, t ** 3
            pts.append((a * x0 + b * c1[0] + c * c2[0] + d * p[0], a * y0 + b * c1[1] + c * c2[1] + d * p[1]))
        x0, y0 = p
    lay.polygon([P(cx + (x - 0.5) * w, base - (1 - y) * h) for x, y in pts], fill=col)


FB = 842                                   # fire base
glow2 = Image.new("RGBA", (N, N), (0, 0, 0, 0))
ImageDraw.Draw(glow2).ellipse([*P(392, 600), *P(632, 860)], fill=(255, 120, 40, 170))
img = Image.alpha_composite(img, glow2.filter(ImageFilter.GaussianBlur(26 * S)))
lay = ImageDraw.Draw(img)
flame(512, FB, 250, 300, (226, 58, 28))
flame(512, FB, 188, 222, (255, 118, 38))
flame(512, FB, 128, 148, (255, 184, 66))
flame(514, FB, 66, 80, (255, 238, 176))
# repaint the wall feet over the fire so the chute mouth stays crisp
paint(img, lambda d: d.rectangle([*P(L - W, 540), *P(L, BOT)], fill=255), steel)
paint(img, lambda d: d.rectangle([*P(R, 540), *P(R + W, BOT)], fill=255), steel)

out = img.resize((1024, 1024), Image.LANCZOS)
out.save(os.path.join(HERE, "..", "icon-src.png"))

m = Image.new("L", (1024, 1024), 0)
ImageDraw.Draw(m).ellipse((0, 0, 1023, 1023), fill=255)
pv = Image.new("RGBA", (1024, 1024), (255, 255, 255, 255))
pv.paste(out, (0, 0), m)
pv.save(os.path.join(HERE, "icon-preview.png"))
print("icon-src.png written")
