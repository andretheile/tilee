// An app's internal calls through the shell's app (mcp-act.ts, auth.ts, mcp-rights.ts): what a tool of
// the MCP endpoint reaches with `app.fetch(request, actEnv(act))`, and what it is refused; Rule R while
// a run of the account's own agents is going or a "Check", and every call held while a run or a
// "Check" of a page account the person manages is going; and the app's tokens, which work at /api/mcp alone, where no token of the board works.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { actEnv, actOf, type McpAct } from '../src/mcp-act.ts';
import { APP_PROPOSED, type AppScope, type Routine } from '../src/shared/types.ts';
import { aRun, keptIn } from './chat-records.ts';
import { boardFiles, idFor, removeTempDirs, waitFor } from './helpers.ts';
import { createMcpWorld } from './mcp-world.ts';
import { BASE, createWorld, REPORT, type World } from './world.ts';

let world: World;
const server = () => world.hub.context.server!;

const ALL: AppScope[] = ['board:read', 'board:write', 'board:assistant'];
const until = () => new Date(Date.now() + 3_600_000).toISOString();

/** Publishes both views of `handle`'s board, as its runner does. */
async function publish(handle: string, files: Record<string, string>): Promise<void> {
  for (const kind of ['published', 'draft']) {
    const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files } });
    expect(res.status, res.text).toBe(200);
  }
}

beforeEach(async () => {
  world = await createWorld({ triggerTimeoutMs: 400 });
  world.addUser('alice');
  world.addUser('bob');
  await publish('alice', boardFiles());
  await publish('bob', {
    'board.json': JSON.stringify({ version: 1, title: 'Bob', pinned: [{ widget: 'shop', x: 0, y: 0, w: 4, h: 3 }] }),
    'widgets/shop/index.html': '<p>shop</p>',
    'widgets/shop/widget.json': JSON.stringify({ version: 1, title: 'Shop' }),
  });
  // Bob shares his shop with everyone on the server, to edit; Alice her notes, to view.
  expect((await world.api('PUT', '/api/shares/shop', { as: 'bob', body: { lists: [], instance: 'edit', page: false } })).status).toBe(200);
  expect((await world.api('PUT', '/api/shares/notes', { as: 'alice', body: { lists: [], instance: 'view', page: false } })).status).toBe(200);
});
afterEach(() => world.close());
afterAll(removeTempDirs);

/** An app's act for Alice, with all three scopes unless others are named. */
function act(overrides: Partial<McpAct> = {}): McpAct {
  return { user: idFor('alice'), grant: 'mg_0123456789ab', client: 'mc_0123456789abcdefghijkl', scopes: ALL, still: () => true, ...overrides };
}

/** An internal call as a tool makes it: no cookie, no token, no Origin. */
async function call(a: McpAct, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const init: RequestInit = { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) };
  const res = await world.hub.shellApp.fetch(new Request(BASE + path, init), actEnv(a));
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed };
}

describe('the act of an internal call', () => {
  it('is found only where actEnv put it', () => {
    const a = act();
    expect(actOf(actEnv(a))).toBe(a);
    expect(actOf(undefined)).toBeNull();
    expect(actOf({})).toBeNull();
    expect(actOf({ incoming: {}, outgoing: {} })).toBeNull();
    expect(actOf({ act: a, user: 'alice' })).toBeNull();
  });
});

