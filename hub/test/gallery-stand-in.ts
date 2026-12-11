// A gallery served by a stand-in: an HTTPS server on this machine
// with a certificate of its own, made for the test, which answers what a test puts at a path and
// remembers every request. The hub reaches it only because a test passes, in code, an authority for
// that certificate and an address policy that lets this machine's addresses through; the hub's own
// wiring passes neither.

import fs from 'node:fs';
import https from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { makeCertificate } from './smtp-stand-in.ts';
import type { AddressPolicy, Lookup } from '../src/net-guard.ts';

export type Answer = string | Buffer | ((req: IncomingMessage, res: ServerResponse) => void);

export interface GalleryStandIn {
  port: number;
  /** The certificate's authority (it signs itself), for the fetcher's `ca`. */
  ca: string;
  /** What each path answers; anything else is 404. */
  answers: Map<string, Answer>;
  /** Every request: its path and its headers. */
  requests: { path: string; headers: Record<string, string | string[] | undefined> }[];
  /** A gallery's address at this server, by the name `host` (which the test's lookup resolves to 127.0.0.1). */
  url(host?: string, prefix?: string): string;
  /** Serves a gallery's folder (its ideas and index.json) under `prefix`. */
  serveFolder(dir: string, prefix: string): void;
  close(): Promise<void>;
}

export const STAND_IN_HOST = 'gallery.test';

export async function galleryStandIn(names: readonly string[] = [STAND_IN_HOST, 'other.test', 'localhost', '127.0.0.1']): Promise<GalleryStandIn> {
  const certificate = makeCertificate(names);
  const answers = new Map<string, Answer>();
  const requests: GalleryStandIn['requests'] = [];
  const sockets = new Set<import('node:net').Socket>();
  const server = https.createServer({ cert: certificate.cert, key: certificate.key }, (req, res) => {
    const at = (req.url ?? '/').split('?')[0]!;
    requests.push({ path: at, headers: { ...req.headers } });
    const answer = answers.get(at);
    if (answer === undefined) {
      res.writeHead(404).end('not here');
      return;
    }
    if (typeof answer === 'function') {
      answer(req, res);
      return;
    }
    res.writeHead(200, { 'content-type': at.endsWith('.json') ? 'application/json' : 'text/plain' }).end(answer);
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    ca: certificate.cert,
    answers,
    requests,
    url: (host = STAND_IN_HOST, prefix = '/gallery') => `https://${host}:${port}${prefix}`,
    serveFolder(dir, prefix) {
      const walk = (folder: string, rel: string) => {
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
          const full = path.join(folder, entry.name);
          if (entry.isDirectory()) walk(full, `${rel}/${entry.name}`);
          else if (entry.isFile()) answers.set(`${prefix}${rel}/${entry.name}`, fs.readFileSync(full));
        }
      };
      walk(dir, '');
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** A lookup for the tests: each name to the addresses given, counting how often it was asked. */
export function testLookup(table: Record<string, string[] | ((asked: number) => string[])>): Lookup & { asked: Map<string, number> } {
  const asked = new Map<string, number>();
  const lookup = (async (host: string) => {
    const n = (asked.get(host) ?? 0) + 1;
    asked.set(host, n);
    const entry = table[host];
    const addresses = typeof entry === 'function' ? entry(n) : entry;
    if (!addresses || addresses.length === 0) throw new Error('no address');
    return addresses.map((address) => ({ address, family: address.includes(':') ? (6 as const) : (4 as const) }));
  }) as Lookup & { asked: Map<string, number> };
  lookup.asked = asked;
  return lookup;
}

/** A policy for the tests: these addresses count as public, and nothing else does. */
export function allowOnly(...addresses: string[]): AddressPolicy {
  return { allows: (address) => addresses.includes(address) };
}
