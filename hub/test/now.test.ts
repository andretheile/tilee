// The Now zone as data, in both modes: the API, `by` from how the request was
// authenticated, the limits, expiry, the `now` event, `board.now`, and privacy.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHub, type Hub } from '../src/hub.ts';
import type { BoardResponse, NowItem } from '../src/shared/types.ts';
import { boardFiles, copyFixture, removeTempDirs, tempDir, testConfig, waitFor } from './helpers.ts';
import { createWorld, REPORT, type World } from './world.ts';

afterAll(removeTempDirs);

const HOUR = 3600_000;
const START = Date.parse('2026-11-25T12:00:00Z');

describe('server mode', () => {
  let world: World;
  let clock: number;

  beforeEach(async () => {
    clock = START;
    world = await createWorld({ now: () => clock, routineTickMs: 0, triggerTimeoutMs: 60_000 });
    for (const handle of ['alice', 'bob']) world.addUser(handle);
  });
  afterEach(() => world.close());

  const upload = async (handle: string, files: Record<string, string> = boardFiles()) => {
    for (const kind of ['published', 'draft']) {
      expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files } })).status).toBe(200);
    }
  };
  const at = (ms: number) => new Date(ms).toISOString();
  const getNow = async (as = 'alice') => (await world.api<{ entries: NowItem[] }>('GET', '/api/now', { as })).body.entries;
  const putNow = (entries: unknown, init: { as?: string; token?: string; headers?: Record<string, string> } = { as: 'alice' }) =>
    world.api<{ entries: NowItem[] }>('PUT', '/api/now', { ...init, body: { entries } });
  const board = async (as = 'alice', view = '') => (await world.api<BoardResponse>('GET', `/api/board${view}`, { as })).body;

  it('is set, read and dismissed by the user, with an event for every change', async () => {
    await upload('alice');
    const page = await world.shell('alice');
    expect(await getNow()).toEqual([]);
    const res = await putNow([
      { widget: 'todo', reason: '  Two things due today ', until: '2026-11-25T18:00:00+01:00' },
      { widget: 'notes', until: at(START + 2 * HOUR) },
    ]);
    expect(res.status).toBe(200);
    expect(res.body.entries).toEqual([
      { widget: 'todo', reason: 'Two things due today', until: '2026-11-25T17:00:00.000Z', by: 'user', at: at(START) },
      { widget: 'notes', reason: '', until: at(START + 2 * HOUR), by: 'user', at: at(START) },
    ]);
    expect(await getNow()).toEqual(res.body.entries);
    await page.waitFor((e) => e.event === 'now');

    // GET /api/board keeps the old shape, with `by` added.
    expect((await board()).board.now).toEqual([
      { widget: 'todo', reason: 'Two things due today', until: '2026-11-25T17:00:00.000Z', by: 'user' },
      { widget: 'notes', until: at(START + 2 * HOUR), by: 'user' },
    ]);

    const before = page.events.filter((e) => e.event === 'now').length;
    const dismissed = await world.api('DELETE', '/api/now/todo', { as: 'alice' });
    expect(dismissed.body.entries.map((e: NowItem) => e.widget)).toEqual(['notes']);
    await waitFor(() => (page.events.filter((e) => e.event === 'now').length > before ? true : undefined));
    // Dismissing what is not there changes nothing and sends nothing.
    expect((await world.api('DELETE', '/api/now/todo', { as: 'alice' })).body).toMatchObject({ error: { code: 'not_in_now' } });
    await new Promise((r) => setTimeout(r, 30));
    expect(page.events.filter((e) => e.event === 'now').length).toBe(before + 1);
  });

  it('`by` comes from how the request was authenticated, and unchanged entries keep theirs', async () => {
    await upload('alice');
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT });
    await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } });
    const until = at(START + HOUR);
    // The workspace token without a builder run: a refresh script, or bin/board by hand.
    expect((await putNow([{ widget: 'todo', until }], { token: 'alice' })).body.entries[0]?.by).toBe('script');
    // During a builder run: the builder.
    const runner = await world.runner('alice');
    await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'build', conversation: 'builder' } });
    await runner.waitFor((e) => e.event === 'trigger');
    clock += 1000;
    const added = await putNow(
      [
        { widget: 'todo', until },
        { widget: 'notes', until },
      ],
      { token: 'alice' },
    );
    expect(added.body.entries.map((e) => [e.widget, e.by, e.at])).toEqual([
      ['todo', 'script', at(START)],
      ['notes', 'builder', at(START + 1000)],
    ]);
    // An assistant run's token: the assistant. A changed reason is a new entry.
    await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'ask' } });
    const assistant = await runner.waitFor((e) => e.event === 'trigger' && (e.data as any).mode === 'assistant');
    const runToken = (assistant.data as any).runToken as string;
    const changed = await putNow(
      [
        { widget: 'todo', reason: 'Now with a reason', until },
        { widget: 'notes', until },
      ],
      { headers: { authorization: `Bearer ${runToken}` } },
    );
    expect(changed.body.entries.map((e) => [e.widget, e.by])).toEqual([
      ['todo', 'assistant'],
      ['notes', 'builder'],
    ]);
    // The user in the page.
    expect((await putNow([{ widget: 'notes', until: at(START + 2 * HOUR) }])).body.entries[0]?.by).toBe('user');
    // A body cannot choose `by`.
    expect((await putNow([{ widget: 'todo', until, by: 'user' }], { token: 'alice' })).body.entries[0]?.by).not.toBe('user');
  });

  it('refuses entries without a time, of the wrong shape, more than four, or of an unknown widget', async () => {
    await upload('alice');
    const until = at(START + HOUR);
    const refused: [unknown, number, RegExp][] = [
      [[{ widget: 'todo' }], 400, /until is required/],
      [[{ widget: 'todo', until: '2026-11-25T18:00:00' }], 400, /time zone/],
      [[{ widget: 'todo', until: 'tomorrow' }], 400, /ISO 8601/],
      [[{ widget: 'todo', reason: 'x'.repeat(81), until }], 400, /at most 80/],
      [[{ widget: 'Todo', until }], 400, /widget name/],
      [[{ widget: 'todo', until }, { widget: 'todo', until }], 400, /once/],
      [['todo', 'notes', 'todo', 'notes', 'todo'].map((widget, i) => ({ widget: `${widget}${i}`, until })), 400, /at most 4/],
      [[{ widget: 'ghost', until }], 404, /no widget "ghost"/],
      ['todo', 400, /list/],
    ];
    for (const [entries, status, message] of refused) {
      const res = await putNow(entries);
      expect(res.status, JSON.stringify(entries)).toBe(status);
      expect((res.body as unknown as { error: { message: string } }).error.message, JSON.stringify(entries)).toMatch(message);
    }
    expect((await world.api('PUT', '/api/now', { as: 'alice', body: { nope: [] } })).status).toBe(400);
    // Four, a reason of 80 characters, and a shared widget's reference are fine.
    const four = await putNow([
      { widget: 'todo', reason: 'é'.repeat(80), until },
      { widget: 'notes', until },
      { widget: '@bob/todo', until },
      { widget: '@carol/notes', until },
    ]);
    expect(four.status).toBe(200);
    expect(await getNow()).toHaveLength(4);
    // Nothing reaches the Now zone without a session or a token.
    expect((await world.api('GET', '/api/now')).status).toBe(401);
    expect((await world.api('PUT', '/api/now', { body: { entries: [] } })).status).toBe(401);
  });

  it('drops entries whose until has passed', async () => {
    await upload('alice');
    await putNow([
      { widget: 'todo', until: at(START + HOUR) },
      { widget: 'notes', until: at(START + 3 * HOUR) },
    ]);
    // One that has passed already is dropped at once.
    expect((await putNow([{ widget: 'todo', until: at(START - 1) }])).body.entries).toEqual([]);
    await putNow([
      { widget: 'todo', until: at(START + HOUR) },
      { widget: 'notes', until: at(START + 3 * HOUR) },
    ]);
    clock = START + 2 * HOUR;
    expect((await getNow()).map((e) => e.widget)).toEqual(['notes']);
    expect((await board()).board.now.map((e) => e.widget)).toEqual(['notes']);
    clock = START + 3 * HOUR;
    expect(await getNow()).toEqual([]);
    // Gone for good, also when time would go back.
    clock = START;
    expect(await getNow()).toEqual([]);
  });

  it('a reference in the Now zone is resolved like one on the board', async () => {
    await upload('alice');
    await upload('bob');
    await putNow([{ widget: '@bob/todo', until: at(START + HOUR) }]);
    let answer = await board();
    expect(answer.widgets['@bob/todo']).toBeUndefined();
    expect(answer.problems).toContainEqual({ level: 'warning', file: 'board.json', message: '@bob/todo is not shared with you', messageSaid: { code: 'problem.not_shared', values: { ref: '@bob/todo' } } });
    expect((await world.api('PUT', '/api/shares/todo', { as: 'bob', body: { lists: [], instance: 'view' } })).status).toBe(200);
    answer = await board();
    expect(answer.widgets['@bob/todo']?.shared?.owner.id).toBe('bob');
    // Dismissing a reference, written as it is or encoded.
    expect((await world.api('DELETE', '/api/now/@bob/todo', { as: 'alice' })).body.entries).toEqual([]);
    expect((await world.api('DELETE', '/api/now/@bob/todo', { as: 'alice' })).status).toBe(404);
    await putNow([{ widget: '@bob/todo', until: at(START + HOUR) }]);
    expect((await world.api('DELETE', `/api/now/${encodeURIComponent('@bob/todo')}`, { as: 'alice' })).body.entries).toEqual([]);
    expect((await world.api('DELETE', '/api/now/@bob', { as: 'alice' })).status).toBe(400);
  });

  it('is private: nobody else sees it, not even who sees a shared widget', async () => {
    await upload('alice');
    await upload('bob');
    await putNow([{ widget: 'todo', reason: 'Private plans', until: at(START + HOUR) }]);
    await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'view' } });
    expect(await getNow('bob')).toEqual([]);
    expect((await board('bob')).board.now).toEqual([]);
    const shared = await world.api('GET', '/api/shared', { as: 'bob' });
    expect(shared.text).not.toContain('Private plans');
    const data = await world.api('GET', '/api/shared/alice/todo/data', { as: 'bob' });
    expect(data.text).not.toContain('Private plans');
    // Bob's own changes are his.
    await putNow([{ widget: 'notes', until: at(START + HOUR) }], { as: 'bob' });
    expect((await getNow()).map((e) => e.widget)).toEqual(['todo']);
  });
});

