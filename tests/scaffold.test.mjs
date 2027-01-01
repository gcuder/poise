import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir, access } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { repo, render } from './fixtures.mjs';

const MACHINERY = ['_okf.py', '_plans.py', 'archive_plans.py', 'check_okf.py', 'gc_static.py', 'migrate_okf.py', 'require_plan.py'];
const AGENT_HOOKS = ['capture_plan.py', 'nudge_docs.py', 'nudge_plan.py', 'session_brief.py'];

async function target(t, files = {}) {
  const root = await mkdtemp(join(tmpdir(), "poise scaffold ' "));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  const scaffold = (...args) => spawnSync('python3', [join(repo, 'poise/scaffold.py'), '--repo', root, '--name', 'fixture', ...args], { encoding: 'utf8' });
  const py = (...args) => spawnSync('python3', args, { cwd: root, encoding: 'utf8' });
  const read = (path) => readFile(join(root, path), 'utf8');
  return { root, scaffold, py, read };
}

test('the scaffold writes a conformant bundle and working scripts, with nothing left to fill', async (t) => {
  const w = await target(t);
  const result = w.scaffold();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual((await readdir(join(w.root, 'scripts'))).sort(), MACHINERY);
  for (const path of ['docs/index.md', 'docs/exec-plans/template.md', 'docs/exec-plans/index.md',
    'docs/product-specs/template.md', 'docs/references/index.md', 'docs/exec-plans/active/.gitkeep',
    'docs/exec-plans/completed/.gitkeep', 'docs/decisions/.gitkeep']) {
    await access(join(w.root, path));
  }
  assert.match(await w.read('scripts/_plans.py'), /Shared active-plan helpers for fixture\./);
  assert.match(await w.read('docs/index.md'), /# fixture knowledge base/);
  assert.equal(await w.read('.gitignore'), 'docs/.gc-report-*.md\n');
  assert.match(await w.read('.gitattributes'), /docs\/exec-plans\/log\.md merge=union\n/);
  assert.match(result.stdout, /created\s+scripts\/require_plan\.py/);
  assert.match(result.stdout, /Left for the agent.*AGENTS\.md.*scripts\/check_architecture\.py/);
  for (const name of MACHINERY) assert.doesNotMatch(await w.read(`scripts/${name}`), /\{\{[A-Z_]+\}\}/);

  assert.equal(w.py('scripts/check_okf.py', '--write-index').status, 0);
  const conformance = w.py('scripts/check_okf.py', '--fail-on-any');
  assert.equal(conformance.status, 0, conformance.stdout);
  assert.match(conformance.stdout, /conformant/);
  assert.equal(w.py('scripts/require_plan.py', '--staged').status, 0);
  assert.match(w.py('scripts/gc_static.py').stdout, /Total findings: 0/);

  // The index listings were regenerated since, so those files now differ from their templates.
  const again = w.scaffold();
  assert.doesNotMatch(again.stdout, /^(created|updated)/m, 'a second run writes nothing');
  assert.match(again.stdout, /kept\s+docs\/index\.md/);
});

test('the scaffold keeps existing files, and --upgrade refreshes scripts but never docs', async (t) => {
  const w = await target(t, {
    'scripts/_plans.py': '# an older poise\n',
    'scripts/nudge_plan.py': '# an older hook script\n',
    'scripts/check_architecture.py': '# repo rules\n',
    'docs/index.md': '# Our own index\n',
    'docs/decisions/001-x.md': '---\ntype: Decision\n---\n',
    '.gitignore': 'node_modules',
  });
  const first = w.scaffold();
  assert.match(first.stdout, /kept\s+scripts\/_plans\.py/);
  assert.match(first.stdout, /kept\s+docs\/index\.md/);
  assert.match(first.stdout, /2 file\(s\) kept as they are/);
  assert.equal(await w.read('scripts/_plans.py'), '# an older poise\n');
  assert.equal(await w.read('.gitignore'), 'node_modules\ndocs/.gc-report-*.md\n');
  await assert.rejects(access(join(w.root, 'docs/decisions/.gitkeep')), 'a directory with files needs no keep file');
  await assert.rejects(access(join(w.root, 'scripts/session_brief.py')), 'hook scripts are opt-in');

  const upgraded = w.scaffold('--upgrade');
  assert.match(upgraded.stdout, /updated\s+scripts\/_plans\.py/);
  assert.match(upgraded.stdout, /updated\s+scripts\/nudge_plan\.py/, 'a hook script the repository has is refreshed');
  assert.match(upgraded.stdout, /kept\s+docs\/index\.md/);
  assert.match(await w.read('scripts/_plans.py'), /Shared active-plan helpers/);
  assert.equal(await w.read('docs/index.md'), '# Our own index\n');
  assert.equal(await w.read('scripts/check_architecture.py'), '# repo rules\n');
  await assert.rejects(access(join(w.root, 'scripts/session_brief.py')));
  assert.equal(await w.read('.gitignore'), 'node_modules\ndocs/.gc-report-*.md\n');
});

test('--agent-hooks adds the scripts other agents call, and --dry-run writes nothing', async (t) => {
  const w = await target(t);
  const dry = w.scaffold('--agent-hooks', '--dry-run');
  assert.match(dry.stdout, /created\s+scripts\/session_brief\.py/);
  assert.match(dry.stdout, /Dry run: nothing was written/);
  assert.deepEqual(await readdir(w.root), []);
  assert.equal(w.scaffold('--agent-hooks').status, 0);
  assert.deepEqual((await readdir(join(w.root, 'scripts'))).sort(), [...MACHINERY, ...AGENT_HOOKS].sort());
  const brief = w.py('scripts/session_brief.py');
  assert.match(brief.stdout, /POISE HARNESS BRIEF/);
  assert.match(brief.stdout, /No active execution plan/);
});

test('the scaffold refuses a target that is not a directory', async (t) => {
  const w = await target(t, { 'file.txt': 'x' });
  const result = spawnSync('python3', [join(repo, 'poise/scaffold.py'), '--repo', join(w.root, 'file.txt'), '--name', 'x'], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /is not a directory/);
});

test('the Pi adapter is one JSON file of checks and guards', async () => {
  const checks = [{ name: 'ruff check', extensions: ['.py'], command: ['ruff', 'check', '{file}'] }];
  const guards = [{ pattern: '\\bterraform\\s+apply\\b', reason: 'deploys run from CI' }];
  const text = await render(join(repo, 'poise/templates/agents/pi/.pi/poise.json.tmpl'), {
    PI_CHECKS_JSON: JSON.stringify(checks), PI_GUARDS_JSON: JSON.stringify(guards),
  });
  assert.deepEqual(JSON.parse(text), { checks, guards });
  assert.deepEqual((await readdir(join(repo, 'poise/templates/agents/pi'), { recursive: true })).sort(),
    ['.pi', '.pi/poise.json.tmpl', 'ADAPTER.md']);
});

test('frontmatter with block scalars, quoted commas and nested values survives a rewrite', async (t) => {
  const w = await target(t);
  assert.equal(w.scaffold().status, 0);
  const doc = [
    '---', 'type: Exec Plan', 'title: "Add: auth"', 'description: >', '  Users can log in', '  with a password.  # kept',
    '# a comment', 'tags: [api, "a, b"]', 'generated:', '  by: human:dev@example.com', '  at: 2026-01-31T14:05:00Z',
    '  note: |', '    line one', '    line two', 'extra: {a: 1, b: [x, y]}', '---', '', '# Body — with an em dash', '',
  ].join('\n');
  await mkdir(join(w.root, 'docs/exec-plans/active'), { recursive: true });
  await writeFile(join(w.root, 'docs/exec-plans/active/plan.md'), doc);
  const code = [
    'import sys, json', 'sys.path.insert(0, "scripts")', 'import _okf', 'from pathlib import Path',
    'path = Path("docs/exec-plans/active/plan.md")', 'before, _ = _okf.read(path)',
    'assert _okf.update_file(path, status="stable")', 'after, body = _okf.read(path)',
    'print(json.dumps([before, after, body], ensure_ascii=False))',
  ].join('\n');
  const result = w.py('-c', code);
  assert.equal(result.status, 0, result.stderr);
  const [before, after, body] = JSON.parse(result.stdout);
  assert.equal(before.description, 'Users can log in with a password.  # kept');
  assert.deepEqual(before.tags, ['api', 'a, b']);
  assert.equal(before.generated.note, 'line one\nline two');
  assert.deepEqual(before.extra, { a: '1', b: ['x', 'y'] });
  assert.deepEqual(after, { ...before, status: 'stable' });
  assert.match(body, /# Body — with an em dash/);
  assert.match(await w.read('docs/exec-plans/active/plan.md'), /# Body — with an em dash/);
  assert.equal(w.py('scripts/check_okf.py').stdout.includes('OKF_BAD_FRONTMATTER'), false);
});
