// Docker on this computer, called without holding the test's process: the people's lines to their
// servers (internet.ts) run in it too.

import { run, sleep } from '../../support/containers.ts';

export { sleep, until } from '../../support/containers.ts';

export interface Options {
  input?: string;
  timeoutMs?: number;
}

/** What a command printed on its standard output; one that failed throws with everything it said. */
export async function command(program: string, args: string[], options: Options = {}): Promise<string> {
  const ran = await run(program, args, { timeoutMs: 5 * 60_000, ...options });
  if (ran.code !== 0) throw new Error(`${program} ${args.join(' ').slice(0, 300)} ended with ${ran.code}:\n${ran.out.slice(-4000)}`);
  return ran.stdout.trim();
}

export const docker = (args: string[], options?: Options): Promise<string> => command('docker', args, options);

/**
 * Removes containers with everything in them. On a busy computer the processes of a server that was killed can take
 * longer to end than Docker waits for them ("is zombie and can not be killed"); it is asked again until they have.
 */
export async function removeContainers(containers: string[], timeoutMs = 2 * 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await docker(['rm', '--force', '--volumes', ...containers]);
      return;
    } catch (error) {
      if (!String(error).includes('is zombie and can not be killed') || Date.now() > deadline) throw error;
      await sleep(1000);
    }
  }
}
