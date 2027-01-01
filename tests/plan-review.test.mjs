import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath, access } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { repo, generate, configure, poiseCli } from './fixtures.mjs';

// Plan review (`plan_gate.review`): the MCP server, the page's HTTP interface,
// the plan-mode hook and the gate, in a generated repo. A scripted client plays
// the agent and plain HTTP plays the reviewer. No browser, no agent, no model.
const MARKERS = ['POISE_AGENT', 'CLAUDECODE', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'CODEX_THREAD_ID',
  'POISE_GATE', 'POISE_GATE_COMMIT', 'SSH_CONNECTION', 'CLAUDE_PROJECT_DIR'];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const missing = (path) => assert.rejects(access(path), path);

const figure = (extra = '', api = 'Orders API') => `<style>.flow { display: grid; } @media (prefers-reduced-motion: reduce) { * { animation: none } }</style>
<div class="flow"><div data-part="${api}">api</div><svg viewBox="0 0 9 9"><g data-part="Query"><path d="M0 0h9"/></g></svg><div data-part="Search service">search</div></div>${extra}`;
const planText = ({ title = 'Add search', approach = 'Use the database.', visual = figure(), steps = '- [ ] one\n  - files: `a`\n- [ ] two\n', log = '' } = {}) => `---
type: Exec Plan
title: ${title}
tags: [search]
---

# ${title}

## Summary

Find orders by any word.

\`\`\`poise-figure
<p data-part="Before">number</p><p data-part="After">word</p>
\`\`\`

## Approach

${approach}

\`\`\`poise-figure
${visual}
\`\`\`

## Decisions

| Question | Choice | Why | Rejected |
|----------|--------|-----|----------|
| Where | Postgres | No new service | Elasticsearch |

## Steps

${steps}
## Verification

- \`make test\`

## Decision log

| Date | Decision | Rationale |
|------|----------|-----------|
${log}`;

async function workspace(t, config = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "poise review '")));
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'poise-state-')));
  const children = new Set();
  t.after(async () => {
    for (const child of children) child.kill('SIGKILL');
    await Promise.all([root, temp].map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 3 })));
  });
  const put = async (path, content) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  await generate(root, { plan_gate: { review: true }, ...config });
  // $BROWSER records the link instead of opening it, as a user's own browser setting would.
  await writeFile(join(temp, 'browser.sh'), `#!/bin/sh\nprintf '%s\\n' "$1" >> "${temp}/links"\n`, { mode: 0o755 });
  const env = { ...process.env, TMPDIR: temp, BROWSER: `${join(temp, 'browser.sh')} %s`, POISE_REVIEW_WAIT: '20' };
  for (const name of MARKERS) delete env[name];
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', env });
  git('init', '-q');
  git('config', 'user.email', 'dev@example.com');
  git('config', 'user.name', 'Dev');
  git('add', '-A');
  git('commit', '-qm', 'baseline', '--no-verify');
  const python = (script, args = [], payload, extra = {}) => spawnSync('python3', [join(root, 'scripts', script), ...args], {
    cwd: root, encoding: 'utf8', input: payload === undefined ? '' : JSON.stringify(payload), env: { ...env, ...extra },
  });
  const edit = (path, session = 's1') => python('require_plan.py', ['--pretooluse'], { session_id: session, tool_input: { file_path: join(root, path) } });
  // Three source files in one task: the result is the gate's answer to the third.
  const big = (session = 's1') => ['app/db/a.py', 'app/db/b.py', 'app/api/c.py'].map((path) => edit(path, session)).at(-1);
  const links = async () => (await readFile(join(temp, 'links'), 'utf8').catch(() => '')).split('\n').filter(Boolean);
  const nextLink = async (known) => {
    for (let i = 0; i < 100; i++) {
      const all = await links();
      if (all.length > known) return all.at(-1);
      await sleep(50);
    }
    throw new Error('no review page was opened');
  };
  const start = (args, extra = {}) => {
    const child = spawn('python3', [join(root, 'scripts/plan_review.py'), ...args], { cwd: temp, env: { ...env, ...extra } });
    children.add(child);
    child.text = '';
    child.errors = '';
    child.stdout.on('data', (chunk) => { child.text += chunk; });
    child.stderr.on('data', (chunk) => { child.errors += chunk; });
    child.done = new Promise((done) => child.on('close', (code) => done(code)));
    return child;
  };
  return { root, temp, put, env, git, python, edit, big, links, nextLink, start, plan: (slug = 'add-search') => join(root, `docs/exec-plans/active/${slug}.md`) };
}

// An agent's side of MCP over stdio.
function agent(w, extra) {
  const child = w.start([], extra);
  let id = 0, rest = '';
  const waiting = new Map(), notices = [];
  child.stdout.on('data', (chunk) => {
    rest += chunk;
    for (let end; (end = rest.indexOf('\n')) >= 0; rest = rest.slice(end + 1)) {
      const message = JSON.parse(rest.slice(0, end)); // anything else on stdout breaks the protocol
      if (message.id === undefined) notices.push(message);
      else waiting.get(message.id)?.(message);
    }
  });
  const send = (message) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  const rpc = (method, params) => new Promise((done) => { waiting.set(++id, done); send({ id, method, params }); });
  const review = async (args, meta) => JSON.parse((await rpc('tools/call', { name: 'review_plan', arguments: args, _meta: meta })).result.content[0].text);
  return { child, rpc, send, review, notices, last: () => id };
}

