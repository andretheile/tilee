// Who runs as whom, the hub's part: every run gets a run token, builder runs too, so that no command
// in a workspace needs the workspace token. A builder's token may write the data of the user's own
// widgets, shared ones included, ask for a refresh, read the names of secrets and use the widget
// library; never a widget another user shares, and never what only the runner does. And at most one builder run and one
// assistant-or-routine run go at a time per user; a second one of a kind waits in its queue.
//
// The refusals come first.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runTokenMay } from '../src/auth.ts';
import { hashSecret } from '../src/secrets.ts';
import type { ChatResponse, PostMessageResponse, Routine } from '../src/shared/types.ts';
import { boardFiles, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { createWorld, REPORT, type World } from './world.ts';

let world: World;
let runner: EventStream;

async function setUp(options: Parameters<typeof createWorld>[0] = {}): Promise<void> {
  world = await createWorld({ triggerTimeoutMs: 60_000, routineTickMs: 0, ...options });
  for (const handle of ['alice', 'bob']) {
    world.addUser(handle);
    expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } })).status).toBe(200);
    for (const kind of ['published', 'draft']) {
      expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files: boardFiles() } })).status).toBe(200);
    }
  }
  runner = await world.runner('alice');
}

beforeEach(() => setUp());
afterEach(() => world.close());
afterAll(removeTempDirs);

type Trigger = Record<string, any>;

const send = (text: string, conversation: 'assistant' | 'builder', as = 'alice') =>
  world.api<PostMessageResponse>('POST', '/api/chat/messages', { as, body: { text, conversation } });
const chat = async (conversation: 'assistant' | 'builder', as = 'alice') =>
  (await world.api<ChatResponse>('GET', `/api/chat?conversation=${conversation}`, { as })).body;
const runTriggers = (stream: EventStream) =>
  stream.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === 'agent-run').map((e) => e.data as Trigger);
const triggerOf = (stream: EventStream, run: string) => waitFor(() => runTriggers(stream).find((t) => t.run === run));
const end = (run: string, token = 'alice') =>
  world.api('POST', `/api/workspace/runs/${run}/events`, { token, body: { events: [{ type: 'end', ok: true, text: 'Done.', error: null, commit: null }] } });
const withRun = <T = any>(token: string, method: string, path: string, body?: unknown) =>
  world.api<T>(method, path, { headers: { authorization: `Bearer ${token}` }, body });
const share = (widget: string, instance: false | 'view' | 'edit', as = 'alice') => world.api('PUT', `/api/shares/${widget}`, { as, body: { lists: [], instance } });

/** A run of the conversation that is running, its trigger and its token. */
async function running(conversation: 'assistant' | 'builder', as = 'alice', stream = runner): Promise<{ run: string; token: string; trigger: Trigger }> {
  const sent = await send(conversation === 'builder' ? 'Add a weather widget' : 'What is on today?', conversation, as);
  expect(sent.status).toBe(202);
  const trigger = await triggerOf(stream, sent.body.run.id);
  return { run: trigger.run, token: trigger.runToken, trigger };
}

