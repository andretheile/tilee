// Server mode with listeners: the runner's trigger stream, trigger results and their timeout,
// history and restore, refresh status and the refresh request.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import { TOKEN_CHECK_MS, type Hub } from '../src/hub.ts';
import { createHub } from './test-hub.ts';
import type { BoardResponse, HistoryResponse, RefreshStatus } from '../src/shared/types.ts';
import { boardFiles, cookiesFrom, createInvite, freePort, idFor, openEvents, removeTempDirs, serverConfig, tempDir, waitFor, type EventStream } from './helpers.ts';

let hub: Hub;
let base: string;
let cookie: string;
let token: string;
const streams: EventStream[] = [];

const TIMEOUT_MS = 400;

beforeEach(async () => {
  const config = serverConfig(await tempDir('hub-runner-'), { port: await freePort(), widgetPort: await freePort() });
  hub = createHub(config, { triggerTimeoutMs: TIMEOUT_MS, tokenCheckMs: 50 });
  await hub.start();
  base = config.publicOrigin;
  cookie = await signUp('alice');
  token = hub.context.server!.accounts.createWorkspaceToken(idFor('alice'));
});
afterEach(async () => {
  for (const s of streams.splice(0)) s.close();
  await hub.close();
});
afterAll(removeTempDirs);