describe('an app\'s call', () => {
  it('reads and writes its person\'s own tiles, sets Today as the assistant, and writes the note', async () => {
    const put = await call(act(), 'PUT', '/api/data/todo?base=', { items: ['milk'] });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const read = await call(act(), 'GET', '/api/data/todo');
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ data: { items: ['milk'] } });
    // Whoever changed it: an app is no person in a browser, as a run is not.
    expect(read.body.by ?? null).toBeNull();

    const now = await call(act(), 'PUT', '/api/now', { entries: [{ widget: 'todo', reason: 'Shopping today', until: until() }] });
    expect(now.status, JSON.stringify(now.body)).toBe(200);
    expect(now.body.entries).toEqual([expect.objectContaining({ widget: 'todo', by: 'assistant' })]);
    expect((await call(act(), 'GET', '/api/now')).body.entries).toEqual([expect.objectContaining({ widget: 'todo', by: 'assistant' })]);
    expect((await call(act(), 'DELETE', '/api/now/todo')).status).toBe(200);

    const note = await call(act(), 'PUT', '/api/now-note', { text: 'Rain at four', until: until() });
    expect(note.status, JSON.stringify(note.body)).toBe(200);
    expect(note.body.note).toMatchObject({ text: 'Rain at four', by: 'assistant' });
    expect((await call(act(), 'DELETE', '/api/now-note')).status).toBe(200);

    // The two read-only views of the workspace, and a tile another user shares to edit.
    expect((await call(act(), 'GET', '/api/workspace/shares')).body.widgets).toHaveProperty('notes');
    expect((await call(act(), 'GET', '/api/workspace/shared-with-me')).body.widgets).toEqual([expect.objectContaining({ ref: '@bob/shop' })]);
    expect((await call(act(), 'PUT', '/api/shared/bob/shop/data?base=', { list: ['bread'] })).status).toBe(200);
    expect((await call(act(), 'GET', '/api/shared/bob/shop/data')).body).toMatchObject({ data: { list: ['bread'] } });
    // Its own shared tile, while no run is going.
    expect((await call(act(), 'PUT', '/api/data/notes?base=', { text: 'hi' })).status).toBe(200);
  });

  it('makes a routine only as a proposal, marked as an app\'s, and asks for nothing an assistant may not', async () => {
    const made = await call(act(), 'POST', '/api/routines', { title: 'Morning', prompt: 'Look at my calendar.', schedule: { kind: 'daily', times: ['07:00'] } });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const routine = made.body as Routine;
    expect(routine).toMatchObject({ approved: false, proposedRun: APP_PROPOSED });
    expect(APP_PROPOSED).toBe('app');
    // It cannot allow it, nor ask for its result to go out.
    expect((await call(act(), 'POST', '/api/routines', { title: 'B', prompt: 'p', schedule: { kind: 'daily', times: ['08:00'] }, approved: true })).status).toBe(403);
    const tell = await call(act(), 'POST', '/api/routines', { title: 'C', prompt: 'p', schedule: { kind: 'daily', times: ['08:00'] }, wantsTell: ['telegram'] });
    expect(tell.status).toBe(403);
    expect(tell.body.error.code).toBe('tell_needs_builder');
    expect((await call(act(), 'GET', '/api/routines')).body.routines).toEqual([expect.objectContaining({ id: routine.id, approved: false })]);
    // Changing or deleting one is the person's.
    for (const method of ['PATCH', 'DELETE']) {
      const res = await call(act(), method, `/api/routines/${routine.id}`, method === 'PATCH' ? { enabled: false } : undefined);
      expect(res.status, method).toBe(403);
      expect(res.body.error.code).toBe('token_not_allowed');
    }
  });

  it('is refused everything else: shares, secrets, the chat, the person\'s paths, the runner\'s', async () => {
    for (const [method, path] of [
      ['GET', '/api/shares'],
      ['PUT', '/api/shares/todo'],
      ['GET', '/api/secrets'],
      ['GET', '/api/chat'],
      ['POST', '/api/chat/messages'],
      ['GET', '/api/me'],
      ['GET', '/api/board'],
      ['GET', '/api/health'],
      ['POST', '/api/session'],
      ['GET', '/api/workspace/triggers'],
      ['GET', '/api/workspace/secrets'],
      ['GET', '/api/check'],
      ['HEAD', '/api/data/todo'],
      ['GET', '/api/oauth/grants'],
      ['POST', '/api/mcp'],
      // What the person shows of their notes, and what others show them.
      ['POST', '/api/notes/page'],
      ['POST', '/api/notes/show'],
      ['POST', '/api/notes/unshow'],
      ['GET', '/api/notes/shown'],
      ['GET', '/api/shown-notes'],
      ['PUT', '/api/shown-notes/bob'],
      ['GET', '/api/workspace/shown-notes'],
    ] as const) {
      const res = await call(act(), method, path, method === 'GET' || method === 'HEAD' ? undefined : {});
      expect(res.status, `${method} ${path}`).toBe(403);
      if (method !== 'HEAD') expect(res.body.error.code, `${method} ${path}`).toBe('token_not_allowed');
    }
  });

  it('needs the scope the person allowed', async () => {
    const reader = act({ scopes: ['board:read'] });
    expect((await call(reader, 'GET', '/api/data/todo')).status).toBe(200);
    for (const [method, path, body] of [
      ['PUT', '/api/data/todo?base=', { a: 1 }],
      ['PUT', '/api/now', { entries: [] }],
      ['PUT', '/api/now-note', { text: 'x', until: until() }],
      ['POST', '/api/routines', { title: 'A', prompt: 'p', schedule: { kind: 'daily', times: ['07:00'] } }],
    ] as const) {
      const res = await call(reader, method, path, body);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.body.error.code).toBe('insufficient_scope');
    }
    // Writing alone does not read, and messaging the assistant is no scope for the data.
    expect((await call(act({ scopes: ['board:write'] }), 'GET', '/api/now')).body.error.code).toBe('insufficient_scope');
    expect((await call(act({ scopes: ['board:assistant'] }), 'GET', '/api/data/todo')).body.error.code).toBe('insufficient_scope');
    expect((await call(act({ scopes: ['board:write'] }), 'PUT', '/api/data/todo?base=', { a: 1 })).status).toBe(200);
  });

  it('writes nothing once its grant no longer holds, and nothing for a suspended account', async () => {
    let holds = true;
    const a = act({ still: () => holds });
    expect((await call(a, 'GET', '/api/data/todo')).status).toBe(200);
    holds = false;
    const res = await call(a, 'PUT', '/api/data/todo?base=', { a: 1 });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('invalid_token');
    expect(await world.hub.context.store.get(idFor('alice'), 'todo')).toBeNull();

    server().db.prepare('UPDATE users SET suspended_at = ? WHERE id = ?').run(new Date().toISOString(), idFor('alice'));
    expect((await call(act(), 'GET', '/api/data/todo')).status).toBe(401);
  });
});

