import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath, access, readdir, chmod } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { repo, skill, poiseCli, generate, baseConfig, slopGuardPack } from './fixtures.mjs';

// The generator script: detect → init → doctor → upgrade. No agent, no model.
const ALL = ['claude-code', 'codex', 'opencode', 'pi'];
const VERSION = (await readFile(join(skill, 'SKILL.md'), 'utf8')).match(/^version: "(.+)"$/m)[1];

async function workspace(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'poise gen ')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = async (path, content) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  const read = (path) => readFile(join(root, path), 'utf8');
  const json = async (path) => JSON.parse(await read(path));
  const walk = async (dir = root, out = []) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path, out);
      else out.push(path.slice(root.length + 1));
    }
    return out;
  };
  return { root, put, read, json, walk, cli: (...args) => poiseCli(root, ...args) };
}

test('detect proposes a config from what the repo has, and leaves the judgment to the agent', async (t) => {
  const w = await workspace(t);
  await w.put('package.json', '{"devDependencies": {"prettier": "3", "eslint": "9"}}');
  await w.put('tsconfig.json', '{}');
  await w.put('src/db/index.ts', 'export {};\n');
  await w.put('src/api/index.ts', 'export {};\n');
  await mkdir(join(w.root, '.codex'));
  const detected = w.cli('detect');
  assert.equal(detected.status, 0, detected.stderr);
  const config = JSON.parse(detected.stdout);
  assert.equal(config.language, 'typescript');
  assert.equal(config.poise_version, VERSION);
  assert.deepEqual(config.agents, ['codex']);
  assert.deepEqual(config.style.source_extensions, ['.ts', '.tsx']);
  assert.deepEqual(config.checks.map((c) => [c.command, ...c.args]), [['npx', 'prettier', '--write', '{file}'], ['npx', 'eslint', '{file}']]);
  assert.equal(config.commands.typecheck, 'npx tsc --noEmit');
  assert.deepEqual([config.commands.lint, config.commands.format], ['npx eslint .', 'npx prettier --write .']);
  // Layers and package rules are inference: empty, with the candidates listed.
  assert.deepEqual([config.layers, config.restricted_packages], [[], []]);
  assert.match(detected.stderr, /Source directories \(candidates for `layers`, most basic first\): src\/api, src\/db/);
  await assert.rejects(access(join(w.root, 'poise.json')));
  assert.equal(w.cli('detect', '--write').status, 0);
  assert.equal((await w.json('poise.json')).language, 'typescript');
  assert.notEqual(w.cli('detect', '--write').status, 0);
});

test('detect proposes no lint or format command for a tool the repo does not have', async (t) => {
  const w = await workspace(t);
  await w.put('package.json', '{"scripts": {"test": "node --test"}}');
  const config = JSON.parse(w.cli('detect').stdout);
  assert.deepEqual([config.language, config.checks, config.vendored], ['javascript', [], []]);
  assert.deepEqual(config.commands, { run: '', test: 'npm test', lint: '', typecheck: '', format: '', deploy: '' });
});

async function copyPack(w, kind, to) {
  for (const [name, text] of Object.entries(slopGuardPack[kind])) await w.put(`${to}/${name}`, text);
}

test('a vendored slop-guard pack is run as a check, and its own files are not the project\'s source', async (t) => {
  const w = await workspace(t);
  await w.put('pyproject.toml', '[project]\nname = "shop"\n');
  await w.put('app/db/models.py', 'x = 1\n');
  await copyPack(w, 'python', 'tools/slop_guard');
  await copyPack(w, 'oxlint', 'tools/oxlint/slop-guard');
  await copyPack(w, 'python', 'lint/guard'); // the installer's --target
  await copyPack(w, 'python', '.claude/skills/install-slop-guard/assets/python'); // the skill's own copy is no install
  const detected = w.cli('detect');
  const config = JSON.parse(detected.stdout);
  assert.deepEqual(config.checks.map((c) => [c.extensions[0], c.command, ...c.args]).slice(-3),
    [['.py', 'python3', '-m', 'lint.guard', '{file}'], ['.ts', 'npx', 'oxlint', '{file}'], ['.py', 'python3', '-m', 'tools.slop_guard', '{file}']]);
  assert.deepEqual(config.vendored, ['lint/guard', 'tools/oxlint/slop-guard', 'tools/slop_guard']);
  assert.match(detected.stderr, /candidates for `layers`, most basic first\): app\/db\n/);
  assert.match(detected.stderr, /slop-guard found in tools\/slop_guard: `checks` runs it on every edited file/);
});

