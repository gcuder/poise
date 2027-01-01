import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { repo } from './fixtures.mjs';

test('installer supports Pi agent-dir override, paths with spaces, sync/status/uninstall, and no partial overwrite', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'poise installer '));
  t.after(() => rm(home, { recursive: true, force: true }));
  const piDir = join(home, 'custom pi');
  const codexDir = join(home, 'custom codex');
  const command = (target, ...args) => spawnSync('make', [target, ...args], {
    cwd: repo, encoding: 'utf8',
    env: { ...process.env, HOME: home, ZDOTDIR: '', CODEX_HOME: codexDir, PI_CODING_AGENT_DIR: piDir },
  });
  const dests = [join(home, '.claude/skills/poise'), join(codexDir, 'skills/poise'), join(piDir, 'skills/poise')];
  const installed = command('install');
  assert.equal(installed.status, 0, installed.stdout + installed.stderr);
  for (const dest of dests) {
    assert.match(await readFile(join(dest, 'SKILL.md'), 'utf8'), /scripts\/poise\.py init/);
    await access(join(dest, 'scripts/poise.py'));
    await access(join(dest, 'templates/agents/pi/.pi/extensions/harness.ts.tmpl'));
  }
  await access(join(home, '.local/bin/poise'));
  assert.match(command('install-check').stdout, /Pi[\s\S]*in sync/);
  // Install refuses if ANY target exists before writing another target.
  await rm(dests[0], { recursive: true });
  assert.notEqual(command('install').status, 0);
  await assert.rejects(access(dests[0]));
  await writeFile(join(dests[2], 'SKILL.md'), 'drift');
  assert.match(command('install-check').stdout, /Pi[\s\S]*drifted/);
  assert.equal(command('sync').status, 0);
  assert.match(command('install-check').stdout, /Pi[\s\S]*in sync/);
  await mkdir(join(piDir, 'skills/unrelated'), { recursive: true });
  await writeFile(join(piDir, 'skills/unrelated/keep'), 'keep');
  assert.equal(command('uninstall', 'FORCE=1').status, 0);
  for (const dest of [...dests, join(home, '.local/bin/poise')]) await assert.rejects(access(dest));
  await access(join(piDir, 'skills/unrelated/keep'));
});

test('install.sh installs without a clone, updates in place, and removes only its own directories', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'poise curl install '));
  t.after(() => rm(home, { recursive: true, force: true }));
  const piDir = join(home, 'custom pi');
  const run = (...args) => spawnSync('sh', [join(repo, 'install.sh'), ...args], {
    encoding: 'utf8', env: { ...process.env, HOME: home, ZDOTDIR: '', CODEX_HOME: join(home, 'cx'), PI_CODING_AGENT_DIR: piDir, POISE_SRC: repo },
  });
  const dests = [join(home, '.claude/skills/poise'), join(home, 'cx/skills/poise'), join(piDir, 'skills/poise')];
  const first = run();
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, /poise \d+\.\d+\.\d+ is installed for Claude Code, OpenCode, Codex and Pi\./);
  for (const dest of dests) {
    await access(join(dest, 'SKILL.md'));
    await access(join(dest, 'scripts/poise.py'));
    await access(join(dest, 'templates/core/scripts/post_edit.py.tmpl'));
  }
  // The installed copy can generate a harness on its own.
  const target = join(home, 'some repo');
  await mkdir(target);
  await writeFile(join(target, 'go.mod'), 'module example.com/x\n');
  const cli = (...args) => spawnSync('python3', [join(dests[0], 'scripts/poise.py'), ...args, '--repo', target], { encoding: 'utf8' });
  assert.equal(cli('detect', '--write').status, 0);
  assert.equal(cli('init', '--agents', 'codex').status, 0);
  await access(join(target, '.codex/hooks/pre_edit.sh'));
  // Running it again updates; stale files from an older install do not survive.
  await writeFile(join(dests[2], 'stale-file'), 'old');
  await mkdir(join(piDir, 'skills/unrelated'), { recursive: true });
  await writeFile(join(piDir, 'skills/unrelated/keep'), 'keep');
  assert.equal(run().status, 0);
  await assert.rejects(access(join(dests[2], 'stale-file')));
  // A source without the skill installs nothing and says so.
  const bad = spawnSync('sh', [join(repo, 'install.sh')], { encoding: 'utf8', env: { ...process.env, HOME: home, POISE_SRC: home } });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Nothing was installed/);
  assert.equal(run('--uninstall').status, 0);
  for (const dest of dests) await assert.rejects(access(dest));
  await access(join(piDir, 'skills/unrelated/keep'));
});

