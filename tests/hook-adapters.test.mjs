import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm, realpath, access } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { repo, render, generate, configure } from './fixtures.mjs';

// Claude Code, Codex and OpenCode adapters, rendered and driven with the input
// each agent really sends. No model, no credentials.
const agents = join(repo, 'poise/templates/agents');
async function workspace(t) {
  // Space and apostrophe in the path: hooks must quote what they pass on.
  const root = await realpath(await mkdtemp(join(tmpdir(), "poise hooks '")));
  const elsewhere = await realpath(await mkdtemp(join(tmpdir(), 'poise-cwd-')));
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'poise-state-')));
  t.after(() => Promise.all([root, elsewhere, temp].map((dir) => rm(dir, { recursive: true, force: true }))));
  const put = async (path, content) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  await generate(root, { agents: ['claude-code', 'codex'] });
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'dev@example.com');
  git('config', 'user.name', 'Dev');
  // Hooks run from an unrelated directory: only CLAUDE_PROJECT_DIR (Claude
  // Code) or the script's own location (Codex) may locate the repo.
  const hook = (path, payload = {}, env = {}) => spawnSync('bash', [join(root, path)], {
    cwd: elsewhere, encoding: 'utf8', input: JSON.stringify(payload),
    env: { ...process.env, CLAUDE_PROJECT_DIR: root, TMPDIR: temp, HOME: temp, ...env },
  });
  // Codex runs hooks in the session's directory and sets no project variable.
  const codex = (name, payload = {}, env = {}) => spawnSync('bash', [join(root, '.codex/hooks', name)], {
    cwd: root, encoding: 'utf8', input: JSON.stringify({ cwd: root, ...payload }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: '', TMPDIR: temp, HOME: temp, ...env },
  });
  return { root, put, git, hook, codex, temp };
}

test('Claude Code: every registered hook exists and is located through CLAUDE_PROJECT_DIR', async () => {
  const settings = JSON.parse(await render(join(agents, 'claude-code/.claude/settings.json.tmpl')));
  // Adapters hold no project settings: rules live in poise.json, logic in scripts/.
  for (const name of ['post_write.sh.tmpl', 'pre_bash.sh.tmpl']) {
    assert.deepEqual((await readFile(join(agents, 'claude-code/.claude/hooks', name), 'utf8')).match(/\{\{[A-Z_]+\}\}/g), ['{{REPO_NAME}}'], name);
  }
  const commands = Object.values(settings.hooks).flat().flatMap((group) => group.hooks.map((h) => h.command));
  assert.equal(commands.length, 8);
  for (const command of commands) {
    const match = command.match(/^bash "\$CLAUDE_PROJECT_DIR\/(\.claude\/hooks\/[a-z_]+\.sh)"$/);
    assert.ok(match, command);
    await access(join(agents, 'claude-code', `${match[1]}.tmpl`));
  }
  // Claude Code sets no CLAUDE_TOOL_INPUT_* variables; the input is stdin JSON.
  for (const name of await readdir(join(agents, 'claude-code/.claude/hooks'))) {
    assert.doesNotMatch(await readFile(join(agents, 'claude-code/.claude/hooks', name), 'utf8'), /CLAUDE_TOOL_INPUT/, name);
  }
});

test('Claude Code: post-write findings reach the model on stderr with exit 2', async (t) => {
  const w = await workspace(t);
  await w.put('app/db/models.py', 'from app.api import routes\nprint("debug")\n');
  const bad = w.hook('.claude/hooks/post_write.sh', { tool_name: 'Write', tool_input: { file_path: join(w.root, 'app/db/models.py') } });
  assert.equal(bad.status, 2, bad.stderr);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /^POISE POST-WRITE CHECKS — app\/db\/models\.py\n/);
  assert.match(bad.stderr, /BOUNDARY VIOLATION app\/db\/models\.py:1\n  'db\/' imports from 'api\/', a later layer\./);
  assert.match(bad.stderr, /Banned logging call: print\(\)\n  REMEDIATION: use structured logging\./);

  await w.put('app/api/routes.py', 'from app.db import models\n');
  const clean = w.hook('.claude/hooks/post_write.sh', { tool_input: { file_path: join(w.root, 'app/api/routes.py') } });
  assert.deepEqual([clean.status, clean.stdout, clean.stderr], [0, '', '']);

  const off = w.hook('.claude/hooks/post_write.sh', { tool_input: { file_path: join(w.root, 'app/db/models.py') } }, { POISE_CHECKS: '0' });
  assert.deepEqual([off.status, off.stderr], [0, '']);
  assert.equal(w.hook('.claude/hooks/post_write.sh', { tool_input: {} }).status, 0);
  assert.equal(w.hook('.claude/hooks/post_write.sh', { tool_input: { file_path: join(w.root, 'gone.py') } }).status, 0);
});

