# Contributing

## Adding a new agent adapter

The core harness is agent-agnostic. Adding a new agent means adding one
directory — the core doesn't change.

```
templates/agents/<agent-name>/
├── ADAPTER.md          # required — describes what this adapter provides
└── ...                 # agent-specific config files
```

### ADAPTER.md format

```markdown
# <Agent Name> Adapter

## What this provides
- list of files generated and what each does

## What it requires
- agent CLI / dependencies the user needs installed

## Entry file
Which file the agent reads first (AGENTS.md, CLAUDE.md, etc.)

## Hook mechanism
How post-write enforcement is wired up for this agent

## Known limitations
Anything the adapter can't yet do
```

### Guidelines

- **Hooks must output remediation messages** that can be read by the agent.
  A hook that silently fails or prints a generic error is not useful.
- **Commands are optional** but preferred where the agent supports them.
  They allow garbage collection (`/sync-docs`) and plan creation (`/plan`)
  to be triggered from within the agent session.
- **Don't modify core templates** to support a specific agent. If a core
  template needs to be agent-aware, it's a sign the feature belongs in
  the adapter layer.

## Improving the generator (SKILL.md)

The SKILL.md is the generator logic. Changes to it affect all agents.

- Phase 1 (Discovery) changes: be careful not to add questions that slow
  down generation for obvious cases. Most repos have a clear layer model.
- Phase 2 (Generation) changes: test with at least two different language
  stacks before submitting.
- Remediation messages: any improvement to specificity is welcome. The
  quality of the linter output directly affects agent self-correction rate.

## Testing

The generator protocol is a prompt; the scripts it installs, the scaffold and
the installer have automated regression tests. Run them with Node.js 22.19+
and Python 3.10+:

```bash
make test
```

The suite renders the script templates into throwaway git repositories and
runs the real Python scripts there (plan gate, linters, OKF, archival, gc),
runs `scaffold.py` against empty and existing repositories, and exercises
installation in isolated temporary directories. It has no dependencies, needs
no model credentials and does not modify personal installs. Pi's side of the
harness is tested in Pi's own repository.

Before submitting a PR:

1. Run `make sync` (restart Codex / run `/reload` in Pi) so your edits are picked up by the agent you're testing with.
2. Run the generator on a real repo in your target language.
3. Run `make check-arch` on the output.
4. Verify the AGENTS.md is under 100 lines.
5. Verify every violation in `check-arch` output has a REMEDIATION line.
6. For Pi, trust the generated project and check with `/poise` that the
   checks and guards of `.pi/poise.json` were read, then verify the
   third-source-file block, lint feedback in the tool result, `/poise plan`
   and `/poise sync`. Never claim non-Python architecture coverage from the
   Python-only core checker.
7. A script that is the same in every repository goes into `scaffold.py`'s
   lists, with only `{{REPO_NAME}}` to fill; a template that needs more
   placeholders is the agent's to write and stays out of them.

## License

All contributions are licensed under Apache 2.0.
