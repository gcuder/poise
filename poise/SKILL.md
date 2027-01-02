---
name: poise
version: "2.3.0"
description: >
  Keep coding agents on your project's rules. Poise reads your repository,
  writes its rules into AGENTS.md, and sets up hooks that check every edit,
  explain how to fix each mistake, and ask for a plan before large changes.
  Works with Claude Code, Codex, OpenCode and Pi. Use when the user wants to
  set up or upgrade an agent harness, AGENTS.md, guardrails, architecture or
  import-boundary checks, or agent hooks for a repository. Trigger: "generate
  harness", "set up harness", "build harness", "scaffold harness", "upgrade
  harness", "migrate docs to OKF".
---

# poise

**Keeps your coding agent on track.** AI agents write code fast, but they arrive
in a project knowing none of its rules. Poise reads the repository, writes the
rules down where the agent looks, and adds checks that catch a mistake seconds
after it is made and say how to fix it.

What a repository gets:

- **Rules the agent reads:** a short `AGENTS.md` and a `docs/` folder, handed
  over at the start of every session.
- **Checks after every edit:** which parts of the code may import which, for
  Python, TypeScript, JavaScript, Go and Rust, plus style limits for any language.
- **A plan before big changes:** the third source file edited in one task is
  stopped until a written plan exists.
- **A guard on shell commands:** blocks slips such as `rm -rf /` or printing `.env`.
- **slop-guard, if switched on:** rules against low-evidence code and code
  smells, for Python, TypeScript and JavaScript.
- **The same checks at commit,** for agents and people alike.

It works the same in Claude Code, Codex, OpenCode and Pi, and every rule lives in
one file, `poise.json`. To start, say **"generate harness for this repo"**. Poise
shows what it found and writes nothing until the user says yes. It needs
Python 3.10+.

---

## Instructions for the agent

Resolve `scripts/` and `templates/` relative to this skill's directory, not the
repository receiving the generated harness.

**How the work is split.** You decide what needs judgment: the layer order,
the package rules, the prose in `docs/`. Everything mechanical is done by a
script, the same way every time:

```
python3 <skill>/scripts/poise.py detect  --repo <repo> [--write]
python3 <skill>/scripts/poise.py init    --repo <repo>
python3 <skill>/scripts/poise.py doctor  --repo <repo>
python3 <skill>/scripts/poise.py upgrade --repo <repo> [--dry-run] [--force]
python3 <skill>/scripts/poise.py slop    --repo <repo>
```

`<skill>` is this skill's directory. Do not copy or fill templates by hand:
write your decisions into `poise.json` and run the script.

**Every rule is data.** The generated repo has one `poise.json` at its root:
layers, package rules, style limits, post-edit commands, slop-guard groups,
command-guard patterns, plan-gate settings. The scripts in `scripts/` and all four agent
adapters read it. Nothing repo-specific is written into a script or a hook.

**Upgrade mode.** If the target repo already has `AGENTS.md` and
`docs/exec-plans/`, it was harnessed before. Skip to **Phase U** at the end of
this file instead of regenerating from scratch.

**Docs format.** By default everything under `docs/` is an
[OKF v0.3](https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md)
bundle: each `.md` file except `index.md` / `log.md` starts with YAML
frontmatter carrying at least `type`, plus `title`, a one-line `description`,
`tags`, and `generated: {by, at}`. The script fills the version and timestamps.
If the user wants plain Markdown docs, set `"docs": {"frontmatter": false}` in
`poise.json` before `init`: docs are then generated without frontmatter and
nothing checks for it.

**Tags.** There is no fixed tag list. Choose `TAGS` for each doc from what that
doc covers in this repo: the modules, layers, domain concepts and technologies
it discusses (e.g. `[api, auth, postgres]` for an architecture doc of an auth
service). Use 2–6 lowercase, hyphenated tags. Do not repeat the doc's `type` as
a tag. Before inventing a tag, check the tags already in the bundle and reuse
the same word for the same thing, so tags work as filters across docs.

---

## Phase 1 — Discovery

Read before writing anything. Do not generate files until Phase 2 is confirmed.

