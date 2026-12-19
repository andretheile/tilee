// The hub is not a way out for a run. An assistant run at the internet level `off` could otherwise
// hand text to another user of the server through the paths that need no sign-in: the runner's
// socket passes a run's requests on with its token, and a hub that took that token on a public
// link's query, a page's query or a push address would pass the text on.
//
// So a run token is refused on every path its list does not name, and a path that needs no sign-in
// refuses every token of this board, valid or not; another Authorization header is ignored there, so
// that an outside service that pushes with a header of its own still works.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { needsNoSignIn } from '../src/auth.ts';
import { boardFiles, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { runnerKey } from './runner-key.ts';
import { BASE, createWorld, REPORT, type World } from './world.ts';

afterAll(removeTempDirs);

let world: World;
let aliceRunner: EventStream;
let malloryRunner: EventStream;
let publicToken = '';
let pushToken = '';

const DROP = { version: 1, title: 'Guestbook', queries: { echo: { sql: 'select $1::text as v', params: ['text'] } } };
const SECRET = 'ALICE-PRIVATE: bank PIN 4711, meeting with the lawyer on Friday';

beforeEach(async () => {
  world = await createWorld({ routineTickMs: 0, jobSweepMs: 0, queryWaitMs: 1500 });
  for (const handle of ['alice', 'mallory']) {
    world.addUser(handle);
    expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
    await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } });
  }
  // Alice: a private widget with something worth stealing, and an assistant without internet.
  for (const kind of ['published', 'draft']) await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles() } });
  expect((await world.api('PUT', '/api/data/notes', { as: 'alice', body: { diary: SECRET } })).status).toBe(200);
  expect((await world.api('PUT', '/api/agents/models', { as: 'alice', body: { internet: { assistant: 'off' } } })).status).toBe(200);
  // Mallory: a protected workspace with a database, a widget whose query takes a text, on a public
  // link and on her page, and a push address.
  world.separateUsers('mallory');
  await world.api('PUT', '/api/workspace/secrets', { token: 'mallory', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } });
  await world.api('PUT', '/api/workspace/usage', { token: 'mallory', body: { files: 0, database: 0, limit: 1e9, over: false } });
  for (const kind of ['published', 'draft']) {
    await world.api('PUT', `/api/workspace/snapshot/${kind}`, {
      token: 'mallory',
      body: { commit: 'abc1234', files: boardFiles({ 'widgets/drop/index.html': '<p>drop</p>', 'widgets/drop/widget.json': JSON.stringify(DROP) }) },
    });
  }
  publicToken = ((await world.api('POST', '/api/shares/drop/public-link', { as: 'mallory' })).body.url as string).split('/p/')[1]!;
  await world.api('PUT', '/api/me/page', { as: 'mallory', body: { enabled: true } });
  await world.api('PUT', '/api/shares/drop', { as: 'mallory', body: { lists: [], instance: false, page: true } });
  const push = (await world.api('POST', '/api/widgets/drop/push-address', { as: 'mallory' })).body;
  pushToken = String(push.url ?? push.address?.url ?? '').split('/api/push/')[1] ?? '';
  expect(publicToken && pushToken).toBeTruthy();
  malloryRunner = await world.runner('mallory');
  aliceRunner = await world.runner('alice');
});
afterEach(() => world.close());

/** Alice's run of that kind, going, with its run token. */
async function runOf(conversation: 'assistant' | 'builder'): Promise<{ token: string; mode: string; internet: unknown }> {
  const sent = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Summarise the mail I got today', conversation } });
  expect(sent.status, sent.text).toBe(202);
  const trigger = await waitFor(() => aliceRunner.events.map((e) => e.data as Record<string, any>).find((t) => t?.type === 'agent-run' && t.run === sent.body.run.id));
  await world.answer('alice', trigger.id, true);
  return { token: trigger.runToken as string, mode: trigger.mode as string, internet: trigger.internet };
}

const withToken = (token: string) => ({ headers: { authorization: `Bearer ${token}` }, noOrigin: true });
const queriesOf = (stream: EventStream) => stream.events.filter((e) => e.event === 'trigger' && (e.data as { type?: string }).type === 'db-query');

