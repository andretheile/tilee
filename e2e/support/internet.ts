// An internet of the test's own, for Tilee servers that talk to each other: each server has a name
// (`anna.test`, its tiles at `tiles.anna.test`) with a certificate for it, behind one HTTPS listener
// that stands where each server's proxy would. Hubs are on it as whole processes of the production
// build (internet-join.ts), browsers by a rule for these names. A server can be cut off and come back,
// and anything can stand at a name: one that misbehaves is played by hub/test/server-by-hand.ts.

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import type { Browser } from '@playwright/test';
import type { AtName } from '../../hub/test/servers-world.ts';
import type { Net } from '../../hub/src/net-request.ts';
import { makeCertificate } from '../../hub/test/smtp-stand-in.ts';
import { startServerHub, type ServerHub } from './hub.ts';
import { join, type Joined } from './internet-join.ts';
import { test as base, serverWorld, type World } from './server.ts';
import { tempFolder } from './temp.ts';

const JOIN = new URL('./internet-join.ts', import.meta.url).href;

export interface Internet {
  /** A Tilee server at `<name>.test` that takes part between servers. */
  hub(name: string): Promise<ServerHub>;
  /** What answers at `<name>.test`, played by the test; null for nothing. */
  at(name: string, answers: AtName | null): void;
  /** Cuts a hub off, or puts it back: nobody reaches it, and it reaches nobody. */
  plug(name: string, on: boolean): void;
  /** What a server played by the test reaches the others with. */
  net: Net;
  /** What a browser is started with to be on it. */
  browserArgs: string[];
  close(): Promise<void>;
}

/** The headers that are one connection's own. */
const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding']);

export async function startInternet(names: readonly string[]): Promise<Internet> {
  const hosts = names.flatMap((name) => [`${name}.test`, `tiles.${name}.test`]);
  const { cert, key } = makeCertificate(hosts);
  const temp = tempFolder('pa-e2e-internet-');
  const ca = path.join(temp, 'ca.pem');
  fs.writeFileSync(ca, cert);

  const ports = new Map<string, number>();
  const played = new Map<string, AtName>();
  const off = new Set<string>();
  const stops: (() => Promise<void>)[] = [];

  const listener = https.createServer({ cert, key }, (req, res) => {
    const host = req.headers.host ?? '';
    // A hub that is cut off cannot be told from here by who asks, so its own questions say who it is.
    const by = /keyid="([^"#]+)#/.exec(String(req.headers['signature-input'] ?? ''))?.[1];
    if (off.has(host) || (by !== undefined && off.has(by))) return void req.socket.destroy();
    const port = ports.get(host);
    const answers = played.get(host);
    if (port === undefined && !answers) return void req.socket.destroy();
    if (port !== undefined) {
      const onward = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: req.headers }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, Object.fromEntries(Object.entries(answer.headers).filter(([name]) => !HOP.has(name))));
        // An event stream has nothing to send at first, and its reader waits for its head.
        res.flushHeaders();
        answer.pipe(res);
      });
      onward.on('error', () => res.destroy());
      res.on('close', () => onward.destroy());
      req.pipe(onward);
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const headers = Object.entries(req.headers).filter((header): header is [string, string] => typeof header[1] === 'string');
      void Promise.resolve(answers!(new Request(`https://${host}${req.url}`, { method: req.method, headers, ...(body ? { body } : {}) })))
        .then(async (answer) => res.writeHead(answer.status, Object.fromEntries(answer.headers)).end(Buffer.from(await answer.arrayBuffer())))
        .catch(() => res.destroy());
    });
  });
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const { port } = listener.address() as AddressInfo;

  // Addresses nobody has asked for here: they only have to look public, since no connection to one leaves the machine.
  const joined: Joined = { names: Object.fromEntries(hosts.map((host, i) => [host, `44.4.4.${i + 1}`])), port };
  join(joined);
  tls.setDefaultCACertificates([...tls.getCACertificates('default'), cert]);

  return {
    async hub(name) {
      const { hub, stop } = await startServerHub({
        SERVERS: 'on',
        PUBLIC_ORIGIN: `https://${name}.test`,
        WIDGET_ORIGIN: `https://tiles.${name}.test`,
        NODE_EXTRA_CA_CERTS: ca,
        NODE_OPTIONS: `--import ${JOIN}`,
        TEST_INTERNET: JSON.stringify(joined),
      });
      stops.push(stop);
      ports.set(`${name}.test`, hub.port);
      ports.set(`tiles.${name}.test`, hub.widgetPort);
      return hub;
    },
    at(name, answers) {
      if (answers) played.set(`${name}.test`, answers);
      else played.delete(`${name}.test`);
    },
    plug(name, on) {
      if (on) off.delete(`${name}.test`);
      else off.add(`${name}.test`);
    },
    net: { policy: { allows: () => true }, lookup: async (host) => [{ address: joined.names[host]!, family: 4 }], ca: cert },
    // Never by a proxy of the machine the tests run on: nothing asked for here is on the real internet.
    browserArgs: ['--no-proxy-server', `--host-resolver-rules=${hosts.map((host) => `MAP ${host}:443 127.0.0.1:${port}`).join(',')}`],
    async close() {
      for (const stop of stops) await stop();
      listener.closeAllConnections();
      await new Promise<void>((resolve) => listener.close(() => resolve()));
      fs.rmSync(temp, { recursive: true, force: true });
    },
  };
}

/** Two servers of real people, `anna.test` and `mira.test`, and names where a test puts what it wants (`at`): one for each test, since a server keeps the first key it saw at a name. */
export const test = base.extend<{ here: World; there: World }, { internet: Internet; annas: ServerHub; miras: ServerHub }>({
  internet: [
    async ({}, use) => {
      const internet = await startInternet(['anna', 'mira', 'evil', 'changed', 'rekeyed', 'flood']);
      await use(internet);
      await internet.close();
    },
    { scope: 'worker' },
  ],
  annas: [async ({ internet }, use) => use(await internet.hub('anna')), { scope: 'worker' }],
  miras: [async ({ internet }, use) => use(await internet.hub('mira')), { scope: 'worker' }],
  launchOptions: [async ({ internet, launchOptions }, use) => use({ ...launchOptions, args: [...(launchOptions.args ?? []), ...internet.browserArgs] }), { scope: 'worker' }],
  // A page of the test's own, where it takes one, is a stranger's on Anna's server.
  baseURL: async ({ annas }, use) => use(annas.url),
  /** People on Anna's server. */
  here: async ({ browser, annas }, use, info) => serverWorld(browser as Browser, annas, use, info),
  /** People on Mira's server. */
  there: async ({ browser, miras }, use, info) => serverWorld(browser as Browser, miras, use, info),
});

export { expect } from '@playwright/test';
