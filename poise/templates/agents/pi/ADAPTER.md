# Pi Adapter

Pi has poise built in ([gcuder/pi](https://github.com/gcuder/pi), the built-in
`poise` extension). The hooks are part of Pi, so this adapter generates no
code: one optional config file with the repository's checks and command
guards.

## What this provides

| Generated file | Purpose |
|---|---|
| `.pi/poise.json` | The formatter, linter and architecture commands Pi runs after each `write`/`edit`, and the command patterns it blocks |

Nothing else. There is no `.pi/extensions/harness.ts` and there are no
`.pi/prompts/` files: `/poise plan <task>` and `/poise sync` are commands of
Pi itself.

## What it requires

- Pi with built-in poise support. Check with `/poise` in a session, or look
  for `poise` under Built-in in `pi config`.
- Project trust. `.pi/poise.json` names commands, so Pi reads it only for a
  trusted project (`/trust`, or `pi --approve` for one automated run).
  Without trust the plan section, the plan gate and the reminders still work;
  the checks and the project's guards do not.
- The repository's formatter and linter executables on PATH, and Python 3.10+
  for the harness scripts the checks and git hooks call.

A Pi without built-in poise support ignores the file. For such a Pi, generate
the adapter of poise 1.1.0, which is a `.pi/extensions/harness.ts`.

## Entry file

Pi reads `AGENTS.md` natively and puts it in its system prompt, so the rules
are always in context. Do not create a second entry file.

## Hook mechanism

All of it is Pi's own. A directory with `docs/exec-plans/` is a harness; Pi
looks for one at the project directory, then above it up to the repository
top.

| What | How Pi does it |
|---|---|
| Plan state | A `poise` section of the system prompt: active plans with their open steps, or the instruction to write a plan. Sent once, then only when it changed |
| Plan reminder | One hidden message with a prompt that looks multi-step while no plan is active |
| Plan gate | `write`/`edit` of a further source file is blocked once the session edited two without a plan with steps. `docs/` is exempt. The count lives in the session, so it follows resume and fork |
| Command guards | `bash`/`powershell` commands matching a guard are blocked. Built in: recursive forced deletes of `/`, `~` or `*`, and `--no-verify` on git commands |
| Post-write checks | After a successful `write`/`edit` of a source file, the `checks` run in order. Only failures are appended to the tool result; a file a check reformatted is announced |
| End of run | Once each: a finished plan waits for its commit; the session edited four or more source files and no doc |
| Setup | In a git repository without a harness, interactive Pi starts this generator once (`/poise init` by hand) |

The scripts this repository keeps for git hooks and other agents
(`require_plan.py --staged`, `archive_plans.py --stage`, `gc_static.py`, …)
are not called by Pi. Pi counts plan steps the way `scripts/_plans.py` does,
so the edit-time gate and the commit-time gate agree.

## Generator configuration

Fill `PI_CHECKS_JSON` with an ordered JSON array. Each check has a `name`, the
`extensions` it applies to (omit for every source file) and a `command` as an
argv array. `{file}` is the absolute path of the edited file, `{root}` the
harness root. Commands run from the project directory, without a shell.

```json
[
  { "name": "ruff format", "extensions": [".py"], "command": ["ruff", "format", "{file}"] },
  { "name": "ruff check", "extensions": [".py"], "command": ["ruff", "check", "{file}"] },
  { "name": "architecture", "extensions": [".py"], "command": ["python3", "scripts/check_architecture.py", "{file}"] },
  { "name": "style", "command": ["python3", "scripts/check_style.py", "{file}"] }
]
```

Order them format, lint, architecture, style. Prefer the commands and tool
versions the repository already uses (`uv run ruff …`, `npx --no-install
prettier --write {file}`). Linters should report, not fix: the formatter is
the one intended change to the file. The core architecture checker reads
Python imports only, so give its check `"extensions": [".py"]`; for another
language, write that language's checker and configure it, or leave the check
out and report that boundaries are not checked at edit time. Use `[]` only
when the repository has no formatter or linter, and say what is missing.

Fill `PI_GUARDS_JSON` with an array of `{ "pattern", "reason" }` for the
commands this repository's rules forbid an agent to run: deploys, destructive
database or cloud commands, whatever `AGENTS.md` lists under non-negotiable
rules. `pattern` is a JavaScript regular expression, matched case-insensitively
unless `"flags"` says otherwise; the reason is shown to the model without the
command. Use `[]` when there are none.

```json
[
  { "pattern": "\\bterraform\\s+(apply|destroy)\\b", "reason": "infrastructure changes run from CI, see docs/workflows.md" },
  { "pattern": "\\balembic\\b[^\\n;]*\\bdowngrade\\b", "reason": "migrations are never rolled back from an agent session" }
]
```

A repository with separately harnessed components (each with its own
`AGENTS.md` and `docs/exec-plans/`) adds `"roots": ["backend", "frontend"]`.
Each root then has its own plans and its own gate count.

Other keys, all optional: `plan` (`gate`, `threshold`, `nudge`), `docs`
(`nudge`, `floor`), `brief`, `sourceExtensions`, `checkTimeoutMs`,
`defaultGuards`. Leave them out unless the user asks for a different value.

## Turning it off

| Scope | How |
|---|---|
| One run | `pi --no-poise`, or `POISE=0` |
| For good | `pi config`, disable `poise` under Built-in (global or for the project) |
| This session | `/poise off` |
| One feature | `POISE_GATE=0`, `POISE_BRIEF=0`, `POISE_NUDGE_PLAN=0`, `POISE_NUDGE_DOCS=0`, `POISE_CHECKS=0`, `POISE_GUARDS=0`, `POISE_AUTO_INIT=0`, or the matching key in `poise.json` |

## Upgrading from the generated adapter

Repositories harnessed for Pi by poise 1.1.0 or earlier have
`.pi/extensions/harness.ts` and `.pi/prompts/{plan,sync-docs}.md`. While that
extension is loaded, Pi's built-in support stands down, so nothing runs twice.
To move over (Phase U does this):

1. Copy the `CHECKS` and `ARCHITECTURE` entries of `harness.ts` into `checks`
   (`command` and `args` become one `command` array), and add
   `python3 scripts/check_style.py {file}` as the last check.
2. Turn each `DANGEROUS` and `SECRETS` pattern the repository added into a
   guard with a reason. Drop the two defaults Pi has built in.
3. Delete `.pi/extensions/harness.ts` and the two prompt files.

## Known limitations

- This is a workflow guard, **not a sandbox**. Shell commands, custom and MCP
  tools and the user's own `!` commands can change files without passing the
  gate or the checks. Guards are regular expressions over the command text.
  Keep lefthook's commit gate and CI enabled.
- The gate counts per session. A new task in the same session inherits the
  count; start a new session for unrelated work.
- Checks run per file. A command that rewrites other files than the one it
  was given is not announced to the model.
- Calls made in one model message are checked together: a plan written in the
  same message as a gated edit does not open the gate for that edit.
