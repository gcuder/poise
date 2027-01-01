import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { workspace } from './fixtures.mjs';

// Real Python scripts rendered from the templates, in a throwaway git repository.
const PLAN_SCRIPTS = ['_okf.py', '_plans.py', 'require_plan.py', 'nudge_plan.py', 'nudge_docs.py'];
const PLAN = '# Plan\n\n- [ ] first\n';

/** The edit-time gate for one file of one session: the script's exit status. */
function edit(w, session, path, options = {}) {
  const payload = JSON.stringify({ session_id: session, tool_input: { file_path: path } });
  return w.py(['scripts/require_plan.py', '--pretooluse'], { input: payload, ...options });
}

test('the edit gate blocks the third source file; counted files stay editable and a blocked attempt is not counted', async (t) => {
  const w = await workspace(t, PLAN_SCRIPTS);
  const session = randomUUID();
  assert.equal(edit(w, session, 'src/a.py').status, 0);
  assert.equal(edit(w, session, join(w.root, 'src/b.ts')).status, 0);
  const blocked = edit(w, session, 'src/c.go');
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /POISE PLAN GATE/);
  assert.match(blocked.stderr, /docs\/exec-plans\/active\/<slug>\.md/);
  // Still the same two files: editing them again is a two-file change.
  assert.equal(edit(w, session, 'src/a.py').status, 0);
  assert.equal(edit(w, session, 'src/d.rs').status, 2);
  assert.equal(edit(w, randomUUID(), 'src/c.go').status, 0, 'another session has its own count');
  assert.equal(edit(w, session, 'src/c.go', { env: { POISE_GATE: '0' } }).status, 0);
});

test('only the harness docs/ is exempt: a docs directory elsewhere in the path is source', async (t) => {
  // The harness sits below a directory named docs, as a checkout in ~/docs would.
  const w = await workspace(t, PLAN_SCRIPTS, {}, { harness: 'docs/checkout' });
  const session = randomUUID();
  for (const path of ['docs/notes.py', 'docs/exec-plans/active/plan.md', 'config.json', 'README.md']) {
    assert.equal(edit(w, session, path).status, 0, path);
  }
  assert.equal(edit(w, session, 'src/docs/a.py').status, 0);
  assert.equal(edit(w, session, join(w.root, 'src/docs/b.py')).status, 0);
  assert.equal(edit(w, session, 'src/docs/c.py').status, 2, 'src/docs/ is source, and so is everything below ~/docs');
  assert.equal(edit(w, session, '../outside.py').status, 0, 'files outside the harness are not its business');
});

test('a plan opens the gate only once it has steps; steps in code samples and comments do not count', async (t) => {
  const w = await workspace(t, PLAN_SCRIPTS);
  const third = () => {
    const session = randomUUID();
    edit(w, session, 'a.py');
    edit(w, session, 'b.py');
    return edit(w, session, 'c.py').status;
  };
  await w.put('docs/exec-plans/active/draft.md', '# Draft\n\n<!-- - [ ] example -->\n```md\n- [ ] sample\n```\n');
  assert.equal(third(), 2, 'a draft without steps is not a plan');
  await w.put('docs/exec-plans/active/draft.md', PLAN);
  assert.equal(third(), 0);
});

test('the gate finds the plans from a subdirectory and does not need an environment variable', async (t) => {
  const w = await workspace(t, PLAN_SCRIPTS);
  await w.put('docs/exec-plans/active/plan.md', PLAN);
  await mkdir(join(w.root, 'src/deep'), { recursive: true });
  const session = randomUUID();
  const cwd = join(w.root, 'src/deep');
  for (const name of ['a.py', 'b.py', 'c.py']) {
    const result = w.py([join(w.root, 'scripts/require_plan.py'), '--pretooluse'], {
      cwd, input: JSON.stringify({ session_id: session, tool_input: { file_path: join(cwd, name) } }),
    });
    assert.equal(result.status, 0, result.stderr);
  }
});

