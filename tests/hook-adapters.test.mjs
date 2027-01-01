import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm, realpath, access } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { repo, render, coreScripts, opencodeValues } from './fixtures.mjs';

// Claude Code, Codex and OpenCode adapters, rendered and driven with the input
// each agent really sends. No model, no credentials.
const agents = join(repo, 'poise/templates/agents');
const PY_ARCH = 'if [ "$EXT" = "py" ]; then\n  OUT=$(python3 scripts/check_architecture.py "$FILE" 2>&1) || say "$OUT"\nfi';
const shellValues = {
  REPO_NAME: 'fixture', FORMAT_BLOCK: '', LINT_BLOCK: '', ARCH_CHECK_BLOCK: PY_ARCH,
  DEPLOY_TARGET_DANGEROUS_PATTERNS: '', PROJECT_SECRET_ENV_VARS: '', EXTRA_BLOCKS: '',
};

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
  await coreScripts(put);
  for (const [agent, dir] of [['claude-code', '.claude/hooks'], ['codex', '.codex/hooks']]) {
    for (const name of await readdir(join(agents, agent, dir))) {
      await put(`${dir}/${name.replace(/\.tmpl$/, '')}`, await render(join(agents, agent, dir, name), shellValues));
    }
  }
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
  return { root, put, git, hook, temp };
}

test('Claude Code: every registered hook exists and is located through CLAUDE_PROJECT_DIR', async () => {
  const settings = JSON.parse(await render(join(agents, 'claude-code/.claude/settings.json.tmpl')));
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
  const config = await render(join(agents, 'codex/.codex/config.toml.tmpl'), shellValues);
  for (const [event, script] of [['SessionStart', 'session_start'], ['UserPromptSubmit', 'user_prompt_submit'], ['Stop', 'stop_nudge']]) {
    assert.match(config, new RegExp(
      `\\[\\[hooks\\.${event}\\]\\]\\n\\n\\[\\[hooks\\.${event}\\.hooks\\]\\]\\ntype = "command"\\ncommand = 'bash "\\$\\(git rev-parse --show-toplevel\\)/\\.codex/hooks/${script}\\.sh"'`));
  }
  // A handler directly under the event table is not a documented form.
  assert.doesNotMatch(config, /^\[\[hooks\.[A-Za-z]+\]\]\n(?:type|command) =/m);
  const brief = w.hook('.codex/hooks/session_start.sh', { source: 'startup' }, { CLAUDE_PROJECT_DIR: '' });
  assert.match(brief.stdout, /^POISE HARNESS BRIEF/);
  assert.match(brief.stdout, /Non-negotiable rules:\n- Respect the layer model/);
  const nudge = w.hook('.codex/hooks/user_prompt_submit.sh', { prompt: 'Refactor the auth module across every module and migrate the session store to redis' }, { CLAUDE_PROJECT_DIR: '' });
  assert.match(nudge.stdout, /POISE: this task looks multi-step\./);
});

// ── OpenCode ────────────────────────────────────────────────────────────────

async function opencode(t, values = {}) {
  // Inside the repo so the type-only import resolves like in a real project.
  const root = await realpath(await mkdtemp(join(repo, ".pi-test-opencode '")));
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'poise-state-')));
  t.after(() => Promise.all([root, temp].map((dir) => rm(dir, { recursive: true, force: true }))));
  const put = async (path, content) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  await coreScripts(put);
  await put('.opencode/plugins/harness.ts', await render(join(agents, 'opencode/.opencode/plugins/harness.ts.tmpl'), { ...opencodeValues, ...values }));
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
  assert.deepEqual(Object.keys(f.hooks).sort(), ['chat.message', 'event', 'experimental.chat.system.transform', 'tool.execute.after', 'tool.execute.before']);
  const config = JSON.parse(await readFile(join(agents, 'opencode/.opencode/opencode.json.tmpl'), 'utf8'));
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
    await assert.rejects(bash(command), /^Error: BLOCKED: .* REMEDIATION: /, command);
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
  assert.match(bad, /^Wrote file successfully\.\n\nPOISE POST-WRITE CHECKS:\n/);
  assert.match(bad, /BOUNDARY VIOLATION app\/db\/models\.py:1/);
  assert.match(bad, /Banned logging call: print\(\)/);
  await f.put('app/api/routes.py', 'from app.db import models\n');
  assert.equal(await after('app/api/routes.py'), 'Wrote file successfully.');
  await f.put('docs/notes.py', 'print("in docs")\n');
  assert.equal(await after('docs/notes.py'), 'Wrote file successfully.');
  await f.put('web/view.ts', 'export const x = 1;\n');
  assert.match(await after('web/view.ts'), /architecture boundaries are NOT checked for this file type/);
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
