// The way out of a project's user. The packet
// filter of the workspace (runner/exec/board-start, table board-projects) rejects everything a
// project's user sends except a connection to one port on the machine's own loopback: its own port
// of this proxy, which the runner holds. So whatever the project's code does, it reaches the network
// only through here, and only:
//
//   - with CONNECT to a host on its list (the hosts the person agreed to, the repository's host while
//     the runner fetches, the package index while its environment is built), on port 443;
//   - at an address that is public: never this machine, the workspace's own networks, a private,
//     shared, link-local or reserved range; the name is looked up here, once, and the connection
//     goes to the address that was checked (a redirect is a new CONNECT, checked the same way);
//   - for at most so many bytes while a step of the runner is going (a fetch, a build);
//   - with at most MAX_CONNECTIONS connections of the slot open at once and CONNECTS_PER_MINUTE new
//     tunnels a minute, and a name lookup of its own (c-ares, not the thread pool that the runner's
//     file system work shares) that ends after LOOKUP_MS.
//
// A project's code that ignores the proxy variables gets no connection at all, name lookups
// included. Without separate users (development and tests) the filter is not there; the proxy is.

import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import type { Duplex } from 'node:stream';
import type { Logger } from './log.ts';

/**
 * A host of a project's list: a name, or `*.` and a name for that name and every name below it. Its
 * last part has a letter: an address (127.0.0.1) is no host name.
 */
export const HOST_PATTERN = /^(\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export const MAX_HOSTS = 20;

/** Whether `host` (a name, lower case) is on `list`. */
export function hostAllowed(host: string, list: Iterable<string>): boolean {
  for (const entry of list) {
    if (entry === host) return true;
    if (entry.startsWith('*.')) {
      const base = entry.slice(2);
      if (host === base || host.endsWith(`.${base}`)) return true;
    }
  }
  return false;
}

/**
 * The ranges no public service is at (RFC 6890 and its kin). The packet filter of the mail helper's
 * user (runner/exec/board-start, IMAP_CLOSED) refuses the same.
 * (::ffff:0:0/96 is not listed: a BlockList would match every IPv4 address against it; a mapped
 * address is checked as the IPv4 address it holds, in publicAddress.)
 */
export const CLOSED_RANGES: { readonly v4: ReadonlyArray<readonly [string, number]>; readonly v6: ReadonlyArray<readonly [string, number]> } = {
  v4: [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
    ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
  ],
  v6: [
    ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23],
    ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
  ],
};

/**
 * Address ranges a project never reaches (CLOSED_RANGES), and the machine's own networks
 * (`interfaces`, the container's own unless a test names others).
 */
export function closedRanges(interfaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces()): net.BlockList {
  const list = new net.BlockList();
  for (const [net4, prefix] of CLOSED_RANGES.v4) list.addSubnet(net4, prefix, 'ipv4');
  for (const [net6, prefix] of CLOSED_RANGES.v6) list.addSubnet(net6, prefix, 'ipv6');
  // The workspace's own networks (the container's interfaces), whatever their range.
  for (const addresses of Object.values(interfaces)) {
    for (const a of addresses ?? []) {
      const prefix = Number(a.cidr?.split('/')[1]);
      if (!Number.isInteger(prefix)) continue;
      try {
        list.addSubnet(a.address, prefix, a.family === 'IPv6' ? 'ipv6' : 'ipv4');
      } catch {
        // an address the list cannot take (a zone index) is skipped
      }
    }
  }
  return list;
}

/** Whether `address` is public: not in a closed range, and for an IPv4 address mapped into IPv6, nor its IPv4 one. */
export function publicAddress(address: string, closed: net.BlockList): boolean {
  const family = net.isIP(address);
  if (family === 0) return false;
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) return publicAddress(mapped[1]!, closed);
  }
  return !closed.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

/** What one slot may reach right now, and how much a step of the runner may move. */
export interface SlotPass {
  hosts: ReadonlySet<string>;
  /** Bytes left for the step that is going (both ways), or null without a step. */
  budget: { left: number } | null;
}

