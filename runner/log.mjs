// The build log. Every line goes to the deploy log in Voroa. It is also printed here, but only in a private repository:
// anyone can read the Actions log of a public one.
const FLUSH_MS = 2000;
const MAX_LINES = 400; // per request
const MAX_BYTES = 1_000_000; // per request; Voroa refuses a body over 2 MB
const MAX_LINE = 3900;

// GitHub reads some printed lines as commands. Build output must never be one.
export const notACommand = (line) => line.replace(/^(\s*)::/, '$1: :').replace(/##\[/g, '## [');

// batch - the lines of the next request, taken off the front.
function batch(waiting) {
  let bytes = 0;
  let n = 0;
  while (n < waiting.length && n < MAX_LINES) {
    bytes += Buffer.byteLength(JSON.stringify(waiting[n])) + 1;
    if (n && bytes > MAX_BYTES) break;
    n += 1;
  }
  return waiting.splice(0, n);
}

export function createLog({ send, hidden = [], echo = false, flushMs = FLUSH_MS }) {
  let waiting = [];
  let sending = Promise.resolve();
  if (!echo) console.log('The build output is in the deploy log in your Voroa dashboard. It is not printed here because this repository is public.');

  const clean = (line) => hidden.reduce((text, value) => text.split(value).join('***'), line).slice(0, MAX_LINE);
  // One request at a time, in order. A lost log line must never fail a good build.
  const queue = (body) => { sending = sending.then(() => send(body)).catch((err) => console.error(`Log not sent: ${err.message}`)); };
  function flush() {
    while (waiting.length) queue({ lines: batch(waiting) });
    return sending;
  }
  const timer = setInterval(flush, flushMs);

  return {
    line(text) { const safe = clean(text); waiting.push(safe); if (echo) console.log(notACommand(safe)); },
    phase(name) { flush(); queue({ phase: name }); },
    flush,
    stop() { clearInterval(timer); },
  };
}