test('doctor and upgrade say when a vendored slop-guard pack is not run, not loaded or not listed', async (t) => {
  const w = await workspace(t);
  await generate(w.root);
  const slop = () => w.cli('doctor').stdout.split('\n').filter((line) => line.includes('slop-guard'));
  assert.deepEqual(slop(), []);
  await copyPack(w, 'python', 'tools/slop_guard');
  await copyPack(w, 'oxlint', 'tools/oxlint/slop-guard');
  const missing = slop().join('\n');
  assert.match(missing, /vendored in tools\/slop_guard but nothing in `checks` runs it: add \{"extensions": \["\.py"\], "command": "python3", "args": \["-m", "tools\.slop_guard", "\{file\}"\]\} to poise\.json/);
  assert.match(missing, /vendored in tools\/slop_guard but `vendored` does not list it, so its files are checked and counted by the plan gate/);
  assert.match(missing, /vendored in tools\/oxlint\/slop-guard but no Oxlint config loads it, so its rules do not run: add it under `jsPlugins` in \.oxlintrc\.json/);
  assert.match(w.cli('upgrade').stdout, /NOTE: slop-guard is vendored in tools\/slop_guard but nothing in `checks` runs it/);

  await w.put('.oxlintrc.json', '{"jsPlugins": [{"name": "slop-guard", "specifier": "./tools/oxlint/slop-guard/index.ts"}]}');
  const config = await w.json('poise.json');
  config.vendored = ['tools'];
  config.checks = [{ extensions: ['.py'], command: 'python3', args: ['-m', 'tools.slop_guard', '{file}'] },
    { extensions: ['.ts'], command: 'npx', args: ['oxlint', '{file}'] }];
  await w.put('poise.json', JSON.stringify(config));
  const python = spawnSync('python3', ['-c', 'import sys; raise SystemExit(sys.version_info < (3, 12))']).status === 0;
  assert.equal(slop().length, python ? 0 : 1);
  assert.doesNotMatch(w.cli('upgrade').stdout, /slop-guard/);

  // The pack is written for Python 3.12: an older interpreter in the entry is named, with the way out.
  await w.put('bin/python3.9', '#!/bin/sh\necho 9\n');
  await chmod(join(w.root, 'bin/python3.9'), 0o755);
  config.checks[0].command = 'bin/python3.9';
  await w.put('poise.json', JSON.stringify(config));
  assert.match(slop().join('\n'), /^- slop-guard is written for Python 3\.12 or newer, and `bin\/python3\.9` is 3\.9: it can fail where it should report a finding\. Put a newer interpreter in that `checks` entry, such as \.venv\/bin\/python$/);

  // `python3 -m` cannot reach a pack below a folder that is no plain name.
  await copyPack(w, 'python', 'dev-tools/slop_guard');
  assert.match(slop().join('\n'), /vendored in dev-tools\/slop_guard but cannot be run from there: .* Move it, for example to tools\/slop_guard/);
  assert.equal(JSON.parse(w.cli('detect').stdout).vendored.includes('dev-tools/slop_guard'), true);

  config.vendored = ['../elsewhere'];
  await w.put('poise.json', JSON.stringify(config));
  assert.match(w.cli('doctor').stdout, /poise\.json: vendored: must be a list of directories inside the repo/);
});

