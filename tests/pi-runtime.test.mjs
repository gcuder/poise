import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { discoverAndLoadExtensions, withFileMutationQueue } from '@earendil-works/pi-coding-agent';
import { fixture } from './fixtures.mjs';

const eventFor = (path) => ({ toolName: 'write', input: { path }, isError: false, content: [] });
const output = (result) => result?.content?.map((part) => part.text).join('\n') ?? '';

test('Pi discovers and loads the generated TypeScript extension with its real jiti loader', async (t) => {
  const f = await fixture(t);
  const agentDir = join(f.root, 'empty-agent-dir');
  await mkdir(agentDir);
  const loaded = await discoverAndLoadExtensions([], f.root, agentDir);
  assert.deepEqual(loaded.errors, []);
  assert.equal(loaded.extensions.length, 1);
  assert.deepEqual([...loaded.extensions[0].handlers.keys()].sort(), [
    'agent_before_settle', 'before_agent_start', 'session_start', 'tool_call', 'tool_result',
  ]);
  // Loading only registers hooks; no unbound runtime actions/processes execute.
  const gate = loaded.extensions[0].handlers.get('tool_call')[0];
  await gate({ toolName: 'write', input: { path: 'a.py' } }, f.ctx);
  await gate({ toolName: 'write', input: { path: 'b.py' } }, f.ctx);
  const blocked = await gate({ toolName: 'write', input: { path: 'c.py' } }, f.ctx);
  assert.equal(blocked.block, true);
});

test('post-write formatter participates in Pi file-mutation queue', async (t) => {
  const f = await fixture(t);
  await f.put('source.py', 'import forbidden_sdk\n');
  let release;
  let acquired;
  const ready = new Promise((resolve) => { acquired = resolve; });
  const lock = withFileMutationQueue(join(f.root, 'source.py'), async () => {
    acquired();
    await new Promise((resolve) => { release = resolve; });
  });
  await ready;
  let finished = false;
  const result = f.handlers.get('tool_result')(eventFor('source.py'), f.ctx).then((value) => {
    finished = true;
    return value;
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(finished, false);
  release();
  await lock;
  assert.match(output(await result), /POISE POST-WRITE CHECKS — source\.py\n\nBOUNDARY VIOLATION source\.py:1/);
});

test('running hooks are cancellable and timeout failures remain model-visible', async (t) => {
  const checks = [{ extensions: ['.py'], command: 'python3', args: ['-c', 'import time; time.sleep(30)'] }];
  const f = await fixture(t, { checks, check_timeout_seconds: 0.3 });
  await f.put('source.py', 'import forbidden_sdk\n');
  const controller = new AbortController();
  const pending = f.handlers.get('tool_result')(eventFor('source.py'), { ...f.ctx, signal: controller.signal });
  setTimeout(() => controller.abort(), 50);
  const cancelled = await pending;
  assert.match(output(cancelled), /hook cancelled/);
  assert.match(output(cancelled), /REMEDIATION/);
  // A check that hangs is stopped; the checks after it still run.
  const timedOut = await f.handlers.get('tool_result')(eventFor('source.py'), f.ctx);
  assert.match(output(timedOut), /python3 timed out after 0\.3s/);
  assert.match(output(timedOut), /Forbidden import: 'forbidden_sdk'/);
});

test('the extension itself holds no project settings and marks the shell for the commit gate', async (t) => {
  const f = await fixture(t);
  const source = await readFile(join(f.root, '.pi/extensions/harness.ts'), 'utf8');
  assert.doesNotMatch(source, /\{\{|CHECKS|DANGEROUS/);
  assert.equal(process.env.POISE_AGENT, 'pi');
  // A TypeScript file is boundary-checked by the same linter, with no extra setup.
  await f.put('primitive/types.ts', 'import { run } from "../service/run";\n');
  const result = await f.handlers.get('tool_result')(eventFor('primitive/types.ts'), f.ctx);
  assert.match(output(result), /BOUNDARY VIOLATION primitive\/types\.ts:1\n  'primitive\/' imports from 'service\/', a later layer\./);
});
