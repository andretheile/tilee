// A gallery served by a stand-in: an HTTPS server on this machine
// with a certificate of its own, made for the test, which answers what a test puts at a path and
// remembers every request. The server reaches it only in the network that a test gives it (`reach`).

import fs from 'node:fs';
import https from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';
import { makeCertificate } from './smtp-stand-in.ts';
import { reachOf } from './reach.ts';
import type { Reach } from './trial.ts';

export type Answer = string | Buffer | ((req: IncomingMessage, res: ServerResponse) => void);

export interface GalleryStandIn {
  port: number;
  /** The certificate, which signs itself. */
  ca: string;
  /** The network in which it stands at its names. */
  reach: Reach;
  /** What each path answers; anything else is 404. */
  answers: Map<string, Answer>;
  /** Every request: its path and its headers. */
  requests: { path: string; headers: Record<string, string | string[] | undefined> }[];
  /** A gallery's address at this server, by the name `host` (one of `names`). */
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
    reach: reachOf(certificate.cert, Object.fromEntries(names.filter((name) => net.isIP(name) === 0 && name !== 'localhost').map((name) => [name, port]))),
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
