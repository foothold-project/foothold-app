#!/usr/bin/env python3
"""Generate lossless WebP maps beside the source PNGs in a built web directory."""

import argparse
from pathlib import Path
from tempfile import NamedTemporaryFile

from PIL import Image


def write_webp(image: Image.Image, path: Path) -> None:
    with NamedTemporaryFile(dir=path.parent, suffix=".webp", delete=False) as output:
        tmp = Path(output.name)
    try:
        image.save(tmp, lossless=True, method=6, exact=True, icc_profile=image.info.get("icc_profile"))
        with Image.open(tmp) as written:
            if written.convert(image.mode).tobytes() != image.tobytes():
                raise ValueError(f"WebP round trip changed pixels: {path}")
        tmp.chmod(0o644)
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)
    print(f"{path.name}: {path.stat().st_size:,} bytes")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dist", type=Path, help="built web directory containing proto-assets")
    args = parser.parse_args()
    assets = args.dist / "proto-assets/assets/maps_v2/factory_kr"
    sources = [p for p in (assets / "top_dark.png", assets / "top_light.png") if p.is_file()]
    if not sources:
        parser.error(f"no top_dark.png or top_light.png in {assets}")
    for source in sources:
        with Image.open(source) as original:
            image = original.convert("RGBA" if "A" in original.mode or "transparency" in original.info else "RGB")
        write_webp(image, source.with_suffix(".webp"))
        image.thumbnail((800, 500), Image.Resampling.LANCZOS)
        write_webp(image, source.with_suffix(".mini.webp"))


if __name__ == "__main__":
    main()
