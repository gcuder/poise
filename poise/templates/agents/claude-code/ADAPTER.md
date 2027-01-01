# Claude Code Adapter

## What this provides

| File | Purpose |
|------|---------|
| `.claude/settings.json` | Registers the SessionStart, UserPromptSubmit, PreToolUse, PostToolUse and Stop hooks |
| `.claude/hooks/session_start.sh` | Adds the harness brief (rules + active plan) to context via `scripts/session_brief.py` |
| `.claude/hooks/user_prompt_submit.sh` | Plan directive + active-plan reminder via `scripts/nudge_plan.py` |
| `.claude/hooks/pre_write_plan_gate.sh` | Plan gate via `scripts/require_plan.py`: blocks the third source file edited in one task without a live plan |
| `.claude/hooks/pre_bash.sh` | Command guard via `scripts/guard_command.py`: blocks destructive commands and commands that would print a credential |
| `.claude/hooks/post_write.sh` | Post-edit checks via `scripts/post_edit.py`: format → lint → boundaries → style, findings reported to the model |
| `.claude/hooks/exit_plan_mode.sh` | Shim: `scripts/capture_plan.py` saves the approved plan as an OKF exec plan |
| `.claude/hooks/stop_check_plans.sh` | Shim: `scripts/archive_plans.py --check` asks the agent once to commit a finished plan; the lefthook pre-commit does the move |
| `.claude/hooks/stop_nudge.sh` | Docs reminder via `scripts/nudge_docs.py`, once per session |
| `.claude/commands/sync-docs.md` | `/sync-docs` — garbage collection sweep |
| `.claude/commands/plan.md` | Guided execution plan creation, for sessions that do not use plan mode |

## What it requires

- `claude` CLI installed and authenticated (`claude --version`)
- Python 3.10+ and Bash on PATH (every hook is a thin shell shim over `scripts/*.py`)
- `lefthook` installed for pre-commit hooks (`brew install lefthook && lefthook install`)
- The formatter and linter named in `poise.json` → `checks` on PATH

## Configuration

None in this adapter. Every setting (post-edit commands, guard patterns, layer
rules, plan-gate thresholds) is read from `poise.json` at the repo root by the
shared `scripts/*.py`. These files are managed: `poise.py upgrade` rewrites
them, so change behaviour in `poise.json`, not here.

An existing `.claude/settings.json` is merged into: your permissions, settings
and other hooks are kept, and only poise's own hook entries are replaced.

## Entry file

Claude Code reads `CLAUDE.md` in addition to `AGENTS.md`. The generator creates
`CLAUDE.md` as a one-line redirect:

```markdown
# See AGENTS.md
```

This ensures Claude Code sessions always land on the shared entry file.

## Hook mechanism

Claude Code passes each hook one JSON object on **stdin** (`tool_input.file_path`,
`tool_input.command`, `session_id`, …). It sets no `CLAUDE_TOOL_INPUT_*`
environment variables. Hooks locate the repo through `$CLAUDE_PROJECT_DIR`,
because a hook's working directory follows the session's `cd`.

What the model sees depends on the event, so each hook uses the channel that
event actually delivers:

| Event | How the hook talks to the model |
|---|---|
| SessionStart, UserPromptSubmit | Plain stdout is added to context |
| PreToolUse | Exit 2 blocks the call; **stderr** is the reason the model reads |
| PostToolUse (`post_write.sh`) | Exit 2 + stderr puts the findings next to the tool result. The edit has already happened |
| PostToolUse (`exit_plan_mode.sh`) | JSON `hookSpecificOutput.additionalContext` |
| Stop | Exit 2 + stderr keeps the turn open. Plain stdout never reaches the model |

The two Stop hooks each ask at most once: they do nothing when
`stop_hook_active` is true, and the docs reminder also remembers the session.

## Commands

Files in `.claude/commands/` are invoked by name: `sync-docs.md` is
`/sync-docs`. Claude Code has a built-in `/plan` that enters plan mode, and
that is the recommended path: the `ExitPlanMode` hook saves the approved plan
for you. `commands/plan.md` is the fallback for headless runs.

## Plan review (`plan_gate.review: true`)

| File | Purpose |
|------|---------|
| `.mcp.json` | Starts `scripts/plan_review.py`, which offers the `review_plan` tool. Your other servers are kept |
| `.claude/hooks/plan_review.sh` | `PreToolUse` hook on `ExitPlanMode`: opens the plan in the browser and answers with the decision |

- **First use:** Claude Code asks each user once to approve the project's
  `poise` server, and asks before the tool runs. To skip the second prompt, add
  `mcp__poise__review_plan` to `permissions.allow` in your own settings.
- **Plan mode** does not run MCP tools that write, so the hook does the review.
  Approving in the browser leaves plan mode with no second prompt in the
  terminal. Asking for changes sends your comments back and planning goes on.
- **If the hook fails or times out** (30 minutes), Claude Code shows its own
  prompt. Accepting there saves the plan but does not open the plan gate.
- **Headless runs** (`claude -p`) have no `ExitPlanMode`. Run them outside plan
  mode, with the tool allowed.

## Escape hatches

`POISE_BRIEF=0`, `POISE_NUDGE_PLAN=0`, `POISE_NUDGE_DOCS=0`, `POISE_GATE=0`,
`POISE_CHECKS=0` (post-edit checks), `POISE_GUARD=0` (command guard).

## Known limitations

- Hook scripts are bash — Windows users will need WSL or adaptation.
- The edit gate and the post-write checks cover the `Write` and `Edit` tools.
  A file changed through `Bash` (`sed -i`, a code generator) bypasses them;
  the lefthook pre-commit and CI are the backstop.
- The command guard matches command text with patterns. It catches slips, not
  a determined command: it is not a sandbox.

Verified in a live Claude Code 2.1 session: brief at session start, guard
block, and post-edit findings all reached the model.

Plan review was run live in Claude Code 2.1.358, through the tool and through
`ExitPlanMode` in plan mode (over the SDK stream, not the terminal UI):
a session killed mid-review and resumed with the comments kept, a wait of more than two
minutes, changes requested, a second revision approved, then the edits.
