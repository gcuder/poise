# Pi Adapter

## What this provides

| Generated file | Purpose |
|---|---|
| `.pi/extensions/harness.ts` | Native session brief, prompt reminders, edit gate, command guard, post-edit feedback, and end-of-run reminders; names finished plans that need a commit via the core `scripts/archive_plans.py --check`; the lefthook pre-commit does the move |
| `.pi/prompts/plan.md` | `/plan <task>` — create a versioned plan and ask for approval |
| `.pi/prompts/sync-docs.md` | `/sync-docs` — read-only drift audit |

## What it requires

- Pi **0.99.2 or newer** (`@earendil-works/pi-coding-agent` API). Older builds
  using `@mariozechner/pi-coding-agent` are not supported by this template.
- Node.js 22.19+ (Pi requirement), Python 3.10+, Git, and the formatter and
  linter named in `poise.json` → `checks` on PATH.
- Review and trust the generated project resources. Start Pi from the repo
  root and grant project trust, then `/reload` after generation. For automation
  use a reviewed saved trust decision or `pi --approve -p "<task>"`.
  Project extensions do not run when trust is declined or extensions disabled.
- No Bun, extension compilation step, npm runtime dependency, or settings-file
  changes are needed. Pi supplies the imported API and file mutation queue.

## Entry file

Pi reads `AGENTS.md` natively. Do not replace Pi's system prompt or create a
second entry file. The extension refreshes rules and the current active plan
before each user run so resume, branching, and compaction do not leave stale
plan information as the only guidance.

## Hook mechanism

| Pi event | Behavior |
|---|---|
| `session_start` | Runs `session_brief.py`; persists a visible custom message in model context |
| `before_agent_start` | Returns a context message with fresh brief and `nudge_plan.py` output; each prompt starts a new file count for the plan gate |
| `tool_call` | Gates built-in `write`/`edit` via `require_plan.py --pretooluse`; guards `bash`/`powershell` command strings via `guard_command.py` |
| `tool_result` | After successful `write`/`edit`, runs `post_edit.py` (format → lint → boundaries → style); appends output to the tool result |
| `agent_before_settle` | On successful completion, archives finished plans and appends a docs reminder, without requesting another model turn |

Scripts receive JSON on stdin, run from the harness root, and inherit the
`POISE_*` escape hatches (`POISE_BRIEF`, `POISE_NUDGE_PLAN`, `POISE_NUDGE_DOCS`,
`POISE_GATE`, `POISE_CHECKS`, `POISE_GUARD`; set to `0` to switch one off). Hook failures are model-visible; gate failures block
rather than silently permitting edits. Cancellation and timeouts kill the hook
process. Output is bounded (12,000 characters) to protect context and memory.

Gate invocations are serialized to prevent parallel tool calls losing updates
in the shared Python state file. State keys include the root and Pi session ID,
so unrelated repositories/sessions do not share the gate count. Counts are
per task: each new prompt starts again at zero. Switching transcript branches
does not reset the gate. The extension sets `POISE_AGENT=pi` so the
commit-time gate knows an agent is committing. Checks are serialized and use Pi's file-mutation queue for the
formatted file so built-in writes cannot race the formatter on that path.

## Configuration

None in this adapter. Every setting (post-edit commands, guard patterns, layer
rules, plan-gate thresholds) is read from `poise.json` at the repo root by the
shared `scripts/*.py`. These files are managed: `poise.py upgrade` rewrites
them, so change behaviour in `poise.json`, not here.

## Plan review (`plan_gate.review: true`)

The extension registers one MCP server with `pi.registerMcpServer()`, only while
`scripts/plan_review.py` exists. Pi shows the tool as `mcp__poise__review_plan`.
Nothing is written to your MCP settings. Run `/reload` after switching it on.
The server reports progress every 10 seconds, which keeps Pi's time limit for a
call from running out while you read. Pi has no plan mode: `/plan <task>` writes
the plan and submits it.

## Known limitations

- This is a workflow guard, **not a sandbox**. Arbitrary shell commands,
  custom/MCP tools, direct filesystem access, and user `!` shell commands can
  bypass the edit gate and post-write checks. Regex command guards are heuristic,
  not a security boundary. Keep lefthook's commit gate and CI checks installed.
- The adapter only gates/formats paths within its harness root; paths outside
  it are left alone. It does not override other extensions or permissions.
- Queues coordinate this extension runtime and Pi's built-in mutations, not
  independent Pi processes or external editors. Whole-project formatter/linter
  commands that mutate additional files are discouraged.
- Reminders are advisory. End-of-run reminders reach subsequent model context;
  they do not force a continuation or guarantee immediate docs changes.
- Archival requires active/completed directories on the same filesystem. A
  collision or filesystem error leaves the active plan intact and prints
  remediation. Plans with no checkboxes or unfinished steps are never archived.
- Start Pi at the root for normal project resource discovery. Explicit loading
  from a subdirectory (`pi -e /repo/.pi/extensions/harness.ts`) is supported by
  the adapter's path handling, but prompt/resource discovery remains Pi's job.

Not verified in a live Pi session for this release: the test suite loads the
extension through Pi's real extension runtime and drives every event, but no
model-backed session was run.

Plan review was run in Pi 1.4.0 itself, with a scripted stand-in for the model:
a session killed mid-review and resumed with the comments kept, a wait of more than two
minutes, changes requested, a second revision approved, then the edits.

Upstream references: [extensions](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md),
[project trust](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/security.md),
[prompt templates](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/prompt-templates.md).
