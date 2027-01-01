import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { repo, generate, skill } from './fixtures.mjs';
import { inline, parse } from '../dashboard/poise_dashboard/static/markdown.js';
import { join as joinWords, nameOf, register, resolve, split } from '../dashboard/poise_dashboard/static/model.js';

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
    return { call, text, port: url.port };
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
