# How to make a plan people can see

The user reads your plan as one document: pictures that explain, with text only
where a picture cannot. Anything that can be shown is shown, in the section it
belongs to. Nothing is said twice.

## Where figures go

Put a `poise-figure` block inside the section it explains, before any text there.

| Section | Draw | Keep as text |
|---|---|---|
| Summary | the change itself: the new screen with real content, or the system before and after | one or two sentences |
| Context | what goes wrong today, where it goes wrong | nothing, or the one fact that matters |
| Approach | how it works: a real value travelling through the parts and changing on the way | what cannot be seen, such as a guarantee |
| Decisions | the choice, when it has a shape: both options side by side, drawn to the same scale | the table, one short row per choice |
| Steps | how the thing grows, when the order is not obvious | the `- [ ]` list with `files:` and `done when:` |
| Risks | the place where it breaks, and what catches it | the table, in a few words |
| Verification | the finished state with the check where it runs, if it can be drawn | the commands |

- Summary and Approach always have a figure. So does every other section where something
  can be shown; most plans have 4 to 7, and 12 is the limit. Draw first, then delete every sentence the figure made
  unnecessary. Summary, Context and Approach together stay under 160 words.
- Summary, Approach, Decisions, Steps and Verification are required. Leave out other
  sections that have nothing to add, or where the figure says it all.
- The page itself draws these from their text, so keep the text short and do not draw it again:
  Scope (`In:` and `Out:` lists) as a boundary, Changes (``- `path`: what``) as a file tree with
  new, changed and removed files, the Decisions table (Question, Choice, Why, `Name: reason`
  for Rejected) as roads taken and not taken, and Steps as a route.

## What a good figure is

Design each one for this plan, with the ambition of an artifact made by hand.

- **Show the real thing**: the actual screen, real values, the true shape of the data,
  amounts to scale. A search shows the word being found; a limit shows the request that
  gets turned away.
- **Draw.** SVG paths, patterns, masks and shadows make shapes with form and material.
  A flowchart of labelled boxes is a list in disguise. Arrows are drawn lines, never
  typed characters.
- **One idea, large.** Each figure answers one question at a glance, and differs in form
  from the others. Together they look like one hand made them.
- **Let it move or switch when that explains**: a value travelling its path with CSS or
  `<animateMotion>`, or before and after with hidden radio buttons, `<label>` and
  `:checked`. Start in the state that says the most. Hold still under
  `@media (prefers-reduced-motion: reduce)`.
- **Words are labels and values.** No sentences, captions or titles inside a figure: the
  section around it has those. Over 90 words it is sent back; aim for 30.
- **Nothing generic**: no rows of equal cards, no icon plus title plus sentence, no
  gradient blobs, no emoji, no small capital labels.

## One look for the whole plan

Start the plan, right under its title, with a `poise-theme` block. The text and every
figure share it:

```
--paper: #eef1ec;
--ink: #17211b;
--muted: #5a675f;
--line: #c5cdc6;
--accent: #0b6e4f;
--display: "Avenir Next", "Segoe UI", sans-serif;
--text: Charter, "Iowan Old Style", Georgia, serif;
```

Take the colours and type from the subject, its product or its domain, not from habit.
If the project has a design system, use it. Avoid cream with a serif and terracotta, and
black with one neon accent. `--ink` and `--muted` need clear contrast on `--paper`.
Use the variables in the figures (`var(--accent)`), plus two or three colours of their
own, each with one meaning in the whole plan: new, changed and removed always look the same.

## What a figure is made of

- Static HTML with `<style>` and inline `<svg>`. No scripts, no event handlers, nothing
  loaded from outside. System fonts only. Images only as `data:` or drawn.
- **`data-part="Short name"` on everything the user may want to comment on**, at least
  two per figure: a component, a connection, an option, a risk. They click it, and the
  name is what you get back. SVG groups work too. Use the same name for the same thing in
  every figure, and keep names when you revise.
- It stands directly on the plan's paper: no background or frame around the whole figure.
- It is up to 1040 pixels wide and as tall as its content. Fill the width, from the left edge,
  where the text starts, to the right. Use `%`, `rem` and `clamp()`,
  not `vh`. It must also work at 340 pixels wide, with nothing cut off.
- CSS grid and flex for anything that holds text; SVG for lines and shapes. Text in SVG
  does not wrap: leave room, and check that nothing overlaps. At least 13 pixels.

Before you submit, go through it as the user: do you understand the change from the
pictures alone? Which sentence could still be a picture?
