// The Now zone as data, in both modes: the API, `by` from how the request was
// authenticated, the limits, expiry, the `now` event, `board.now`, and privacy.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runTokenMay } from '../src/auth.ts';
import { createHub, type Hub } from '../src/hub.ts';
import { TILE_LINES_PER_MINUTE } from '../src/now-api.ts';
import type { BoardResponse, NowItem, NowLineInput } from '../src/shared/types.ts';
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

describe("a tile's own lines (board.setNow)", () => {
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
  const say = (widget: string, lines: unknown, init: { as?: string; token?: string } = { as: 'alice' }) =>
    world.api<{ lines: NowLineInput[] }>('PUT', '/api/now-lines', { ...init, body: { widget, lines } });
  const dismiss = (widget: string, text: string, as = 'alice') => world.api('POST', '/api/now-lines/dismiss', { as, body: { widget, text } });
  const lines = async (as = 'alice') => (await world.api<BoardResponse>('GET', '/api/board', { as })).body.nowLines;
  const nowEvents = (page: { events: { event: string }[] }) => page.events.filter((e) => e.event === 'now').length;
  const settle = () => new Promise((r) => setTimeout(r, 30));

  it('are kept, shown with the board, replaced and cleared, with an event only when they change', async () => {
    await upload('alice');
    const page = await world.shell('alice');
    expect(await lines()).toEqual([]);
    const said = await say('todo', [
      { text: '  Two things due today ', until: '2026-11-25T18:00:00+01:00' },
      { text: 'The bin goes out', from: at(START + HOUR), until: at(START + 3 * HOUR) },
    ]);
    expect(said.status).toBe(200);
    expect(said.body.lines).toEqual([
      { text: 'Two things due today', until: '2026-11-25T17:00:00.000Z' },
      { text: 'The bin goes out', from: at(START + HOUR), until: at(START + 3 * HOUR) },
    ]);
    await page.waitFor((e) => e.event === 'now');
    expect(await lines()).toEqual([
      { widget: 'todo', text: 'Two things due today', until: '2026-11-25T17:00:00.000Z' },
      { widget: 'todo', text: 'The bin goes out', from: at(START + HOUR), until: at(START + 3 * HOUR) },
    ]);
    // The same lines again change nothing and tell nobody.
    const before = nowEvents(page);
    await say('todo', [
      { text: 'Two things due today', until: '2026-11-25T17:00:00Z' },
      { text: 'The bin goes out', from: at(START + HOUR), until: at(START + 3 * HOUR) },
    ]);
    await settle();
    expect(nowEvents(page)).toBe(before);
    // A call replaces the lines; an empty list clears them.
    await say('todo', [{ text: 'One thing due today', until: at(START + HOUR) }]);
    expect((await lines()).map((l) => l.text)).toEqual(['One thing due today']);
    await say('todo', []);
    expect(await lines()).toEqual([]);
    await waitFor(() => (nowEvents(page) >= before + 2 ? true : undefined));
    // The placed entries are not touched.
    expect((await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' })).body.board.now).toEqual([]);
  });

  it('refuses lines that are not lines, lines of a widget that is not there, and any but the page', async () => {
    await upload('alice');
    const until = at(START + HOUR);
    const refused: [unknown, RegExp][] = [
      ['not a list', /list/],
      [[1, 2, 3, 4].map((n) => ({ text: `Line ${n}`, until })), /at most 3 lines/],
      [[{ until }], /text is required/],
      [[{ text: '   ', until }], /text is required/],
      [[{ text: 'x'.repeat(81), until }], /at most 80 characters/],
      [[{ text: 'Two\nlines', until }], /plain text/],
      [[{ text: `Bob${String.fromCodePoint(0x202e)}reversed`, until }], /direction marks/],
      [[{ text: `Zero${String.fromCodePoint(0x200b)}width`, until }], /direction marks/],
      [[{ text: 'No end' }], /until is required/],
      [[{ text: 'Tomorrow', until: 'tomorrow' }], /until is required/],
      [[{ text: 'No zone', until: '2026-11-25T18:00:00' }], /until is required/],
      [[{ text: 'Backwards', from: until, until: at(START) }], /from must be before until/],
      [[{ text: 'Far off', until: at(START + 32 * 24 * HOUR) }], /30 days ahead/],
    ];
    for (const [body, message] of refused) {
      const res = await say('todo', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect((res.body as unknown as { error: { code: string; message: string } }).error, JSON.stringify(body)).toMatchObject({ code: 'invalid_lines', message: expect.stringMatching(message) });
    }
    expect(await lines()).toEqual([]);
    // 80 characters, three lines, 30 days ahead (and a day for a browser's clock) are fine.
    const fine = await say('todo', [
      { text: 'é'.repeat(80), until },
      { text: 'In thirty days', until: at(START + 30 * 24 * HOUR) },
      { text: 'A clock ahead', until: at(START + 31 * 24 * HOUR) },
    ]);
    expect(fine.status).toBe(200);
    // A line whose time is over is left out, not refused.
    expect((await say('todo', [{ text: 'Over', until: at(START - 1) }])).body.lines).toEqual([]);
    // Only the person's own widgets: not one that is not there, not a shared one.
    expect((await say('ghost', [])).status).toBe(404);
    expect((await say('Todo', [])).status).toBe(400);
    expect((await say('@bob/todo', [])).status).toBe(404);
    expect((await say('@alice/todo', [])).status).toBe(404);
    expect((await say('../todo', [])).status).toBe(400);
    // Only the page: no workspace token (a script, an agent), no run token, nobody signed out.
    expect((await say('todo', [], { token: 'alice' })).status).not.toBe(200);
    expect((await world.api('PUT', '/api/now-lines', { body: { widget: 'todo', lines: [] } })).status).toBe(401);
    expect((await world.api('POST', '/api/now-lines/dismiss', { token: 'alice', body: { widget: 'todo', text: 'x' } })).status).not.toBe(200);
    // A body of more than 4 KB.
    expect((await world.api('PUT', '/api/now-lines', { as: 'alice', body: { widget: 'todo', lines: [], pad: 'x'.repeat(5000) } })).status).toBe(413);
  });

  it('drop lines whose time is over, show those of tiles on the board only, and go with the tile', async () => {
    await upload('alice');
    await say('todo', [
      { text: 'Soon over', until: at(START + HOUR) },
      { text: 'Later', from: at(START + 2 * HOUR), until: at(START + 4 * HOUR) },
    ]);
    // `notes` is not on the board: its lines are kept, not shown.
    await say('notes', [{ text: 'Not on the board', until: at(START + HOUR) }]);
    expect((await lines()).map((l) => [l.widget, l.text])).toEqual([
      ['todo', 'Soon over'],
      ['todo', 'Later'],
    ]);
    clock = START + 2 * HOUR;
    expect((await lines()).map((l) => l.text)).toEqual(['Later']);
    // Gone for good, also when time would go back.
    clock = START;
    expect((await lines()).map((l) => l.text)).toEqual(['Later']);
    // In a folder it is still on the board.
    const inFolder = JSON.stringify({ version: 1, title: 'B', pinned: [{ folder: 'f1', title: 'Home', x: 0, y: 0, w: 4, h: 3, subTiles: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }] }] });
    await upload('alice', boardFiles({ 'board.json': inFolder }));
    expect((await lines()).map((l) => l.text)).toEqual(['Later']);
    // A widget that leaves the workspace takes its lines along, at once.
    const { 'widgets/todo/index.html': _html, 'widgets/todo/widget.json': _manifest, ...withoutTodo } = boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'B', pinned: [] }) });
    await upload('alice', withoutTodo);
    await upload('alice');
    expect(await lines()).toEqual([]);
  });

  it('a dismissed line stays away until the tile says a line with another text', async () => {
    await upload('alice');
    const page = await world.shell('alice');
    const until = at(START + 6 * HOUR);
    await say('todo', [
      { text: 'Maya turns 30 today', until },
      { text: 'Sam turns 34 tomorrow', until },
    ]);
    const before = nowEvents(page);
    expect((await dismiss('todo', 'Maya turns 30 today')).status).toBe(200);
    await waitFor(() => (nowEvents(page) > before ? true : undefined));
    expect(await lines()).toEqual([
      { widget: 'todo', text: 'Maya turns 30 today', until, dismissed: true },
      { widget: 'todo', text: 'Sam turns 34 tomorrow', until },
    ]);
    // Said again, also with another window: still away.
    await say('todo', [
      { text: 'Maya turns 30 today', until: at(START + 7 * HOUR) },
      { text: 'Sam turns 34 tomorrow', until },
    ]);
    expect((await lines()).map((l) => l.dismissed ?? false)).toEqual([true, false]);
    // Another text shows; the old one would show again too.
    await say('todo', [{ text: 'Sam turns 34 today', until }]);
    await say('todo', [{ text: 'Maya turns 30 today', until }]);
    expect((await lines()).map((l) => l.dismissed ?? false)).toEqual([false]);
    // A line that is not there, or of a widget that is not there.
    expect((await dismiss('todo', 'Nothing')).status).toBe(404);
    expect((await dismiss('ghost', 'Nothing')).status).toBe(404);
    expect((await dismiss('Not a name', 'Nothing')).status).toBe(400);
  });

  it('are private: nobody else sees them, not even who sees the shared tile', async () => {
    await upload('alice');
    await upload('bob');
    await say('todo', [{ text: 'Private plans', until: at(START + HOUR) }]);
    await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'view' } });
    expect(await lines('bob')).toEqual([]);
    expect((await world.api('GET', '/api/shared', { as: 'bob' })).text).not.toContain('Private plans');
    expect((await world.api('GET', '/api/shared/alice/todo/data', { as: 'bob' })).text).not.toContain('Private plans');
    // Bob's own tile of the same name is his.
    await say('todo', [{ text: 'Bob plans', until: at(START + HOUR) }], { as: 'bob' });
    expect((await lines()).map((l) => l.text)).toEqual(['Private plans']);
  });

  it("of a tile someone shares are the viewer's alone, under that tile only, and go with the share or the board", async () => {
    await upload('alice');
    const onBobs = (pinned: unknown[]) => boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'Bob', pinned }) });
    await upload('bob', onBobs([{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }, { widget: '@alice/todo', x: 4, y: 0, w: 4, h: 3 }]));
    // Not shared with Bob yet: refused.
    expect((await say('@alice/todo', [{ text: 'Too early', until: at(START + HOUR) }], { as: 'bob' })).status).toBe(404);
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'view' } })).status).toBe(200);
    const alicePage = await world.shell('alice');
    const said = await say('@alice/todo', [{ text: 'Maya turns 30 today', until: at(START + HOUR) }], { as: 'bob' });
    expect(said.status).toBe(200);
    expect(await lines('bob')).toEqual([{ widget: '@alice/todo', text: 'Maya turns 30 today', until: at(START + HOUR) }]);
    // Under that tile only: Bob's own `todo` says nothing, and the owner learns nothing.
    expect(await lines()).toEqual([]);
    await settle();
    expect(alicePage.events.filter((e) => e.event === 'now')).toEqual([]);
    expect((await world.api('GET', '/api/shared/alice/todo/data', { as: 'bob' })).text).not.toContain('Maya turns 30');
    // Dismissed by Bob, for Bob.
    expect((await dismiss('@alice/todo', 'Maya turns 30 today', 'bob')).status).toBe(200);
    expect((await lines('bob'))[0]?.dismissed).toBe(true);
    await say('@alice/todo', [{ text: 'Sam turns 34 tomorrow', until: at(START + HOUR) }], { as: 'bob' });
    // The share ends: the lines go when Bob's board is read, and stay gone when it is shared again.
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: false } })).status).toBe(200);
    expect(await lines('bob')).toEqual([]);
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'view' } })).status).toBe(200);
    expect(await lines('bob')).toEqual([]);
    // The tile leaves Bob's board: its lines go too.
    await say('@alice/todo', [{ text: 'Sam turns 34 tomorrow', until: at(START + HOUR) }], { as: 'bob' });
    expect(await lines('bob')).toHaveLength(1);
    await upload('bob', onBobs([{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }]));
    expect(await lines('bob')).toEqual([]);
    await upload('bob', onBobs([{ widget: '@alice/todo', x: 4, y: 0, w: 4, h: 3 }]));
    expect(await lines('bob')).toEqual([]);
  });
});