test('Claude Code: bash guard blocks slips, lets ordinary work through, never echoes the command', async (t) => {
  const w = await workspace(t);
  const bash = (command) => w.hook('.claude/hooks/pre_bash.sh', { tool_name: 'Bash', tool_input: { command } });
  for (const command of ['rm -rf /', 'rm -fr /*', 'rm -rf ~', 'rm -rf "$HOME"', 'rm -rf *', 'cd build && rm -rf .', 'sudo rm -rf / --no-preserve-root',
    'psql -c "drop database prod"', 'cat .env', 'head -3 config/.env.production', 'echo $OPENAI_API_KEY', 'printenv AWS_SECRET_ACCESS_KEY']) {
    const result = bash(command);
    assert.equal(result.status, 2, command);
    assert.match(result.stderr, /^BLOCKED: .+\nREMEDIATION: /, command);
    assert.equal(result.stdout, '');
  }
  for (const command of ['git status', 'rm -rf build/', 'rm -rf /tmp/scratch/out', 'rm -rf ./dist node_modules', 'cat .env.example',
    'cat src/environment.ts', 'echo "password reset flow done"', 'for t in a b; do echo "$t"; done', 'rm notes.txt']) {
    const result = bash(command);
    assert.deepEqual([result.status, result.stderr], [0, ''], command);
  }
  const secret = bash('echo $API_TOKEN sk-VERY-SECRET-LITERAL');
  assert.equal(secret.status, 2);
  assert.doesNotMatch(secret.stderr, /VERY-SECRET-LITERAL/);
});

test('Claude Code: the third source file without a plan is blocked; a plan reopens the gate', async (t) => {
  const w = await workspace(t);
  const edit = (path, env) => w.hook('.claude/hooks/pre_write_plan_gate.sh', { session_id: 's1', tool_input: { file_path: join(w.root, path) } }, env);
  assert.equal(edit('app/db/a.py').status, 0);
  assert.equal(edit('app/db/b.js').status, 0);
  assert.equal(edit('docs/exec-plans/active/plan.md').status, 0);
  const third = edit('app/api/c.py');
  assert.equal(third.status, 2);
  assert.match(third.stderr, /POISE PLAN GATE: .*\nCreate docs\/exec-plans\/active\/<slug>\.md FIRST/);
  assert.equal(edit('app/api/c.py', { POISE_GATE: '0' }).status, 0);
  await w.put('docs/exec-plans/active/plan.md', '# Plan\n\n- [ ] step\n');
  assert.equal(edit('app/api/c.py').status, 0);
});

