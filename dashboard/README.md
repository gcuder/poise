# poise dashboard

See a [poise](../README.md) repository in your browser: what its docs say, which plans are open, whether the code keeps its rules, and the rules themselves.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/overview-dark.png">
  <img src="screenshots/overview-light.png" width="920" alt="The overview page. Its headline reads: One plan waits for you. Six findings for your agent. Below are the open tasks, each with one button, and the layers of the code drawn as stations on a line.">
</picture>

## Start it

You need Python 3.10+ and a repository that already has a poise harness (`poise.json` and `scripts/`). There is nothing else to install or build.

With [uv](https://docs.astral.sh/uv/), inside your project:

```bash
uvx --from "git+https://github.com/gcuder/poise#subdirectory=dashboard" poise-dashboard
```

From a clone of poise:

```bash
make dashboard repo=/path/to/your/project
```

The page opens in your browser and runs until you press Ctrl-C. `--no-browser` only prints the link, and `--port 4517` uses a fixed port.

## What you see

| Page | What it is for |
|---|---|
| **Overview** | What waits for you, what waits for your agent, and the layers of your code |
| **Docs** | Every document by kind, tag and trust. The map shows which ones link to each other |
| **Plans** | Progress of each plan. Review one, comment on any part of it, and approve it. "Decisions" lists what was chosen in every plan, with a search |
| **Quality** | The boundary, style and docs checks, the largest files, and the gaps your team wrote down |
| **Settings** | `poise.json` as a form. You see the exact change before it is saved |

Press ⌘K (Ctrl K) to search all documents. Pages follow the files: when your agent ticks off a step, the plan moves.

When your agent submits a plan and the dashboard is on your screen, the plan opens right there. A separate tab opens if the page is hidden, if you have unsaved settings, or if you are in the middle of another review. This needs a harness of the same version or newer: say "upgrade harness" to your agent.

A plan's page draws its `## Changes` list on the layers of your code: which layers it touches, and which files are new, changed or removed. Each bullet starts with the files in backticks. Start the note with "new" or "removed" to say so yourself. Otherwise a file that does not exist yet counts as new. The imports are the ones in the code today, not a prediction.

Below the plan, its history lists the review rounds with their comments, the approval, and the commits that touched the plan file (among the last 400 that touched the docs). Review rounds are only on the machine where they happened.

The docs pages use the [Open Knowledge Format](https://github.com/GoogleCloudPlatform/open-knowledge-format) frontmatter that poise writes: type, description, tags, who wrote a document, who checked it, and when it is due for a review. Without frontmatter the pages still work and show less.

## What it can change

Two things: your decision on a plan, and `poise.json`. Docs, plans and code are read only.

- It answers only this machine, and only with the link it printed.
- If an agent starts it, it is view only, so an agent cannot approve its own plan there. Like the rest of poise this stops slips. It is not a sandbox.
- A setting is not saved if `poise.json` changed after you looked at the comparison.

## How it is built

```
poise_dashboard/
├── __main__.py    the command
├── server.py      the web server: pages, answers, and the review page
├── harness.py     runs worker.py in a fresh process for each question
├── worker.py      imports the repository's own scripts/ and answers with them
├── settings.py    checks, compares and saves poise.json
└── static/        the page: plain HTML, CSS and JavaScript modules, no build step
```

The dashboard has no rules of its own. Findings come from the repository's `scripts/`, so they are what `make check` and `make gc` report, and the review page is the repository's `scripts/plan_review.html`.

`static/fonts.css` and `static/kit.css` are copies from `poise/templates/core/scripts/` (`plan_fonts.css`, and the `<style id="kit">` block of `plan_review.html`). A test fails when they differ.
