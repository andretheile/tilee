// Tile chats: a chat with the assistant for one tile (or a folder and its tiles), opened and
// removed on the board. Its own messages and agent session, a first prompt that names the tile, the
// one queue of the account's assistant runs, a tile's routines in its chat, a removal that leaves
// nothing behind (its runs cancelled or stopped, its files deleted, also when it comes while a message
// waits for the workspace's wake), `bin/board suggest` from it, and a run token whose stored
// conversation is not known never has the builder's rights. The first prompt goes with the first run
// that really starts, and never names a tile that is not on the board.

import { afterEach, beforeEach, describe, expect, it, onTestFinished,  } from 'vitest';
import { aRun } from '../support/account-file.ts';
import { boardFiles, REPORT } from '../support/board.ts';
import { sha256 } from '../support/hash.ts';
import { Machine } from '../support/machine.ts';
import { runnerKey } from '../support/runner-key.ts';
import type { ChatResponse, Conversation, PostMessageResponse, TileChatsResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { createWorld, type World } from '../support/world.ts';

const QUEUE_MAX = 5;

let world: World;
let runner: EventStream;
const EXTRA = { 'widgets/extra/index.html': '<!doctype html><p>extra</p>', 'widgets/extra/widget.json': JSON.stringify({ version: 1, title: 'Extra' }) };

async function start(made: World): Promise<void> {
  world = made;
  for (const handle of ['alice', 'bob']) await world.addUser(handle);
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
}

beforeEach(async () => start(await createWorld({ waits: { trigger: 10_000 } })));
afterEach(() => world.close());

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
/** How many messages, runs and sessions of a tile's chat the account's file has. */
const left = (conversation = 'assistant:todo') =>
  ['messages', 'runs', 'sessions'].map((table) => world.file('alice').rows<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE conversation = '${conversation}'`)[0]!.n);
const PREAMBLE = 'This conversation is the chat of one';
/** Alice's workspace takes files, and one of hers goes with a message to a conversation. */
const sendFile = async (text: string, conversation: string): Promise<{ run: string; file: string }> => {
  await world.separateUsers('alice');
  await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } });
  await world.api('PUT', '/api/workspace/usage', { token: 'alice', body: { files: 1000, database: 2000, limit: 8 * 1024 ** 3, over: false } });
  const { id } = (await world.api('POST', '/api/chat/uploads', { as: 'alice', raw: 'a,b', headers: { 'x-upload-name': 'list.csv', 'content-type': 'text/csv' } })).body;
  const sent = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text, conversation, attachments: [id] } });
  expect(sent.status, sent.text).toBe(202);
  return { run: sent.body.run.id, file: id };
};
const fetched = async (file: string) => (await world.request('GET', `/api/workspace/uploads/${file}`, { token: 'alice' })).status;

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
    await open('notes');
    const [opened] = world.file('alice').records('tile-chat');
    for (let i = 1; i < 32; i++) world.file('alice').putRecord('tile-chat', `w${i}`, { ...opened, widget: `w${i}` });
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
    expect((await chat('assistant')).body.queuedInMode).toBe(QUEUE_MAX);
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

  it('runs the routines of the tiles of its folder, and of its tile; others run in the board’s', async () => {
    await open('todo');
    const start = async (title: string, widget: string | null) => {
      const made = await world.api('POST', '/api/routines', { as: 'alice', body: { title, prompt: 'look', schedule: { kind: 'daily', times: ['07:00'] }, widget } });
      const started = await world.api('POST', `/api/routines/${made.body.id}/run`, { as: 'alice' });
      expect(started.status, `${made.text} ${started.text}`).toBe(202);
      await end(started.body.run.id, 'NOTHING');
      // A tile has one routine of its own.
      await world.api('DELETE', `/api/routines/${made.body.id}`, { as: 'alice' });
      return started.body.run.conversation;
    };
    expect(await start('r_1', 'todo')).toBe('assistant:todo');
    expect(await start('r_2', 'extra')).toBe('assistant:todo');
    expect(await start('r_3', null)).toBe('assistant');
    expect(await start('r_4', 'notes')).toBe('assistant');
    await open('notes');
    expect(await start('r_5', 'notes')).toBe('assistant:notes');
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

  it('a run token whose run names the chat of a tile that is gone has the assistant’s rights, and one that names no chat at all none', async () => {
    const [gone, ...none] = ['assistant:gone-tile', 'Builder', 'builder ', 'something'].map((conversation, i) => ({ conversation: conversation as Conversation, id: `run_unknown${i}`, token: `br_${String(i).repeat(43)}` }));
    for (const { conversation, id, token } of [gone!, ...none]) world.file('alice').keep(aRun(id, { conversation, status: 'running', endedAt: null, token: sha256(token) }));
    // As a server that starts finds them.
    await world.restart();
    const asks = (path: string, { token }: { token: string }) => world.api('GET', path, { headers: { authorization: `Bearer ${token}` } });
    expect((await asks('/api/now', gone!)).status).toBe(200);
    expect((await asks('/api/workspace/secrets', gone!)).status).toBe(403);
    // No server writes such a run. Whatever it makes of one, it is not the builder's.
    for (const run of none) expect((await asks('/api/workspace/secrets', run)).status, run.conversation).toBeGreaterThanOrEqual(400);
  });
});

describe('whose notes a run uses', () => {
  /** The notes the run of the `count`th trigger was given; the run is ended, so that the next one starts. */
  const notesOf = async (count: number) => {
    const trigger = await nextRun(count);
    await end(trigger.run, 'done');
    return trigger.notes as unknown;
  };
  const setBoard = (commit: string, pinned: unknown[]) =>
    world.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit, files: boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'Snapshot board', pinned }), ...EXTRA }) } });
  const at = (widget: string, x = 0) => ({ widget, x, y: 0, w: 4, h: 3 });

  it('the board’s chat its own and reads every other; a tile’s chat its own alone; a folder’s also those of the tiles in it now; the builder’s run names none', async () => {
    await open('todo');
    await open('notes');
    await send('board', 'assistant');
    // It can pass something on to every tile and folder that has a chat or could get one.
    expect(await notesOf(1)).toEqual({ own: null, read: 'all', make: ['todo', 'notes'] });
    await send('tile', 'assistant:notes');
    expect(await notesOf(2)).toEqual({ own: 'notes', read: [] });
    // The folder has the key of its cover tile: those two are one set.
    await send('folder', 'assistant:todo');
    expect(await notesOf(3)).toEqual({ own: 'todo', read: ['extra'] });
    await send('build', 'builder');
    expect(await nextRun(4)).toMatchObject({ mode: 'builder' });
    expect(await notesOf(4)).toBeUndefined();
    // A tile put into a folder and one taken out: the folder's chat reads those in it now, never one
    // that someone else shares, and the tile's chat keeps its own set.
    const folder = { folder: 'health', groupTitle: 'Health', cover: 'notes', x: 0, y: 0, w: 4, h: 3, subTiles: [at('notes'), at('extra', 4), at('@bob/sleep', 8)] };
    expect((await setBoard('abc1235', [folder, at('todo', 4)])).status).toBe(200);
    await send('tile again', 'assistant:notes');
    expect(await notesOf(5)).toEqual({ own: 'notes', read: [] });
    await open('extra');
    await send('new folder', 'assistant:health');
    expect(await notesOf(6)).toEqual({ own: 'health', read: ['notes', 'extra'] });
    // A tile taken off the board keeps its chat and its notes.
    expect((await setBoard('abc1236', [])).status).toBe(200);
    await send('gone', 'assistant:notes');
    expect(await notesOf(7)).toEqual({ own: 'notes', read: [] });
    await send('board again', 'assistant');
    expect(await notesOf(8)).toEqual({ own: null, read: 'all', make: ['todo', 'notes', 'health'] });
  });

  it('a routine those of the chat it answers in; a tile’s routine without a chat the tile’s or its folder’s all the same; one of no tile the board’s', async () => {
    const run = async (title: string, widget?: string) => {
      const made = await world.api<{ id: string }>('POST', '/api/routines', { as: 'alice', body: { title, prompt: 'look', schedule: { kind: 'daily', times: ['07:00'] }, ...(widget ? { widget } : {}) } });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      return () => world.api<{ run: { conversation: string } }>('POST', `/api/routines/${made.body.id}/run`, { as: 'alice' });
    };
    const [none, tile, inFolder] = [await run('None'), await run('Tile', 'notes'), await run('In folder', 'extra')];
    // No tile chat is open: all answer in the board's chat.
    expect((await none()).body.run.conversation).toBe('assistant');
    expect(await notesOf(1)).toMatchObject({ own: null, read: 'all' });
    expect((await tile()).body.run.conversation).toBe('assistant');
    expect(await notesOf(2)).toEqual({ own: 'notes', read: [] });
    expect((await inFolder()).body.run.conversation).toBe('assistant');
    expect(await notesOf(3)).toEqual({ own: 'todo', read: ['extra'] });
    // Open, the same.
    await open('notes');
    await open('todo');
    expect((await tile()).body.run.conversation).toBe('assistant:notes');
    expect(await notesOf(4)).toEqual({ own: 'notes', read: [] });
    expect((await inFolder()).body.run.conversation).toBe('assistant:todo');
    expect(await notesOf(5)).toEqual({ own: 'todo', read: ['extra'] });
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
    expect((await world.api('GET', '/api/now', { headers: { authorization: `Bearer ${firstRun.runToken}` } })).status).toBe(401);
    expect((await end(going.id, 'late')).status).toBe(404);
    // The board's own waiting run goes on, never the removed chat's.
    const next = await nextRun(2);
    expect(next.run).toBe(board.id);
    expect(left()).toEqual([0, 0, 0]);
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
    const { file } = await sendFile('see the file', 'assistant:todo');
    expect(await fetched(file)).toBe(200);
    expect((await remove('todo')).status).toBe(200);
    expect(await fetched(file)).toBe(404);
  });

  it('while a message to it waits for the workspace’s wake: the message is refused after the wait, and nothing of it is stored', async () => {
    await world.close();
    await start(await Machine.world());
    const machine = await Machine.connect(world, 'alice');
    onTestFinished(() => machine.disconnect());
    await open('todo');
    await machine.fallAsleep('alice');
    const sent = send('are you there?', 'assistant:todo');
    await machine.nextJob('start', 'alice');
    // Removed in another tab meanwhile.
    expect((await remove('todo')).status).toBe(200);
    runner = await machine.wake('alice');
    expect((await sent).body).toMatchObject({ error: { code: 'unknown_tile_chat' } });
    expect(left()).toEqual([0, 0, 0]);
    expect(runTriggers()).toEqual([]);
    await open('todo');
    await send('fresh?', 'assistant:todo');
    expect(await nextRun(1)).toMatchObject({ newConversation: true, prompt: expect.stringContaining(PREAMBLE) });
  });

  it('a run of it found waiting after it was gone never starts: it ends, and its messages, session and files go', async () => {
    await open('todo');
    const board = (await send('board one', 'assistant')).body.run;
    await nextRun(1);
    const { file } = await sendFile('tile one', 'assistant:todo');
    expect((await chat('assistant:todo')).body.queued).toBe(1);
    // It went while its run was on its way into the queue.
    world.file('alice').removeRecord('tile-chat', 'todo');
    await end(board.id, 'board answer');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(runTriggers()).toHaveLength(1);
    expect(left()).toEqual([0, 0, 0]);
    expect(await fetched(file)).toBe(404);
  });

  it('another person cannot remove one', async () => {
    await open('todo');
    expect((await remove('todo', 'bob')).status).toBe(404);
    expect(await list()).toHaveLength(1);
  });
});
