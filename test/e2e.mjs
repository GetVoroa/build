// The whole runner on a real GitHub machine: a stand-in for Voroa on this machine, a real build, a real upload to an S3 store.
import { createServer } from 'node:http';
import { spawnSync, spawn } from 'node:child_process';
import assert from 'node:assert';

const ID = `rb_${'e'.repeat(32)}`;
const VALUE = 'e2e-value-1234567';
const S3 = 'http://127.0.0.1:8333';
const docker = (...args) => { const r = spawnSync('docker', args, { encoding: 'utf8' }); if (r.status !== 0) throw new Error(`docker ${args[0]}: ${r.stderr}`); return r.stdout; };

docker('run', '-d', '--name', 's3', '--network', 'host', 'chrislusf/seaweedfs', 'server', '-s3', '-dir=/data', '-ip=127.0.0.1', '-ip.bind=127.0.0.1');
for (let i = 0; ; i++) { // no access keys are set up, so it takes any key
  if (await fetch(`${S3}/images`, { method: 'PUT' }).then((r) => r.ok, () => false)) break;
  if (i > 60) throw new Error('the test store did not start');
  await new Promise((r) => setTimeout(r, 1000));
}

async function build(name, recipe) {
  const seen = { lines: [], phases: [], beats: 0, finish: null, keyAsked: false, token: null };
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const body = JSON.parse(raw || '{}'); const path = req.url.split('/').pop(); const bearer = (req.headers.authorization || '').slice(7);
    const reply = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (path === 'claim') {
      if (!seen.token) { seen.token = JSON.parse(Buffer.from(bearer.split('.')[1], 'base64url')); return reply(425, {}); } // Voroa still starting
      return reply(200, { session: 'f'.repeat(64), build: { commit: process.env.GITHUB_SHA, baseDir: '.', runtime: 'railpack', timeoutSec: 600, env: [{ key: 'E2E_VALUE', value: VALUE }], ...recipe } });
    }
    assert.equal(bearer, 'f'.repeat(64));
    if (path === 'log') { if (body.phase) seen.phases.push(body.phase); seen.lines.push(...(body.lines || [])); }
    if (path === 'image-key') { seen.keyAsked = true; return reply(200, { endpoint: S3, bucket: 'images', rootDir: `/${name}`, tag: 'dtest-00000000', key: { accessKeyId: 'minioadmin', secretAccessKey: 'minioadmin', sessionToken: '' } }); }
    if (path === 'finish') seen.finish = body;
    return reply(200, { ok: true });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  spawnSync('docker', ['buildx', 'rm', 'voroa']); // every build has a fresh machine on GitHub
  const child = spawn(process.execPath, ['runner/main.mjs'], { stdio: 'inherit', env: { ...process.env, VOROA_API: `http://127.0.0.1:${server.address().port}`, VOROA_BUILD_ID: ID, VOROA_REPO_PRIVATE: 'false' } });
  const code = await new Promise((r) => child.on('close', r));
  server.close();
  console.log(name, code, seen.finish, seen.phases);
  if (code !== 0) console.log(seen.lines.slice(-40).map((l) => `    ${l}`).join('\n')); // what the Voroa deploy log would show
  assert.ok(!seen.lines.join('\n').includes(VALUE), 'a value reached the log');
  return { ...seen, code };
}

const node = await build('node', { baseDir: '/test/apps/node' });
assert.equal(node.code, 0); assert.equal(node.finish.ok, true); assert.match(node.finish.digest, /^sha256:[0-9a-f]{64}$/); assert.ok(node.finish.bytes > 1e6);
assert.deepEqual(node.phases, ['clone', 'build', 'push']);
assert.ok(node.lines.some((l) => l.includes('value seen by the build: ***')), 'the build got its variable');
assert.deepEqual([node.token.aud, node.token.event_name !== undefined, node.token.runner_environment], ['voroa-build', true, 'github-hosted']);

const df = await build('docker', { baseDir: 'test/apps/docker', runtime: 'dockerfile', dockerfilePath: '/Dockerfile' });
assert.equal(df.finish.ok, true);
assert.match(docker('run', '--rm', 'voroa-build:latest'), /arg has 17 characters/);

const broken = await build('broken', { baseDir: 'test/apps/docker', runtime: 'dockerfile', dockerfilePath: 'Dockerfile.broken' });
assert.deepEqual([broken.code, broken.finish, broken.keyAsked], [1, { ok: false, code: 'build_failed' }, false]);
assert.ok(broken.lines.some((l) => l.includes('this one fails on purpose')));

assert.equal((await build('nofolder', { baseDir: 'nope' })).finish.code, 'root_missing');
assert.equal((await build('nofile', { baseDir: 'test/apps/docker', runtime: 'dockerfile', dockerfilePath: '/Missing' })).finish.code, 'dockerfile_missing');
console.log('All five builds behaved as expected.');
