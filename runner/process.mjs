// Run a command. Arguments are always a list, never a shell string, so nothing from a repository is ever interpreted.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const TAIL_LINES = 200;

// run(cmd, args, { onLine, input, env, cwd, timeoutMs, signal }) -> { code, timedOut, tail }
export function run(cmd, args, { onLine = () => {}, input, env, cwd, timeoutMs, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env: env || process.env, stdio: ['pipe', 'pipe', 'pipe'], signal, killSignal: 'SIGKILL' });
    const tail = [];
    let timedOut = false;
    const timer = timeoutMs ? setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs) : null;
    const read = (stream) => createInterface({ input: stream, crlfDelay: Infinity }).on('line', (line) => {
      tail.push(line);
      if (tail.length > TAIL_LINES) tail.shift();
      onLine(line);
    });
    read(child.stdout); read(child.stderr);
    child.stdin.on('error', () => {}); // the command ended before reading its input: its exit code tells us
    child.stdin.end(input || '');
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, timedOut, tail: tail.join('\n') }); });
  });
}
