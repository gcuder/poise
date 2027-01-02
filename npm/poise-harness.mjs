#!/usr/bin/env node
// npx poise-harness@latest: installs poise from this package, or updates it.
// The work is done by install.sh, which is told to copy from here and to download nothing.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);

if (args.some((arg) => !['--command', '--uninstall'].includes(arg))) {
  const help = args.includes('--help') || args.includes('-h');
  (help ? console.log : console.error)(`usage: npx poise-harness@latest [--command | --uninstall]

Installs both parts of poise: the harness generator for Claude Code, OpenCode,
Codex and Pi, and the poise command with the dashboard. Run it again to update both.

  --command     only the poise command, without the harness generator
  --uninstall   remove both`);
  process.exit(help ? 0 : 2);
}

const done = spawnSync('sh', [join(root, 'install.sh'), ...args], { stdio: 'inherit', env: { ...process.env, POISE_SRC: root } });
if (done.error) {
  console.error('poise: sh was not found. On Windows, run this in WSL or Git Bash.');
  process.exit(1);
}
process.exit(done.status ?? 1);