Start with `poise.py detect --repo <repo>`. It prints a starter `poise.json`
(language, commands, post-edit checks and style defaults it found, agents
already set up) and lists the source directories that are candidates for
layers. Treat it as a draft: the steps below confirm or correct each part and
fill in what the script cannot know.

### 1.1 Read root files

Read: `README.md`, `pyproject.toml` / `package.json` / `Cargo.toml` / `go.mod`,
any existing `AGENTS.md` or `CLAUDE.md`, `Makefile` / `justfile`,
`.github/workflows/*.yml` (first two).

Record:
- `REPO_NAME` — package / repo name
- `LANGUAGE` — Python / TypeScript / Go / Rust / other
- `FRAMEWORK` — FastAPI / Express / gin / axum / other
- `EXISTING_COMMANDS` — build, test, lint, deploy commands already defined
- `DEPLOY_TARGET` — Cloud Run / k8s / Vercel / Lambda / unknown

### 1.2 Scan top-level directories

List all top-level directories (skip `.git`, `node_modules`, `.venv`, `dist`,
`build`, `.worktrees`). Read 2–3 representative files per directory to infer
its purpose. Record as `RAW_MODULES` = list of (dir_name, inferred_purpose).

### 1.3 Infer the layer model

Derive an ordered dependency chain: each layer may import from the layers
before it, never from one after it. A layer is a directory name; it may sit
anywhere in the tree (`app/db/`, `src/db/`, `internal/db/`). (`api` may import `schemas` directly; that
is not a violation. `schemas` importing `api` is.)

Common patterns:

| Stack | Layer model |
|---|---|
| Python / FastAPI | `schemas → db → storage → pipeline → services → api` |
| TypeScript / Express | `types → models → repositories → services → controllers → routes` |
| Go | `domain → repository → service → handler` |
| Rust / Axum | `domain → persistence → application → web` |

If the repo doesn't match, ask: which directories contain the most primitive
types with no internal imports? Those are layer 0. Work upward.

Record as `LAYER_MODEL` = ordered list of module names.

### 1.4 Identify cross-cutting modules

Which directories are imported freely by multiple layers?
(auth, config, core, logging, middleware, shared, utils)
Record as `CROSS_CUTTING`.

### 1.5 Identify restricted packages

Packages that must only be used in one specific layer:

| Package type | Usually restricted to |
|---|---|
| LLM client (anthropic, openai, google.generativeai) | pipeline / LLM layer |
| DB ORM (sqlalchemy, prisma, gorm, diesel) | db / repository layer |
| Cloud storage (google.cloud.storage, boto3, @aws-sdk/s3) | storage layer |
| Secret manager | config / settings layer |

Record as `RESTRICTED_PACKAGES` = list of (package, allowed_layers, remediation).
Write the package as it is imported in that language: `google.cloud.storage`
(Python), `@aws-sdk/client-s3` (TypeScript), `github.com/jackc/pgx` (Go),
`sqlx` or `aws_sdk_s3::primitives` (Rust). A rule covers the package and
everything below it, in every import spelling.

The boundary linter reads **Python, TypeScript / JavaScript, Go and Rust**. For
any other language it checks nothing and says so in its output and in the
session brief. Tell the user; do not present it as enforcement.

### 1.6 Identify forbidden packages

Packages that must never appear in the main app (e.g. heavy ML inference
libraries that belong in a separate service).
Record as `FORBIDDEN_PACKAGES` = list of (package, reason, alternative).

### 1.7 Read test setup

Test runner (pytest / jest / go test / cargo test), test location,
test command. Record in `commands.test`. Also confirm `commands.lint`,
`commands.format`, `commands.typecheck`, `commands.run`, `commands.deploy`, and
the `checks` list: the formatter and linter to run on one file right after an
edit, as argv with `{file}` for the path, e.g.
`{"extensions": [".py"], "command": "ruff", "args": ["check", "{file}"]}`.
Prefer commands the repo already uses. Leave `checks` empty only if the repo
has none, and say so in the handoff.

### 1.8 Style invariants

Prompt the user for the four "golden principles" the OpenAI harness
article describes. Defaults are pre-filled per `LANGUAGE`; the user
can accept all defaults with one word.

1. **`MAX_FILE_LINES`** — per-file LOC ceiling. Default `400`.

