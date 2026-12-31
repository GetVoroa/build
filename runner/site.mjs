// A single-page site can build without error and still have nothing to serve. Look inside the image before sending it.
import { run } from './process.mjs';
import { BuildError } from './errors.mjs';

// Runs in the built image: no network, small limits.
const PROBE = `[ -f /Caddyfile ] || exit 0
grep -qE "^[[:space:]]*php_(server|fastcgi)" /Caddyfile && exit 0
r="$(sed -n "s/^[[:space:]]*root \\* //p" /Caddyfile | head -1)"
[ -n "$r" ] || exit 0
[ -f "$r/index.html" ] || echo VOROA_NO_SITE`;

export async function checkSite({ image, signal }) {
  const { tail } = await run('docker', ['run', '--rm', '--network', 'none', '--memory', '256m', '--cpus', '0.5', '--pids-limit', '128',
    '--entrypoint', '/bin/sh', image, '-c', PROBE], { signal, timeoutMs: 30_000 });
  if (tail.split('\n').includes('VOROA_NO_SITE')) throw new BuildError('no_site');
}
