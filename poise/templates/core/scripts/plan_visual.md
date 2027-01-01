# How to make a plan people can see

The user reads your plan as one document: pictures that explain, with text only
where a picture cannot. Anything that can be shown is shown, in the section it
belongs to. Nothing is said twice.

## Where figures go

Put a `poise-figure` block inside the section it explains. The paragraph right after
a figure becomes its caption: one or two sentences with the point to take away.

| Section | Draw | Keep as text |
|---|---|---|
| Summary | the change itself: the new screen with real content, or the system before and after | one or two sentences, shown under the title |
| Context | what goes wrong today, where it goes wrong | the caption |
| Approach | how it works: a real value travelling through the parts and changing on the way | the caption, and what cannot be seen, such as a guarantee |
| Decisions | the choice, when it has a shape: both options, drawn to the same scale | the table, one short row per choice |
| Risks | the place where it breaks, and what catches it | the table, in a few words |
| Verification | the cases and their results, if they can be drawn | the commands |

- Summary and Approach always have a figure. So does every other section where something
  can be shown; most plans have 4 to 6, and 12 is the limit. Draw first, then delete every
  sentence the figure made unnecessary. Summary, Context and Approach together stay under
  160 words.
- Summary, Approach, Decisions, Steps and Verification are required. Leave out other
  sections that have nothing to add.
- The page itself draws these from their text, so keep the text short and do not draw it
  again: Scope (`In:` and `Out:` lists), Changes (``- `path`: what``) as a file tree, the
  Decisions table (Question, Choice, Why, and `Name: reason` for Rejected), Open questions
  (`assumed: …`), and Steps (`files:` and `done when:`).

## The look

Every plan looks like the same well-made report: calm, precise, modern. White cards on
a cool grey page, thin lines, small type, much space, and one blue that always means
"this is new". The page brings the cards, fonts and headings. A figure only draws
what goes inside its card, and looks right when nothing in it is decoration.

Your figure starts with this style sheet, in light and dark mode:

| Use | For |
|---|---|
| `--ink`, `--ink-2` | text, and secondary text |
| `--line`, `--axis` | hairlines, and stronger lines and outlines |
| `--surface`, `--plane` | the card, and the grey behind it |
| `--accent`, `--wash`, `--accent-soft` | what is new: lines and bars, its pale fill, and its "before" |
| `--loss`, `--loss-wash`, `--bad-text`, `--good-text` | failures and losses; the words "worse" and "better" |
| `--orange`, `--green` | a third and fourth series, only when needed |
| `--font-body`, `--font-display`, `--font-mono` | nearly everything; a title inside a drawn screen; code and ids |
| `class="box"`, with `new` or `gone` | a component, for HTML and for SVG `<rect rx="8">`: outlined; blue for new; dashed for removed |
| `<i class="arrow"></i>` | an arrow between boxes in a flex row; it points down when they stack |
| `class="flow"` | a connecting line in SVG |
| `class="sub"`, `chip`, `chip gone`, `pill`, `pill new` | secondary text, and small labels |

**Colours come only from these variables**; fixed colours are sent back. Most of a figure is
ink and grey, so that the blue is seen.

## What a good figure is

- **Show the real thing**: the actual screen, real values, the true shape of the data,
  amounts to scale. A search shows the word being found; a limit shows the request that
  gets turned away.
- **One idea, readable at a glance**, in the form that fits it:
  - a flow of 3 to 6 boxes with what passes between them on the arrows; old way above, new
    way below, lined up so that the difference is the blue part
  - one example followed step by step, in a grid: rows are items, columns are stages
  - bars, a segmented whole or a before-and-after pair, to scale, each with its number
  - a timeline, with the moment that matters marked
  - a piece of the real screen, with the new part in blue
- **Not a row of boxes by default.** Boxes with names in them are a list in disguise. At most
  one figure in a plan is a flow of boxes, and then each box holds the real value at that
  point. For everything else find the form that only fits this content.