// The reviewer's side: what the page does with its link.
function reviewer(link) {
  const url = new URL(link), token = url.hash.slice(1);
  const call = (path, { body, headers = {} } = {}) => new Promise((done, fail) => {
    const data = body && JSON.stringify(body);
    const req = request({ host: '127.0.0.1', port: url.port, path, method: body ? 'POST' : 'GET',
      headers: { 'X-Poise-Token': token, ...(data && { 'Content-Length': Buffer.byteLength(data) }), ...headers } }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => done({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) }));
    });
    req.on('error', fail);
    req.end(data);
  });
  const view = async () => (await call('/api/review')).json();
  const decide = async (decision, comments = [], general = '') => call('/api/decide', { body: { digest: (await view()).digest, decision, comments, general } });
  return { url, token, call, view, decide };
}

test('a plan is revised until the user approves it, and only then does the gate open', async (t) => {
  const w = await workspace(t);
  await w.put('docs/exec-plans/active/add-search.md', planText());
  const closed = w.big();
  assert.equal(closed.status, 2);
  assert.match(closed.stderr, /^POISE PLAN GATE: .*its plan is not approved\.\ndocs\/exec-plans\/active\/add-search\.md: Review: NOT approved; call the `review_plan` tool/);

  const a = agent(w);
  const hello = await a.rpc('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'codex' } });
  assert.equal(hello.result.protocolVersion, '2025-06-18');
  assert.deepEqual((await a.rpc('tools/list')).result.tools.map((tool) => tool.name), ['review_plan']);
  assert.equal((await a.rpc('server/discover')).error.code, -32601); // newer clients ask this first, then initialize

  const first = a.review({ path: 'docs/exec-plans/active/add-search.md' });
  const page = reviewer(await w.nextLink(0));
  const shown = await page.view();
  assert.deepEqual([shown.title, shown.revision, shown.status], ['Add search', 1, 'pending']);
  assert.deepEqual(shown.sections.find((s) => s.slug === 'steps').blocks.map((b) => [b.id, b.text, b.details]), [['step:1', 'one', ['files: `a`']], ['step:2', 'two', []]]);
  assert.deepEqual((await page.decide('changes_requested')).json(), { error: 'Say what should change: add a comment or general feedback.' });
  await page.decide('changes_requested', [
    { target: 'part:search-service', comment: 'Reuse the access rules.' }, { target: 'part:query', comment: 'Async?' },
    { target: 'step:2', comment: 'Split this.' }, { target: 'decision:1', comment: 'Agreed.' }], 'Smaller, please.');
  const asked = await first;
  assert.equal(asked.status, 'changes_requested');
  assert.deepEqual(asked.feedback.map((f) => [f.target, f.quote, f.comment]), [
    ['part:search-service', 'Search service', 'Reuse the access rules.'],
    ['part:query', 'Query', 'Async?'],
    ['step:2', 'two', 'Split this.'],
    ['decision:1', 'Where | Postgres | No new service | Elasticsearch', 'Agreed.'],
    ['general', '', 'Smaller, please.']]);
  assert.equal(w.big().status, 2);

  await w.put('docs/exec-plans/active/add-search.md', planText({ approach: 'Use the database, with the list rules.', visual: figure('', 'Orders endpoint') }));
  const second = a.review({ path: 'add-search' });
  while ((await page.view()).revision !== 2) await sleep(50);
  // One document: figures stand in their sections, and what changed is marked.
  const now = await page.view();
  const blocks = (view, name) => view.sections.find((s) => s.slug === name).blocks;
  assert.deepEqual(blocks(now, 'approach').map((b) => [b.kind, b.changed]), [['text', true], ['figure', true]]);
  assert.deepEqual(blocks(now, 'summary').map((b) => [b.kind, b.changed]), [['text', false], ['figure', false]]);
  assert.equal(blocks(now, 'approach')[1].html, figure('', 'Orders endpoint'));
  const earlier = (await page.call('/api/review?revision=1')).json();
  assert.deepEqual([earlier.shown, earlier.revision, blocks(earlier, 'approach')[1].html], [1, 2, figure()]);
  await page.decide('approved');
  const approved = await second;
  assert.deepEqual([approved.status, approved.revision, approved.feedback], ['approved', 2, []]);
  assert.match(await readFile(w.plan(), 'utf8'), /verified:\n  - by: human:dev@example\.com\n[\s\S]*review:\n  status: approved\n  revision: 2\n  digest: sha256:/);
  assert.equal(w.big().status, 0);
  // The link and its token reach the browser only.
  assert.doesNotMatch(a.child.text + a.child.errors, new RegExp(`${page.token}|127\\.0\\.0\\.1`));
  assert.equal((await a.review({ path: 'add-search' })).status, 'approved'); // a status check opens nothing
  assert.equal((await w.links()).length, 1);
  a.child.stdin.end();
  assert.equal(await a.child.done, 0);
});

test('a new revision says what became of each comment, and shows what was edited and removed', async (t) => {
  const w = await workspace(t), a = agent(w);
  const steps = '- [ ] add the index\n  - done when: it exists\n- [ ] write the query\n- [ ] tidy up\n';
  await w.put('docs/exec-plans/active/add-search.md', planText({ steps }) + '\n## Risks\n\n- The index is slow.\n');
  const first = a.review({ path: 'add-search' }), page = reviewer(await w.nextLink(0));
  assert.deepEqual((await page.view()).answered, []);
  await page.decide('changes_requested', [
    { target: 'step:1', comment: 'Which index?' }, { target: 'step:2', comment: 'Fine?' }, { target: 'step:3', comment: 'Drop this.' },
    { target: 'part:query', comment: 'Async?' }, { target: 'part:before', comment: 'Show a name.' }, { target: 'decision:1', comment: 'Why?' },
    { target: 'section:risks', comment: 'More?' }], 'Smaller.');
  await first;

  // The steps swap places, one is edited and one is dropped. A comment follows its text, not its number.
  const next = planText({ steps: '- [ ] write the query\n- [ ] add the trigram index\n  - done when: it exists\n', visual: figure('', 'Orders endpoint') })
    .replace('| No new service |', '| Already here |');
  await w.put('docs/exec-plans/active/add-search.md', next);
  const second = a.review({ path: 'add-search' });
  while ((await page.view()).revision !== 2) await sleep(50);
  const view = await page.view(), row = 'Where | Postgres | Already here | Elasticsearch';
  assert.deepEqual(view.answered.map((item) => [item.target, item.comment, item.state, item.at, item.now]), [
    ['step:1', 'Which index?', 'changed', 'step:2', 'add the trigram index'],
    ['step:2', 'Fine?', 'same', 'step:1', ''],
    ['step:3', 'Drop this.', 'removed', '', ''],
    ['part:query', 'Async?', 'changed', 'part:query', ''],
    ['part:before', 'Show a name.', 'same', 'part:before', ''],
    ['decision:1', 'Why?', 'changed', 'decision:1', row],
    ['section:risks', 'More?', 'removed', '', ''],
    ['general', 'Smaller.', '', '', '']]);
  const section = (slug) => view.sections.find((item) => item.slug === slug);
  assert.deepEqual(section('steps').blocks.map((block) => [block.changed, block.was]), [[false, undefined], [true, 'add the index']]);
  assert.deepEqual(section('steps').removed, ['tidy up']);
  assert.deepEqual([section('risks').blocks, section('risks').removed], [[], ['The index is slow.']]);
  assert.equal(section('decisions').blocks[0].rows[0].was, 'Where | Postgres | No new service | Elasticsearch');

  // Each revision is held against the one before it, and an earlier one can still be opened.
  await page.decide('changes_requested', [{ target: 'step:1', comment: 'Limit it.' }]);
  await second;
  await w.put('docs/exec-plans/active/add-search.md', next.replace('write the query', 'write the query, 50 rows at most'));
  const third = a.review({ path: 'add-search' });
  while ((await page.view()).revision !== 3) await sleep(50);
  assert.deepEqual((await page.view()).answered.map((item) => [item.comment, item.state]), [['Limit it.', 'changed']]);
  assert.equal((await page.call('/api/review?revision=2')).json().answered.length, 8);
  await page.decide('approved');
  assert.equal((await third).status, 'approved');
});

test('progress keeps an approval; a change to the design needs a new one', async (t) => {
  const w = await workspace(t);
  const approve = async () => {
    const known = (await w.links()).length;
    const a = agent(w);
    const result = a.review({ path: 'add-search' });
    await reviewer(await w.nextLink(known)).decide('approved');
    assert.equal((await result).status, 'approved');
    a.child.stdin.end();
  };
  await w.put('docs/exec-plans/active/add-search.md', planText());
  await approve();
  const approved = await readFile(w.plan(), 'utf8');
  const change = async (from, to) => { assert.ok(approved.includes(from), from); await writeFile(w.plan(), approved.replace(from, to)); return w.big().status; };
  assert.equal(await change('- [ ] one', '- [x] one'), 0);
  assert.equal(approved.endsWith('|\n'), true);
  await writeFile(w.plan(), approved + '| 2027-01-01 | Batch it | Faster |\n');
  assert.equal(w.big().status, 0);
  for (const [from, to] of [['- [ ] two', '- [ ] two, differently'], ['Use the database.', 'Use a file.'], ['<path d="M0 0h9"/>', '<path d="M0 0h5"/>'], ['| Postgres |', '| SQLite |']]) {
    assert.equal(await change(from, to), 2, to);
  }
  assert.match(w.big().stderr, /NOT approved, the plan changed after approval/);
  assert.match(w.python('session_brief.py').stdout, /0\/2 done Review: NOT approved, the plan changed after approval/);
  // A figure counts even inside the Decision log: the reviewer sees it with the others.
  await writeFile(w.plan(), `${approved}\n\`\`\`poise-figure\n${figure()}\n\`\`\`\n`);
  assert.equal(w.big().status, 2);
  // Approval of the same content again is a new review, not the old decision.
  await writeFile(w.plan(), approved.replace('Use the database.', 'Use a file.'));
  await approve();
  assert.equal(w.big().status, 0);
});

test('a timeout is not an approval; comments and the review survive it and a killed session', async (t) => {
  const w = await workspace(t);
  await w.put('docs/exec-plans/active/add-search.md', planText());
  const a = agent(w, { POISE_REVIEW_WAIT: '1' });
  const pending = await a.review({ path: 'add-search' });
  assert.deepEqual([pending.status, pending.revision, pending.feedback], ['pending', 1, []]);
  assert.match(pending.next, /this is not an approval/);
  assert.equal(w.big().status, 2);
  // The page stays up between calls, and keeps what is typed.
  const page = reviewer(await w.nextLink(0));
  const { digest } = await page.view();
  const comments = [{ target: 'step:1', comment: 'Why first?' }];
  assert.equal((await page.call('/api/draft', { body: { digest, comments, general: 'Half a tho' } })).status, 200);
  a.child.kill('SIGKILL');
  await a.child.done;
  await assert.rejects(page.view());

  const b = agent(w);
  const resumed = b.review({ path: 'add-search' });
  const again = reviewer(await w.nextLink(1));
  const shown = await again.view();
  assert.deepEqual([shown.revision, shown.drafts], [1, { comments: [{ ...comments[0], quote: 'one' }], general: 'Half a tho' }]);
  assert.notEqual(again.token, page.token);
  await again.decide('changes_requested', shown.drafts.comments);
  assert.equal((await resumed).feedback[0].comment, 'Why first?');
  // After a compaction the agent can ask again and gets the same answer.
  assert.equal((await b.review({ path: 'add-search' })).feedback[0].comment, 'Why first?');
});

test('a call the agent abandons leaves the review open, and progress is reported when asked for', async (t) => {
  const w = await workspace(t);
  await writeFile(join(w.root, 'scripts/plan_review.py'), (await readFile(join(w.root, 'scripts/plan_review.py'), 'utf8')).replace('PROGRESS_SECONDS = 10', 'PROGRESS_SECONDS = 0.5'));
  await w.put('docs/exec-plans/active/add-search.md', planText());
  const a = agent(w);
  const abandoned = a.review({ path: 'add-search' }, { progressToken: 'p1' });
  const page = reviewer(await w.nextLink(0));
  while (!a.notices.length) await sleep(50);
  assert.deepEqual([a.notices[0].method, a.notices[0].params.progressToken], ['notifications/progress', 'p1']);
  a.send({ method: 'notifications/cancelled', params: { requestId: a.last() } });
  assert.equal(await Promise.race([abandoned, sleep(700).then(() => 'no answer')]), 'no answer');
  const next = a.review({ path: 'add-search' });
  await page.decide('approved');
  assert.equal((await next).status, 'approved');
});

test('cancelling tells the agent to stop, keeps the gate closed, and the plan can be submitted again', async (t) => {
  const w = await workspace(t);
  await w.put('docs/exec-plans/active/add-search.md', planText());
  const a = agent(w);
  const first = a.review({ path: 'add-search' });
  await reviewer(await w.nextLink(0)).decide('cancelled');
  const cancelled = await first;
  assert.equal(cancelled.status, 'cancelled');
  assert.match(cancelled.next, /Do not implement this plan\. Ask them how to continue\./);
  assert.match(w.big().stderr, /the reviewer cancelled it; ask the user/);
  const second = a.review({ path: 'add-search' });
  await reviewer(await w.nextLink(1)).decide('approved');
  assert.equal((await second).status, 'approved');
});

test('two sessions: one owner per plan, other plans independent, and each session needs its own plan approved', async (t) => {
  const w = await workspace(t);
  await w.put('docs/exec-plans/active/add-search.md', planText());
  await w.put('docs/exec-plans/active/other.md', planText({ title: 'Other' }));
  const a = agent(w), b = agent(w);
  const first = a.review({ path: 'add-search' });
  const page = reviewer(await w.nextLink(0));
  assert.equal((await b.review({ path: 'add-search' })).status, 'busy');
  const other = b.review({ path: 'other' });
  const otherPage = reviewer(await w.nextLink(1));
  assert.equal((await otherPage.view()).title, 'Other');
  assert.equal((await otherPage.call('/api/review', { headers: { 'X-Poise-Token': page.token } })).status, 403);

  // The edit hook sees each session's own call to the review tool.
  const link = (session, input) => w.python('require_plan.py', ['--pretooluse'], { session_id: session, tool_name: 'mcp__poise__review_plan', tool_input: input });
  assert.equal(link('sa', { path: 'docs/exec-plans/active/add-search.md' }).status, 0);
  assert.equal(link('sb', { plan: planText({ title: 'Other' }) }).status, 0);
  await page.decide('approved');
  assert.equal((await first).status, 'approved');
  assert.equal(w.big('sa').status, 0);
  assert.equal(w.big('sb').status, 2);
  assert.match(w.big('sb').stderr, /active\/other\.md: Review: NOT approved, still open in the browser/);
  assert.doesNotMatch(w.big('sb').stderr, /add-search/);
  assert.equal(w.big('fresh').status, 0); // a later session continues the approved plan
  // The owner is gone: the next session takes the review over.
  b.child.kill('SIGKILL');
  await b.child.done;
  const taken = a.review({ path: 'other' });
  await reviewer(await w.nextLink(2)).decide('approved');
  assert.equal((await taken).status, 'approved');
  assert.equal(w.big('sb').status, 0);
  void other;
});

test('the page belongs to its link: other hosts, origins and tokens are refused, and stale pages cannot decide', async (t) => {
  const w = await workspace(t);
  await w.put('docs/exec-plans/active/add-search.md', planText());
  const a = agent(w);
  const result = a.review({ path: 'add-search' });
  const page = reviewer(await w.nextLink(0));
  const { digest } = await page.view();
  const body = { digest, decision: 'approved', comments: [], general: '' };
  for (const headers of [{ 'X-Poise-Token': '' }, { 'X-Poise-Token': 'guess' }, { Host: `evil.example:${page.url.port}` }, { Host: 'localhost' }, { Origin: 'https://evil.example' }, { Origin: 'null' }]) {
    assert.equal((await page.call('/api/decide', { body, headers })).status, 403, JSON.stringify(headers));
    assert.equal((await page.call('/api/review', { headers })).status, 403, JSON.stringify(headers));
  }
  // A refused request announces that its connection closes, so the next one does not run into it.
  assert.equal((await page.call('/api/decide', { body, headers: { 'X-Poise-Token': 'guess' } })).headers.connection, 'close');
  const html = await page.call('/', { headers: { 'X-Poise-Token': '' } });
  assert.equal(html.status, 200);
  assert.match(html.headers['content-security-policy'], /^default-src 'none'; script-src 'nonce-[\w-]+'; .*frame-ancestors 'none'$/);
  assert.match(html.headers['content-security-policy'], /connect-src 'self'; img-src data:; font-src data:;/);
  assert.doesNotMatch(html.text, /__NONCE__|Orders API/);
  // A figure gets a frame that may not run scripts.
  assert.match(html.text, /sandbox: "allow-same-origin"/);
  // The page builds text nodes only.
  assert.doesNotMatch(html.text, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\b/);

  assert.equal((await page.call('/api/decide', { body: { ...body, decision: 'yes' } })).status, 400);
  assert.equal((await page.call('/api/decide', { body: { ...body, comments: [{ target: 'step:99', comment: 'x' }] } })).status, 400);
  assert.equal((await page.call('/api/decide', { body: { ...body, digest: 'sha256:old' } })).status, 409);
  // The file moved on after it was submitted: what is on the page is not what would be approved.
  await w.put('docs/exec-plans/active/add-search.md', planText({ approach: 'Something else.' }));
  const late = await page.call('/api/decide', { body });
  assert.deepEqual([late.status, late.json().error], [409, 'The plan file changed after it was submitted. Ask the agent to submit it again.']);
  assert.equal(w.big().status, 2);
  await w.put('docs/exec-plans/active/add-search.md', planText());
  await page.decide('approved');
  assert.equal((await result).status, 'approved');
});

test('figures are static pages: what cannot be shown is refused with the fix, before a person sees it', async (t) => {
  const w = await workspace(t);
  const a = agent(w);
  for (const [extra, expected] of [
    ['<script>alert(1)</script>', /<script> is not allowed/],
    ['<b>a</b> → <i>→</i>', /→ is a typed arrow; draw it/],
    ['<iframe src="https://evil.example"></iframe>', /<iframe> is not allowed/],
    ['<img src=x onerror=alert(1)>', /onerror= on <img>: scripts do not run/],
    ['<a href="javascript:alert(1)">x</a>', /href='javascript:alert\(1\)': nothing is loaded from outside/],
    ['<img src="https://cdn.example/a.png">', /nothing is loaded from outside/],
    ['<style>@import "https://fonts.example/a.css";</style>', /CSS loads something from outside/],
    ['<p style="background: url(https://evil.example/a)">x</p>', /CSS loads something from outside/],
    ['<style>.hero { min-height: 100vh }</style>', /uses vh/],
    ['<meta http-equiv="refresh" content="0;url=https://evil.example">', /<meta> is not allowed/],
    [`<p>${'word '.repeat(91)}</p>`, /figure 2: it has 93 words, and the limit is 90: show it instead/],
  ]) {
    await w.put('docs/exec-plans/active/add-search.md', planText({ visual: figure(extra) }));
    const result = await a.review({ path: 'add-search' });
    assert.equal(result.status, 'invalid', extra);
    assert.match(result.next, expected);
  }
  await w.put('docs/exec-plans/active/add-search.md', planText({ visual: '<p data-part="One">x</p>' }));
  assert.match((await a.review({ path: 'add-search' })).next, /figure 2: 1 of its elements carry data-part/);
  await w.put('docs/exec-plans/active/add-search.md', planText().replace('```poise-figure', '```html'));
  assert.match((await a.review({ path: 'add-search' })).next, /Summary has no ```poise-figure block: draw it.*scripts\/plan_visual\.md/);
  await w.put('docs/exec-plans/active/add-search.md', planText({ approach: 'word '.repeat(170) }));
  assert.match((await a.review({ path: 'add-search' })).next, /hold 175 words of text, and the limit is 160: draw what can be drawn/);
  // Colours come from the page, so that a figure also works in dark mode.
  for (const [css, colour] of [['<style>.a { color: #FFF }</style>', '#FFF'], ['<p style="background:rgb(1 2 3)">x</p>', 'rgb\\('], ['<svg><rect fill="white"/></svg>', 'white']]) {
    await w.put('docs/exec-plans/active/add-search.md', planText({ visual: figure(css) }));
    assert.match((await a.review({ path: 'add-search' })).next, new RegExp(`figure 2: ${colour} is a fixed colour and breaks in dark mode`));
  }
  await w.put('docs/exec-plans/active/add-search.md', '# Add search\n\n## Summary\n\nx\n\n- [ ] one\n\n' + planText().match(/```poise-figure[\s\S]*?\n```\n/)[0].repeat(2));
  assert.match((await a.review({ path: 'add-search' })).next, /missing: Approach, Decisions, Steps, Verification/);
  for (const path of ['../../../poise.json', '/etc/passwd', 'docs/exec-plans/template.md', 'nothing']) {
    assert.match((await a.review({ path })).next, /no plan at /, path);
  }
  assert.deepEqual(await w.links(), []); // nothing was opened for a person

  // What a designed page needs is allowed, and the plan's text stays text.
  const fine = '<style>#add:hover .red { fill: var(--green); mask: url(#fade) } .a { background: url(data:image/png;base64,AA); width: 50vw }</style><svg><use href="#a"/><animateMotion dur="2s"/></svg><input type="radio" id="b"><label for="b">After</label><details><summary>More</summary></details>';
  await w.put('docs/exec-plans/active/add-search.md', planText({ approach: '<img src=x onerror=alert(1)>', visual: figure(fine),
    steps: '- [ ] one\n\n## Changes\n\n- `poise.json`, `app/new.py`: turn it on\n- `scripts/_review.py` — removed\n- Nothing else\n' }));
  const result = a.review({ path: 'add-search' });
  const page = reviewer(await w.nextLink(0));
  const shown = await page.view();
  const [text, drawn] = shown.sections.find((s) => s.slug === 'approach').blocks;
  assert.deepEqual([text.text, drawn.html], ['<img src=x onerror=alert(1)>', figure(fine)]);
  // Changes are shown as files: there already, new, or going away.
  assert.deepEqual(shown.sections.find((s) => s.slug === 'changes').blocks.map((b) => [b.files, b.note]), [
    [[{ path: 'poise.json', state: 'changed' }, { path: 'app/new.py', state: 'new' }], 'turn it on'],
    [[{ path: 'scripts/_review.py', state: 'removed' }], 'removed'],
    [[], 'Nothing else'],
  ]);
  await page.decide('cancelled');
  await result;
});

test('Claude Code plan mode: ExitPlanMode is answered from the browser, and the saved plan keeps its approval', async (t) => {
  const w = await workspace(t, { agents: ['claude-code'] });
  const hookFile = join(w.root, '.claude/hooks/plan_review.sh');
  const input = (plan) => ({ session_id: 'c1', tool_name: 'ExitPlanMode', tool_input: { plan, planFilePath: '/x/plan.md' } });
  const ask = async (plan) => {
    const known = (await w.links()).length;
    const child = spawn('bash', [hookFile], { cwd: w.temp, env: { ...w.env, CLAUDE_PROJECT_DIR: w.root } });
    let text = '';
    child.stdout.on('data', (chunk) => { text += chunk; });
    const done = new Promise((finish) => child.on('close', (code) => finish({ code, out: text ? JSON.parse(text).hookSpecificOutput : null })));
    child.stdin.end(JSON.stringify(input(plan)));
    return { done, page: known === null ? null : reviewer(await w.nextLink(known)) };
  };
  const body = planText().replace(/^---[\s\S]*?---\n\n/, '');
  // Claude Code is killed mid-review: the hook notices, and the next session is not told `busy`.
  const orphan = spawn('bash', [hookFile], { cwd: w.temp, env: { ...w.env, CLAUDE_PROJECT_DIR: w.root } });
  const closed = new Promise((finish) => orphan.on('exit', finish));
  orphan.stdin.end(JSON.stringify(input(body)));
  await w.nextLink(0);
  orphan.stdout.destroy();
  assert.equal(await Promise.race([closed, sleep(8000).then(() => 'still running')]), 0);

  const first = await ask(body);
  await first.page.decide('changes_requested', [{ target: 'step:1', comment: 'Too big.' }]);
  const denied = (await first.done).out;
  assert.deepEqual([denied.hookEventName, denied.permissionDecision], ['PreToolUse', 'deny']);
  assert.match(denied.permissionDecisionReason, /changes_requested\. Not approved\. Revise .* then call ExitPlanMode again[\s\S]*- one: Too big\./);

  const revised = body.replace('- [ ] one', '- [ ] half of one');
  const second = await ask(revised);
  assert.equal((await second.page.view()).revision, 2);
  assert.equal(w.big('c1').status, 2);
  await second.page.decide('approved');
  const allowed = (await second.done).out;
  assert.deepEqual([allowed.permissionDecision, allowed.updatedInput], ['allow', input(revised).tool_input]);
  assert.match(allowed.additionalContext, /approved\. Approved\. Implement docs\/exec-plans\/active\/add-search\.md now[\s\S]*add-search\.md already holds the approved text/);
  // ExitPlanMode then runs, and the PostToolUse hook saves the same plan over the reviewed one.
  const capture = (plan) => JSON.parse(w.python('capture_plan.py', ['--hook-json'], { tool_response: { plan } }).stdout).hookSpecificOutput.additionalContext;
  assert.match(capture(revised), /active plan: docs\/exec-plans\/active\/add-search\.md\n\[poise\] Review: approved\./);
  assert.equal(w.big('c1').status, 0);

  // Accepted in the terminal instead (the hook failed or timed out): saved, not approved.
  assert.match(capture(body), /Review: NOT approved, the plan changed after approval/);
  assert.equal(w.big('c1').status, 2);
  // A plan cannot bring its own approval.
  const forged = `---\ntitle: Forged\nreview:\n  status: approved\n  digest: x\n---\n${body}`;
  capture(forged);
  assert.doesNotMatch(await readFile(w.plan('forged'), 'utf8'), /^review:/m);

  const bad = spawnSync('bash', [hookFile], { encoding: 'utf8', input: '{"tool_input": {}}', env: { ...w.env, CLAUDE_PROJECT_DIR: w.root } });
  assert.deepEqual([bad.status, bad.stdout], [0, '']);
});

test('make review: a person can open a review by hand; an agent cannot', async (t) => {
  const w = await workspace(t);
  const remote = { BROWSER: '', SSH_CONNECTION: '1 2 3 4' };
  await w.put('docs/exec-plans/active/add-search.md', planText());
  const a = agent(w, remote);
  const told = await a.review({ path: 'add-search' });
  assert.equal(told.status, 'pending');
  assert.match(told.next, /no browser could be started here\. Ask the user to run `make review name=add-search`/);
  const waiting = a.review({ path: 'add-search' });

  for (const marker of ['CLAUDECODE', 'POISE_AGENT', 'CODEX_THREAD_ID']) {
    const refused = w.python('plan_review.py', ['--open', 'add-search'], undefined, { [marker]: '1' });
    assert.deepEqual([refused.status, refused.stdout], [2, '']);
  }
  const person = w.start(['--open'], { ...remote, PYTHONUNBUFFERED: '1' });
  while (!/#\S+/.test(person.text)) await sleep(50);
  assert.match(person.text, /ssh -L \d+:127\.0\.0\.1:\d+ /);
  await reviewer(person.text.match(/http:\S+/)[0]).decide('approved');
  assert.equal(await person.done, 0);
  assert.equal((await waiting).status, 'approved'); // the waiting agent hears of it
  assert.match(w.python('plan_review.py', ['--open']).stdout, /^No plan is waiting for approval\./);
  assert.match(spawnSync('make', ['-n', 'review', 'name=x'], { cwd: w.root, encoding: 'utf8' }).stdout, /plan_review\.py --open x/);
});

test('a plan sent as text is saved under its title, and keeps the tags it had', async (t) => {
  const w = await workspace(t);
  const a = agent(w);
  await a.rpc('initialize', { clientInfo: { name: 'pi' } });
  assert.match((await a.review({ plan: 'no title' })).next, /needs a title/);
  assert.match((await a.review({})).next, /give `path` or `plan`/);
  await w.put('docs/exec-plans/active/add-search.md', planText());
  const result = a.review({ plan: planText({ approach: 'New.' }).replace('tags: [search]\n', '') });
  const page = reviewer(await w.nextLink(0));
  await page.decide('approved');
  assert.equal((await result).status, 'approved');
  const saved = await readFile(w.plan(), 'utf8');
  assert.match(saved, /by: pi\/review-plan\n[\s\S]*tags:\n  - search\n[\s\S]*New\./);
});

test('at commit time an agent needs the approved plan too, including one the commit finishes', async (t) => {
  const w = await workspace(t);
  const commit = (env = { CLAUDECODE: '1' }) => w.python('require_plan.py', ['--staged'], undefined, env);
  for (const name of ['a', 'b', 'c']) await w.put(`app/services/${name}.py`, 'x = 1\n');
  await w.put('docs/exec-plans/active/add-search.md', planText());
  w.git('add', '-A');
  assert.equal(commit().status, 1);
  assert.match(commit().stderr, /its plan is not approved/);
  assert.match(commit({}).stderr, /with no approved execution plan\. Not blocked for a person/);
  const a = agent(w);
  const result = a.review({ path: 'add-search' });
  await reviewer(await w.nextLink(0)).decide('approved');
  await result;
  assert.equal(commit().status, 0);
  await writeFile(w.plan(), (await readFile(w.plan(), 'utf8')).replaceAll('- [ ]', '- [x]'));
  assert.equal(commit().status, 0);
});

test('off by default: nothing of it is generated; on and off again leaves the repo as it was', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'poise review gen ')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mine = { mcpServers: { docs: { command: 'docs-server' } }, other: 1 };
  await writeFile(join(root, '.mcp.json'), JSON.stringify(mine));
  await mkdir(join(root, '.opencode'));
  await writeFile(join(root, '.opencode/opencode.json'), JSON.stringify({ mcp: { mine: { type: 'remote', url: 'https://example.com' } } }));
  await generate(root, { agents: ['claude-code', 'codex', 'opencode', 'pi'] });
  const read = (path) => readFile(join(root, path), 'utf8');
  const settings = ['.mcp.json', '.claude/settings.json', '.codex/config.toml', '.opencode/opencode.json', 'poise.mk', 'scripts/.poise-manifest.json', 'poise.json'];
  const own = ['scripts/plan_visual.md', 'scripts/_review.py', 'scripts/plan_review.py', 'scripts/plan_review.html', '.claude/hooks/plan_review.sh'];
  const snapshot = async () => Object.fromEntries(await Promise.all(settings.map(async (path) => [path, await read(path)])));
  const off = await snapshot();
  for (const path of own) await missing(join(root, path));
  for (const path of settings.slice(0, 6)) assert.doesNotMatch(off[path], /plan_review|review_plan|make review|mcp_servers/, path);
  assert.equal(off['.mcp.json'], JSON.stringify(mine));
  assert.equal(JSON.parse(off['poise.json']).plan_gate.review, false);

  await configure(root, (c) => { c.plan_gate.review = true; });
  assert.match(poiseCli(root, 'doctor').stdout, /missing or out of date: scripts\/plan_review\.py/);
  // Switched on but not upgraded yet: the gate says what is wrong by staying shut, not by crashing.
  assert.equal(spawnSync('python3', ['scripts/session_brief.py'], { cwd: root, input: '' }).status, 0);
  assert.equal(poiseCli(root, 'upgrade').status, 0);
  const on = await snapshot();
  for (const path of own) await access(join(root, path));
  const mcp = JSON.parse(on['.mcp.json']);
  assert.deepEqual([mcp.other, Object.keys(mcp.mcpServers)], [1, ['docs', 'poise']]);
  const pre = JSON.parse(on['.claude/settings.json']).hooks.PreToolUse;
  assert.deepEqual(pre.map((group) => group.matcher), ['Bash', 'Write|Edit|mcp__poise__review_plan', 'ExitPlanMode']);
  assert.equal(pre[2].hooks[0].timeout, 1800);
  assert.match(on['.codex/config.toml'], /matcher = "\^\(apply_patch\|Edit\|Write\|mcp__poise__review_plan\)\$"[\s\S]*\[mcp_servers\.poise\]\ncommand = "sh"[\s\S]*tool_timeout_sec = 1800\n# <<< poise hooks <<</);
  assert.deepEqual(Object.keys(JSON.parse(on['.opencode/opencode.json']).mcp), ['mine', 'poise']);
  assert.match(await read('.gitignore'), /^\.poise\/$/m);
  assert.match(poiseCli(root, 'upgrade').stdout, /^already current/m);
  assert.deepEqual(await snapshot(), on);

  await configure(root, (c) => { c.plan_gate.review = false; });
  assert.match(poiseCli(root, 'upgrade').stdout, /removed \(6\):/);
  for (const path of own) await missing(join(root, path));
  const after = await snapshot();
  assert.deepEqual(JSON.parse(after['.mcp.json']), mine);
  for (const path of settings.slice(1)) assert.equal(after[path], off[path], path);

  await configure(root, (c) => { c.plan_gate.review = 'yes'; });
  assert.match(poiseCli(root, 'upgrade').stdout, /plan_gate\.review: must be true or false/);
});

test('OpenCode and Pi: a session is tied to the plan it submits, and Pi registers the server itself', async (t) => {
  const roots = [];
  t.after(() => Promise.all(roots.map((dir) => rm(dir, { recursive: true, force: true }))));
  const make = async (agentName, review) => {
    const root = await realpath(await mkdtemp(join(repo, '.pi-test-review-'))); // inside the repo, to resolve the agents' packages
    roots.push(root);
    await generate(root, { agents: [agentName], plan_gate: { review } });
    for (const slug of ['add-search', 'other']) await writeFile(join(root, `docs/exec-plans/active/${slug}.md`), planText({ title: slug }));
    return root;
  };
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'poise-state-')));
  roots.push(temp);
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = temp;
  t.after(() => { if (previous === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previous; });
  const linked = async (session) => JSON.parse(await readFile(join(temp, `poise-plan-gate-${session}.json`), 'utf8')).plan;

  const open = await make('opencode', true);
  const hooks = await (await import(pathToFileURL(join(open, '.opencode/plugins/harness.ts')).href)).PoiseHarness({});
  await hooks['tool.execute.before']({ tool: 'poise_review_plan', sessionID: 's' }, { args: { path: 'docs/exec-plans/active/other.md' } });
  assert.equal(await linked('opencode-s'), 'other');

  for (const review of [true, false]) {
    const root = await make('pi', review);
    const handlers = new Map(), servers = [];
    (await import(pathToFileURL(join(root, '.pi/extensions/harness.ts')).href)).default({
      on: (event, handler) => handlers.set(event, handler), sendMessage() {}, registerMcpServer: (...args) => servers.push(args) });
    assert.deepEqual(servers, review ? [['poise', { command: 'python3', args: [join(root, 'scripts/plan_review.py')], cwd: root, exposure: 'direct', timeout: 120 }]] : []);
    if (!review) continue;
    const ctx = { cwd: root, sessionManager: { getSessionId: () => 'x' } };
    assert.equal(await handlers.get('tool_call')({ toolName: 'mcp__poise__review_plan', input: { path: 'add-search' } }, ctx), undefined);
    const blocked = [];
    for (const name of ['a', 'b', 'c']) blocked.push(await handlers.get('tool_call')({ toolName: 'write', input: { path: `app/db/${name}.py` } }, ctx));
    assert.match(blocked[2].reason, /^POISE PLAN GATE: [\s\S]*active\/add-search\.md: Review: NOT approved/);
    assert.doesNotMatch(blocked[2].reason, /other\.md/);
  }
});
