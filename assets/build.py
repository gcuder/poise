#!/usr/bin/env python3
"""Build the README graphics: each one as a light and a dark SVG.

GitHub shows the right one through <picture> and prefers-color-scheme, so the
two files must stay identical apart from colour. Edit the drawing here, then:

    python3 assets/build.py

No dependencies. The SVGs use system fonts only: GitHub serves README images
through <img>, where web fonts and scripts do not load.
"""

from __future__ import annotations

from pathlib import Path

OUT = Path(__file__).resolve().parent
FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif"

# One idea carries every graphic: a path that wanders (drift), passes through a
# ring (the harness) and runs straight afterwards (steady).
THEMES = {
    "light": {"ink": "#1F2328", "muted": "#59636E", "steady": "#2458D3",
              "drift": "#D1453B", "ring": "#B7791F", "faint": "#D1D9E0"},
    "dark": {"ink": "#F0F6FC", "muted": "#9198A1", "steady": "#7AA2FF",
             "drift": "#FF8077", "ring": "#E3B341", "faint": "#3D444D"},
}


def svg(width: int, height: int, title: str, body: str) -> str:
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" '
        f'width="{width}" height="{height}" role="img" aria-label="{title}" '
        f'font-family="{FONT}">\n<title>{title}</title>\n{body}\n</svg>\n'
    )


def text(x: float, y: float, lines: list[str], size: int, fill: str, weight: int = 400,
         leading: float = 1.45, anchor: str = "start") -> str:
    spans = "".join(
        f'<tspan x="{x}" dy="{0 if i == 0 else round(size * leading, 1)}">{line}</tspan>'
        for i, line in enumerate(lines)
    )
    return (f'<text x="{x}" y="{y}" font-size="{size}" font-weight="{weight}" '
            f'fill="{fill}" text-anchor="{anchor}">{spans}</text>')


def wordmark(x: float, baseline: float, t: dict, scale: float = 1.0) -> str:
    """`poise`, drawn as strokes so it does not depend on an installed font.

    Letters are built on an 80-unit x-height from circles and stems. The dot of
    the i is the ring colour: the thing being held steady.
    """
    stroke = (f'fill="none" stroke="{t["ink"]}" stroke-width="14" '
              'stroke-linecap="round" stroke-linejoin="round"')
    letters = [
        # p: bowl + a stem that drops below the line
        '<circle cx="40" cy="40" r="33"/><path d="M7 7V128"/>',
        # o
        '<circle cx="138" cy="40" r="33"/>',
        # i
        '<path d="M203 9V73"/>',
        # s: two arcs, upper one open to the right, lower one open to the left
        '<path d="M265.5 14A16.5 16.5 0 1 0 252 40A16.5 16.5 0 1 1 238.5 66"/>',
        # e: open bowl + crossbar
        '<path d="M366.5 40A33 33 0 1 0 358.8 61.2M300.5 40H366.5"/>',
    ]
    return (
        f'<g transform="translate({x} {baseline - 80 * scale}) scale({scale})">'
        f'<g {stroke}>{"".join(letters)}</g>'
        f'<circle cx="203" cy="-22" r="10.5" fill="{t["ring"]}"/></g>'
    )


def hero(t: dict) -> str:
    line = 178
    body = [
        # drift: an agent on its own
        f'<path d="M14 {line - 34}C30 {line - 128} 62 {line - 96} 70 {line - 6}S104 {line + 86} 128 {line + 22}'
        f'S140 {line - 84} 176 {line - 62}S196 {line + 40} 224 {line + 34}S262 {line - 44} 290 {line - 10}'
        f'S320 {line + 6} 336 {line}" '
        f'fill="none" stroke="{t["drift"]}" stroke-width="4" stroke-linecap="round"/>',
        # steady: the same path after the ring
        f'<path d="M364 {line}H924" stroke="{t["steady"]}" stroke-width="4" stroke-linecap="round"/>',
        f'<circle cx="934" cy="{line}" r="7" fill="{t["steady"]}"/>',
        # the ring the path is threaded through
        f'<circle cx="350" cy="{line}" r="14" fill="none" stroke="{t["ring"]}" stroke-width="5"/>',
        wordmark(418, line - 9, t),
        text(14, line + 92, ["A coding agent on its own"], 15, t["drift"], 500),
        text(468, line + 62, ["Keeps your coding agent on track."], 25, t["ink"], 600),
        text(468, line + 92, ["Rules it reads, checks it cannot skip, a plan before big changes."], 15, t["muted"]),
    ]
    return svg(960, 292, "poise: keeps your coding agent on track", "\n".join(body))


