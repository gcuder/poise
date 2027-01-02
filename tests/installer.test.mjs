import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, readdir, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { repo, baseConfig } from './fixtures.mjs';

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

test('the install line is npx, every place has one version, and nothing is piped into a shell', async () => {
  const version = /^version: "(.+)"$/m.exec(await readFile(join(repo, 'poise/SKILL.md'), 'utf8'))[1];
  const pack = JSON.parse(await readFile(join(repo, 'package.json'), 'utf8'));
  assert.deepEqual([pack.name, pack.version, pack.private, pack.bin], ['poise-harness', version, undefined, { 'poise-harness': 'npm/poise-harness.mjs' }]);
  assert.equal(pack.repository.url, 'git+https://github.com/gcuder/poise.git', 'npm checks this against the repository that publishes');
  // Without Node.js: the installer of one release, which installs that release.
  const installer = await readFile(join(repo, 'install.sh'), 'utf8');
  assert.match(installer, new RegExp(`^RELEASE="${version.replaceAll('.', '\\.')}"$`, 'm'), 'install.sh installs its own release');
  assert.match(installer, /^REF="\$\{POISE_REF:-\$RELEASE\}"$/m, 'and no moving branch, unless one is named');
  const readme = await readFile(join(repo, 'README.md'), 'utf8');
  assert.ok(readme.includes(`\`curl -fsSLO https://raw.githubusercontent.com/gcuder/poise/${version}/install.sh\`, then \`sh install.sh\`. This installs release ${version} |`));
  for (const page of ['README.md', 'dashboard/README.md', 'install.sh', 'Makefile', 'CONTRIBUTING.md', 'dashboard/poise_dashboard/commands.py']) {
    const text = await readFile(join(repo, page), 'utf8');
    assert.ok(text.includes('npx poise-harness@latest'), `${page} names the install line`);
    assert.doesNotMatch(text, /poise\/(main|HEAD)\/install\.sh/, `${page} names a release, not a branch`);
    assert.doesNotMatch(text, /install\.sh[^\n]*\|\s*(sh|bash)\b/, `${page} runs a downloaded file, not a pipe`);
  }
});

