// Build from the repository's own Dockerfile. Build variables are passed as build arguments, as on Voroa.
import { run } from './process.mjs';
import { inside } from './source.mjs';
import { BuildError, reasonFrom } from './errors.mjs';

export function dockerfileArgs({ file, image, folder, env }) {
  return ['build', '--progress', 'plain', '--provenance=false', '-f', file, '-t', image, ...env.flatMap((e) => ['--build-arg', `${e.key}=${e.value}`]), folder];
}

export async function buildWithDockerfile({ source, folder, image, recipe, log, signal, timeoutMs }) {
  const file = inside(source, `${recipe.baseDir || '.'}/${recipe.dockerfilePath || 'Dockerfile'}`);
  if (!file) throw new BuildError('dockerfile_missing');
  const { code, timedOut, tail } = await run('docker', dockerfileArgs({ file, image, folder, env: recipe.env }), { signal, timeoutMs, onLine: (l) => log.line(l) });
  if (timedOut) throw new BuildError('timed_out');
  if (code !== 0) throw new BuildError(reasonFrom(tail));
}
