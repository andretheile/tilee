// The tools of the MCP endpoint (mcp-tools.ts) against real boards, called as an app calls them:
// listing tiles with their shares and what others share; reading with data notes, a pointer, pages
// and an outline; writing with a base, a conflict, and a shared tile to edit and to view; Today and
// its note; routines as proposals; the assistant with a stand-in runner, its limit an hour, the 55
// seconds a call is held in all and a grant's own runs; Rule R end to end, every tool held while a
// page account the person manages is working; arguments nested too deep; the size of every answer; and the input schemas, which the
// zod validators mirror.

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MODERN_VERSION } from '../src/mcp-api.ts';
import { ARGS_DEPTH_MAX, ASKS_PER_HOUR, HELD_BY_RUN, MAX_WAIT_SECONDS, PAUSED_BY_MANAGED_RUN, TOOLS } from '../src/mcp-tools.ts';
import { ANSWER_CUT, ANSWER_MAX_CHARS, BOARD_DATA_NOTE, jsonChars, RESULT_MAX_CHARS } from '../src/mcp-text.ts';
import { APP_PROPOSED, type AppScope, type ChatResponse, type Routine } from '../src/shared/types.ts';
import { aRun, keptIn } from './chat-records.ts';
import { boardFiles, idFor, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { accessFor, createMcpWorld, oauthOf } from './mcp-world.ts';
import { BASE, REPORT, type World } from './world.ts';

let world: World;
let alice: string;
let bob: string;
const server = () => world.hub.context.server!;

const ALL: AppScope[] = ['board:read', 'board:write', 'board:assistant'];
const until = (hours = 1) => new Date(Date.now() + hours * 3_600_000).toISOString();

/** The page of Alice's todo: its data notes in the first inline script. */
const TODO_PAGE = '<!doctype html><script src="/sdk.js"></script><script>\n/*\n * Data: { "items": [{ "title": string, "done": boolean }] }\n */\nboard.onData(() => {});\n</script>';

async function publish(handle: string, files: Record<string, string>): Promise<void> {
  for (const kind of ['published', 'draft']) {
    const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files } });
    expect(res.status, res.text).toBe(200);
  }
}

beforeEach(async () => {
  world = await createMcpWorld({ triggerTimeoutMs: 400 });
  world.addUser('alice');
  world.addUser('bob');
  await publish(
    'alice',
    boardFiles({
      'widgets/todo/index.html': TODO_PAGE,
      'widgets/todo/widget.json': JSON.stringify({ version: 1, title: 'Todo', description: 'What to do', de: { title: 'Aufgaben' } }),
      'widgets/extra/index.html': '<p>extra</p>',
      'widgets/extra/widget.json': JSON.stringify({ version: 1, title: 'Extra' }),
      'widgets/more/index.html': '<p>more</p>',
      'widgets/more/widget.json': JSON.stringify({ version: 1, title: 'More' }),
    }),
  );
  await publish('bob', {
    'board.json': JSON.stringify({ version: 1, title: 'Bob', pinned: [{ widget: 'shop', x: 0, y: 0, w: 4, h: 3 }, { widget: '@alice/notes', x: 4, y: 0, w: 4, h: 3 }] }),
    'widgets/shop/index.html': '<p>shop</p>',
    'widgets/shop/widget.json': JSON.stringify({ version: 1, title: 'Shop', description: 'Bob\'s list' }),
  });
  // Bob shares his shop with everyone on the server, to edit; Alice her notes, to view.
  expect((await world.api('PUT', '/api/shares/shop', { as: 'bob', body: { lists: [], instance: 'edit', page: false } })).status).toBe(200);
  expect((await world.api('PUT', '/api/shares/notes', { as: 'alice', body: { lists: [], instance: 'view', page: false } })).status).toBe(200);
  alice = accessFor(world, 'alice', ALL).accessToken;
  bob = accessFor(world, 'bob', ALL, { name: 'Bob\'s app' }).accessToken;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await world.close();
});
afterAll(removeTempDirs);

interface Result {
  content: { type: string; text: string }[];
  structuredContent: any;
  isError?: true;
}

/** tools/call in the modern era, as a vendor sends it; `rawArgs` is the arguments' JSON as sent. */
async function tool(name: string, args: Record<string, unknown> = {}, token = alice, rawArgs?: string): Promise<Result> {
  const meta = JSON.stringify({ 'io.modelcontextprotocol/protocolVersion': MODERN_VERSION, 'io.modelcontextprotocol/clientCapabilities': {} });
  const res = await world.hub.shellApp.request(`${BASE}/api/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': 'tools/call', 'mcp-name': name },
    body: `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":${JSON.stringify(name)},"arguments":${rawArgs ?? JSON.stringify(args)},"_meta":${meta}}}`,
  });
  const body = (await res.json()) as { result?: Result; error?: unknown };
  expect(res.status, JSON.stringify(body)).toBe(200);
  expect(body.result, JSON.stringify(body)).toBeDefined();
  const result = body.result!;
  // No payload is larger than the cap.
  expect(jsonChars(result.structuredContent)).toBeLessThanOrEqual(RESULT_MAX_CHARS);
  return result;
}

