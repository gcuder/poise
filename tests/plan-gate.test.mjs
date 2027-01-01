import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, realpath, utimes } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { generate, configure } from './fixtures.mjs';

// The plan gate's rules, in a generated repo. No agent, no model.
const MARKERS = ['POISE_AGENT', 'CLAUDECODE', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'CODEX_THREAD_ID', 'POISE_GATE', 'POISE_GATE_COMMIT'];

async function workspace(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'poise-gate-')));
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'poise-state-')));
  t.after(() => Promise.all([root, temp].map((dir) => rm(dir, { recursive: true, force: true }))));
  const put = async (path, content) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  await generate(root);
  // These tests may themselves run inside a coding agent: start from a person's shell.
  const clean = { ...process.env, TMPDIR: temp };
  for (const name of MARKERS) delete clean[name];
  const git = (args, env = {}) => spawnSync('git', args, { cwd: root, encoding: 'utf8', env: { ...clean, ...env } });
  git(['init', '-q']);
  git(['config', 'user.email', 'dev@example.com']);
  git(['config', 'user.name', 'Dev']);
  git(['add', '-A']);
  git(['commit', '-qm', 'baseline', '--no-verify']);
  const gate = (mode, payload = {}, env = {}) => spawnSync('python3', ['scripts/require_plan.py', mode], {
    cwd: root, encoding: 'utf8', input: JSON.stringify(payload), env: { ...clean, ...env },
  });
  const edit = (path, session = 's1', env) => gate('--pretooluse', { session_id: session, tool_input: { file_path: join(root, path) } }, env);
  return { root, put, git, gate, edit, env: clean };
}

test('tests and docs never count: a fix with its tests is not a three-file change', async (t) => {
  const w = await workspace(t);
  for (const path of ['app/db/a.py', 'tests/test_a.py', 'app/db/a_test.go', 'web/a.test.ts', 'web/__tests__/a.ts', 'spec/a_spec.rb',
    'tests/conftest.py', 'docs/notes.md', 'README.md', 'app/db/b.py']) {
    assert.equal(w.edit(path).status, 0, path);
  }
  const third = w.edit('app/api/c.py');
  assert.equal(third.status, 2);
  assert.match(third.stderr, /Writing the plan is not blocked, and tests do not count\./);
});

test('a finished plan left in active/ does not open the gate, and the message says what to do with it', async (t) => {
  const w = await workspace(t);
  await w.put('docs/exec-plans/active/shipped.md', '# Shipped\n\n- [x] done\n- [x] also done\n');
  w.edit('app/db/a.py');
  w.edit('app/db/b.py');
  const third = w.edit('app/api/c.py');
  assert.equal(third.status, 2, third.stderr);
  assert.match(third.stderr, /Not counted: docs\/exec-plans\/active\/shipped\.md has every step ticked: commit it/);
  // A plan with open work does open it.
  await w.put('docs/exec-plans/active/current.md', '# Current\n\n- [x] one\n- [ ] two\n');
  assert.equal(w.edit('app/api/c.py').status, 0);
});

