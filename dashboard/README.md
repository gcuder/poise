# poise dashboard

See your [poise](../README.md) repositories in your browser: what their docs say, which plans are open, whether the code keeps its rules, and the rules themselves. One dashboard shows all your projects and their git worktrees.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/overview-dark.png">
  <img src="screenshots/overview-light.png" width="920" alt="The overview page. Its headline reads: One plan waits for you. Six findings for your agent. Below are the open tasks, each with one button, and the layers of the code drawn as stations on a line.">
</picture>

## The `poise` command

You need Python 3.10+. There is nothing else to install or build.

Install the `poise` command with [uv](https://docs.astral.sh/uv/):

```bash
uv tool install "git+https://github.com/gcuder/poise#subdirectory=dashboard"
```

Then, from any folder:

| Command | What it opens |
|---|---|
| `poise` | The repository you are in, or else the list of your projects |
| `poise path/to/repo` | That repository |
| `poise --help` | Every option |

Two more commands look after the harness of the repository you are in, or of the one you name:

| Command | What it does |
|---|---|
| `poise doctor` | Lists what is missing, out of date or edited by hand. Changes nothing |
| `poise upgrade` | Shows what a newer poise would change, and does it once you agree. `--dry-run` only shows it, `--yes` does not ask |

They use the newest poise skill installed for your agents, so run poise's install line again to get a newer one. A harness from poise 1 is upgraded by your agent: say "upgrade harness".

`uv tool upgrade poise-dashboard` updates it, and `uv tool uninstall poise-dashboard` removes it. With pipx it is `pipx install` and the same address. From a clone, `uv tool install ./dashboard` installs your copy, and `make dashboard` runs it without installing.

Inside a repository with a harness, or with its path, the dashboard opens that repository and remembers it. Anywhere else it opens the list of your projects.

It runs until you press Ctrl-C. `--no-browser` only prints the link, and `--port 4517` uses a fixed port.

## Projects and worktrees

The first page lists your projects, and every plan that waits for you in any of them. Add a repository there by its path. One without a harness can be added too: it gives you the instruction to paste to your agent, which then sets the harness up.

**Worktrees show up by themselves**, a few seconds after they are created, wherever they are. It does not matter which tool made them: git knows them all. Each has its own docs, plans, findings and settings. Switch with the name at the top of the side, or with ⌘K.

- A worktree needs the harness on its branch, so commit the harness first.
- Every worktree carries a copy of the plans in the repository. A plan is listed under a worktree once it is changed, written or submitted there.
- When an agent submits a plan in any worktree of any project, it opens in the dashboard you have open.

The list is kept in `~/.config/poise/projects.json`. Taking a project off the list touches nothing in it.

## What you see

| Page | What it is for |
|---|---|
| **Overview** | What waits for you, what waits for your agent, and the layers of your code |
| **Docs** | Every document by kind, tag and trust. The map shows which ones link to each other |
| **Plans** | Progress of each plan. Review one, comment on any part of it, and approve it. "All worktrees" shows the plans of every worktree together, and which finished ones are not in the main checkout yet. "Decisions" lists what was chosen in every plan, with a search |
| **Quality** | The boundary, style and docs checks, the largest files, and the gaps your team wrote down |
| **Settings** | `poise.json` as a form. You see the exact change before it is saved |

Press ⌘K (Ctrl K) to search all documents. Pages follow the files: when your agent ticks off a step, the plan moves.

A submitted plan opens in the dashboard if it is on your screen. A separate tab opens if the page is hidden, if you have unsaved settings, or if you are in the middle of another review. This needs a harness of the same version or newer: run `poise upgrade`, or say "upgrade harness" to your agent.

A plan's page draws its `## Changes` list on the layers of your code: which layers it touches, and which files are new, changed or removed. Each bullet starts with the files in backticks. Start the note with "new" or "removed" to say so yourself. Otherwise a file that does not exist yet counts as new. The imports are the ones in the code today, not a prediction.

Below the plan, its history lists the review rounds with their comments, the approval, and the commits that touched the plan file (among the last 400 that touched the docs). Review rounds are only on the machine where they happened.

The docs pages use the [Open Knowledge Format](https://github.com/GoogleCloudPlatform/open-knowledge-format) frontmatter that poise writes: type, description, tags, who wrote a document, who checked it, and when it is due for a review. Without frontmatter the pages still work and show less.

## What it can change

Three things: your decision on a plan, `poise.json`, and your list of projects. Docs, plans and code are read only.

- It answers only this machine, and only with the link it printed.
- It runs the scripts in `scripts/` of the projects on the list and of their worktrees, as your agent's hooks do. It looks for no other repositories, so add only what you trust.
- If an agent starts it, it is view only and shows only the repository it was started in, so an agent cannot approve its own plan there. Like the rest of poise this stops slips. It is not a sandbox.
- A setting is not saved if `poise.json` changed after you looked at the comparison.

## How it is built

```
poise_dashboard/
├── __main__.py    the command
├── server.py      the web server: pages, answers, and the review page
├── commands.py    poise doctor and poise upgrade
├── projects.py    the list of projects, and the worktrees git knows of each
├── harness.py     runs worker.py in a fresh process for each question
├── worker.py      imports the repository's own scripts/ and answers with them
├── settings.py    checks, compares and saves poise.json
└── static/        the page: plain HTML, CSS and JavaScript modules, no build step
```

The dashboard has no rules of its own. Findings come from the repository's `scripts/`, so they are what `make check` and `make gc` report, and the review page is the repository's `scripts/plan_review.html`.

`static/fonts.css` and `static/kit.css` are copies from `poise/templates/core/scripts/` (`plan_fonts.css`, and the `<style id="kit">` block of `plan_review.html`). A test fails when they differ.