- **Full and finished**: it uses the whole width, every column lines up, and it has the detail
  that makes it true (the number, the unit, the state, the exception). A figure less than 120
  pixels high is usually a sentence; write the sentence.
- **Precise**: lines 1.5 thick, corners 8, bars 12 to 28 high, drawn arrows, everything
  on a grid, equal gaps. Numbers use `font-variant-numeric: tabular-nums`.
- **Type**: names 13 to 15 pixels in weight 600, explanations 12 to 13 in `--ink-2`, one large
  number at most. No capitals, no headings inside figures.
- **Words are labels and values.** No sentences: the caption has those. Over 90 words a figure
  is sent back; aim for 40.
- **Let it switch or move only when that explains**: before and after with hidden radio
  buttons, `<label>` and `:checked`, or a value on its path. Start in the state that says the
  most. Hold still under `@media (prefers-reduced-motion: reduce)`.
- **Never**: shadows, gradients, emoji, icons as decoration, a frame or background around the
  whole figure, a legend where a direct label fits.

## What a figure is made of

- Static HTML with `<style>` and inline `<svg>`. No scripts, no event handlers, nothing
  loaded from outside. Images only as `data:` or drawn.
- **`data-part="Short name"` on everything the user may want to comment on**, at least
  two per figure: a component, a connection, an option, a risk. They click it, and the
  name is what you get back. SVG groups work too. Use the same name for the same thing in
  every figure, and keep names when you revise.
- It is up to 880 pixels wide and as tall as its content, usually 150 to 400. Fill the width.
  Use `%`, `rem` and `clamp()`, not `vh`. It must also work at 300 pixels wide: stack with
  `@media (max-width: 600px)`, and cut nothing off.
- CSS grid and flex for anything that holds text; SVG for lines and shapes. Text in SVG
  shrinks with the drawing and does not wrap, so on narrow screens it becomes unreadable:
  prefer HTML for labels, and check that nothing overlaps.

## An example

"Photos are made smaller before they are stored", for the Approach of a plan. One real case per
row, one stage per column, sizes to scale, blue for what is new, and the exception shown too:

```html
<style>
  .grid { display: grid; grid-template-columns: 92px 5fr 2fr 2fr; align-items: center; font-size: 13px; }
  .grid > * { padding: 9px 14px 9px 0; min-height: 46px; border-bottom: 1px solid var(--line); display: flex; align-items: center; gap: 8px; }
  .grid > .head { min-height: 0; font-weight: 600; border-color: var(--axis); }
  .grid > :nth-last-child(-n+4) { border-bottom: 0; }
  .bar { height: 14px; border-radius: 0 4px 4px 0; background: var(--axis); }
  .small { background: var(--accent); }
  b { font-weight: 600; font-variant-numeric: tabular-nums; }
  @media (max-width: 600px) { .grid { grid-template-columns: 64px 3fr 2fr 2fr; } .grid > * { padding-right: 8px; } }
</style>
<div class="grid">
  <div class="head">Photo</div><div class="head">Uploaded</div><div class="head">Resized</div><div class="head">Stored</div>

  <div>beach.jpg</div>
  <div data-part="Uploaded size"><i class="bar" style="width:72%"></i><b>8.4 MB</b></div>
  <div data-part="Resize step"><i class="bar small" style="width:14px"></i><b>0.6 MB</b></div>
  <div><span class="chip">1 file, 3 sizes</span></div>

  <div>cat.png</div>
  <div><i class="bar" style="width:20%"></i><b>2.3 MB</b></div>
  <div><i class="bar small" style="width:9px"></i><b>0.4 MB</b></div>
  <div><span class="chip">1 file, 3 sizes</span></div>

  <div>film.mov</div>
  <div><i class="bar" style="width:92%"></i></div>
  <div data-part="Wrong type"><span class="chip gone">not a photo</span></div>
  <div class="sub">nothing kept</div>
</div>
```

Its caption: "Only the small copies are stored. Anything that is not a photo is turned away
before it costs space."

Before you submit, go through it as the user: do you understand the change from the
pictures alone? Which sentence could still be a picture? What can be taken away?