test('Claude Code: an approved plan is saved from the hook input, not from ~/.claude/plans', async (t) => {
  const w = await workspace(t);
  // A newer plan from another project's session must not be picked up.
  await mkdir(join(w.temp, '.claude/plans'), { recursive: true });
  await writeFile(join(w.temp, '.claude/plans/other-project.md'), '# Someone Else\n\n## Steps\n- [ ] not ours\n');
  const plan = '# Ship the Widget API\n\n## Summary\n\nCustomers need widgets.\n\n## Steps\n- [ ] build\n';
  const result = w.hook('.claude/hooks/exit_plan_mode.sh', { tool_name: 'ExitPlanMode', tool_input: { plan }, tool_response: { plan, filePath: '/nope.md' } });
  assert.equal(result.status, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.match(out.hookSpecificOutput.additionalContext, /active plan: docs\/exec-plans\/active\/ship-the-widget-api\.md/);
  assert.match(out.hookSpecificOutput.additionalContext, /plan is missing: Approach, Decisions, Verification\./);
  assert.deepEqual((await readdir(join(w.root, 'docs/exec-plans/active'))).filter((n) => n.endsWith('.md')), ['ship-the-widget-api.md']);
  assert.match(await readFile(join(w.root, 'docs/exec-plans/active/ship-the-widget-api.md'), 'utf8'), /verified:\n  - by: human:dev@example\.com\n/);

  // Older Claude Code: only a path in the input.
  await w.put('from-path.md', '# From A Path\n\n## Steps\n- [ ] go\n');
  const byPath = w.hook('.claude/hooks/exit_plan_mode.sh', { tool_response: { filePath: join(w.root, 'from-path.md') } });
  assert.match(JSON.parse(byPath.stdout).hookSpecificOutput.additionalContext, /active\/from-a-path\.md/);
});

test('Claude Code and Codex: the docs reminder is sent once per session, in the form each agent reads', async (t) => {
  const w = await workspace(t);
  w.git('add', '-A');
  w.git('commit', '-qm', 'init', '--no-verify');
  for (const name of ['a', 'b', 'c', 'd']) await w.put(`app/services/${name}.py`, 'x = 1\n');
  w.git('add', '-A');

  const first = w.hook('.claude/hooks/stop_nudge.sh', { session_id: 'abc', stop_hook_active: false });
  assert.equal(first.status, 2, first.stderr);
  assert.equal(first.stdout, '');
  assert.match(first.stderr, /POISE_NUDGE: this session edited 4 source files/);
  assert.deepEqual([w.hook('.claude/hooks/stop_nudge.sh', { session_id: 'abc' }).status], [0]);
  assert.equal(w.hook('.claude/hooks/stop_nudge.sh', { session_id: 'new', stop_hook_active: true }).status, 0);
  assert.equal(w.hook('.claude/hooks/stop_nudge.sh', { session_id: 'off' }, { POISE_NUDGE_DOCS: '0' }).status, 0);

  // Codex rejects plain text from a Stop hook: it must be one JSON object.
  const codex = w.hook('.codex/hooks/stop_nudge.sh', { session_id: 'abc' });
  assert.equal(codex.status, 0, codex.stderr);
  const out = JSON.parse(codex.stdout);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /POISE_NUDGE: this session edited 4 source files/);
  assert.deepEqual([w.hook('.codex/hooks/stop_nudge.sh', { session_id: 'abc' }).stdout], ['']);

  await w.put('docs/quality.md', '# Quality\n');
  w.git('add', '-A');
  assert.equal(w.hook('.claude/hooks/stop_nudge.sh', { session_id: 'fresh' }).status, 0);
  assert.equal(w.hook('.codex/hooks/stop_nudge.sh', { session_id: 'fresh' }).stdout, '');
});