test('init renders every mechanical file and names exactly what is left to fill in', async (t) => {
  const w = await workspace(t);
  const result = await generate(w.root, { agents: ALL, commands: { ...baseConfig.commands, test: 'pytest -q', lint: 'ruff check .', typecheck: 'mypy .' } });
  // Managed files are complete: no placeholder survives in scripts or adapters.
  const files = await w.walk();
  for (const path of files.filter((p) => /^(scripts|tests|\.claude|\.codex|\.opencode|\.pi)\//.test(p) || ['poise.mk', 'Makefile', 'lefthook.yml', 'AGENTS.md', 'WORKFLOW.md'].includes(p))) {
    assert.doesNotMatch(await w.read(path), /\{\{[A-Z_]+\}\}/, path);
  }
  for (const path of ['scripts/check_architecture.py', 'scripts/post_edit.py', 'scripts/guard_command.py', '.claude/settings.json', '.codex/config.toml',
    '.opencode/plugins/harness.ts', '.pi/extensions/harness.ts', 'CLAUDE.md', 'docs/exec-plans/active/.gitkeep', 'docs/index.md']) {
    assert.ok(files.includes(path), path);
  }
  assert.ok(!files.includes('scripts/migrate_okf.py'));
  // The rules in AGENTS.md come from poise.json, and the file stays short.
  const agents = await w.read('AGENTS.md');
  assert.match(agents, /```\ndb → services → api\n```/);
  assert.match(agents, /- No `google\.cloud\.storage` imports outside `db\/`\. Call app\/db\/blobs\.py instead\./);
  assert.match(agents, /- No `forbidden_sdk` anywhere in this repo\. Use the approved SDK/);
  assert.match(agents, /- No bare `print\(\)`\. use structured logging\./);
  assert.match(agents, /pytest -q +# test/);
  assert.ok(agents.split('\n').length <= 100, `AGENTS.md is ${agents.split('\n').length} lines`);
  assert.match(await w.read('Makefile'), /^lint:\n\truff check \.\n\tmypy \.\n/m);
  assert.match(await w.read('lefthook.yml'), /glob: "\*\.\{py,ts,tsx,go,rs,java\}"\n      run: python3 scripts\/post_edit\.py \{staged_files\}/);
  assert.match(await w.read('lefthook.yml'), /    typecheck:\n      run: mypy \.\n/);
  // What needs judgment is listed, not invented.
  assert.match(result.stdout, /Left for you to fill in[\s\S]*docs\/architecture\.md: .*MODULE_RESPONSIBILITY_TABLE/);
  assert.doesNotMatch(result.stdout, /AGENTS\.md:/);
  // The version is recorded, and the generated repo's own checks pass.
  assert.equal((await w.json('poise.json')).poise_version, VERSION);
  assert.equal((await w.json('scripts/.poise-manifest.json')).poise_version, VERSION);
  const make = spawnSync('make', ['check-docs'], { cwd: w.root, encoding: 'utf8' });
  assert.equal(make.status, 0, make.stdout + make.stderr);
  const toml = spawnSync('python3', ['-c', 'import sys\ntry:\n    import tomllib as t\nexcept ImportError:\n    import pip._vendor.tomli as t\nd = t.loads(open(sys.argv[1]).read())\nprint(sorted(d["hooks"]), len(d["hooks"]["PreToolUse"]))', join(w.root, '.codex/config.toml')], { encoding: 'utf8' });
  assert.equal(toml.stdout.trim(), "['PostToolUse', 'PreToolUse', 'SessionStart', 'Stop', 'UserPromptSubmit'] 2", toml.stderr);
});

test('doctor says what is unfilled, and passes once the agent has filled it', async (t) => {
  const w = await workspace(t);
  await generate(w.root, { agents: ['claude-code'] });
  const before = w.cli('doctor');
  assert.equal(before.status, 1);
  assert.match(before.stdout, /docs\/conventions\.md: .*SECRETS_CONVENTIONS/);
  for (const path of (await w.walk()).filter((p) => p.endsWith('.md'))) {
    await w.put(path, (await w.read(path)).replace(/\{\{[A-Z_]+\}\}/g, 'filled'));
  }
  const after = w.cli('doctor');
  assert.doesNotMatch(after.stdout, /Left for you to fill in|missing or out of date|poise\.json:/);
  // A bad config is explained before anything is written.
  await w.put('poise.json', JSON.stringify({ ...baseConfig, agents: ['cursor'], restricted_packages: [{ package: 'x', allowed_layers: ['nope'], remediation: 'r' }] }));
  const bad = w.cli('init');
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /agents: unknown \['cursor'\]/);
  assert.match(bad.stdout, /restricted_packages: x names a layer that is not in `layers`/);
});

test('upgrade is repeatable: same input, no changes; hand edits are kept; your files are never touched', async (t) => {
  const w = await workspace(t);
  await generate(w.root, { agents: ALL });
  await w.put('AGENTS.md', '# Mine now\n');
  const snapshot = async () => Object.fromEntries(await Promise.all((await w.walk()).map(async (p) => [p, await w.read(p)])));
  const before = await snapshot();
  const again = w.cli('upgrade');
  assert.equal(again.status, 0, again.stderr);
  assert.doesNotMatch(again.stdout, /^wrote/m);
  assert.deepEqual(await snapshot(), before);

  // A managed file that went missing or stale is restored; a hand-edited one is reported, not overwritten.
  await rm(join(w.root, 'scripts/gc_static.py'));
  await w.put('scripts/check_style.py', (await w.read('scripts/check_style.py')) + '\n# local tweak\n');
  const dry = w.cli('upgrade', '--dry-run');
  assert.match(dry.stdout, /would write \(1\):\n  scripts\/gc_static\.py/);
  await assert.rejects(access(join(w.root, 'scripts/gc_static.py')));
  const fixed = w.cli('upgrade');
  assert.match(fixed.stdout, /wrote \(1\):\n  scripts\/gc_static\.py/);
  assert.match(fixed.stdout, /edited by hand, left alone \(--force replaces\) \(1\):\n  scripts\/check_style\.py/);
  assert.match(await w.read('scripts/check_style.py'), /# local tweak/);
  assert.match(w.cli('doctor').stdout, /edited by hand \(upgrade will leave it alone\): scripts\/check_style\.py/);
  assert.equal(w.cli('upgrade', '--force').status, 0);
  assert.doesNotMatch(await w.read('scripts/check_style.py'), /# local tweak/);
  assert.equal(await w.read('AGENTS.md'), '# Mine now\n');
});

test('existing agent settings, hooks, Makefile and config are merged into, not replaced', async (t) => {
  const w = await workspace(t);
  await w.put('.claude/settings.json', JSON.stringify({
    permissions: { allow: ['Bash(npm test)'] },
    hooks: {
      PreToolUse: [
        { matcher: 'Bash', hooks: [{ type: 'command', command: 'bash "$CLAUDE_PROJECT_DIR/.claude/hooks/pre_bash.sh"' }] },
        { matcher: 'Bash', hooks: [{ type: 'command', command: './my-own-audit.sh' }] },
      ],
      Notification: [{ hooks: [{ type: 'command', command: 'say done' }] }],
    },
  }));
  await w.put('.codex/config.toml', 'model = "gpt-5"\n\n[[hooks.UserPromptSubmit]]\ncommand = ".codex/hooks/user_prompt_submit.sh"\n\n[[hooks.Stop]]\n\n[[hooks.Stop.hooks]]\ntype = "command"\ncommand = "./my-stop.sh"\n\n[features]\nweb_search = true\n');
  await w.put('.opencode/opencode.json', JSON.stringify({ model: 'x/y', instructions: ['CONTRIBUTING.md'], permissions: { bash: 'ask' } }));
  await w.put('Makefile', 'build:\n\tgo build ./...\n');
  await w.put('.gitignore', 'node_modules\n');
  const result = await generate(w.root, { agents: ['claude-code', 'codex', 'opencode'] });

  const settings = await w.json('.claude/settings.json');
  assert.deepEqual(settings.permissions, { allow: ['Bash(npm test)'] });
  assert.deepEqual(settings.hooks.Notification, [{ hooks: [{ type: 'command', command: 'say done' }] }]);
  const pre = settings.hooks.PreToolUse.flatMap((group) => group.hooks.map((hook) => hook.command));
  assert.deepEqual(pre, ['./my-own-audit.sh', 'bash "$CLAUDE_PROJECT_DIR/.claude/hooks/pre_bash.sh"', 'bash "$CLAUDE_PROJECT_DIR/.claude/hooks/pre_write_plan_gate.sh"']);

  const codex = await w.read('.codex/config.toml');
  assert.match(codex, /^model = "gpt-5"\n/);
  assert.match(codex, /\[\[hooks\.Stop\.hooks\]\]\ntype = "command"\ncommand = "\.\/my-stop\.sh"\n\n\[features\]\nweb_search = true\n\n# >>> poise hooks >>>/);
  assert.doesNotMatch(codex, /command = "\.codex\/hooks\/user_prompt_submit\.sh"/);
  assert.equal(codex.match(/# >>> poise hooks >>>/g).length, 1);

  const opencode = await w.json('.opencode/opencode.json');
  assert.deepEqual([opencode.model, opencode.instructions], ['x/y', ['CONTRIBUTING.md', 'AGENTS.md']]);
  assert.match(result.stdout, /NOTE: \.opencode\/opencode\.json has a `permissions` block\. OpenCode 1\.x refuses to start/);

  assert.match(await w.read('Makefile'), /^build:\n\tgo build \.\/\.\.\.\n\n# Harness targets.*\ninclude poise\.mk\n$/s);
  assert.equal(await w.read('.gitignore'), 'node_modules\ndocs/.gc-report-*.md\n');
  assert.equal(spawnSync('make', ['-n', 'check'], { cwd: w.root }).status, 0);

  // Running it again changes nothing.
  const codexBefore = codex;
  assert.equal(w.cli('upgrade').status, 0);
  assert.equal(await w.read('.codex/config.toml'), codexBefore);
  assert.deepEqual(await w.json('.claude/settings.json'), settings);
});

test('a harness from before poise.json is adopted: its rules are read out of the old linters', async (t) => {
  const w = await workspace(t);
  await w.put('pyproject.toml', '[project]\nname = "legacy"\n');
  await w.put('AGENTS.md', '# Legacy\n\n## Non-negotiable rules\n- be careful\n');
  await w.put('docs/exec-plans/active/.gitkeep', '');
  await w.put('scripts/check_architecture.py', [
    'import ast, sys',
    'LAYERS: list[str] = [',
    '    "schemas", "db", "api",',
    ']',
    'CROSS_CUTTING: set[str] = {',
    '    "core",',
    '}',
    'CROSS_CUTTING = set(CROSS_CUTTING)',
    'FORBIDDEN_PACKAGES: dict[str, str] = {',
    '    "onnxruntime": "Use the sidecar. See docs/decisions/001.",',
    '}',
    'RESTRICTED_PACKAGES: dict[str, dict] = {',
    '    "sqlalchemy": {"allowed_layers": {"db"}, "remediation": ("Query through db/. " "See docs/conventions.md#db.")},',
    '}',
    'sys.exit(0)',
  ].join('\n') + '\n');
  await w.put('scripts/check_style.py', 'MAX_FILE_LINES: int = 250\nBANNED_LOGGING_CALLS: list[tuple[str, str]] = [\n    (r"\\bprint\\s*\\(", "print()"),\n]\nLOGGER_HINT: str = "use structlog"\nNAMING_RULES: list[dict] = []\nSOURCE_EXTENSIONS: set[str] = {".py"}\n');
  await w.put('scripts/migrate_okf.py', '# from poise 1.x\n');
  await w.put('.pi/hooks/archive_plans.py', '# from poise 1.0\n');
  await w.put('.pi/extensions/harness.ts', '// old\n');
  await w.put('Makefile', 'check-arch:\n\tpython scripts/check_architecture.py\n');

  const dry = w.cli('upgrade', '--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Rules were read from the old linters:\n  layers: schemas → db → api; 1 restricted, 1 forbidden package\(s\)/);
  await assert.rejects(access(join(w.root, 'poise.json')));

  const done = w.cli('upgrade');
  assert.equal(done.status, 0, done.stdout + done.stderr);
  const config = await w.json('poise.json');
  assert.deepEqual(config.layers, ['schemas', 'db', 'api']);
  assert.deepEqual(config.cross_cutting, ['core']);
  assert.deepEqual(config.restricted_packages, [{ package: 'sqlalchemy', allowed_layers: ['db'], remediation: 'Query through db/. See docs/conventions.md#db.' }]);
  assert.deepEqual(config.forbidden_packages, [{ package: 'onnxruntime', remediation: 'Use the sidecar. See docs/decisions/001.' }]);
  assert.deepEqual([config.style.max_file_lines, config.style.logger_hint, config.agents, config.poise_version], [250, 'use structlog', ['pi'], VERSION]);
  assert.match(done.stdout, /removed \(2\):\n  scripts\/migrate_okf\.py\n  \.pi\/hooks\/archive_plans\.py/);
  assert.match(done.stdout, /NOTE: Makefile defines its own harness targets/);
  assert.equal(await w.read('AGENTS.md'), '# Legacy\n\n## Non-negotiable rules\n- be careful\n');
  assert.doesNotMatch(await w.read('.pi/extensions/harness.ts'), /^\/\/ old/);
  // The new linter enforces the adopted rules.
  await w.put('app/api/models.py', 'import sqlalchemy\nimport onnxruntime\n');
  const check = spawnSync('python3', ['scripts/check_architecture.py'], { cwd: w.root, encoding: 'utf8' });
  assert.match(check.stdout, /'sqlalchemy' used in layer 'api', only allowed in: \['db'\]\n  REMEDIATION: Query through db\//);
  assert.match(check.stdout, /Forbidden import: 'onnxruntime'/);
});

test('plain docs: with frontmatter off, generated docs carry none and the checks agree', async (t) => {
  const w = await workspace(t);
  await generate(w.root, { docs: { frontmatter: false } });
  assert.match(await w.read('docs/architecture.md'), /^# Architecture\n/);
  assert.match(await w.read('docs/quality.md'), /^# Quality\n/);
  const check = spawnSync('python3', ['scripts/check_okf.py', '--fail-on-any'], { cwd: w.root, encoding: 'utf8' });
  assert.equal(check.status, 0, check.stdout);
});

test('a non-Python repo gets no pytest files, and its make targets do not call pytest', async (t) => {
  const w = await workspace(t);
  await generate(w.root, { language: 'go', style: { ...baseConfig.style, source_extensions: ['.go'] } });
  await assert.rejects(access(join(w.root, 'tests/test_architecture.py')));
  assert.doesNotMatch(await w.read('poise.mk'), /pytest/);
  assert.match(await w.read('lefthook.yml'), /glob: "\*\.go"/);
});

test('the skill, the plugin manifest and the generator agree on one version', async () => {
  const plugin = JSON.parse(await readFile(join(repo, '.claude-plugin/plugin.json'), 'utf8'));
  assert.equal(plugin.version, VERSION);
  assert.deepEqual(plugin.skills, ['./poise']);
  const market = JSON.parse(await readFile(join(repo, '.claude-plugin/marketplace.json'), 'utf8'));
  assert.deepEqual(market.plugins.map((p) => [p.name, p.source]), [['poise', './']]);
  // Every template the generator may copy is reachable from the skill directory alone.
  await access(join(skill, 'scripts/poise.py'));
  await access(join(skill, 'scripts/migrate_okf.py'));
});