test('the commit gate counts staged source files, and lets a merge commit through', async (t) => {
  const w = await workspace(t, PLAN_SCRIPTS);
  const staged = (env = {}) => w.py(['scripts/require_plan.py', '--staged'], { env });
  // The harness scripts are source too: they are committed first, as the generator's handoff does.
  w.git('add', '-A');
  w.git('commit', '-q', '-m', 'add harness');
  for (const name of ['a.py', 'b.py', 'docs/c.py', 'notes.md']) await w.put(name, 'x = 1\n');
  w.git('add', '-A');
  assert.equal(staged().status, 0, 'two source files and docs need no plan');
  await w.put('c.py', 'x = 1\n');
  w.git('add', '-A');
  const blocked = staged();
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /POISE PLAN GATE/);
  assert.equal(staged({ POISE_GATE: '0' }).status, 0);
  await w.put('docs/exec-plans/active/plan.md', PLAN);
  assert.equal(staged().status, 0, 'a plan opens the gate');

  // The same staged files while a merge is being finished.
  const m = await workspace(t, PLAN_SCRIPTS);
  await m.put('base.txt', 'base\n');
  m.git('add', '-A');
  m.git('commit', '-q', '-m', 'base');
  m.git('checkout', '-q', '-b', 'feature');
  for (const name of ['a.py', 'b.py', 'c.py']) await m.put(name, 'x = 1\n');
  await m.put('base.txt', 'feature\n');
  m.git('add', '-A');
  m.git('-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'feature');
  m.git('checkout', '-q', 'main');
  await m.put('base.txt', 'main\n');
  m.git('commit', '-q', '-am', 'main');
  m.git('merge', 'feature');
  await m.put('base.txt', 'merged\n');
  m.git('add', '-A');
  assert.match(m.git('status').stdout, /All conflicts fixed|merging/i);
  assert.equal(m.py(['scripts/require_plan.py', '--staged']).status, 0, 'merged files were planned where they were written');
});

test('the plan nudge reads the prompt only, and the docs nudge describes the branch', async (t) => {
  const w = await workspace(t, PLAN_SCRIPTS);
  const nudge = (payload) => w.py(['scripts/nudge_plan.py'], { input: JSON.stringify(payload) }).stdout;
  assert.match(nudge({ prompt: 'Refactor the session handling across the whole codebase' }), /looks multi-step/);
  // An envelope without a prompt carries paths and ids that look like file references.
  assert.equal(nudge({ transcript_path: '/x/a.json', cwd: '/y/b.py', hook: 'refactor.ts across all files c.md' }), '');

  await w.put('README.md', 'x\n');
  w.git('add', '-A');
  w.git('commit', '-q', '-m', 'init');
  for (const name of ['a.py', 'b.py', 'c.ts', 'd.go']) await w.put(`src/${name}`, 'x\n');
  const docs = () => w.py(['scripts/nudge_docs.py']).stdout;
  assert.match(docs(), /this branch changes 4 source files/, 'untracked files count');
  await w.put('docs/quality.md', '# Quality\n');
  assert.equal(docs(), '', 'a doc change silences it');
});

const LINT_SCRIPTS = ['check_architecture.py', 'check_style.py'];