describe('Rule R, while a run of the account\'s own agents is going', () => {
  beforeEach(async () => {
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
    await world.runner('alice');
  });

  it('a routine\'s run keeps an app from its person\'s shared tile and from a tile others share', async () => {
    const made = await world.api<Routine>('POST', '/api/routines', { as: 'alice', body: { title: 'Morning', prompt: 'Look.', schedule: { kind: 'daily', times: ['07:00'] } } });
    expect(made.status).toBe(201);
    const run = server().chat.startRoutine(await world.records('alice'), { id: made.body.id, title: 'Morning', prompt: 'Look.', quiet: true }, 'claude');
    await waitFor(() => (server().chat.runningRuns(idFor('alice')).some((r) => r.id === run.id) ? true : undefined));
    expect(server().chat.runningRuns(idFor('alice'))).toEqual([{ id: run.id, mode: 'assistant', origin: 'routine', routine: made.body.id }]);

    const shared = await call(act(), 'PUT', '/api/data/notes?base=', { text: 'hi' });
    expect(shared.status).toBe(409);
    expect(shared.body.error.code).toBe('held_by_run');
    for (const method of ['GET', 'PUT']) {
      const res = await call(act(), method, '/api/shared/bob/shop/data?base=', method === 'PUT' ? { list: [] } : undefined);
      expect(res.status, method).toBe(409);
      expect(res.body.error.code).toBe('held_by_run');
    }
    // What a routine's run may do itself stays open: an own tile nobody else sees, Today, the note.
    expect((await call(act(), 'PUT', '/api/data/todo?base=', { a: 1 })).status).toBe(200);
    expect((await call(act(), 'GET', '/api/data/notes')).status).toBe(200);
    expect((await call(act(), 'PUT', '/api/now-note', { text: 'x', until: until() })).status).toBe(200);
  });

  it('a builder\'s run keeps an app from the note and from a tile others share', async () => {
    const sent = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Build a clock', conversation: 'builder' } });
    expect(sent.status).toBe(202);
    await waitFor(() => (server().chat.runningRuns(idFor('alice')).length > 0 ? true : undefined));
    expect(server().chat.runningRuns(idFor('alice'))).toEqual([expect.objectContaining({ mode: 'builder', origin: 'chat', routine: null })]);
    for (const method of ['PUT', 'DELETE']) {
      const res = await call(act(), method, '/api/now-note', method === 'PUT' ? { text: 'x', until: until() } : undefined);
      expect(res.status, method).toBe(409);
      expect(res.body.error.code).toBe('held_by_run');
    }
    expect((await call(act(), 'GET', '/api/shared/bob/shop/data')).status).toBe(409);
    // A builder may write its person's shared tiles, so an app may too.
    expect((await call(act(), 'PUT', '/api/data/notes?base=', { text: 'hi' })).status).toBe(200);
    expect((await call(act(), 'PUT', '/api/now', { entries: [] })).status).toBe(200);
  });

  it('a "Check" holds as a builder\'s run and an assistant\'s at once: the note and a tile others share', async () => {
    const started = server().checks.start(await world.records('alice'), 'claude');
    expect(started.ok).toBe(true);
    expect(server().checks.going(idFor('alice'))).not.toBeNull();
    expect(server().chat.runningRuns(idFor('alice'))).toEqual([]);
    for (const [method, path, body] of [
      ['PUT', '/api/now-note', { text: 'x', until: until() }],
      ['DELETE', '/api/now-note', undefined],
      ['GET', '/api/shared/bob/shop/data', undefined],
      ['PUT', '/api/shared/bob/shop/data?base=', { list: [] }],
    ] as const) {
      const res = await call(act(), method, path, body);
      expect(res.status, `${method} ${path}`).toBe(409);
      expect(res.body.error.code).toBe('held_by_run');
    }
    expect((await call(act(), 'PUT', '/api/data/notes?base=', { text: 'hi' })).status).toBe(200);
    expect((await call(act(), 'PUT', '/api/now', { entries: [] })).status).toBe(200);
  });
});