function call(path: string, init: { method?: string; body?: unknown; cookie?: string; token?: string } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json', origin: base };
  if (init.cookie) headers.cookie = init.cookie;
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  return fetch(`${base}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

async function signUp(handle: string): Promise<string> {
  const code = createInvite(hub.context.server!.accounts, null);
  const res = await call(`/api/invites/${code}/accept`, {
    method: 'POST',
    body: { handle, name: handle, password: 'correct horse battery' },
  });
  expect(res.status).toBe(201);
  return cookiesFrom(res).cookie;
}

async function open(path: string, headers: Record<string, string>): Promise<EventStream> {
  const stream = await openEvents(`${base}${path}`, headers);
  streams.push(stream);
  return stream;
}

const runner = (as = token) => open('/api/workspace/triggers', { authorization: `Bearer ${as}` });
const shell = (as = cookie) => open('/api/events', { cookie: as });

const HISTORY = {
  head: 'c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3',
  commits: [
    { sha: 'c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3', message: 'Add a weather widget', at: '2026-11-25T12:00:00Z', author: 'agent' },
    { sha: 'b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2', message: 'Move the todo list', at: '2026-11-24T12:00:00Z', author: 'agent' },
    { sha: 'a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1', message: 'Initial board', at: '2026-11-23T12:00:00Z', author: 'Board setup' },
  ],
};

describe('the trigger stream', () => {
  it('makes the workspace online while a runner holds it open', async () => {
    const events = await shell();
    const before = (await (await call('/api/history', { cookie })).json()) as HistoryResponse;
    expect(before.workspace).toEqual({ online: false, lastSeen: null });

    const stream = await runner();
    await events.waitFor((e) => e.event === 'workspace' && (e.data as { online: boolean }).online);
    const board = (await (await call('/api/board', { cookie })).json()) as BoardResponse;
    expect(board.workspace?.online).toBe(true);

    stream.close();
    const offline = await events.waitFor((e) => e.event === 'workspace' && !(e.data as { online: boolean }).online);
    expect((offline.data as { lastSeen: string }).lastSeen).toEqual(expect.any(String));
    const after = (await (await call('/api/history', { cookie })).json()) as HistoryResponse;
    expect(after.workspace.online).toBe(false);
    expect(Date.parse(after.workspace.lastSeen ?? '')).toBeGreaterThan(Date.now() - 10_000);
  });

  it('is only for the workspace token', async () => {
    expect((await call('/api/workspace/triggers', { cookie })).status).toBe(403);
    expect((await call('/api/workspace/triggers')).status).toBe(401);
  });

  it('a reconnecting runner replaces its older connection', async () => {
    const first = await runner();
    const second = await runner();
    expect(hub.context.server!.triggers.isOnline(idFor('alice'))).toBe(true);
    await call('/api/workspace/history', { method: 'PUT', token, body: HISTORY });
    await call('/api/history/restore', { method: 'POST', cookie, body: { sha: HISTORY.commits[1]!.sha } });
    await second.waitFor((e) => e.event === 'trigger');
    expect(first.events.filter((e) => e.event === 'trigger')).toEqual([]);
    second.close();
    await waitFor(() => (hub.context.server!.triggers.isOnline(idFor('alice')) ? undefined : true));
  });
});

describe('history and restore', () => {
  it('stores what the runner reports and tells the shell', async () => {
    const events = await shell();
    expect((await call('/api/workspace/history', { method: 'PUT', token, body: HISTORY })).status).toBe(200);
    await events.waitFor((e) => e.event === 'history');
    const history = (await (await call('/api/history', { cookie })).json()) as HistoryResponse;
    expect(history.head).toBe(HISTORY.head);
    expect(history.commits).toEqual(HISTORY.commits);
  });

  it('refuses more than 200 commits and malformed ones', async () => {
    const many = Array.from({ length: 201 }, (_, i) => ({ sha: `abcd${String(i).padStart(4, '0')}`, message: 'm', at: '2026-11-25T12:00:00Z', author: 'a' }));
    expect((await call('/api/workspace/history', { method: 'PUT', token, body: { head: 'abcd0000', commits: many } })).status).toBe(400);
    const bad = { head: 'abcd0000', commits: [{ sha: 'abcd0000', message: 'm', at: 'yesterday', author: 'a' }] };
    expect((await call('/api/workspace/history', { method: 'PUT', token, body: bad })).status).toBe(400);
  });

  it('restore: 404 for an unknown commit, 409 while offline, 202 and a trigger while online', async () => {
    await call('/api/workspace/history', { method: 'PUT', token, body: HISTORY });
    const target = HISTORY.commits[2]!.sha;

    const unknown = await call('/api/history/restore', { method: 'POST', cookie, body: { sha: 'dddddddddddddddddddddddddddddddddddddddd' } });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ error: { code: 'unknown_commit' } });

    const offline = await call('/api/history/restore', { method: 'POST', cookie, body: { sha: target } });
    expect(offline.status).toBe(409);
    expect(await offline.json()).toMatchObject({ error: { code: 'workspace_offline' } });

    const events = await shell();
    const stream = await runner();
    const res = await call('/api/history/restore', { method: 'POST', cookie, body: { sha: target.slice(0, 7) } });
    expect(res.status).toBe(202);
    const { trigger: id } = (await res.json()) as { trigger: string };
    const received = await stream.waitFor((e) => e.event === 'trigger');
    expect(received.data).toEqual({ id, type: 'restore', sha: target });

    expect((await call(`/api/workspace/triggers/${id}/result`, { method: 'POST', token, body: { ok: true, message: '' } })).status).toBe(200);
    const outcome = await events.waitFor((e) => e.event === 'trigger');
    expect(outcome.data).toEqual({ id, type: 'restore', ok: true, message: '', sha: target });
    // Answered once only.
    expect((await call(`/api/workspace/triggers/${id}/result`, { method: 'POST', token, body: { ok: true } })).status).toBe(404);
  });

  it('a workspace token cannot restore', async () => {
    await call('/api/workspace/history', { method: 'PUT', token, body: HISTORY });
    await runner();
    const res = await call('/api/history/restore', { method: 'POST', token, body: { sha: HISTORY.commits[1]!.sha } });
    expect(res.status).toBe(403);
    expect(hub.context.server!.triggers.pending(idFor('alice'))).toEqual([]);
  });
});

describe('trigger results', () => {
  it('a trigger without an answer within the timeout counts as failed', async () => {
    await call('/api/workspace/history', { method: 'PUT', token, body: HISTORY });
    const events = await shell();
    const stream = await runner();
    const res = await call('/api/history/restore', { method: 'POST', cookie, body: { sha: HISTORY.commits[1]!.sha } });
    const { trigger: id } = (await res.json()) as { trigger: string };
    await stream.waitFor((e) => e.event === 'trigger');
    const started = Date.now();
    const outcome = await events.waitFor((e) => e.event === 'trigger', TIMEOUT_MS + 2000);
    expect(Date.now() - started).toBeGreaterThanOrEqual(TIMEOUT_MS - 100);
    expect(outcome.data).toMatchObject({ id, ok: false, message: expect.stringMatching(/^There was no answer within /) });
    // A late answer is refused.
    const late = await call(`/api/workspace/triggers/${id}/result`, { method: 'POST', token, body: { ok: true } });
    expect(late.status).toBe(404);
    expect(await late.json()).toMatchObject({ error: { code: 'unknown_trigger' } });
  });

  it('times out after 60 seconds by default', async () => {
    const { TRIGGER_TIMEOUT_MS } = await import('../src/triggers.ts');
    expect(TRIGGER_TIMEOUT_MS).toBe(60_000);
  });

  it('only the user the trigger was sent to can answer it', async () => {
    // Bob first: his password hash can take longer than the trigger's short test timeout on a busy machine.
    await signUp('bob');
    await call('/api/workspace/history', { method: 'PUT', token, body: HISTORY });
    await runner();
    const res = await call('/api/history/restore', { method: 'POST', cookie, body: { sha: HISTORY.commits[1]!.sha } });
    const { trigger: id } = (await res.json()) as { trigger: string };
    const bobToken = hub.context.server!.accounts.createWorkspaceToken(idFor('bob'));
    expect((await call(`/api/workspace/triggers/${id}/result`, { method: 'POST', token: bobToken, body: { ok: true } })).status).toBe(404);
    expect(hub.context.server!.triggers.pending(idFor('alice')).map((t) => t.id)).toEqual([id]);
    expect((await call(`/api/workspace/triggers/${id}/result`, { method: 'POST', token, body: { ok: false, message: 'merge conflict' } })).status).toBe(200);
  });
});

describe('refresh', () => {
  it('stores the refresh status and shows it on the board', async () => {
    await call('/api/workspace/snapshot/draft', { method: 'PUT', token, body: { commit: 'abcdef1', files: boardFiles() } });
    const events = await shell();
    const status = {
      widgets: {
        todo: { ok: false, lastRun: '2026-11-25T12:00:00Z', lastSuccess: null, nextRun: '2026-11-25T12:15:00Z', message: `x${'e'.repeat(600)}` },
        notes: { ok: true, lastRun: '2026-11-25T12:00:00Z', lastSuccess: '2026-11-25T12:00:00Z', nextRun: null, message: '' },
      },
    };
    expect((await call('/api/workspace/refresh-status', { method: 'PUT', token, body: status })).status).toBe(200);
    const event = await events.waitFor((e) => e.event === 'refresh');
    expect(Object.keys((event.data as { widgets: object }).widgets).sort()).toEqual(['notes', 'todo']);

    const board = (await (await call('/api/board', { cookie })).json()) as BoardResponse;
    expect(board.widgets.todo?.refresh).toEqual({ ...status.widgets.todo, message: 'e'.repeat(500) });
    // Only widgets with a refresh script carry a status.
    expect(board.widgets.notes?.refresh).toBeUndefined();

    // A later report for one widget keeps the others.
    await call('/api/workspace/refresh-status', { method: 'PUT', token, body: { widgets: { notes: status.widgets.notes } } });
    const again = (await (await call('/api/board', { cookie })).json()) as BoardResponse;
    expect(again.widgets.todo?.refresh?.ok).toBe(false);

    // The count of failures is kept as it came and seeds a runner that starts again; a run that did not fail has none.
    const failing = { times: 4, since: '2026-11-25T11:15:00Z' };
    await call('/api/workspace/refresh-status', { method: 'PUT', token, body: { widgets: { todo: { ...status.widgets.todo, failing }, notes: { ...status.widgets.notes, failing } } } });
    const kept = (await (await call('/api/workspace/refresh-status', { token })).json()) as { widgets: Record<string, RefreshStatus> };
    expect(kept.widgets.todo?.failing).toEqual(failing);
    expect(kept.widgets.notes).not.toHaveProperty('failing');

    const bad = await call('/api/workspace/refresh-status', { method: 'PUT', token, body: { widgets: { 'Bad Name': {} } } });
    expect(bad.status).toBe(400);
  });

  it('the owner asks for a refresh, and the runner gets a trigger', async () => {
    await call('/api/workspace/snapshot/draft', { method: 'PUT', token, body: { commit: 'abcdef1', files: boardFiles() } });
    expect((await call('/api/workspace/refresh/todo', { method: 'POST', cookie })).status).toBe(409);
    const stream = await runner();
    const res = await call('/api/workspace/refresh/todo', { method: 'POST', cookie });
    expect(res.status).toBe(202);
    const { trigger: id } = (await res.json()) as { trigger: string };
    expect((await stream.waitFor((e) => e.event === 'trigger')).data).toEqual({ id, type: 'refresh', widget: 'todo' });

    const noScript = await call('/api/workspace/refresh/notes', { method: 'POST', cookie });
    expect(noScript.status).toBe(409);
    expect(await noScript.json()).toMatchObject({ error: { code: 'no_refresh_script' } });
    expect((await call('/api/workspace/refresh/ghost', { method: 'POST', cookie })).status).toBe(404);
    expect((await call('/api/workspace/refresh/Bad', { method: 'POST', cookie })).status).toBe(400);
    // The workspace may ask too.
    expect((await call('/api/workspace/refresh/todo', { method: 'POST', token })).status).toBe(202);
  });
});

describe('last seen', () => {
  it('is recorded for the admin CLI', async () => {
    expect(hub.context.server!.accounts.users()[0]).toMatchObject({ id: idFor('alice'), hasToken: true, lastSeen: null });
    await call('/api/check', { token });
    expect(hub.context.server!.accounts.users()[0]?.lastSeen).toEqual(expect.any(String));
  });
});

describe('ending event streams', () => {
  async function newSession(handle: string, password = 'correct horse battery'): Promise<string> {
    const res = await call('/api/session', { method: 'POST', body: { login: handle, password } });
    expect(res.status).toBe(200);
    return cookiesFrom(res).cookie;
  }
  const reconnect = (as: string) => fetch(`${base}/api/events`, { headers: { cookie: as } }).then(async (res) => {
    await res.body?.cancel();
    return res.status;
  });

  it("signing out ends that session's streams, and it gets 401; the person's other sessions go on", async () => {
    const otherDevice = await newSession('alice');
    const bob = await signUp('bob');
    const mine = await shell(cookie);
    const theirs = await shell(otherDevice);
    const bobs = await shell(bob);
    const workspace = await runner();
    await waitFor(() => (hub.context.bus.count(idFor('alice')) === 2 ? true : undefined));

    expect((await call('/api/session', { method: 'DELETE', cookie })).status).toBe(200);
    await mine.ended;
    await waitFor(() => (hub.context.bus.count(idFor('alice')) === 1 ? true : undefined));

    expect(await reconnect(cookie)).toBe(401);
    // A stream belongs to the session that opened it. The other
    // device's session was not signed out, so its stream stays open and hears on.
    hub.context.bus.publish(idFor('alice'), { event: 'history', data: {} });
    await theirs.waitFor((e) => e.event === 'history');
    // Other users and the runner's trigger stream are not affected.
    hub.context.bus.publish(idFor('bob'), { event: 'history', data: {} });
    await bobs.waitFor((e) => e.event === 'history');
    expect(hub.context.server!.triggers.isOnline(idFor('alice'))).toBe(true);
    expect(workspace.events.length).toBe(0);
  });

  it("a new password ends the user's streams, and none of the old sessions can reconnect", async () => {
    const otherDevice = await newSession('alice');
    const streams = [await shell(cookie), await shell(otherDevice)];
    await waitFor(() => (hub.context.bus.count(idFor('alice')) === 2 ? true : undefined));

    const code = hub.context.server!.accounts.createPasswordReset(idFor('alice'));
    const res = await call(`/api/password-resets/${code}`, { method: 'POST', body: { password: 'a brand new password' } });
    expect(res.status).toBe(200);
    await Promise.all(streams.map((s) => s.ended));

    expect(await reconnect(cookie)).toBe(401);
    expect(await reconnect(otherDevice)).toBe(401);
    // The browser that set the new password is signed in with a new session.
    const fresh = await shell(cookiesFrom(res).cookie);
    hub.context.bus.publish(idFor('alice'), { event: 'history', data: {} });
    await fresh.waitFor((e) => e.event === 'history');
  });

  it('signing out without a session ends nothing', async () => {
    const stream = await shell(cookie);
    await waitFor(() => (hub.context.bus.count(idFor('alice')) === 1 ? true : undefined));
    expect((await fetch(`${base}/api/session`, { method: 'DELETE', headers: { origin: base } })).status).toBe(200);
    expect(hub.context.bus.count(idFor('alice'))).toBe(1);
    stream.close();
  });
});

describe('revoking a workspace token', () => {
  // The admin CLI runs as its own process with its own connection to hub.sqlite.
  const admin = (...args: string[]) => runAdmin(args, hub.config, { out: () => {}, err: () => {} });

  it('ends the runner\'s trigger stream, and the runner cannot reconnect', async () => {
    expect(TOKEN_CHECK_MS).toBe(2000);
    const events = await shell();
    const stream = await runner();
    await events.waitFor((e) => e.event === 'workspace' && (e.data as { online: boolean }).online);

    expect(admin('revoke-token', 'alice')).toBe(0);
    await stream.ended;
    await events.waitFor((e) => e.event === 'workspace' && !(e.data as { online: boolean }).online);
    expect(hub.context.server!.triggers.isOnline(idFor('alice'))).toBe(false);
    const again = await fetch(`${base}/api/workspace/triggers`, { headers: { authorization: `Bearer ${token}` } });
    expect(again.status).toBe(401);
    expect(await again.json()).toMatchObject({ error: { code: 'invalid_token' } });
  });

  it('a replaced token ends its stream too, while the new token connects', async () => {
    const old = await runner();
    const replacement = hub.context.server!.accounts.createWorkspaceToken(idFor('alice'));
    await old.ended;
    const fresh = await runner(replacement);
    await new Promise((r) => setTimeout(r, 200));
    expect(hub.context.server!.triggers.isOnline(idFor('alice'))).toBe(true);
    expect(fresh.events).toEqual([]);
  });

  it('leaves other users\' runners alone', async () => {
    await signUp('bob');
    const bobToken = hub.context.server!.accounts.createWorkspaceToken(idFor('bob'));
    const bobs = await runner(bobToken);
    const alices = await runner();
    expect(admin('revoke-token', 'alice')).toBe(0);
    await alices.ended;
    await new Promise((r) => setTimeout(r, 200));
    expect(hub.context.server!.triggers.isOnline(idFor('bob'))).toBe(true);
    bobs.close();
  });
});
