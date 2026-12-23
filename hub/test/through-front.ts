// The hub's tests behind the web front (crates/front), on `TEST_FRONT=<its program> pnpm test`: the same
// tests, with every request they make to a hub's apps sent through the front and answered over it. A
// request that names its connection itself (Hono's third argument) stays in the process, as it stands for
// what the front would say. Without TEST_FRONT this file is not loaded (vitest.config.ts).

import http from 'node:http';
import { Readable } from 'node:stream';
import { vi } from 'vitest';
import type * as hubModule from '../src/hub.ts';
import { freePort } from './helpers.ts';

type Request3 = [input: string | URL | Request, init?: RequestInit, env?: object];

vi.mock('../src/hub.ts', async (original) => {
  const real = await original<typeof hubModule>();
  return { ...real, createHub: (...args: Parameters<typeof real.createHub>) => behindFront(real.createHub(...args)) };
});

function behindFront(hub: hubModule.Hub): hubModule.Hub {
  type Ways = { front: { close(): Promise<void> }; servers: http.Server[]; ports: { shell: number; widget: number } };
  let ways: Promise<Ways> | null = null;
  const start = async (): Promise<Ways> => {
    const { Front } = await import('../src/front.ts');
    const ports = { shell: await freePort(), widget: await freePort() };
    const front = new Front({ program: process.env.TEST_FRONT!, host: '127.0.0.1', page: ports.shell, tiles: ports.widget, headersMs: 30_000, log: (line) => console.error(line) });
    const servers = [http.createServer(front.listener(hub.shellApp)), http.createServer(front.listener(hub.widgetApp))];
    await front.start(servers[0]!, servers[1]!);
    return { front, servers, ports };
  };
  for (const [app, site] of [[hub.shellApp, 'shell'], [hub.widgetApp, 'widget']] as const) {
    const direct = app.request;
    app.request = (async (...[input, init, env]: Request3) => {
      if (env) return direct(input as string, init, env as never);
      const { ports } = await (ways ??= start());
      const request = new Request(typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input, init);
      return send(request, ports[site], init?.body instanceof ReadableStream);
    }) as typeof app.request;
  }
  const close = hub.close.bind(hub);
  hub.close = async () => {
    await close();
    const open = await ways?.catch(() => null);
    ways = null;
    await open?.front.close();
    for (const server of open?.servers ?? []) {
      server.close();
      server.closeAllConnections();
    }
  };
  return hub;
}

/** `request` on the wire to `port`, with its own Host, and the answer as fetch gives it. */
async function send(request: Request, port: number, streamed: boolean): Promise<Response> {
  const url = new URL(request.url);
  const headers: Record<string, string> = Object.fromEntries(request.headers);
  headers.host ??= url.host;
  // As fetch does: a body that is there is sent with its length, one that comes bit by bit in chunks.
  const whole = request.body && !streamed ? Buffer.from(await request.arrayBuffer()) : null;
  if (whole) headers['content-length'] ??= String(whole.byteLength);
  else if (request.body) headers['transfer-encoding'] = 'chunked';
  return new Promise((resolve, reject) => {
    const sent = http.request({ host: '127.0.0.1', port, method: request.method, path: request.url.slice(url.origin.length), headers, agent: false }, (answer) => {
      const status = answer.statusCode ?? 0;
      const given = new Headers();
      for (let i = 0; i < answer.rawHeaders.length; i += 2) given.append(answer.rawHeaders[i]!, answer.rawHeaders[i + 1]!);
      const empty = request.method === 'HEAD' || status === 204 || status === 304;
      if (empty) answer.resume();
      resolve(new Response(empty ? null : (Readable.toWeb(answer) as ReadableStream<Uint8Array>), { status, statusText: answer.statusMessage, headers: given }));
    });
    sent.on('error', reject);
    request.signal.addEventListener('abort', () => sent.destroy());
    if (whole) sent.end(whole);
    else if (request.body) Readable.fromWeb(request.body as never).on('error', () => sent.destroy()).pipe(sent);
    else sent.end();
  });
}
