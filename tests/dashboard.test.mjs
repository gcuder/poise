import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, writeFile, rm, realpath, utimes } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { repo, generate, skill, configure, poiseCli } from './fixtures.mjs';
import { inline, parse } from '../dashboard/poise_dashboard/static/markdown.js';
import { choices, criteria, decided, href, join as joinWords, lifeOf, listed, nameOf, newest, numberOf, ordered, partsOf, register, relations, resolve, split, story, toCheck } from '../dashboard/poise_dashboard/static/model.js';

// The dashboard's server in front of a generated repo. Plain HTTP plays the page.
const MARKERS = ['POISE_AGENT', 'CLAUDECODE', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'CODEX_THREAD_ID', 'SSH_CONNECTION', 'CLAUDE_PROJECT_DIR'];
const PLAN = `---
type: Exec Plan
title: Add search
description: Find orders by any word.
tags: [search]
---

# Add search

## Summary

Find orders by any word.

\`\`\`poise-figure
<p data-part="Before">number</p><p data-part="After">word</p>
\`\`\`

## Approach

Use the database.

\`\`\`poise-figure
<p data-part="Orders API">api</p><p data-part="Query">query</p>
\`\`\`

## Decisions

| Question | Choice | Why | Rejected |
|----------|--------|-----|----------|
| Where | Postgres | No new service | Elasticsearch |

## Steps

- [x] one
  - files: \`a\`
- [ ] two

## Verification

- \`make test\`

## Decision log

| Date | Decision | Rationale |
|------|----------|-----------|
`;

async function workspace(t, config = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "poise dashboard '")));
  const children = new Set();
  t.after(async () => {
    for (const child of children) child.kill('SIGKILL');
    for (const path of [root, `${root}.config`, `${root}.trees`]) await rm(path, { recursive: true, force: true, maxRetries: 3 });
  });
  await generate(root, { plan_gate: { review: true }, ...config });
  const put = async (path, content) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  const env = { ...process.env, XDG_CONFIG_HOME: `${root}.config`, PYTHONPATH: join(repo, 'dashboard'), PYTHONDONTWRITEBYTECODE: '1' };
  for (const name of MARKERS) delete env[name];
  const start = async (extra = {}, args = [root]) => {
    const child = spawn('python3', ['-m', 'poise_dashboard', ...args, '--no-browser'], { cwd: dirname(root), env: { ...env, ...extra } });
    children.add(child);
    let text = '', errors = '';
    child.stderr.on('data', (chunk) => { errors += chunk; });
    const link = await new Promise((done, fail) => {
      child.stdout.on('data', (chunk) => { text += chunk; const found = /http:\S+/.exec(text); if (found && text.includes('Ctrl-C')) done(found[0]); });
      child.on('close', () => fail(new Error(`the dashboard ended: ${errors}`)));
    });
    // It opens on the projects. Calls without a leading / are for the repository of this workspace.
    const url = new URL(link), token = url.hash.slice(1), at = `/p/${createHash('sha256').update(root).digest('hex').slice(0, 12)}/`;
    const call = (path, body, headers = {}) => new Promise((done, fail) => {
      const data = body && JSON.stringify(body);
      const req = request({ host: '127.0.0.1', port: url.port, path: path.startsWith('/') ? path : at + path, method: body ? 'POST' : 'GET',
        headers: { 'X-Poise-Token': token, ...(data && { 'Content-Length': Buffer.byteLength(data) }), ...headers } }, (res) => {
        const parts = [];
        res.on('data', (chunk) => parts.push(chunk));
        res.on('end', () => {
          const answer = Buffer.concat(parts).toString();
          done({ status: res.statusCode, headers: res.headers, text: answer, get json() { return JSON.parse(answer); } });
        });
      });
      req.on('error', fail);
      req.end(data);
    });
    const stop = () => new Promise((done) => { child.on('exit', done); child.kill('SIGTERM'); });
    return { call, text, at, opens: url.pathname, port: url.port, stop };
  };
  const git = (cwd, ...args) => {
    const done = spawnSync('git', ['-c', 'user.name=Mara', '-c', 'user.email=mara@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' });
    assert.equal(done.status, 0, done.stderr);
    return done.stdout;
  };
  return { root, put, env, start, git, config: async () => JSON.parse(await readFile(join(root, 'poise.json'), 'utf8')) };
}

test('dashboard: only its own page with the link gets answers', async (t) => {
  const w = await workspace(t), { call, port } = await w.start();
  for (const path of ['/api/projects', 'api/repository', 'api/quality', 'api/image?path=a.png', 'review/add-search/api/review'])
    assert.equal((await call(path, undefined, { 'X-Poise-Token': 'wrong' })).status, 403, path);
  assert.equal((await call('api/settings', { changes: [] }, { 'X-Poise-Token': '' })).status, 403);
  assert.equal((await call('/', undefined, { Host: `evil.example:${port}` })).status, 403);
  assert.equal((await call('/api/projects', undefined, { Origin: 'https://evil.example' })).status, 403);
  const page = await call('/', undefined, { 'X-Poise-Token': '' });
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /default-src 'none'; script-src 'self'/);
  // Pictures from the repository, and nothing else from it or around it.
  await w.put('docs/shot.png', 'picture');
  await w.put('.env', 'SECRET=1');
  assert.equal((await call('api/image?path=docs/shot.png')).text, 'picture');
  for (const path of ['api/image?path=.env', 'api/image?path=../../etc/passwd', 'api/image?path=/etc/passwd', '/../server.py', '/%2e%2e/server.py', 'review/%2e%2e/api/review'])
    assert.notEqual((await call(path)).status, 200, path);
});

