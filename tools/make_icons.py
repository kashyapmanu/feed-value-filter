"""Generate extension icons (requires Pillow): python3 tools/make_icons.py"""
from PIL import Image, ImageDraw, ImageFilter
import os

S = 1024  # master canvas


def master():
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    # rounded-square gradient background (indigo -> blue)
    grad = Image.new("RGBA", (S, S))
    gp = grad.load()
    c1, c2 = (79, 70, 229), (37, 99, 235)
    for y in range(S):
        for x in range(S):
            t = (x + y) / (2 * S)
            gp[x, y] = tuple(int(c1[i] + (c2[i] - c1[i]) * t) for i in range(3)) + (255,)
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, S - 1, S - 1), radius=230, fill=255)
    img.paste(grad, (0, 0), mask)

    # white funnel
    d = ImageDraw.Draw(img)
    funnel = [(190, 250), (834, 250), (580, 560), (580, 800), (444, 730), (444, 560)]
    d.polygon(funnel, fill=(255, 255, 255, 255))
    # round the funnel top corners
    d.ellipse((190 - 0, 250 - 0, 190, 250), fill=None)

    # "noise" dots above funnel being filtered, fading
    for (x, y, r, a) in [(300, 150, 26, 200), (512, 120, 22, 160), (724, 150, 26, 200)]:
        d.ellipse((x - r, y - r, x + r, y + r), fill=(255, 255, 255, a))

    # green "value" check badge at the funnel exit
    cx, cy, r = 700, 760, 150
    d.ellipse((cx - r - 24, cy - r - 24, cx + r + 24, cy + r + 24), fill=(37, 99, 235, 255))
    d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(34, 197, 94, 255))
    d.line([(cx - 70, cy + 5), (cx - 15, cy + 60), (cx + 75, cy - 50)],
           fill=(255, 255, 255, 255), width=40, joint="curve")
    for px, py in [(cx - 70, cy + 5), (cx - 15, cy + 60), (cx + 75, cy - 50)]:
        d.ellipse((px - 20, py - 20, px + 20, py + 20), fill=(255, 255, 255, 255))
    return img


out = os.path.join(os.path.dirname(__file__), "..", "extension", "icons")
os.makedirs(out, exist_ok=True)
m = master()
for size in (16, 32, 48, 128):
    m.resize((size, size), Image.LANCZOS).save(os.path.join(out, f"icon{size}.png"))
print("ok")