describe("what a builder's run token may not do (refusals first)", () => {
  it('none of the runner’s own paths: snapshots, history, reports, triggers, sign-in steps, run events, agent access', async () => {
    const { run, token } = await running('builder');
    const refused: [string, string, unknown?][] = [
      ['PUT', '/api/workspace/snapshot/draft', { commit: 'abc1234', files: {} }],
      ['PUT', '/api/workspace/snapshot/published', { commit: 'abc1234', files: {} }],
      ['PUT', '/api/workspace/history', { head: 'abc1234', commits: [] }],
      ['PUT', '/api/workspace/refresh-status', { widgets: {} }],
      ['PUT', '/api/workspace/agents', REPORT],
      ['GET', '/api/workspace/agent-access'],
      ['GET', '/api/workspace/triggers'],
      ['HEAD', '/api/workspace/triggers'],
      ['POST', `/api/workspace/triggers/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}/result`, { ok: true }],
      ['POST', '/api/workspace/logins/lg_abcdefghijklmnop/steps', { step: 'done', ok: true }],
      ['POST', '/api/workspace/connects/cn_abcdefghijklmnop/steps', { step: 'done', ok: true }],
      ['POST', `/api/workspace/runs/${run}/events`, { events: [{ type: 'end', ok: true, text: 'I ended myself' }] }],
      // The runner's report of the secrets; reading their names is the builder's (below).
      ['PUT', '/api/workspace/secrets', { secrets: [], publicKey: null }],
      // Suggestions go from the assistant to the builder, not from the builder.
      ['POST', `/api/workspace/runs/${run}/suggestion`, { request: 'Build it yourself' }],
    ];
    for (const [method, path, body] of refused) {
      const res = await withRun(token, method, path, body);
      expect(res.status, `${method} ${path}`).toBe(403);
      if (method !== 'HEAD') expect(res.body, `${method} ${path}`).toMatchObject({ error: { code: 'token_not_allowed' } });
    }
    // Nothing reached the hub: the run is still going, and no trigger stream was opened with it.
    expect((await chat('builder')).run?.id).toBe(run);
    expect(world.hub.context.server!.triggers.isOnline('alice')).toBe(true);
    runner.close();
    await waitFor(() => (world.hub.context.server!.triggers.isOnline('alice') ? undefined : true));
    expect((await withRun(token, 'GET', '/api/workspace/triggers')).status).toBe(403);
    expect(world.hub.context.server!.triggers.isOnline('alice')).toBe(false);
  });

  it('nothing a session does: chat, account, agents, sharing, layout, history, running a routine, secrets values', async () => {
    const { run, token } = await running('builder');
    const routine = (await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'R', prompt: 'P', schedule: { kind: 'every', minutes: 60 } } })).body;
    const refused: [string, string, unknown?][] = [
      ['GET', '/api/board'],
      ['GET', '/api/events'],
      ['GET', '/api/chat'],
      ['POST', '/api/chat/messages', { text: 'hi', conversation: 'builder' }],
      ['POST', `/api/chat/runs/${run}/cancel`],
      ['POST', '/api/chat/new', { conversation: 'builder' }],
      ['GET', '/api/me'],
      ['PUT', '/api/me', { timezone: 'UTC' }],
      ['GET', '/api/agents'],
      ['PUT', '/api/agents/active', { agent: 'codex' }],
      ['PUT', '/api/agents/models', { agent: 'claude', builder: { model: 'haiku', effort: null } }],
      ['PUT', '/api/agents/claude/access', { staySignedIn: 1 }],
      ['POST', '/api/agents/claude/pause', { hours: null }],
      ['POST', '/api/agents/claude/resume', {}],
      ['POST', '/api/agents/claude/login', {}],
      ['POST', '/api/agents/claude/logout'],
      ['GET', '/api/history'],
      ['POST', '/api/history/restore', { sha: 'abc1234' }],
      ['PUT', '/api/shares/notes', { lists: [], instance: 'view' }],
      ['POST', '/api/shares/notes/public-link'],
      ['GET', '/api/shares'],
      ['GET', '/api/lists'],
      ['POST', '/api/lists', { name: 'Family' }],
      ['GET', '/api/shared'],
      ['PUT', '/api/layout', { pinned: [] }],
      ['PUT', '/api/theme', { version: 1, mode: 'light' }],
      ['DELETE', '/api/assets/background'],
      ['PUT', '/api/me/page', { pinned: [] }],
      ['POST', `/api/routines/${routine.id}/run`],
      ['DELETE', '/api/session'],
      ['POST', '/api/session/act-as', { handle: 'bob' }],
      ['POST', '/api/widget-errors', { widget: 'todo', message: 'x' }],
      // Paths only a session may use.
      ['GET', '/api/secrets'],
      ['PUT', '/api/secrets/WEATHER_API_KEY', { ephemeralKey: {}, iv: '', ciphertext: '' }],
      ['POST', '/api/widgets/todo/push-address'],
      ['POST', '/api/widgets/todo/connect'],
      ['POST', '/api/library', { widget: 'todo', consent: '1' }],
      ['POST', '/api/library/lb_abc/take', { as: null, place: true }],
      ['DELETE', '/api/library/lb_abc'],
    ];
    for (const [method, path, body] of refused) {
      const res = await withRun(token, method, path, body);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.body, `${method} ${path}`).toMatchObject({ error: { code: 'token_not_allowed' } });
    }
    expect((await chat('builder')).run).toMatchObject({ id: run, status: 'running' });
    expect((await world.api('GET', '/api/routines', { as: 'alice' })).body.runsToday).toBe(0);
  });

  it('cannot allow a routine, give it writes, or switch on one that waits; what it makes or changes is a proposal', async () => {
    const { run, token } = await running('builder');
    const made = await withRun<Routine>(token, 'POST', '/api/routines', { title: 'Weather', prompt: 'Put the weather into Now.', schedule: { kind: 'daily', times: ['07:00'] } });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ approved: false, proposedRun: run, writes: [], nextRun: null });
    for (const body of [{ approved: true }, { writes: ['notes'] }, { enabled: true }]) {
      const res = await withRun(token, 'PATCH', `/api/routines/${made.body.id}`, body);
      expect(res.status, JSON.stringify(body)).toBe(403);
    }
    expect((await withRun(token, 'POST', '/api/routines', { title: 'X', prompt: 'P', schedule: { kind: 'every', minutes: 60 }, approved: true })).body).toMatchObject({
      error: { code: 'approval_needs_user' },
    });
    expect((await withRun(token, 'POST', '/api/routines', { title: 'X', prompt: 'P', schedule: { kind: 'every', minutes: 60 }, writes: ['notes'] })).body).toMatchObject({
      error: { code: 'writes_need_user' },
    });
    // A routine the user allowed, rewritten by the builder's token, waits for the user again.
    const own = (await world.api<Routine>('POST', '/api/routines', { as: 'alice', body: { title: 'Notes', prompt: 'Tidy my notes.', schedule: { kind: 'every', minutes: 60 } } })).body;
    expect((await world.api<Routine>('PATCH', `/api/routines/${own.id}`, { as: 'alice', body: { writes: ['notes'] } })).body.writes).toEqual(['notes']);
    const rewritten = await withRun<Routine>(token, 'PATCH', `/api/routines/${own.id}`, { prompt: 'Something else.' });
    expect(rewritten.body).toMatchObject({ approved: false, writes: [], proposedRun: run });
    // It may always switch one off, or delete it.
    expect((await withRun<Routine>(token, 'PATCH', `/api/routines/${own.id}`, { enabled: false })).body).toMatchObject({ enabled: false });
    expect((await withRun(token, 'DELETE', `/api/routines/${made.body.id}`)).status).toBe(200);
  });

  it('stops working when its run ends, however it ends', async () => {
    // The run's end, from the runner.
    const one = await running('builder');
    expect((await withRun(one.token, 'GET', '/api/check')).status).toBe(200);
    await end(one.run);
    const after = await withRun(one.token, 'PUT', '/api/data/notes', { text: 'too late' });
    expect(after).toMatchObject({ status: 401, body: { error: { code: 'invalid_token' } } });
    // Stopped by the user, which the runner then reports.
    const two = await running('builder');
    await world.api('POST', `/api/chat/runs/${two.run}/cancel`, { as: 'alice' });
    expect((await withRun(two.token, 'GET', '/api/now')).status).toBe(200);
    await world.api('POST', `/api/workspace/runs/${two.run}/events`, {
      token: 'alice',
      body: { events: [{ type: 'end', ok: false, text: '', error: { kind: 'cancelled', message: 'Stopped.' } }] },
    });
    expect((await withRun(two.token, 'GET', '/api/now')).status).toBe(401);
    // Stopped while the workspace is away, which the hub does at once.
    const three = await running('builder');
    runner.close();
    await waitFor(() => (world.hub.context.server!.triggers.isOnline('alice') ? undefined : true));
    expect((await withRun(three.token, 'GET', '/api/now')).status).toBe(200);
    expect((await world.api('POST', `/api/chat/runs/${three.run}/cancel`, { as: 'alice' })).body).toMatchObject({ run: { status: 'cancelled' } });
    expect((await withRun(three.token, 'GET', '/api/now')).status).toBe(401);
    expect(world.hub.context.server!.db.prepare('SELECT COUNT(*) AS n FROM run_tokens').get()).toEqual({ n: 0 });
  });

  it('stops working when the hub gives its run up', async () => {
    await world.close();
    await setUp({ runStaleMs: 20, runSweepMs: 60_000 });
    const { run, token } = await running('builder');
    expect((await withRun(token, 'GET', '/api/check')).status).toBe(200);
    await new Promise((r) => setTimeout(r, 40));
    world.hub.context.server!.chat.sweep();
    expect((await chat('builder')).messages.at(-1)).toMatchObject({ run, notice: 'failed' });
    expect((await withRun(token, 'GET', '/api/check')).status).toBe(401);
  });

  it('acts for its own user only: never another user’s widget, run or routine, also one shared with it to edit', async () => {
    const alice = await running('builder');
    const bobRunner = await world.runner('bob');
    const bob = await running('builder', 'bob', bobRunner);
    expect((await world.api('PUT', '/api/data/notes', { token: 'bob', body: { mine: 'bob' } })).status).toBe(200);
    // Bob lets everyone on the server edit his notes; Alice may, her builder's run never.
    expect((await share('notes', 'edit', 'bob')).status).toBe(200);
    expect((await world.api('PUT', '/api/shared/bob/notes/data', { as: 'alice', body: { by: 'alice in her browser' } })).status).toBe(200);
    for (const method of ['PUT', 'GET']) {
      const res = await withRun(alice.token, method, '/api/shared/bob/notes/data', method === 'PUT' ? { planted: true } : undefined);
      expect(res, method).toMatchObject({ status: 403, body: { error: { code: 'token_not_allowed' } } });
    }
    // With Bob's cookie next to it, the token alone decides, and it is Alice's.
    const both = await world.api('PUT', '/api/data/notes', { as: 'bob', headers: { authorization: `Bearer ${alice.token}` }, body: { alice: true } });
    expect(both.status).toBe(200);
    expect((await world.api('GET', '/api/data/notes', { token: 'bob' })).body.data).toEqual({ by: 'alice in her browser' });
    expect((await world.api('GET', '/api/data/notes', { token: 'alice' })).body.data).toEqual({ alice: true });
    // Bob's run and routines do not exist for it.
    expect((await withRun(alice.token, 'POST', `/api/workspace/runs/${bob.run}/events`, { events: [] })).status).toBe(403);
    const bobs = (await world.api<Routine>('POST', '/api/routines', { as: 'bob', body: { title: 'Bob', prompt: 'P', schedule: { kind: 'every', minutes: 60 } } })).body;
    expect((await withRun(alice.token, 'GET', '/api/routines')).body.routines).toEqual([]);
    expect((await withRun(alice.token, 'PATCH', `/api/routines/${bobs.id}`, { enabled: false })).status).toBe(404);
    expect((await withRun(alice.token, 'DELETE', `/api/routines/${bobs.id}`)).status).toBe(404);
    expect((await world.api<{ routines: Routine[] }>('GET', '/api/routines', { as: 'bob' })).body.routines[0]).toMatchObject({ enabled: true });
    // A refresh asked with Alice's token goes to Alice's runner only.
    expect((await withRun(alice.token, 'POST', '/api/workspace/refresh/todo')).status).toBe(202);
    await new Promise((r) => setTimeout(r, 30));
    expect(bobRunner.events.filter((e) => (e.data as Trigger).type === 'refresh')).toEqual([]);
    expect(runner.events.filter((e) => (e.data as Trigger).type === 'refresh')).toHaveLength(1);
    // Bob's token is Bob's.
    expect((await withRun(bob.token, 'GET', '/api/data/notes')).body.data).toEqual({ by: 'alice in her browser' });
  });
});