test('dashboard: documents, plans and findings are what the harness reports', async (t) => {
  const w = await workspace(t), { call } = await w.start();
  const stamp = async () => (await call('/api/projects')).json.projects[0].checkouts[0].stamp, before = await stamp();
  await w.put('app/db/models.py', 'from app.api import routes\nprint("x")\n');
  await w.put('app/services/pay.py', 'from app.db import models\n');
  await w.put('docs/exec-plans/active/add-search.md', PLAN);
  await w.put('docs/references/broken.md', '---\ntype: Reference\ntitle: Broken\ndescription: A page.\n---\n\nSee [gone](gone.md).\n');
  const seen = (await call('api/repository')).json, checks = (await call('api/quality')).json;
  assert.notEqual(seen.stamp, before);
  assert.equal(await stamp(), seen.stamp);
  assert.equal(seen.view_only, false);
  const plan = seen.plans.find((item) => item.slug === 'add-search');
  assert.deepEqual(plan.steps.map((step) => step.done), [true, false]);
  assert.ok(seen.documents.some((doc) => doc.path === 'docs/architecture.md' && doc.kind === 'concept'));

  assert.deepEqual(checks.layers.map((layer) => layer.name), ['db', 'services', 'api']);
  const wrong = checks.boundaries.violations;
  assert.deepEqual(wrong.map(({ path, line }) => [path, line]), [['app/db/models.py', 1]]);
  assert.ok(wrong[0].text && wrong[0].fix);
  assert.deepEqual(checks.imports.map(({ from, to, allowed }) => [from, to, allowed]), [['db', 'api', false], ['services', 'db', true]]);
  assert.deepEqual(checks.style.violations.map((item) => item.path), ['app/db/models.py']);
  assert.ok(checks.docs.flatMap((group) => group.findings).some((item) => item.code === 'BROKEN_LINK' && item.path === 'docs/references/broken.md'));

  // slop-guard is off until a group is named; then its findings are listed with the others.
  assert.deepEqual(checks.slop, { on: false, groups: '', files: 0, violations: [], notes: [] });
  await w.put('app/services/load.py', 'from typing import Any\n\n\ndef load(payload: Any) -> int:\n    return 1\n');
  await configure(w.root, (c) => { c.slop_guard = { python: { groups: ['evidence'], ignore: [], options: {} }, typescript: { groups: [], ignore: [], options: {} } }; });
  assert.match((await call('api/quality')).json.slop.notes[0], /^Its rules are not in scripts\/slop_guard\/ yet/);
  assert.equal(poiseCli(w.root, 'upgrade').status, 0);
  const slop = (await call('api/quality')).json.slop;
  assert.deepEqual([slop.on, slop.groups, slop.notes], [true, 'Python: evidence', []]);
  assert.deepEqual(slop.violations.map(({ path, line, text }) => [path, line, text]), [['app/services/load.py', 4, '`no-any-parameters` Parameter `payload` leaves input unparsed.']]);
  assert.match(slop.violations[0].fix, /^Accept a named domain type/);
});

test('dashboard: a setting is checked, compared, and saved only if the file is still the same', async (t) => {
  const w = await workspace(t, { own_key: { kept: true } }), { call } = await w.start();
  const look = async (...changes) => (await call('api/settings/preview', { changes })).json;
  const lines = { path: 'style.max_file_lines', value: 250 };

  const preview = await look(lines);
  assert.deepEqual(preview.problems, {});
  assert.deepEqual(preview.diff.filter((line) => /^[-+]/.test(line)).map((line) => line.replace(/\s+/g, ' ')), ['- "max_file_lines": 400,', '+ "max_file_lines": 250,']);
  assert.equal(JSON.parse(preview.text).style.max_file_lines, 250, 'the whole file, as it would be saved');
  assert.equal(preview.upgrade, false);
  assert.equal((await look({ path: 'plan_gate.review', value: false })).upgrade, true);
  assert.equal((await w.config()).style.max_file_lines, 400, 'a preview writes nothing');

  assert.equal((await call('api/settings', { changes: [lines], digest: preview.digest })).status, 200);
  const saved = await w.config();
  assert.equal(saved.style.max_file_lines, 250);
  assert.deepEqual(saved.own_key, { kept: true });
  // The comparison is now old.
  assert.equal((await call('api/settings', { changes: [lines], digest: preview.digest })).status, 409);

  const invalid = await look({ path: 'layers', value: ['services', 'api'] });
  assert.deepEqual(Object.keys(invalid.problems), ['restricted_packages.0.allowed_layers']);
  assert.equal((await call('api/settings', { changes: [{ path: 'layers', value: ['services', 'api'] }], digest: invalid.digest })).status, 400);
  assert.equal((await call('api/settings/preview', { changes: [{ path: 'poise_version', value: '9' }] })).status, 400);
  assert.equal((await call('api/settings', [1])).status, 400);
  assert.deepEqual(await w.config(), saved);

  // A gap that was there before does not stand in the way of another setting.
  await writeFile(join(w.root, 'poise.json'), JSON.stringify({ ...saved, forbidden_packages: [{ package: 'x' }] }));
  assert.deepEqual((await look({ path: 'plan_gate.threshold', value: 3 })).problems, {});
  await writeFile(join(w.root, 'poise.json'), '{ broken');
  assert.equal((await call('api/settings/preview', { changes: [lines] })).status, 409);
  assert.ok((await call('api/repository')).json.config_problem);
});

