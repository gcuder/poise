import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm, realpath, access, symlink } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { repo, skill, poiseCli, generate, configure } from './fixtures.mjs';

// slop-guard: the rules poise ships, and the harness that runs them. No agent, no model.
const pack = join(skill, 'templates/slop_guard');
const MARKERS = ['POISE_AGENT', 'CLAUDECODE', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'CODEX_THREAD_ID', 'POISE_GATE', 'POISE_GATE_COMMIT', 'POISE_CHECKS'];
const SLOP_PY = 'from typing import Any\n\n\ndef load(payload: Any) -> Any:\n    try:\n        return payload["x"]\n    except:\n        pass\n';
const SLOP_TS = 'export function load(payload: unknown, fallback: string): string {\n  return (payload as unknown as string) ?? fallback;\n}\n';

// `oxlint` gives the repository poise's own node_modules, as a project with oxlint installed has them.
async function workspace(t, { oxlint = false, ...config } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'poise-slop-')));
  if (oxlint) await symlink(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'poise-state-')));
  t.after(() => Promise.all([root, temp].map((dir) => rm(dir, { recursive: true, force: true }))));
  const env = { ...process.env, TMPDIR: temp };
  for (const name of MARKERS) delete env[name];
  const run = (command, args, extra = {}) => spawnSync(command, args, { cwd: root, encoding: 'utf8', env: { ...env, ...extra } });
  const put = async (path, content) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  await generate(root, { agents: ['claude-code'], ...config });
  const slop = async (change) => {
    // Per language: { python: { groups: [...] }, typescript: { ... }, tests: true }. What is not named stays.
    await configure(root, (c) => { for (const [key, value] of Object.entries(change)) c.slop_guard[key] = typeof value === 'object' ? { ...c.slop_guard[key], ...value } : value; });
    const upgraded = poiseCli(root, 'upgrade');
    assert.equal(upgraded.status, 0, upgraded.stdout + upgraded.stderr);
    return upgraded.stdout;
  };
  const edited = (path) => run('python3', ['scripts/post_edit.py', path]);
  const exists = (path) => access(join(root, path)).then(() => true, () => false);
  return { root, run, put, slop, edited, exists, cli: (...args) => poiseCli(root, ...args) };
}