describe('Rule R, while a run of a page account the person manages is going', () => {
  /** A routine's run of Alice's page account `club` that is running, as a hub that starts finds it. */
  const clubRun = async (id: string) => {
    await keptIn(world).keep(idFor('club'), aRun(id, { origin: 'routine', routine: { id: 'rt_club', title: 'Club' }, status: 'running', endedAt: null }));
    await server().chat.load();
  };
  const ended = async (id: string) => expect(await server().chat.cancel(idFor('club'), id)).toMatchObject({ ok: true, run: { status: 'cancelled' } });

  beforeEach(() => {
    expect(server().accounts.createPageAccount('club', 'Club Example', idFor('alice'), 5).ok).toBe(true);
  });

  it('holds every call of her apps, reading ones and her own unshared tile too, for a run and for a "Check"', async () => {
    const calls = [
      ['GET', '/api/data/todo', undefined],
      ['PUT', '/api/data/todo?base=', { a: 1 }],
      ['PUT', '/api/data/notes?base=', { text: 'hi' }],
      ['GET', '/api/shared/bob/shop/data', undefined],
      ['GET', '/api/workspace/shares', undefined],
      ['GET', '/api/now', undefined],
      ['PUT', '/api/now', { entries: [] }],
      ['PUT', '/api/now-note', { text: 'x', until: until() }],
      ['GET', '/api/routines', undefined],
    ] as const;
    const held = async (what: string) => {
      expect(server().chat.runningRuns(idFor('alice'))).toEqual([]);
      for (const [method, path, body] of calls) {
        const res = await call(act(), method, path, body);
        expect(res.status, `${what}: ${method} ${path}`).toBe(409);
        expect(res.body.error.code).toBe('held_by_run');
        expect(res.body.error.message).toContain('page account you manage');
      }
      expect(await world.hub.context.store.get(idFor('alice'), 'todo')).toBeNull();
    };
    await clubRun('run_clubRoutine01');
    expect(server().chat.runningRuns(idFor('club'))).toHaveLength(1);
    await held('a run');
    // Bob manages no page account: his app is not held by Alice's.
    expect((await call(act({ user: idFor('bob') }), 'GET', '/api/shared/alice/notes/data')).status).toBe(200);
    await ended('run_clubRoutine01');
    expect((await call(act(), 'GET', '/api/data/todo')).status).toBe(200);
    await world.runner('club');
    expect(server().checks.start(await world.records('club'), 'claude').ok).toBe(true);
    await held('a "Check"');
  });

  it('holds nothing once the run has ended, nor for a page account she no longer manages', async () => {
    await clubRun('run_clubRoutine01');
    await ended('run_clubRoutine01');
    expect((await call(act(), 'PUT', '/api/data/notes?base=', { text: 'hi' })).status).toBe(200);
    await clubRun('run_clubRoutine02');
    expect((await call(act(), 'GET', '/api/data/todo')).status).toBe(409);
    server().db.prepare(`DELETE FROM page_managers WHERE account_id = '${idFor('club')}'`).run();
    expect((await call(act(), 'GET', '/api/data/todo')).status).toBe(200);
  });
});

