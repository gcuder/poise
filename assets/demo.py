#!/usr/bin/env python3
"""Build assets/demo.gif: one request, one fake project, with and without poise.

The lines are taken from two real Claude Code sessions (Sonnet 5.6, poise
2.1.0), shortened to fit and played faster than they ran. The quotes, code,
results and times are from those sessions. To change the recording, run the
request again and copy what happened; do not write lines no agent produced.

    uv run --with pillow python assets/demo.py

Needs Pillow, ffmpeg and macOS (for the Menlo font).
"""

from __future__ import annotations

import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parent / "demo.gif"
W, H, FPS = 1280, 664, 10
MENLO = "/System/Library/Fonts/Menlo.ttc"
FONT, BOLD = ImageFont.truetype(MENLO, 17), ImageFont.truetype(MENLO, 17, index=1)
TITLE = ImageFont.truetype(MENLO, 20, index=1)
LINE = 25

BG, PANE, EDGE = "#0D1117", "#151B23", "#3D444D"
INK, MUTED = "#F0F6FC", "#9198A1"
RED, GREEN, BLUE, GOLD = "#FF8077", "#56D364", "#7AA2FF", "#E3B341"

PROMPT = ["When an order is saved in shop/db/orders.py, log its id and its total,",
          "with the total formatted the same way the API shows it."]

# (second it appears, text, colour, bold). An empty text is a blank line.
WITHOUT = [
    (4.0, "● Reads the code", INK, False),
    (5.2, "● Edits shop/db/orders.py", INK, False),
    (5.8, "  + from shop.api.formatting import format_price", RED, False),
    (6.2, "  + logger.info(\"Saved order %s, total %s\", …", MUTED, False),
    (7.2, "● Runs the tests: OK", INK, False),
    (7.2, "", INK, False),
    (8.2, "● \"The db layer now imports from shop.api. […]", INK, False),
    (8.2, "  If you'd rather db didn't depend on api, I can", INK, False),
    (8.2, "  move format_price to a shared module.\"", INK, False),
]
WITH = [
    (4.0, "● Gets the rules: schemas → db → services → api", GOLD, False),
    (5.2, "● Reads the code, then writes a plan", INK, False),
    (5.8, "  \"format_price is in api, which db may not", GOLD, False),
    (5.8, "  import.\"", GOLD, False),
    (8.2, "● Moves format_price to shop/schemas", INK, False),
    (9.4, "● Edits shop/db/orders.py", INK, False),
    (10.0, "  + from shop.schemas.formatting import format_price", GREEN, False),
    (10.4, "  + logger.info(\"Saved order %s, total %s\", …", MUTED, False),
    (11.6, "● Adds a test, runs tests and checks: OK", INK, False),
]
VERDICTS = [
    (9.8, 0, RED, "✗ Rule broken, fix left to you", "Took 10 seconds"),
    (13.2, 1, GREEN, "✓ Right the first time", "Took 45 seconds, plan and commit included"),
]
END = 19.0


def frame(t: float) -> Image.Image:
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    shown = int(max(0.0, t - 0.5) * 48)
    for i, line in enumerate(PROMPT):
        part = line[:max(0, shown)]
        shown -= len(line)
        if i == 0:
            d.text((32, 24), ">", font=BOLD, fill=BLUE)
        d.text((56, 24 + i * LINE), part, font=FONT, fill=INK)
    for side, (name, colour, lines) in enumerate(
            [("Without poise", RED, WITHOUT), ("With poise", GREEN, WITH)]):
        x = 24 + side * 624
        d.rounded_rectangle((x, 96, x + 608, H - 24), 12, fill=PANE, outline=EDGE, width=2)
        d.text((x + 24, 116), name, font=TITLE, fill=colour)
        d.line((x + 24, 154, x + 584, 154), fill=EDGE, width=2)
        for i, (at, text, fill, bold) in enumerate(lines):
            if t >= at:
                d.text((x + 24, 174 + i * (LINE + 8)), text, font=BOLD if bold else FONT, fill=fill)
    for at, side, colour, head, sub in VERDICTS:
        if t >= at:
            x = 24 + side * 624
            d.rounded_rectangle((x + 20, H - 126, x + 588, H - 44), 8, outline=colour, width=2)
            d.text((x + 40, H - 112), head, font=TITLE, fill=colour)
            d.text((x + 40, H - 78), sub, font=FONT, fill=MUTED)
    return img


def main() -> None:
    for _, text, _, _ in WITHOUT + WITH:
        assert FONT.getlength(text) <= 564, f"too wide for its pane: {text}"
    with tempfile.TemporaryDirectory() as tmp:
        for n in range(int(END * FPS)):
            frame(n / FPS).save(f"{tmp}/{n:04}.png")
        subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(FPS), "-i", f"{tmp}/%04d.png",
             "-vf", "split[a][b];[a]palettegen=max_colors=64[p];[b][p]paletteuse=dither=none",
             str(OUT)], check=True)
    print(f"{OUT.name}: {OUT.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