test('Codex: hooks use the documented event → group → handler shape and find the repo themselves', async (t) => {
  const w = await workspace(t);
  const config = await readFile(join(w.root, '.codex/config.toml'), 'utf8');
  for (const [event, script] of [['SessionStart', 'session_start'], ['UserPromptSubmit', 'user_prompt_submit'], ['Stop', 'stop_nudge']]) {
    assert.match(config, new RegExp(
      `\\[\\[hooks\\.${event}\\]\\]\\n\\n\\[\\[hooks\\.${event}\\.hooks\\]\\]\\ntype = "command"\\ncommand = 'bash "\\$\\(git rev-parse --show-toplevel\\)/\\.codex/hooks/${script}\\.sh"'`));
  }
  // Edit-time hooks: a command guard on Bash, the plan gate and the checks on apply_patch.
  for (const [event, matcher, script] of [['PreToolUse', '^Bash$', 'pre_bash'], ['PreToolUse', '^(apply_patch|Edit|Write)$', 'pre_edit'], ['PostToolUse', '^(apply_patch|Edit|Write)$', 'post_edit']]) {
    assert.ok(config.includes(`[[hooks.${event}]]\nmatcher = "${matcher}"\n\n[[hooks.${event}.hooks]]\ntype = "command"\ncommand = 'bash "$(git rev-parse --show-toplevel)/.codex/hooks/${script}.sh"'`), script);
  }
  // A handler directly under the event table is not a documented form.
  assert.doesNotMatch(config, /^\[\[hooks\.[A-Za-z]+\]\]\n(?:type|command) =/m);
  const brief = w.hook('.codex/hooks/session_start.sh', { source: 'startup' }, { CLAUDE_PROJECT_DIR: '' });
  assert.equal(brief.stderr, '');
  assert.match(brief.stdout, /^POISE HARNESS BRIEF/);
  assert.match(brief.stdout, /Non-negotiable rules:\n- Respect the layer model/);
  const nudge = w.hook('.codex/hooks/user_prompt_submit.sh', { prompt: 'Refactor the auth module across every module and migrate the session store to redis' }, { CLAUDE_PROJECT_DIR: '' });
  assert.match(nudge.stdout, /POISE: this task looks multi-step\./);
});

test('Codex: the command guard blocks a slip on Bash and leaves a patch alone', async (t) => {
  const w = await workspace(t);
  const bad = w.codex('pre_bash.sh', { tool_name: 'Bash', tool_input: { command: 'rm -rf ~' } });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /^BLOCKED: dangerous command pattern\.\nREMEDIATION: /);
  assert.equal(w.codex('pre_bash.sh', { tool_name: 'Bash', tool_input: { command: 'git status' } }).status, 0);
  // apply_patch puts the patch in the same field; SQL in a migration is not a command.
  const patch = '*** Begin Patch\n*** Add File: migrations/001.sql\n+DROP TABLE old_users;\n*** End Patch\n';
  assert.equal(w.codex('pre_bash.sh', { tool_name: 'apply_patch', tool_input: { command: patch } }).status, 0);
  assert.equal(w.codex('pre_bash.sh', { tool_input: { command: 'rm -rf ~' } }, { POISE_GUARD: '0' }).status, 0);
});

test('Codex: the plan gate reads the files from the patch headers, relative to the session directory', async (t) => {
  const w = await workspace(t);
  const patch = (...files) => '*** Begin Patch\n' + files.map((f) => `*** Update File: ${f}\n@@\n-a\n+b\n`).join('') + '*** End Patch\n';
  const edit = (files, payload = {}, env) => w.codex('pre_edit.sh', { session_id: 'cx', tool_name: 'apply_patch', tool_input: { command: patch(...files) }, ...payload }, env);
  assert.equal(edit(['app/db/a.py', 'tests/test_a.py', 'docs/notes.md']).status, 0);
  assert.equal(edit(['app/db/b.py']).status, 0);
  const third = edit(['app/api/c.py']);
  assert.equal(third.status, 2, third.stderr);
  assert.match(third.stderr, /POISE PLAN GATE: .*\nCreate docs\/exec-plans\/active\/<slug>\.md FIRST/);
  // One patch that touches three source files is stopped on its own.
  assert.equal(edit(['app/x/one.go', 'app/x/two.go', 'app/x/three.go'], { session_id: 'big' }).status, 2);
  // Paths are relative to the session's cwd, which may be a subdirectory.
  assert.equal(edit(['c.py'], { cwd: join(w.root, 'app/api') }).status, 2);
  assert.equal(edit(['app/api/c.py'], {}, { POISE_GATE: '0' }).status, 0);
  await w.put('docs/exec-plans/active/plan.md', '# Plan\n\n- [ ] step\n');
  assert.equal(edit(['app/api/c.py']).status, 0);
});

