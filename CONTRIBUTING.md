# Contributing

## How poise is built

```
poise/
├── SKILL.md                 the protocol the agent follows (discovery, judgment, handoff)
├── scripts/poise.py         the generator: detect, init, upgrade, doctor
├── scripts/migrate_okf.py   one-time docs migration for pre-1.1 harnesses
└── templates/
    ├── core/                files every repo gets (scripts, docs, Makefile, lefthook)
    ├── slop_guard/          slop-guard's rules: python/ (an `ast` checker) and oxlint/ (an Oxlint plugin)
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

## slop-guard

The rules live in `templates/slop_guard/` and are copied into a repository only
while a language in `slop_guard` of its `poise.json` names a group. Groups, rules
left out and limits are set per language (`python`, `typescript`).

- `python/slop_guard/` is a package on the standard library alone. One rule per
  module in `rules/<group>/`, each declaring its `group`. `runner.py` runs the
  Python rules in-process and the Oxlint plugin through the project's oxlint;
  `scripts/check_slop.py` and `poise.py slop` are thin callers of it. It has
  to run on Python 3.10, like every generated script.
- `oxlint/` is the plugin for TypeScript and JavaScript: `index.ts` (group
  `evidence`), `smells/index.ts` and `effect/index.ts`. Use Oxlint's ESTree
  API; add no other parser.
- The smell rules carry the same names in both languages. A change to one
  needs the matching change in the other.
- Two rules never report the same code. Where a new rule overlaps an old one,
  narrow the old one and say in both descriptions which owns the case.
- A message says what the code fails to prove, then what to do instead, as two
  sentences: `check_slop.py` prints the second as the `REMEDIATION`. No
  message suggests switching the rule off.
- Rule tests live in `tests/slop_guard/`, mirroring the templates, and run
  with `make test`. A new or changed rule needs one.
- The dashboard's settings show every language, group and rule from a copy of
  the catalogue. After adding, renaming or re-describing a rule or a group,
  regenerate it (a test fails until you do):
  `python3 poise/scripts/poise.py slop --catalog`, as the `export default` of
  `dashboard/poise_dashboard/static/slop-rules.js`.
- Another language is a new entry in `LANGUAGES` of `runner.py` with its
  groups, a checker the runner can call, and its rules in the catalogue.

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
- `package.json`, `install.sh` (`RELEASE`) and the curl line in the README
  carry that number too (a test checks this).

## Releasing

The install line, `npx poise-harness@latest`, runs `install.sh` from the npm
package `poise-harness`, which holds `poise/`, `dashboard/poise_dashboard/`
and `install.sh` (`files` in `package.json`; a test installs from the packed
files). People get a new version once it is on npm:

1. Set the version in the places above and merge to `main`.
2. Publish a GitHub release whose tag is that number, such as `2.3.0`.
   `.github/workflows/publish.yml` then publishes the package to npm. It
   refuses a tag that differs from the version, and does nothing when that
   version is already on npm.

The workflow signs in to npm as a trusted publisher, with no token: the
package's settings on npmjs.com name this repository and `publish.yml`.

Every way to install brings both parts, the skill and the `poise` command
with the dashboard:

- The npx line and `install.sh` copy both.
- The Claude Code plugin is this whole repository, so `hooks/hooks.json`
  installs the command from it when a session starts (`install.sh --command
  --if-newer`). Nothing at the root may be called `bin/`: Claude Code puts
  such a folder on its PATH, and some of its apps refuse the plugin. The npm
  launcher is therefore in `npm/`.
- skills.sh copies `poise/` alone. `poise.py init` and `upgrade` then end with
  the line that installs the command (`command_line()`), and `SKILL.md` tells
  the agent to run it.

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
- **Installers** — `make install`, `install.sh` and the packed npm package, in
  temporary directories.
- **slop-guard** — every rule against accepted and rejected snippets (Python
  with `unittest`, the Oxlint plugin with Oxlint's own rule tester), then the
  rules through a generated harness: after an edit, in a full run, in both
  languages, with and without oxlint in the project.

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