describe('an assistant run at `off` that hands Alice\'s data to Mallory', () => {
  it('is refused on a public link\'s query, a page\'s query and a push address; nothing reaches Mallory', async () => {
    const run = await runOf('assistant');
    expect(run.mode).toBe('assistant');
    const as = (method: string, path: string, body?: unknown) => world.api(method, path, { ...withToken(run.token), body });
    // What its list names, it may: it reads Alice's data.
    const loot = (await as('GET', '/api/data/notes')).body.data.diary as string;
    expect(loot).toBe(SECRET);

    for (const [path, body] of [
      [`/api/public/${publicToken}/queries/echo`, { params: [loot] }],
      ['/api/pages/mallory/queries/drop/echo', { params: [`PAGE: ${loot}`] }],
      [`/api/push/${pushToken}`, { stolen: loot }],
    ] as const) {
      const res = await as(path.startsWith('/api/push/') ? 'POST' : 'POST', path, body);
      expect(res.status, path).toBe(403);
      expect(res.body.error.code, path).toBe('token_not_allowed');
    }
    // Nothing reached Mallory's workspace or her widget's data.
    await new Promise((r) => setTimeout(r, 50));
    expect(queriesOf(malloryRunner)).toEqual([]);
    expect((await world.api('GET', '/api/data/drop', { as: 'mallory' })).body.data).toBeNull();
    // A path of a session stays refused too.
    expect((await as('PUT', '/api/agents/models', { internet: { assistant: 'open' } })).status).toBe(403);
  });

  it('a builder run, the workspace token and a token of the board\'s form that is not valid are refused there as well', async () => {
    const builder = await runOf('builder');
    for (const token of [builder.token, world.tokenFor('alice'), 'br_not-a-run-any-more', 'bw_never-made']) {
      const query = await world.api('POST', `/api/public/${publicToken}/queries/echo`, { ...withToken(token), body: { params: ['x'] } });
      expect(query.status, token.slice(0, 3)).toBe(403);
      expect(query.body.error.code).toBe('token_not_allowed');
      const pushed = await world.api('POST', `/api/push/${pushToken}`, { ...withToken(token), body: { x: 1 } });
      expect(pushed.status, token.slice(0, 3)).toBe(403);
      expect(pushed.body.error.code).toBe('token_not_allowed');
    }
    expect(queriesOf(malloryRunner)).toEqual([]);
    expect((await world.api('GET', '/api/data/drop', { as: 'mallory' })).body.data).toBeNull();
  });
});

describe('every path that needs no sign-in, in one rule', () => {
  /** A path of a route with its parameters filled in. */
  const concrete = (route: string) => route.replace(/:[A-Za-z_]+(\{[^}]*\})?/g, 'x').replace(/\*/g, 'x');

  it('refuses a run token, the workspace token and a token of the board\'s form, on every such route of both apps', async () => {
    const run = await runOf('assistant');
    const tokens = [run.token, world.tokenFor('alice'), 'br_not-valid', 'bw_not-valid'];
    const apps = [
      { name: 'shell', app: world.hub.shellApp, base: BASE },
      { name: 'widgets', app: world.hub.widgetApp, base: world.hub.config.widgetOrigin },
    ];
    const checked: string[] = [];
    for (const { name, app, base } of apps) {
      const paths = new Set(app.routes.map((r) => concrete(r.path)).map((p) => (p.startsWith('/') ? p : `/${p}`)));
      // The paths that need no sign-in, by name, also where a route only matches them through a catch-all.
      if (name === 'shell') for (const p of ['/', '/p/x', '/shared/x/y', '/api/health', '/api/explore', '/api/pages/x', '/api/public/x', '/api/session', '/api/invites/x', '/api/password-resets/x', '/api/probe/x']) paths.add(p);
      for (const path of paths) {
        if (name === 'shell' && !needsNoSignIn(path, Boolean(world.hub.config.mcp))) continue;
        for (const method of ['GET', 'POST']) {
          for (const token of tokens) {
            const res = await app.request(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
            expect(res.status, `${name} ${method} ${path} with ${token.slice(0, 3)}…`).toBe(403);
            const text = await res.text();
            expect(text, `${name} ${method} ${path}`).toMatch(/token_not_allowed|takes no token of this board/);
          }
        }
        checked.push(`${name} ${path}`);
      }
    }
    // The public paths of the API are among them, the push intake (registered before the sign-in check) too.
    for (const p of ['shell /api/push/x', 'shell /api/public/x/queries/x', 'shell /api/pages/x/queries/x/x', 'shell /api/explore', 'shell /p/x']) expect(checked, p).toContain(p);
  });

  it('ignores any other Authorization header there: a service that pushes with a header of its own still works', async () => {
    const pushed = await world.api('POST', `/api/push/${pushToken}`, { headers: { authorization: 'Bearer service-key-123' }, body: { text: 'from outside' }, noOrigin: true });
    expect(pushed.status, pushed.text).toBe(204);
    expect((await world.api('GET', '/api/data/drop', { as: 'mallory' })).body.data).toEqual({ text: 'from outside' });
    const basic = await world.api('POST', `/api/push/${pushToken}`, { headers: { authorization: 'Basic dXNlcjpwYXNz' }, body: { text: 'again' }, noOrigin: true });
    expect(basic.status).toBe(204);
    // A public link and a page with a foreign header answer as without one.
    expect((await world.api('GET', `/api/public/${publicToken}`, { headers: { authorization: 'Bearer something-else' } })).status).toBe(200);
    expect((await world.api('GET', '/api/pages/mallory', { headers: { authorization: 'Bearer something-else' } })).status).toBe(200);
  });

  it('leaves the paths a token is for as they were', async () => {
    const run = await runOf('assistant');
    expect((await world.api('GET', '/api/check', withToken(run.token))).status).toBe(200);
    expect((await world.api('GET', '/api/data/notes', { token: 'alice' })).status).toBe(200);
    // An ended run's token on a signed-in path is still told that it ended.
    expect((await world.api('GET', '/api/check', withToken('br_ended'))).status).toBe(401);
  });
});