test('Codex: post-edit findings for every patched file go to stderr with exit 2', async (t) => {
  const w = await workspace(t);
  await w.put('app/db/models.py', 'from app.api import routes\n');
  await w.put('app/services/users.py', 'print("debug")\n');
  await w.put('app/api/routes.py', 'from app.db import models\n');
  const command = '*** Begin Patch\n*** Update File: app/db/models.py\n@@\n*** Add File: app/services/users.py\n+x\n*** Update File: app/api/routes.py\n@@\n*** Delete File: app/gone.py\n*** End Patch\n';
  const result = w.codex('post_edit.sh', { tool_name: 'apply_patch', tool_input: { command }, tool_response: {} });
  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /POISE POST-WRITE CHECKS — app\/db\/models\.py\n\nBOUNDARY VIOLATION app\/db\/models\.py:1/);
  assert.match(result.stderr, /POISE POST-WRITE CHECKS — app\/services\/users\.py\n\nSTYLE VIOLATION app\/services\/users\.py:1/);
  assert.doesNotMatch(result.stderr, /routes\.py|gone\.py/);
  const clean = w.codex('post_edit.sh', { tool_input: { command: '*** Begin Patch\n*** Update File: app/api/routes.py\n@@\n*** End Patch\n' } });
  assert.deepEqual([clean.status, clean.stderr], [0, '']);
  assert.equal(w.codex('post_edit.sh', { tool_input: { command } }, { POISE_CHECKS: '0' }).status, 0);
});

test('every agent runs the configured format and lint commands through the same runner', async (t) => {
  const w = await workspace(t);
  await w.put('tools/fmt.py', 'import pathlib, sys\np = pathlib.Path(sys.argv[1])\np.write_text(p.read_text() + "# formatted\\n")\n');
  await w.put('tools/lint.py', 'import pathlib, sys\nassert pathlib.Path(sys.argv[1]).read_text().endswith("# formatted\\n")\nprint("REMEDIATION: fake lint issue")\nsys.exit(1)\n');
  await configure(w.root, (c) => { c.checks = [
    { extensions: ['.py'], command: 'python3', args: ['tools/fmt.py', '{file}'] },
    { extensions: ['.py'], command: 'python3', args: ['tools/lint.py', '{file}'] },
    { extensions: ['.py'], command: 'poise-missing-tool-fixture', args: ['{file}'] },
    { extensions: ['.ts'], command: 'python3', args: ['-c', 'raise SystemExit("never runs for .py")'] },
  ]; });
  const file = join(w.root, "app/services/it's a file.py");
  await w.put("app/services/it's a file.py", 'x = 1\n');
  const claude = w.hook('.claude/hooks/post_write.sh', { tool_input: { file_path: file } });
  assert.equal(claude.status, 2);
  assert.match(claude.stderr, /python3 tools\/lint\.py \{file\} \(exit 1\):\nREMEDIATION: fake lint issue/);
  assert.match(claude.stderr, /POISE: cannot run poise-missing-tool-fixture: it is not installed\.\n  REMEDIATION: /);
  assert.doesNotMatch(claude.stderr, /never runs/);
  assert.match(await readFile(file, 'utf8'), /^x = 1\n# formatted\n$/);
  const codex = w.codex('post_edit.sh', { tool_input: { command: "*** Begin Patch\n*** Update File: app/services/it's a file.py\n@@\n*** End Patch\n" } });
  assert.match(codex.stderr, /fake lint issue/);
});

test('no check runs on a file in a vendored directory: not the configured commands, not the style limits', async (t) => {
  const w = await workspace(t);
  await w.put('tools/lint.py', 'import sys\nprint("REMEDIATION: fake lint issue")\nsys.exit(1)\n');
  await configure(w.root, (c) => {
    c.checks = [{ extensions: ['.py'], command: 'python3', args: ['tools/lint.py', '{file}'] }];
    c.vendored = ['tools/slop_guard'];
  });
  await w.put('tools/slop_guard/cli.py', 'print("a finding")\n');
  await w.put('app/services/own.py', 'print("ours")\n');
  const copied = w.hook('.claude/hooks/post_write.sh', { tool_input: { file_path: join(w.root, 'tools/slop_guard/cli.py') } });
  assert.deepEqual([copied.status, copied.stderr], [0, '']);
  const own = w.hook('.claude/hooks/post_write.sh', { tool_input: { file_path: join(w.root, 'app/services/own.py') } });
  assert.equal(own.status, 2);
  assert.match(own.stderr, /fake lint issue[\s\S]*Banned logging call: print\(\)/);
  const style = spawnSync('python3', ['scripts/check_style.py'], { cwd: w.root, encoding: 'utf8' });
  assert.match(style.stdout, /app\/services\/own\.py:1/);
  assert.doesNotMatch(style.stdout, /slop_guard/);
});

// ── OpenCode ────────────────────────────────────────────────────────────────

async function opencode(t, config = {}) {
  // Inside the repo so the type-only import resolves like in a real project.
  const root = await realpath(await mkdtemp(join(repo, ".pi-test-opencode '")));
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'poise-state-')));
  t.after(() => Promise.all([root, temp].map((dir) => rm(dir, { recursive: true, force: true }))));
  const put = async (path, content) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  await generate(root, { agents: ['opencode'], ...config });
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = temp; // plan-gate state stays out of the real temp dir
  t.after(() => { if (previous === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previous; });
  const module = await import(pathToFileURL(join(root, '.opencode/plugins/harness.ts')).href);
  const hooks = await module.PoiseHarness({});
  const system = async (sessionID) => {
    const output = { system: [] };
    await hooks['experimental.chat.system.transform']({ sessionID, model: {} }, output);
    return output.system.join('\n');
  };
  return { root, put, hooks, module, system };
}

