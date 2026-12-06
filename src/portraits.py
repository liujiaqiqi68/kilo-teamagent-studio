"""Build the desktop/Webview atlas from the project's MIT pixel crew or local replacement PNGs."""
import argparse
import json
import os
from pathlib import Path
import tempfile

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
STOCK = ROOT / "assets" / "portraits"
CELL = (224, 256)


def portrait(path, *, pixel_art):
    with Image.open(path) as image:
        if image.format != "PNG" or image.width * image.height > 24_000_000:
            raise ValueError(f"Expected a PNG of at most 24 megapixels: {path.name}")
        rgba = image.convert("RGBA")
    box = rgba.getchannel("A").point(lambda a: 255 if a >= 12 else 0).getbbox()
    if not box:
        raise ValueError(f"Empty portrait: {path.name}")
    filter_mode = Image.Resampling.NEAREST if pixel_art else Image.Resampling.LANCZOS
    return ImageOps.contain(rgba.crop(box), (212, 248), filter_mode)


def make_atlas(overlay=None):
    slots = json.loads((STOCK / "slots.json").read_text(encoding="utf-8"))
    if len(slots) != 21 or slots[0] != "neutral" or len(set(slots)) != len(slots):
        raise ValueError("Expected one neutral portrait and twenty model families")
    if overlay is not None and not overlay.is_dir():
        raise ValueError("Select an existing folder containing replacement PNGs")
    result = Image.new("RGBA", (len(slots) * CELL[0], CELL[1]))
    used = 0
    for index, name in enumerate(slots):
        filename = name + ".png"
        custom = overlay / filename if overlay is not None else None
        use_custom = custom is not None and custom.is_file()
        tile = portrait(custom if use_custom else STOCK / filename, pixel_art=not use_custom)
        x = index * CELL[0] + (CELL[0] - tile.width) // 2
        result.alpha_composite(tile, (x, 252 - tile.height))
        used += int(use_custom)
    if overlay is not None and not used:
        raise ValueError("No matching PNGs in the supplied folder; see assets/portraits/slots.json")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--images", type=Path, help="Local folder of optional replacement PNGs, e.g. GLM.png")
    args = parser.parse_args()
    atlas = make_atlas(args.images)
    dest = ROOT / "dist" / "custom-portraits.png" if args.images is not None else ROOT / "extension" / "desktop" / "portraits.png"
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=dest.parent, prefix=".portraits-", suffix=".png", delete=False) as tmp:
        path = Path(tmp.name)
    try:
        atlas.save(path, format="PNG", optimize=True)
        os.replace(path, dest)
    finally:
        path.unlink(missing_ok=True)
    print(f"{dest.name}: {atlas.width} x {atlas.height}, 21 slots")


if __name__ == "__main__":
    main()