/** The text of a result between its markers, parsed; null when it has no markers. */
function between(result: Result): unknown {
  const lines = result.content[0]!.text.split('\n');
  const open = /^\[board-data ([A-Za-z0-9_-]{12})\]$/.exec(lines[0] ?? '');
  if (!open) return null;
  expect(lines[2]).toBe(`[/board-data ${open[1]}]`);
  expect(lines[3]).toBe(BOARD_DATA_NOTE);
  return JSON.parse(lines[1]!);
}

const errorOf = (result: Result) => {
  expect(result.isError, JSON.stringify(result)).toBe(true);
  return result.structuredContent.error as { code: string; message: string };
};

describe('list_tiles', () => {
  it('lists the person\'s own tiles with their shares, and what others share with them', async () => {
    expect((await tool('write_tile_data', { tile: 'todo', data: { items: [] }, base: null })).isError).toBeUndefined();
    const result = await tool('list_tiles');
    expect(between(result)).toEqual(result.structuredContent);
    const { tiles, shared_with_me, left_out } = result.structuredContent;
    expect(left_out).toBe(0);
    expect(tiles.map((t: { tile: string }) => t.tile)).toEqual(['todo', 'extra', 'more', 'notes']);
    expect(tiles[0]).toEqual({ tile: 'todo', title: 'Todo', description: 'What to do', kind: 'tile', on_board: true, has_data: true, shared: null });
    expect(tiles.find((t: { tile: string }) => t.tile === 'notes')).toEqual({
      tile: 'notes',
      title: 'Notes',
      description: '',
      kind: 'tile',
      on_board: false,
      has_data: false,
      shared: { lists: [], everyone_on_server: true, public_link: false, page: false, others_can_edit: false, written_by_push: false },
    });
    expect(shared_with_me).toEqual([{ tile: '@bob/shop', title: 'Shop', description: 'Bob\'s list', owner: { handle: 'bob', name: 'Bob Example' }, access: 'edit' }]);
    // In the account's language.
    server().db.prepare(`UPDATE users SET language = 'de' WHERE id = '${idFor('alice')}'`).run();
    expect((await tool('list_tiles')).structuredContent.tiles[0].title).toBe('Aufgaben');
  });
});

describe('read_tile_data', () => {
  it('reads an own tile with its data notes, and a part of it by pointer and page', async () => {
    const items = Array.from({ length: 30 }, (_, i) => ({ title: `item ${i}`, done: i % 2 === 0 }));
    const written = await tool('write_tile_data', { tile: 'todo', data: { items }, base: null });
    const updatedAt = written.structuredContent.updated_at;
    const read = await tool('read_tile_data', { tile: 'todo' });
    expect(read.structuredContent).toEqual({
      tile: 'todo',
      about: { title: 'Todo', description: 'What to do', data_notes: 'Data: { "items": [{ "title": string, "done": boolean }] }' },
      updated_at: updatedAt,
      changed_by: null,
      data: { items },
    });
    expect(between(read)).toEqual(read.structuredContent);
    const part = await tool('read_tile_data', { tile: 'todo', pointer: '/items', offset: 10, limit: 5 });
    expect(part.structuredContent.part).toEqual({ pointer: '/items', offset: 10, returned: 5, total: 30 });
    expect(part.structuredContent.data).toEqual(items.slice(10, 15));
    expect((await tool('read_tile_data', { tile: 'todo', pointer: '/items/3/title' })).structuredContent.data).toBe('item 3');
    expect(errorOf(await tool('read_tile_data', { tile: 'todo', pointer: '/nope' })).code).toBe('invalid_pointer');
    // A tile with nothing stored, and one that does not exist.
    expect((await tool('read_tile_data', { tile: 'notes' })).structuredContent).toMatchObject({ updated_at: null, data: null, about: { data_notes: null } });
    expect(errorOf(await tool('read_tile_data', { tile: 'ghost' })).code).toBe('unknown_widget');
    expect(errorOf(await tool('read_tile_data', { tile: 'Not A Tile' })).code).toBe('invalid_arguments');
  });

  it('reads a tile another person shares, and its own reference as its own tile', async () => {
    expect((await tool('write_tile_data', { tile: '@bob/shop', data: { list: ['bread'] }, base: null })).isError).toBeUndefined();
    const read = await tool('read_tile_data', { tile: '@bob/shop' });
    expect(read.structuredContent).toMatchObject({ tile: '@bob/shop', about: { title: 'Shop', description: 'Bob\'s list', data_notes: null }, data: { list: ['bread'] } });
    // The change is recorded as Alice's, as for her assistant's run.
    expect(read.structuredContent.changed_by).toEqual({ handle: 'alice', name: 'Alice Example' });
    expect((await tool('read_tile_data', { tile: '@alice/todo' })).structuredContent).toMatchObject({ tile: 'todo', about: { title: 'Todo' } });
    expect(errorOf(await tool('read_tile_data', { tile: '@bob/secret' })).code).toBe('not_found');
  });

  it('1 MB of data comes as its outline, and a part of it as data', async () => {
    const items = Array.from({ length: 4500 }, (_, i) => ({ id: i, text: 't'.repeat(200) }));
    await world.hub.context.store.write(idFor('alice'), 'todo', JSON.stringify({ items, owner: 'alice' }));
    const read = await tool('read_tile_data', { tile: 'todo' });
    expect(read.structuredContent.data).toBeUndefined();
    expect(read.structuredContent.too_large).toMatchObject({
      chars: expect.any(Number),
      outline: { type: 'object', keys: 2, fields: { items: { type: 'array', length: 4500 }, owner: { type: 'string' } } },
      how: expect.stringContaining('pointer'),
    });
    expect(read.structuredContent.too_large.chars).toBeGreaterThan(900_000);
    const page = await tool('read_tile_data', { tile: 'todo', pointer: '/items', offset: 4490, limit: 50 });
    expect(page.structuredContent.part).toEqual({ pointer: '/items', offset: 4490, returned: 10, total: 4500 });
    expect(page.structuredContent.data).toHaveLength(10);
    // 200 items of that size do not fit: their outline.
    expect((await tool('read_tile_data', { tile: 'todo', pointer: '/items', limit: 200 })).structuredContent.too_large.outline).toMatchObject({ type: 'array', length: 200 });
  });
});

