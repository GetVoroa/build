// Talking to Voroa. GitHub's own identity token proves which run this is; there is no secret to store in your repository.
import { setTimeout as sleep } from 'node:timers/promises';
import { createLog } from './log.mjs';

const API = process.env.VOROA_API || 'https://api.getvoroa.com';
const AUDIENCE = 'voroa-build';
const HEARTBEAT_MS = 20_000;
const CLAIM_TRIES = 60; // about five minutes: Voroa may be restarting

async function identityToken() {
  const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  if (!url) throw new Error('This workflow needs the id-token: write permission. Copy the current file from Voroa.');
  const res = await fetch(`${url}&audience=${AUDIENCE}`, { headers: { Authorization: `Bearer ${process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` } });
  if (!res.ok) throw new Error(`GitHub did not give an identity token (${res.status}).`);
  return (await res.json()).value;
}

// post -> { status, body }. status 0 = no answer.
async function post(path, bearer, body) {
  try {
    const res = await fetch(`${API}/api/build-runner/v1/${path}`, {
      method: 'POST', signal: AbortSignal.timeout(30_000), body: JSON.stringify(body || {}),
      headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } catch { return { status: 0, body: {} }; } // no answer is an answer here: every caller decides by status
}
const mayRetry = (status) => status === 0 || status === 425 || status === 429 || status >= 500;

async function claim(id) {
  for (let i = 0; i < CLAIM_TRIES; i++) {
    const { status, body } = await post(`${id}/claim`, await identityToken());
    if (status === 200) return body;
    if (!mayRetry(status)) throw new Error(`Voroa did not accept this run (${status}). Start the deploy again from your Voroa dashboard.`);
    await sleep(5000);
  }
  throw new Error('Voroa did not answer. Start the deploy again from your Voroa dashboard.');
}

// Hide every variable's value in GitHub's log and in ours.
function hideValues(env) {
  const values = env.flatMap((e) => String(e.value).split('\n')).map((v) => v.trim()).filter((v) => v.length >= 6);
  for (const v of values) console.log(`::add-mask::${v.replace(/%/g, '%25').replace(/\r/g, '%0D')}`);
  return [...new Set(values)].sort((a, b) => b.length - a.length);
}

// openBuild(id) -> the one object the rest of the runner uses.
export async function openBuild(id) {
  if (!/^rb_[0-9a-f]{32}$/.test(id || '')) throw new Error('Start this workflow from Voroa, not by hand.');
  const { session, build: recipe } = await claim(id);
  console.log(`::add-mask::${session}`);
  const ended = new AbortController(); // Voroa closed this build: stop working at once
  const send = async (path, body, tries = 5) => {
    for (let i = 1; ; i++) {
      const res = await post(`${id}/${path}`, session, body);
      if (res.status === 200) return res.body;
      if (res.status === 401 || res.status === 409) { ended.abort(); throw new Error('Voroa closed this build.'); }
      if (!mayRetry(res.status) || i >= tries) throw new Error(`Voroa did not accept ${path} (${res.status}).`);
      await sleep(2000 * i);
    }
  };
  const log = createLog({ send: (body) => send('log', body), hidden: hideValues(recipe.env), echo: process.env.VOROA_REPO_PRIVATE === 'true' });
  const beat = setInterval(() => { send('heartbeat', {}, 1).catch(() => {}); }, HEARTBEAT_MS); // a missed beat is fine, the next one counts

  return {
    recipe, log, signal: ended.signal,
    imageKey: () => send('image-key'),
    succeed: async (result) => { await log.flush(); await send('finish', { ok: true, ...result }); },
    fail: async (code) => {
      await log.flush();
      if (!ended.signal.aborted) await send('finish', { ok: false, code }).catch((err) => console.error(err.message));
    },
    stop: () => { clearInterval(beat); log.stop(); },
  };
}