test('the npm package installs the harness generator and the dashboard from its own files, updates both, and removes both', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'poise npm '));
  t.after(() => rm(home, { recursive: true, force: true }));
  const version = /^version: "(.+)"$/m.exec(await readFile(join(repo, 'poise/SKILL.md'), 'utf8'))[1];
  // What `npm publish` would send, unpacked the way npx unpacks it.
  const packed = spawnSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', home], { cwd: repo, encoding: 'utf8' });
  assert.equal(packed.status, 0, packed.stderr);
  const [{ filename, files }] = JSON.parse(packed.stdout);
  const paths = files.map((file) => file.path);
  for (const path of ['npm/poise-harness.mjs', 'install.sh', 'poise/SKILL.md', 'poise/scripts/poise.py', 'dashboard/poise_dashboard/__main__.py', 'LICENSE']) assert.ok(paths.includes(path), path);
  assert.deepEqual(paths.filter((path) => /^(tests|assets|node_modules|\.github|dashboard\/screenshots)\/|__pycache__|\.test\./.test(path)), [], 'only what an install needs');
  assert.equal(spawnSync('tar', ['-xzf', join(home, filename), '-C', home]).status, 0);
  const env = { ...process.env, HOME: home, ZDOTDIR: '', CODEX_HOME: '', PI_CODING_AGENT_DIR: '', POISE_SRC: '', POISE_REF: 'no-such-ref', POISE_NO_PROFILE: '1', PYTHONPATH: '' };
  const npx = (...args) => spawnSync('node', [join(home, 'package/npm/poise-harness.mjs'), ...args], { cwd: home, encoding: 'utf8', env });
  const first = npx();
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, new RegExp(`poise ${version.replaceAll('.', '\\.')} is installed for Claude Code, OpenCode, Codex and Pi\\.`));
  assert.doesNotMatch(first.stdout, /Downloading/, 'the package is the source');
  const dests = ['.claude/skills/poise', '.codex/skills/poise', '.pi/agent/skills/poise'].map((dest) => join(home, dest));
  for (const dest of dests) {
    await access(join(dest, 'scripts/poise.py'));
    await access(join(dest, 'templates/core/scripts/post_edit.py.tmpl'));
  }
  const command = join(home, '.local/bin/poise'), dashboard = join(home, '.local/share/poise/poise_dashboard');
  const said = () => spawnSync(command, ['--version'], { cwd: home, encoding: 'utf8', env });
  assert.equal(said().stdout, `poise ${version}\n`, said().stderr);
  // One line installs both parts whole: the harness generator for every agent, and the dashboard.
  const listed = async (dir) => (await readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile() && !entry.parentPath.includes('__pycache__')).map((entry) => join(entry.parentPath, entry.name).slice(dir.length)).sort();
  for (const dest of dests) assert.deepEqual(await listed(dest), await listed(join(repo, 'poise')), dest);
  assert.deepEqual(await listed(dashboard), await listed(join(repo, 'dashboard/poise_dashboard')));
  // The installed dashboard starts for a person, and serves its page and what the page loads.
  const person = { ...env, XDG_CONFIG_HOME: join(home, 'config') };
  for (const name of ['POISE_AGENT', 'CLAUDECODE', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'CODEX_THREAD_ID', 'SSH_CONNECTION', 'CLAUDE_PROJECT_DIR']) delete person[name];
  const running = spawn(command, ['--no-browser'], { cwd: home, env: person });
  t.after(() => running.kill('SIGKILL'));
  const link = await new Promise((done, fail) => {
    let text = '', errors = '';
    running.stderr.on('data', (chunk) => { errors += chunk; });
    running.stdout.on('data', (chunk) => { text += chunk; const found = /http:\/\/127\.0\.0\.1:\d+/.exec(text); if (found && text.includes('Ctrl-C')) done(found[0]); });
    running.on('close', () => fail(new Error(`the dashboard ended: ${errors}`)));
  });
  assert.match(await (await fetch(`${link}/`)).text(), /<title>Poise<\/title>/);
  for (const asset of ['/app.js', '/app.css', '/views/settings.js']) assert.equal((await fetch(link + asset)).status, 200, asset);
  running.kill('SIGTERM');
  // Run again to update. Both parts are replaced, whichever was older, and what an older version left behind is gone.
  for (const dest of dests) await writeFile(join(dest, 'SKILL.md'), (await readFile(join(dest, 'SKILL.md'), 'utf8')).replace(`version: "${version}"`, 'version: "1.0.0"'));
  await writeFile(join(dashboard, '__init__.py'), '__version__ = "1.0.0"\n');
  await writeFile(join(dests[0], 'stale-file'), 'old');
  await writeFile(join(dashboard, 'stale.py'), 'old');
  assert.equal(said().stdout, 'poise 1.0.0\n');
  assert.equal(npx().status, 0);
  assert.equal(said().stdout, `poise ${version}\n`, 'the dashboard is updated');
  for (const dest of dests) assert.match(await readFile(join(dest, 'SKILL.md'), 'utf8'), new RegExp(`^version: "${version.replaceAll('.', '\\.')}"$`, 'm'), 'and the harness generator');
  await assert.rejects(access(join(dests[0], 'stale-file')));
  await assert.rejects(access(join(dashboard, 'stale.py')));
  assert.equal(npx('--command').status, 0);
  assert.equal(npx('--help').status, 0);
  assert.match(npx('--help').stdout, /usage: npx poise-harness@latest/);
  const wrong = npx('--force');
  assert.deepEqual([wrong.status, /usage:/.test(wrong.stderr)], [2, true], 'an option it does not know installs nothing');
  assert.equal(npx('--uninstall').status, 0);
  for (const dest of [...dests, join(home, '.local/bin/poise'), join(home, '.local/share/poise')]) await assert.rejects(access(dest));
});

