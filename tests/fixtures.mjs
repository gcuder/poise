import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

export const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const core = join(repo, 'poise/templates/core');

/** A template with every `{{PLACEHOLDER}}` filled from `replacements`; an unfilled one is an error. */
export async function render(source, replacements = {}) {
  const text = await readFile(source, 'utf8');
  return text.replace(/\{\{([A-Z_]+)\}\}/g, (_, name) => {
    if (!(name in replacements)) throw new Error(`Unfilled placeholder ${name} in ${source}`);
    return replacements[name];
  });
}

/** Values for the two linter templates: layers `primitive → service`, one forbidden and one restricted package. */
export const linterValues = {
  REPO_NAME: 'fixture', LAYER_MODEL_COMMENT: 'primitive → service', CROSS_CUTTING_LIST: 'core',
  LAYERS_LIST: "'primitive', 'service',", CROSS_CUTTING_SET: "'core',",
  FORBIDDEN_PACKAGES_DICT: "'forbidden_sdk': 'Use the approved SDK; see docs/conventions.md#dependencies',",
  RESTRICTED_PACKAGES_DICT: "'google.cloud.storage': {'allowed_layers': {'primitive'}, 'remediation': 'Call primitive/storage.py instead.'},",
  FILE_EXTENSION: 'py', MAX_FILE_LINES: '400',
  BANNED_LOGGING_CALLS_LIST: '(r"\\bprint\\s*\\(", "print()"),',
  LOGGER_HINT: 'use structured logging', NAMING_RULES_LIST: '', COMPONENT_RULES_LIST: '',
  SOURCE_EXTENSIONS_SET: '".py", ".ts"',
};

/**
 * A throwaway git repository with the rendered core scripts in scripts/.
 * Its path has a space and an apostrophe: nothing may depend on shell quoting.
 * `options.harness` puts the harness in that subdirectory of the repository.
 */
export async function workspace(t, scripts, values = {}, options = {}) {
  const top = await mkdtemp(join(tmpdir(), "poise fixture ' "));
  t.after(() => rm(top, { recursive: true, force: true }));
  const root = join(top, options.harness ?? '.');
  await mkdir(root, { recursive: true });
  const put = async (path, content) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  for (const name of scripts) {
    await put(`scripts/${name}`, await render(join(core, `scripts/${name}.tmpl`), { ...linterValues, ...values }));
  }
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: top });
  git('config', 'user.email', 'dev@example.com');
  git('config', 'user.name', 'Dev');
  git('config', 'commit.gpgsign', 'false');
  // No POISE_PROJECT_DIR: the scripts find the harness root from their own location.
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('POISE') || key === 'CLAUDE_PROJECT_DIR') delete env[key];
  const py = (args, options = {}) => spawnSync('python3', args, {
    cwd: options.cwd ?? root, encoding: 'utf8', input: options.input ?? '', env: { ...env, ...options.env },
  });
  const read = (path) => readFile(join(root, path), 'utf8');
  return { top, root, put, git, py, read };
}
