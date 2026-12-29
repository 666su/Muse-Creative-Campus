"""Generate the Muse Creative Campus app icon.

Design: a bright sunset-gradient rounded tile (coral -> pink -> violet) with a
white rounded "M" monogram.  The tile has transparent rounded corners and no
dark/black background.

Outputs:
  build/icon.png   512x512 master
  build/icon.ico   multi-size Windows icon (16..256)
  mobile/android/res/mipmap-*/ic_launcher.png  (only when that tree exists)

Requirements: Python 3 with Pillow and numpy.
Usage:  python scripts/make-icons.py
"""

import math
import os

import numpy as np
from PIL import Image, ImageDraw

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

MASTER = 512          # master edge, px
SS = 4                # supersample factor used while drawing
S = MASTER * SS
# Coral -> pink -> violet, top-left to bottom-right.
STOPS = [(0.0, "#FFA65C"), (0.45, "#FF5C8A"), (1.0, "#7A5CFF")]
ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]
ANDROID_SIZES = [("mdpi", 48), ("hdpi", 72), ("xhdpi", 96), ("xxhdpi", 144), ("xxxhdpi", 192)]


def _hex_rgb(value):
    value = value.lstrip("#")
    return np.array([int(value[i:i + 2], 16) for i in (0, 2, 4)], dtype=np.float64) / 255.0


def _gradient(size, stops, angle_deg=135.0):
    """Smooth multi-stop linear gradient across the square, 0..1 RGB floats."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float64)
    a = math.radians(angle_deg)
    proj = xx * math.cos(a) + yy * math.sin(a)
    corners = [x * math.cos(a) + y * math.sin(a) for x in (0, size) for y in (0, size)]
    t = (proj - min(corners)) / (max(corners) - min(corners))
    pos = np.array([s[0] for s in stops])
    cols = np.stack([_hex_rgb(s[1]) for s in stops])
    out = np.zeros((size, size, 3), dtype=np.float64)
    for c in range(3):
        out[..., c] = np.interp(t, pos, cols[:, c])
    return out


def _tile(size, stops, margin=0.035, radius_frac=0.235):
    """Gradient rounded square with transparent corners and a soft top-left glow."""
    rgb = _gradient(size, stops)
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float64)
    gx, gy = size * 0.22, size * 0.12
    dist = np.sqrt((xx - gx) ** 2 + (yy - gy) ** 2) / (size * 0.85)
    glow = np.clip(1.0 - dist, 0, 1) ** 2 * 0.22
    shade = ((xx + yy) / (2 * size)) * 0.10
    rgb = np.clip(rgb * (1 - shade[..., None]) + glow[..., None], 0, 1)

    m = int(round(size * margin))
    tile_px = size - 2 * m
    r = tile_px * radius_frac
    c = (size - 1) / 2.0
    half = tile_px / 2.0
    qx = np.abs(xx - c) - (half - r)
    qy = np.abs(yy - c) - (half - r)
    d = np.sqrt(np.maximum(qx, 0) ** 2 + np.maximum(qy, 0) ** 2) + np.minimum(np.maximum(qx, qy), 0) - r
    mask = (d <= 0).astype(np.float64)
    rgba = np.dstack([rgb, mask])
    return Image.fromarray((rgba * 255 + 0.5).astype(np.uint8), "RGBA")


def _m_mark(size, height_frac=0.50, stroke_frac=0.105, width_frac=0.52):
    """White rounded 'M' monogram drawn with thick round-capped strokes."""
    layer = Image.new("RGBA", (size, size), (255, 255, 255, 0))
    d = ImageDraw.Draw(layer)
    h, w, sw = size * height_frac, size * width_frac, size * stroke_frac
    cx = cy = size / 2.0
    top, bottom = cy - h / 2, cy + h / 2
    left, right = cx - w / 2, cx + w / 2
    mid = cy + h * 0.10
    pts = [(left, bottom), (left, top + sw * 0.42), (cx, mid), (right, top + sw * 0.42), (right, bottom)]
    for i in range(len(pts) - 1):
        d.line([pts[i], pts[i + 1]], fill=(255, 255, 255, 255), width=int(sw))
    rad = sw / 2
    for x, y in pts:
        d.ellipse([x - rad, y - rad, x + rad, y + rad], fill=(255, 255, 255, 255))
    return layer


def _master():
    img = Image.alpha_composite(_tile(S, STOPS), _m_mark(S))
    return img.resize((MASTER, MASTER), Image.LANCZOS)


def make_icon(size):
    """Return the icon at the requested square size (RGBA)."""
    return _master().resize((size, size), Image.LANCZOS)


def save_all():
    build = os.path.join(BASE, "build")
    os.makedirs(build, exist_ok=True)
    png = _master()
    png.save(os.path.join(build, "icon.png"), format="PNG", optimize=True)
    png.save(os.path.join(build, "icon.ico"), format="ICO", sizes=[(s, s) for s in ICO_SIZES])
    print("wrote build/icon.png and build/icon.ico")

    android = os.path.join(BASE, "mobile", "android", "res")
    if os.path.isdir(android):
        for name, size in ANDROID_SIZES:
            d = os.path.join(android, f"mipmap-{name}")
            os.makedirs(d, exist_ok=True)
            make_icon(size).save(os.path.join(d, "ic_launcher.png"))
        print("wrote Android launcher icons")


if __name__ == "__main__":
    save_all()
