// The code: exactly the commit Voroa asked for, and nothing else.
import { existsSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { run } from './process.mjs';
import { BuildError } from './errors.mjs';

export async function checkout({ source, commit, token, repository, log, signal }) {
  mkdirSync(source, { recursive: true });
  // Large files (Git LFS) stay pointers, as in a build on Voroa.
  // The token goes through the environment, so it is in no command line and no file the build can see.
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}` };
  const git = async (...args) => {
    const { code } = await run('git', ['-C', source, ...args], { env, signal, onLine: (l) => log.line(l) });
    if (code !== 0) throw new BuildError('clone_failed');
  };
  await git('init', '-q');
  await git('fetch', '-q', '--depth', '1', '--no-tags', `https://github.com/${repository}.git`, commit);
  await git('-c', 'advice.detachedHead=false', 'checkout', '-q', 'FETCH_HEAD');
}

// inside(root, path) -> the real path, or null when it is missing or leads outside root (a symlink can).
export function inside(root, path) {
  const wanted = resolve(root, `./${String(path || '.').replace(/^\/+/, '')}`);
  if (!existsSync(wanted)) return null;
  const real = realpathSync(wanted);
  const base = realpathSync(root);
  return real === base || real.startsWith(base + sep) ? real : null;
}

export function buildFolder(source, baseDir) {
  const folder = inside(source, baseDir);
  if (!folder || !statSync(folder).isDirectory()) throw new BuildError('root_missing');
  return folder;
}
