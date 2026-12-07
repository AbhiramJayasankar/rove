"""Turns the fonts Rove ships into WOFF2 (lossless, Brotli-compressed).

Commissioner's slant, flair and volume axes are pinned at their defaults, which is what the page
already showed: Rove's styles only vary weight. Glyphs are all kept.

    pip install fonttools brotli
    python scripts/compress-fonts.py <commissioner.ttf> <syne.ttf>
"""
import sys
from pathlib import Path
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

out = Path(__file__).resolve().parent.parent / "public" / "fonts"
for source in sys.argv[1:]:
    font = TTFont(source)
    pinned = {a.axisTag: a.defaultValue for a in font["fvar"].axes if a.axisTag != "wght"}
    if pinned:
        font = instantiateVariableFont(font, pinned)
    font.flavor = "woff2"
    target = out / (Path(source).stem + ".woff2")
    font.save(target)
    print(f"{source}: {Path(source).stat().st_size // 1024} KB -> {target.name}: {target.stat().st_size // 1024} KB")
