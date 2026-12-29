"""Draws Gauge's app and tray icons into src-tauri/icons. Needs Pillow: pip install pillow"""

import io
import math
import struct
from pathlib import Path

from PIL import Image, ImageDraw

ICONS = Path(__file__).resolve().parent.parent / "src-tauri" / "icons"
INK, PAPER = (10, 10, 10, 255), (250, 250, 250, 255)
SCALE = 8


def draw(size: int) -> Image.Image:
    n = size * SCALE
    img = Image.new("RGBA", (n, n))
    pen = ImageDraw.Draw(img)
    u = n / 32  # the logo is drawn on a 32-unit grid, like LogoGauge in instruments.tsx
    small = size <= 48

    def disc(x, y, r, fill):
        pen.ellipse([(x - r) * u, (y - r) * u, (x + r) * u, (y + r) * u], fill=fill)

    # The dark rim keeps the disc visible on a light taskbar.
    disc(16, 16, 16, INK)
    disc(16, 16, 14.6 if small else 15.2, PAPER)

    def at(angle, r):
        a = math.radians(angle)
        return 16 + r * math.sin(a), 16 - r * math.cos(a)

    if small:
        # Dots turn to mush at 16 px, so use a solid arc.
        box = [(16 - 10.4) * u, (16 - 10.4) * u, (16 + 10.4) * u, (16 + 10.4) * u]
        pen.arc(box, 135, 405, fill=INK, width=round(2.6 * u))
    else:
        for i in range(13):
            disc(*at(-135 + i * 22.5, 11), 0.95, INK)

    tip = at(40, 6.5 if small else 8)
    width = 3.4 if small else 2.3
    pen.line([16 * u, 16 * u, tip[0] * u, tip[1] * u], fill=INK, width=round(width * u))
    disc(*tip, width / 2, INK)
    disc(16, 16, 3 if small else 2.5, INK)
    return img.resize((size, size), Image.LANCZOS)


def png(size: int) -> bytes:
    out = io.BytesIO()
    draw(size).save(out, "PNG")
    return out.getvalue()


def write_ico(path: Path, sizes: list[int]) -> None:
    """Tauri uses the first image for the window and tray, so 32 px goes first."""
    images = [png(size) for size in sizes]
    offset = 6 + 16 * len(sizes)
    header = struct.pack("<HHH", 0, 1, len(sizes))
    for size, data in zip(sizes, images):
        header += struct.pack("<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32, len(data), offset)
        offset += len(data)
    path.write_bytes(header + b"".join(images))


for name, size in {"32x32": 32, "128x128": 128, "128x128@2x": 256, "icon": 512, "StoreLogo": 50}.items():
    (ICONS / f"{name}.png").write_bytes(png(size))
for size in (30, 44, 71, 89, 107, 142, 150, 284, 310):
    (ICONS / f"Square{size}x{size}Logo.png").write_bytes(png(size))
write_ico(ICONS / "icon.ico", [32, 16, 24, 48, 64, 256])
draw(1024).save(ICONS / "icon.icns")