test('the architecture check finds layers inside a package, from absolute paths and dotted imports', async (t) => {
  const w = await workspace(t, LINT_SCRIPTS);
  const check = (...files) => w.py(['scripts/check_architecture.py', ...files]);
  await w.put('src/app/primitive/model.py', 'from app.service.users import load\n');
  await w.put('src/app/primitive/fine.py', 'import os\nfrom app.core import config\nfrom . import helpers\n');
  await w.put('src/app/service/users.py', 'from app.primitive import model\nfrom ..primitive import fine\n');
  await w.put('src/app/service/storage.py', 'from google.cloud.storage import Client\nimport forbidden_sdk.client\n');
  await w.put('src/app/service/relative.py', 'from .. import primitive\n');

  const upward = check(join(w.root, 'src/app/primitive/model.py'));
  assert.equal(upward.status, 1);
  assert.match(upward.stdout, /'primitive\/' imports from 'service\/' \(downstream\)/);
  assert.match(upward.stdout, /REMEDIATION/);
  assert.equal(check('src/app/primitive/fine.py').status, 0);
  assert.equal(check('src/app/service/users.py', 'src/app/service/relative.py').status, 0);

  const packages = check('src/app/service/storage.py');
  assert.match(packages.stdout, /'google\.cloud\.storage' used in layer 'service'/);
  assert.match(packages.stdout, /Forbidden import: 'forbidden_sdk'/);

  const whole = check();
  assert.equal(whole.status, 1);
  assert.match(whole.stdout, /3 violation\(s\)/);
});

test('a directory above the harness that is named like a layer does not move every file into it', async (t) => {
  const w = await workspace(t, LINT_SCRIPTS, {}, { harness: 'service/checkout' });
  await w.put('primitive/a.py', 'from service import b\n');
  await w.put('primitive/b.py', 'import os\n');
  const upward = w.py(['scripts/check_architecture.py', join(w.root, 'primitive/a.py')]);
  assert.match(upward.stdout, /'primitive\/' imports from 'service\/'/);
  assert.equal(w.py(['scripts/check_architecture.py', join(w.root, 'primitive/b.py')]).status, 0);
});

test('the checkers skip the same files when named as when scanning, and do not claim to have checked other languages', async (t) => {
  const w = await workspace(t, LINT_SCRIPTS);
  await w.put('tests/test_x.py', 'import forbidden_sdk\nprint("fine in tests")\n');
  await w.put('web/app.ts', 'console.log("x")\n');
  const named = w.py(['scripts/check_architecture.py', 'tests/test_x.py', 'web/app.ts']);
  assert.equal(named.status, 0);
  assert.match(named.stdout, /nothing to check/);
  assert.doesNotMatch(named.stdout, /passed/);
  assert.equal(w.py(['scripts/check_architecture.py']).status, 0);
  assert.match(w.py(['scripts/check_style.py', 'tests/test_x.py']).stdout, /passed \(0 files\)/);
});

test('style rules match their glob at any depth, and the size and logging checks report a remediation', async (t) => {
  const naming = `{"glob": "schemas/**/*.py", "symbol_regex": r"^[A-Z]\\w*Schema$", "check": "class", "hint": "Schema classes end with Schema."},`;
  const component = `{"glob": "routers/*.py", "required": r"router\\s*=", "hint": "Router modules define router."},`;
  const w = await workspace(t, LINT_SCRIPTS, { NAMING_RULES_LIST: naming, COMPONENT_RULES_LIST: component, MAX_FILE_LINES: '5' });
  const style = (...files) => w.py(['scripts/check_style.py', ...files]).stdout;
  for (const path of ['schemas/user.py', 'schemas/v1/user.py', 'schemas/v1/deep/user.py', 'src/app/schemas/user.py']) {
    await w.put(path, 'class User:\n    pass\n');
    assert.match(style(path), /Class 'User' does not match/, path);
  }
  await w.put('other/user.py', 'class User:\n    pass\n');
  assert.match(style('other/user.py'), /passed/);
  await w.put('src/routers/users.py', 'x = 1\n');
  assert.match(style('src/routers/users.py'), /Required pattern missing/);
  await w.put('src/routers/nested/users.py', 'x = 1\n');
  assert.match(style('src/routers/nested/users.py'), /passed/, '* stays inside one directory');

  await w.put('src/long.py', 'x = 1\n'.repeat(6) + 'print("é")\n');
  const long = style(join(w.root, 'src/long.py'));
  assert.match(long, /File is 7 lines, ceiling is 5/);
  assert.match(long, /Banned logging call: print\(\)/);
  assert.match(long, /REMEDIATION: use structured logging/);
});