test('dashboard: what the settings page accepts, poise accepts', async (t) => {
  const w = await workspace(t);
  const good = await w.config();
  const cases = [{}, { agents: ['nobody'] }, { layers: 'db' }, { layers: [1] }, { layers: ['api'] }, { restricted_packages: [{ package: 'x' }] },
    { forbidden_packages: [{ package: 'x' }] }, { style: { ...good.style, banned_logging: [{ pattern: '(' }] } },
    { plan_gate: { ...good.plan_gate, review: 'yes' } }, { checks: [{ command: 'ruff' }] },
    { slop_guard: 'on' }, { slop_guard: { groups: ['evidence'] } }, { slop_guard: { python: { groups: ['effect'] } } }, { slop_guard: { typescript: { groups: 'evidence' } } },
    { slop_guard: { python: { groups: [], ignore: 'no-bare-except' } } }, { slop_guard: { typescript: { groups: [], options: { 'no-long-method': 30 } } } },
    { slop_guard: { python: 'evidence' } }, { slop_guard: { python: { groups: ['smells'] }, tests: 'yes' } }].map((change) => ({ ...good, ...change }));
  const script = `import json, sys
sys.path[:0] = [${JSON.stringify(join(skill, 'scripts'))}]
import poise
from poise_dashboard import settings
print(json.dumps([[bool(poise.problems(c)), bool(settings.problems(c))] for c in json.load(sys.stdin)]))`;
  const result = spawnSync('python3', ['-c', script], { encoding: 'utf8', env: w.env, input: JSON.stringify(cases) });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), cases.map((_, n) => [n > 0, n > 0]));
});

