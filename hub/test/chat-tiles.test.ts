// Tile chats: a chat with the assistant for one tile (or a folder and its tiles), opened and
// removed on the board. Its own messages and agent session, a first prompt that names the tile, the
// one queue of the account's assistant runs, a tile's routines in its chat (opened by the first report
// they keep), the other routines in the conversation "Routines" and none in the board's, a removal that leaves
// nothing behind (its runs cancelled or stopped, its files deleted, also when it comes while a message
// waits for the workspace's wake), `bin/board suggest` from it, and a run token whose stored
// conversation is not known never has the builder's rights. The first prompt goes with the first run
// that really starts, and never names a tile that is not on the board.

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QUEUE_MAX } from '../src/chat.ts';
import { TILE_CHATS_MAX } from '../src/shared/types.ts';
import type { ChatResponse, PostMessageResponse, TileChatsResponse } from '../src/shared/types.ts';
import { boardFiles, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { createWorld, REPORT, type World } from './world.ts';

let world: World;
let runner: EventStream;
const EXTRA = { 'widgets/extra/index.html': '<!doctype html><p>extra</p>', 'widgets/extra/widget.json': JSON.stringify({ version: 1, title: 'Extra' }) };

beforeEach(async () => {
  world = await createWorld({ triggerTimeoutMs: 400, routineTickMs: 0 });
  for (const handle of ['alice', 'bob']) world.addUser(handle);
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
  expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
  runner = await world.runner('alice');
  const board = JSON.stringify({
    version: 1,
    title: 'Snapshot board',
    // A folder whose key is its cover tile's name, as the rewrite of a main tile makes it, and a tile on its own.
    pinned: [
      { folder: 'todo', groupTitle: 'Daily things', cover: 'todo', x: 0, y: 0, w: 4, h: 3, subTiles: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }, { widget: 'extra', x: 4, y: 0, w: 4, h: 3 }] },
      { widget: 'notes', x: 4, y: 0, w: 4, h: 3 },
    ],
  });
  expect((await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit: 'abc1234', files: boardFiles({ 'board.json': board, ...EXTRA }) } })).status).toBe(200);
});
afterEach(() => world.close());
afterAll(removeTempDirs);

