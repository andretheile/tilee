// Puts one Node process on the tests' own internet (internet.ts): the names of the test's servers get
// addresses that look public, and a connection to one of these goes to the one listener on this machine
// that stands for all of them. A hub gets it before its own code (`node --import`), so that hub is the
// production build with nothing of it changed: it looks a name up, judges the address and checks the
// certificate as it does anywhere. Every other name does not exist, so that no test asks the real internet.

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

const unknown = (host: string) => Object.assign(new Error(`queryA ENOTFOUND ${host}`), { code: 'ENOTFOUND', hostname: host });
const local = (host: string) => host === 'localhost' || net.isIP(host) !== 0;

/** `strict`: names that are neither the test's nor this machine's do not exist either. */
export function join(internet: Joined, strict = false): void {
  joined = internet;
  if (patched) return;
  patched = true;

  // The hub's own lookup (hub/src/net-guard.ts) asks a name server.
  dns.promises.Resolver.prototype.resolve4 = async function (host: string) {
    const address = joined.names[host];
    if (!address) throw unknown(host);
    return [address];
  } as typeof dns.promises.Resolver.prototype.resolve4;
  dns.promises.Resolver.prototype.resolve6 = async function (host: string) {
    throw unknown(host);
  } as typeof dns.promises.Resolver.prototype.resolve6;

  // Everybody else's, such as Playwright's for a request of a page's context.
  const lookup = dns.promises.lookup as (host: string, options?: unknown) => Promise<unknown>;
  dns.promises.lookup = (async (host: string, options?: { all?: boolean }) => {
    const address = joined.names[host];
    if (address) return options?.all ? [{ address, family: 4 }] : { address, family: 4 };
    if (strict && !local(host)) throw unknown(host);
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

if (process.env.TEST_INTERNET) join(JSON.parse(process.env.TEST_INTERNET) as Joined, true);
