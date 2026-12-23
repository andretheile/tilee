// The tests ask a hub as callers do, through the web front (crates/front): every request a test makes to a
// hub's apps goes over a front of that hub's own and comes back over it, whichever side has the route. A
// request that names its connection itself (Hono's third argument) stays in the process, as it stands for
// what the front would say.
//
// An answer reaches the test after what the hub had sent on its live connections before it, so that a test
// can say right after a request what a page or a runner was told. On the wire those are connections of their
// own, and nothing keeps their order.

import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';
import { vi } from 'vitest';
import type { StreamCarrier, ThroughFront } from '../src/caller.ts';
import type { Front } from '../src/front.ts';
import type * as hubModule from '../src/hub.ts';
import { freePort } from './helpers.ts';

/** Names a test's request to the hub's side of the harness. */
const ASKED = 'test-request';
/** A live connection is not waited for longer: its test does not read it. */
const LATEST_MS = 500;
/** A test may put a clock of its own in place of this one. */
const realTimeout = globalThis.setTimeout;

/** A live connection as it goes: the bytes the hub wrote and those the test has. */
interface Live {
  sent: number;
  received: number;
  over: boolean;
}

type Request3 = [input: string | URL | Request, init?: RequestInit, env?: object];

vi.mock('../src/hub.ts', async (original) => {
  const real = await original<typeof hubModule>();
  return { ...real, createHub: (...args: Parameters<typeof real.createHub>) => behindFront(real.createHub(...args)) };
});

function behindFront(hub: hubModule.Hub): hubModule.Hub {
  const lives = new Map<string, Live>();
  /** The hub's side: `streams`, counting what goes out on the one that request `asked` opens. */
  const counted = (streams: StreamCarrier, asked: string): StreamCarrier => ({
    open: (gone) => {
      const live: Live = { sent: 0, received: 0, over: false };
      lives.set(asked, live);
      const carried = streams.open(() => {
        live.over = true;
        gone();
      });
      return { ...carried, write: (bytes) => {
        live.sent += bytes.byteLength;
        carried.write(bytes);
      } };
    },
  });
  const site = (app: Parameters<Front['listener']>[0]): Parameters<Front['listener']>[0] => ({
    fetch: (request, env) => {
      const { front, incoming } = env as { front: ThroughFront; incoming: http.IncomingMessage };
      return app.fetch(request, { ...(env as object), front: { ...front, streams: counted(front.streams, String(incoming.headers[ASKED])) } });
    },
  });
  /** Waits until the test has what the hub wrote on every live connection until now; `asked` opened its own, which nobody reads yet. */
  const caughtUp = async (asked: string): Promise<void> => {
    const until = performance.now() + LATEST_MS;
    for (const [live, sent] of [...lives].flatMap(([by, l]) => (by === asked ? [] : [[l, l.sent] as const]))) {
      while (!live.over && live.received < sent && performance.now() < until) await new Promise((resolve) => realTimeout(resolve, 1));
    }
    // The reader of a stream takes what has come in this turn.
    await new Promise((resolve) => setImmediate(resolve));
  };
  type Ways = { front: { close(): Promise<void> }; servers: http.Server[]; ports: { shell: number; widget: number } };
  let ways: Promise<Ways> | null = null;
  const start = async (): Promise<Ways> => {
    const { Front } = await import('../src/front.ts');
    const { shellFiles } = await import('../src/static.ts');
    const ports = { shell: await freePort(), widget: await freePort() };
    const front = new Front({ program: hub.config.frontProgram, host: '127.0.0.1', page: ports.shell, tiles: ports.widget, headersMs: 30_000, shell: shellFiles(hub.config), log: (line) => console.error(line) });
    const servers = [http.createServer(front.listener(site(hub.shellApp))), http.createServer(front.listener(site(hub.widgetApp)))];
    await front.start(servers[0]!, servers[1]!);
    return { front, servers, ports };
  };
  for (const [app, port] of [[hub.shellApp, 'shell'], [hub.widgetApp, 'widget']] as const) {
    const direct = app.request;
    app.request = (async (...[input, init, env]: Request3) => {
      if (env) return direct(input as string, init, env as never);
      const { ports } = await (ways ??= start());
      const request = new Request(typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input, init);
      const asked = randomUUID();
      const answer = await send(request, ports[port], init?.body instanceof ReadableStream, asked, lives);
      await caughtUp(asked);
      return answer;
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
async function send(request: Request, port: number, streamed: boolean, asked: string, lives: Map<string, Live>): Promise<Response> {
  const url = new URL(request.url);
  const headers: Record<string, string> = Object.fromEntries(request.headers);
  headers.host ??= url.host;
  headers[ASKED] = asked;
  // As fetch does: a body that is there is sent with its length, one that comes bit by bit in chunks.
  const whole = request.body && !streamed ? Buffer.from(await request.arrayBuffer()) : null;
  if (whole) headers['content-length'] ??= String(whole.byteLength);
  else if (request.body && !headers['content-length']) headers['transfer-encoding'] = 'chunked';
  return new Promise((resolve, reject) => {
    const sent = http.request({ host: '127.0.0.1', port, method: request.method, path: request.url.slice(url.origin.length), headers, agent: false }, (answer) => {
      const status = answer.statusCode ?? 0;
      const given = new Headers();
      for (let i = 0; i < answer.rawHeaders.length; i += 2) given.append(answer.rawHeaders[i]!, answer.rawHeaders[i + 1]!);
      const empty = request.method === 'HEAD' || status === 204 || status === 304;
      if (empty) answer.resume();
      const live = lives.get(asked);
      if (live) {
        answer.on('close', () => {
          live.over = true;
          lives.delete(asked);
        });
      }
      resolve(new Response(empty ? null : body(answer, live), { status, statusText: answer.statusMessage, headers: given }));
    });
    sent.on('error', reject);
    request.signal.addEventListener('abort', () => sent.destroy());
    if (whole) sent.end(whole);
    else if (request.body) {
      // The hub hears of a body before its first byte.
      sent.flushHeaders();
      Readable.fromWeb(request.body as never).on('error', () => sent.destroy()).pipe(sent);
    }
    else sent.end();
  });
}

function body(answer: http.IncomingMessage, live: Live | undefined): ReadableStream<Uint8Array> {
  if (!live) return Readable.toWeb(answer) as ReadableStream<Uint8Array>;
  return (Readable.toWeb(answer) as ReadableStream<Uint8Array>).pipeThrough(
    new TransformStream({
      transform: (bytes, to) => {
        live.received += bytes.byteLength;
        to.enqueue(bytes);
      },
    }),
  );
}