describe("what a builder's run token may do", () => {
  it('every run gets one, in the trigger’s runToken; stored hashed, one per run', async () => {
    const builder = await running('builder');
    const assistant = await running('assistant');
    expect(builder.trigger).toMatchObject({ mode: 'builder', origin: 'chat', runToken: expect.stringMatching(/^br_[A-Za-z0-9_-]{43}$/) });
    expect(assistant.trigger).toMatchObject({ mode: 'assistant', runToken: expect.stringMatching(/^br_[A-Za-z0-9_-]{43}$/) });
    expect(builder.token).not.toBe(assistant.token);
    const db = world.hub.context.server!.db;
    const stored = db.prepare('SELECT hash, user_id, run_id FROM run_tokens ORDER BY run_id').all();
    expect(stored).toEqual(
      [
        { hash: hashSecret(builder.token), user_id: 'alice', run_id: builder.run },
        { hash: hashSecret(assistant.token), user_id: 'alice', run_id: assistant.run },
      ].sort((a, b) => (a.run_id < b.run_id ? -1 : 1)),
    );
    expect(JSON.stringify(db.prepare('SELECT * FROM chat_runs').all())).not.toContain(builder.token.slice(3));
    // The next builder run gets a new one.
    await end(builder.run);
    const next = await running('builder');
    expect(next.token).not.toBe(builder.token);
  });

  it('what an assistant’s may: read what the workspace reads, data, the Now zone (as the builder) and routines', async () => {
    const { token } = await running('builder');
    expect((await world.api('PUT', '/api/data/notes', { token: 'alice', body: { text: 'hello' } })).status).toBe(200);
    expect(await withRun(token, 'GET', '/api/data/notes')).toMatchObject({ status: 200, body: { data: { text: 'hello' } } });
    expect((await withRun(token, 'PUT', '/api/data/notes', { text: 'from the builder' })).body).toMatchObject({ by: null });
    expect((await withRun(token, 'GET', '/api/check')).status).toBe(200);
    expect((await withRun(token, 'GET', '/api/workspace/shares')).status).toBe(200);
    expect((await withRun(token, 'GET', '/api/workspace/shared-with-me')).status).toBe(200);
    const until = new Date(Date.now() + 3600_000).toISOString();
    expect((await withRun(token, 'PUT', '/api/now', { entries: [{ widget: 'todo', reason: 'Due today', until }] })).status).toBe(200);
    expect((await withRun(token, 'GET', '/api/now')).body.entries).toMatchObject([{ widget: 'todo', by: 'builder' }]);
    expect((await withRun(token, 'DELETE', '/api/now/todo')).status).toBe(200);
    expect((await withRun(token, 'GET', '/api/routines')).status).toBe(200);
  });

  it('writes the data of the user’s own shared widgets, as an assistant’s in a chat does', async () => {
    const builder = await running('builder');
    const assistant = await running('assistant');
    expect((await share('notes', 'view')).status).toBe(200);
    expect((await world.api('POST', '/api/shares/todo/public-link', { as: 'alice' })).status).toBe(201);
    const viewer = await world.shell('bob');
    for (const widget of ['notes', 'todo']) {
      expect((await withRun(assistant.token, 'PUT', `/api/data/${widget}`, { text: 'from the assistant' })).status, widget).toBe(200);
      expect((await withRun(builder.token, 'PUT', `/api/data/${widget}`, { text: 'from the builder' })).status, widget).toBe(200);
    }
    // Those it is shared with see it live.
    await viewer.waitFor((e) => e.event === 'shared-data' && JSON.stringify(e.data).includes('from the builder'));
    expect((await world.api('GET', '/api/shared/alice/notes/data', { as: 'bob' })).body.data).toEqual({ text: 'from the builder' });
    // Also one that others may edit, with the check against what changed meanwhile.
    expect((await share('notes', 'edit')).status).toBe(200);
    const stale = await world.api('PUT', '/api/data/notes?base=2000-01-01T00:00:00.000Z', { headers: { authorization: `Bearer ${builder.token}` }, body: { text: 'stale' } });
    expect(stale).toMatchObject({ status: 409, body: { error: { code: 'changed' } } });
    expect((await withRun(assistant.token, 'PUT', '/api/data/notes', { text: 'x' })).status).toBe(200);
  });

  it('asks for a refresh and reads the names of secrets; an assistant’s token does neither', async () => {
    const builder = await running('builder');
    const assistant = await running('assistant');
    const refresh = await withRun(builder.token, 'POST', '/api/workspace/refresh/todo');
    expect(refresh.status).toBe(202);
    expect(await runner.waitFor((e) => e.event === 'trigger' && (e.data as Trigger).type === 'refresh')).toMatchObject({ data: { widget: 'todo' } });
    expect((await withRun(builder.token, 'POST', '/api/workspace/refresh/notes')).body).toMatchObject({ error: { code: 'no_refresh_script' } });
    expect((await withRun(assistant.token, 'POST', '/api/workspace/refresh/todo')).body).toMatchObject({ error: { code: 'token_not_allowed' } });
    // Names only; this workspace has not reported any, and the account has no connector.
    expect((await withRun(builder.token, 'GET', '/api/workspace/secrets')).body).toEqual({ available: false, secrets: [], wanted: [], connectors: [] });
    expect((await withRun(assistant.token, 'GET', '/api/workspace/secrets')).body).toMatchObject({ error: { code: 'token_not_allowed' } });
  });
});

