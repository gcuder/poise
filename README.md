<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/hero-dark.svg">
  <img src="assets/hero-light.svg" width="920" alt="poise — keeps your coding agent on track. A wandering red line, labelled 'a coding agent on its own', passes through a ring and continues as a straight blue line under the word poise.">
</picture>

[![Tests](https://github.com/gcuder/poise/actions/workflows/tests.yml/badge.svg)](https://github.com/gcuder/poise/actions/workflows/tests.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-2458D3.svg)](LICENSE)
[![Works with Claude Code, Codex, OpenCode and Pi](https://img.shields.io/badge/works%20with-Claude%20Code%20%7C%20Codex%20%7C%20OpenCode%20%7C%20Pi-B7791F.svg)](#agents-and-languages)

**[Quickstart](#quickstart)** &nbsp;&nbsp; [What it does](#what-it-does) &nbsp;&nbsp; [Your rules](#your-rules-live-in-one-file) &nbsp;&nbsp; [Agents and languages](#agents-and-languages) &nbsp;&nbsp; [Questions](#questions)

AI coding agents write code fast, but they arrive in your project knowing none of its rules. **poise sets your repository up so the agent can't miss them.** Run it once: it reads your code, writes the rules down where the agent looks, and adds checks that catch a mistake the moment it is made and say how to fix it.

<img src="assets/demo.gif" width="920" alt="Recording of the same request given to an agent twice, in a small shop project. Without poise, the agent imports a function from the API layer into the database layer, the tests pass, and it offers to fix the import later; this took 10 seconds. With poise, it is handed the layer order, notes in its plan that the database layer may not import from the API layer, moves the function to a shared place and adds a test; this took 45 seconds.">

<sub>Taken from two real Claude Code sessions (Sonnet 5.6) in a small demo project, shortened and sped up. In five runs each way, the layer rule was broken four times without poise and never with it.</sub>

| Without poise | With poise |
|---|---|
| You repeat the same rules in every prompt | The agent is handed the rules at the start of every session |
| You find the mistake in review, hours later | A check reports it seconds after the edit, with the fix |
| A "quick change" becomes a 30-file rewrite | Larger changes need a written plan first |

## Quickstart

You need Python 3.10+, Node.js and one of the four agents.

```bash
npx poise-harness@latest
```

This installs both parts of the newest release: poise for your agents, which generates the harness, and the `poise` command with the dashboard for you. Run it again to update both. Then open **your project** in your agent and say:

```
generate harness for this repo
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/steps-dark.svg">
  <img src="assets/steps-light.svg" width="920" alt="Three steps. 1: It reads your repo — your agent looks at the folders, imports and tools you already use. 2: You approve the summary — it shows what it found and waits for your yes; nothing is written before that. 3: It writes the harness — rules, checks and hooks, fitted to your code.">
</picture>

<details>
<summary>Other ways to install, update and remove</summary>

<br>

| | |
|---|---|
| Claude Code plugin | `claude plugin marketplace add gcuder/poise`, then `claude plugin install poise@poise`. The `poise` command is installed when your next session starts, and updated with the plugin |
| [skills.sh](https://skills.sh/gcuder/poise) | `npx skills add gcuder/poise`. Your agent installs the `poise` command the first time it generates or upgrades a harness |
| Without Node.js | `curl -fsSLO https://raw.githubusercontent.com/gcuder/poise/2.3.0/install.sh`, then `sh install.sh`. This installs release 2.3.0 |
| From a clone | `make install`, later `make sync` after a `git pull` |
| Update | Run the install line again: it always gets the newest release. Then run `poise upgrade` in your projects |
| Remove | `npx poise-harness@latest --uninstall`, or `make uninstall` from a clone |

The installer copies one folder, `poise/`, into `~/.claude/skills/` (Claude Code and OpenCode), `~/.codex/skills/` and `~/.pi/agent/skills/`, and the `poise` command into `~/.local/bin/`. If that folder is not on your `PATH`, it adds one line to your shell's profile. Every way installs both parts. The plugin does not change your shell's profile. Restart Codex afterwards; in Pi run `/reload`.

</details>

## What it does

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/moments-dark.svg">
  <img src="assets/moments-light.svg" width="920" alt="Four moments on a timeline. When a session starts, the agent is handed your rules and the plan in progress. Before a big change, touching a third file with no plan stops the edit until a plan is written down. After every edit, checks run on the file and each finding tells the agent what to do instead. Before every commit, the same checks run again for everyone, agent or human. The second and fourth can stop the agent; the first and third inform it.">
</picture>

**When a session starts,** the agent gets your key rules and the plan in progress. The detail sits in a short `AGENTS.md` and a `docs/` folder.

**Before a big change,** the third source file edited in one task is stopped until a plan exists: a checklist file in your repo that you can read and the next session can pick up. Tests and docs never count.

**After every edit,** your formatter and linter run, then poise's own checks: which parts of the code may use which, your style limits, and [slop-guard](#slop-guard) if you switched it on. Each finding ends with what to do instead:

```
BOUNDARY VIOLATION app/db/models.py:14
  'db/' imports from 'api/', a later layer.
  Layer order: schemas → db → services → api
  REMEDIATION: Move what 'db/' needs into an earlier layer, or pass it in
               from 'api/' as an argument. See docs/architecture.md#layer-model.
```

**Before every commit,** the same checks run again through a Git hook, for agents and people alike.

It also blocks the worst shell slips: `rm -rf /`, `DROP DATABASE`, printing your `.env`.

## Your rules live in one file

Everything poise enforces is data in `poise.json`. To change a rule, edit it. No script needs touching.

```json
{
  "layers": ["schemas", "db", "services", "api"],
  "restricted_packages": [
    {"package": "sqlalchemy", "allowed_layers": ["db"],
     "remediation": "Query through a function in db/. See docs/conventions.md#database."}
  ],
  "style": {"max_file_lines": 400},
  "plan_gate": {"threshold": 2}
}
```

| Command | What it does |
|---|---|
| `make check` | Runs the checks. Point CI at this |
| `make plan name=add-search` | Starts a plan from the template |
| `make review` | Opens a plan for approval, if [plan review](#questions) is on |
| `make gc` | Reports finished plans, stale docs and broken links |
| Say `upgrade harness` | Updates the harness to a newer poise. Your rules and docs are kept. `poise upgrade` in your terminal does it too, and `poise doctor` lists what is missing |

### slop-guard

The boundary and style checks look at where code sits and how long it gets. slop-guard looks at the code itself: an input typed `Any`, a cast nothing verified, an exception swallowed in silence, the same block copied twice. Over 100 rules for Python, TypeScript and JavaScript, in groups you switch on for each language:

```json
{
  "slop_guard": {
    "python":     {"groups": ["evidence", "correctness", "security"]},
    "typescript": {"groups": ["evidence"]}
  }
}
```

It is off until you pick groups. When you generate a harness, poise counts what each group would report in your code, shows you the numbers and asks. A finding reads like the others:

```
SLOP VIOLATION app/db/models.py:4
  no-any-parameters: Parameter `payload` leaves input unparsed.
  REMEDIATION: Accept a named domain type and validate the payload at the
               I/O boundary before calling this function.
```

<details>
<summary>The groups, and what to know before switching them on</summary>

<br>

| Group | What it catches | `python` | `typescript` (and JavaScript) |
|---|---|:---:|:---:|
| `evidence` | Untyped inputs and returns, unchecked casts, swallowed exceptions | 15 rules | 15 rules |
| `correctness` | Bare `except`, mutable default arguments, shadowed builtins | 20 rules | |
| `security` | `exec` | 1 rule | |
| `maintainability` | `global`, wildcard imports, single-letter names | 6 rules | |
| `readability` | Comparisons to `None` and `True`, loops that should be comprehensions | 15 rules | |
| `performance` | Membership tests against a list or tuple | 1 rule | |
| `smells` | Long methods and parameter lists, large classes, duplicate code | 17 rules | 18 rules |
| `effect` | Effect service constructors imported directly | | 1 rule, with Effect |

| | |
|---|---|
| Count first | `python3 scripts/check_slop.py --count` shows what every group would report. `--rules` lists the rules |
| Old code | Every finding in an edited file is reported, old ones too. Start with the groups that are clean, and clean up for the rest |
| One rule too many | Name it under that language's `ignore`. Limits go under its `options`, such as `{"no-long-parameter-list": {"max_parameters": 5}}` |
| In your browser | The dashboard's settings list every rule by language and group. Search them, switch a group, leave a rule out |
| After changing groups | Say `upgrade harness`. The rules are written to `scripts/slop_guard/`, and removed when no language names a group |
| TypeScript and JavaScript | Need `oxlint` and `@oxlint/plugins` in your project. Your own lint configuration is not read or changed |

</details>

### See it all in your browser

The [dashboard](dashboard/) shows your docs, plans, findings and rules, for all your projects and their worktrees. Review a plan there, or change `poise.json` in a form that can show the exact change before you save it. Type this in any folder:

```bash
poise
```

<details>
<summary>Turning parts off</summary>

<br>

Set one of these to `0` for a session: `POISE_GATE` (plan gate), `POISE_CHECKS` (checks after edits), `POISE_GUARD` (shell guard), `POISE_BRIEF` (rules at session start), `POISE_NUDGE_PLAN`, `POISE_NUDGE_DOCS` (reminders).

</details>

<details>
<summary>Every file it writes</summary>

<br>

```
poise.json          your rules
AGENTS.md           what the agent reads first (under 100 lines)
docs/               architecture, conventions, workflows, decisions, plans
scripts/            the checks, as small Python scripts with no dependencies
scripts/slop_guard/ slop-guard's rules, only while it is switched on
poise.mk            make targets, included from your Makefile
lefthook.yml        commit and push checks
.claude/ .codex/ .opencode/ .pi/     a thin adapter for each agent you use
```

`scripts/`, `poise.mk` and the adapters are replaced on upgrade. Everything else is yours to edit, and existing agent settings are merged into, not overwritten.

</details>

## Agents and languages

All four agents get the same behaviour from the same scripts.

| Agent | One-time step | Checked in a live session |
|---|---|:---:|
| [Claude Code](https://claude.com/claude-code) | None | ✅ |
| [Codex](https://openai.com/codex) | Trust the project, approve the hooks with `/hooks` | ✅ |
| [OpenCode](https://opencode.ai) 1.19+ | None | ✅ |
| [Pi](https://pi.dev) 0.99.2+ | Trust the project, run `/reload` | Through Pi's extension loader |

| Check | Languages |
|---|---|
| Which parts of the code may use which | Python, TypeScript, JavaScript, Go, Rust |
| File size, logging, naming | Any |
| [slop-guard](#slop-guard) | Python, TypeScript, JavaScript |
| Plans, docs, commit checks | Any |

For a language it cannot read, poise says so. It never reports a check it did not run as passing.

> [!NOTE]
> These are seat belts, not a sandbox. They stop slips. An agent that changes files through a shell command goes around the edit checks, which is why the commit checks exist. Keep them and your CI on.

## Questions

<details>
<summary><b>Will it change my code?</b></summary>

<br>

No. It adds files and one `include` line to your Makefile, after showing you a summary and waiting for your yes.

</details>

<details>
<summary><b>The first run reports violations. Is something broken?</b></summary>

<br>

No. Real code has drifted from its intended structure somewhere. Fix the violations, or correct the rule in `poise.json` if poise read your code wrongly.

</details>

<details>
<summary><b>Does the plan gate slow down small changes?</b></summary>

<br>

One or two files never need a plan, and the count starts again with each request. At commit time it stops agents and only warns people.

</details>

<details>
<summary><b>Can I approve a plan before the agent starts?</b></summary>

<br>

Yes. Set `"review": true` under `plan_gate` in `poise.json` and say `upgrade harness`. The agent's plan then opens in your browser as one illustrated document. What can be shown is drawn for that change: the new screen, the path of the data, the options side by side. Text fills in only what a picture cannot say. Click any part of a figure or any line to comment, ask for changes, flip back to an earlier revision, and approve. Until you approve, the plan gate stays shut. If the plan changes later, it needs your approval again; ticking off steps does not count as a change.

The page runs on your machine only, while the agent is running. Over SSH, run `make review` and follow the link.

</details>

<details>
<summary><b>I generated a harness with poise 1.x. What now?</b></summary>

<br>

Say `upgrade harness`. Your rules move out of the scripts into `poise.json`, the hook files are replaced, and your docs stay as they are. In 1.1 and older, some hooks never reached the agent, so the upgrade is worth doing.

</details>

<details>
<summary><b>What do the words mean?</b></summary>

<br>

| Word | Meaning |
|---|---|
| **Agent** | An AI tool that reads and edits your project's files |
| **Harness** | Everything around the agent that steers it: rules, checks, points where it must stop |
| **Layer** | A part of your code with one job. A layer may use the ones before it, not the ones after |
| **Hook** | A small script that runs by itself at a set moment, such as after an edit |
| **Plan** | A checklist file for a larger task, written before the work and ticked off during it |

</details>

## Why it works

The setup around a model matters as much as the model. LangChain moved its coding agent [from Top 30 to Top 5 on Terminal Bench 2.0](https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering) by changing only the harness. poise takes its approach from OpenAI's [Harness engineering](https://openai.com/index/harness-engineering/).

## Contributing

Issues and pull requests are welcome. `npm ci --ignore-scripts && make test` runs the suite without model credentials. See [CONTRIBUTING.md](CONTRIBUTING.md).

[Apache 2.0](LICENSE)
