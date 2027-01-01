# OpenCode Adapter

## What this provides

| File | Purpose |
|------|---------|
| `.opencode/opencode.json` | Points OpenCode at `AGENTS.md` |
| `.opencode/plugins/harness.ts` | Rules + plan in the system prompt, plan gate, command guard, post-edit checks, end-of-run reminders |
| `.opencode/commands/sync-docs.md` | `/sync-docs` — garbage collection sweep |
| `.opencode/commands/plan.md` | `/plan` — guided execution plan creation |

## What it requires

- OpenCode 1.19 or newer (`curl -fsSL https://opencode.ai/install | bash`).
  The plugin is typechecked against `@opencode-ai/plugin` 1.19.
- Python 3.10+ on PATH (the plugin calls the shared `scripts/*.py`).
- The formatter and linter named in `poise.json` → `checks` on PATH.

## Entry file

OpenCode reads `AGENTS.md` natively. For teams migrating from Claude Code, OpenCode also supports `CLAUDE.md` as a fallback — `AGENTS.md` takes precedence if both exist.

The core harness generates `AGENTS.md` as the universal entry file.
No additional entry file needed for OpenCode.

An existing `opencode.json` is merged into: poise only adds `AGENTS.md` to
`instructions`. It deliberately sets no permissions. The permission schema differs
between OpenCode V1 (`permission`) and V2 (`permissions`), and a file written
for one makes the other refuse to start. Set permissions in your own config.

## Hook mechanism

A plugin is a named async export that returns its hooks as top-level keys.
`harness.ts` exports `PoiseHarness`:

| Hook | Behavior |
|---|---|
| `experimental.chat.system.transform` | Adds `session_brief.py` output (rules + live plan, cached 30 s), the plan nudge for the current prompt, and any pending end-of-run reminder to the system prompt |
| `chat.message` | Runs `nudge_plan.py` on the prompt text; each prompt starts a new file count for the plan gate |
| `tool.execute.before` | `write`/`edit`/`multiedit`/`patch`/`apply_patch`: plan gate via `require_plan.py`, throws to block. `bash`: `guard_command.py`, throws to block |
| `tool.execute.after` | Runs `post_edit.py` (format → lint → boundaries → style) and appends findings to the tool result the model reads |
| `shell.env` | Sets `POISE_AGENT=opencode` for shell commands, so the commit-time plan gate knows an agent is committing |
| `event` (`session.idle`) | Runs `archive_plans.py --check` and `nudge_docs.py`; the reminder is shown once, on the next request in that session |

## Configuration

None in this adapter. Every setting (post-edit commands, guard patterns, layer
rules, plan-gate thresholds) is read from `poise.json` at the repo root by the
shared `scripts/*.py`. These files are managed: `poise.py upgrade` rewrites
them, so change behaviour in `poise.json`, not here.

## Plan review (`plan_gate.review: true`)

`opencode.json` gains one local MCP server, `mcp.poise`, which offers the tool
as `poise_review_plan`. Your other servers are kept. Restart OpenCode after
switching it on. The plugin notes which plan each session submits, so the gate
asks for that plan's approval. The built-in plan agent may call the tool too: it
can send the plan as text when it is not allowed to write files.

## Skills

OpenCode loads skills from `.opencode/skills/*/SKILL.md` and also from `.claude/skills/*/SKILL.md` natively.

This means the harness generator skill itself (`~/.claude/skills/poise/`)
is automatically available in OpenCode sessions without any additional setup.

## Commands

Custom commands are defined as markdown files in `.opencode/commands/`. The markdown file name becomes the command name — `sync-docs.md` creates `/sync-docs`.

## Escape hatches

`POISE_BRIEF=0`, `POISE_NUDGE_PLAN=0`, `POISE_NUDGE_DOCS=0`, `POISE_GATE=0`,
`POISE_CHECKS=0` (post-edit checks), `POISE_GUARD=0` (command guard).

## Known limitations

- `experimental.chat.system.transform` is an experimental OpenCode hook. If a
  future version drops it, the rules still reach the model through the native
  `AGENTS.md`, but the live plan and the nudges would not. The typecheck in
  this repo's test suite fails when the hook's type changes.
- The plan gate and post-edit checks cover OpenCode's file tools. A file
  changed through `bash` bypasses them; keep lefthook and CI installed.
- The end-of-run reminder cannot start a turn by itself. It waits for the next
  request in the session.
- The command guard matches command text with patterns. It is not a sandbox.

Verified in a live OpenCode 1.19 session (`opencode run`): guard block on a
shell command and post-edit findings appended to the write result.

Plan review was run live the same way (`opencode run`):
a session killed mid-review and resumed with the comments kept, a wait of more than two
minutes, changes requested, a second revision approved, then the edits.
