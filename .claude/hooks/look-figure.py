#!/usr/bin/env python3
"""Check an SVG figure or demo and render it to a PNG, so whoever drew it can look at it before the learner does.

    python3 .claude/hooks/look-figure.py <file.svg>

First it builds Hok's fonts into the figure: KaTeX, the math font of the replies, and IBM Plex Sans, Hok's text font.
A figure is shown as an image, and an image cannot reach the app's fonts, so the font files in
learn/system/templates/fonts/ go into the figure's <style> as one long line between hok-fonts markers. Running it again
replaces that line. A figure with no <style> is left as it is.

Prints `xml ok` and the path of a PNG (Quick Look's render, padded to a square, light mode), or the XML error and
exit 1. One command, so the vault's settings can allow it and drawing never stops on a permission prompt. The PNG goes
to .claude/figure-looks/ (git-ignored, inside the vault so reading it back needs no prompt either), replacing the
last look at the same file. Rules for figures and demos: learn/system/diagrams.md,
learn/system/demos.md.
"""
import base64
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
FONTS = [  # family, style, weight, file in learn/system/templates/fonts/
    ("KaTeX_Main", "normal", 400, "katex-main-regular.woff2"),
    ("KaTeX_Main", "normal", 700, "katex-main-bold.woff2"),
    ("KaTeX_Math", "italic", 400, "katex-math-italic.woff2"),
    ("IBM Plex Sans", "normal", 400, "ibm-plex-sans.woff2"),
]
FONT_LINE = re.compile(r"\n?[ \t]*/\* hok-fonts \*/.*?/\* end hok-fonts \*/", re.S)


def embed_fonts(svg):
    """Put the font line into the figure's first <style>, replacing an older one. Missing font files are skipped."""
    text = open(svg, encoding="utf-8").read()
    if "<style>" not in text:
        return
    faces = []
    for family, style, weight, name in FONTS:
        path = os.path.join(ROOT, "learn/system/templates/fonts", name)
        if os.path.isfile(path):
            data = base64.b64encode(open(path, "rb").read()).decode()
            faces.append(f'@font-face{{font-family:"{family}";font-style:{style};font-weight:{weight};'
                         f'src:url(data:font/woff2;base64,{data}) format("woff2")}}')
    text = FONT_LINE.sub("", text)
    if faces:
        text = text.replace("<style>", "<style>\n    /* hok-fonts */" + "".join(faces) + "/* end hok-fonts */", 1)
    with open(svg, "w", encoding="utf-8") as f:
        f.write(text)


def look(svg):
    if not svg.endswith(".svg") or not os.path.isfile(svg):
        return 2, f"not an SVG file: {svg}"
    xml = subprocess.run(["xmllint", "--noout", svg], capture_output=True, text=True)
    if xml.returncode != 0:
        return 1, (xml.stderr or xml.stdout).strip()
    embed_fonts(svg)
    out = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "figure-looks")
    os.makedirs(out, exist_ok=True)
    stale = os.path.join(out, os.path.basename(svg) + ".png")
    if os.path.exists(stale):
        os.remove(stale)
    try:
        subprocess.run(["qlmanage", "-t", "-s", "1520", "-o", out, svg], capture_output=True, timeout=45)
    except (FileNotFoundError, subprocess.TimeoutExpired):
        return 0, "xml ok\nno render: Quick Look (qlmanage) is missing or timed out; read the file's code instead"
    png = os.path.join(out, os.path.basename(svg) + ".png")
    if not os.path.isfile(png):
        return 0, "xml ok\nno render: Quick Look made no PNG; read the file's code instead"
    return 0, f"xml ok\n{png}"


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print(__doc__.strip().split("\n\n")[1].strip())
        sys.exit(2)
    code, text = look(sys.argv[1])
    print(text)
    sys.exit(code)