test('OpenCode: the plugin is a named export returning top-level hooks, and the config is valid for V1 and V2', async (t) => {
  const f = await opencode(t);
  assert.deepEqual(Object.keys(f.module), ['PoiseHarness']);
  assert.deepEqual(Object.keys(f.hooks).sort(), ['chat.message', 'event', 'experimental.chat.system.transform', 'shell.env', 'tool.execute.after', 'tool.execute.before']);
  const config = JSON.parse(await readFile(join(agents, 'opencode/.opencode/opencode.json.tmpl'), 'utf8'));
  const env = { env: {} };
  await f.hooks['shell.env']({ cwd: f.root }, env);
  assert.deepEqual(env.env, { POISE_AGENT: 'opencode' });
  // `permissions` as an object is rejected by OpenCode 1.x and is not the V2 form either.
  assert.deepEqual(Object.keys(config), ['$schema', 'instructions']);
});

test('OpenCode: rules, live plan and the prompt nudge are added to the system prompt', async (t) => {
  const f = await opencode(t);
  assert.match(await f.system('s1'), /^POISE HARNESS BRIEF[\s\S]*Non-negotiable rules:\n- Respect the layer model[\s\S]*No active execution plan/);
  const parts = [{ type: 'text', text: 'Refactor the auth module across every module and migrate the session store to redis' }];
  await f.hooks['chat.message']({ sessionID: 's1' }, { message: {}, parts });
  assert.match(await f.system('s1'), /POISE: this task looks multi-step\./);
  assert.doesNotMatch(await f.system('other'), /looks multi-step/);
  await f.hooks['chat.message']({ sessionID: 's1' }, { message: {}, parts: [{ type: 'text', text: 'fix typo' }] });
  assert.doesNotMatch(await f.system('s1'), /looks multi-step/);
});

test('OpenCode: the gate blocks the third source file, including files named in a patch', async (t) => {
  const f = await opencode(t);
  const before = (tool, args, sessionID = 'gate') => f.hooks['tool.execute.before']({ tool, sessionID, callID: 'c' }, { args });
  await before('write', { filePath: join(f.root, 'app/db/a.py') });
  await before('edit', { filePath: 'app/db/b.py' });
  await before('write', { filePath: 'docs/exec-plans/notes.md' });
  await before('write', { filePath: '/etc/outside.py' });
  await assert.rejects(before('write', { filePath: 'app/api/c.py' }), /POISE PLAN GATE/);
  // The gate's message is delivered as written, with no generic "failed" line added.
  await assert.rejects(before('write', { filePath: 'app/api/c.py' }), (error) => !/Plan gate failed/.test(error.message));
  const patchText = '*** Begin Patch\n*** Update File: app/db/a.py\n@@\n*** Add File: app/api/d.py\n+x\n*** Add File: app/api/e.py\n+y\n*** End Patch\n';
  await assert.rejects(before('apply_patch', { patchText }, 'patch'), /POISE PLAN GATE/);
  await f.put('docs/exec-plans/active/plan.md', '# Plan\n\n- [ ] step\n');
  await before('write', { filePath: 'app/api/c.py' });
  await before('read', { filePath: 'app/api/zzz.py' });
});