describe('write_tile_data', () => {
  it('needs the base it read, and gives the current data on a conflict', async () => {
    const first = await tool('write_tile_data', { tile: 'todo', data: { items: ['a'] }, base: null });
    expect(first.structuredContent).toEqual({ tile: 'todo', updated_at: expect.any(String) });
    // A confirmation is plain JSON.
    expect(JSON.parse(first.content[0]!.text)).toEqual(first.structuredContent);
    // Someone changed it meanwhile.
    expect((await world.api('PUT', `/api/data/todo?base=${encodeURIComponent(first.structuredContent.updated_at)}`, { as: 'alice', body: { items: ['a', 'b'] } })).status).toBe(200);
    const stale = await tool('write_tile_data', { tile: 'todo', data: { items: ['a', 'c'] }, base: first.structuredContent.updated_at });
    expect(stale.isError).toBe(true);
    expect(stale.structuredContent).toEqual({ error: 'changed', current: { updated_at: expect.any(String), data: { items: ['a', 'b'] } } });
    expect(between(stale)).toEqual(stale.structuredContent);
    const again = await tool('write_tile_data', { tile: 'todo', data: { items: ['a', 'b', 'c'] }, base: stale.structuredContent.current.updated_at });
    expect(again.isError).toBeUndefined();
    expect(JSON.parse((await world.hub.context.store.get(idFor('alice'), 'todo'))!.json)).toEqual({ items: ['a', 'b', 'c'] });
    expect(errorOf(await tool('write_tile_data', { tile: 'todo', data: 1, base: 'yesterday' })).code).toBe('invalid_base');
    expect(errorOf(await tool('write_tile_data', { tile: 'todo', base: null })).code).toBe('invalid_arguments');
  });

  it('writes a tile shared to edit, and not one shared to view', async () => {
    expect((await tool('write_tile_data', { tile: '@bob/shop', data: { list: ['milk'] }, base: null })).structuredContent).toEqual({ tile: '@bob/shop', updated_at: expect.any(String) });
    expect(JSON.parse((await world.hub.context.store.get(idFor('bob'), 'shop'))!.json)).toEqual({ list: ['milk'] });
    const view = errorOf(await tool('write_tile_data', { tile: '@alice/notes', data: { text: 'x' }, base: null }, bob));
    expect(view.code).toBe('read_only');
    expect(await world.hub.context.store.get(idFor('alice'), 'notes')).toBeNull();
  });
});

describe('Today', () => {
  it('sets, replaces, refuses a fifth, removes, and reads', async () => {
    const set = await tool('set_today_entry', { tile: 'todo', reason: 'Shopping', until: until() });
    expect(set.structuredContent.entries).toEqual([{ tile: 'todo', reason: 'Shopping', until: expect.any(String), placed_by: 'assistant', at: expect.any(String) }]);
    expect(between(set)).toEqual(set.structuredContent);
    // The same tile again is replaced, in its place.
    const replaced = await tool('set_today_entry', { tile: 'todo', reason: 'Groceries', until: until(2) });
    expect(replaced.structuredContent.entries.map((e: { reason: string }) => e.reason)).toEqual(['Groceries']);
    await tool('set_today_entry', { tile: '@bob/shop', reason: 'Bob\'s list', until: until() });
    await tool('set_today_entry', { tile: 'extra', reason: 'x', until: until() });
    const front = await tool('set_today_entry', { tile: 'more', reason: 'first', until: until(), first: true });
    expect(front.structuredContent.entries.map((e: { tile: string }) => e.tile)).toEqual(['more', 'todo', '@bob/shop', 'extra']);
    const full = errorOf(await tool('set_today_entry', { tile: 'notes', reason: 'one more', until: until() }));
    expect(full.code).toBe('today_full');
    // A tile already in Today can still be changed.
    expect((await tool('set_today_entry', { tile: 'extra', reason: 'y', until: until() })).isError).toBeUndefined();
    const removed = await tool('remove_today_entry', { tile: '@bob/shop' });
    expect(removed.structuredContent.entries.map((e: { tile: string }) => e.tile)).toEqual(['more', 'todo', 'extra']);
    expect(errorOf(await tool('remove_today_entry', { tile: '@bob/shop' })).code).toBe('not_in_now');
    expect(errorOf(await tool('set_today_entry', { tile: 'ghost', reason: 'x', until: until() })).code).toBe('unknown_widget');
    expect(errorOf(await tool('set_today_entry', { tile: 'todo', reason: 'x', until: 'tomorrow' })).code).toBe('invalid_arguments');

    const note = await tool('set_today_note', { text: 'Rain at four', until: until() });
    expect(note.structuredContent).toEqual({ note: { text: 'Rain at four', until: expect.any(String), by: 'assistant' } });
    const today = await tool('read_today');
    expect(today.structuredContent).toEqual({
      entries: [expect.objectContaining({ tile: 'more' }), expect.objectContaining({ tile: 'todo' }), expect.objectContaining({ tile: 'extra' })],
      note: { text: 'Rain at four', until: expect.any(String), by: 'assistant' },
      lines: [],
    });
    expect((await tool('remove_today_note')).structuredContent).toEqual({ removed: true });
    expect(errorOf(await tool('remove_today_note')).code).toBe('no_note');
    expect((await tool('read_today')).structuredContent.note).toBeNull();
  });
});

