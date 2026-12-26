"""Builds public/_/fonts.css: the two main fonts, trimmed to the weights in use and embedded.

Embedded, they arrive with the styles, before the first paint. A page then never shows another font first.
Run: uv run --no-project --with fonttools --with brotli python scripts/fonts.py
"""
import base64
import io
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

root = Path(__file__).parent.parent
css = "/* Built by scripts/fonts.py. */\n"
for name, file in (("Newsreader", "newsreader"), ("Inter", "inter")):
    font = instantiateVariableFont(TTFont(root / f"fonts/{file}.woff2"), {"wght": (400, 400, 700)})
    font.flavor = "woff2"
    font.save(out := io.BytesIO())
    data = base64.b64encode(out.getvalue()).decode()
    css += f'@font-face {{ font-family: {name}; src: url(data:font/woff2;base64,{data}) format("woff2"); font-weight: 400 700; }}\n'
(root / "public/_/fonts.css").write_text(css)
