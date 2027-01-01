import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath, utimes } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { repo, generate, skill } from './fixtures.mjs';
import { inline, parse } from '../dashboard/poise_dashboard/static/markdown.js';
import { decided, join as joinWords, nameOf, register, resolve, split, story } from '../dashboard/poise_dashboard/static/model.js';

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
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  await generate(root, { plan_gate: { review: true }, ...config });
  const put = async (path, content) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  const env = { ...process.env, PYTHONPATH: join(repo, 'dashboard'), PYTHONDONTWRITEBYTECODE: '1' };
  for (const name of MARKERS) delete env[name];
  const start = async (extra = {}) => {
    const child = spawn('python3', ['-m', 'poise_dashboard', root, '--no-browser'], { cwd: tmpdir(), env: { ...env, ...extra } });
    children.add(child);
    let text = '', errors = '';
    child.stderr.on('data', (chunk) => { errors += chunk; });
    const link = await new Promise((done, fail) => {
      child.stdout.on('data', (chunk) => { text += chunk; const found = /http:\S+/.exec(text); if (found && text.includes('Ctrl-C')) done(found[0]); });
      child.on('close', () => fail(new Error(`the dashboard ended: ${errors}`)));
    });
    const url = new URL(link), token = url.hash.slice(1);
    const call = (path, body, headers = {}) => new Promise((done, fail) => {
      const data = body && JSON.stringify(body);
      const req = request({ host: '127.0.0.1', port: url.port, path, method: body ? 'POST' : 'GET',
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
    return { call, text, port: url.port, stop };
  };
  return { root, put, env, start, config: async () => JSON.parse(await readFile(join(root, 'poise.json'), 'utf8')) };
}

test('dashboard: only its own page with the link gets answers', async (t) => {
  const w = await workspace(t), { call, port } = await w.start();
  for (const path of ['/api/stamp', '/api/repository', '/api/quality', '/api/image?path=a.png', '/review/add-search/api/review'])
    assert.equal((await call(path, undefined, { 'X-Poise-Token': 'wrong' })).status, 403, path);
  assert.equal((await call('/api/settings', { changes: [] }, { 'X-Poise-Token': '' })).status, 403);
  assert.equal((await call('/', undefined, { Host: `evil.example:${port}` })).status, 403);
  assert.equal((await call('/api/stamp', undefined, { Origin: 'https://evil.example' })).status, 403);
  const page = await call('/', undefined, { 'X-Poise-Token': '' });
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /default-src 'none'; script-src 'self'/);
  // Pictures from the repository, and nothing else from it or around it.
  await w.put('docs/shot.png', 'picture');
  await w.put('.env', 'SECRET=1');
  assert.equal((await call('/api/image?path=docs/shot.png')).text, 'picture');
  for (const path of ['/api/image?path=.env', '/api/image?path=../../etc/passwd', '/api/image?path=/etc/passwd', '/../server.py', '/%2e%2e/server.py', '/review/%2e%2e/api/review'])
    assert.notEqual((await call(path)).status, 200, path);
});

test('dashboard: documents, plans and findings are what the harness reports', async (t) => {
  const w = await workspace(t), { call } = await w.start();
  const before = (await call('/api/stamp')).json.stamp;
  await w.put('app/db/models.py', 'from app.api import routes\nprint("x")\n');
  await w.put('app/services/pay.py', 'from app.db import models\n');
  await w.put('docs/exec-plans/active/add-search.md', PLAN);
  await w.put('docs/references/broken.md', '---\ntype: Reference\ntitle: Broken\ndescription: A page.\n---\n\nSee [gone](gone.md).\n');
  const seen = (await call('/api/repository')).json, checks = (await call('/api/quality')).json;
  assert.notEqual(seen.stamp, before);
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
});

test('dashboard: a setting is checked, compared, and saved only if the file is still the same', async (t) => {
  const w = await workspace(t, { own_key: { kept: true } }), { call } = await w.start();
  const look = async (...changes) => (await call('/api/settings/preview', { changes })).json;
  const lines = { path: 'style.max_file_lines', value: 250 };

  const preview = await look(lines);
  assert.deepEqual(preview.problems, {});
  assert.deepEqual(preview.diff.filter((line) => /^[-+]/.test(line)).map((line) => line.replace(/\s+/g, ' ')), ['- "max_file_lines": 400,', '+ "max_file_lines": 250,']);
  assert.equal(preview.upgrade, false);
  assert.equal((await look({ path: 'plan_gate.review', value: false })).upgrade, true);
  assert.equal((await w.config()).style.max_file_lines, 400, 'a preview writes nothing');

  assert.equal((await call('/api/settings', { changes: [lines], digest: preview.digest })).status, 200);
  const saved = await w.config();
  assert.equal(saved.style.max_file_lines, 250);
  assert.deepEqual(saved.own_key, { kept: true });
  // The comparison is now old.
  assert.equal((await call('/api/settings', { changes: [lines], digest: preview.digest })).status, 409);

  const invalid = await look({ path: 'layers', value: ['services', 'api'] });
  assert.deepEqual(Object.keys(invalid.problems), ['restricted_packages.0.allowed_layers']);
  assert.equal((await call('/api/settings', { changes: [{ path: 'layers', value: ['services', 'api'] }], digest: invalid.digest })).status, 400);
  assert.equal((await call('/api/settings/preview', { changes: [{ path: 'poise_version', value: '9' }] })).status, 400);
  assert.equal((await call('/api/settings', [1])).status, 400);
  assert.deepEqual(await w.config(), saved);

  // A gap that was there before does not stand in the way of another setting.
  await writeFile(join(w.root, 'poise.json'), JSON.stringify({ ...saved, forbidden_packages: [{ package: 'x' }] }));
  assert.deepEqual((await look({ path: 'plan_gate.threshold', value: 3 })).problems, {});
  await writeFile(join(w.root, 'poise.json'), '{ broken');
  assert.equal((await call('/api/settings/preview', { changes: [lines] })).status, 409);
  assert.ok((await call('/api/repository')).json.config_problem);
});

test('dashboard: what the settings page accepts, poise accepts', async (t) => {
  const w = await workspace(t);
  const good = await w.config();
  const cases = [{}, { agents: ['nobody'] }, { layers: 'db' }, { layers: [1] }, { layers: ['api'] }, { restricted_packages: [{ package: 'x' }] },
    { forbidden_packages: [{ package: 'x' }] }, { style: { ...good.style, banned_logging: [{ pattern: '(' }] } },
    { plan_gate: { ...good.plan_gate, review: 'yes' } }, { checks: [{ command: 'ruff' }] }].map((change) => ({ ...good, ...change }));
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
  const at = '/review/add-search/';
  assert.equal((await call(`${at}api/review`)).status, 404);
  assert.equal((await call(`${at}api/submit`, { again: true })).status, 200);
  const page = await call(at);
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'self'/);
  assert.doesNotMatch(page.text, /["'`]\/api\/|__NONCE__|__FONTS__/, 'every call stays under the plan\'s own path');
  const view = (await call(`${at}api/review`)).json;
  assert.equal((await call(`${at}api/decide`, { digest: 'old', decision: 'approved', comments: [], general: '' })).status, 409);
  assert.equal((await call(`${at}api/decide`, { digest: view.digest, decision: 'approved', comments: [], general: '' })).status, 200);
  const [plan] = (await call('/api/repository')).json.plans;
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
  const { plans } = (await call('/api/repository')).json, of = (slug) => plans.find((plan) => plan.slug === slug).changes;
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
  const git = (...args) => { const done = spawnSync('git', ['-c', 'user.name=Mara', '-c', 'user.email=mara@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: w.root, encoding: 'utf8' }); assert.equal(done.status, 0, done.stderr); };
  const active = 'docs/exec-plans/active/add-search.md', completed = 'docs/exec-plans/completed/add-search.md', at = '/review/add-search/';
  const plan = async () => (await call('/api/repository')).json.plans.find((item) => item.slug === 'add-search');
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

test('dashboard: decisions are read from the plans', () => {
  const read = (body) => decided({ documents: [{ path: 'p.md', body }] }, { path: 'p.md' });
  const entries = read('# T\n\n## Decisions\n\n| Question | Choice | Why | Rejected |\n|---|---|---|---|\n| Where? | `pg` | Runs already | - |\n|  |  |  |  |\n\n## Steps\n\n| Question | Choice |\n|---|---|\n| no | no |\n\n## Decision log\n\n| Date | Decision | Rationale |\n|---|---|---|\n| 2026-01-02 | Later | Because |\n');
  assert.deepEqual(entries, [{ question: 'Where?', choice: '`pg`', why: 'Runs already', rejected: '', date: '', later: false }, { question: '', choice: 'Later', why: 'Because', rejected: '', date: '2026-01-02', later: true }]);
  assert.deepEqual(read('# T\n\n## Decisions\n\nNone.\n'), []);
});

// An agent's MCP server, with a browser that only writes down the links it is given.
async function submit(w, t) {
  const links = join(w.root, '.poise/links'), browser = join(w.root, 'browser.sh');
  await writeFile(browser, `#!/bin/sh\nprintf '%s\\n' "$1" >> "${links}"\n`, { mode: 0o755 });
  const child = spawn('python3', [join(w.root, 'scripts/plan_review.py')], { cwd: w.root, env: { ...w.env, BROWSER: `"${browser}" %s`, POISE_REVIEW_WAIT: '25' } });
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
  assert.equal((await call('/api/stamp?free=1')).json.show, null);
  const agent = await submit(w, t);
  const show = await until('the request', async () => (await call('/api/stamp?free=1')).json.show);
  assert.equal(show.slug, 'add-search');
  const { version, digest } = (await call('/review/add-search/api/review')).json;
  const following = call(`/review/add-search/api/wait?version=${version}`); // as the page does while it is open
  await new Promise((done) => setTimeout(done, 1000));
  await call('/review/add-search/api/decide', { digest, decision: 'approved', comments: [], general: '' });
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
      await call('/api/stamp');
      const agent = await submit(w, t);
      await until('a tab', async () => (await agent.links()).length);
    },
    async () => {
      const w = await workspace(t), { call } = await w.start({ CLAUDECODE: '1' });
      await w.put('docs/exec-plans/active/add-search.md', PLAN);
      await call('/api/stamp?free=1');
      const agent = await submit(w, t);
      await until('a tab', async () => (await agent.links()).length);
    },
    async () => {
      const w = await workspace(t), { call, stop } = await w.start();
      await w.put('docs/exec-plans/active/add-search.md', PLAN);
      await call('/api/stamp?free=1');
      const agent = await submit(w, t);
      await until('the request', async () => (await call('/api/stamp?free=1')).json.show);
      const { version } = (await call('/review/add-search/api/review')).json;
      call(`/review/add-search/api/wait?version=${version}`).catch(() => {}); // ends with the server
      await new Promise((done) => setTimeout(done, 1000));
      assert.deepEqual(await agent.links(), []);
      await stop();
      await until('a tab', async () => (await agent.links()).length);
    },
  ].map((run) => run()));
});

test('dashboard: started by an agent, it only shows things', async (t) => {
  const w = await workspace(t), { call, text } = await w.start({ CLAUDECODE: '1' });
  await w.put('docs/exec-plans/active/add-search.md', PLAN);
  assert.match(text, /view only/);
  assert.equal((await call('/api/repository')).json.view_only, true);
  const change = { changes: [{ path: 'plan_gate.review', value: false }] }, { digest } = (await call('/api/settings/preview', change)).json;
  assert.equal((await call('/api/settings', { ...change, digest })).status, 403);
  for (const action of ['submit', 'draft', 'decide']) assert.equal((await call(`/review/add-search/api/${action}`, { decision: 'approved' })).status, 403);
  assert.equal((await w.config()).plan_gate.review, true);
});

test('dashboard: says what to do where there is no harness', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'poise-none-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = spawnSync('python3', ['-m', 'poise_dashboard', root], { encoding: 'utf8', env: { ...process.env, PYTHONPATH: join(repo, 'dashboard') } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /generate harness for this repo/);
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
