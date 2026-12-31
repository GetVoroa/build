import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixPlan, plannedEnv } from '../runner/automatic.mjs';
import { dockerfileArgs } from '../runner/dockerfile.mjs';
import { reasonFrom } from '../runner/errors.mjs';
import { digestFrom } from '../runner/image.mjs';
import { createLog, notACommand } from '../runner/log.mjs';
import { run } from '../runner/process.mjs';
import { buildFolder, inside } from '../runner/source.mjs';

const folder = (files) => { const d = mkdtempSync(join(tmpdir(), 't-')); for (const [n, c] of Object.entries(files)) writeFileSync(join(d, n), c); return d; };
const versions = (files, recipe = {}) => Object.fromEntries(plannedEnv(folder(files), { env: [], ...recipe }).env);

test('the repository names its version first, then the choice in Voroa', () => {
  assert.deepEqual(versions({ 'package.json': '{}' }, { nodeVersion: '22' }), { RAILPACK_NODE_VERSION: '22' });
  assert.deepEqual(versions({ 'package.json': '{"engines":{}}' }, { nodeVersion: '22' }), {});
  assert.deepEqual(versions({ 'package.json': '{}', '.nvmrc': '20' }, { nodeVersion: '22' }), {});
  assert.deepEqual(versions({ 'requirements.txt': '' }), { RAILPACK_PYTHON_VERSION: '3.12' });
  assert.deepEqual(versions({ 'requirements.txt': '', 'runtime.txt': 'python-3.11.0' }), { RAILPACK_PYTHON_VERSION: '3.11' });
  assert.deepEqual(versions({ 'pyproject.toml': 'requires-python = ">=3.10"' }), {});
  assert.deepEqual(versions({ 'requirements.txt': '' }, { env: [{ key: 'RAILPACK_PYTHON_VERSION', value: '3.13' }, { key: 'bad key', value: 'x' }] }), { RAILPACK_PYTHON_VERSION: '3.13' });
});

test('the plan is corrected only where needed', () => {
  const plan = () => ({ caches: { vite: { directory: '/app/node_modules/.vite' }, npm: { directory: '/root/.npm' } },
    steps: [{ name: 'packages:mise' }, { name: 'install', commands: [{ cmd: 'pnpm add -g node-gyp' }] }, { name: 'build', caches: ['vite', 'npm'] }] });
  const a = fixPlan(plan(), { buildCommand: 'npm ci && npm run build', pythonPinned: true });
  assert.deepEqual(a.steps[2].caches, ['npm']);
  assert.deepEqual(a.steps[1].commands[0], { path: '/opt/pnpm/bin' });
  assert.equal(a.steps[0].variables.MISE_IDIOMATIC_VERSION_FILE_ENABLE_TOOLS, '');
  const b = fixPlan(plan(), { buildCommand: 'npm run build', pythonPinned: false });
  assert.deepEqual(b.steps[2].caches, ['vite', 'npm']);
  assert.ok(!('MISE_IDIOMATIC_VERSION_FILE_ENABLE_TOOLS' in b.steps[0].variables));
});

test('a folder outside the repository is never used', () => {
  const root = folder({ 'a.txt': '' }); mkdirSync(join(root, 'web'));
  assert.ok(buildFolder(root, '/web').endsWith('web'));
  assert.ok(buildFolder(root, '.'));
  assert.equal(inside(root, '../'), null);
  assert.throws(() => buildFolder(root, 'Web2'), { code: 'root_missing' });
  assert.throws(() => buildFolder(root, 'a.txt'), { code: 'root_missing' });
});

test('the reason comes from the output', () => {
  assert.equal(reasonFrom('x\nwrite: no space left on device'), 'disk_full');
  assert.equal(reasonFrom('did not complete successfully: exit code: 137'), 'out_of_memory');
  assert.equal(reasonFrom('could not determine how to build the app'), 'no_plan');
  assert.equal(reasonFrom('npm error'), 'build_failed');
  assert.equal(digestFrom(`latest: digest: sha256:${'a'.repeat(64)} size: 1234`), `sha256:${'a'.repeat(64)}`);
  assert.equal(digestFrom('denied'), null);
});

test('values stay hidden, order is kept, and a failed send does not stop the build', async () => {
  const sent = []; let first = true;
  const log = createLog({ hidden: ['topsecret'], flushMs: 1e6, send: async (b) => { if (first) { first = false; throw new Error('down'); } sent.push(b); } });
  log.phase('clone'); log.line('key topsecret here'); log.phase('build'); log.line('b'); await log.flush(); log.stop();
  assert.deepEqual(sent, [{ lines: ['key *** here'] }, { phase: 'build' }, { lines: ['b'] }]);
  assert.equal(notACommand('  ::set-env name=x::y'), '  : :set-env name=x::y');
  assert.equal(notACommand('##[add-path]x'), '## [add-path]x');
});

test('no log request is bigger than Voroa accepts, and no line is lost', async () => {
  const sent = [];
  const log = createLog({ flushMs: 1e6, send: async (b) => { sent.push(b); } });
  for (let i = 0; i < 900; i += 1) log.line('\u0001'.repeat(3900)); // the worst case: six bytes for one character
  await log.flush(); log.stop();
  assert.equal(sent.reduce((n, b) => n + b.lines.length, 0), 900);
  assert.ok(Math.max(...sent.map((b) => Buffer.byteLength(JSON.stringify(b)))) < 2 * 1024 * 1024);
});

test('commands get lists, never a shell string; a slow one is stopped', async () => {
  const args = dockerfileArgs({ file: 'f', image: 'i', folder: '.', env: [{ key: 'A', value: '$(id); "x' }] });
  assert.ok(args.includes('A=$(id); "x'));
  const slow = await run(process.execPath, ['-e', 'console.log("hi"); setTimeout(() => {}, 1e5)'], { timeoutMs: 500 });
  assert.deepEqual([slow.timedOut, slow.code !== 0], [true, true]);
});
