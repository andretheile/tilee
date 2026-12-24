// Several servers in one test, each at a name of its own (`tilee.test`, `mira.test`), behind one HTTPS
// listener on this machine that stands where each server's own proxy would. The servers reach it only in
// the network that the test gives them (reach.ts). Anything else than a server of Tilee can stand at a name
// too: one that is switched off, or one that misbehaves (server-by-hand.ts).

import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { askAt, type Ask } from './https-ask.ts';
import { reaches, reachOf } from './reach.ts';
import { makeCertificate } from './smtp-stand-in.ts';
import { createWorld, type World, type WorldOptions } from './world.ts';

/** What answers at a name: the request as it came, with its whole body. */
export type AtName = (request: Request) => Promise<Response> | Response;

export interface Servers {
  /** Another server of Tilee, at `<name>.test`. */
  hub(name: string, options?: WorldOptions): Promise<World>;
  /** The full name of the server at `<name>.test`, with the test's port. */
  name(name: string): string;
  /** What stands at a name from now on; null for nothing. Returns what stood there. */
  at(name: string, answers: AtName | null): AtName | null;
  /** Every request that came, whoever it was for. */
  requests: { to: string; method: string; path: string; body: string; status: number | null }[];
  /** What a server that the test plays asks the others with. */
  ask: Ask;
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
      for (const world of worlds) world.noNumberIn(text, where);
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
      void Promise.resolve(answers(new Request(`https://${host}${req.url}`, { method: req.method, headers, ...(body ? { body } : {}) })))
        .then(async (answer) => {
          seen.status = answer.status;
          const said = Buffer.from(await answer.arrayBuffer());
          told(said.toString('utf8'), `an answer of ${host}`);
          res.writeHead(answer.status, Object.fromEntries([...answer.headers].filter(([name]) => name !== 'transfer-encoding'))).end(said);
        })
        .catch(() => res.destroy());
    });
  });
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const { port } = listener.address() as AddressInfo;
  const reach = reachOf(cert, Object.fromEntries(hosts.map((host) => [host, port])));
  const at = (name: string) => `${name}.test:${port}`;
  return {
    async hub(name, { env, reach: more, ...options } = {}) {
      const world = await createWorld({ ...options, env: { PUBLIC_ORIGIN: `https://${at(name)}`, SERVERS: 'on', ...env }, reach: more ? reaches(reach, more) : reach });
      worlds.push(world);
      standing.set(at(name), async (request) => world.request(request.method, request.url, { headers: Object.fromEntries(request.headers), raw: request.body ? await request.text() : undefined, noOrigin: true }));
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
    ask: askAt(port, cert),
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
