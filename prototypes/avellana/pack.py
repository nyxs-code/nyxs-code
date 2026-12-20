"""Compress the sheets that build.mjs rendered without loss. Run it after: python pack.py"""
import io
import pathlib
from PIL import Image

sheets = pathlib.Path(__file__).parents[2] / "public" / "mascot" / "avellana"
total = 0
for path in sorted(sheets.glob("*.webp")):
    data = io.BytesIO()
    Image.open(path).convert("RGBA").save(data, "WEBP", quality=80, alpha_quality=60, method=6)
    path.write_bytes(data.getvalue())
    total += len(data.getvalue())
print(round(total / 1e6, 1), "MB")
