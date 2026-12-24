// Several Tilee servers in one test, each at a name of its own (`tilee.test`, `mira.test`), behind one
// HTTPS listener on this machine that stands where each server's own proxy would. The hubs reach it only
// because a test gives them, in code, a lookup, an address policy and an authority, like the galleries'
// stand-in. Anything else than a hub can stand at a name too: one that is switched off, or one that
// misbehaves (server-by-hand.ts).

import https from 'node:https';
import type { AddressInfo } from 'node:net';
import type { HubConfig } from '../src/config.ts';
import type { HubOptions } from '../src/hub.ts';
import type { Net } from '../src/net-request.ts';
import { allowOnly, testLookup } from './gallery-stand-in.ts';
import { noNumberIn } from './numbers.ts';
import { makeCertificate } from './smtp-stand-in.ts';
import { createWorld, type World } from './world.ts';

/** What answers at a name: the request as it came, with its whole body. */
export type AtName = (request: Request) => Promise<Response> | Response;

export interface Servers {
  /** Another hub, at `<name>.test`. */
  hub(name: string, options?: HubOptions & { config?: Partial<HubConfig>; dataDir?: string }): Promise<World>;
  /** The full name of the server at `<name>.test`, with the test's port. */
  name(name: string): string;
  /** What stands at a name from now on; null for nothing. Returns what stood there. */
  at(name: string, answers: AtName | null): AtName | null;
  /** Every request that came, whoever it was for. */
  requests: { to: string; method: string; path: string; body: string; status: number | null }[];
  net: Net;
  /** Throws when one server told another the number of an account. */
  close(): Promise<void>;
}

export async function startServers(names: readonly string[]): Promise<Servers> {
  const hosts = names.map((name) => `${name}.test`);
  const { cert, key } = makeCertificate(hosts);
  const standing = new Map<string, AtName>();
  const worlds: World[] = [];
  const requests: Servers['requests'] = [];
  const numbersTold: unknown[] = [];
  const told = (text: string, where: string) => {
    try {
      for (const { hub } of worlds) noNumberIn(hub, text, where);
    } catch (error) {
      numbersTold.push(error);
    }
  };
  const listener = https.createServer({ cert, key }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const host = req.headers.host ?? '';
      const answers = standing.get(host);
      const body = Buffer.concat(chunks).toString('utf8');
      const seen: Servers['requests'][number] = { to: host, method: req.method ?? '', path: req.url ?? '', body, status: null };
      requests.push(seen);
      told(body, `a message to ${host}`);
      // Nothing there: the connection ends, as it does with a server that is switched off.
      if (!answers) return void res.destroy();
      const headers = Object.entries(req.headers).filter((header): header is [string, string] => typeof header[1] === 'string');
      void Promise.resolve(answers(new Request(`https://${host}${req.url}`, { method: req.method, headers, ...(body ? { body } : {}) }))).then(async (answer) => {
        seen.status = answer.status;
        const said = Buffer.from(await answer.arrayBuffer());
        told(said.toString('utf8'), `an answer of ${host}`);
        res.writeHead(answer.status, Object.fromEntries(answer.headers)).end(said);
      });
    });
  });
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const { port } = listener.address() as AddressInfo;
  const net: Net = { policy: allowOnly('127.0.0.1'), lookup: testLookup(Object.fromEntries(hosts.map((host) => [host, ['127.0.0.1']]))), ca: cert };
  const at = (name: string) => `${name}.test:${port}`;
  return {
    async hub(name, { config, otherServers, ...options } = {}) {
      const world = await createWorld({ config: { publicOrigin: `https://${at(name)}`, servers: true, ...config }, otherServers: { net, releases: false, ...otherServers }, ...options });
      worlds.push(world);
      standing.set(at(name), (request) => Promise.resolve(world.hub.shellApp.request(request)));
      return world;
    },
    name: at,
    at(name, answers) {
      const before = standing.get(at(name)) ?? null;
      if (answers) standing.set(at(name), answers);
      else standing.delete(at(name));
      return before;
    },
    requests,
    net,
    async close() {
      for (const world of worlds) await world.close();
      listener.closeAllConnections();
      await new Promise<void>((resolve) => listener.close(() => resolve()));
      if (numbersTold.length > 0) throw numbersTold[0];
    },
  };
}

/** A tile as its owner's runner uploads it, in both views: `widgets` by name, with their manifest and page. */
export async function publish(world: World, owner: string, widgets: Record<string, { manifest: Record<string, unknown>; html: string }>, pinned: readonly string[] = Object.keys(widgets)): Promise<void> {
  const files: Record<string, string> = {
    'board.json': JSON.stringify({ version: 1, title: 'Board', pinned: pinned.map((widget, i) => ({ widget, x: (i * 4) % 12, y: Math.floor(i / 3) * 3, w: 4, h: 3 })) }),
    'theme.json': JSON.stringify({ version: 1, mode: 'auto' }),
  };
  for (const [name, { manifest, html }] of Object.entries(widgets)) {
    files[`widgets/${name}/widget.json`] = JSON.stringify(manifest);
    files[`widgets/${name}/index.html`] = html;
  }
  for (const view of ['published', 'draft'] as const) {
    const { status, text } = await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: owner, body: { files } });
    if (status !== 200) throw new Error(`the board of ${owner} was not taken: ${status} ${text}`);
  }
}
