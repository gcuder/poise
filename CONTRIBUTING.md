# Contributing

## How poise is built

```
poise/
├── SKILL.md                 the protocol the agent follows (discovery, judgment, handoff)
├── scripts/poise.py         the generator: detect, init, upgrade, doctor
├── scripts/migrate_okf.py   one-time docs migration for pre-1.1 harnesses
└── templates/
    ├── core/                files every repo gets (scripts, docs, Makefile, lefthook)
    └── agents/<agent>/      one adapter per agent

dashboard/                   a separate package that shows a generated harness in the browser
```

Two rules keep it maintainable:

- **Rules are data.** Anything repo-specific lives in the generated
  `poise.json`. Scripts and adapters read it through `scripts/_config.py`. If
  you are about to add a `{{PLACEHOLDER}}` to a script or a hook, add a
  `poise.json` key and a default in `_config.py.tmpl` instead.
- **Logic lives in `scripts/*.py`, once.** An adapter is a thin shim that hands
  the agent's hook input to a shared script and delivers the output on the
  channel that agent reads. Do not reimplement a check inside an adapter.

`poise.py` decides what is *managed* (rewritten on every upgrade), *authored*
(written once, then the user's) and *merged* (existing content kept). A new
template must be added to the right list there, or it will not ship.

poise ships no lint rules of its own beyond boundaries and style limits. A
rule pack such as slop-guard stays in its own project: `poise.py` finds the
copy in a repository (`slop_guard()`), proposes the `checks` entry that runs
it and lists its directory under `vendored`. Support for another pack goes
there, never into the templates.

The dashboard only reads what a harness offers. A new check or plan rule goes
into the templates, never into `dashboard/`, which calls the repository's own
scripts. A new `poise.json` key needs a field in `static/views/settings.js`, and
an entry in `EDITABLE` and `problems()` in `settings.py`.

## Adding a new agent adapter

```
templates/agents/<agent-name>/
├── ADAPTER.md          # required — what the adapter provides and how it reports back
└── ...                 # hook shims or a plugin, with no project settings inside
```

Then register its files in `poise.py` (`plan()`), and add tests that feed the
agent's real hook input to the adapter.

An adapter should wire these, each to the shared script:

| Moment | Script |
|---|---|
| Session start | `session_brief.py` |
| New prompt | `nudge_plan.py` (also resets the per-task file count) |
| Before a shell command | `guard_command.py` |
| Before an edit | `require_plan.py --pretooluse` |
| After an edit | `post_edit.py --hook` |
| End of turn | `archive_plans.py --check`, `nudge_docs.py` |

**Check where the agent delivers hook output.** A hook that prints to the
wrong stream still runs and still exits 0, and the model never sees it. Read
the agent's hook documentation for each event, then confirm in a live session.

`ADAPTER.md` sections: What this provides, What it requires, Entry file, Hook
mechanism, Configuration, Escape hatches, Known limitations. End with whether
it was verified in a live session.

## Changing SKILL.md

`SKILL.md` covers only what needs judgment. If a step can be done the same way
every time, it belongs in `poise.py`.

- Discovery: do not add questions that slow down the obvious cases.
- Remediation text: any gain in specificity is welcome. It is what the agent
  reads when a rule fires.
- The version lives in `SKILL.md`'s frontmatter and is read from there by
  `poise.py`. Keep `.claude-plugin/plugin.json` at the same number (a test
  checks this).

## Testing

Run with Node.js 22.19+ and Python 3.10+:

```bash
npm ci --ignore-scripts
make test
```

Every test generates a real harness with `poise.py` and drives it the way an
agent would:

- **Generator** — detect, init, doctor, upgrade; merging into existing agent
  settings; adopting a pre-`poise.json` harness.
- **Boundary and style linters** — Python, TypeScript/JavaScript, Go and Rust
  sources in a throwaway repo.
- **Plan gate** — edit-time and commit-time, against a real git repo.
- **Claude Code and Codex** — the hook shims run under Bash with the JSON each
  agent sends on stdin; tests assert the exit code and the stream the model
  reads.
- **OpenCode and Pi** — the TypeScript adapters are typechecked against the
  pinned agent APIs (`@opencode-ai/plugin` 1.19.4, Pi 0.99.2) and their hooks
  are invoked with typed inputs. Pi also loads through its real extension
  loader and mutation queue.
- **Dashboard** — the server in front of a generated repo: access, answers,
  settings, a plan review, and the page's Markdown reader. How it looks is
  checked by hand, in light, dark and at phone width.
- **Installers** — `make install` and `install.sh`, in temporary directories.
- **slop-guard** — the real rule packs, copied in by slop-guard's own installer
  and run through a generated harness. Skipped unless `SLOP_GUARD_DIR` points
  at a clone of [gcuder/slop-guard](https://github.com/gcuder/slop-guard); CI
  runs it in a job of its own, on Python 3.12, which the Python pack needs.

The suite needs no model credentials and does not touch personal installs. It
does not start a live agent session; do that by hand when you change how a
hook reports back.

The pinned upstream Pi 0.99.2 test dependency currently shrinkwraps
`brace-expansion` 5.0.9, which `npm audit` flags for denial-of-service issues.
This is a dev-only upstream dependency, not shipped in generated harnesses;
use trusted fixture inputs and update the pin when upstream fixes it. Do not
hide the finding by changing only the lockfile: upstream's shrinkwrap can
still install the old version.

Before submitting a PR:

1. `make test`.
2. `make sync` (restart Codex, `/reload` in Pi), then generate a harness in a
   real repo in your target language.
3. `python3 poise/scripts/poise.py doctor --repo <that repo>` reports nothing.
4. Break a rule on purpose: the fix instruction must reach the agent in the
   same turn, and `AGENTS.md` must be under 100 lines.
5. Run `upgrade` twice: the second run must change nothing.

## License

All contributions are licensed under Apache 2.0.
