# OpenCode Adapter

## What this provides

| File | Purpose |
|------|---------|
| `.opencode/opencode.json` | Points OpenCode at `AGENTS.md` |
| `.opencode/plugins/harness.ts` | Rules + plan in the system prompt, plan gate, bash guard, post-write checks, end-of-run reminders |
| `.opencode/commands/sync-docs.md` | `/sync-docs` — garbage collection sweep |
| `.opencode/commands/plan.md` | `/plan` — guided execution plan creation |

## What it requires

- OpenCode 1.19 or newer (`curl -fsSL https://opencode.ai/install | bash`).
  The plugin is typechecked against `@opencode-ai/plugin` 1.19.
- Python 3.10+ on PATH (the plugin calls the shared `scripts/*.py`).
- Language-appropriate formatter and linter on PATH.

## Entry file

OpenCode reads `AGENTS.md` natively. For teams migrating from Claude Code, OpenCode also supports `CLAUDE.md` as a fallback — `AGENTS.md` takes precedence if both exist.

The core harness generates `AGENTS.md` as the universal entry file.
No additional entry file needed for OpenCode.

`opencode.json` deliberately sets no permissions. The permission schema differs
between OpenCode V1 (`permission`) and V2 (`permissions`), and a file written
for one makes the other refuse to start. Set permissions in your own config.

## Hook mechanism

A plugin is a named async export that returns its hooks as top-level keys.
`harness.ts` exports `PoiseHarness`:

| Hook | Behavior |
|---|---|
| `experimental.chat.system.transform` | Adds `session_brief.py` output (rules + live plan, cached 30 s), the plan nudge for the current prompt, and any pending end-of-run reminder to the system prompt |
| `chat.message` | Runs `nudge_plan.py` on the prompt text |
| `tool.execute.before` | `write`/`edit`/`multiedit`/`patch`/`apply_patch`: plan gate via `require_plan.py`, throws to block. `bash`: command guard, throws to block |
| `tool.execute.after` | Runs the configured format/lint commands, the architecture check and `check_style.py`, and appends findings to the tool result the model reads |
| `event` (`session.idle`) | Runs `archive_plans.py --check` and `nudge_docs.py`; the reminder is shown once, on the next request in that session |

## Generator configuration

Fill `OPENCODE_CHECKS_JSON` with an ordered JSON array of format/lint command
specs, and `OPENCODE_ARCH_CHECK_JSON` with one architecture command spec or
`null`. The shape is the same as the Pi adapter's:

```json
[
  {"extensions": [".py"], "command": "ruff", "args": ["format", "{file}"]},
  {"extensions": [".py"], "command": "ruff", "args": ["check", "{file}"]}
]
```

```json
{"extensions": [".py"], "command": "python3", "args": ["scripts/check_architecture.py", "{file}"]}
```

Commands are argv arrays, never shell strings; `{file}` becomes one absolute
path argument. The core architecture checker reads **Python imports only**. For
other languages configure a language-specific checker or use `null`: the plugin
then tells the model that boundaries are not checked for that file type instead
of reporting a scan that did nothing.

Fill `DANGEROUS_PATTERNS_TS` and `SECRET_PATTERNS_TS` with extra JavaScript
regex literals (each followed by a comma), or empty strings.

## Skills

OpenCode loads skills from `.opencode/skills/*/SKILL.md` and also from `.claude/skills/*/SKILL.md` natively.

This means the harness generator skill itself (`~/.claude/skills/poise/`)
is automatically available in OpenCode sessions without any additional setup.

## Commands

Custom commands are defined as markdown files in `.opencode/commands/`. The markdown file name becomes the command name — `sync-docs.md` creates `/sync-docs`.

## Escape hatches

`POISE_BRIEF=0`, `POISE_NUDGE_PLAN=0`, `POISE_NUDGE_DOCS=0`, `POISE_GATE=0`,
`POISE_CHECKS=0` (post-write checks).

## Known limitations

- `experimental.chat.system.transform` is an experimental OpenCode hook. If a
  future version drops it, the rules still reach the model through the native
  `AGENTS.md`, but the live plan and the nudges would not. The typecheck in
  this repo's test suite fails when the hook's type changes.
- The plan gate and post-write checks cover OpenCode's file tools. A file
  changed through `bash` bypasses them; keep lefthook and CI installed.
- The end-of-run reminder cannot start a turn by itself. It waits for the next
  request in the session.
- The bash guard matches command text with patterns. It is not a sandbox.
- The test suite drives the hooks with the input shapes from the plugin types.
  It does not start a live OpenCode session.
