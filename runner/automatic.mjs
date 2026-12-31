// Build without a Dockerfile: Railpack reads the repository and writes a plan, Docker builds the plan.
// These rules match how Voroa builds the same service on its own machines. Change them there and here together.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from './process.mjs';
import { BuildError, reasonFrom } from './errors.mjs';

const VERSION = '0.40.1';
const SHA256 = '2842de93e68713af9037e0bc0a398d7da78f3b96aa4804303a638db2bc69bd30';
const URL = `https://github.com/railwayapp/railpack/releases/download/v${VERSION}/railpack-v${VERSION}-x86_64-unknown-linux-musl.tar.gz`;
const FRONTEND = `ghcr.io/railwayapp/railpack-frontend:v${VERSION}@sha256:f1973377693af30c9b37a92c97c661c07b277ccdc6be909213c74c771f8d2d6d`;

async function install(work, signal) {
  const res = await fetch(URL, { signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) }).catch(() => null);
  const file = res && res.ok ? Buffer.from(await res.arrayBuffer()) : null;
  if (!file || createHash('sha256').update(file).digest('hex') !== SHA256) throw new BuildError('setup_failed');
  writeFileSync(join(work, 'railpack.tgz'), file);
  const { code } = await run('tar', ['-xzf', join(work, 'railpack.tgz'), '-C', work, 'railpack'], { signal });
  if (code !== 0) throw new BuildError('setup_failed');
  return join(work, 'railpack');
}

// The Docker that comes with the machine cannot merge layers, which the plan needs, so the build gets its own builder.
const BUILDER = 'voroa';
async function createBuilder(signal) {
  const { code, tail } = await run('docker', ['buildx', 'create', '--name', BUILDER, '--driver', 'docker-container', '--driver-opt', 'image=moby/buildkit:v0.35.2@sha256:806a47f64ca083ba5729962932a9a5221cce2caf09948e20e671161835091f0c', '--bootstrap'], { signal, timeoutMs: 180_000 });
  if (code !== 0) { console.error(tail); throw new BuildError('setup_failed'); }
}

const read = (folder, name) => (existsSync(join(folder, name)) ? readFileSync(join(folder, name), 'utf8') : '');

// The version chosen in Voroa is used only when the repository does not name one itself.
function nodeVersion(folder, chosen) {
  const named = existsSync(join(folder, '.nvmrc')) || existsSync(join(folder, '.node-version')) || read(folder, 'package.json').includes('"engines"');
  return chosen && !named ? chosen : null;
}
function pythonVersion(folder) {
  const has = (name) => existsSync(join(folder, name));
  if (has('package.json') || !['requirements.txt', 'pyproject.toml', 'Pipfile', 'setup.py'].some(has)) return null;
  if (has('.tool-versions') || has('mise.toml')) return null;
  if (/requires-python/.test(read(folder, 'pyproject.toml')) || /python_(full_)?version/.test(read(folder, 'Pipfile'))) return null;
  const named = /\d+\.\d+/.exec(`${read(folder, 'runtime.txt')}\n${read(folder, '.python-version')}`);
  return named ? named[0] : '3.12';
}

// plannedEnv -> { env: Map, pythonPinned }. The customer's own variables come last, so they win.
export function plannedEnv(folder, recipe) {
  const env = new Map();
  const node = nodeVersion(folder, recipe.nodeVersion);
  const python = pythonVersion(folder);
  if (node) env.set('RAILPACK_NODE_VERSION', node);
  if (python) env.set('RAILPACK_PYTHON_VERSION', python);
  for (const { key, value } of recipe.env) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) env.set(key, value);
  return { env, pythonPinned: !!python };
}

const RUNS_INSTALL = /\b(npm\s+(ci|install|i)|pnpm\s+(install|i)|bun\s+install)(\s|$|&|;)|\byarn(\s+install)?\s*($|&|;)/;
// fixPlan - three known problems in the plan the tool writes.
export function fixPlan(plan, { pythonPinned, buildCommand }) {
  const steps = plan.steps || [];
  for (const step of steps) {
    if (step.name === 'packages:mise') {
      step.variables = { ...step.variables, MISE_PYTHON_GITHUB_ATTESTATIONS: 'false', MISE_HTTP_TIMEOUT: '120s' };
      if (pythonPinned) step.variables.MISE_IDIOMATIC_VERSION_FILE_ENABLE_TOOLS = '';
    }
    // pnpm 11 and later keep global tools in a folder the plan does not put on the path.
    const cmds = step.commands || [];
    const at = cmds.findIndex((c) => String((c && c.cmd) || '').startsWith('pnpm add -g '));
    if (at >= 0 && !cmds.slice(0, at).some((c) => c && c.path === '/opt/pnpm/bin')) cmds.splice(at, 0, { path: '/opt/pnpm/bin' });
  }
  // A build command that installs again cannot replace node_modules while a cache is mounted inside it.
  if (RUNS_INSTALL.test(buildCommand || '')) {
    const within = Object.entries(plan.caches || {}).filter(([, c]) => String((c && c.directory) || '').startsWith('/app/node_modules')).map(([name]) => name);
    for (const step of steps) if (step.name === 'build' && step.caches) step.caches = step.caches.filter((c) => !within.includes(c));
  }
  return plan;
}

function secretFiles(work, env) {
  const dir = join(work, 'values');
  mkdirSync(dir); chmodSync(dir, 0o700);
  const hash = createHash('sha256');
  const args = [...env].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([key, value]) => {
    writeFileSync(join(dir, key), value, { mode: 0o600 });
    hash.update(`${key}=${value}\n`);
    return ['--secret', `id=${key},src=${join(dir, key)}`];
  });
  return env.size ? [...args, '--build-arg', `secrets-hash=${hash.digest('hex')}`] : [];
}

export async function buildAutomatically({ folder, work, image, recipe, log, signal, timeoutMs }) {
  const tool = await install(work, signal);
  const plan = join(work, 'plan.json');
  const { env, pythonPinned } = plannedEnv(folder, recipe);
  const onLine = (l) => log.line(l);
  const prepared = await run(tool, ['prepare', folder, '--plan-out', plan,
    ...(recipe.buildCommand ? ['--build-cmd', recipe.buildCommand] : []), ...(recipe.startCommand ? ['--start-cmd', recipe.startCommand] : []),
    ...[...env].flatMap(([k, v]) => ['--env', `${k}=${v}`])], { env: { PATH: process.env.PATH, HOME: work }, signal, onLine, timeoutMs: 300_000 });
  if (prepared.code !== 0) throw new BuildError(prepared.timedOut ? 'setup_failed' : reasonFrom(prepared.tail));
  writeFileSync(plan, JSON.stringify(fixPlan(JSON.parse(readFileSync(plan, 'utf8')), { pythonPinned, buildCommand: recipe.buildCommand })));

  await createBuilder(signal);
  const built = await run('docker', ['buildx', 'build', '--builder', BUILDER, '--progress', 'plain', '--provenance=false', '--load', '--build-arg', `BUILDKIT_SYNTAX=${FRONTEND}`,
    '-f', plan, '-t', image, ...secretFiles(work, env), folder], { signal, onLine, timeoutMs });
  if (built.timedOut) throw new BuildError('timed_out');
  if (built.code !== 0) throw new BuildError(reasonFrom(built.tail));
}
