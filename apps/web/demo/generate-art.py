from pathlib import Path
from PIL import Image, ImageOps, ImageDraw
import sys

root = Path(sys.argv[1])
source = root / "mobile/sim/assets"
art = root / "apps/web/public/art"
for part in ("login", "empty"):
    (art / part).mkdir(parents=True, exist_ok=True)
themes = {
    "dark": ("ame2-train-terrain", "plant", "#12161d", "#59747a"),
    "light": ("element-course", "terrain", "#a1bcb2", "#eef2eb"),
}
kinds = ("alerts", "archive", "map", "mission", "records", "robot", "schedule")
for theme, (asset, label, low, high) in themes.items():
    original = Image.open(source / asset / "top.png").convert("L")
    landscape = ImageOps.colorize(ImageOps.autocontrast(original), low, high)
    for place, size in (("pc", (1600, 900)), ("phone", (1290, 700))):
        name = f"{place}_{label}_{theme}{'_land' if place == 'phone' else ''}.webp"
        ImageOps.fit(landscape, size, Image.Resampling.LANCZOS).save(art / "login" / name, quality=84)
    icon = ImageOps.fit(landscape, (272, 166), Image.Resampling.LANCZOS).convert("RGBA")
    mask = Image.new("L", icon.size)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, 271, 165), 14, fill=230)
    frame = Image.new("RGBA", (480, 320))
    frame.paste(icon, (104, 77), mask)
    for kind in kinds:
        frame.save(art / "empty" / f"{kind}_{theme}.webp", lossless=True)