interface ProjectProxyOptions {
  log: Logger;
  /** Per slot (1 to n): the port, 0 for any (tests). */
  ports: readonly number[];
  /** What a slot may reach now. */
  pass: (slot: number) => SlotPass;
  /**
   * Tests only, from the runner's own environment (BOARD_PROJECTS_TEST_HOSTS): a host name that is
   * reached at a given address and port although that address is not public.
   */
  testHosts?: ReadonlyMap<string, { address: string; port: number }>;
  lookup?: (host: string) => Promise<Array<{ address: string; family: number }>>;
  /** Tests only: the name servers the proxy asks, and how long it waits for them. */
  dnsServers?: readonly string[];
  lookupMs?: number;
}

const HEAD_MAX = 8 * 1024;
/** How many connections one slot may hold open in the runner (a tunnel takes two descriptors). */
export const MAX_CONNECTIONS = 64;
const CONNECTS_PER_MINUTE = 240;
/** A burst of new tunnels at once (an environment's build opens many). */
const CONNECT_BURST = 60;
const LOOKUP_MS = 5000;
/** Name lookups of one slot that may wait at once. */
const LOOKUPS_AT_ONCE = 8;

export class ProjectProxy {
  private readonly servers: http.Server[] = [];
  private readonly opts: ProjectProxyOptions;
  private readonly closed: net.BlockList;
  private readonly sockets = new Set<Duplex>();
  /** Per slot: tunnels it may still open now (refilled at CONNECTS_PER_MINUTE), and lookups waiting. */
  private readonly buckets = new Map<number, { tokens: number; at: number }>();
  private readonly lookups = new Map<number, number>();
  private readonly resolver: dns.Resolver;
  readonly bound: number[] = [];

  constructor(opts: ProjectProxyOptions) {
    this.opts = opts;
    this.closed = closedRanges();
    // c-ares, with a time limit: a slow name server of a host on a project's list holds this lookup,
    // never a thread of libuv's pool (dns.lookup's getaddrinfo), which the runner's file work shares.
    this.resolver = new dns.Resolver({ timeout: opts.lookupMs ?? LOOKUP_MS, tries: 1 });
    if (opts.dnsServers) this.resolver.setServers([...opts.dnsServers]);
  }

  private async resolve(host: string): Promise<Array<{ address: string; family: number }>> {
    const [v4, v6] = await Promise.allSettled([this.resolver.resolve4(host), this.resolver.resolve6(host)]);
    const found = [
      ...(v4.status === 'fulfilled' ? v4.value.map((address) => ({ address, family: 4 })) : []),
      ...(v6.status === 'fulfilled' ? v6.value.map((address) => ({ address, family: 6 })) : []),
    ];
    if (found.length === 0) throw new Error(`${host}: no address`);
    return found;
  }