2. **`BANNED_LOGGING_CALLS`** — list of `(regex, label)`. Defaults:

   | Language | Defaults |
   |---|---|
   | Python     | `(r"\bprint\s*\(", "print()")` |
   | TypeScript | `(r"\bconsole\.(log\|debug\|info)\s*\(", "console.*()")` |
   | Go         | `(r"\bfmt\.Print(ln\|f)?\s*\(", "fmt.Print*()")` |
   | Rust       | `(r"\bprintln!\s*\(", "println!()")` |

3. **`LOGGER_HINT`** — one sentence telling the agent what to use
   instead (e.g. `"use logging.getLogger(__name__) with structured fields"`).
   Default: derive from `LANGUAGE`; ask user to confirm.

4. **`NAMING_RULES`** — optional list of `{"glob", "symbol_regex", "check", "hint"}`.
   Skip if the user has no naming convention to enforce.

5. **`COMPONENT_RULES`** — optional list of `{"glob", "required", "hint"}`.
   Skip if the user has no component-structure rule.

Record as `STYLE_INVARIANTS` (the `style` section of `poise.json`).

### 1.8a slop-guard

slop-guard is poise's own set of lint rules for Python, TypeScript and
JavaScript. They reject code that proves less than it could: a parameter typed
`Any` or `unknown`, a cast nothing checked, an exception swallowed in silence,
a method too long to follow, the same block copied twice. It is **off until
the user picks rule groups**. Skip this step for a repo in another language.

1. Count first. `poise.py slop --repo <repo>` runs every rule and prints the
   findings per group and rule. It writes nothing.
2. Show the user the totals per language and group, and ask which groups to
   switch on for each language. The two are set apart: `evidence` for Python
   says nothing about `evidence` for TypeScript.

   | Group | What it catches | Languages |
   |---|---|---|
   | `evidence` | untyped inputs and returns, unchecked casts, swallowed exceptions, module mocking | Python, TS/JS |
   | `correctness` | code that misbehaves at runtime: bare `except`, mutable defaults, shadowed builtins | Python |
   | `security` | `exec` | Python |
   | `maintainability` | `global`, wildcard imports, single-letter names | Python |
   | `readability` | comparisons to `None` and `True`, loops that should be comprehensions | Python |
   | `performance` | membership tests against a list or tuple | Python |
   | `smells` | long methods and parameter lists, large classes, duplicate code, feature envy | Python, TS/JS |
   | `effect` | Effect service constructors imported directly | TS, only with Effect |

   Say what the numbers mean: every finding in an edited file is reported,
   old ones included, and `make check` fails while any is left. So a group
   with hundreds of findings turns each small edit into a cleanup. Suggest
   the groups that are clean or nearly clean, with `evidence`, `correctness`
   and `security` as the usual start, and offer a cleanup plan for the rest.
   The choice is the user's: never switch a group on, or leave one out, to
   make the numbers look better.
3. TypeScript and JavaScript rules run through the project's own `oxlint`,
   with `@oxlint/plugins` next to it. If the count says they are missing, ask
   before adding them as development dependencies with the repo's package
   manager. poise does not use or change the project's lint configuration,
   and the project does not have to lint with oxlint otherwise.

Record as `slop_guard` in `poise.json`, one object per language (`python`, and
`typescript` for TypeScript and JavaScript): its `groups`, plus `ignore` (rules
the user decided against) and `options` (limits, e.g.
`{"no-long-parameter-list": {"max_parameters": 5}}`). Beside them `tests`
(`true` to check test files too; they are left out by default).

Ask about the command guard too: it blocks `rm -rf` on root-like targets,
`DROP TABLE|DATABASE`, and commands that print `.env` files or secret
variables. Add `DEPLOY_TARGET`-specific patterns under `guard.dangerous` (e.g.
`kubectl\\s+delete\\s+namespace`) and project secret names under
`guard.secrets`. Keep patterns narrow: a guard that blocks ordinary work gets
switched off.

### 1.9 References seed

For each `RESTRICTED_PACKAGE` discovered in §1.5, propose a reference file
`docs/references/<package>.md` pointing at the package's homepage / SDK
docs URL. Confirm with the user (they may add/remove entries).

Record as `REFERENCES_SEED` (list of `{slug, title, url}`).

