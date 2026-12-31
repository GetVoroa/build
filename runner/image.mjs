// Send the finished image to Voroa's image store, through a small local registry that writes straight into it.
// The key arrives only now, after the build, works for one hour, and opens only this service's folder.
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { run } from './process.mjs';
import { BuildError } from './errors.mjs';

const REGISTRY = 'registry@sha256:ddf754342cfc8acc51a56d5d0ab6af06826461864460636d8bd5c546dab2a7b8'; // registry:3
const NAME = 'voroa-store';
const PORT = 5599;

const config = ({ endpoint, bucket, rootDir }) => `version: 0.1
log: { level: warn }
http: { addr: 127.0.0.1:${PORT} }
storage:
  s3:
    region: auto
    regionendpoint: ${endpoint}
    bucket: ${bucket}
    rootdirectory: ${rootDir}
    forcepathstyle: true
    chunksize: 67108864
  redirect: { disable: true }
  maintenance:
    uploadpurging: { enabled: false }
`;

async function startStore(work, store, signal) {
  for (const value of [...Object.values(store.key), store.endpoint, new URL(store.endpoint).host, store.bucket]) console.log(`::add-mask::${value}`);
  const file = join(work, 'store.yml');
  writeFileSync(file, config(store)); chmodSync(file, 0o644);
  // Names only on the command line; Docker reads the values from the environment.
  const env = { ...process.env, AWS_ACCESS_KEY_ID: store.key.accessKeyId, AWS_SECRET_ACCESS_KEY: store.key.secretAccessKey, AWS_SESSION_TOKEN: store.key.sessionToken };
  const { code } = await run('docker', ['run', '-d', '--rm', '--name', NAME, '--network', 'host', '-e', 'AWS_ACCESS_KEY_ID', '-e', 'AWS_SECRET_ACCESS_KEY',
    '-e', 'AWS_SESSION_TOKEN', '-v', `${file}:/etc/distribution/config.yml:ro`, REGISTRY], { env, signal, timeoutMs: 120_000 });
  if (code !== 0) throw new BuildError('store_failed');
  for (let i = 0; i < 40; i++) {
    if (await fetch(`http://127.0.0.1:${PORT}/v2/`).then((r) => r.ok, () => false)) return;
    await sleep(500);
  }
  throw new BuildError('store_failed');
}

export const digestFrom = (output) => (/digest: (sha256:[0-9a-f]{64}) size: \d+/.exec(output) || [])[1] || null;

// -> { digest, bytes }
export async function sendImage({ image, work, key, signal }) {
  const size = await run('docker', ['image', 'inspect', '-f', '{{.Size}}', image], { signal });
  if (size.code !== 0) throw new BuildError('store_failed');
  const target = `127.0.0.1:${PORT}/app:${key.tag}`;
  try {
    await startStore(work, key, signal);
    await run('docker', ['tag', image, target], { signal });
    for (let i = 0; i < 2; i++) { // layers that arrived are not sent again
      const pushed = await run('docker', ['push', target], { signal, timeoutMs: 9 * 60_000 / 2 });
      const digest = pushed.code === 0 && digestFrom(pushed.tail);
      if (digest) return { digest, bytes: Number(size.tail.trim()) || null };
    }
    throw new BuildError('store_failed');
  } finally { await run('docker', ['rm', '-f', NAME]); }
}
