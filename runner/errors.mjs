// A failure Voroa has a sentence for. The code is all we send; the wording lives in Voroa.
export class BuildError extends Error {
  constructor(code, detail) { super(detail || code); this.name = 'BuildError'; this.code = code; }
}

// Read the reason from what the build tool printed. First match wins, so the most specific comes first.
const REASONS = [
  [/no space left on device/i, 'disk_full'],
  [/exit code: 137|signal: killed|out of memory/i, 'out_of_memory'],
  [/failed to read dockerfile|open Dockerfile: no such file/i, 'dockerfile_missing'],
  [/unable to generate a build plan|could not determine how to build the app/i, 'no_plan'],
  [/no start command could be found/i, 'no_start_command'],
];
export function reasonFrom(output) {
  const hit = REASONS.find(([pattern]) => pattern.test(output));
  return hit ? hit[1] : 'build_failed';
}
