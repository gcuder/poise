import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { coreScripts } from './fixtures.mjs';

// The Python boundary checker against a rendered template: db → services → api.
async function workspace(t, parent = 'poise-arch-') {
  const base = await realpath(await mkdtemp(join(tmpdir(), parent)));
  t.after(() => rm(base, { recursive: true, force: true }));
  // The repo sits under a directory named like a layer, to prove only
  // repo-relative path parts decide which layer a file belongs to.
  const root = join(base, 'api', 'repo');
  const put = async (path, content) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  await coreScripts(put);
  const check = (...files) => spawnSync('python3', ['scripts/check_architecture.py', ...files], { cwd: root, encoding: 'utf8' });
  return { root, put, check };
}

test('package-prefixed and relative imports are resolved to their layer', async (t) => {
  const w = await workspace(t);
  await w.put('app/db/models.py', 'from app.api import routes\n');
  await w.put('app/db/repo.py', 'from ..services import users\n');
  await w.put('app/services/users.py', 'import app.api.routes\n');
  await w.put('app/api/routes.py', 'from app.services import users\nfrom app.db import models\nfrom app.core import settings\nfrom . import helpers\n');
  const all = w.check();
  assert.equal(all.status, 1, all.stdout);
  assert.match(all.stdout, /BOUNDARY VIOLATION app\/db\/models\.py:1\n  'db\/' imports from 'api\/', a later layer\./);
  assert.match(all.stdout, /BOUNDARY VIOLATION app\/db\/repo\.py:1\n  'db\/' imports from 'services\/'/);
  assert.match(all.stdout, /BOUNDARY VIOLATION app\/services\/users\.py:1\n  'services\/' imports from 'api\/'/);
  assert.doesNotMatch(all.stdout, /VIOLATION app\/api\/routes\.py/);
  assert.match(all.stdout, /3 violation\(s\)\./);
  assert.match(all.stdout, /REMEDIATION: Move the behaviour 'db\/' needs into a function in an earlier layer/);
});

test('a later layer may import any earlier layer; that is not "skipping"', async (t) => {
  const w = await workspace(t);
  await w.put('app/api/routes.py', 'from app.db import models\n');
  const result = w.check();
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /Architecture check passed/);
});

test('dotted package rules match every import spelling, and only outside the allowed layer', async (t) => {
  const w = await workspace(t);
  await w.put('app/services/files.py', 'from google.cloud import storage\n');
  await w.put('app/api/upload.py', 'import google.cloud.storage as gcs\nfrom google.cloud.storage import Client\n');
  await w.put('app/db/blobs.py', 'from google.cloud import storage\nimport google.cloud.bigquery\n');
  await w.put('app/services/sdk.py', 'from forbidden_sdk.client import Client\n');
  const result = w.check();
  assert.equal(result.status, 1);
  assert.match(result.stdout, /app\/services\/files\.py:1\n  'google\.cloud\.storage' used in layer 'services', only allowed in: \['db'\]\n  REMEDIATION: Call app\/db\/blobs\.py instead/);
  assert.match(result.stdout, /app\/api\/upload\.py:1\n/);
  assert.match(result.stdout, /app\/api\/upload\.py:2\n/);
  assert.doesNotMatch(result.stdout, /VIOLATION app\/db\/blobs\.py/);
  assert.match(result.stdout, /app\/services\/sdk\.py:1\n  Forbidden import: 'forbidden_sdk'\n  REMEDIATION: Use the approved SDK/);
  assert.match(result.stdout, /4 violation\(s\)\./);
});

test('an absolute path from a hook is judged by its place in the repo, and tests/ is skipped', async (t) => {
  const w = await workspace(t);
  await w.put('app/services/users.py', 'from app.api import routes\n');
  await w.put('tests/api/test_routes.py', 'import forbidden_sdk\nfrom app.db import models\n');
  // The repo's parent is named `api`: the file is still a `services` file.
  const absolute = w.check(join(w.root, 'app/services/users.py'));
  assert.equal(absolute.status, 1, absolute.stdout);
  assert.match(absolute.stdout, /BOUNDARY VIOLATION app\/services\/users\.py:1\n  'services\/' imports from 'api\/'/);
  const skipped = w.check(join(w.root, 'tests/api/test_routes.py'));
  assert.equal(skipped.status, 0, skipped.stdout);
  assert.match(skipped.stdout, /passed \(0 files\)/);
});

test('style check skips tests/ for named files the same way a full scan does', async (t) => {
  const w = await workspace(t);
  await w.put('tests/test_users.py', 'print("debugging")\n');
  await w.put('app/services/users.py', 'print("oops")\n');
  const style = (...files) => spawnSync('python3', ['scripts/check_style.py', ...files], { cwd: w.root, encoding: 'utf8' });
  assert.equal(style('tests/test_users.py').status, 0);
  const named = style(join(w.root, 'app/services/users.py'));
  assert.equal(named.status, 1);
  assert.match(named.stdout, /Banned logging call: print\(\)\n  REMEDIATION: use structured logging\. See docs\/conventions\.md#structured-logging\./);
  assert.match(style().stdout, /1 violation\(s\)\./);
});

test('the gate and the docs nudge agree on what a source file is', async (t) => {
  const w = await workspace(t);
  const result = spawnSync('python3', ['-c', 'import sys; sys.path.insert(0, "scripts"); import _plans, require_plan, nudge_docs; print(require_plan.SOURCE_EXTENSIONS is _plans.SOURCE_EXTENSIONS, nudge_docs.SOURCE_EXTENSIONS is _plans.SOURCE_EXTENSIONS, all(e in _plans.SOURCE_EXTENSIONS for e in [".js", ".jsx", ".cs", ".php"]))'], { cwd: w.root, encoding: 'utf8' });
  assert.equal(result.stdout.trim(), 'True True True', result.stderr);
});