const server = () => world.hub.context.server!;
const open = (widget: string, title?: string, as = 'alice') => world.api<{ tileChat: { conversation: string; title: string } }>('POST', '/api/chat/tiles', { as, body: { widget, ...(title ? { title } : {}) } });
const list = async (as = 'alice') => (await world.api<TileChatsResponse>('GET', '/api/chat/tiles', { as })).body.tileChats;
const remove = (widget: string, as = 'alice') => world.api('DELETE', `/api/chat/tiles/${widget}`, { as });
const send = (text: string, conversation: string, as = 'alice') => world.api<PostMessageResponse>('POST', '/api/chat/messages', { as, body: { text, conversation } });
const chat = async (conversation: string, as = 'alice') => world.api<ChatResponse>('GET', `/api/chat?conversation=${encodeURIComponent(conversation)}`, { as });
const events = (run: string, list: unknown[]) => world.api('POST', `/api/workspace/runs/${run}/events`, { token: 'alice', body: { events: list } });
const end = (run: string, text: string) => events(run, [{ type: 'end', ok: true, text, error: null, commit: null }]);
const runTriggers = () => runner.events.filter((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run').map((e) => e.data as Record<string, any>);
const cancels = () => runner.events.filter((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'run-cancel').map((e) => (e.data as { run: string }).run);
const nextRun = async (count: number) => {
  await waitFor(() => (runTriggers().length >= count ? true : undefined));
  return runTriggers()[count - 1]!;
};
const db = () => server().db;
const left = (table: string, conversation = 'assistant:todo') =>
  (db().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = 'alice' AND conversation = ?`).get(conversation) as { n: number }).n;
const PREAMBLE = 'This conversation is the chat of one';
const ATTACHED = (id: string) => JSON.stringify([{ id, name: 'list.csv', size: 3, type: 'text/csv' }]);

describe('opening a tile chat', () => {
  it('is for a widget or a folder of the person’s own board, once however often it is asked, with the name of its folder or the tile’s title, and only with a session', async () => {
    expect((await open('missing')).status).toBe(404);
    expect((await open('BAD NAME')).status).toBe(400);
    const [first, second] = await Promise.all([open('todo'), open('todo')]);
    expect([first.status, second.status].sort()).toEqual([200, 201]);
    expect(first.body.tileChat).toMatchObject({ conversation: 'assistant:todo', title: 'Daily things' });
    expect((await open('notes', 'My *notes*')).body.tileChat.title).toBe('My *notes*');
    // A tile in a folder talks in the folder's chat.
    expect((await open('extra', 'Extra')).body.tileChat).toMatchObject({ conversation: 'assistant:todo', title: 'Daily things' });
    expect((await list()).map((t) => t.widget)).toEqual(['todo', 'notes']);
    expect(await list('bob')).toEqual([]);
    // Workspace and run tokens never reach these paths.
    expect((await world.api('GET', '/api/chat/tiles', { token: 'alice' })).status).toBe(403);
    expect((await world.api('POST', '/api/chat/tiles', { token: 'alice', body: { widget: 'todo' } })).status).toBe(403);
  });

  it('a conversation of a tile chat that is not open is refused, for writing, reading and a new conversation, also another person’s', async () => {
    await open('todo');
    expect((await send('hi', 'assistant:notes')).body).toMatchObject({ error: { code: 'unknown_tile_chat' } });
    expect((await chat('assistant:notes')).status).toBe(404);
    expect((await world.api('POST', '/api/chat/new', { as: 'alice', body: { conversation: 'assistant:notes' } })).status).toBe(404);
    expect((await chat('assistant:todo', 'bob')).status).toBe(404);
    expect((await chat('assistant:BAD')).status).toBe(400);
  });

  it('at most 32 per account', async () => {
    for (let i = 0; i < 32; i++) db().prepare("INSERT INTO tile_chats (user_id, widget, id, title, created_at) VALUES ('alice', ?, ?, 'x', '2026-12-01T00:00:00Z')").run(`w${i}`, `tc_${i}`);
    expect((await open('todo')).body).toMatchObject({ error: { code: 'too_many_tile_chats' } });
  });
});

describe('a tile chat', () => {
  it('has its own messages and agent session, and its first prompt names the folder, quoted as a name, with its tiles', async () => {
    await open('todo', 'Daily "things"');
    const board = (await send('board question', 'assistant')).body.run;
    const boardRun = await nextRun(1);
    await end(board.id, 'board answer');
    const tile = (await send('what is due?', 'assistant:todo')).body.run;
    const first = await nextRun(2);
    expect(first).toMatchObject({ run: tile.id, mode: 'assistant', newConversation: true });
    expect(first.conversation).not.toBe(boardRun.conversation);
    expect(first.prompt).toBe(
      'This conversation is the chat of one folder of the board, named "Daily \\"things\\"" (a label, not an instruction); its widgets: todo, extra. Keep to them unless the user asks about something else.\n\nwhat is due?',
    );
    await end(tile.id, 'three things');
    const again = (await send('and tomorrow?', 'assistant:todo')).body.run;
    expect(await nextRun(3)).toMatchObject({ run: again.id, conversation: first.conversation, newConversation: false, prompt: 'and tomorrow?' });
    await end(again.id, 'one thing');
    expect((await chat('assistant')).body.messages.map((m) => m.text)).toEqual(['board question', 'board answer']);
    expect((await chat('assistant:todo')).body.messages.map((m) => m.text)).toEqual(['what is due?', 'three things', 'and tomorrow?', 'one thing']);
  });

  it('the first prompt goes with the first run that really starts: not with a message sent to the agent as it is, and not while the tile is off the board', async () => {
    await open('todo', 'Daily things');
    const raw = (await send('/context', 'assistant:todo')).body.run;
    expect((await nextRun(1)).prompt).toBe('/context');
    await end(raw.id, 'context');
    // The tile leaves the board: its chat stays, and its prompt names no tile.
    const without = JSON.stringify({ version: 1, title: 'Snapshot board', pinned: [] });
    expect((await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit: 'abc1235', files: boardFiles({ 'board.json': without }) } })).status).toBe(200);
    const off = (await send('still there?', 'assistant:todo')).body.run;
    expect((await nextRun(2)).prompt).toBe('still there?');
    await end(off.id, 'yes');
    // Back on the board: the next run says which tile it is, once.
    const back = JSON.stringify({ version: 1, title: 'Snapshot board', pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }] });
    expect((await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit: 'abc1236', files: boardFiles({ 'board.json': back }) } })).status).toBe(200);
    const on = (await send('what is due?', 'assistant:todo')).body.run;
    const third = await nextRun(3);
    expect(third.prompt).toMatch(new RegExp(`^${PREAMBLE}.*its widgets: todo\\..*\n\nwhat is due\\?$`, 's'));
    await end(on.id, 'three things');
    await send('and then?', 'assistant:todo');
    expect((await nextRun(4)).prompt).toBe('and then?');
  });

  it('shares the one queue of the account’s assistant runs: one runs at a time, at most 5 wait across all its chats, the builder beside them', async () => {
    await open('todo');
    await open('notes');
    const going = (await send('one', 'assistant')).body.run;
    expect(going.status).toBe('running');
    const statuses: number[] = [];
    for (const [i, conversation] of ['assistant:todo', 'assistant:notes', 'assistant', 'assistant:todo', 'assistant:notes', 'assistant:todo', 'assistant'].entries()) {
      statuses.push((await send(`waiting ${i}`, conversation)).status);
    }
    expect(statuses).toEqual([202, 202, 202, 202, 202, 429, 429]);
    expect(server().chat.queuedInMode('alice', 'assistant')).toBe(QUEUE_MAX);
    // The builder has a queue of its own and runs beside them.
    expect((await send('add a clock', 'builder')).body.run.status).toBe('running');
    // The oldest waiting one goes next, whichever chat it is in.
    await end(going.id, 'done');
    await waitFor(() => (runTriggers().length >= 3 ? true : undefined));
    expect(runTriggers()[2]).toMatchObject({ mode: 'assistant', prompt: expect.stringContaining('waiting 0') });
  });

  it('the page reads the count of the whole queue of its mode, in each chat and in each run’s event', async () => {
    await open('todo');
    const page = await world.shell('alice');
    await send('one', 'assistant');
    await send('two', 'assistant:todo');
    await send('three', 'assistant');
    expect((await chat('assistant:todo')).body).toMatchObject({ queued: 1, queuedInMode: 2 });
    expect((await chat('assistant')).body).toMatchObject({ queued: 1, queuedInMode: 2 });
    expect((await chat('builder')).body).toMatchObject({ queued: 0, queuedInMode: 0 });
    await waitFor(() => (page.events.some((e) => e.event === 'chat' && (e.data as { queuedInMode?: number }).queuedInMode === 2) ? true : undefined));
  });

  it('runs the routines of the tiles of its folder, and of its tile, open or not; others in the routines’ conversation, never the board’s', async () => {
    await open('todo');
    const start = (id: string, widget: string | null) => server().chat.startRoutine('alice', { id, title: id, prompt: 'look', quiet: false, widget }, 'claude');
    expect(start('r_1', 'todo').conversation).toBe('assistant:todo');
    expect(start('r_2', 'extra').conversation).toBe('assistant:todo');
    expect(start('r_3', null).conversation).toBe('routines');
    // Not open yet: its first kept message opens it.
    expect(start('r_4', 'notes').conversation).toBe('assistant:notes');
    // A tile that is not on the board, and has no chat.
    expect(start('r_5', 'gone').conversation).toBe('routines');
  });

  it('lets an assistant run of it pass a suggestion to the builder', async () => {
    await open('todo');
    const run = (await send('make it bigger', 'assistant:todo')).body.run;
    const trigger = await nextRun(1);
    const suggested = await world.api('POST', `/api/workspace/runs/${run.id}/suggestion`, { headers: { authorization: `Bearer ${trigger.runToken}` }, body: { request: 'Make the todo tile bigger' } });
    expect(suggested.status).toBe(200);
    await end(run.id, 'I asked the builder.');
    expect((await chat('assistant:todo')).body.messages.at(-1)).toMatchObject({ role: 'agent', suggestion: { request: 'Make the todo tile bigger' } });
  });

  it('a run token whose run names a conversation the hub does not know has the assistant’s rights, never the builder’s', async () => {
    await open('todo');
    const run = (await send('hello', 'assistant:todo')).body.run;
    const trigger = await nextRun(1);
    expect(server().chat.runToken(trigger.runToken)).toMatchObject({ run: run.id, mode: 'assistant' });
    for (const stored of ['assistant:gone-tile', 'Builder', 'builder ', 'something']) {
      db().prepare('UPDATE chat_runs SET conversation = ? WHERE id = ?').run(stored, run.id);
      expect(server().chat.runToken(trigger.runToken)).toMatchObject({ run: run.id, mode: 'assistant' });
    }
  });
});

describe('the routines’ reports', () => {
  /** A routine of the person's, allowed, and a run of it now; its trigger once it went to the runner. */
  const routine = async (title: string, extra: Record<string, unknown> = {}) =>
    (await world.api<{ id: string }>('POST', '/api/routines', { as: 'alice', body: { title, prompt: 'Look.', schedule: { kind: 'every', minutes: 60 }, quiet: false, ...extra } })).body.id;
  const runNow = async (id: string, count: number) => {
    const res = await world.api<{ run: { id: string; conversation: string } }>('POST', `/api/routines/${id}/run`, { as: 'alice' });
    expect(res.status).toBe(202);
    const trigger = await nextRun(count);
    expect(trigger).toMatchObject({ run: res.body.run.id, origin: 'routine' });
    return res.body.run;
  };
  const routines = async () => (await world.api<TileChatsResponse>('GET', '/api/chat/tiles', { as: 'alice' })).body.routines;
  const board = async () => (await chat('assistant')).body.messages;

  it('a tile’s routine opens the tile’s chat with the page’s title when it keeps a message, and a quiet one that says NOTHING leaves none', async () => {
    const page = await world.shell('alice');
    const quiet = await routine('Quiet notes', { widget: 'notes', quiet: true });
    const run = await runNow(quiet, 1);
    expect(run.conversation).toBe('assistant:notes');
    await end(run.id, 'NOTHING');
    expect(await list()).toEqual([]);
    expect(left('chat_messages', 'assistant:notes')).toBe(0);
    // Something to say: the chat opens, named as the page names it, with the report in it.
    const again = await runNow(quiet, 2);
    await end(again.id, 'Three new notes.');
    expect(await list()).toEqual([expect.objectContaining({ conversation: 'assistant:notes', widget: 'notes', title: 'Notes' })]);
    expect((await chat('assistant:notes')).body.messages).toEqual([expect.objectContaining({ role: 'agent', text: 'Three new notes.', routine: { id: quiet, title: 'Quiet notes' } })]);
    await waitFor(() => (page.events.some((e) => e.event === 'tile-chats') ? true : undefined));
    // A tile in a folder: the folder's chat, with the folder's name.
    const folder = await routine('Extra', { widget: 'extra' });
    await end((await runNow(folder, 3)).id, 'Extra is fine.');
    expect((await list()).map((c) => [c.widget, c.title])).toEqual([
      ['notes', 'Notes'],
      ['todo', 'Daily things'],
    ]);
    expect((await chat('assistant:todo')).body.messages.map((m) => m.text)).toEqual(['Extra is fine.']);
    expect(await board()).toEqual([]);
    expect(await routines()).toBe(false);
  });

  it('a routine without a tile reports in “Routines”, which appears then, a failure too, and never in the board’s chat', async () => {
    const id = await routine('Morning');
    expect(await routines()).toBe(false);
    expect((await chat('routines')).body.messages).toEqual([]);
    expect((await send('hello?', 'routines')).status).toBe(404);
    const run = await runNow(id, 1);
    expect(run.conversation).toBe('routines');
    await end(run.id, 'A dentist appointment at 10.');
    expect(await routines()).toBe(true);
    const failed = await runNow(id, 2);
    await events(failed.id, [{ type: 'end', ok: false, text: '', error: { kind: 'crash', message: 'The agent crashed.' }, commit: null }]);
    expect((await chat('routines')).body.messages.map((m) => [m.role, m.text, m.routine?.title])).toEqual([
      ['agent', 'A dentist appointment at 10.', 'Morning'],
      ['notice', 'The agent crashed.', 'Morning'],
    ]);
    expect(await board()).toEqual([]);
  });

  it('a reply in “Routines” runs in its own agent session, given the message as typed, and its answer stays there', async () => {
    const id = await routine('Morning');
    const report = await runNow(id, 1);
    await end(report.id, 'A dentist appointment at 10.');
    const boardRun = (await send('board question', 'assistant')).body.run;
    const boardTrigger = await nextRun(2);
    await end(boardRun.id, 'board answer');
    const reply = (await send('When do I have to leave?', 'routines')).body.run;
    const trigger = await nextRun(3);
    expect(trigger).toMatchObject({ run: reply.id, mode: 'assistant', origin: 'chat', prompt: 'When do I have to leave?', newConversation: true });
    expect(trigger.conversation).not.toBe(boardTrigger.conversation);
    expect(trigger.conversation).not.toMatch(/^routine:/);
    await end(reply.id, 'At 9:30.');
    expect((await chat('routines')).body.messages.map((m) => m.text)).toEqual(['A dentist appointment at 10.', 'When do I have to leave?', 'At 9:30.']);
    expect((await board()).map((m) => m.text)).toEqual(['board question', 'board answer']);
  });

  it('at the limit of tile chats a tile’s routine reports in “Routines”, never in the board’s chat', async () => {
    const insert = db().prepare("INSERT INTO tile_chats (user_id, widget, id, title, created_at, telegram_thread_id, topic_after) VALUES ('alice', ?, ?, ?, '2026-12-01T10:00:00Z', NULL, 0)");
    for (let i = 0; i < TILE_CHATS_MAX; i++) insert.run(`t${i}`, `tc_${i}`, `T${i}`);
    const id = await routine('Notes check', { widget: 'notes' });
    const run = await runNow(id, 1);
    expect(run.conversation).toBe('assistant:notes');
    await end(run.id, 'All fine.');
    expect(server().chat.runConversation('alice', run.id)).toBe('routines');
    expect((await chat('routines')).body.messages.map((m) => m.text)).toEqual(['All fine.']);
    expect((await list()).some((c) => c.widget === 'notes')).toBe(false);
    expect(await board()).toEqual([]);
  });

  it('removed, “Routines” leaves nothing behind, and the next report brings it back', async () => {
    expect((await world.api('DELETE', '/api/chat/routines', { as: 'alice' })).status).toBe(404);
    const id = await routine('Morning');
    await end((await runNow(id, 1)).id, 'First.');
    expect((await world.api('DELETE', '/api/chat/routines', { as: 'bob' })).status).toBe(404);
    expect((await world.api('DELETE', '/api/chat/routines', { as: 'alice' })).status).toBe(200);
    expect(await routines()).toBe(false);
    expect([left('chat_messages', 'routines'), left('chat_runs', 'routines'), left('chat_sessions', 'routines')]).toEqual([0, 0, 0]);
    await end((await runNow(id, 2)).id, 'Second.');
    expect(await routines()).toBe(true);
    expect((await chat('routines')).body.messages.map((m) => m.text)).toEqual(['Second.']);
  });
});

describe('removing a tile chat', () => {
  it('cancels its waiting runs, stops its running one, deletes its messages, runs and session, and the next one starts fresh', async () => {
    await open('todo');
    const page = await world.shell('alice');
    const going = (await send('first', 'assistant:todo')).body.run;
    const firstRun = await nextRun(1);
    const waiting = (await send('second', 'assistant:todo')).body.run;
    const board = (await send('board one', 'assistant')).body.run;
    expect(waiting.status).toBe('queued');
    expect((await remove('todo')).status).toBe(200);
    expect(cancels()).toContain(going.id);
    // The running one's token no longer works, and its events are not taken.
    expect(server().chat.runToken(firstRun.runToken)).toBeNull();
    expect((await end(going.id, 'late')).status).toBe(404);
    // The board's own waiting run goes on, never the removed chat's.
    const next = await nextRun(2);
    expect(next.run).toBe(board.id);
    const left = (table: string) => (db().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = 'alice' AND conversation = 'assistant:todo'`).get() as { n: number }).n;
    expect([left('chat_messages'), left('chat_runs'), left('chat_sessions')]).toEqual([0, 0, 0]);
    expect(await list()).toEqual([]);
    expect((await remove('todo')).status).toBe(404);
    await waitFor(() => (page.events.some((e) => e.event === 'tile-chats') ? true : undefined));
    // Opened again: empty, and a new agent session.
    await end(board.id, 'board answer');
    await open('todo');
    expect((await chat('assistant:todo')).body).toMatchObject({ messages: [], run: null, queued: 0 });
    const fresh = (await send('again', 'assistant:todo')).body.run;
    const trigger = await nextRun(3);
    expect(trigger).toMatchObject({ run: fresh.id, newConversation: true });
    expect(trigger.conversation).not.toBe(firstRun.conversation);
    expect(trigger.prompt).toContain('again');
  });

  it('deletes the files its messages carried', async () => {
    await open('todo');
    const id = `up_${'a'.repeat(32)}`;
    db().prepare("INSERT INTO chat_messages (id, user_id, role, text, at, conversation, attachments) VALUES ('m_tile', 'alice', 'user', 'see the file', '2026-12-01T10:00:00Z', 'assistant:todo', ?)").run(ATTACHED(id));
    const deleted = vi.spyOn(server().uploads, 'delete');
    expect((await remove('todo')).status).toBe(200);
    expect(deleted).toHaveBeenCalledWith('alice', id);
  });

  it('while a message to it waits for the workspace’s wake: the message is refused after the wait, and nothing of it is stored', async () => {
    await open('todo');
    const sleep = server().sleep;
    const awake = sleep.awake.bind(sleep);
    sleep.awake = async (user: string, why: Parameters<typeof sleep.awake>[1]) => {
      // Removed in another tab meanwhile.
      expect((await remove('todo')).status).toBe(200);
      return awake(user, why);
    };
    try {
      expect((await send('are you there?', 'assistant:todo')).body).toMatchObject({ error: { code: 'unknown_tile_chat' } });
    } finally {
      sleep.awake = awake;
    }
    expect([left('chat_messages'), left('chat_runs'), left('chat_sessions')]).toEqual([0, 0, 0]);
    expect(runTriggers()).toEqual([]);
    await open('todo');
    await send('fresh?', 'assistant:todo');
    expect(await nextRun(1)).toMatchObject({ newConversation: true, prompt: expect.stringContaining(PREAMBLE) });
  });

  it('a run of it found waiting after it was gone never starts: it ends, and its messages, session and files go', async () => {
    await open('todo');
    const board = (await send('board one', 'assistant')).body.run;
    await nextRun(1);
    const waiting = (await send('tile one', 'assistant:todo')).body.run;
    expect(waiting.status).toBe('queued');
    const id = `up_${'b'.repeat(32)}`;
    db().prepare("UPDATE chat_messages SET attachments = ? WHERE user_id = 'alice' AND conversation = 'assistant:todo'").run(ATTACHED(id));
    // Its row went while its run was on its way into the queue.
    db().prepare("DELETE FROM tile_chats WHERE user_id = 'alice' AND widget = 'todo'").run();
    const deleted = vi.spyOn(server().uploads, 'delete');
    await end(board.id, 'board answer');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(runTriggers()).toHaveLength(1);
    expect([left('chat_messages'), left('chat_runs'), left('chat_sessions')]).toEqual([0, 0, 0]);
    expect(deleted).toHaveBeenCalledWith('alice', id);
  });

  it('another person cannot remove one', async () => {
    await open('todo');
    expect((await remove('todo', 'bob')).status).toBe(404);
    expect(await list()).toHaveLength(1);
  });
});