test('install.sh installs the poise command, finds a Python, and sets up the PATH once', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'poise command ')), bin = join(home, '.local/bin/poise'), elsewhere = join(home, 'elsewhere');
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = { ...process.env, HOME: home, ZDOTDIR: '', SHELL: '/bin/zsh', CODEX_HOME: '', PI_CODING_AGENT_DIR: '', XDG_CONFIG_HOME: '', POISE_SRC: repo, PYTHONPATH: '' };
  const run = (extra = {}, ...args) => { const done = spawnSync('sh', [join(repo, 'install.sh'), ...args], { encoding: 'utf8', env: { ...env, ...extra } }); assert.equal(done.status, 0, done.stdout + done.stderr); return done.stdout; };
  const profile = () => readFile(join(home, '.zshrc'), 'utf8').catch(() => '');
  assert.match(run({ POISE_NO_PROFILE: '1' }), /is not on your PATH/);
  assert.equal(await profile(), '');
  await writeFile(join(home, '.zshrc'), 'alias ll=ls');
  assert.match(run(), /Open a new terminal, then type poise/);
  run();
  assert.equal(await profile(), 'alias ll=ls\nexport PATH="$HOME/.local/bin:$PATH" # added by poise\n', 'once, and below what was there');
  const on = { PATH: `${join(home, '.local/bin')}:${process.env.PATH}` };
  assert.match(run(on), /\nType poise in any folder/);

  // It works in any folder, whatever Python files are there, and reads the skill installed with it.
  await mkdir(elsewhere);
  await writeFile(join(elsewhere, 'json.py'), 'raise SystemExit("the wrong json")\n');
  const poise = (args, extra = {}) => spawnSync('poise', args, { cwd: elsewhere, encoding: 'utf8', env: { ...env, ...on, ...extra } });
  const version = /^version: "(.+)"$/m.exec(await readFile(join(repo, 'poise/SKILL.md'), 'utf8'))[1];
  assert.equal(poise(['--version']).stdout, `poise ${version}\n`);
  assert.match(poise(['doctor']).stderr, /generate harness for this repo/);
  // macOS comes with an older python3: a newer one under its own name is used.
  const tools = join(home, 'tools'), python = spawnSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).stdout.trim();
  await mkdir(tools);
  await writeFile(join(tools, 'python3'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const old = { PATH: `${join(home, '.local/bin')}:${tools}:/bin` };
  await writeFile(join(tools, 'python3.12'), `#!/bin/sh\nexec "${python}" "$@"\n`, { mode: 0o755 });
  assert.equal(poise(['--version'], old).stdout, `poise ${version}\n`);

  // Another program with this name is left alone, by installing and by removing.
  run({}, '--uninstall');
  await assert.rejects(access(bin));
  await assert.rejects(access(join(home, '.local/share/poise')));
  await writeFile(bin, '#!/bin/sh\necho somebody else\n', { mode: 0o755 });
  assert.match(run(on), /belongs to another program/);
  run({}, '--uninstall');
  assert.match(await readFile(bin, 'utf8'), /somebody else/);
});

test('the install lines download the installer of the release they name, and nothing is piped into a shell', async () => {
  const version = /^version: "(.+)"$/m.exec(await readFile(join(repo, 'poise/SKILL.md'), 'utf8'))[1];
  const installer = await readFile(join(repo, 'install.sh'), 'utf8');
  assert.match(installer, new RegExp(`^RELEASE="${version.replaceAll('.', '\\.')}"$`, 'm'), 'install.sh installs its own release');
  assert.match(installer, /^REF="\$\{POISE_REF:-\$RELEASE\}"$/m, 'and no moving branch, unless one is named');
  const lines = `curl -fsSLO https://raw.githubusercontent.com/gcuder/poise/${version}/install.sh\nsh install.sh\n`;
  const pages = ['README.md', 'dashboard/README.md', 'install.sh', 'Makefile', 'CONTRIBUTING.md', 'dashboard/poise_dashboard/commands.py'];
  for (const page of pages) {
    const text = await readFile(join(repo, page), 'utf8');
    if (page.endsWith('README.md')) assert.ok(text.includes(lines), `${page} shows the install lines of ${version}`);
    assert.doesNotMatch(text, /poise\/(main|HEAD)\/install\.sh/, `${page} names a release, not a branch`);
    assert.doesNotMatch(text, /install\.sh[^\n]*\|\s*(sh|bash)\b/, `${page} runs a downloaded file, not a pipe`);
  }
  // What the command prints is the same two lines, for its own version.
  const shown = spawnSync('python3', ['-c', 'from poise_dashboard.commands import INSTALL; print(INSTALL)'], { encoding: 'utf8', env: { ...process.env, PYTHONPATH: join(repo, 'dashboard'), PYTHONDONTWRITEBYTECODE: '1' } });
  assert.equal(shown.stdout.replace(/\n {2}/g, '\n'), lines, shown.stderr);
});
