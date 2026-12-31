// One build, start to end. Each step lives in its own file; this file only says the order.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openBuild } from './voroa.mjs';
import { BuildError } from './errors.mjs';
import { checkout, buildFolder } from './source.mjs';
import { buildWithDockerfile } from './dockerfile.mjs';
import { buildAutomatically } from './automatic.mjs';
import { checkSite } from './site.mjs';
import { sendImage } from './image.mjs';

const IMAGE = 'voroa-build:latest';

async function main() {
  const work = mkdtempSync(join(tmpdir(), 'voroa-'));
  const build = await openBuild(process.env.VOROA_BUILD_ID);
  try {
    const { recipe, log, signal } = build;
    const source = join(work, 'source');

    log.phase('clone');
    await checkout({ source, commit: recipe.commit, token: process.env.VOROA_REPO_TOKEN, repository: process.env.GITHUB_REPOSITORY, log, signal });
    const folder = buildFolder(source, recipe.baseDir);

    log.phase('build');
    const started = Date.now();
    const context = { source, folder, work, image: IMAGE, recipe, log, signal, timeoutMs: recipe.timeoutSec * 1000 };
    if (recipe.runtime === 'dockerfile') await buildWithDockerfile(context);
    else { await buildAutomatically(context); await checkSite(context); }
    const buildSec = Math.round((Date.now() - started) / 1000);

    log.phase('push');
    const sent = await sendImage({ image: IMAGE, work, key: await build.imageKey(), signal });
    await build.succeed({ ...sent, buildSec });
    console.log('The image was sent to Voroa. Follow the deploy in your Voroa dashboard.');
  } catch (err) {
    const code = err instanceof BuildError ? err.code : 'build_failed';
    if (!(err instanceof BuildError)) console.error(err);
    await build.fail(code);
    console.error(`::error::This build did not finish (${code}). The deploy log in your Voroa dashboard shows why.`);
    process.exitCode = 1;
  } finally {
    build.stop();
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((err) => { console.error(`::error::${err.message}`); process.exitCode = 1; });