### 1.10 Identify agent(s) in use

Ask the user which coding agent(s) they use:
- Claude Code
- Codex
- OpenCode
- Pi (0.99.2+)
- Other (describe)
- Multiple (list them)

Record as `agents`: any of `claude-code`, `codex`, `opencode`, `pi`.

### 1.11 Confirm before generating

Present this summary and **wait for explicit confirmation**:

```
## Harness Discovery Summary

Repo:     {{REPO_NAME}}
Language: {{LANGUAGE}} / {{FRAMEWORK}}
Agent(s): {{AGENTS}}

Layer model:
  {{LAYER_MODEL_ARROWS}}

Cross-cutting: {{CROSS_CUTTING}}

Restricted packages:
  {{PACKAGE}} → only in {{LAYER}}

Forbidden packages:
  {{PACKAGE}} — {{REASON}}

Style invariants:
  Max file lines:   {{MAX_FILE_LINES}}
  Banned logging:   {{BANNED_LOGGING_CALLS_SUMMARY}}
  Logger to use:    {{LOGGER_HINT}}
  Naming rules:     {{NAMING_RULES_SUMMARY or "(none)"}}
  Component rules:  {{COMPONENT_RULES_SUMMARY or "(none)"}}

References to seed:
  {{REFERENCES_SEED_SUMMARY or "(none)"}}

slop-guard:
  {{per language: GROUPS_SWITCHED_ON, or "off"}}   ({{N}} findings today in those groups)

Existing commands:
  test:   {{TEST_CMD}}
  lint:   {{LINT_CMD}}
  deploy: {{DEPLOY_CMD}}

Does this look right? Any corrections before I generate?
```

**Do not proceed until the user confirms.**

---

## Phase 2 — Generation

### 2.1 Write poise.json

Write the confirmed discovery into `<repo>/poise.json` (start from
`poise.py detect --repo <repo> --write`, then edit it):

```json
{
  "repo_name": "shop-api",
  "description": "Order and inventory API for the web shop.",
  "language": "python",
  "agents": ["claude-code", "codex"],
  "layers": ["schemas", "db", "services", "api"],
  "cross_cutting": ["core"],
  "restricted_packages": [
    {"package": "sqlalchemy", "allowed_layers": ["db"],
     "remediation": "Query through a function in db/. See docs/conventions.md#database."}
  ],
  "forbidden_packages": [
    {"package": "onnxruntime",
     "remediation": "Call the inference service over HTTP. See docs/decisions/001-inference-sidecar.md."}
  ],
  "style": {
    "max_file_lines": 400,
    "source_extensions": [".py"],
    "banned_logging": [{"pattern": "\\bprint\\s*\\(", "label": "print()"}],
    "logger_hint": "Use logging.getLogger(__name__) with structured fields.",
    "naming_rules": [],
    "component_rules": []
  },
  "commands": {"run": "uvicorn app.main:app --reload", "test": "pytest -q",
               "lint": "ruff check .", "typecheck": "mypy .", "format": "ruff format .", "deploy": ""},
  "checks": [
    {"extensions": [".py"], "command": "ruff", "args": ["format", "{file}"]},
    {"extensions": [".py"], "command": "ruff", "args": ["check", "{file}"]}
  ],
  "slop_guard": {"python": {"groups": ["evidence", "correctness", "security"], "ignore": [], "options": {}},
                 "typescript": {"groups": [], "ignore": [], "options": {}}, "tests": false},
  "guard": {"dangerous": [], "secrets": []},
  "plan_gate": {"threshold": 2, "stale_days": 30, "commit": "agent", "review": false},
  "docs": {"frontmatter": true}
}
```

**Remediation text is the highest-value thing you write.** Each `remediation`
is printed after the violation and read by the agent in the same turn. Say
what to do instead (the specific module or function) and where to read more
(a docs file and section). "Not allowed" wastes a turn.

`plan_gate.commit` decides what the commit-time gate does: `agent` (default)
blocks commits made by a coding agent and only warns a person, `block` holds
everyone to it, `off` disables it.

`plan_gate.review` (default `false`) adds plan review in the browser: a plan
opens the gate only after the user approves it on a local page. Offer it, and
turn it on only if the user wants it. See **Plan review** below.