test('dashboard: a plan is sent, commented and approved like in the review tab', async (t) => {
  const w = await workspace(t), { call } = await w.start();
  await w.put('docs/exec-plans/active/add-search.md', PLAN);
  const at = 'review/add-search/';
  assert.equal((await call(`${at}api/review`)).status, 404);
  assert.equal((await call(`${at}api/submit`, { again: true })).status, 200);
  const page = await call(at);
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'self'/);
  assert.doesNotMatch(page.text, /["'`]\/api\/|__NONCE__|__FONTS__/, 'every call stays under the plan\'s own path');
  const view = (await call(`${at}api/review`)).json;
  assert.equal((await call(`${at}api/decide`, { digest: 'old', decision: 'approved', comments: [], general: '' })).status, 409);
  assert.equal((await call(`${at}api/decide`, { digest: view.digest, decision: 'approved', comments: [], general: '' })).status, 200);
  const [plan] = (await call('api/repository')).json.plans;
  assert.equal(plan.review.approval, 'approved');
});

test('dashboard: a plan shows the files it changes, by layer', async (t) => {
  const w = await workspace(t), { call } = await w.start();
  await w.put('app/db/models.py', 'x = 1\n');
  await w.put('app/db/old.py', 'x = 1\n');
  const list = (text) => PLAN.replace('## Steps', `## Changes\n\n${text}\n\n## Steps`);
  await w.put('docs/exec-plans/active/whole.md', list('- `app/db/models.py`: add a column; the new\n  one is `word`\n- `app/services/find.py`, `tests/test_find.py`: the search\n- `app/db/old.py`: removed\n- `app/api/find.py` — New route'));
  await w.put('docs/exec-plans/active/partly.md', list('Mostly small things.\n\n- `app/db/models.py`: add a column\n- Tidy the `README.md`\n- `../outside.py`: no\n- `make test`: no'));
  await w.put('docs/exec-plans/active/none.md', PLAN);
  await w.put('docs/exec-plans/completed/done.md', list('- `app/db/gone.py`: add a column\n- `app/db/made.py`: new'));
  const { plans } = (await call('api/repository')).json, of = (slug) => plans.find((plan) => plan.slug === slug).changes;
  assert.deepEqual(of('whole').files.map(({ path, state, home }) => [path, state, home]), [['app/db/models.py', 'changed', 'db'], ['app/services/find.py', 'new', 'services'],
    ['tests/test_find.py', 'new', null], ['app/db/old.py', 'removed', 'db'], ['app/api/find.py', 'new', 'api']]);
  assert.equal(of('whole').files[0].note, 'add a column; the new one is `word`');
  assert.equal(of('whole').whole, true);
  // What is not a list of files stays as it was written.
  assert.deepEqual([of('partly').files.map((file) => file.path), of('partly').whole], [['app/db/models.py'], false]);
  assert.deepEqual(of('none').files, []);
  // A file of a completed plan may have moved since: that does not make it new.
  assert.deepEqual(of('done').files.map((file) => file.state), ['changed', 'new']);
});

test('dashboard: a plan keeps its review rounds, approval and commits after it is completed', async (t) => {
  const w = await workspace(t), { call } = await w.start();
  const git = (...args) => w.git(w.root, ...args);
  const active = 'docs/exec-plans/active/add-search.md', completed = 'docs/exec-plans/completed/add-search.md', at = 'review/add-search/';
  const plan = async () => (await call('api/repository')).json.plans.find((item) => item.slug === 'add-search');
  git('init', '-q');
  await w.put(active, PLAN);
  await w.put('app/db/find.py', 'x = 1\n');
  assert.deepEqual([(await plan()).commits, (await plan()).review.rounds], [[], []]);
  git('add', active, 'app/db/find.py'); git('commit', '-qm', 'feat: first step');
  const decide = async (decision, comments) => {
    assert.equal((await call(`${at}api/submit`, { again: true })).status, 200);
    const { digest } = (await call(`${at}api/review`)).json;
    assert.equal((await call(`${at}api/decide`, { digest, decision, comments, general: '' })).status, 200);
  };
  await decide('changes_requested', [{ target: 'decision:1', comment: 'Why not MySQL?' }]);
  await w.put(active, PLAN.replace('No new service', 'We run it already'));
  await decide('approved', []);
  await w.put(completed, await readFile(join(w.root, active), 'utf8'));
  await rm(join(w.root, active));
  git('add', '-A', 'docs/exec-plans'); git('commit', '-qm', 'feat: last step');

  const now = await plan();
  assert.equal(now.active, false);
  assert.deepEqual(now.review.rounds.map((round) => [round.revision, round.status, round.comments.map((item) => item.comment)]), [[1, '', ['Why not MySQL?']], [2, 'approved', []]]);
  assert.ok(now.approved.by && now.approved.at);
  assert.deepEqual(now.commits.map((commit) => commit.subject), ['feat: last step', 'feat: first step']);
  assert.equal(now.commits[1].count, 2, 'code files of the commit count too');
  assert.deepEqual(story({ commits: [{ at: '2026-01-03T00:00:00Z' }], approved: { at: '2026-01-02T00:00:00Z' }, review: { rounds: [{ at: '2026-01-01T00:00:00Z' }] } }).map((event) => event.kind), ['sent', 'approved', 'commit']);
  // In a copied folder the files of the rounds are new. The rounds keep their order.
  await utimes(join(w.root, '.poise/reviews/add-search/r1.md'), 4e9, 4e9);
  const { rounds } = (await plan()).review;
  assert.ok(rounds[0].at <= rounds[1].at, JSON.stringify(rounds.map((round) => round.at)));
  // Without .poise, as on another machine, the rest is still there.
  await rm(join(w.root, '.poise/reviews'), { recursive: true });
  const other = await plan();
  assert.deepEqual([other.review.rounds, other.commits.length, Boolean(other.approved)], [[], 2, true]);
});

test('dashboard: specs and decisions say where they stand, in the words of OKF 0.3 and of older harnesses', async (t) => {
  const w = await workspace(t), { call } = await w.start();
  const write = (path, type, meta, body = 'Text.') => w.put(`docs/${path}`, `---\ntype: ${type}\ntitle: ${path.split('/').at(-1).slice(0, -3)}\ndescription: About it.\n${meta}\n---\n\n# Title\n\n${body}\n`);
  const before = (await call('/api/projects?wait=1')).json.projects[0].checkouts[0].documents;
  for (const [name, meta, body] of [
    ['0101-plain', 'generated:\n  at: 2026-01-01T00:00:00Z'], ['0102-proposed', 'status: draft'], ['0103-gone', 'status: deprecated\nsuperseded_by: 0101-plain.md'],
    ['0104-from-root', 'status: deprecated\nsuperseded_by: /decisions/0101-plain.md'], ['0105-old-gone', 'status: stable\ndecision_status: superseded', '> Superseded by [ADR 101](0101-plain.md): simpler.'],
    ['0106-old-accepted', 'status: draft\ndecision_status: accepted'], ['0107-strange', 'status: parked'], ['0108-outside', 'status: deprecated\nsuperseded_by: ../../AGENTS.md'],
    ['0109-still-stands', 'superseded_by: 0101-plain.md'], ['0110-nobody', 'stale_after: next spring'],
  ]) await write(`decisions/${name}.md`, 'Decision', meta, body);
  await write('product-specs/search.md', 'Product Spec', 'stale_after: "2020-01-01"\nsources:\n  - resource: https://example.com/a\n    title: The request\n  - https://example.com/b', 'See [it](../decisions/0101-plain.md).\n\n## Acceptance criteria\n\n- [x] one\n- [ ] two');
  const repo = (await call('api/repository')).json, of = (name) => repo.documents.find((doc) => doc.path.includes(name)), says = (name) => lifeOf(of(name)).label;
  assert.deepEqual(['0101', '0102', '0103', '0104', '0105', '0106', '0107', '0108', '0109', '0110', 'search.md'].map(says),
    ['In force', 'Proposed', 'Replaced', 'Replaced', 'Replaced', 'In force', 'parked', 'No longer in force', 'In force', 'Check is due', 'Check is due']);
  for (const name of ['0103', '0104', '0105']) assert.equal(of(name).superseded_by, 'docs/decisions/0101-plain.md', name);
  assert.deepEqual(of('search.md').sources.map((item) => [item.resource, item.title]), [['https://example.com/a', 'The request'], ['https://example.com/b', '']]);
  const met = criteria(of('search.md'));
  assert.deepEqual([met.done, met.total], [1, 2]);

  const about = relations(repo, of('0101')), paths = (docs) => docs.map((doc) => doc.path.replace(/^.*\//, '').slice(0, 4)).sort();
  assert.deepEqual([paths(about.before), paths(about.specs), paths(about.decisions)], [['0103', '0104', '0105'], ['sear'], []], 'what it replaces is not listed twice');
  assert.equal(relations(repo, of('0105')).next.path, 'docs/decisions/0101-plain.md');
  assert.deepEqual(toCheck(repo, 'decisions').map(nameOf).sort(), ['0102-proposed', '0110-nobody']);
  assert.equal(href(repo, 'docs/product-specs/search.md', 'x'), '#/specs/docs/product-specs/search.md?at=x');
  // The list of projects counts like the pages do.
  const { documents } = await until('the counts', async () => { const [checkout] = (await call('/api/projects?wait=1')).json.projects[0].checkouts; return checkout.documents.specs > before.specs && checkout; });
  const current = (page) => listed(repo, page).filter((doc) => doc.standing !== 'deprecated').length;
  assert.deepEqual(documents, { specs: current('specs'), decisions: current('decisions'), check: ['specs', 'decisions', 'docs'].flatMap((page) => toCheck(repo, page)).length });
});

test('dashboard: a decision starts with what was decided, and nothing of it gets lost', () => {
  const doc = (body, more = {}) => ({ path: 'docs/decisions/0002-x.md', type: 'Decision', title: 'ADR 0002: X', description: 'The short of it.', body, extra: {}, generated: { at: '' }, ...more });
  const titles = (given) => ordered(given).map((part) => part.title);
  const whole = doc('# ADR 0002: X\n\nThe short of it.\n\n> Superseded by [ADR 3](0003-y.md).\n\nA remark.\n\n## Context\n\na\n\n## Decision\n\nb\n\n### Detail\n\nc\n\n## Notes\n\nd\n\n## Alternatives considered\n\ne\n\n## What not to do\n\n- f\n', { superseded_by: 'docs/decisions/0003-y.md' });
  assert.deepEqual(titles(whole), ['', 'Decision', 'What not to do', 'Context', 'Notes', 'Alternatives considered']);
  assert.deepEqual(partsOf(whole)[0].blocks.map((block) => block.text), ['A remark.'], 'the page says the description and the successor itself');
  assert.deepEqual(titles(doc('# X\n\n## Context\n\na\n\n## Choice\n\nb\n')), ['Context', 'Choice'], 'without that section it stays as written');
  assert.deepEqual([numberOf(whole), numberOf(doc('', { title: 'X' })), numberOf(doc('', { title: 'X', path: 'docs/decisions/x.md' }))], ['ADR 0002', 'ADR 0002', '']);
  assert.equal(criteria(doc('## Acceptance criteria\n\n- [ ] a\n')), null, 'criteria belong to specs');
  const at = (path, when) => doc('', { path, generated: { at: when } });
  assert.deepEqual(newest([at('a/0002-b.md', '2026-01-01'), at('a/0010-c.md', '2026-01-01'), at('a/0001-a.md', '2026-02-01')]).map((item) => item.path), ['a/0001-a.md', 'a/0010-c.md', 'a/0002-b.md']);
});

test('dashboard: decisions are read from the plans', () => {
  const read = (body) => decided({ documents: [{ path: 'p.md', body }] }, { path: 'p.md' });
  const entries = read('# T\n\n## Decisions\n\n| Question | Choice | Why | Rejected |\n|---|---|---|---|\n| Where? | `pg` | Runs already | - |\n|  |  |  |  |\n\n## Steps\n\n| Question | Choice |\n|---|---|\n| no | no |\n\n## Decision log\n\n| Date | Decision | Rationale |\n|---|---|---|\n| 2026-01-02 | Later | Because |\n');
  assert.deepEqual(entries, [{ question: 'Where?', choice: '`pg`', why: 'Runs already', rejected: '', date: '', later: false }, { question: '', choice: 'Later', why: 'Because', rejected: '', date: '2026-01-02', later: true }]);
  assert.deepEqual(read('# T\n\n## Decisions\n\nNone.\n'), []);
  const plan = (path) => ({ path, active: false }), body = '## Decisions\n\n| Question | Choice |\n|---|---|\n| Where? | pg |\n', written = (path, at) => ({ path, body, generated: { at } });
  assert.deepEqual(choices({ plans: [plan('a.md'), plan('b.md')], documents: [written('a.md', '2026-01-01'), written('b.md', '2026-02-01')] }).map(({ plan }) => plan.path), ['b.md', 'a.md']);
});

// An agent's MCP server, with a browser that only writes down the links it is given.
async function submit(w, t, root = w.root) {
  const links = join(root, '.poise/links'), browser = join(root, 'browser.sh');
  await writeFile(browser, `#!/bin/sh\nprintf '%s\\n' "$1" >> "${links}"\n`, { mode: 0o755 });
  const child = spawn('python3', [join(root, 'scripts/plan_review.py')], { cwd: root, env: { ...w.env, BROWSER: `"${browser}" %s`, POISE_REVIEW_WAIT: '25' } });
  t.after(() => child.kill('SIGKILL'));
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'review_plan', arguments: { path: 'add-search' } } })}\n`);
  const answer = new Promise((done) => { let text = ''; child.stdout.on('data', (chunk) => { text += chunk; if (text.includes('\n')) done(JSON.parse(JSON.parse(text).result.content[0].text)); }); });
  return { answer, links: async () => (await readFile(links, 'utf8').catch(() => '')).split('\n').filter(Boolean) };
}
const until = async (what, check) => {
  for (let i = 0; i < 300; i++) { const found = await check(); if (found) return found; await new Promise((done) => setTimeout(done, 50)); }
  throw new Error(`waited too long for: ${what}`);
};

test('dashboard: an open dashboard shows the plan an agent submits, and no second tab opens', async (t) => {
  const w = await workspace(t), { call, stop } = await w.start();
  await w.put('docs/exec-plans/active/add-search.md', PLAN);
  assert.equal((await call('/api/projects?free=1')).json.show, null);
  const agent = await submit(w, t);
  const show = await until('the request', async () => (await call('/api/projects?free=1')).json.show);
  assert.equal(show.slug, 'add-search');
  const { version, digest } = (await call('review/add-search/api/review')).json;
  const following = call(`review/add-search/api/wait?version=${version}`); // as the page does while it is open
  await new Promise((done) => setTimeout(done, 1000));
  await call('review/add-search/api/decide', { digest, decision: 'approved', comments: [], general: '' });
  await following;
  assert.equal((await agent.answer).status, 'approved');
  assert.deepEqual(await agent.links(), []);
  await stop();
  await assert.rejects(readFile(join(w.root, '.poise/dashboard')), 'a stopped dashboard is not asked again');
});

test('dashboard: a tab opens as before when the dashboard is hidden, view only, or stopped during the review', async (t) => {
  await Promise.all([
    async () => { // running, but its page never said that it is on screen
      const w = await workspace(t), { call } = await w.start();
      await w.put('docs/exec-plans/active/add-search.md', PLAN);
      await call('/api/projects');
      const agent = await submit(w, t);
      await until('a tab', async () => (await agent.links()).length);
    },
    async () => {
      const w = await workspace(t), { call } = await w.start({ CLAUDECODE: '1' });
      await w.put('docs/exec-plans/active/add-search.md', PLAN);
      await call('/api/projects?free=1');
      const agent = await submit(w, t);
      await until('a tab', async () => (await agent.links()).length);
    },
    async () => {
      const w = await workspace(t), { call, stop } = await w.start();
      await w.put('docs/exec-plans/active/add-search.md', PLAN);
      await call('/api/projects?free=1');
      const agent = await submit(w, t);
      await until('the request', async () => (await call('/api/projects?free=1')).json.show);
      const { version } = (await call('review/add-search/api/review')).json;
      call(`review/add-search/api/wait?version=${version}`).catch(() => {}); // ends with the server
      await new Promise((done) => setTimeout(done, 1000));
      assert.deepEqual(await agent.links(), []);
      await stop();
      await until('a tab', async () => (await agent.links()).length);
    },
  ].map((run) => run()));
});

test('dashboard: a page that is still asking while the dashboard stops does not bring it back', async (t) => {
  const w = await workspace(t);
  await w.put('.poise/reviews/add-search/state.json', '{}');
  // The long poll of a page runs on a thread of its own, and can say "I show this" once more after the dashboard left.
  const late = spawnSync('python3', ['-c', `