describe('the list, in one place', () => {
  // Every method and path a run token may use; anything else is refused.
  const BOTH: [string, string][] = [
    ['GET', '/api/data/notes'],
    ['HEAD', '/api/data/notes'],
    ['PUT', '/api/data/notes'],
    ['GET', '/api/check'],
    ['GET', '/api/workspace/shares'],
    ['GET', '/api/workspace/shared-with-me'],
    ['GET', '/api/now'],
    ['PUT', '/api/now'],
    ['DELETE', '/api/now/todo'],
    ['DELETE', '/api/now/@bob/shopping'],
    ['GET', '/api/routines'],
    ['POST', '/api/routines'],
    ['PATCH', '/api/routines/r_abc'],
    ['DELETE', '/api/routines/r_abc'],
  ];
  const ASSISTANT_ONLY: [string, string][] = [['POST', '/api/workspace/runs/run_abcdefgh/suggestion']];
  // A widget another user shares: an assistant's run in a chat only, never a routine's.
  const CHAT_ONLY: [string, string][] = [
    ['GET', '/api/shared/bob/notes/data'],
    ['HEAD', '/api/shared/bob/notes/data'],
    ['PUT', '/api/shared/bob/notes/data'],
  ];
  const BUILDER_ONLY: [string, string][] = [
    ['POST', '/api/workspace/refresh/todo'],
    ['GET', '/api/workspace/secrets'],
    // The widget library's reading paths.
    ['GET', '/api/library'],
    ['GET', '/api/library/lb_abc'],
  ];
  const NEITHER: [string, string][] = [
    ['POST', '/api/data/notes'],
    ['DELETE', '/api/data/notes'],
    ['PUT', '/api/data/notes/extra'],
    ['POST', '/api/check'],
    ['PUT', '/api/workspace/shares'],
    ['POST', '/api/now'],
    ['GET', '/api/now/todo'],
    ['PUT', '/api/routines'],
    ['GET', '/api/routines/r_abc'],
    ['POST', '/api/routines/r_abc/run'],
    ['GET', '/api/workspace/runs/run_abcdefgh/suggestion'],
    ['GET', '/api/workspace/refresh/todo'],
    ['POST', '/api/workspace/refresh/todo/extra'],
    ['PUT', '/api/workspace/secrets'],
    ['POST', '/api/library'],
    ['POST', '/api/library/lb_abc/take'],
    ['GET', '/api/workspace/triggers'],
    ['GET', '/api/workspace/agent-access'],
    ['PUT', '/api/workspace/snapshot/draft'],
    ['POST', '/api/workspace/runs/run_abcdefgh/events'],
    ['GET', '/api/board'],
    ['POST', '/api/shared/bob/notes/data'],
    ['PATCH', '/api/shared/bob/notes/data'],
    ['DELETE', '/api/shared/bob/notes/data'],
    ['GET', '/api/shared'],
    ['GET', '/api/shared/bob/notes'],
    ['PUT', '/api/shared/bob/notes'],
    ['GET', '/api/shared/bob/notes/data/extra'],
    ['GET', '/api/shared/bob/notes/queries/q'],
  ];

  it('is exactly this', () => {
    // A routine's run may what an assistant's may, but for the widgets others share.
    for (const [method, path] of BOTH) {
      expect(runTokenMay('assistant', method, path), `assistant ${method} ${path}`).toBe(true);
      expect(runTokenMay('routine', method, path), `routine ${method} ${path}`).toBe(true);
      expect(runTokenMay('builder', method, path), `builder ${method} ${path}`).toBe(true);
    }
    for (const [method, path] of ASSISTANT_ONLY) {
      expect(runTokenMay('assistant', method, path), `assistant ${method} ${path}`).toBe(true);
      expect(runTokenMay('routine', method, path), `routine ${method} ${path}`).toBe(true);
      expect(runTokenMay('builder', method, path), `builder ${method} ${path}`).toBe(false);
    }
    for (const [method, path] of CHAT_ONLY) {
      expect(runTokenMay('assistant', method, path), `assistant ${method} ${path}`).toBe(true);
      expect(runTokenMay('routine', method, path), `routine ${method} ${path}`).toBe(false);
      expect(runTokenMay('builder', method, path), `builder ${method} ${path}`).toBe(false);
    }
    for (const [method, path] of BUILDER_ONLY) {
      expect(runTokenMay('assistant', method, path), `assistant ${method} ${path}`).toBe(false);
      expect(runTokenMay('routine', method, path), `routine ${method} ${path}`).toBe(false);
      expect(runTokenMay('builder', method, path), `builder ${method} ${path}`).toBe(true);
    }
    for (const [method, path] of NEITHER) {
      expect(runTokenMay('assistant', method, path), `assistant ${method} ${path}`).toBe(false);
      expect(runTokenMay('routine', method, path), `routine ${method} ${path}`).toBe(false);
      expect(runTokenMay('builder', method, path), `builder ${method} ${path}`).toBe(false);
    }
  });

  it('the library: a builder reads it, and never offers, takes or withdraws', async () => {
    const { token } = await running('builder');
    const list = await withRun(token, 'GET', '/api/library');
    expect(list.status).toBe(200);
    expect(list.body.entries.length).toBeGreaterThanOrEqual(12);
    for (const [method, path] of [['POST', '/api/library'], ['DELETE', '/api/library/st_todo'], ['POST', '/api/library/st_todo/take'], ['GET', '/api/library/prepared/todo'], ['GET', '/api/gallery/ideas']] as const) {
      expect((await withRun(token, method, path)).body, `${method} ${path}`).toMatchObject({ error: { code: 'token_not_allowed' } });
    }
  });
});