### 2.2 Run the generator

```
python3 <skill>/scripts/poise.py init --repo <repo>
```

If its output ends with a line to install the `poise` command, run that line:
the command opens the dashboard, and it is missing or older than this skill.
Say in the handoff that you installed it. `upgrade` can end the same way.

It validates `poise.json`, then writes:

- **Managed files** — rewritten by every `upgrade`, never edited by hand:
  `scripts/*.py`, `poise.mk`, `tests/test_architecture.py` and
  `tests/test_style.py` (Python repos), and each agent's adapter files. While
  a language in `slop_guard` names a group, also the rules in
  `scripts/slop_guard/`: the Python checker, and the Oxlint plugin if
  `typescript` names a group or the repo has TypeScript or JavaScript source.
  Emptying every `groups` and running `upgrade` removes them.
- **Your files** — written once, never overwritten: `AGENTS.md`, `CLAUDE.md`,
  `docs/**`, `Makefile`, `lefthook.yml`, `WORKFLOW.md` (Codex).
- **Merged files** — existing content is kept, poise adds its part:
  `.claude/settings.json` (hooks), `.codex/config.toml` (a marked block),
  `.opencode/opencode.json` (`instructions`), an existing `Makefile` (one
  `include poise.mk` line), `.gitignore`, `.gitattributes`.

It ends with the list of placeholders it left for you.

What the scripts in `scripts/` do (all standard library, all read `poise.json`):

| Script | Job |
|---|---|
| `check_architecture.py` | Boundary linter: layer order, restricted and forbidden packages. Python, TS/JS, Go, Rust |
| `check_style.py` | File size, banned logging calls, naming and component rules. Any language |
| `check_slop.py` | slop-guard: runs the rules in `scripts/slop_guard/` on Python, TypeScript and JavaScript. `--count` and `--rules` report without failing |
| `post_edit.py` | Runs `checks`, then both linters and slop-guard, on files an agent just edited. Called by every adapter and by lefthook |
| `guard_command.py` | Command guard. Called by every adapter before a shell command |
| `require_plan.py` | Plan gate: edit-time (`--pretooluse`) and commit-time (`--staged`) |
| `session_brief.py` | Rules from `AGENTS.md` + the live plan, printed at session start |
| `nudge_plan.py`, `nudge_docs.py` | Advisory reminders at prompt time and end of turn |
| `capture_plan.py`, `archive_plans.py` | Save an approved plan; move a finished one to `completed/` in its commit |
| `check_okf.py`, `gc_static.py` | Docs checks, index listings, doc-gardening sweep |
| `_config.py`, `_source.py`, `_plans.py`, `_okf.py` | Shared helpers |

### 2.3 Fill in what needs judgment

`init` leaves `{{PLACEHOLDER}}` markers only where a person's understanding of
the repo is needed. Fill every one, then delete the `<!-- … -->` guidance
comments next to them:

- **docs/architecture.md** — the overview paragraph, one row per layer in the
  module table (what it owns, what it may import), the cross-cutting and
  external-dependency tables, `TAGS`.
- **docs/conventions.md** — ✅/❌ code examples for each restricted package and
  each enabled style rule, plus error-handling, secrets and test conventions.
  Every `See docs/conventions.md#…` anchor used in a `remediation` must resolve
  to a section here, including `#secrets` (the command guard points at it).
  With slop-guard on, keep its section and add one ✅/❌ pair from this repo's
  own code for the rule that fired most in the count. If a linter, formatter
  or type checker of the project covers `scripts/` (`ruff`, `mypy`, `eslint`,
  `prettier`, `tsc` with no `include`), exclude `scripts/slop_guard/` in that
  tool's own config: the files are managed by poise.
- **docs/workflows.md** — prerequisites, setup, test variants, deploy.
- **docs/quality.md** — `TAGS`; add one known-gap row per forbidden package.
- **AGENTS.md** — already filled from `poise.json`. Read it once; keep it under
  100 lines. Its `## Read before you act` and `## Non-negotiable rules`
  headings are read by `session_brief.py` at runtime: keep them as written.

Then write what no template covers:

- **docs/decisions/NNN-slug.md** — one ADR per forbidden package or significant
  constraint, from `templates/core/docs/decisions/ADR-template.md`. `status` is
  `draft` for a proposal and `stable` for what is in force, such as constraints
  already in the code. A replaced one gets `status: deprecated` and
  `superseded_by: <path of the new one>`.
- **docs/references/<slug>.md** — one per entry in `REFERENCES_SEED`, with
  frontmatter `type: Reference`, `title`, `description`, `tags`,
  `resource: <url>`, `generated`, and a few links.

### 2.4 Check

```
python3 <skill>/scripts/poise.py doctor --repo <repo>
make -C <repo> docs-index check-docs
```

`doctor` must list no unfilled placeholder and nothing missing; `check-docs`
must report a conformant bundle. Fix every finding before the handoff.

### 2.5 What each agent gets

Read `templates/agents/<agent>/ADAPTER.md` for an agent before handing it off.
All four get the same behaviour from the same scripts:

| | Claude Code | Codex | OpenCode | Pi |
|---|---|---|---|---|
| Rules + live plan at session start | ✓ | ✓ | ✓ | ✓ |
| Plan gate when editing | ✓ | ✓ | ✓ | ✓ |
| Checks after each edit | ✓ | ✓ | ✓ | ✓ |
| Command guard | ✓ | ✓ | ✓ | ✓ |
| Plan command | plan mode (saved automatically) | follows `WORKFLOW.md` | `/plan` | `/plan` |
| End-of-turn reminders | ✓ | ✓ | ✓ | ✓ |

#### Plan review (`plan_gate.review: true`)

The agent submits its plan with one MCP tool, `review_plan`. The user's browser
opens it as one illustrated document: figures the agent designed for this change,
each in the section it explains, with text only where a picture cannot do it. The
user clicks any part of a figure or any line to comment, asks for changes, or
approves. The agent gets the comments as the tool's result, revises, and submits
again. The new revision marks what changed, shows what was removed, and says for
each comment whether its place changed or is still the same.

- A figure is static HTML, CSS and SVG in a fenced `poise-figure` block inside the
  plan. It runs no scripts and loads nothing. Every plan has the same look, in light
  and dark, with bundled fonts. `scripts/plan_visual.md` tells the agent how to design
  figures in it. Plans with too few figures or too many words are
  sent back before the user sees them.
- Approval is written to the plan's frontmatter (`review:` and `verified:`, with
  the reviewer's git email) and is bound to the content. Ticking steps and
  adding to the Decision log keep it; any other edit needs a new review.