test('slop-guard: the Python rules pass their own tests', () => {
  const tests = join(repo, 'tests/slop_guard/python');
  const result = spawnSync('python3', ['-m', 'unittest', 'discover', '-s', tests, '-t', tests], {
    encoding: 'utf8', env: { ...process.env, PYTHONPATH: [join(pack, 'python'), tests].join(':'), PYTHONDONTWRITEBYTECODE: '1' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Ran 1\d\d tests[\s\S]*\nOK/);
});

test('slop-guard: the Oxlint rules pass their own tests', async () => {
  const tests = join(repo, 'tests/slop_guard/oxlint');
  const files = (await readdir(tests, { recursive: true })).filter((name) => name.endsWith('.test.ts')).sort();
  assert.ok(files.length >= 31, `${files.length} rule tests found`);
  for (const file of files) {
    const result = spawnSync(process.execPath, [join(tests, file)], { encoding: 'utf8' });
    assert.equal(result.status, 0, `${file}\n${result.stderr}`);
  }
});

test('slop-guard: the dashboard shows the languages, groups and rules the generator ships', async () => {
  const shipped = spawnSync('python3', [join(skill, 'scripts/poise.py'), 'slop', '--catalog'], { encoding: 'utf8' });
  assert.equal(shipped.status, 0, shipped.stderr);
  const catalog = JSON.parse(shipped.stdout), count = (language) => language.groups.reduce((sum, group) => sum + group.rules.length, 0);
  assert.deepEqual(catalog.map((language) => [language.id, language.name, language.groups.map((group) => group.id), count(language)]), [
    ['python', 'Python', ['evidence', 'correctness', 'maintainability', 'readability', 'security', 'performance', 'smells'], 75],
    ['typescript', 'TypeScript and JavaScript', ['evidence', 'smells', 'effect'], 34]]);
  // Every rule and group says what it rejects, and the options are spelled as poise.json spells them.
  const rules = catalog.flatMap((language) => language.groups.flatMap((group) => group.rules));
  assert.deepEqual([rules.filter((rule) => rule.about.length < 20), catalog.flatMap((language) => language.groups).filter((group) => !group.about)], [[], []]);
  assert.match(rules.find((rule) => rule.name === 'no-long-parameter-list' && rule.about.includes('travel together')).about, /`max_parameters`/);
  // The smell rules carry the same names in both languages; one of them has no Python counterpart.
  const smells = (n) => catalog[n].groups.find((group) => group.id === 'smells').rules.map((rule) => rule.name);
  assert.deepEqual(smells(1).filter((name) => !smells(0).includes(name)), ['no-inappropriate-intimacy']);
  // The settings page reads a copy. It is regenerated with: poise.py slop --catalog.
  const copy = await readFile(join(repo, 'dashboard/poise_dashboard/static/slop-rules.js'), 'utf8');
  assert.equal(copy.slice(copy.indexOf('export default ')), `export default ${shipped.stdout.trim()};\n`, 'dashboard/poise_dashboard/static/slop-rules.js is out of date');
});

test('slop-guard: off until a group is named, and then nothing of it is in the repository', async (t) => {
  const w = await workspace(t);
  await w.put('app/db/models.py', SLOP_PY);
  assert.deepEqual((await JSON.parse(await readFile(join(w.root, 'poise.json'), 'utf8'))).slop_guard, { python: { groups: [], ignore: [], options: {} }, typescript: { groups: [], ignore: [], options: {} }, tests: false });
  assert.equal(await w.exists('scripts/slop_guard'), false);
  assert.deepEqual([w.edited('app/db/models.py').status, w.run('python3', ['scripts/check_slop.py']).status], [0, 0]);
  assert.match(w.run('python3', ['scripts/check_slop.py']).stdout, /slop-guard is off: no language in `slop_guard` of poise\.json names a group/);
  assert.doesNotMatch(w.run('python3', ['scripts/session_brief.py']).stdout, /slop-guard/);
  assert.equal(w.run('make', ['check-slop']).status, 0);

  // Switched on in poise.json, but the rules are not written yet: the agent is told what to do, once.
  await configure(w.root, (c) => { c.slop_guard.python.groups = ['evidence']; });
  const early = w.edited('app/db/models.py');
  assert.equal(early.status, 1);
  assert.match(early.stdout, /POISE: slop-guard is switched on in poise\.json, but its rules are not in scripts\/slop_guard\/\.\n  REMEDIATION: run poise's upgrade/);
  assert.match(w.cli('doctor').stdout, /- slop-guard is switched on, but \d+ of its files in scripts\/slop_guard\/ are missing or out of date: run upgrade\n/);
  assert.doesNotMatch(w.cli('doctor').stdout, /missing or out of date: scripts\/slop_guard/);
});

const PYTHON_ONLY = { style: { max_file_lines: 400, source_extensions: ['.py'], banned_logging: [], logger_hint: 'use the logger.' } };

test('slop-guard for Python: every finding says what is wrong and what to do, after an edit, at commit and in make check', async (t) => {
  const w = await workspace(t, PYTHON_ONLY);
  await w.put('app/db/models.py', SLOP_PY);
  await w.put('app/db/clean.py', 'LIMIT = 10\n');
  await w.put('tests/test_models.py', SLOP_PY);
  const written = await w.slop({ python: { groups: ['evidence', 'correctness'] } });
  assert.match(written, /scripts\/slop_guard\/runner\.py/);
  assert.doesNotMatch(written, /scripts\/slop_guard\/oxlint/); // no TypeScript or JavaScript here, and no group on for it
  assert.match(w.run('python3', ['scripts/check_slop.py', '--rules']).stdout, /\nTypeScript and JavaScript: its rules are not in this repository\n?$/);
  assert.equal(await w.exists('scripts/slop_guard/rules/evidence/no_any_parameters.py'), true);
  assert.doesNotMatch(w.cli('doctor').stdout, /slop/);

  const edited = w.edited('app/db/models.py');
  assert.equal(edited.status, 1);
  assert.match(edited.stdout, /POISE POST-WRITE CHECKS — app\/db\/models\.py\n\nSLOP VIOLATION app\/db\/models\.py:4\n  no-any-parameters: Parameter `payload` leaves input unparsed\.\n  REMEDIATION: Accept a named domain type and validate the payload at the I\/O boundary before calling this function\.\n/);
  assert.deepEqual(edited.stdout.match(/^  no-[a-z-]+(?=: )/gm), ['  no-any-parameters', '  no-any-returns', '  no-bare-except', '  no-silent-exception-swallow']);
  assert.deepEqual([w.edited('app/db/clean.py').status, w.edited('tests/test_models.py').status], [0, 0]);

  // The hook an agent runs delivers the same text where the model reads it.
  const hook = spawnSync('bash', [join(w.root, '.claude/hooks/post_write.sh')], {
    cwd: w.root, encoding: 'utf8', input: JSON.stringify({ tool_input: { file_path: join(w.root, 'app/db/models.py') } }), env: { ...process.env, CLAUDE_PROJECT_DIR: w.root },
  });
  assert.equal(hook.status, 2);
  assert.match(hook.stderr, /SLOP VIOLATION app\/db\/models\.py:7\n  no-bare-except: /);

  const full = w.run('python3', ['scripts/check_slop.py']);
  assert.equal(full.status, 1);
  assert.match(full.stdout, /SLOP-GUARD VIOLATIONS\n=+\n[\s\S]*\n4 violation\(s\)\.\n/);
  assert.equal(w.run('make', ['check']).status, 2);
  assert.match(w.run('python3', ['scripts/session_brief.py']).stdout, /slop-guard is on \(Python: evidence, correctness\): every edit is checked for low-evidence code/);

  // `ignore` leaves a rule out, `options` moves a limit, `tests` takes the test files in.
  await w.slop({ python: { ignore: ['no-bare-except'] }, tests: true });
  assert.deepEqual(w.edited('app/db/models.py').stdout.match(/^  no-[a-z-]+(?=: )/gm), ['  no-any-parameters', '  no-any-returns', '  no-silent-exception-swallow']);
  assert.equal(w.edited('tests/test_models.py').status, 1);
  await w.put('app/db/wide.py', 'def place(north: int, label: str, ratio: float) -> str:\n    return label * int(north * ratio)\n');
  await w.slop({ python: { groups: ['smells'], ignore: [] }, tests: false });
  assert.equal(w.edited('app/db/wide.py').status, 0);
  await w.slop({ python: { options: { 'no-long-parameter-list': { max_parameters: 2 } } } });
  assert.match(w.edited('app/db/wide.py').stdout, /\n  no-long-parameter-list: `place` takes 3 parameters, past the 2 this project allows\./);
});

test('slop-guard: what each group would report is counted before it is switched on, and the rules are listed', async (t) => {
  const w = await workspace(t);
  await w.put('app/db/models.py', SLOP_PY);
  // Without a harness: poise counts from its own copy of the rules and leaves nothing behind.
  const bare = await realpath(await mkdtemp(join(tmpdir(), 'poise-bare-')));
  t.after(() => rm(bare, { recursive: true, force: true }));
  await mkdir(join(bare, 'app'));
  await writeFile(join(bare, 'pyproject.toml'), '[project]\nname = "bare"\n');
  await writeFile(join(bare, 'app/models.py'), SLOP_PY);
  const before = poiseCli(bare, 'slop');
  assert.equal(before.status, 0, before.stderr);
  assert.match(before.stdout, /^slop-guard: 4 finding\(s\) in 1 file\(s\), with every group on\.\n\nPython: 4 finding\(s\)\n  \[off\] evidence: 3 finding\(s\), 15 rule\(s\)\n +1 {2}no-any-parameters\n/);
  assert.match(before.stdout, /  \[off\] correctness: 1 finding\(s\), 20 rule\(s\)\n +1 {2}no-bare-except\n[\s\S]*\nTypeScript and JavaScript: 0 finding\(s\)\n  \[off\] evidence: 0 finding\(s\), 15 rule\(s\)\n/);
  assert.deepEqual((await readdir(bare)).sort(), ['app', 'pyproject.toml']);

  // With one: the harness counts, and says which groups are on.
  await w.slop({ python: { groups: ['correctness'] } });
  const counted = w.run('python3', ['scripts/check_slop.py', '--count']);
  assert.equal(counted.status, 0);
  assert.match(counted.stdout, /Python: 4 finding\(s\)\n  \[off\] evidence: 3 finding\(s\), 15 rule\(s\)[\s\S]*\n  \[on \] correctness: 1 finding\(s\), 20 rule\(s\)/);
  assert.match(w.run('python3', ['scripts/check_slop.py', '--rules']).stdout, /^Python\n  \[off\] evidence: no-any-parameters, [\s\S]*\n  \[on \] correctness: no-bad-super-arguments, no-bare-except, [\s\S]*\nTypeScript and JavaScript\n  \[off\] evidence: no-chained-type-assertions, /);
});

test('slop-guard: poise.json is checked, and switching it off takes the rules out again', async (t) => {
  const w = await workspace(t);
  await w.slop({ python: { groups: ['evidence'] } });
  await w.run('python3', ['scripts/check_slop.py', '--count']); // leaves __pycache__ behind, as any run does
  await configure(w.root, (c) => { c.slop_guard = { groups: ['evidence'], python: { groups: ['evidence', 'nonsense'], ignore: ['no-such-rule'], options: {} }, typescript: { groups: ['correctness'] } }; });
  const refused = w.cli('upgrade');
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /slop_guard\.groups, ignore and options are set per language: put them under `python` or `typescript`/);
  assert.match(refused.stdout, /slop_guard\.python\.groups: unknown \['nonsense'\]; use any of \['evidence', 'correctness', 'maintainability', 'readability', 'security', 'performance', 'smells'\]/);
  assert.match(refused.stdout, /slop_guard\.typescript\.groups: unknown \['correctness'\]; use any of \['evidence', 'smells', 'effect'\]/);
  await configure(w.root, (c) => { c.slop_guard = { python: { groups: ['evidence'], ignore: ['no-such-rule'], options: {} }, typescript: { groups: ['effect'], ignore: [], options: {} }, tests: false }; c.style.source_extensions = ['.py']; });
  const doctor = w.cli('doctor').stdout;
  assert.match(doctor, /- slop_guard\.python: no-such-rule is no Python rule of slop-guard \(`python3 scripts\/check_slop\.py --rules` lists them\)/);
  assert.match(doctor, /- slop_guard\.typescript names groups, but `style\.source_extensions` has no TypeScript and JavaScript ending \(\.cjs, \.cts, [^)]*\), so no file is checked/);

  const off = await w.slop({ python: { groups: [], ignore: [] }, typescript: { groups: [] } });
  assert.match(off, /removed \(\d+\):\n  scripts\/slop_guard\/__init__\.py/);
  assert.deepEqual([await w.exists('scripts/slop_guard'), await w.exists('scripts/check_slop.py')], [false, true]);
  assert.match(w.cli('upgrade').stdout, /already current/);
});

test('slop-guard: its own files are the harness, not the project: no check runs on them and no plan is asked for', async (t) => {
  const w = await workspace(t);
  await w.put('tools/lint.py', 'import sys\nprint("REMEDIATION: fake lint issue")\nsys.exit(1)\n');
  await configure(w.root, (c) => { c.checks = [{ extensions: ['.py'], command: 'python3', args: ['tools/lint.py', '{file}'] }]; });
  await w.slop({ python: { groups: ['evidence', 'smells'] } });
  const own = w.edited('scripts/slop_guard/runner.py');
  assert.deepEqual([own.status, own.stdout], [0, '']);
  assert.match(w.edited('tools/lint.py').stdout, /fake lint issue/);
  for (const args of [['init', '-q'], ['add', 'scripts', 'poise.json']]) w.run('git', args);
  assert.ok(w.run('git', ['diff', '--cached', '--name-only']).stdout.split('\n').filter((name) => name.startsWith('scripts/slop_guard/')).length > 80);
  const gate = w.run('python3', ['scripts/require_plan.py', '--staged'], { CLAUDECODE: '1' });
  assert.deepEqual([gate.status, gate.stderr], [0, '']);
});

test('slop-guard for TypeScript: the Oxlint plugin runs through the project\'s oxlint, with a config of its own', async (t) => {
  const w = await workspace(t, { oxlint: true, style: { max_file_lines: 400, source_extensions: ['.py', '.ts'], banned_logging: [], logger_hint: 'use the logger.' } });
  await w.put('app/db/view.ts', SLOP_TS);
  await w.put('app/db/models.py', SLOP_PY);
  // The project's own lint config must play no part: this one would switch everything off.
  await w.put('.oxlintrc.json', '{"ignorePatterns": ["**/*"], "rules": {}}');
  const written = await w.slop({ python: { groups: ['evidence'] }, typescript: { groups: ['evidence'] } });
  assert.match(written, /scripts\/slop_guard\/oxlint\/index\.ts/);
  assert.doesNotMatch(written, /\.test\.ts/);
  assert.doesNotMatch(w.cli('doctor').stdout, /slop/);

  const edited = w.edited('app/db/view.ts');
  assert.equal(edited.status, 1, edited.stdout + edited.stderr);
  assert.match(edited.stdout, /SLOP VIOLATION app\/db\/view\.ts:1\n  no-unknown-parameters: Parameter `payload` leaves input unparsed\.\n  REMEDIATION: Accept a named domain type; run the expected schema or parser at the I\/O boundary before calling this function\.\n/);
  assert.match(edited.stdout, /\n  no-chained-type-assertions: /);
  assert.doesNotMatch(edited.stdout, /no-long-parameter-list/);

  // Both languages in one run, each file under its own heading.
  const both = w.run('python3', ['scripts/post_edit.py', 'app/db/view.ts', 'app/db/models.py']);
  assert.match(both.stdout, /POST-WRITE CHECKS — app\/db\/view\.ts\n\nSLOP VIOLATION app\/db\/view\.ts[\s\S]*POST-WRITE CHECKS — app\/db\/models\.py\n\nSLOP VIOLATION app\/db\/models\.py/);
  assert.match(w.run('python3', ['scripts/check_slop.py']).stdout, /app\/db\/models\.py:4\n[\s\S]*app\/db\/view\.ts:1\n[\s\S]*\d+ violation\(s\)\./);

  // oxlint leaves out what git ignores. That is zero findings, not a failed check.
  await w.put('.gitignore', 'generated/\n');
  await w.put('generated/client.ts', SLOP_TS);
  for (const args of [['init', '-q']]) w.run('git', args);
  const ignored = w.edited('generated/client.ts');
  assert.deepEqual([ignored.status, ignored.stdout], [0, '']);

  // A limit from poise.json reaches the plugin in the spelling its rules read.
  await w.slop({ typescript: { groups: ['smells'], options: { 'no-long-parameter-list': { max_parameters: 1 } } } });
  assert.match(w.edited('app/db/view.ts').stdout, /\n  no-long-parameter-list: This function takes 2 parameters, past the 1 this project allows\./);
  const counted = w.run('python3', ['scripts/check_slop.py', '--count']);
  assert.match(counted.stdout, /\nTypeScript and JavaScript: \d+ finding\(s\)\n  \[off\] evidence: \d+ finding\(s\), 15 rule\(s\)\n[\s\S]*no-unknown-parameters/);
});

test('slop-guard for TypeScript: without oxlint in the project the check says so, and is not reported as passed', async (t) => {
  const w = await workspace(t, { style: { max_file_lines: 400, source_extensions: ['.ts'], banned_logging: [], logger_hint: 'use the logger.' } });
  await w.put('app/db/view.ts', SLOP_TS);
  await w.put('app/db/other.ts', SLOP_TS);
  await w.slop({ typescript: { groups: ['evidence'] } });
  const edited = w.run('python3', ['scripts/post_edit.py', 'app/db/view.ts', 'app/db/other.ts']);
  assert.equal(edited.status, 1);
  assert.equal(edited.stdout.match(/POISE: slop-guard did not check 2 TypeScript \/ JavaScript file\(s\): oxlint is not installed in this project\.\n  REMEDIATION: Install `oxlint` and `@oxlint\/plugins` as development dependencies/g).length, 1);
  assert.equal(w.run('python3', ['scripts/check_slop.py']).status, 1);
  assert.match(w.cli('doctor').stdout, /- slop_guard: oxlint is not installed in this project, so TypeScript and JavaScript files are not checked: add `oxlint` and `@oxlint\/plugins` as development dependencies/);
  const counted = poiseCli(w.root, 'slop');
  assert.match(counted.stdout, /Not counted: 2 TypeScript \/ JavaScript file\(s\)\. Oxlint is not installed in this project/);
});