test('OpenCode: bash guard throws for slips only and does not echo the command', async (t) => {
  const f = await opencode(t);
  const bash = (command) => f.hooks['tool.execute.before']({ tool: 'bash', sessionID: 's', callID: 'c' }, { args: { command } });
  for (const command of ['rm -rf /', 'rm -fr /*', 'rm -rf ~', 'rm -rf *', 'DROP TABLE users', 'cat .env', 'echo $OPENAI_API_KEY']) {
    await assert.rejects(bash(command), /^Error: BLOCKED: .*\nREMEDIATION: /, command);
  }
  for (const command of ['git status', 'rm -rf build/', 'rm -rf /tmp/scratch/out', 'cat .env.example', 'echo "password reset done"']) {
    assert.equal(await bash(command), undefined, command);
  }
  await assert.rejects(bash('echo $API_TOKEN sk-VERY-SECRET-LITERAL'), (error) => !/VERY-SECRET-LITERAL/.test(error.message));
});

test('OpenCode: post-write findings are appended to the tool result; clean files and docs stay untouched', async (t) => {
  const f = await opencode(t);
  const after = async (path) => {
    const output = { title: 'Write', output: 'Wrote file successfully.', metadata: {} };
    await f.hooks['tool.execute.after']({ tool: 'write', sessionID: 's', callID: 'c', args: { filePath: path } }, output);
    return output.output;
  };
  await f.put('app/db/models.py', 'from app.api import routes\nprint("debug")\n');
  const bad = await after(join(f.root, 'app/db/models.py'));
  assert.match(bad, /^Wrote file successfully\.\n\nPOISE POST-WRITE CHECKS — app\/db\/models\.py\n/);
  assert.match(bad, /BOUNDARY VIOLATION app\/db\/models\.py:1/);
  assert.match(bad, /Banned logging call: print\(\)/);
  await f.put('app/api/routes.py', 'from app.db import models\n');
  assert.equal(await after('app/api/routes.py'), 'Wrote file successfully.');
  await f.put('docs/notes.py', 'print("in docs")\n');
  assert.equal(await after('docs/notes.py'), 'Wrote file successfully.');
  await f.put('web/db/view.ts', 'import { route } from "../api/routes";\n');
  assert.match(await after('web/db/view.ts'), /BOUNDARY VIOLATION web\/db\/view\.ts:1\n  'db\/' imports from 'api\/'/);
  const patched = { title: 'Patch', output: 'Done.', metadata: {} };
  await f.hooks['tool.execute.after']({ tool: 'apply_patch', sessionID: 's', callID: 'c', args: { patchText: '*** Begin Patch\n*** Update File: app/db/models.py\n@@\n*** End Patch\n' } }, patched);
  assert.match(patched.output, /^Done\.\n\nPOISE POST-WRITE CHECKS — app\/db\/models\.py\n/);
});

test('OpenCode: a finished plan is named once on the next request after the session goes idle', async (t) => {
  const f = await opencode(t);
  await f.put('docs/exec-plans/active/done.md', '# Done\n\n- [x] shipped\n');
  await f.hooks.event({ event: { type: 'message.updated', properties: {} } });
  assert.doesNotMatch(await f.system('idle'), /has every box ticked/);
  await f.hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'idle' } } });
  assert.match(await f.system('idle'), /docs\/exec-plans\/active\/done\.md has every box ticked/);
  assert.doesNotMatch(await f.system('idle'), /has every box ticked/);
});