describe('one builder run and one assistant-or-routine run at a time', () => {
  const runningNow = () =>
    world.hub.context.server!.db.prepare("SELECT conversation, origin FROM chat_runs WHERE user_id = 'alice' AND status = 'running' ORDER BY conversation").all();
  const liveTokens = () => (world.hub.context.server!.db.prepare("SELECT COUNT(*) AS n FROM run_tokens WHERE user_id = 'alice'").get() as { n: number }).n;

  it('a second builder run waits for the first, with a token of its own once it starts', async () => {
    const first = await running('builder');
    const second = await send('And a clock', 'builder');
    expect(second.body.run.status).toBe('queued');
    expect(runTriggers(runner).map((t) => t.run)).toEqual([first.run]);
    await end(first.run);
    const trigger = await triggerOf(runner, second.body.run.id);
    expect(trigger.runToken).not.toBe(first.token);
    expect(liveTokens()).toBe(1);
  });

  it('a routine run waits behind an assistant chat run, a chat run behind a routine run, and the builder goes alongside', async () => {
    const own = (await world.api<Routine>('POST', '/api/routines', { as: 'alice', body: { title: 'Morning', prompt: 'Look at my calendar.', schedule: { kind: 'daily', times: ['07:00'] } } })).body;
    const builder = await running('builder');
    const asked = await running('assistant');
    // The routine waits behind the chat's run.
    const routineRun = await world.api<{ run: { id: string; status: string } }>('POST', `/api/routines/${own.id}/run`, { as: 'alice' });
    expect(routineRun.body.run.status).toBe('queued');
    expect(runningNow()).toEqual([
      { conversation: 'assistant', origin: 'chat' },
      { conversation: 'builder', origin: 'chat' },
    ]);
    await end(asked.run);
    const routine = await triggerOf(runner, routineRun.body.run.id);
    expect(routine).toMatchObject({ mode: 'assistant', origin: 'routine', runToken: expect.stringMatching(/^br_/) });
    // A chat message waits behind the routine's run; it is not refused.
    const waiting = await send('Anything new?', 'assistant');
    expect(waiting.status).toBe(202);
    expect(waiting.body.run.status).toBe('queued');
    // In the routines' conversation, beside the board's: one queue of the assistant's runs for both.
    expect(runningNow()).toEqual([
      { conversation: 'builder', origin: 'chat' },
      { conversation: 'routines', origin: 'routine' },
    ]);
    expect(liveTokens()).toBe(2);
    await end(routine.run);
    await triggerOf(runner, waiting.body.run.id);
    expect(runningNow()).toEqual([
      { conversation: 'assistant', origin: 'chat' },
      { conversation: 'builder', origin: 'chat' },
    ]);
    // The builder's run went on through all of it, with its one token.
    expect((await withRun(builder.token, 'GET', '/api/check')).status).toBe(200);
    expect(runTriggers(runner).filter((t) => t.mode === 'builder')).toHaveLength(1);
  });
});