  /** Whether the slot may open one more tunnel now (CONNECTS_PER_MINUTE, CONNECT_BURST at once). */
  private take(slot: number): boolean {
    const now = Date.now();
    const b = this.buckets.get(slot) ?? { tokens: CONNECT_BURST, at: now };
    b.tokens = Math.min(CONNECT_BURST, b.tokens + ((now - b.at) * CONNECTS_PER_MINUTE) / 60_000);
    b.at = now;
    this.buckets.set(slot, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  /** The proxy address for a slot's processes. */
  url(slot: number): string {
    return `http://127.0.0.1:${this.bound[slot - 1] ?? 0}`;
  }

  async start(): Promise<void> {
    for (let i = 0; i < this.opts.ports.length; i++) {
      const slot = i + 1;
      // A connection that sends no request within 10 seconds is closed; one that does becomes a tunnel.
      const server = http.createServer({ maxHeaderSize: HEAD_MAX, headersTimeout: 10_000, requestTimeout: 15_000 }, (_req, res) => {
        // Only CONNECT: plain http would hand the project's requests to us in the clear.
        res.writeHead(405, { 'content-type': 'text/plain', connection: 'close' });
        res.end('A project reaches its hosts over https only, through CONNECT.\n');
      });
      server.on('connect', (req, socket, head) => void this.connect(slot, req, socket, head));
      server.on('clientError', (_err, socket) => socket.destroy());
      // Open connections of the slot, tunnels and those that have not asked yet alike;
      // one more is closed at once.
      server.maxConnections = MAX_CONNECTIONS;
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(this.opts.ports[i], '127.0.0.1', () => {
          server.off('error', reject);
          resolve();
        });
      });
      const address = server.address();
      this.bound[i] = typeof address === 'object' && address ? address.port : 0;
      this.servers.push(server);
    }
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    await Promise.all(this.servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
  }

  private refuse(socket: Duplex, status: number, why: string): void {
    const reason = status === 403 ? 'Forbidden' : status === 429 ? 'Too Many Requests' : 'Bad Gateway';
    try {
      socket.end(`HTTP/1.1 ${status} ${reason}\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\n${why}\n`);
    } catch {
      socket.destroy();
    }
  }

  private async connect(slot: number, req: http.IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    socket.on('error', () => {});
    const target = /^([a-z0-9.-]+):(\d{1,5})$/i.exec(req.url ?? '');
    const host = target?.[1]?.toLowerCase().replace(/\.$/, '') ?? '';
    const port = Number(target?.[2]);
    const pass = this.opts.pass(slot);
    if (!target || port !== 443) return this.refuse(socket, 403, 'only port 443');
    if (!this.take(slot)) {
      this.opts.log.warn('projects.proxy-refused', { slot, host: host.slice(0, 100), reason: 'too many connections a minute' });
      return this.refuse(socket, 429, `at most ${CONNECTS_PER_MINUTE} connections a minute`);
    }
    if (!hostAllowed(host, pass.hosts)) {
      this.opts.log.info('projects.proxy-refused', { slot, host: host.slice(0, 100), reason: 'not on its list' });
      return this.refuse(socket, 403, `${host} is not on this project's list of hosts`);
    }
    let address: string;
    let toPort = 443;
    const test = this.opts.testHosts?.get(host);
    if (test) {
      address = test.address;
      toPort = test.port;
    } else {
      let found: Array<{ address: string; family: number }>;
      const waiting = this.lookups.get(slot) ?? 0;
      if (waiting >= LOOKUPS_AT_ONCE) return this.refuse(socket, 429, 'too many names are being looked up at once');
      this.lookups.set(slot, waiting + 1);
      try {
        found = await (this.opts.lookup ?? ((h: string) => this.resolve(h)))(host);
      } catch {
        return this.refuse(socket, 502, `${host} could not be looked up`);
      } finally {
        this.lookups.set(slot, (this.lookups.get(slot) ?? 1) - 1);
      }
      // Every address the name has must be public: a name that also points inside is refused whole.
      if (found.length === 0 || !found.every((a) => publicAddress(a.address, this.closed))) {
        this.opts.log.warn('projects.proxy-refused', { slot, host: host.slice(0, 100), reason: 'not a public address' });
        return this.refuse(socket, 403, `${host} is not at a public address`);
      }
      address = found[0]!.address;
    }
    if (pass.budget && pass.budget.left <= 0) return this.refuse(socket, 403, 'this step has moved as much as it may');
    const upstream = net.connect({ host: address, port: toPort });
    this.sockets.add(socket);
    this.sockets.add(upstream);
    const count = (n: number) => {
      if (!pass.budget) return;
      pass.budget.left -= n;
      if (pass.budget.left < 0) {
        upstream.destroy();
        socket.destroy();
      }
    };
    upstream.setTimeout(120_000, () => upstream.destroy());
    let connected = false;
    // Each way with backpressure: what one side cannot take yet waits in the other, not here.
    const relay = (from: Duplex, to: Duplex) => {
      from.on('data', (chunk: Buffer) => {
        count(chunk.length);
        if (!to.write(chunk)) from.pause();
      });
      to.on('drain', () => from.resume());
      from.on('end', () => to.end());
    };
    upstream.once('connect', () => {
      connected = true;
      socket.write('HTTP/1.1 200 Connection established\r\n\r\n');
      if (head.length) {
        count(head.length);
        upstream.write(head);
      }
      relay(socket, upstream);
      relay(upstream, socket);
    });
    const done = () => {
      this.sockets.delete(socket);
      this.sockets.delete(upstream);
      socket.destroy();
      upstream.destroy();
    };
    upstream.on('error', () => {
      if (connected) return done();
      this.sockets.delete(upstream);
      this.sockets.delete(socket);
      this.refuse(socket, 502, `${host} could not be reached`);
    });
    upstream.on('close', () => {
      if (connected) done();
    });
    socket.on('close', done);
  }
}
