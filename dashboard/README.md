# poise dashboard

See your [poise](../README.md) repositories in your browser: what they have to do and why, which plans are open, whether the code keeps its rules, and the rules themselves. One dashboard shows all your projects and their git worktrees.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/overview-dark.png">
  <img src="screenshots/overview-light.png" width="920" alt="The overview page. At the top is a list of four things that need review: three plans and a proposed decision. Below are the findings in the code, with the layers and two imports that break their order, the plans in progress and the specs that are not met yet. The side lists the pages: Search, Overview, Plans, Decisions, Specs, Docs, Quality and Settings.">
</picture>

## The `poise` command

It comes with poise. You need Python 3.10+ and nothing else:

```bash
curl -fsSLO https://raw.githubusercontent.com/gcuder/poise/2.3.0/install.sh
sh install.sh
```

Then, from any folder:

| Command | What it opens |
|---|---|
| `poise` | The list of your projects, wherever you start it. Click one to be in it |
| `poise path/to/repo` | The same list, with that repository added |
| `poise --help` | Every option |

Two more commands look after the harness of the repository you are in, or of the one you name:

| Command | What it does |
|---|---|
| `poise doctor` | Lists what is missing, out of date or edited by hand. Changes nothing |
| `poise upgrade` | Shows what a newer poise would change, and does it once you agree. `--dry-run` only shows it, `--yes` does not ask |

They use the newest poise skill installed for your agents, so get a newer one with the install lines of the newest release, in [poise's README](../README.md#quickstart). A harness from poise 1 is upgraded by your agent: say "upgrade harness".

To update, run those install lines of the newest release. From a clone, `make sync` installs your copy, and `make dashboard` runs it without installing.

Start it inside a repository with a harness, and that repository is added to the list.

It runs until you press Ctrl-C. `--no-browser` only prints the link, and `--port 4517` uses a fixed port.

## Projects and worktrees

The first page lists your projects, with the plans you have to review and the documents that need a look in each. “Open project” takes you to one, and “All projects” back. “Add project” takes the path of a repository. One without a harness can be added too: it is listed under “Setup required”, with the instructions to paste to your agent, which then sets the harness up.

**Worktrees show up by themselves**, a few seconds after they are created, wherever they are. It does not matter which tool made them: git knows them all. Each has its own docs, plans, findings and settings. Switch at the top right, or in the search. A plan that waits for you in another worktree is on the overview too.

- A worktree needs the harness on its branch, so commit the harness first.
- Every worktree carries a copy of the plans in the repository. A plan is listed under a worktree once it is changed, written or submitted there.
- When an agent submits a plan in any worktree of any project, it opens in the dashboard you have open.

The list is kept in `~/.config/poise/projects.json`. Taking a project off the list touches nothing in it.

## What you see

| Page | What it is for |
|---|---|
| **Search** | Every document, plan, worktree and project, from any page with ⌘K (Ctrl K) or / |
| **Overview** | What needs your review, whether the code keeps its order, and the plans and specs that are still open |
| **Specs** | What the product has to do. Each spec shows how many of its acceptance criteria are met, the decisions behind it and the plans that worked on it |
| **Decisions** | What is proposed, what is in effect, and what was superseded. A decision starts with what was decided and what not to do. The search also finds the smaller choices made in plans |
| **Plans** | Progress of each plan. Review one, comment on any part of it, and approve it. The plans of every worktree are listed together, unless you pick one. A plan shows its steps first, and its scope, approach, file changes and history on pages of their own. It names the specs and decisions it belongs to |
| **Docs** | Guides, references and every other document |
| **Quality** | The boundary, style, slop-guard and docs checks, the largest files, and the gaps your team wrote down |
| **Settings** | `poise.json` as a form, one page per subject. “View changes” shows the exact change before you save it. slop-guard's rules are listed by language and group: search them, switch a group on, leave a single rule out |

Pages follow the files: when your agent ticks off a step, the plan moves.

A submitted plan opens in the dashboard if it is on your screen. A separate tab opens if the page is hidden, if you have unsaved settings, or if you are in the middle of another review. This needs a harness of the same version or newer: run `poise upgrade`, or say "upgrade harness" to your agent.

The “file changes” of a plan are its `## Changes` list, drawn on the layers of your code: which layers it touches, and which files are new, changed or removed. Each bullet starts with the files in backticks. Start the note with "new" or "removed" to say so yourself. Otherwise a file that does not exist yet counts as new. The imports are the ones in the code today, not a prediction.

Its history lists the review rounds with their comments, the approval, and the commits that touched the plan file (among the last 400 that touched the docs). Review rounds are only on the machine where they happened.

Specs, decisions and docs are read from their [Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md) frontmatter:

| Frontmatter | What the page makes of it |
|---|---|
| `status` | `draft` is a proposed decision or a draft spec, `stable` is in force, `deprecated` is not any more |
| `superseded_by` | A link to the document that holds instead |
| `stale_after` | From that day on the document is listed as "to check" |
| `tags` | The areas to filter by |
| `sources`, `resource` | Where the content comes from |

Harnesses from before poise's move to OKF 0.3 work as well: `decision_status` and a line like "Superseded by [ADR 7](0007-x.md)" are still understood. Without frontmatter the pages work and show less.

To accept a proposed decision or to have a document checked, copy the instruction on its page and paste it to your agent. The dashboard never writes to your docs.

## What it can change

Three things: your decision on a plan, `poise.json`, and your list of projects. Docs, plans and code are read only.

- It answers only this machine, and only with the link it printed.
- It runs the scripts in `scripts/` of the projects on the list and of their worktrees, as your agent's hooks do. It looks for no other repositories, so add only what you trust.
- If an agent starts it, it is view only and shows only the repository it was started in, so an agent cannot approve its own plan there. Like the rest of poise this stops slips. It is not a sandbox.
- A setting is not saved if `poise.json` changed after the page compared it with your edits. Save again to compare anew.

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
