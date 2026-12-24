// Puts the process of the tests on their own internet (internet.ts), for what Playwright asks for by itself, such
// as a request of a page's context: the names of the test's servers get addresses that look public, and a
// connection to one of these goes to the one listener on this machine that stands for all of them.

import dns from 'node:dns';
import net from 'node:net';

export interface Joined {
  /** Address by name. */
  names: Record<string, string>;
  /** Where the listener is, on 127.0.0.1. */
  port: number;
}

let joined: Joined = { names: {}, port: 0 };
let patched = false;

export function join(internet: Joined): void {
  joined = internet;
  if (patched) return;
  patched = true;

  const lookup = dns.promises.lookup as (host: string, options?: unknown) => Promise<unknown>;
  dns.promises.lookup = (async (host: string, options?: { all?: boolean }) => {
    const address = joined.names[host];
    if (address) return options?.all ? [{ address, family: 4 }] : { address, family: 4 };
    return lookup(host, options);
  }) as typeof dns.promises.lookup;

  type Connect = { host?: string; port?: number | string; lookup?: unknown };
  const connect = net.Socket.prototype.connect as (...args: unknown[]) => net.Socket;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    // `net.connect` hands its arguments on as one list, `socket.connect` as they are.
    const list = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
    const to = list[0] as Connect | null;
    if (to && typeof to === 'object' && to.host && (joined.names[to.host] || Object.values(joined.names).includes(to.host))) {
      list[0] = { ...to, host: '127.0.0.1', port: joined.port, lookup: undefined };
    }
    return connect.apply(this, args);
  } as typeof net.Socket.prototype.connect;
}
