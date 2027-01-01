import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { repo, adapter, render, extensionValues, opencodeValues } from './fixtures.mjs';

// Typecheck each generated TypeScript adapter against the pinned agent API, so
// a template written for an API that does not exist fails here, not in a user's repo.
const opencode = join(repo, 'poise/templates/agents/opencode');
const targets = [
  ['.pi/extensions/harness.ts', join(adapter, '.pi/extensions/harness.ts.tmpl'), extensionValues],
  ['.opencode/plugins/harness.ts', join(opencode, '.opencode/plugins/harness.ts.tmpl'), opencodeValues],
];

const root = await mkdtemp(join(repo, '.pi-test-typecheck-'));
try {
  const files = [];
  for (const [path, template, values] of targets) {
    const file = join(root, path);
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, await render(template, values));
    files.push(file);
  }
  const result = spawnSync(process.execPath, [
    join(repo, 'node_modules/typescript/bin/tsc'), '--noEmit', '--strict',
    '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
    '--skipLibCheck', ...files,
  ], { cwd: repo, stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await rm(root, { recursive: true, force: true });
}