- If the user has the [dashboard](https://github.com/gcuder/poise/tree/main/dashboard)
  on screen, the review opens there instead of in a tab of its own.
- No answer is not an approval. Comments and revisions are kept in `.poise/`
  (gitignored), so a closed tab, a timeout or a killed session loses nothing.
- Over SSH, or if no browser opens, the user runs `make review` in their own
  terminal.
- It runs on 127.0.0.1 with a secret link, only while an agent session or
  `make review` is running. Like the gate, it enforces a workflow: an agent
  with shell access could write the approval itself.

To switch it on or off in an existing harness, set `plan_gate.review` in
`poise.json` and run `poise.py upgrade`. Off removes its files and settings.
Then tell the user the extra step for their agent:

| Agent | Extra step | In plan mode |
|---|---|---|
| Claude Code | Approve the `poise` server from `.mcp.json` once; allow the tool when asked | Works: `ExitPlanMode` opens the page, and approving there skips the terminal prompt |
| Codex | Review the changed hook in `/hooks` | Leave plan mode, then submit |
| OpenCode | Restart OpenCode | Works from the plan agent |
| Pi | `/reload` | Has none |

Things the user must do, per agent. Say them in the handoff:

- **Claude Code** — nothing; hooks load from `.claude/settings.json`.
- **Codex** — trust the project and review the hooks with `/hooks`. Until
  then Codex loads none of them and gives no warning.
- **OpenCode** — nothing; the plugin loads from `.opencode/plugins/`.
- **Pi** — review the extension, trust the project, run `/reload`. Pi 0.99.2+.

---

## Phase 3 — Handoff

```
## Harness Generated

{{N}} files written (poise {{VERSION}}). Rules live in poise.json.

Install the commit hooks:
  brew install lefthook   # or see https://lefthook.dev
  lefthook install

Run the checks (expect violations in existing code — they are useful signal):
  make check

{{Only if slop-guard is on: slop-guard checks <language: groups>. See what the other groups would report: python3 scripts/check_slop.py --count}}

{{Only if plan_gate.review is on: Plans open in your browser for approval. Over SSH, run: make review}}

{{Only if you installed the poise command: The dashboard is installed. Type poise in any folder to open it.}}

Try it:
  - Start a fresh agent session: it opens with the POISE HARNESS BRIEF.
  - Ask for a change across three source files with no plan: the third edit
    is blocked with instructions to write the plan first.
  - Break a rule in one file: the fix instruction appears right after the edit.

Switches (environment variables, per session):
  POISE_BRIEF=0        # no session brief
  POISE_NUDGE_PLAN=0   # no plan reminder
  POISE_NUDGE_DOCS=0   # no docs reminder
  POISE_GATE=0         # no plan gate (edit-time and commit-time)
  POISE_CHECKS=0       # no post-edit checks
  POISE_GUARD=0        # no command guard

Change a rule: edit poise.json. No script needs touching.
Update later: say "upgrade harness", or run poise.py upgrade.

Commit the harness:
  git add poise.json poise.mk AGENTS.md docs/ scripts/ lefthook.yml Makefile .gitignore .gitattributes
  # plus tests/ (Python) and the agent directories: .claude/ .codex/ .opencode/ .pi/ WORKFLOW.md CLAUDE.md
  # plus .mcp.json with Claude Code and plan review
  git commit -m "chore: add agent harness"

Known limitations:
- The layer model was inferred — check it matches how the team thinks about the code
- docs/quality.md and docs/product-specs/ start empty
- {{Boundaries are not checked for <language> files | No formatter or linter is configured in `checks`}}
- {{slop-guard is off | slop-guard reports every finding in an edited file, old ones included: <N> are left in the groups switched on}}
- The command guard and the plan gate are seat belts against slips, not a sandbox
```

---

## Notes for the generating agent

- **Never edit a managed file to change behaviour.** Rules go in `poise.json`.
  A hand-edited managed file is skipped by `upgrade` and drifts from every
  other repo; if a script is wrong, that is a poise bug to report.
- **Tailor the handoff to generated adapters.** For Codex, explain project
  trust and `/hooks`. For Pi, explain project trust, `/reload`, `/plan <task>`,
  `/sync-docs`, and Pi 0.99.2+. Report any language the boundary linter cannot
  read and any missing formatter or linter.

- **AGENTS.md must stay under 100 lines.** If it's longer, move content to docs/.
- **Remediation messages are the highest-value output.** A linter that says "violation"
  wastes a context window turn. A linter that says "import from X instead, see docs/Y"
  enables self-correction in the same turn. This applies to *both* the architecture
  and style linters — every violation must end in `REMEDIATION: …`.
- **Infer, don't invent.** The layer model must reflect actual code structure,
  not an ideal. Violations after the first `check-arch` / `check-style` are
  expected and useful.
- **One ADR per real decision.** Don't write ADRs for obvious things. Write them
  for decisions that will confuse a future agent.
- **Naming and component rules are opt-in.** If the user has no convention to
  enforce, leave `naming_rules` / `component_rules` empty — the linter skips
  the check rather than inventing rules.
- **gc_static.py exits 0 by default.** Never gate merges on it; it's a report,
  not a check. The lefthook post-merge hook runs it for visibility, not enforcement.
- **The SessionStart brief is the guarantee.** Advisory nudges get ignored;
  the brief makes the enforced rules + the active plan unavoidably present in
  context every session. Keep it compact (≤40 lines) — it reads the short rule
  bullets out of AGENTS.md and points to docs/ for detail; heavy content stays
  in docs/, surfaced by pointer.
- **The plan gate is the one deliberate gate.** Default posture is nudges, but
  plan-before-edit is enforced (`require_plan.py`, ON) because the advisory plan
  nudge alone doesn't change behaviour. It counts source files per task (each
  prompt starts again), ignores tests and docs, and opens only for a plan that
  is live: one with an open step that changed in the last `stale_days`. At
  commit time it blocks agents and only warns people.
  Every gate/brief/nudge has an env escape hatch (`POISE_GATE`/`POISE_BRIEF`/`POISE_NUDGE_*`).
