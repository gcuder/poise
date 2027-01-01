import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { poiseCli } from './fixtures.mjs';

// The real slop-guard packs, installed by slop-guard's own installer and run
// through a generated harness. Needs a clone of github.com/gcuder/slop-guard:
//   SLOP_GUARD_DIR=/path/to/slop-guard node --test tests/slop-guard.test.mjs
// Without it these tests are skipped; CI runs them in a job of their own.
const source = process.env.SLOP_GUARD_DIR;
const skip = source ? false : 'set SLOP_GUARD_DIR to a clone of gcuder/slop-guard';
const installer = source && join(source, 'skills/install-slop-guard/scripts');
const MARKERS = ['POISE_AGENT', 'CLAUDECODE', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'CODEX_THREAD_ID', 'POISE_GATE', 'POISE_GATE_COMMIT', 'POISE_CHECKS'];

async function workspace(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'poise-slop-')));
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'poise-state-')));
  t.after(() => Promise.all([root, temp].map((dir) => rm(dir, { recursive: true, force: true }))));
  const env = { ...process.env, TMPDIR: temp };
  for (const name of MARKERS) delete env[name];
  const run = (command, args, extra = {}) => spawnSync(command, args, { cwd: root, encoding: 'utf8', env: { ...env, ...extra } });
  const put = async (path, content) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  // detect → the agent's part (layers) → init, as SKILL.md has it.
  const harness = async () => {
    const detected = poiseCli(root, 'detect', '--write');
    assert.equal(detected.status, 0, detected.stderr);
    const config = JSON.parse(await readFile(join(root, 'poise.json'), 'utf8'));
    await writeFile(join(root, 'poise.json'), JSON.stringify({ ...config, layers: ['db', 'api'] }, null, 2));
    const init = poiseCli(root, 'init');
    assert.equal(init.status, 0, init.stdout + init.stderr);
    return { config, detected, init };
  };
  const doctor = () => poiseCli(root, 'doctor').stdout.split('\n').filter((line) => line.includes('slop-guard'));
  return { root, run, put, harness, doctor };
}

test('slop-guard for Python: installed by its own installer, found, run after an edit, and left alone itself', { skip }, async (t) => {
  if (spawnSync('python3', ['-c', 'import sys; raise SystemExit(sys.version_info < (3, 12))']).status !== 0) return t.skip('the Python pack needs Python 3.12+');
  const w = await workspace(t);
  await w.put('pyproject.toml', '[project]\nname = "shop"\nrequires-python = ">=3.12"\n');
  await w.put('app/db/models.py', 'from typing import Any\n\n\ndef load(payload: Any) -> Any:\n    return payload\n');
  await w.put('app/db/clean.py', 'LIMIT = 10\n');
  const installed = w.run('node', [join(installer, 'install.mjs'), '--language', 'python']);
  assert.equal(installed.status, 0, installed.stdout + installed.stderr);

  const { config, detected, init } = await w.harness();
  assert.deepEqual(config.checks.at(-1), { extensions: ['.py'], command: 'python3', args: ['-m', 'tools.slop_guard', '{file}'] });
  assert.deepEqual(config.vendored, ['tools/slop_guard']);
  assert.match(detected.stderr, /candidates for `layers`, most basic first\): app\/db\n/);
  assert.doesNotMatch(init.stdout, /slop-guard/);
  assert.deepEqual(w.doctor(), []);

  await writeFile(join(w.root, 'poise.json'), JSON.stringify({ ...JSON.parse(await readFile(join(w.root, 'poise.json'), 'utf8')), checks: [config.checks.at(-1)] }));
  const edited = w.run('python3', ['scripts/post_edit.py', 'app/db/models.py']);
  assert.equal(edited.status, 1);
  assert.match(edited.stdout, /python3 -m tools\.slop_guard \{file\} \(exit 1\):\n.*models\.py:4:19: no-any-parameters Parameter `payload` leaves input unparsed\. Accept a named domain type/);
  assert.match(edited.stdout, /no-any-returns `load` returns `Any`/);
  assert.deepEqual([w.run('python3', ['scripts/post_edit.py', 'app/db/clean.py']).status, w.run('python3', ['scripts/post_edit.py', 'tools/slop_guard/cli.py']).stdout], [0, '']);

  // Committing the copied pack (dozens of files) is not a change that needs a plan, even for an agent.
  for (const args of [['init', '-q'], ['add', 'tools', 'poise.json']]) w.run('git', args);
  assert.ok(w.run('git', ['diff', '--cached', '--name-only']).stdout.split('\n').filter((name) => name.endsWith('.py')).length > 50);
  const gate = w.run('python3', ['scripts/require_plan.py', '--staged'], { CLAUDECODE: '1' });
  assert.deepEqual([gate.status, gate.stderr], [0, '']);

  // Copied somewhere else, it is found there and run from there.
  const elsewhere = await workspace(t);
  await elsewhere.put('pyproject.toml', '[project]\nname = "shop"\n');
  await elsewhere.put('app/db/models.py', 'from typing import Any\n\n\ndef load(payload: Any) -> int:\n    return 1\n');
  assert.equal(elsewhere.run('node', [join(installer, 'install.mjs'), '--language', 'python', '--target', 'dev/lint/guard']).status, 0);
  const moved = (await elsewhere.harness()).config;
  assert.deepEqual([moved.checks.at(-1).args, moved.vendored], [['-m', 'dev.lint.guard', '{file}'], ['dev/lint/guard']]);
  await writeFile(join(elsewhere.root, 'poise.json'), JSON.stringify({ ...JSON.parse(await readFile(join(elsewhere.root, 'poise.json'), 'utf8')), checks: [moved.checks.at(-1)] }));
  assert.match(elsewhere.run('python3', ['scripts/post_edit.py', 'app/db/models.py']).stdout, /no-any-parameters/);
});

