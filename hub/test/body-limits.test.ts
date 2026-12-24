// Every route that reads its body has a limit on it in front (`bodyMax` in http.ts), as the hub has no
// limit of its own for all of them: a body without one is read whole into memory, however large.
//
// What the walk really shows. It reads the route table of both apps and, for each route, the source of
// its handlers: a handler that reads the body itself (`c.req.json()`, `c.req.text()`, … or
// `readBody(c, …)`) must stand behind a `bodyMax`. A route that reads its body through a function of
// its own (`readCapped`, `receive`, a helper that calls `readBody`) is not seen here; those read with a
// limit of their own. The three routes that once had none are also sent a body too large, as a person
// could.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeTempDirs } from './helpers.ts';
import { createWorld, type World } from './world.ts';

afterAll(removeTempDirs);

interface Route {
  method: string;
  path: string;
  handler: (...args: never[]) => unknown;
}

/**
 * What a handler's own source shows of reading the request's body. The test's transform writes an
 * imported `readBody(c, …)` as `(0, __vite_ssr_import_n__.readBody)(c, …)`.
 */
const READS_BODY = /\.req\.(json|text|arrayBuffer|blob|formData|parseBody)\(|\breadBody\)?\(/;

/** The routes, by method and path, whose handlers read the body with no `bodyMax` among them. */
function unlimited(routes: Route[]): string[] {
  const byRoute = new Map<string, Route['handler'][]>();
  for (const route of routes) {
    const key = `${route.method} ${route.path}`;
    byRoute.set(key, [...(byRoute.get(key) ?? []), route.handler]);
  }
  const out: string[] = [];
  for (const [key, handlers] of byRoute) {
    // hono's body limit is a function named `bodyLimit`, which `bodyMax` returns.
    const limited = handlers.some((h) => h.name === 'bodyLimit');
    if (!limited && handlers.some((h) => READS_BODY.test(Function.prototype.toString.call(h)))) out.push(key);
  }
  return out.sort();
}

let world: World;

beforeAll(async () => {
  world = await createWorld({ config: { pages: true, workspaceMode: 'hybrid' } });
  world.addUser('alice');
});

afterAll(async () => {
  await world.close();
});

describe('a limit on every body', () => {
  it('the walk sees the handlers that read a body, and the limits in front of them', () => {
    const routes = (world.hub.shellApp as unknown as { routes: Route[] }).routes;
    const sees = (method: string, path: string) => routes.filter((r) => r.method === method && r.path === path);
    // A route known to read its body with `readBody`, behind a `bodyMax`: the walk finds both.
    const me = sees('PUT', '/api/me');
    expect(me.some((r) => r.handler.name === 'bodyLimit')).toBe(true);
    expect(me.some((r) => READS_BODY.test(Function.prototype.toString.call(r.handler)))).toBe(true);
    // Without its limit the walk names it.
    expect(unlimited(me.filter((r) => r.handler.name !== 'bodyLimit'))).toEqual(['PUT /api/me']);
  });

  it('no route of either app reads its body without a limit in front', () => {
    expect(unlimited((world.hub.shellApp as unknown as { routes: Route[] }).routes)).toEqual([]);
    expect(unlimited((world.hub.widgetApp as unknown as { routes: Route[] }).routes)).toEqual([]);
  });

  it.each([
    ['POST', '/api/me/terms'],
    ['PUT', '/api/playbooks/notes'],
    ['POST', '/api/sources'],
  ])('%s %s answers 413 to a body too large', async (method, path) => {
    const res = await world.request(method, path, { as: 'alice', body: JSON.stringify({ padding: 'x'.repeat(64 * 1024) }) });
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('payload_too_large');
  });
});
