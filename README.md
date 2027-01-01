<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/hero-dark.svg">
  <img src="assets/hero-light.svg" width="920" alt="poise — keeps your coding agent on track. A wandering red line, labelled 'a coding agent on its own', passes through a ring and continues as a straight blue line under the word poise.">
</picture>

[![Tests](https://github.com/gcuder/poise/actions/workflows/tests.yml/badge.svg)](https://github.com/gcuder/poise/actions/workflows/tests.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-2458D3.svg)](LICENSE)
[![Works with Claude Code, Codex, OpenCode and Pi](https://img.shields.io/badge/works%20with-Claude%20Code%20%7C%20Codex%20%7C%20OpenCode%20%7C%20Pi-B7791F.svg)](#which-agents-it-works-with)

**[Quickstart](#quickstart)** &nbsp;&nbsp; [What it adds](#what-it-adds-to-your-repo) &nbsp;&nbsp; [Agents](#which-agents-it-works-with) &nbsp;&nbsp; [Languages](#which-languages-it-checks) &nbsp;&nbsp; [Questions](#questions) &nbsp;&nbsp; [Words used here](#words-used-here)

## What poise is

AI coding agents such as Claude Code or Codex write code fast, but they arrive in your project knowing none of its rules. So they make the mistakes a new hire would make on day one, only faster: they wire together parts of the code you keep apart, pull in a library you banned, let one file grow to 900 lines, or rewrite half the project before anyone agreed on a plan.

**poise sets your repository up so the agent can't miss the rules.** You run it once. It studies your code, writes your rules down where the agent reads them, and adds automatic checks that catch a mistake the moment it is made and tell the agent how to fix it.

That set of rules and checks is called a *harness*. Writing one by hand takes a weekend. poise generates one that fits your code in a few minutes.

| Without a harness | With poise |
|---|---|
| You repeat the same rules in every prompt | The rules are handed to the agent at the start of every session |
| You find the mistake during review, hours later | A check reports it seconds after the edit, with the fix |
| A "quick change" turns into a 30-file rewrite | Larger changes need a written plan before editing continues |
| The plan lives in a chat that is gone tomorrow | The plan is a file in your repo that the next session picks up |

> **Why bother?** The setup around a model matters as much as the model. When LangChain changed only the harness around its coding agent, with the same model, it moved [from Top 30 to Top 5 on Terminal Bench 2.0](https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering). OpenAI describes building a whole product this way in [Harness engineering](https://openai.com/index/harness-engineering/), the article poise takes its approach from.

## Quickstart

You need Git, Python 3.10 or newer, and one of the [supported agents](#which-agents-it-works-with).

```bash
git clone https://github.com/gcuder/poise.git
cd poise
make install
```

Then open **your own project** in your agent and ask:

```
generate harness for this repo
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/steps-dark.svg">
  <img src="assets/steps-light.svg" width="920" alt="Three steps. 1: It reads your repo — your agent looks at the folders, imports and tools you already use. 2: You approve the summary — it shows what it found and waits for your yes; nothing is written before that. 3: It writes the harness — rules, checks and hooks, fitted to your code.">
</picture>

When it finishes it tells you how to switch on the commit checks (one `lefthook install`) and what to commit. Nothing outside your repository is changed.

<details>
<summary>What <code>make install</code> does, and how to update or remove it</summary>

<br>

poise is a *skill*: a set of instructions and templates your agent follows. `make install` copies it to where each agent looks for skills.

| Agent | Installed to | After installing |
|---|---|---|
| Claude Code, OpenCode | `~/.claude/skills/poise/` | Nothing. OpenCode reads this folder too |
| Codex | `~/.codex/skills/poise/` (or `$CODEX_HOME`) | Restart Codex |
| Pi | `~/.pi/agent/skills/poise/` (or `$PI_CODING_AGENT_DIR`) | Run `/reload`, then `/skill:harness-generator generate harness for this repo` |

```bash
make sync          # copy again after a git pull
make install-check # show which installs are current, changed or missing
make uninstall     # remove all three (asks first)
```

Prefer not to install anything? Give the file `poise/SKILL.md` to any agent and ask it to follow it.

</details>

## What it adds to your repo

poise steps in at four moments of a working session.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/moments-dark.svg">
  <img src="assets/moments-light.svg" width="920" alt="Four moments on a timeline. When a session starts, the agent is handed your rules and the plan in progress. Before a big change, touching a third file with no plan stops the edit until a plan is written down. After every edit, checks run on the file and each finding tells the agent what to do instead. Before every commit, the same checks run again for everyone, agent or human. The second and fourth can stop the agent; the first and third inform it.">
</picture>

### 1. Rules the agent is handed, not asked to find

poise writes a short `AGENTS.md` (under 100 lines) that works as a table of contents, and a `docs/` folder with the detail: how the code is organised, your conventions, how to run and test, and why past decisions were made. At the start of every session the key rules and the plan in progress are put in front of the agent automatically.

### 2. A plan before a big change

Small fixes go straight through. Once a task touches a third source file and no plan exists, the edit is stopped and the agent is told to write one. The plan is a checklist in `docs/exec-plans/active/`: what will change, which options were turned down, and how to tell it worked. You read it, the agent ticks off steps, and a new session continues where the last one stopped. When every box is ticked the plan is filed under `completed/` in the same commit.

This is the one rule poise enforces by blocking. Everything else informs.

### 3. Checks that say how to fix it

Most checks only say that something is wrong. Every poise check ends with a `REMEDIATION` line, written for the agent, that says what to do instead. The agent reads it and corrects itself without you stepping in.

```
BOUNDARY VIOLATION app/db/models.py:14
  'db/' imports from 'api/', a later layer.
  Layer order: schemas → db → services → api
  'db/' may only import from: ['schemas', 'core']
  REMEDIATION: Move the behaviour 'db/' needs into a function in an earlier
               layer and import it from there, or pass it in from 'api/' as
               an argument. See docs/architecture.md#layer-model.
```

Two checkers are generated from what poise found in your code:

| Checker | What it catches |
|---|---|
| **Architecture** `scripts/check_architecture.py` | A part of the code importing from a part it should not know about. A library used outside the one place it belongs (your database library outside the database code). A library you banned |
| **Style** `scripts/check_style.py` | Files over your size limit. `print` or `console.log` where you use a logger. Names and file layouts that break your conventions |

### 4. The same checks again at commit time

Agents can change files in ways the edit checks never see, and people commit too. A Git hook runs the checks on every commit and the tests before every push, so the rules hold whoever made the change.

<details>
<summary>Every file poise writes</summary>

<br>

**For every agent**

```
AGENTS.md                       table of contents the agent reads first
Makefile                        check, check-arch, check-style, gc, plan, check-docs …
lefthook.yml                    commit and push checks, post-merge docs sweep
scripts/
├── check_architecture.py       architecture checker, with REMEDIATION lines
├── check_style.py              style checker (size, logging, naming, layout)
├── session_brief.py            the rules + plan handed over at session start
├── require_plan.py             the plan gate
├── nudge_plan.py               "write a plan first" reminder, plan progress
├── nudge_docs.py               "you changed code but no docs" reminder
├── capture_plan.py             saves a plan you approved as a repo file
├── archive_plans.py            files finished plans under completed/
├── gc_static.py                finds finished plans, stale docs, broken links
├── check_okf.py                checks the docs format, rebuilds the indexes
├── migrate_okf.py              upgrades docs from older poise versions
└── _plans.py, _okf.py          shared helpers
tests/
├── test_architecture.py        the architecture rules, run in CI
└── test_style.py               the style rules, run in CI
docs/
├── index.md                    list of every doc with a one-line summary
├── architecture.md             how the code is organised, and the allowed directions
├── conventions.md              coding patterns with do / don't examples
├── workflows.md                set up, test, lint, deploy
├── quality.md                  known gaps and tech debt
├── decisions/                  why things were decided (ADRs)
├── exec-plans/                 active/ and completed/ plans, plus a log
├── product-specs/              feature descriptions written before building
└── references/                 links to external docs and runbooks
```

**Plus one small folder for the agent you use**

```
.claude/     settings.json, hooks/, commands/          Claude Code (and CLAUDE.md → AGENTS.md)
.codex/      config.toml, hooks/   + WORKFLOW.md       Codex
.opencode/   opencode.json, plugins/harness.ts, commands/   OpenCode
.pi/         extensions/harness.ts, prompts/           Pi
```

The agent folders are thin. The logic lives once, in `scripts/`, and each agent's hooks call it.

</details>

<details>
<summary>Commands you can run yourself</summary>

<br>

| Command | What it does |
|---|---|
| `make check` | Runs the architecture and style checks with their tests. Point CI at this |
| `make check-arch` / `make check-style` | Runs one of the two |
| `make plan name=add-search` | Starts a new plan from the template |
| `make gc` | Reports finished plans, stale docs and broken links. Never blocks |
| `make check-docs` | Reports problems in the docs format, each with a fix. Never blocks |
| `make docs-index` | Rebuilds the `index.md` listings |

In your agent, `/sync-docs` does the part of the clean-up that needs judgment: does the architecture doc still match the code, are the conventions still followed.

</details>

<details>
<summary>Turning parts off</summary>

<br>

Each part has a switch. Set it as an environment variable for a session.

| Variable | Turns off |
|---|---|
| `POISE_GATE=0` | The plan gate, while editing and at commit |
| `POISE_CHECKS=0` | The checks after each edit (Claude Code, OpenCode) |
| `POISE_BRIEF=0` | The rules handed over at session start |
| `POISE_NUDGE_PLAN=0` | The "write a plan first" reminder |
| `POISE_NUDGE_DOCS=0` | The "update the docs" reminder |

</details>

## Which agents it works with

Every agent gets the same rules, docs, checkers and commit checks. What differs is how much each agent lets a project hook into a session.

| | Claude Code | Codex | OpenCode | Pi |
|---|:---:|:---:|:---:|:---:|
| Rules and plan handed over at session start | ✅ | ✅ | ✅ | ✅ |
| "Write a plan first" reminder | ✅ | ✅ | ✅ | ✅ |
| Plan gate while editing | ✅ | at commit | ✅ | ✅ |
| Checks after every edit | ✅ | at commit | ✅ | ✅ |
| Guard against risky shell commands | ✅ | — | ✅ | ✅ |
| Approved plan saved to the repo automatically | ✅ | — | — | — |
| Checks at commit and push | ✅ | ✅ | ✅ | ✅ |

<details>
<summary>Versions, and how each adapter is tested</summary>

<br>

| Agent | Needs | How it is tested in this repo |
|---|---|---|
| [Claude Code](https://claude.com/claude-code) | Bash | Hook scripts run with the JSON Claude Code sends; also checked in a live session |
| [Codex](https://openai.com/codex) | Bash. The project must be trusted and its hooks approved with `/hooks` | Hook scripts and config shape; follows the documented format, not yet run in a live session |
| [OpenCode](https://opencode.ai) | OpenCode 1.19+ | Typechecked against the plugin API, hooks run with typed input; not yet run in a live session |
| [Pi](https://pi.dev) | Pi 0.99.2+, project trust, then `/reload` | Typechecked against the Pi API and loaded through Pi's real extension loader |

Each adapter has a guide with its limits: [Claude Code](poise/templates/agents/claude-code/ADAPTER.md), [Codex](poise/templates/agents/codex/ADAPTER.md), [OpenCode](poise/templates/agents/opencode/ADAPTER.md), [Pi](poise/templates/agents/pi/ADAPTER.md). Adding another agent means adding one folder: see [CONTRIBUTING.md](CONTRIBUTING.md).

</details>

> [!NOTE]
> The guards are seat belts, not a sandbox. They stop slips, such as an edit that skips the plan or an `rm -rf /`. An agent that changes files through a shell command goes around the edit checks, which is why the commit checks exist. Keep them and your CI switched on.

## Which languages it checks

| | Python | TypeScript, Go, Rust and others |
|---|---|---|
| Rules, docs, plans, plan gate, commit checks | ✅ | ✅ |
| Style checker (file size, logging, naming, layout) | ✅ | ✅ |
| Architecture checker | ✅ Built in | Not built in. During setup your agent writes one for your language, or tells you plainly that there is none |

The built-in architecture checker reads Python imports. poise never reports a check as passing for a language it cannot read.

## Already using poise?

> [!IMPORTANT]
> If your harness was generated by poise 1.1 or older, ask your agent to **`upgrade harness`**. In those versions the Claude Code checks after each edit and the command guard never ran, the Codex hooks used an undocumented format, and the OpenCode config stopped OpenCode 1.x from starting. The upgrade replaces the hook files and keeps your rules and docs.

Upgrading also moves older docs to the current format. `make migrate-docs` previews the change and `make migrate-docs APPLY=1` writes it.

## Questions

<details>
<summary><b>Will it change my code?</b></summary>

<br>

No. It adds files (`AGENTS.md`, `docs/`, `scripts/`, two test files, hook config) and adds targets to your `Makefile` without removing yours. It shows you a summary and waits for your yes before writing anything. Remove the files and it is gone.

</details>

<details>
<summary><b>The first check run reports violations. Is something broken?</b></summary>

<br>

No, that is expected. The rules describe how your code is meant to be organised, and real code has drifted from that somewhere. The list is your starting point: fix the violations, or correct the rule if poise inferred it wrongly.

</details>

<details>
<summary><b>What if it gets my architecture wrong?</b></summary>

<br>

You see its reading of your project before anything is written, and you can correct it there. Afterwards the rules are a short list at the top of `scripts/check_architecture.py`, and `docs/architecture.md` explains them in words. Edit both.

</details>

<details>
<summary><b>Does the plan gate slow down small changes?</b></summary>

<br>

It is built not to. One or two files never need a plan, and docs never count. The gate appears at the third source file. If it gets in the way of a task, `POISE_GATE=0` switches it off for that session.

</details>

<details>
<summary><b>Do I need to know Python to use it?</b></summary>

<br>

No. Python 3.10+ has to be installed because the checks are small Python scripts with no dependencies, but you only run them through `make` or they run by themselves.

</details>

<details>
<summary><b>What is the <code>docs/</code> format?</b></summary>

<br>

Each doc starts with a few lines of labels: what kind of doc it is, a one-line summary, who wrote it, and whether a person confirmed it.

```yaml
---
type: Exec Plan
title: Add search
description: Users can search posts by keyword.
status: draft
generated:
  by: claude-code/plan-mode
  at: 2026-10-19T09:00:00Z
verified:
  - by: human:dev@example.com
    at: 2026-10-19T09:00:00Z
---
```

With those labels an agent can pick the right doc from its summary without opening every file, and can tell a plan a person approved from a draft it wrote itself. The format is the [Open Knowledge Format (OKF) v0.2](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md), an open spec from Google Cloud's knowledge-catalog project.

</details>

<details>
<summary><b>How does it fit with Symphony?</b></summary>

<br>

[Symphony](https://github.com/openai/symphony) hands issues to agents and runs them. poise shapes the repository those agents work in. Symphony's README says it "works best in codebases that have adopted harness engineering", and the Codex adapter writes a `WORKFLOW.md` for it.

</details>

## Words used here

| Word | Meaning |
|---|---|
| **Agent** | An AI tool that reads and edits the files in your project: Claude Code, Codex, OpenCode, Pi |
| **Harness** | Everything around the agent that steers it: the rules it reads, the checks that run, the points where it has to stop |
| **Layer** | A part of your code with one job (database, business logic, web pages). Layers have an order, and a layer may use the ones before it, not the ones after |
| **Hook** | A small script the agent or Git runs automatically at a set moment, such as after an edit or before a commit |
| **Plan** | A checklist file for a larger task, written before the work and ticked off during it |
| **ADR** | Architecture decision record: a short note on what was decided and why |
| **Skill** | A set of instructions an agent can follow on request. poise itself is one |

## Contributing

Issues and pull requests are welcome. The test suite needs no model credentials:

```bash
npm ci --ignore-scripts
make test
```

[CONTRIBUTING.md](CONTRIBUTING.md) covers adding an agent and changing the generator. The graphics in this README are built by `python3 assets/build.py`.

## License

[Apache 2.0](LICENSE)