describe('routines', () => {
  it('a proposal waits for the person, marked as an app\'s', async () => {
    const proposed = await tool('propose_routine', {
      title: 'Morning',
      prompt: 'Look at my calendar.',
      schedule: { kind: 'daily', times: ['07:00'], days: ['mon', 'tue'] },
      tile: 'todo',
      quiet: false,
    });
    expect(proposed.structuredContent).toEqual({ id: expect.any(String), title: 'Morning', waits_for_the_person: true });
    const stored = (await world.api<{ routines: Routine[] }>('GET', '/api/routines', { as: 'alice' })).body.routines;
    expect(stored).toEqual([expect.objectContaining({ id: proposed.structuredContent.id, approved: false, proposedRun: APP_PROPOSED, widget: 'todo', quiet: false })]);
    const list = await tool('list_routines');
    expect(list.structuredContent).toMatchObject({
      timezone: expect.any(String),
      runs_today: 0,
      daily_limit: expect.any(Number),
      routines: [
        {
          id: proposed.structuredContent.id,
          title: 'Morning',
          prompt: 'Look at my calendar.',
          schedule: { kind: 'daily', times: ['07:00'], days: ['mon', 'tue'] },
          enabled: true,
          approved: false,
          tile: 'todo',
          last_run: null,
        },
      ],
    });
    expect(between(list)).toEqual(list.structuredContent);
    expect(errorOf(await tool('propose_routine', { title: 'X', prompt: 'p', schedule: { kind: 'every', minutes: 5 } })).code).toBe('invalid_arguments');
    expect(errorOf(await tool('propose_routine', { title: 'X', prompt: 'p', schedule: { kind: 'daily', times: ['07:00'] }, approved: true })).code).toBe('invalid_arguments');
  });
});