test('the Claude Code plugin installs the poise command when a session starts, and updates it with the plugin', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'poise plugin '));
  t.after(() => rm(home, { recursive: true, force: true }));
  const version = /^version: "(.+)"$/m.exec(await readFile(join(repo, 'poise/SKILL.md'), 'utf8'))[1];
  // The plugin is this repository, and Claude Code loads hooks/hooks.json from its root.
  const hooks = JSON.parse(await readFile(join(repo, 'hooks/hooks.json'), 'utf8')).hooks.SessionStart;
  assert.deepEqual(hooks.map((entry) => [entry.matcher, entry.hooks.length, entry.hooks[0].type]), [['startup', 1, 'command']]);
  await assert.rejects(access(join(repo, 'bin')), 'a bin folder at the root would be put on Claude Code\'s PATH, and keeps some of its apps from installing the plugin');
  const env = { ...process.env, HOME: home, ZDOTDIR: '', SHELL: '/bin/zsh', CLAUDE_PLUGIN_ROOT: repo, POISE_SRC: '', POISE_REF: 'no-such-ref', PYTHONPATH: '' };
  const start = () => spawnSync('sh', ['-c', hooks[0].hooks[0].command], { cwd: home, encoding: 'utf8', env });
  const said = () => spawnSync(join(home, '.local/bin/poise'), ['--version'], { encoding: 'utf8', env }).stdout;
  const stamp = (number) => writeFile(join(home, '.local/share/poise/poise_dashboard/__init__.py'), `__version__ = "${number}"\n`);
  const first = start();
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /^installed .*\/\.local\/bin\/poise\n.* is not on your PATH\./, 'Claude reads this, and can pass it on');
  assert.equal(said(), `poise ${version}\n`);
  // Only the command: the plugin is the skill already, and a hook leaves the shell's profile alone.
  await assert.rejects(access(join(home, '.claude/skills/poise')));
  await assert.rejects(access(join(home, '.zshrc')));
  assert.deepEqual([start().stdout, start().status], ['', 0], 'nothing to do, nothing said');
  await stamp('2.2.9');
  assert.match(start().stdout, /^installed /, 'an updated plugin updates the command');
  assert.equal(said(), `poise ${version}\n`);
  await stamp('99.0.0');
  assert.equal(start().stdout, '', 'a newer command, from the install line, is kept');
  assert.equal(said(), 'poise 99.0.0\n');
  // A folder that cannot be written does not disturb the session.
  const nowhere = spawnSync('sh', ['-c', hooks[0].hooks[0].command], { cwd: home, encoding: 'utf8', env: { ...env, HOME: '/dev/null/nowhere' } });
  assert.equal(nowhere.status, 0);
});

test('a skill that came alone, as from skills.sh, ends init and upgrade with the line that installs the poise command', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'poise alone '));
  t.after(() => rm(home, { recursive: true, force: true }));
  const version = /^version: "(.+)"$/m.exec(await readFile(join(repo, 'poise/SKILL.md'), 'utf8'))[1];
  const alone = join(home, '.agents/skills/poise'), project = join(home, 'project');
  await cp(join(repo, 'poise'), alone, { recursive: true, filter: (source) => !source.includes('__pycache__') });
  await mkdir(project);
  await writeFile(join(project, 'poise.json'), JSON.stringify(baseConfig, null, 2));
  const env = { ...process.env, HOME: home, PYTHONDONTWRITEBYTECODE: '1', POISE_NO_PROFILE: '1' };
  const run = (skill, ...args) => spawnSync('python3', [join(skill, 'scripts/poise.py'), ...args, '--repo', project], { encoding: 'utf8', env });
  const line = (out) => /poise command, which opens the dashboard, is missing or older than this poise\. Install it:\n {2}(.+)\n$/.exec(out.stdout)?.[1];
  // With nothing else around, the package of the same version is the source.
  const init = run(alone, 'init');
  assert.equal(init.status, 0, init.stdout + init.stderr);
  assert.equal(line(init), `npx poise-harness@${version} --command`);
  assert.equal(line(run(alone, 'upgrade', '--dry-run')), undefined, 'a preview installs nothing, so it asks for nothing');
  // A plugin, a clone and the npm package have the dashboard next to the skill: it is installed from there.
  const beside = line(run(join(repo, 'poise'), 'upgrade'));
  assert.equal(beside, `POISE_SRC="${repo}" sh "${repo}/install.sh" --command`);
  assert.equal(spawnSync('sh', ['-c', beside], { encoding: 'utf8', env }).status, 0);
  assert.equal(spawnSync(join(home, '.local/bin/poise'), ['--version'], { encoding: 'utf8', env }).stdout, `poise ${version}\n`);
  // Once the command is there and not older, nothing more is said, by either skill.
  for (const skill of [alone, join(repo, 'poise')]) assert.equal(line(run(skill, 'upgrade')), undefined);
  await writeFile(join(home, '.local/share/poise/poise_dashboard/__init__.py'), '__version__ = "1.0.0"\n');
  assert.equal(line(run(alone, 'upgrade')), `npx poise-harness@${version} --command`, 'an updated skill updates the command');
  // Another program of this name is left alone.
  await writeFile(join(home, '.local/bin/poise'), '#!/bin/sh\necho somebody else\n', { mode: 0o755 });
  assert.equal(line(run(alone, 'upgrade')), undefined);
  // The skill tells the agent to run the line.
  assert.match(await readFile(join(repo, 'poise/SKILL.md'), 'utf8'), /ends with a line to install the `poise` command, run that line/);
});
