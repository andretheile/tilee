import { readFileSync } from 'node:fs';

/** Waits until `check` gives something, or says yes. */
export async function waitFor<T>(check: () => T | undefined | false | Promise<T | undefined | false>, timeoutMs = 4000): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined && value !== false) return value;
    if (performance.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * A moment by the clock, and how long this thread had waited for a processor until then (Linux counts it in
 * /proc/thread-self/schedstat; 0 where the system does not). The difference of two is what a busy machine
 * added to the time between them: for a test that judges how long the server waits on purpose, apart from
 * how long the machine kept it waiting.
 */
export interface Moment {
  at: number;
  waited: number;
}

export function moment(): Moment {
  let waited = 0;
  try {
    const fields = readFileSync('/proc/thread-self/schedstat', 'latin1').trim().split(/\s+/);
    waited = Number(fields[1]) / 1e6 || 0;
  } catch {
    waited = 0;
  }
  return { at: performance.now(), waited };
}
