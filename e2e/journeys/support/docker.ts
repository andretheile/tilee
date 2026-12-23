// Docker on this computer, called without holding the test's process: the people's lines to their
// servers (internet.ts) run in it too.

import { run } from '../../support/containers.ts';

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