test('slop-guard for TypeScript: the Oxlint plugin is found, run after an edit, and left alone itself', { skip }, async (t) => {
  const w = await workspace(t);
  const pins = JSON.parse(await readFile(join(installer, '../languages.json'), 'utf8')).languages.find((language) => language.id === 'typescript').scan.packages;
  await w.put('package.json', JSON.stringify({ name: 'shop', private: true, type: 'module' }));
  await w.put('tsconfig.json', '{"compilerOptions": {"strict": true}}');
  await w.put('src/db/models.ts', 'export function load(payload: unknown): string {\n  return payload as unknown as string;\n}\n');
  const npm = w.run('npm', ['install', '--no-audit', '--no-fund', '-D', ...Object.entries(pins).map(([name, version]) => `${name}@${version}`)]);
  if (npm.status !== 0) return t.skip(`npm could not install oxlint: ${npm.stderr.trim().split('\n').at(-1)}`);
  const installed = w.run('node', [join(installer, 'install.mjs'), '--language', 'typescript']);
  assert.equal(installed.status, 0, installed.stdout + installed.stderr);

  const { config } = await w.harness();
  assert.deepEqual(config.checks.at(-1), { extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'], command: 'npx', args: ['oxlint', '{file}'] });
  assert.deepEqual(config.vendored, ['tools/oxlint/slop-guard']);
  assert.match(w.doctor().join('\n'), /no Oxlint config loads it, so its rules do not run/);

  await w.put('.oxlintrc.json', JSON.stringify({
    ignorePatterns: ['tools/oxlint/slop-guard/**'],
    jsPlugins: [{ name: 'slop-guard', specifier: './tools/oxlint/slop-guard/index.ts' }],
    rules: { 'slop-guard/no-unknown-parameters': 'error', 'slop-guard/no-chained-type-assertions': 'error' },
  }));
  assert.deepEqual(w.doctor(), []);
  await writeFile(join(w.root, 'poise.json'), JSON.stringify({ ...JSON.parse(await readFile(join(w.root, 'poise.json'), 'utf8')), checks: [config.checks.at(-1)] }));
  const edited = w.run('python3', ['scripts/post_edit.py', 'src/db/models.ts']);
  assert.equal(edited.status, 1, edited.stdout + edited.stderr);
  assert.match(edited.stdout, /slop-guard\(no-unknown-parameters\)[\s\S]*slop-guard\(no-chained-type-assertions\)/);
  assert.equal(w.run('python3', ['scripts/post_edit.py', 'tools/oxlint/slop-guard/index.ts']).stdout, '');
});