- **docs/ is an OKF bundle.** Every doc carries frontmatter so agents and
  other tools can filter by `type`, show a one-line `description`, and judge
  trust (`verified` by a `human:` actor) and freshness (`stale_after`) without
  parsing prose. Use `human:<email>` only for content a person wrote or
  confirmed; generated content uses `poise/<version>` or `process:<id>`.
- **The harness should feel lightweight.** If anything feels heavy or bureaucratic,
  it belongs in docs/, not in the entry file.

---

## Phase U — Upgrade an existing harness

Use when the repo already has `AGENTS.md` and `docs/exec-plans/` from an
earlier poise version. The upgrade is one command, and running it twice
changes nothing the second time.

1. **Preview.** `python3 <skill>/scripts/poise.py upgrade --repo <repo> --dry-run`
   and show the user the output.
   - A harness from poise 1.x has no `poise.json`: the script reads the layers,
     package rules and style settings out of the old `scripts/check_architecture.py`
     and `scripts/check_style.py` and writes them to `poise.json`. Show the
     user the rules it found and confirm they are complete.
   - The agents are taken from the `.claude/`, `.codex/`, `.opencode/`, `.pi/`
     directories present.
2. **Fill the gaps in poise.json.** An adopted config has no `commands`,
   `checks` or `guard` patterns beyond the language defaults. In a 1.x harness
   these lived inside `.claude/hooks/post_write.sh`, `pre_bash.sh`, the Pi
   extension and the OpenCode plugin: read the old files, copy the format and
   lint commands into `checks` and any project guard patterns into `guard`,
   then confirm with the user. A harness from before poise 2.3 has no
   `slop_guard`: it stays off. Offer it as in §1.8a, and if the user picks
   groups, write them to `poise.json` before the next step.
3. **Upgrade.** `python3 <skill>/scripts/poise.py upgrade --repo <repo>`. It
   rewrites the managed files, merges the agent settings, removes files poise
   no longer ships, and leaves `AGENTS.md`, `docs/`, `Makefile` and
   `lefthook.yml` alone. Read its `NOTE:` lines to the user:
   - *Makefile defines its own harness targets* — replace the old
     `check-arch` / `check-style` / `gc` / `plan` / `check-docs` / `docs-index` /
     `migrate-docs` targets with `include poise.mk`.
   - *lefthook.yml is yours and was kept* — replace its `pre-commit` block with
     the one in `templates/core/lefthook.yml.tmpl`, keeping project commands.
   - *`.opencode/opencode.json` has a `permissions` block* — OpenCode 1.x will
     not start with it; remove it or rename it to `permission`.
   - *edited by hand, left alone* — show the user the diff, move the change
     into `poise.json` if it was a rule, then rerun with `--force`.
4. **AGENTS.md.** It is the user's file and is not rewritten. Update its
   rules sections to match `poise.json`, add the `docs/index.md` row to
   **Start here** if missing, and the sentence that rules live in `poise.json`.
   Keep it under 100 lines.
5. **Migrate docs** (when `docs/index.md` is missing or has an `okf_version`
   below 0.3). Run
   `python3 <skill>/scripts/migrate_okf.py --repo <repo>` (dry run) and show the
   user the diff summary and any `UNCLASSIFIED` / `SKIP` lines. After they
   confirm, add `--apply`. The migration is idempotent, keeps bodies
   byte-for-byte apart from the moved `**Status**`-style lines, moves
   `decision_status` into `status` and `superseded_by`, renames
   `README.md` → `index.md` with `git mv`, and creates `docs/index.md` and
   `docs/exec-plans/log.md`. Then give each `UNCLASSIFIED` file a `type`, and
   add `tags` to every migrated doc as described under **Tags**.
6. **Verify.** `poise.py doctor --repo <repo>`, then `make check-docs` and
   `make gc`.
7. **Handoff.** List what changed (files written, removed, merged, rules
   adopted), what the user must still do (Codex `/hooks`, Pi `/reload`,
   `lefthook install`), and suggest
   `git add -A && git commit -m "chore: upgrade agent harness to poise <version>"`.
