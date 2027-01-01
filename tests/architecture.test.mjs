import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { generate, configure } from './fixtures.mjs';

// The boundary and style linters in a generated repo: db → services → api.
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
  await generate(root);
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

test('TypeScript and JavaScript: relative paths, tsconfig aliases, require and re-exports', async (t) => {
  const w = await workspace(t);
  await w.put('tsconfig.json', '{\n  // comments and trailing commas are allowed here\n  "compilerOptions": { "baseUrl": ".", "paths": { "@app/*": ["web/src/*"], } },\n}\n');
  await w.put('web/src/db/repo.ts', [
    'import { handler } from "../api/routes";',
    'import type { Route } from "@app/api/types";',
    'const late = await import("@/services/users");',
    'export * from "./local";',
    'import { Pool } from "pg"; // an ordinary package',
    '// import { x } from "../api/commented-out";',
    'const sdk = require("forbidden_sdk/client");',
  ].join('\n') + '\n');
  await w.put('web/src/api/routes.tsx', 'import { repo } from "../db/repo";\nimport { Storage } from "@google-cloud/storage";\n');
  await w.put('web/src/db/blobs.js', 'const { Storage } = require("@google-cloud/storage");\n');
  await configure(w.root, (c) => { c.restricted_packages.push({ package: '@google-cloud/storage', allowed_layers: ['db'], remediation: 'Use web/src/db/blobs.js.' }); });
  const result = w.check();
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /web\/src\/db\/repo\.ts:1\n  'db\/' imports from 'api\/'/);
  assert.match(result.stdout, /web\/src\/db\/repo\.ts:2\n  'db\/' imports from 'api\/'/);
  assert.match(result.stdout, /web\/src\/db\/repo\.ts:3\n  'db\/' imports from 'services\/'/);
  assert.match(result.stdout, /web\/src\/db\/repo\.ts:7\n  Forbidden import: 'forbidden_sdk'/);
  assert.doesNotMatch(result.stdout, /repo\.ts:[456]\n/);
  assert.match(result.stdout, /web\/src\/api\/routes\.tsx:2\n  '@google-cloud\/storage' used in layer 'api', only allowed in: \['db'\]\n  REMEDIATION: Use web\/src\/db\/blobs\.js\./);
  assert.doesNotMatch(result.stdout, /VIOLATION web\/src\/db\/blobs\.js/);
  assert.match(result.stdout, /5 violation\(s\)\./);
});

test('Go: imports are resolved through the module path in go.mod', async (t) => {
  const w = await workspace(t);
  await w.put('svc/go.mod', 'module example.com/svc\n\ngo 1.22\n');
  await w.put('svc/internal/db/store.go', 'package db\n\nimport (\n\t"fmt"\n\tapi "example.com/svc/internal/api"\n\t"forbidden_sdk/client"\n)\n\nimport "example.com/svc/internal/services/users"\n');
  await w.put('svc/internal/api/handler.go', 'package api\n\nimport "example.com/svc/internal/db"\nimport "example.com/other/api"\n');
  const result = w.check();
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /svc\/internal\/db\/store\.go:5\n  'db\/' imports from 'api\/'/);
  assert.match(result.stdout, /svc\/internal\/db\/store\.go:6\n  Forbidden import: 'forbidden_sdk'/);
  assert.match(result.stdout, /svc\/internal\/db\/store\.go:9\n  'db\/' imports from 'services\/'/);
  assert.doesNotMatch(result.stdout, /VIOLATION svc\/internal\/api\/handler\.go/);
  assert.match(result.stdout, /3 violation\(s\)\./);
});

test('Rust: crate, super and nested use trees, and paths written inline', async (t) => {
  const w = await workspace(t);
  await w.put('rs/Cargo.toml', '[package]\nname = "rs"\n');
  await w.put('rs/src/db/mod.rs', 'use crate::api::{routes, handlers::{self, Foo}};\npub(crate) use super::services::users;\nuse forbidden_sdk::Client;\nuse std::collections::HashMap;\n\nfn f() { crate::api::call(); }\n');
  await w.put('rs/src/api/routes.rs', 'use crate::db::models::User;\nuse super::super::db;\n');
  const result = w.check();
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /rs\/src\/db\/mod\.rs:1\n  'db\/' imports from 'api\/'/);
  assert.match(result.stdout, /rs\/src\/db\/mod\.rs:2\n  'db\/' imports from 'services\/'/);
  assert.match(result.stdout, /rs\/src\/db\/mod\.rs:3\n  Forbidden import: 'forbidden_sdk'/);
  assert.match(result.stdout, /rs\/src\/db\/mod\.rs:6\n  'db\/' imports from 'api\/'/);
  assert.doesNotMatch(result.stdout, /VIOLATION rs\/src\/api\/routes\.rs/);
  assert.match(result.stdout, /4 violation\(s\)\./);
});

test('a language the linter cannot read is named, never reported as a pass', async (t) => {
  const w = await workspace(t);
  await w.put('app/db/Repo.java', 'import app.api.Routes;\n');
  const result = w.check();
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /NOTE: boundaries are NOT checked for \.java files/);
  const brief = spawnSync('python3', ['scripts/session_brief.py'], { cwd: w.root, encoding: 'utf8', input: '{}' });
  assert.match(brief.stdout, /Boundaries are NOT checked for \.java files/);
});

test('rules are data: editing poise.json changes the linters, a broken one is reported', async (t) => {
  const w = await workspace(t);
  await w.put('app/services/users.py', 'import requests\n\nclass user_service:\n    pass\n');
  assert.equal(w.check().status, 0);
  await configure(w.root, (c) => {
    c.forbidden_packages.push({ package: 'requests', remediation: 'Use app/core/http.py.' });
    c.style.naming_rules = [{ glob: 'app/services/**/*.py', symbol_regex: '^[A-Z]', check: 'class', hint: 'Service classes are PascalCase.' }];
  });
  assert.match(w.check().stdout, /Forbidden import: 'requests'\n  REMEDIATION: Use app\/core\/http\.py\./);
  const style = spawnSync('python3', ['scripts/check_style.py'], { cwd: w.root, encoding: 'utf8' });
  assert.match(style.stdout, /Class 'user_service' does not match \^\[A-Z\]\.\n  REMEDIATION: Service classes are PascalCase\./);
  await w.put('poise.json', '{ not json');
  const broken = w.check();
  assert.equal(broken.status, 1);
  assert.match(broken.stdout, /POISE: poise\.json cannot be read[\s\S]*REMEDIATION: restore poise\.json/);
});
