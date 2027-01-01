import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

export const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const adapter = join(repo, 'poise/templates/agents/pi');
export async function render(source, replacements = {}) {
  const text = await readFile(source, 'utf8');
  return text.replace(/\{\{([A-Z_]+)\}\}/g, (_, name) => {
    if (!(name in replacements)) throw new Error(`Unfilled placeholder ${name} in ${source}`);
    return replacements[name];
  });
}
// Every fixture is generated the way a real repo is: a poise.json, then
// `poise.py init`. Nothing is rendered by hand, so the tests cover the generator.
export const skill = join(repo, 'poise');
export const poise = join(skill, 'scripts/poise.py');
// A small layered Python app: db → services → api, `core` cross-cutting,
// packaged under app/ so imports read `from app.db import …`.
export const baseConfig = {
  repo_name: 'fixture', description: 'A fixture.', language: 'python', agents: [],
  layers: ['db', 'services', 'api'], cross_cutting: ['core'],
  forbidden_packages: [{ package: 'forbidden_sdk', remediation: 'Use the approved SDK; see docs/conventions.md#dependencies' }],
  restricted_packages: [{ package: 'google.cloud.storage', allowed_layers: ['db'], remediation: 'Call app/db/blobs.py instead. See docs/conventions.md#storage.' }],
  style: {
    max_file_lines: 400, source_extensions: ['.py', '.ts', '.tsx', '.go', '.rs', '.java'],
    banned_logging: [{ pattern: '\\bprint\\s*\\(', label: 'print()' }], logger_hint: 'use structured logging.',
  },
  commands: { run: '', test: '', lint: '', typecheck: '', format: '', deploy: '' },
  checks: [],
};
// What slop-guard's installer leaves in a repository, reduced to the files poise recognises a pack by.
export const slopGuardPack = {
  python: { '__main__.py': 'raise SystemExit(0)\n', 'cli.py': 'import argparse\nparser = argparse.ArgumentParser(prog="slop-guard")\n' },
  oxlint: { 'index.ts': 'export default { meta: { name: "slop-guard" }, rules: {} };\n', 'smells/index.ts': 'export default { meta: { name: "slop-guard-smells" } };\n' },
};
export function poiseCli(root, ...args) {
  return spawnSync('python3', [poise, ...args, '--repo', root], { encoding: 'utf8' });
}
export async function generate(root, config = {}) {
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'poise.json'), JSON.stringify({ ...baseConfig, ...config }, null, 2));
  const result = poiseCli(root, 'init');
  if (result.status !== 0) throw new Error(`poise init failed:\n${result.stdout}${result.stderr}`);
  for (const layer of [...(config.layers ?? baseConfig.layers), ...(config.cross_cutting ?? baseConfig.cross_cutting)]) {
    await mkdir(join(root, 'app', layer), { recursive: true });
    await writeFile(join(root, 'app', layer, '__init__.py'), '');
  }
  return result;
}
// Rewrite poise.json in a generated fixture (rules are data: no re-render needed).
export async function configure(root, change) {
  const path = join(root, 'poise.json');
  const config = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, JSON.stringify(change(config) ?? config, null, 2));
}
export async function fixture(t, config = {}, transform = (source) => source) {
  // Inside repo so the generated extension resolves the actual Pi dev dependency.
  // Space and apostrophe exercise argv paths and JSON stdin (not shell quoting).
  const root = await mkdtemp(join(repo, ".pi-test-space '"));
  const sessions = new Set();
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    for (const session of sessions) {
      const hash = createHash('sha256').update(root + '\0' + session).digest('hex');
      await rm(join(tmpdir(), `poise-plan-gate-pi-${hash}.json`), { force: true });
    }
  });
  const put = async (path, content) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  await generate(root, { agents: ['pi'], layers: ['primitive', 'service'], cross_cutting: [], restricted_packages: [], ...config });
  const extension = join(root, '.pi/extensions/harness.ts');
  await writeFile(extension, transform(await readFile(extension, 'utf8')));
  const handlers = new Map();
  const messages = [];
  const factory = (await import(pathToFileURL(join(root, '.pi/extensions/harness.ts')).href)).default;
  factory({ on: (event, handler) => handlers.set(event, handler), sendMessage: (message) => messages.push(message) });
  const randomSession = randomUUID();
  const ctx = { cwd: root, sessionManager: { getSessionId: () => { sessions.add(randomSession); return randomSession; } }, signal: undefined };
  const call = (toolName, path, context = ctx) => {
    sessions.add(context.sessionManager.getSessionId());
    return handlers.get('tool_call')({ toolName, input: { path } }, context);
  };
  return { root, put, handlers, messages, ctx, call };
}
