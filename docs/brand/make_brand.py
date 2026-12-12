"""EmberChute brand images (2026-12-12): README banner, GitHub social preview, square logo.
Uses the chute-and-flame icon (grill-app/icon-src.png) and Montserrat (SIL OFL, fonts/)."""
import os
from PIL import Image, ImageDraw, ImageFont, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
ICON = Image.open(os.path.join(HERE, "..", "..", "app", "icon-src.png")).convert("RGBA")
FONT = os.path.join(HERE, "fonts", "Montserrat-wght.ttf")
BG = (13, 17, 23)
WHITE = (240, 244, 248)
MUTED = (139, 148, 158)
EMBER_A, EMBER_B = (255, 179, 71), (239, 74, 31)


def font(size, weight):
    f = ImageFont.truetype(FONT, size)
    f.set_variation_by_name(weight)
    return f


def gradient_text(img, xy, text, f, a, b):
    w, h = img.size
    mask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(mask).text(xy, text, font=f, fill=255)
    box = mask.getbbox()
    grad = Image.new("RGBA", (w, h))
    d = ImageDraw.Draw(grad)
    for x in range(box[0], box[2] + 1):
        t = (x - box[0]) / max(1, box[2] - box[0])
        d.line([(x, box[1]), (x, box[3])], fill=tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3)) + (255,))
    img.paste(grad, (0, 0), mask)


def card(w, h, icon_px, title_px, tag, tag_px, sub=None):
    img = Image.new("RGBA", (w, h), BG + (255,))
    glow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(glow).ellipse([-w * 0.1, h * 0.35, w * 0.45, h * 1.3], fill=(255, 106, 43, 60))
    img = Image.alpha_composite(img, glow.filter(ImageFilter.GaussianBlur(h // 5)))
    ic = ICON.resize((icon_px, icon_px), Image.LANCZOS)
    m = Image.new("L", (icon_px, icon_px), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, icon_px - 1, icon_px - 1], radius=icon_px // 5, fill=255)
    ix, iy = int(h * 0.16), (h - icon_px) // 2
    img.paste(ic, (ix, iy), m)
    ImageDraw.Draw(img).rounded_rectangle([ix, iy, ix + icon_px - 1, iy + icon_px - 1], radius=icon_px // 5,
                                          outline=(48, 54, 61), width=max(2, icon_px // 120))
    d = ImageDraw.Draw(img)
    ft = font(title_px, "ExtraBold")
    tx = ix + icon_px + int(h * 0.12)
    lines_h = title_px + int(tag_px * 1.6) + (int(tag_px * 1.4) if sub else 0)
    ty = (h - lines_h) // 2 - int(title_px * 0.12)
    d.text((tx, ty), "Ember", font=ft, fill=WHITE)
    ew = d.textlength("Ember", font=ft)
    gradient_text(img, (tx + ew, ty), "Chute", ft, EMBER_A, EMBER_B)
    d = ImageDraw.Draw(img)
    fy = ty + int(title_px * 1.18)
    d.text((tx + 4, fy), tag, font=font(tag_px, "Medium"), fill=WHITE)
    if sub:
        d.text((tx + 4, fy + int(tag_px * 1.45)), sub, font=font(int(tag_px * 0.85), "Regular"), fill=MUTED)
    return img.convert("RGB")


out = os.path.join(HERE, "out")
os.makedirs(out, exist_ok=True)
card(1600, 440, 300, 128, "Hardened firmware and app for Masterbuilt Gravity grills",
     34, "Based on FreeFall by prbs23 · GPL-3.0").save(os.path.join(out, "banner.png"))
card(1280, 640, 270, 104, "Hardened FreeFall-based firmware + app",
     32, "for Masterbuilt Gravity 560 / 800 / 1150 / XT").save(os.path.join(out, "social-preview.png"))
ICON.resize((512, 512), Image.LANCZOS).save(os.path.join(out, "logo-512.png"))
ICON.save(os.path.join(out, "logo-1024.png"))
print("written to", out)