import sys
from pathlib import Path
from poise_dashboard.projects import Checkout, Projects
projects, checkout = Projects(None, False), Checkout(Path(sys.argv[1]))
projects.watching(checkout, "add-search")
assert checkout.presence.exists(), "shown while it runs"
projects.leave()
projects.watching(checkout, "add-search")
projects.offer()
assert not checkout.presence.exists(), "a stopped dashboard stays gone, so the agent opens a tab"
`, w.root], { encoding: 'utf8', env: w.env });
  assert.equal(late.status, 0, late.stderr);
});

test('dashboard: started by an agent, it only shows things', async (t) => {
  const w = await workspace(t), { call, text } = await w.start({ CLAUDECODE: '1' });
  await w.put('docs/exec-plans/active/add-search.md', PLAN);
  assert.match(text, /view only/);
  assert.equal((await call('api/repository')).json.view_only, true);
  const change = { changes: [{ path: 'plan_gate.review', value: false }] }, { digest } = (await call('api/settings/preview', change)).json;
  assert.equal((await call('api/settings', { ...change, digest })).status, 403);
  for (const action of ['submit', 'draft', 'decide']) assert.equal((await call(`review/add-search/api/${action}`, { decision: 'approved' })).status, 403);
  assert.equal((await w.config()).plan_gate.review, true);
});

test('dashboard: a worktree shows up by itself, with the plans that are its own', async (t) => {
  const w = await workspace(t), { call, at, opens } = await w.start(), tree = `${w.root}.trees/gift cards`, active = 'docs/exec-plans/active';
  for (const name of ['left-alone', 'worked-on', 'sent-here']) await w.put(`${active}/${name}.md`, PLAN);
  w.git(w.root, 'init', '-q', '-b', 'main'); w.git(w.root, 'add', '-A'); w.git(w.root, 'commit', '-qm', 'feat: the plans');
  const project = async () => { const { projects } = (await call('/api/projects?wait=1&free=1')).json; assert.equal(projects.length, 1); return projects[0]; };
  w.git(w.root, 'worktree', 'add', '-q', '-b', 'feature/gift-cards', tree);
  const [main, found] = await until('the worktree', async () => { const { checkouts } = await project(); return checkouts.length === 2 && checkouts; });
  assert.deepEqual([at, opens], [`/p/${main.id}/`, '/'], 'started in a repository, it still opens on the projects');
  assert.deepEqual([main.main, main.branch, main.harness, main.plans.length], [true, 'main', true, 3]);
  assert.deepEqual([found.main, found.branch, found.folder, found.path, found.harness, found.plans], [false, 'feature/gift-cards', 'gift cards', await realpath(tree), true, []]);

  // A plan is its own once somebody changes, writes or submits one there.
  const text = await readFile(join(tree, active, 'worked-on.md'), 'utf8');
  await writeFile(join(tree, active, 'worked-on.md'), text.replace('- [ ] two', '- [x] two'));
  await writeFile(join(tree, active, 'written-here.md'), PLAN);
  assert.equal((await call(`/p/${found.id}/review/sent-here/api/submit`, { again: true })).status, 200);
  const own = async () => (await project()).checkouts.find((item) => item.id === found.id)?.plans.map((plan) => plan.slug).sort();
  assert.deepEqual(await own(), ['sent-here', 'worked-on', 'written-here']);
  const { plans, worktree, branch } = (await call(`/p/${found.id}/api/repository`)).json;
  assert.deepEqual([worktree, branch, plans.filter((plan) => plan.copy).map((plan) => plan.slug)], [true, 'feature/gift-cards', ['left-alone']]);
  // Work on the main branch does not make an old copy news.
  await w.put(`${active}/left-alone.md`, PLAN.replace('- [ ] two', '- [x] two'));
  w.git(w.root, 'commit', '-qam', 'feat: two');
  assert.deepEqual(await own(), ['sent-here', 'worked-on', 'written-here']);

  // An agent in the worktree is answered from the dashboard that is open for the main checkout.
  await writeFile(join(tree, active, 'add-search.md'), PLAN);
  const agent = await submit(w, t, tree), show = await until('the request', async () => (await call('/api/projects?free=1')).json.show);
  assert.deepEqual([show.id, show.slug], [found.id, 'add-search']);
  const page = `/p/${found.id}/review/add-search/api`, { version, digest } = (await call(`${page}/review`)).json, following = call(`${page}/wait?version=${version}`);
  await call(`${page}/decide`, { digest, decision: 'approved', comments: [], general: '' });
  await following;
  assert.equal((await agent.answer).status, 'approved');
  assert.deepEqual(await agent.links(), []);

  // Finished in the worktree: listed there until the main checkout has it too.
  const finished = async () => (await project()).checkouts.map((item) => item.finished.map((plan) => plan.slug));
  assert.deepEqual(await finished(), [[], []]);
  await mkdir(join(tree, 'docs/exec-plans/completed'), { recursive: true });
  await writeFile(join(tree, 'docs/exec-plans/completed/written-here.md'), PLAN.replace('tags: [search]', 'tags: [search]\ncompleted_at: 2026-01-02T00:00:00Z'));
  await rm(join(tree, active, 'written-here.md'));
  assert.deepEqual([await finished(), await own()], [[[], ['written-here']], ['add-search', 'sent-here', 'worked-on']]);
  w.git(tree, 'add', '-A', 'docs/exec-plans'); w.git(tree, 'commit', '-qm', 'feat: done');
  assert.deepEqual(await finished(), [[], ['written-here']], 'a commit alone does not merge it');
  w.git(w.root, 'merge', '-q', '--no-edit', 'feature/gift-cards');
  await until('the merge', async () => JSON.stringify(await finished()) === '[["written-here"],[]]');

  w.git(w.root, 'worktree', 'remove', '--force', tree);
  await until('it to go', async () => (await project()).checkouts.length === 1);
  const gone = await call(`/p/${found.id}/api/repository`);
  assert.equal(gone.status, 404);
  assert.match(gone.json.error, /no longer there/);
});

test('dashboard: projects are added, remembered and taken off the list', async (t) => {
  const w = await workspace(t), plain = `${w.root}.trees/plain`, list = `${w.root}.config/poise/projects.json`;
  await mkdir(join(plain, 'src'), { recursive: true });
  const all = async (call) => (await call('/api/projects?wait=1')).json.projects, add = (call, path) => call('/api/projects/add', { path });
  const first = await w.start({}, []); // outside of any repository it opens on the list, which is empty
  assert.equal(first.opens, '/');
  assert.deepEqual(await all(first.call), []);
  for (const [path, why] of [['', /full path/], ['shop', /full path/], [`${w.root}/nothing`, /no folder/], [plain, /not a git repository/]]) {
    const answer = await add(first.call, path);
    assert.equal(answer.status, 400, path);
    assert.match(answer.json.error, why);
  }
  w.git(plain, 'init', '-q');
  assert.equal((await add(first.call, ` '${plain}/src' `)).json.path, await realpath(plain), 'any folder inside is enough');
  assert.equal((await add(first.call, join(w.root, 'docs'))).json.path, w.root);
  assert.equal((await add(first.call, w.root)).status, 200);
  assert.deepEqual(JSON.parse(await readFile(list, 'utf8')).projects, [await realpath(plain), w.root]);
  const [ready, bare] = await all(first.call);
  assert.deepEqual([ready.path, ready.checkouts[0].harness, bare.path, bare.checkouts[0].harness], [w.root, true, await realpath(plain), false]);

  // A harness that fails says so, and the others are not held up.
  await w.put('scripts/_plans.py', 'raise SystemExit("broken on purpose")\n');
  await w.put('docs/new.md', '# New\n');
  const problem = await until('the problem', async () => (await all(first.call)).find((item) => item.path === w.root).checkouts[0].problem);
  assert.match(problem, /broken on purpose/);

  const second = await w.start({}, []);
  assert.equal((await all(second.call)).length, 2, 'the list is there the next time');
  assert.equal((await second.call('/api/projects/remove', { path: w.root })).status, 200);
  assert.deepEqual((await all(second.call)).map((item) => item.path), [await realpath(plain)]);
  assert.ok((await w.config()).repo_name, 'nothing in the project is touched');
  assert.equal((await second.call('/api/projects/remove', { path: w.root })).status, 400);
});

test('dashboard: started by an agent, it shows this repository and no other', async (t) => {
  const w = await workspace(t), other = `${w.root}.trees/other`, list = `${w.root}.config/poise/projects.json`;
  await mkdir(other, { recursive: true });
  w.git(other, 'init', '-q');
  await mkdir(dirname(list), { recursive: true });
  await writeFile(list, JSON.stringify({ projects: [other] }));
  const { call } = await w.start({ CLAUDECODE: '1' }), { projects, view_only } = (await call('/api/projects?wait=1')).json;
  assert.deepEqual([view_only, projects.map((item) => item.path)], [true, [w.root]]);
  assert.equal((await call('/api/projects/add', { path: other })).status, 403);
  assert.equal((await call('/api/projects/remove', { path: w.root })).status, 403);
  assert.deepEqual(JSON.parse(await readFile(list, 'utf8')).projects, [other], 'an agent adds nothing to the list');
  const rules = await readFile(join(skill, 'templates/core/scripts/require_plan.py.tmpl'), 'utf8'), own = await readFile(join(repo, 'dashboard/poise_dashboard/__main__.py'), 'utf8');
  const markers = (source) => /AGENT_MARKERS = \(([^)]*)\)/.exec(source)[1].match(/"\w+"/g);
  assert.deepEqual(markers(own), markers(rules));
});

test('dashboard: says what to do where there is no harness', async (t) => {
  const w = await workspace(t), plain = `${w.root}.trees/plain`;
  await mkdir(plain, { recursive: true });
  const run = (extra, ...args) => { const done = spawnSync('python3', ['-m', 'poise_dashboard', ...args], { cwd: plain, encoding: 'utf8', env: { ...w.env, ...extra } }); assert.equal(done.status, 1); return done.stderr; };
  assert.match(run({}, plain), /not a git repository/);
  assert.match(run({}, join(plain, 'nothing')), /not a folder/);
  w.git(plain, 'init', '-q');
  assert.match(run({ CLAUDECODE: '1' }), /generate harness for this repo/);
});

test('dashboard: the command is called poise', async () => {
  const run = (arg) => spawnSync('python3', ['-m', 'poise_dashboard', arg], { encoding: 'utf8', env: { ...process.env, PYTHONPATH: join(repo, 'dashboard'), PYTHONDONTWRITEBYTECODE: '1' } }).stdout;
  const version = /^version: "(.+)"$/m.exec(await readFile(join(skill, 'SKILL.md'), 'utf8'))[1];
  assert.equal(run('--version'), `poise ${version}\n`, 'released together, so they have one number');
  assert.equal(JSON.parse(await readFile(join(repo, '.claude-plugin/plugin.json'), 'utf8')).version, version);
  assert.match(run('--help'), /^usage: poise /);
  assert.match(await readFile(join(repo, 'dashboard/pyproject.toml'), 'utf8'), /\[project\.scripts\]\npoise = "poise_dashboard\.__main__:main"/);
});

test('dashboard: poise doctor and poise upgrade look after a harness', async (t) => {
  const w = await workspace(t), old = join(w.root, 'scripts/gc_static.py'), before = await readFile(old, 'utf8');
  const run = (args, { env = {}, cwd = join(w.root, 'docs') } = {}) => { const done = spawnSync('python3', ['-m', 'poise_dashboard', ...args], { cwd, encoding: 'utf8', env: { ...w.env, ...env } }); return { code: done.status, out: done.stdout + done.stderr }; };
  const version = (await w.config()).poise_version, set = async (value) => w.put('poise.json', JSON.stringify({ ...await w.config(), poise_version: value }, null, 2));
  assert.match(run(['upgrade']).out, /Nothing to upgrade/);
  await rm(old);
  await set('2.0.0');
  const sick = run(['doctor']);
  assert.equal(sick.code, 1);
  assert.match(sick.out, /missing or out of date: scripts\/gc_static\.py/);
  assert.match(sick.out, /harness is 2\.0\.0, poise is /);
  for (const [args, code] of [[['upgrade', '--dry-run'], 0], [['upgrade'], 1]]) { // nobody is there to agree
    const shown = run(args);
    assert.equal(shown.code, code);
    assert.match(shown.out, /would write[^]*gc_static\.py/);
    await assert.rejects(readFile(old), args.join(' '));
  }
  assert.equal(run(['upgrade', w.root, '--yes'], { cwd: tmpdir() }).code, 0);
  assert.equal(await readFile(old, 'utf8'), before);
  assert.equal((await w.config()).poise_version, version);

  await set('99.0.0');
  const newer = run(['upgrade', '--yes']);
  assert.equal(newer.code, 1);
  assert.match(newer.out, /Update poise first/);
  assert.equal((await w.config()).poise_version, '99.0.0', 'a harness is never taken back to an older poise');
  await rm(join(w.root, 'poise.json'));
  w.git(w.root, 'init', '-q');
  assert.match(run(['upgrade']).out, /from poise 1/);
  await rm(join(w.root, 'scripts'), { recursive: true });
  assert.match(run(['doctor']).out, /generate harness for this repo/);
});

test('dashboard: an installed poise command uses the newest skill of any agent', async (t) => {
  const w = await workspace(t), home = `${w.root}.trees/home`, tool = `${w.root}.trees/tool`, mine = join(home, '.codex/skills/poise');
  await mkdir(tool, { recursive: true });
  await cp(join(repo, 'dashboard/poise_dashboard'), join(tool, 'poise_dashboard'), { recursive: true });
  const run = () => { const done = spawnSync('python3', ['-m', 'poise_dashboard', 'doctor', w.root], { cwd: tool, encoding: 'utf8', env: { ...w.env, PYTHONPATH: tool, HOME: home, CODEX_HOME: '', PI_CODING_AGENT_DIR: '' } }); return done.stdout + done.stderr; };
  await mkdir(home, { recursive: true });
  assert.match(run(), /not installed for any agent[^]*npx poise-harness@latest/);
  await cp(skill, mine, { recursive: true });
  await cp(skill, join(home, '.claude/skills/poise'), { recursive: true });
  const about = await readFile(join(mine, 'SKILL.md'), 'utf8');
  await writeFile(join(mine, 'SKILL.md'), about.replace(/^(\s*version:\s*"?)[\d.]+/m, '$19.10.0'));
  await writeFile(join(home, '.claude/skills/poise/SKILL.md'), about.replace(/^(\s*version:\s*"?)[\d.]+/m, '$19.9.0'));
  assert.ok(run().includes(`poise 9.10.0 from ${await realpath(mine)}`) || run().includes(`poise 9.10.0 from ${mine}`), run());
});

test('dashboard: reads the Markdown that docs are written in', () => {
  const [list] = parse('- [x] one\n  - inner\n- [ ] two\n');
  assert.deepEqual(list.items.map((item) => item.task), [true, false]);
  assert.equal(list.items[0].blocks[1].kind, 'list');
  assert.deepEqual(parse('<!-- hidden -->\n# A `b` c\n\n# A `b` c').map((block) => block.id), ['a-b-c', 'a-b-c-1']);
  assert.deepEqual(parse('| a | b |\n|---|---|\n| x \\| y | `z` |')[0].rows, [['x | y', '`z`']]);
  assert.equal(parse('```html\n<!-- shown -->\n```')[0].text, '<!-- shown -->');
  assert.deepEqual(inline('**a** `__b__` <script>').map((token) => token.kind), ['strong', 'text', 'code', 'text']);
  // Text like this can take a careless pattern minutes.
  const began = Date.now();
  for (const text of ['*a '.repeat(3000), '['.repeat(3000), '`'.repeat(3001), '_a'.repeat(3000), '<!--'.repeat(3000), '> '.repeat(5000)]) { parse(text); inline(text); }
  assert.ok(Date.now() - began < 5000, `took ${Date.now() - began} ms`);
});

test('dashboard: links, names and commands', () => {
  assert.equal(nameOf({ kind: 'concept', title: 'ADR 0002: Stripe sits behind one module' }), 'Stripe sits behind one module');
  assert.equal(resolve('docs/specs/a.md', '../architecture.md#layer-model').path, 'docs/architecture.md');
  for (const line of ['ruff format {file}', 'sh -c "a b" ""', 'x "say \\"hi\\""']) assert.equal(joinWords(split(line)), line);
  assert.ok(register('## Known gaps\n\n| Area | Gap | Priority |\n|---|---|---|\n| `a` | b | High |\n').length);
});

test('dashboard: fonts and design kit are the ones the review page uses', async () => {
  const scripts = join(skill, 'templates/core/scripts'), own = join(repo, 'dashboard/poise_dashboard/static');
  assert.equal(await readFile(join(own, 'fonts.css'), 'utf8'), await readFile(join(scripts, 'plan_fonts.css'), 'utf8'));
  const [, kit] = /<style id="kit">\n?([\s\S]*?)<\/style>/.exec(await readFile(join(scripts, 'plan_review.html'), 'utf8'));
  assert.equal((await readFile(join(own, 'kit.css'), 'utf8')).trim(), kit.trim());
});