describe("a tile's lines from its script or job (bin/board now say)", () => {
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
  /** What the runner passes on for a script of `widget`, with the workspace token of `handle`. */
  const scriptSays = (widget: string, lines: unknown, handle = 'alice') => world.api<{ lines: NowLineInput[] }>('PUT', `/api/tile-lines/${widget}`, { token: handle, body: { lines } });
  const pageSays = (widget: string, lines: unknown, as = 'alice') => world.api('PUT', '/api/now-lines', { as, body: { widget, lines } });
  const dismiss = (widget: string, text: string, as = 'alice') => world.api('POST', '/api/now-lines/dismiss', { as, body: { widget, text } });
  const lines = async (as = 'alice') => (await world.api<BoardResponse>('GET', '/api/board', { as })).body.nowLines;
  const nowEvents = (page: { events: { event: string }[] }) => page.events.filter((e) => e.event === 'now').length;
  const settle = () => new Promise((r) => setTimeout(r, 30));
  const onBobs = (pinned: unknown[]) => boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'Bob', pinned }) });

  it("are the tile's, kept apart from its page's: each replaces only its own, both show, a text both say once", async () => {
    await upload('alice');
    const page = await world.shell('alice');
    const said = await scriptSays('todo', [{ text: '  Rain from 15:00 ', until: at(START + 5 * HOUR) }]);
    expect(said.status).toBe(200);
    expect(said.body.lines).toEqual([{ text: 'Rain from 15:00', until: at(START + 5 * HOUR) }]);
    await page.waitFor((e) => e.event === 'now');
    expect(await lines()).toEqual([{ widget: 'todo', text: 'Rain from 15:00', until: at(START + 5 * HOUR), script: true }]);
    // The page says its own: the script's stay.
    await pageSays('todo', [{ text: 'Two things due today', until: at(START + 6 * HOUR) }]);
    expect((await lines()).map((l) => [l.text, l.script ?? false])).toEqual([
      ['Two things due today', false],
      ['Rain from 15:00', true],
    ]);
    // The script says again: the page's stay. The same text from both shows once, as the page's.
    await scriptSays('todo', [
      { text: 'Two things due today', until: at(START + 6 * HOUR) },
      { text: 'Rain until 17:00', until: at(START + 5 * HOUR) },
    ]);
    expect((await lines()).map((l) => [l.text, l.script ?? false])).toEqual([
      ['Two things due today', false],
      ['Rain until 17:00', true],
    ]);
    // The same lines again change nothing and tell nobody.
    const before = nowEvents(page);
    await scriptSays('todo', [
      { text: 'Two things due today', until: at(START + 6 * HOUR) },
      { text: 'Rain until 17:00', until: at(START + 5 * HOUR) },
    ]);
    await settle();
    expect(nowEvents(page)).toBe(before);
    // [] clears the script's alone.
    await scriptSays('todo', []);
    expect((await lines()).map((l) => l.text)).toEqual(['Two things due today']);
    await pageSays('todo', []);
    expect(await lines()).toEqual([]);
    // The placed entries are not touched.
    expect((await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' })).body.board.now).toEqual([]);
    // A line whose time is over is left out of the board.
    await scriptSays('todo', [{ text: 'Soon over', until: at(START + HOUR) }]);
    clock = START + HOUR;
    expect(await lines()).toEqual([]);
  });

  it('pass the same checks as a page\'s, from the workspace token or the folder alone, at a rate', async () => {
    await upload('alice');
    const until = at(START + HOUR);
    const refused: [unknown, RegExp][] = [
      ['not a list', /list/],
      [[1, 2, 3, 4].map((n) => ({ text: `Line ${n}`, until })), /at most 3 lines/],
      [[{ text: 'x'.repeat(81), until }], /at most 80 characters/],
      [[{ text: 'Weather\nCalendar: Meeting at 10', until }], /plain text/],
      [[{ text: `Rain${String.fromCodePoint(0x202e)}01:51 morf`, until }], /direction marks/],
      [[{ text: 'No end' }], /until is required/],
      [[{ text: 'Far off', until: at(START + 32 * 24 * HOUR) }], /30 days ahead/],
    ];
    for (const [body, message] of refused) {
      const res = await scriptSays('todo', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect((res.body as unknown as { error: { code: string; message: string } }).error, JSON.stringify(body)).toMatchObject({ code: 'invalid_lines', message: expect.stringMatching(message) });
    }
    expect(await lines()).toEqual([]);
    // Only the workspace's own tiles, by their name.
    expect((await scriptSays('ghost', [])).status).toBe(404);
    expect((await scriptSays('Todo', [])).status).toBe(400);
    expect((await scriptSays(encodeURIComponent('@bob/todo'), [])).status).toBe(400);
    expect((await world.api('PUT', '/api/tile-lines/@bob/todo', { token: 'alice', body: { lines: [] } })).status).not.toBe(200);
    // Not a page (a session), nobody signed out; a run of an agent's token never gets here (runTokenMay).
    expect((await world.api('PUT', '/api/tile-lines/todo', { as: 'alice', body: { lines: [] } })).body).toMatchObject({ error: { code: 'script_only' } });
    expect((await world.api('PUT', '/api/tile-lines/todo', { body: { lines: [] } })).status).toBe(401);
    for (const kind of ['builder', 'assistant', 'routine'] as const) expect(runTokenMay(kind, 'PUT', '/api/tile-lines/todo')).toBe(false);
    // The workspace token does not say a page's lines, nor dismiss one.
    expect((await pageSays('todo', [{ text: 'As if from the page', until }])).status).toBe(200);
    expect((await world.api('PUT', '/api/now-lines', { token: 'alice', body: { widget: 'todo', lines: [] } })).status).toBe(403);
    expect((await world.api('POST', '/api/now-lines/dismiss', { token: 'alice', body: { widget: 'todo', text: 'As if from the page' } })).status).toBe(403);
    // A body of more than 4 KB.
    expect((await world.api('PUT', '/api/tile-lines/todo', { token: 'alice', body: { lines: [], pad: 'x'.repeat(5000) } })).status).toBe(413);
    // A script that loops is held: TILE_LINES_PER_MINUTE calls a minute for the whole workspace.
    let status = 200;
    for (let i = 0; i < TILE_LINES_PER_MINUTE + 1 && status !== 429; i++) status = (await scriptSays(i % 2 ? 'todo' : 'notes', [{ text: `Turn ${i}`, until }])).status;
    expect(status).toBe(429);
    // Bob's workspace has its own count.
    await upload('bob');
    expect((await scriptSays('todo', [], 'bob')).status).toBe(200);
  });

  it("show to everyone the tile is shared with, under the tile's name; a dismissal is each person's", async () => {
    await upload('alice');
    await upload('bob', onBobs([{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }, { widget: '@alice/todo', x: 4, y: 0, w: 4, h: 3 }]));
    await scriptSays('todo', [{ text: 'Rain from 15:00', until: at(START + 5 * HOUR) }]);
    // Not shared yet: Bob sees nothing, and cannot write into Alice's lines by dismissing one.
    expect(await lines('bob')).toEqual([]);
    expect((await dismiss('@alice/todo', 'Rain from 15:00', 'bob')).status).toBe(404);
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'view' } })).status).toBe(200);
    const bobsPage = await world.shell('bob');
    expect(await lines('bob')).toEqual([{ widget: '@alice/todo', text: 'Rain from 15:00', until: at(START + 5 * HOUR), script: true }]);
    // A change is told to Bob too.
    await scriptSays('todo', [{ text: 'Rain until 17:00', until: at(START + 5 * HOUR) }]);
    await bobsPage.waitFor((e) => e.event === 'now');
    // Bob's own `todo` says nothing of it, and his own script's lines are his tile's alone.
    await scriptSays('todo', [{ text: 'Bob waters the plants', until: at(START + HOUR) }], 'bob');
    expect((await lines('bob')).map((l) => [l.widget, l.text])).toEqual([
      ['todo', 'Bob waters the plants'],
      ['@alice/todo', 'Rain until 17:00'],
    ]);
    expect((await lines()).map((l) => l.text)).toEqual(['Rain until 17:00']);
    // Bob's page lines of the shared tile stay his, beside the script's.
    await pageSays('@alice/todo', [{ text: 'Umbrella for Bob', until: at(START + HOUR) }], 'bob');
    expect((await lines('bob')).filter((l) => l.widget === '@alice/todo').map((l) => l.text)).toEqual(['Umbrella for Bob', 'Rain until 17:00']);
    expect((await lines()).map((l) => l.text)).toEqual(['Rain until 17:00']);
    // Bob dismisses the script's line: away for Bob, still there for Alice, and away for Bob when said again.
    expect((await dismiss('@alice/todo', 'Rain until 17:00', 'bob')).status).toBe(200);
    expect((await lines('bob')).find((l) => l.text === 'Rain until 17:00')?.dismissed).toBe(true);
    expect((await lines())[0]?.dismissed).toBeUndefined();
    await scriptSays('todo', [{ text: 'Rain until 17:00', until: at(START + 6 * HOUR) }]);
    expect((await lines('bob')).find((l) => l.text === 'Rain until 17:00')?.dismissed).toBe(true);
    // Another text shows again.
    await scriptSays('todo', [{ text: 'Rain until 18:00', until: at(START + 6 * HOUR) }]);
    expect((await lines('bob')).find((l) => l.text === 'Rain until 18:00')?.dismissed).toBeUndefined();
    // Alice dismisses her own: for her.
    expect((await dismiss('todo', 'Rain until 18:00')).status).toBe(200);
    expect((await lines())[0]?.dismissed).toBe(true);
    expect((await lines('bob')).find((l) => l.text === 'Rain until 18:00')?.dismissed).toBeUndefined();
    // The share ends: gone from Bob's board.
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: false } })).status).toBe(200);
    expect((await lines('bob')).filter((l) => l.widget === '@alice/todo')).toEqual([]);
    expect((await lines()).map((l) => l.text)).toEqual(['Rain until 18:00']);
  });

  it('go with the tile, and when its refresh fails', async () => {
    await upload('alice');
    const page = await world.shell('alice');
    await scriptSays('todo', [{ text: 'Rain from 15:00', until: at(START + 5 * HOUR) }]);
    // A refresh that went well keeps them.
    const report = (ok: boolean, lastRun: number) => world.api('PUT', '/api/workspace/refresh-status', { token: 'alice', body: { widgets: { todo: { ok, lastRun: at(lastRun), message: ok ? '' : 'Open-Meteo answered 503' } } } });
    expect((await report(true, START)).status).toBe(200);
    expect(await lines()).toHaveLength(1);
    // One that failed takes them away, and the page hears of it.
    const before = nowEvents(page);
    expect((await report(false, START + 60_000)).status).toBe(200);
    expect(await lines()).toEqual([]);
    await waitFor(() => (nowEvents(page) > before ? true : undefined));
    // Said again after a good refresh; the tile leaves the workspace: gone, and not back with it.
    await scriptSays('todo', [{ text: 'Rain from 15:00', until: at(START + 5 * HOUR) }]);
    const { 'widgets/todo/index.html': _html, 'widgets/todo/widget.json': _manifest, ...withoutTodo } = boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'B', pinned: [] }) });
    await upload('alice', withoutTodo);
    await upload('alice');
    expect(await lines()).toEqual([]);
    // In a folder it is still on the board: its script's lines show without its page.
    await scriptSays('todo', [{ text: 'Rain from 15:00', until: at(START + 5 * HOUR) }]);
    const inFolder = JSON.stringify({ version: 1, title: 'B', pinned: [{ folder: 'f1', title: 'Home', x: 0, y: 0, w: 4, h: 3, subTiles: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }] }] });
    await upload('alice', boardFiles({ 'board.json': inFolder }));
    expect((await lines()).map((l) => l.text)).toEqual(['Rain from 15:00']);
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

  it("takes a tile's lines from the page alone", async () => {
    const until = new Date(Date.now() + HOUR).toISOString();
    const send = (origin?: string) =>
      request('/api/now-lines', { method: 'PUT', headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) }, body: JSON.stringify({ widget: 'notes', lines: [{ text: 'Write it down', until }] }) });
    expect((await send()).status).toBe(403);
    expect((await send('https://evil.example')).status).toBe(403);
    expect((await send(BASE)).status).toBe(200);
  });

  it("takes a tile's lines from a script in the folder, and not from the page's origin as another site", async () => {
    const until = new Date(Date.now() + HOUR).toISOString();
    const send = (origin?: string) =>
      request('/api/tile-lines/notes', { method: 'PUT', headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) }, body: JSON.stringify({ lines: [{ text: 'Write it down', until }] }) });
    expect((await send('https://evil.example')).status).toBe(403);
    expect((await send()).status).toBe(200);
    expect((await json(request('/api/tile-lines/ghost', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lines: [] }) }))).error.code).toBe('unknown_widget');
  });

  it('has no routines, run tokens or time zone', async () => {
    expect((await request('/api/routines')).status).toBe(404);
    expect((await request('/api/me', { method: 'PUT', headers: { origin: BASE }, body: '{}' })).status).toBe(404);
    expect(await json(request('/api/me'))).toEqual({ user: { id: 'local', name: 'local' }, timezone: null, language: null });
  });
});