describe('local mode', () => {
  const BASE = 'http://localhost:4400';
  let hub: Hub;
  let workspace: string;

  beforeEach(async () => {
    workspace = await copyFixture();
    hub = createHub(testConfig(workspace, await tempDir('hub-data-')));
  });
  afterEach(() => hub.close());

  const request = (urlPath: string, init: RequestInit = {}) => hub.shellApp.request(`${BASE}${urlPath}`, init);
  const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<any>;

  it('is changed by the page and by the agent in the folder', async () => {
    const events: string[] = [];
    hub.context.bus.subscribe('local', (e) => events.push(e.event));
    expect(((await json(request('/api/board'))) as BoardResponse).board.now).toEqual([]);

    // The page sends its own origin: the user.
    const until = new Date(Date.now() + HOUR).toISOString();
    const fromPage = await json(
      request('/api/now', { method: 'PUT', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify({ entries: [{ widget: 'notes', until }] }) }),
    );
    expect(fromPage.entries).toMatchObject([{ widget: 'notes', by: 'user' }]);
    // bin/board in the folder sends none: the agent, which builds.
    const fromAgent = await json(
      request('/api/now', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ entries: [{ widget: 'notes', until }, { widget: 'todo', reason: 'Back', until }] }),
      }),
    );
    expect(fromAgent.entries.map((e: NowItem) => [e.widget, e.by])).toEqual([
      ['notes', 'user'],
      ['todo', 'builder'],
    ]);
    // Another site cannot change it.
    const foreign = await request('/api/now', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ entries: [] }),
    });
    expect(foreign.status).toBe(403);
    expect((await request('/api/now/todo', { method: 'DELETE', headers: { origin: BASE } })).status).toBe(200);
    expect((await json(request('/api/now'))).entries.map((e: NowItem) => e.widget)).toEqual(['notes']);
    expect(events.filter((e) => e === 'now')).toHaveLength(3);
  });

  it('has no routines, run tokens or time zone', async () => {
    expect((await request('/api/routines')).status).toBe(404);
    expect((await request('/api/me', { method: 'PUT', headers: { origin: BASE }, body: '{}' })).status).toBe(404);
    expect(await json(request('/api/me'))).toEqual({ user: { id: 'local', name: 'local' }, timezone: null, language: null });
  });
});