describe('the assistant', () => {
  let runner: EventStream;
  const runTriggers = () => runner.events.filter((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run').map((e) => e.data as Record<string, any>);
  const nextRun = async (count: number) => {
    await waitFor(() => (runTriggers().length >= count ? true : undefined));
    return runTriggers()[count - 1]!;
  };
  const end = (run: string, text: string) => world.api('POST', `/api/workspace/runs/${run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text, error: null, commit: null }] } });

  beforeEach(async () => {
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
    runner = await world.runner('alice');
  });

  it('answers within the wait, marked as the app\'s on the board', async () => {
    const pending = tool('ask_assistant', { message: 'What is on my list?', wait_seconds: 20 });
    const trigger = await nextRun(1);
    expect(trigger).toMatchObject({ mode: 'assistant', origin: 'chat' });
    expect(trigger.prompt).toContain('"Test app"');
    expect(trigger.prompt).toContain('What is on my list?');
    expect((await end(trigger.run, 'Milk and bread.')).status).toBe(200);
    const result = await pending;
    expect(result.structuredContent).toEqual({ run: trigger.run, status: 'done', answer: 'Milk and bread.' });
    expect(between(result)).toEqual(result.structuredContent);
    const chat = (await world.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as: 'alice' })).body;
    expect(chat.messages.find((m) => m.role === 'user')).toMatchObject({ text: 'What is on my list?', app: 'Test app' });
  });

  it('reads nothing of what others show the person of their notes, which the person\'s own message does', async () => {
    const shown = async (trigger: Record<string, any>) => {
      const answer = await world.api('GET', '/api/workspace/shown-notes', { headers: { authorization: `Bearer ${trigger.runToken}` } });
      await end(trigger.run, 'Done.');
      return [answer.status, answer.body.error?.code ?? answer.body];
    };
    await tool('ask_assistant', { message: 'What does Bob show me?', wait_seconds: 0 });
    expect(await shown(await nextRun(1))).toEqual([403, 'board_chat_only']);
    expect((await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'What does Bob show me?', conversation: 'assistant' } })).status).toBeLessThan(300);
    expect(await shown(await nextRun(2))).toEqual([200, { from: [] }]);
  });

  it('is read by poll, the same key gives the same run, and a long answer is cut', async () => {
    const asked = await tool('ask_assistant', { message: 'Write me a long story', key: 'story-0001', wait_seconds: 0 });
    expect(asked.structuredContent).toEqual({ run: expect.stringMatching(/^run_/), status: expect.stringMatching(/^(queued|running)$/) });
    const run = asked.structuredContent.run as string;
    // The same key again, while the run is going: the same run, not a second message, not busy.
    const again = await tool('ask_assistant', { message: 'Write me a long story', key: 'story-0001', wait_seconds: 0 });
    expect(again.structuredContent.run).toBe(run);
    // Another message while it runs: Rule R for messages.
    expect(errorOf(await tool('ask_assistant', { message: 'And another', wait_seconds: 0 })).code).toBe('assistant_busy');
    expect((await tool('get_assistant_reply', { run, wait_seconds: 0 })).structuredContent).toEqual({ run, status: expect.stringMatching(/^(queued|running)$/) });
    const trigger = await nextRun(1);
    expect(trigger.run).toBe(run);
    expect((await end(run, 'x'.repeat(100_000))).status).toBe(200);
    const reply = await tool('get_assistant_reply', { run });
    expect(reply.structuredContent.status).toBe('done');
    expect(reply.structuredContent.answer).toHaveLength(ANSWER_MAX_CHARS + ANSWER_CUT.length);
    expect(reply.structuredContent.answer.endsWith(ANSWER_CUT)).toBe(true);
    expect(runTriggers()).toHaveLength(1);
    // Another grant's same key is another message.
    const other = accessFor(world, 'alice', ALL).accessToken;
    const fresh = await tool('ask_assistant', { message: 'Write me a long story', key: 'story-0001', wait_seconds: 0 }, other);
    expect(fresh.structuredContent.run).not.toBe(run);
  });

  it('refuses commands, a board without a workspace, an offline one, and runs typed on the board', async () => {
    expect(errorOf(await tool('ask_assistant', { message: '/model opus' })).code).toBe('commands_on_board_only');
    expect(errorOf(await tool('ask_assistant', { message: '   ' })).code).toBe('empty_message');
    // Bob's workspace is not connected.
    expect(errorOf(await tool('ask_assistant', { message: 'hi', wait_seconds: 0 }, bob)).code).toBe('workspace_offline');
    server().db.prepare(`UPDATE users SET workspace_mode = 'hub' WHERE id = '${idFor('bob')}'`).run();
    expect(errorOf(await tool('ask_assistant', { message: 'hi', wait_seconds: 0 }, bob)).code).toBe('no_workspace');
    // A message the person typed on the board is not the app's to read.
    const typed = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'hello', conversation: 'assistant' } });
    expect(typed.status).toBe(202);
    expect(errorOf(await tool('get_assistant_reply', { run: typed.body.run.id, wait_seconds: 0 })).code).toBe('unknown_run');
    expect(errorOf(await tool('get_assistant_reply', { run: 'run_doesnotexist1', wait_seconds: 0 })).code).toBe('unknown_run');
  });

  it('answers only the grant that sent the message: another app of the same account gets unknown_run', async () => {
    const asked = await tool('ask_assistant', { message: 'Mine', wait_seconds: 0 });
    const run = asked.structuredContent.run as string;
    const other = accessFor(world, 'alice', ALL, { name: 'Other app' }).accessToken;
    expect(errorOf(await tool('get_assistant_reply', { run, wait_seconds: 0 }, other)).code).toBe('unknown_run');
    expect((await end((await nextRun(1)).run, 'Yours.')).status).toBe(200);
    expect(errorOf(await tool('get_assistant_reply', { run, wait_seconds: 0 }, other)).code).toBe('unknown_run');
    expect((await tool('get_assistant_reply', { run, wait_seconds: 0 })).structuredContent).toEqual({ run, status: 'done', answer: 'Yours.' });
  });

  it('gives no answer to an app whose access ended while it waited', async () => {
    const own = accessFor(world, 'alice', ALL);
    const pending = tool('ask_assistant', { message: 'Tell me a secret', wait_seconds: 20 }, own.accessToken);
    const trigger = await nextRun(1);
    expect(oauthOf(world).removeGrant(idFor('alice'), own.grant)).toBe(true);
    expect((await end(trigger.run, 'The secret.')).status).toBe(200);
    const result = await pending;
    expect(errorOf(result).code).toBe('invalid_token');
    expect(JSON.stringify(result)).not.toContain('The secret.');
  });

  it(`takes at most ${ASKS_PER_HOUR} messages an hour of an account's apps`, async () => {
    // Bob's workspace is not connected: every message is taken, and refused after.
    for (let i = 0; i < ASKS_PER_HOUR; i += 1) expect(errorOf(await tool('ask_assistant', { message: `hi ${i}`, wait_seconds: 0 }, bob)).code).toBe('workspace_offline');
    const over = errorOf(await tool('ask_assistant', { message: 'one more', wait_seconds: 0 }, bob));
    expect(over.code).toBe('too_many_messages');
    // Another app of his is the same account; Alice's apps are not.
    expect(errorOf(await tool('ask_assistant', { message: 'one more', wait_seconds: 0 }, accessFor(world, 'bob', ALL).accessToken)).code).toBe('too_many_messages');
    expect((await tool('ask_assistant', { message: 'hi', wait_seconds: 0 })).isError).toBeUndefined();
  });

  it(`holds a call at most ${MAX_WAIT_SECONDS} seconds in all: a slow wake leaves the wait for the answer only what is left`, async () => {
    const wakes: (number | undefined)[] = [];
    const waits: number[] = [];
    vi.spyOn(server().sleep, 'awake').mockImplementation(async (_user, _reason, waitMs) => {
      wakes.push(waitMs);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return true;
    });
    vi.spyOn(server().mcpWaits!, 'wait').mockImplementation(async (_user, _run, ms) => {
      waits.push(ms);
      return 'timeout';
    });
    const started = Date.now();
    const result = await tool('ask_assistant', { message: 'Slowly', wait_seconds: MAX_WAIT_SECONDS });
    expect(result.structuredContent).toEqual({ run: expect.stringMatching(/^run_/), status: expect.stringMatching(/^(queued|running)$/) });
    // The wake was given what the call had, and the wait what the wake left of it.
    expect(wakes).toHaveLength(1);
    expect(wakes[0]).toBeLessThanOrEqual(MAX_WAIT_SECONDS * 1000);
    expect(wakes[0]).toBeGreaterThan(MAX_WAIT_SECONDS * 1000 - 1000);
    expect(waits).toHaveLength(1);
    expect(1500 + waits[0]!).toBeLessThanOrEqual(MAX_WAIT_SECONDS * 1000);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('refuses a message while the workspace is still waking when the call\'s time is up, and posts it never', async () => {
    vi.spyOn(server().sleep, 'awake').mockImplementation(async () => false);
    vi.spyOn(server().sleep, 'state').mockReturnValue('waking');
    const result = errorOf(await tool('ask_assistant', { message: 'Too early', key: 'early-0001', wait_seconds: 10 }));
    expect(result.code).toBe('workspace_waking');
    expect(result.message).toBe('the workspace is waking up; try again in a moment');
    vi.restoreAllMocks();
    const chat = (await world.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as: 'alice' })).body;
    expect(chat.messages.filter((m) => m.role === 'user')).toEqual([]);
    expect(runTriggers()).toEqual([]);
  });
});

describe('Rule R, end to end', () => {
  beforeEach(async () => {
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
    await world.runner('alice');
  });

  it('a routine\'s run holds a shared own tile and a tile others share, not Today', async () => {
    const made = await world.api<Routine>('POST', '/api/routines', { as: 'alice', body: { title: 'Morning', prompt: 'Look.', schedule: { kind: 'daily', times: ['07:00'] } } });
    server().chat.startRoutine(await world.records('alice'), { id: made.body.id, title: 'Morning', prompt: 'Look.', quiet: true }, 'claude');
    await waitFor(() => (server().chat.runningRuns(idFor('alice')).length > 0 ? true : undefined));
    const shared = await tool('write_tile_data', { tile: 'notes', data: { text: 'hi' }, base: null });
    expect(errorOf(shared).code).toBe('held_by_run');
    expect(shared.content[0]!.text).toBe(`${HELD_BY_RUN} [held_by_run]`);
    expect(errorOf(await tool('read_tile_data', { tile: '@bob/shop' })).code).toBe('held_by_run');
    expect(errorOf(await tool('ask_assistant', { message: 'hi', wait_seconds: 0 })).code).toBe('assistant_busy');
    expect((await tool('write_tile_data', { tile: 'todo', data: { a: 1 }, base: null })).isError).toBeUndefined();
    expect((await tool('set_today_entry', { tile: 'todo', reason: 'x', until: until() })).isError).toBeUndefined();
    expect((await tool('list_tiles')).isError).toBeUndefined();
  });

  it('a run or a "Check" of a page account she manages holds every tool, before it starts; initialize and tools/list are answered', async () => {
    expect((await tool('write_tile_data', { tile: 'todo', data: { a: 1 }, base: null })).isError).toBeUndefined();
    // Without a run of the club's, this is no run of this grant's.
    const run = 'run_doesnotexist1';
    expect(errorOf(await tool('get_assistant_reply', { run, wait_seconds: 0 })).code).toBe('unknown_run');
    expect(server().accounts.createPageAccount('club', 'Club Example', idFor('alice'), 5).ok).toBe(true);
    const calls: [string, Record<string, unknown>][] = [
      ['list_tiles', {}],
      ['read_tile_data', { tile: 'todo' }],
      ['write_tile_data', { tile: 'todo', data: { a: 2 }, base: null }],
      ['read_today', {}],
      ['set_today_entry', { tile: 'todo', reason: 'look', until: until() }],
      ['remove_today_entry', { tile: 'todo' }],
      ['set_today_note', { text: 'x', until: until() }],
      ['remove_today_note', {}],
      ['list_routines', {}],
      ['propose_routine', { title: 'x', prompt: 'y', schedule: { kind: 'every', minutes: 60 } }],
      ['ask_assistant', { message: 'hi', wait_seconds: 0 }],
      ['get_assistant_reply', { run, wait_seconds: 0 }],
    ];
    expect(new Set(calls.map(([name]) => name)).size).toBe(TOOLS.length);
    const held = async (what: string) => {
      expect(server().chat.runningRuns(idFor('alice'))).toEqual([]);
      for (const [name, args] of calls) {
        const result = await tool(name, args);
        expect(errorOf(result).code, `${what}: ${name}`).toBe('held_by_run');
        expect(result.content[0]!.text).toBe(`${PAUSED_BY_MANAGED_RUN} [held_by_run]`);
      }
      expect(JSON.parse((await world.hub.context.store.get(idFor('alice'), 'todo'))!.json)).toEqual({ a: 1 });
      expect(server().routines.list(await world.records('alice')).routines).toEqual([]);
    };
    // A run of the club's that is running, as a hub that starts finds it.
    const clubs = aRun('run_clubChat00001', { status: 'running', endedAt: null });
    await keptIn(world).keep(idFor('club'), clubs);
    await server().chat.load();
    await held('a run');
    // The handshake and the list of tools are no call to the board.
    const rpc = async (method: string, params: Record<string, unknown>) => {
      const res = await world.hub.shellApp.request(`${BASE}/api/mcp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${alice}`, 'content-type': 'application/json', 'mcp-protocol-version': '2025-06-18' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as any).result;
    };
    expect((await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } })).protocolVersion).toBe('2025-06-18');
    expect((await rpc('tools/list', {})).tools).toHaveLength(TOOLS.length);
    expect(await server().chat.cancel(idFor('club'), clubs.id)).toMatchObject({ ok: true, run: { status: 'cancelled' } });
    expect((await tool('read_tile_data', { tile: 'todo' })).isError).toBeUndefined();
    await world.runner('club');
    expect(server().checks.start(await world.records('club'), 'claude').ok).toBe(true);
    await held('a "Check"');
  });

  it('a builder\'s run holds the note and a tile others share', async () => {
    expect((await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Build a clock', conversation: 'builder' } })).status).toBe(202);
    await waitFor(() => (server().chat.runningRuns(idFor('alice')).length > 0 ? true : undefined));
    expect(errorOf(await tool('set_today_note', { text: 'x', until: until() })).code).toBe('held_by_run');
    expect(errorOf(await tool('write_tile_data', { tile: '@bob/shop', data: {}, base: null })).code).toBe('held_by_run');
    expect((await tool('write_tile_data', { tile: 'notes', data: { text: 'hi' }, base: null })).isError).toBeUndefined();
    expect((await tool('read_today')).isError).toBeUndefined();
  });
});

