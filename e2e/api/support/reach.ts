// The network that a test gives a server: names with public addresses, behind which stand-ins on this
// machine answer (trial.ts, Reach). The server's own rule holds in it, that it connects to public
// addresses only, so a stand-in needs one.

import type { Reach } from './trial.ts';

/** The public address that the stand-ins have out there, each at a port of its own. */
export const PUBLIC_ADDRESS = '93.184.215.14';

/**
 * Names, and the port on this machine that answers for each: at the port of https, and at its own, so that
 * an address with the port in it works too. `authority` is the certificate of who signed theirs.
 */
export function reachOf(authority: string, names: Record<string, number>): Reach {
  const reach: Reach = { names: {}, stands: {}, authority };
  for (const [i, [name, port]] of Object.entries(names).entries()) {
    const address = PUBLIC_ADDRESS.replace(/\d+$/, (last) => String(Number(last) + i));
    reach.names[name] = [address];
    reach.stands[`${address}:443`] = `127.0.0.1:${port}`;
    reach.stands[`${address}:${port}`] = `127.0.0.1:${port}`;
  }
  return reach;
}

/** Several in one; they must have one authority, or theirs after each other. */
export function reaches(...all: Reach[]): Reach {
  return {
    names: Object.assign({}, ...all.map((one) => one.names)),
    stands: Object.assign({}, ...all.map((one) => one.stands)),
    authority: all.map((one) => one.authority).join('\n'),
  };
}