describe('an app\'s tokens', () => {
  it('work at /api/mcp alone: an access or refresh token on any other path is refused', async () => {
    // With MCP on: a hub with MCP unset does not know them (mcp-off.test.ts).
    await world.close();
    world = await createMcpWorld();
    world.addUser('alice');
    for (const token of [`bma_${'a'.repeat(43)}`, `bmr_${'b'.repeat(43)}`, 'bma_short']) {
      for (const [method, path] of [
        ['GET', '/api/data/todo'],
        ['PUT', '/api/now'],
        ['GET', '/api/me'],
        ['GET', '/api/workspace/shares'],
      ] as const) {
        const res = await world.api(method, path, { headers: { authorization: `Bearer ${token}` }, ...(method === 'PUT' ? { body: { entries: [] } } : {}) });
        expect(res.status, `${token} ${method} ${path}`).toBe(403);
        expect(res.body.error.code).toBe('token_not_allowed');
      }
    }
  });

  it('and no token of the board works at the paths of apps: a workspace token, a run token, a connector\'s', async () => {
    // With MCP on, so that the endpoints are there and would judge the token themselves.
    await world.close();
    world = await createMcpWorld({ triggerTimeoutMs: 400 });
    world.addUser('alice');
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
    const runner = await world.runner('alice');
    expect((await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'hello' } })).status).toBe(202);
    const trigger = await waitFor(() => runner.events.find((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run')?.data as { runToken: string } | undefined);
    const connector = server().connectors.create(idFor('alice'), 'home');
    if (typeof connector === 'string') throw new Error(`no connector: ${connector}`);
    const tokens = { workspace: world.tokenFor('alice'), run: trigger.runToken, connector: connector.token };
    expect(tokens.run).toMatch(/^br_/);
    expect(tokens.connector).toMatch(/^bc_/);
    for (const [kind, token] of Object.entries(tokens)) {
      for (const path of ['/api/mcp', '/api/oauth/token', '/api/oauth/register', '/api/oauth/revoke']) {
        const res = await world.api('POST', path, { headers: { authorization: `Bearer ${token}` }, body: {} });
        expect(res.status, `${kind} ${path}`).toBe(403);
        expect(res.body.error.code, `${kind} ${path}`).toBe('token_not_allowed');
      }
    }
  });
});