test('a plan nobody has touched for a month does not open the gate for everyone', async (t) => {
  const w = await workspace(t);
  await w.put('docs/exec-plans/active/forgotten.md', '# Forgotten\n\n- [ ] never started\n');
  const old = new Date(Date.now() - 45 * 86400 * 1000);
  await utimes(join(w.root, 'docs/exec-plans/active/forgotten.md'), old, old);
  w.edit('app/db/a.py');
  w.edit('app/db/b.py');
  const third = w.edit('app/api/c.py');
  assert.equal(third.status, 2, third.stderr);
  assert.match(third.stderr, /Not counted: docs\/exec-plans\/active\/forgotten\.md has not changed for 4\d days: update it if the work is still open, or move it to completed\//);
  const nudge = spawnSync('python3', ['scripts/nudge_plan.py'], { cwd: w.root, encoding: 'utf8', input: JSON.stringify({ prompt: 'fix typo' }) });
  assert.match(nudge.stdout, /POISE: docs\/exec-plans\/active\/forgotten\.md has not changed for 4\d days/);
  // The window is a setting.
  await configure(w.root, (c) => { c.plan_gate = { stale_days: 90 }; });
  assert.equal(w.edit('app/api/c.py').status, 0);
});

test('a fresh clone does not make an old plan look new: age comes from its last commit', async (t) => {
  const w = await workspace(t);
  await w.put('docs/exec-plans/active/old.md', '# Old\n\n- [ ] step\n');
  const date = new Date(Date.now() - 60 * 86400 * 1000).toISOString();
  w.git(['add', '-A']);
  const committed = w.git(['commit', '-qm', 'plan', '--no-verify'], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  assert.equal(committed.status, 0, committed.stderr);
  // The file's mtime is now, as after a checkout; its last real change is 60 days old.
  w.edit('app/db/a.py');
  w.edit('app/db/b.py');
  assert.equal(w.edit('app/api/c.py').status, 2);
  // Editing the plan makes it live again.
  await w.put('docs/exec-plans/active/old.md', '# Old\n\n- [x] step\n- [ ] next\n');
  assert.equal(w.edit('app/api/c.py').status, 0);
});

test('the commit gate stops an agent and only warns a person', async (t) => {
  const w = await workspace(t);
  for (const name of ['a', 'b', 'c']) await w.put(`app/services/${name}.py`, 'x = 1\n');
  await w.put('tests/test_services.py', 'x = 1\n');
  w.git(['add', '-A']);

  const person = w.gate('--staged');
  assert.equal(person.status, 0, person.stderr);
  assert.match(person.stderr, /POISE: this commit changes 3 source files with no live execution plan\. Not blocked for a person/);

  for (const env of [{ CLAUDECODE: '1' }, { POISE_AGENT: 'opencode' }, { CODEX_SANDBOX: 'seatbelt' }, { POISE_GATE_COMMIT: 'block' }]) {
    const agent = w.gate('--staged', {}, env);
    assert.equal(agent.status, 1, JSON.stringify(env));
    assert.match(agent.stderr, /POISE PLAN GATE: /);
  }
  assert.deepEqual([w.gate('--staged', {}, { CLAUDECODE: '1', POISE_GATE_COMMIT: 'off' }).status], [0]);
  assert.deepEqual([w.gate('--staged', {}, { CLAUDECODE: '1', POISE_GATE: '0' }).status], [0]);

  // The team can choose to hold people to it too.
  await configure(w.root, (c) => { c.plan_gate = { commit: 'block' }; });
  assert.equal(w.gate('--staged').status, 1);
  await configure(w.root, (c) => { c.plan_gate = { commit: 'agent' }; });

  await w.put('docs/exec-plans/active/plan.md', '# Plan\n\n- [ ] step\n');
  assert.deepEqual([w.gate('--staged', {}, { CLAUDECODE: '1' }).status], [0]);
});

test('an agent that sets no marker is still recognised by the files its edit hook counted', async (t) => {
  const w = await workspace(t);
  for (const name of ['a', 'b', 'c']) await w.put(`app/services/${name}.py`, 'x = 1\n');
  w.git(['add', '-A']);
  assert.equal(w.gate('--staged').status, 0);
  // The agent's edit-time gate saw one of these files in this session.
  assert.equal(w.edit('app/services/a.py', 'codex-session').status, 0);
  const commit = w.gate('--staged');
  assert.equal(commit.status, 1, commit.stderr);
  assert.match(commit.stderr, /POISE PLAN GATE: /);
});

test('the commit that ticks the last box is not blocked; a plan finished earlier opens nothing', async (t) => {
  const w = await workspace(t);
  const agent = () => w.gate('--staged', {}, { CLAUDECODE: '1' });
  for (const name of ['a', 'b', 'c']) await w.put(`app/services/${name}.py`, 'x = 1\n');
  await w.put('docs/exec-plans/active/plan.md', '# Plan\n\n- [x] one\n- [ ] two\n');
  w.git(['add', 'docs']);
  w.git(['commit', '-qm', 'plan', '--no-verify']);
  await w.put('docs/exec-plans/active/plan.md', '# Plan\n\n- [x] one\n- [x] two\n');
  w.git(['add', '-A']);
  assert.deepEqual([agent().status, agent().stderr], [0, '']);
  // Committed as finished and left in active/: the next change needs its own plan.
  w.git(['commit', '-qm', 'work', '--no-verify']);
  for (const name of ['d', 'e', 'f']) await w.put(`app/services/${name}.py`, 'x = 1\n');
  w.git(['add', '-A']);
  assert.equal(agent().status, 1);
});

test('files are counted per task: a new prompt starts the count again', async (t) => {
  const w = await workspace(t);
  const prompt = (text, env) => spawnSync('python3', ['scripts/nudge_plan.py'], {
    cwd: w.root, encoding: 'utf8', input: JSON.stringify({ session_id: 's1', prompt: text }), env: { ...w.env, ...env },
  });
  w.edit('app/db/a.py');
  w.edit('app/db/b.py');
  assert.equal(w.edit('app/api/c.py').status, 2);
  // Same task, retried: still blocked. A new prompt: a small fix goes through.
  assert.equal(w.edit('app/api/c.py').status, 2);
  assert.equal(prompt('now fix the typo in the footer').status, 0);
  assert.equal(w.edit('app/api/c.py').status, 0);
  assert.equal(w.edit('app/api/d.py').status, 0);
  assert.equal(w.edit('app/api/e.py').status, 2);
  // Silencing the nudge does not switch this off, and other sessions are untouched.
  assert.equal(prompt('next', { POISE_NUDGE_PLAN: '0' }).stdout, '');
  assert.equal(w.edit('app/api/e.py').status, 0);
  w.edit('app/db/a.py', 'other');
  w.edit('app/db/b.py', 'other');
  prompt('unrelated session');
  assert.equal(w.edit('app/api/c.py', 'other').status, 2);
});

test('committing the harness itself is not a multi-file change', async (t) => {
  const w = await workspace(t);
  w.git(['rm', '-rq', '--cached', '.']);
  w.git(['add', 'scripts', 'poise.json', 'tests', 'docs', 'AGENTS.md']);
  const result = w.gate('--staged', {}, { CLAUDECODE: '1' });
  assert.deepEqual([result.status, result.stderr], [0, '']);
});

test('code copied into a vendored directory is not a multi-file change, at edit or at commit', async (t) => {
  const w = await workspace(t);
  const pack = ['tools/slop_guard/cli.py', 'tools/slop_guard/rule.py', 'tools/slop_guard/rules/no_exec.py', 'tools/slop_guard/rules/no_any.py'];
  for (const path of pack) await w.put(path, 'x = 1\n');
  w.git(['add', '-A']);
  assert.equal(w.gate('--staged', {}, { CLAUDECODE: '1' }).status, 1);
  await configure(w.root, (c) => { c.vendored = ['tools/slop_guard']; });
  assert.deepEqual(pack.map((path) => w.edit(path).status), [0, 0, 0, 0]);
  const result = w.gate('--staged', {}, { CLAUDECODE: '1' });
  assert.deepEqual([result.status, result.stderr], [0, '']);
  // A directory that only starts with the same name is still the project's own.
  assert.deepEqual(['tools/slop_guard_extras/a.py', 'tools/slop_guard_extras/b.py', 'tools/slop_guard_extras/c.py'].map((path) => w.edit(path).status), [0, 0, 2]);
});

test('two source files, or only tests, commit without a plan', async (t) => {
  const w = await workspace(t);
  for (const path of ['app/services/a.py', 'app/services/b.py', 'tests/test_a.py', 'tests/test_b.py', 'tests/test_c.py', 'docs/notes.md']) await w.put(path, 'x = 1\n');
  w.git(['add', '-A']);
  const result = w.gate('--staged', {}, { CLAUDECODE: '1' });
  assert.deepEqual([result.status, result.stderr], [0, '']);
});