describe('arguments nested too deep', () => {
  it(`are refused as invalid_arguments past ${ARGS_DEPTH_MAX} levels, and data nested less is written`, async () => {
    const depth = 200_000;
    const deep = await tool('write_tile_data', {}, alice, `{"tile":"todo","base":null,"data":${'['.repeat(depth)}1${']'.repeat(depth)}}`);
    expect(errorOf(deep).code).toBe('invalid_arguments');
    expect(await world.hub.context.store.get(idFor('alice'), 'todo')).toBeNull();
    // The arguments are a level, so data may have one fewer.
    const over = ARGS_DEPTH_MAX;
    expect(errorOf(await tool('write_tile_data', {}, alice, `{"tile":"todo","base":null,"data":${'['.repeat(over)}1${']'.repeat(over)}}`)).code).toBe('invalid_arguments');
    const fits = ARGS_DEPTH_MAX - 1;
    expect((await tool('write_tile_data', {}, alice, `{"tile":"todo","base":null,"data":${'['.repeat(fits)}1${']'.repeat(fits)}}`)).isError).toBeUndefined();
  });
});

describe('the input schemas', () => {
  /** What a JSON Schema validator says, for the parts of JSON Schema the tools use. */
  function valid(schema: Record<string, any>, value: unknown): boolean {
    if (schema.oneOf) return (schema.oneOf as Record<string, any>[]).filter((s) => valid(s, value)).length === 1;
    if ('const' in schema && value !== schema.const) return false;
    if (schema.enum && !schema.enum.includes(value)) return false;
    if (schema.type !== undefined) {
      const types: string[] = [schema.type].flat();
      const is = (type: string) =>
        type === 'null' ? value === null
        : type === 'array' ? Array.isArray(value)
        : type === 'object' ? typeof value === 'object' && value !== null && !Array.isArray(value)
        : type === 'integer' ? Number.isInteger(value)
        : typeof value === type;
      if (!types.some(is)) return false;
    }
    if (typeof value === 'string') {
      if (schema.minLength !== undefined && value.length < schema.minLength) return false;
      if (schema.maxLength !== undefined && value.length > schema.maxLength) return false;
      if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) return false;
      if (schema.format === 'date-time' && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/.test(value)) return false;
    }
    if (typeof value === 'number') {
      if (schema.minimum !== undefined && value < schema.minimum) return false;
      if (schema.maximum !== undefined && value > schema.maximum) return false;
    }
    if (Array.isArray(value)) {
      if (schema.minItems !== undefined && value.length < schema.minItems) return false;
      if (schema.maxItems !== undefined && value.length > schema.maxItems) return false;
      if (schema.items && !value.every((item) => valid(schema.items, item))) return false;
    }
    if (typeof value === 'object' && value !== null && !Array.isArray(value) && schema.properties) {
      const record = value as Record<string, unknown>;
      if ((schema.required ?? []).some((key: string) => !(key in record))) return false;
      for (const [key, item] of Object.entries(record)) {
        const property = schema.properties[key];
        if (!property) {
          if (schema.additionalProperties === false) return false;
        } else if (!valid(property, item)) return false;
      }
    }
    return true;
  }

  const t = until();
  const SAMPLES: Record<string, [unknown, boolean][]> = {
    list_tiles: [[{}, true], [{ x: 1 }, false]],
    read_tile_data: [
      [{ tile: 'todo' }, true],
      [{ tile: '@bob/shop', pointer: '/a', offset: 0, limit: 200 }, true],
      [{ tile: 'Todo' }, false],
      [{ tile: 'todo', limit: 201 }, false],
      [{ tile: 'todo', offset: -1 }, false],
      [{ tile: 'todo', offset: 1.5 }, false],
      [{ tile: 'todo', pointer: 'x'.repeat(501) }, false],
      [{}, false],
    ],
    write_tile_data: [
      [{ tile: 'todo', data: { a: [1, null] }, base: null }, true],
      [{ tile: 'todo', data: null, base: '2026-01-01T00:00:00.000Z' }, true],
      [{ tile: 'todo', data: 1 }, false],
      [{ tile: 'todo', data: 1, base: 5 }, false],
      [{ tile: '@x', data: 1, base: null }, false],
    ],
    read_today: [[{}, true], [{ a: 1 }, false]],
    set_today_entry: [
      [{ tile: 'todo', reason: '', until: t }, true],
      [{ tile: '@bob/shop', reason: 'r', until: '2026-12-24T18:00:00+01:00', first: true }, true],
      [{ tile: 'todo', reason: 'r'.repeat(81), until: t }, false],
      [{ tile: 'todo', reason: 'r', until: 'tomorrow' }, false],
      [{ tile: 'todo', reason: 'r' }, false],
      [{ tile: 'todo', reason: 'r', until: t, first: 'yes' }, false],
    ],
    remove_today_entry: [[{ tile: 'todo' }, true], [{ tile: '' }, false], [{}, false]],
    set_today_note: [
      [{ text: 'Rain', until: t }, true],
      [{ text: '', until: t }, false],
      [{ text: 'x'.repeat(121), until: t }, false],
    ],
    remove_today_note: [[{}, true], [{ text: 'x' }, false]],
    list_routines: [[{}, true], [{ all: true }, false]],
    propose_routine: [
      [{ title: 'M', prompt: 'p', schedule: { kind: 'daily', times: ['07:00', '23:59'] } }, true],
      [{ title: 'M', prompt: 'p', schedule: { kind: 'every', minutes: 15 }, tile: 'todo', wants_write: ['notes'], quiet: true }, true],
      [{ title: 'M', prompt: 'p', schedule: { kind: 'every', minutes: 14 } }, false],
      [{ title: 'M', prompt: 'p', schedule: { kind: 'daily', times: ['24:00'] } }, false],
      [{ title: 'M', prompt: 'p', schedule: { kind: 'daily', times: [] } }, false],
      [{ title: 'M', prompt: 'p', schedule: { kind: 'daily', times: ['07:00'], days: ['someday'] } }, false],
      [{ title: 'M', prompt: 'p', schedule: { kind: 'daily', times: ['07:00'], minutes: 15 } }, false],
      [{ title: 'M', prompt: 'p', schedule: { kind: 'monthly' } }, false],
      [{ title: 'x'.repeat(61), prompt: 'p', schedule: { kind: 'every', minutes: 15 } }, false],
      [{ title: 'M', prompt: 'p', schedule: { kind: 'every', minutes: 15 }, tile: '@bob/shop' }, false],
      [{ title: 'M', prompt: 'p', schedule: { kind: 'every', minutes: 15 }, approved: true }, false],
    ],
    ask_assistant: [
      [{ message: 'hi' }, true],
      [{ message: 'hi', key: 'abcdefgh', wait_seconds: 55 }, true],
      [{ message: '' }, false],
      [{ message: 'x'.repeat(8001) }, false],
      [{ message: 'hi', key: 'short' }, false],
      [{ message: 'hi', wait_seconds: 56 }, false],
      [{ message: 'hi', wait_seconds: 1.5 }, false],
    ],
    get_assistant_reply: [
      [{ run: 'run_abcdefgh' }, true],
      [{ run: 'run_abcdefgh', wait_seconds: 0 }, true],
      [{ run: 'abc' }, false],
      [{}, false],
    ],
  };

  it('the zod validators say what the JSON Schemas say', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual(TOOLS.map((tool) => tool.name).sort());
    for (const tool of TOOLS) {
      for (const [args, expected] of SAMPLES[tool.name]!) {
        const label = `${tool.name} ${JSON.stringify(args).slice(0, 120)}`;
        expect(valid(tool.inputSchema as Record<string, any>, args), `schema: ${label}`).toBe(expected);
        expect(tool.args.safeParse(args).success, `zod: ${label}`).toBe(expected);
      }
    }
  });
});