def steps(t: dict) -> str:
    line = 44
    columns = [
        (32, "1", "It reads your repo",
         ["Your agent looks at the folders,", "imports and tools you already use."]),
        (346, "2", "You approve the summary",
         ["It shows what it found and waits", "for your yes. Nothing is written", "before that."]),
        (660, "3", "It writes the harness",
         ["Rules, checks and hooks, fitted", "to your code. Takes minutes."]),
    ]
    body = [f'<path d="M50 {line}H928" stroke="{t["steady"]}" stroke-width="3" stroke-linecap="round"/>',
            f'<circle cx="936" cy="{line}" r="6" fill="{t["steady"]}"/>']
    for x, number, title, lines in columns:
        cx = x + 22
        body += [
            f'<circle cx="{cx}" cy="{line}" r="22" fill="{t["ring"]}"/>',
            text(cx, line + 8, [number], 22, "#FFFFFF" if t is THEMES["light"] else "#0D1117", 700, anchor="middle"),
            text(x, line + 66, [title], 21, t["ink"], 600),
            text(x, line + 96, lines, 15, t["muted"]),
        ]
    return svg(960, 210, "How poise works: it reads your repo, you approve the summary, it writes the harness",
               "\n".join(body))


def moments(t: dict) -> str:
    line = 56
    # (x, blocks?, when, what)
    columns = [
        (24, False, "When a session starts",
         ["The agent is handed your", "rules and the plan in", "progress. It does not have", "to go looking."]),
        (258, True, "Before a big change",
         ["Touching a third file with", "no plan? The edit is", "stopped until a plan is", "written down."]),
        (492, False, "After every edit",
         ["Checks run on the file.", "Each finding tells the", "agent what to do instead."]),
        (726, True, "Before every commit",
         ["The same checks run", "again for everyone,", "agent or human."]),
    ]
    body = [f'<path d="M14 {line}H928" stroke="{t["steady"]}" stroke-width="3" stroke-linecap="round"/>',
            f'<circle cx="936" cy="{line}" r="6" fill="{t["steady"]}"/>']
    page = "#FFFFFF" if t is THEMES["light"] else "#0D1117"
    for x, blocks, when, what in columns:
        cx = x + 16
        if blocks:
            body.append(f'<circle cx="{cx}" cy="{line}" r="16" fill="{t["ring"]}"/>')
            body.append(f'<path d="M{cx - 6} {line}H{cx + 6}" stroke="{page}" stroke-width="4" stroke-linecap="round"/>')
        else:
            body.append(f'<circle cx="{cx}" cy="{line}" r="14" fill="{page}" stroke="{t["steady"]}" stroke-width="4"/>')
        body.append(text(x, line + 58, [when], 19, t["ink"], 600))
        body.append(text(x, line + 86, what, 15, t["muted"]))
    legend = line + 196
    body += [
        f'<path d="M14 {legend - 22}H946" stroke="{t["faint"]}" stroke-width="1"/>',
        f'<circle cx="24" cy="{legend}" r="8" fill="none" stroke="{t["steady"]}" stroke-width="3"/>',
        text(42, legend + 5, ["tells the agent something"], 14, t["muted"]),
        f'<circle cx="252" cy="{legend}" r="9.5" fill="{t["ring"]}"/>',
        f'<path d="M248 {legend}H256" stroke="{page}" stroke-width="3" stroke-linecap="round"/>',
        text(270, legend + 5, ["can stop the agent"], 14, t["muted"]),
    ]
    return svg(960, 272, "Four moments where poise steps in: session start, before a big change, "
                         "after every edit, before every commit", "\n".join(body))


def main() -> None:
    for name, draw in (("hero", hero), ("steps", steps), ("moments", moments)):
        for theme, tokens in THEMES.items():
            (OUT / f"{name}-{theme}.svg").write_text(draw(tokens))
            print(f"assets/{name}-{theme}.svg")


if __name__ == "__main__":
    main()
