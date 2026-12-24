// Tile chats in Telegram, against the stand-in for Telegram's API (telegram-stand-in.ts). With the
// bot's topics on: each tile chat gets one topic in the paired chat (one for two quick openings,
// made also when topics are switched on later, known to a process that does not poll and after a
// restart); a message in it goes to that tile chat, one in General to the board's assistant, never
// to the builder; answers, a tell and its notice stay with the tile chat; the hub's own replies to a
// message in a topic go into it, and a topic's service message is neither counted nor answered;
// entities in a topic and the plain resend keep the topic; a topic the person deleted sends that
// message once into the chat with the tile chat's title; removing a tile chat renames its topic as
// removed, never closes or deletes it (a rename that fails changes nothing else); a topic of no tile
// chat of the account starts nothing; suspended accounts never hold up the topics of others;
// unpairing forgets the topics; topics switched off send into the chat again. Without topics: a tile
// chat's routine result and tell arrive in the chat with its title in front, never read as Markdown;
// a notice that a message could not be sent is in the tile chat it came from. What the tiles' chats
// reported in the last 24 hours goes with a message to the board's assistant, but for those with a topic.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelsResponse, ChatMessage, ChatResponse, TelegramPairingResponse, TileChatsResponse } from '../src/shared/types.ts';
import { aMessage, keptIn } from './chat-records.ts';
import { boardFiles, idFor, removeTempDirs, tempDir, type EventStream } from './helpers.ts';
import { STAND_IN_BOT, STAND_IN_TOKEN, TelegramStandIn } from './telegram-stand-in.ts';
import { newTileChat, TILE_CHAT } from '../src/tile-chats.ts';
import { patchRecord, putRecords } from './records.ts';
import { createWorld, REPORT, type World } from './world.ts';

afterAll(removeTempDirs);

const TIMES = { pollSeconds: 1, backoffMs: [60, 120, 240], refusedMs: 400, conflictMs: 300, emptyMinMs: 250, requestMs: 1500, outboxEveryMs: 100, botEveryMs: 300 };

let telegram: TelegramStandIn;
let tokenFile: string;
let world: World;
let runner: EventStream;

beforeAll(async () => {
  tokenFile = path.join(await tempDir('hub-topics-secret-'), 'telegram-token');
  fs.writeFileSync(tokenFile, `${STAND_IN_TOKEN}\n`, { mode: 0o600 });
});

async function startWorld(options: { dataDir?: string; poll?: boolean; offlineWaitMs?: number } = {}): Promise<World> {
  const made = await createWorld({
    routineTickMs: 0,
    triggerTimeoutMs: 60_000,
    telegramTimes: TIMES,
    telegramOfflineWaitMs: options.offlineWaitMs ?? 300,
    ...(options.dataDir ? { dataDir: options.dataDir } : {}),
    config: { appName: 'Example', telegram: { tokenFile, apiUrl: telegram.url } },
  });
  if (options.poll !== false) made.hub.context.server!.channels.start();
  return made;
}

async function ready(handle: string): Promise<void> {
  world.addUser(handle);
  await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT });
  await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } });
  const board = JSON.stringify({ version: 1, title: 'Board', pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }, { widget: 'notes', x: 4, y: 0, w: 4, h: 3 }] });
  await world.api('PUT', '/api/workspace/snapshot/draft', { token: handle, body: { commit: 'abc1234', files: boardFiles({ 'board.json': board }) } });
}

async function begin(topicsOn: boolean, offlineWaitMs?: number): Promise<void> {
  telegram = await TelegramStandIn.start();
  telegram.topicsOn = topicsOn;
  world = await startWorld({ ...(offlineWaitMs ? { offlineWaitMs } : {}) });
  await ready('alice');
  runner = await world.runner('alice');
  await vi.waitFor(() => expect(server().channels.state(idFor('alice')).telegram?.bot).toBe(STAND_IN_BOT), { timeout: 5000 });
}

afterEach(async () => {
  await world.close();
  await telegram.close();
});

const server = () => world.hub.context.server!;
const pairing = async (handle = 'alice') => (await world.api<TelegramPairingResponse>('POST', '/api/channels/telegram/pairing', { as: handle })).body;
const waitText = (chat: number, part: string) => telegram.waitFor(() => telegram.to(chat).find((m) => m.text.includes(part)));
async function paired(chat: number, handle = 'alice'): Promise<void> {
  const { code } = await pairing(handle);
  telegram.text(chat, code);
  await waitText(chat, `paired with @${handle}`);
}
const open = (widget: string, title?: string, as = 'alice') => world.api('POST', '/api/chat/tiles', { as, body: { widget, ...(title ? { title } : {}) } });
const tileChats = async (as = 'alice') => (await world.api<TileChatsResponse>('GET', '/api/chat/tiles', { as })).body.tileChats;
const threadOf = async (widget: string, user = 'alice') => server().tileChats.get(await world.records(user), widget)?.threadId ?? null;
const agentRuns = () => runner.events.filter((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run').map((e) => e.data as Record<string, any>);
async function nextRun(count: number): Promise<Record<string, any>> {
  await vi.waitFor(() => expect(agentRuns().length).toBeGreaterThanOrEqual(count), { timeout: 5000 });
  return agentRuns()[count - 1]!;
}
async function answerRun(trigger: Record<string, any>, text: string): Promise<void> {
  await world.answer('alice', trigger.id, true);
  const res = await world.api('POST', `/api/workspace/runs/${trigger.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text, error: null, commit: null }] } });
  expect(res.status).toBe(200);
}
const board = async (conversation: string) => (await world.api<ChatResponse>('GET', `/api/chat?conversation=${encodeURIComponent(conversation)}`, { as: 'alice' })).body.messages as ChatMessage[];
/** A routine of a tile that sends its result to Telegram; one run of it with that report. */
async function report(id: string, text: string): Promise<Record<string, any>> {
  const count = agentRuns().length + 1;
  expect((await world.api('POST', `/api/routines/${id}/run`, { as: 'alice' })).status).toBeLessThan(300);
  const trigger = await nextRun(count);
  await answerRun(trigger, text);
  return trigger;
}
const routineOf = async (title: string, widget: string) =>
  (await world.api<{ id: string }>('POST', '/api/routines', { as: 'alice', body: { title, prompt: 'Ask.', schedule: { kind: 'daily', times: ['07:00'] }, tell: ['telegram'], widget } })).body.id;
/** What the board's assistant is told with a message from the phone, or from the page. */
async function asked(chat: number | null, text: string): Promise<string> {
  const count = agentRuns().length + 1;
  if (chat !== null) telegram.text(chat, text);
  else await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text, conversation: 'assistant' } });
  const trigger = await nextRun(count);
  await answerRun(trigger, 'Noted.');
  return trigger.prompt as string;
}
/** A tile chat with its topic made. */
async function withTopic(widget: string, title: string): Promise<number> {
  await open(widget, title);
  await vi.waitFor(async () => expect(await threadOf(widget)).not.toBeNull(), { timeout: 5000 });
  return (await threadOf(widget))!;
}

describe('with the bot’s topics on', () => {
  beforeEach(() => begin(true));

  it('a tile chat gets one topic, named by its title, however quickly it is asked for twice; the page gets a link to it', async () => {
    await paired(90001);
    await Promise.all([open('todo', 'Groceries'), open('todo', 'Groceries')]);
    await vi.waitFor(async () => expect(await threadOf('todo')).not.toBeNull(), { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(telegram.count('createForumTopic')).toBe(1);
    const thread = (await threadOf('todo'))!;
    expect(telegram.topics.get(thread)).toMatchObject({ chat_id: '90001', name: 'Groceries' });
    expect((await tileChats())[0]!.telegramLink).toBe(`https://t.me/${STAND_IN_BOT}/${thread}`);
    expect((await world.api<ChannelsResponse>('GET', '/api/channels', { as: 'alice' })).body.telegram?.topics).toBe(true);
  });

  it('a message in the topic goes to the tile chat and its answer back into the topic; one in General to the board’s assistant; the builder never', async () => {
    await paired(90002);
    const thread = await withTopic('todo', 'Groceries');
    telegram.topicText(90002, thread, 'what do I need?');
    const inTopic = await nextRun(1);
    expect(inTopic).toMatchObject({ mode: 'assistant', newConversation: true });
    expect(inTopic.prompt).toContain('"Groceries"');
    expect(inTopic.prompt).toContain('what do I need?');
    await answerRun(inTopic, 'Milk and **eggs**.');
    const answer = await waitText(90002, 'Milk and eggs.');
    expect(answer.body).toMatchObject({ message_thread_id: thread, entities: [{ type: 'bold', offset: 9, length: 4 }] });
    expect((await board('assistant:todo')).map((m) => m.text)).toEqual(['what do I need?', 'Milk and **eggs**.']);
    telegram.text(90002, 'how is my day?');
    const inGeneral = await nextRun(2);
    expect(inGeneral.mode).toBe('assistant');
    expect(inGeneral.conversation).not.toBe(inTopic.conversation);
    await answerRun(inGeneral, 'Calm.');
    expect((await waitText(90002, 'Calm.')).body).not.toHaveProperty('message_thread_id');
    expect((await board('assistant')).map((m) => m.text)).toEqual(['how is my day?', 'Calm.']);
    expect(await board('builder')).toEqual([]);
    // The hub's own commands answer in the topic.
    telegram.topicText(90002, thread, '/help');
    expect((await waitText(90002, '/new')).body.message_thread_id).toBe(thread);
  });

  it('a tell from the tile chat’s run goes into its topic, and its notice stands in the tile chat', async () => {
    await paired(90003);
    const thread = await withTopic('todo', 'Groceries');
    expect((await world.api('PATCH', '/api/channels/telegram', { as: 'alice', body: { assistant: true } })).status).toBe(200);
    const run = (await world.api<{ run: { id: string } }>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'remind me', conversation: 'assistant:todo' } })).body.run;
    const trigger = await nextRun(1);
    const told = await world.api('POST', `/api/workspace/runs/${run.id}/tell`, { headers: { authorization: `Bearer ${trigger.runToken}` }, body: { text: 'Buy milk' } });
    expect(told.status).toBe(200);
    expect((await waitText(90003, 'Buy milk')).body.message_thread_id).toBe(thread);
    expect((await board('assistant:todo')).some((m) => m.notice === 'told' && m.text === 'Buy milk')).toBe(true);
    expect((await board('assistant')).some((m) => m.notice === 'told')).toBe(false);
  });

  it('a message in General is not told what a tile chat reported into its topic; one in the topic is; a tile chat without a topic yet counts as without', async () => {
    await paired(90031);
    const thread = await withTopic('todo', 'Coach');
    const coach = await routineOf('Coach', 'todo');
    await report(coach, 'How is your knee?');
    expect(await asked(90031, 'Fine again')).toBe('Fine again');
    telegram.topicText(90031, thread, 'Fine again');
    const inTopic = await nextRun(3);
    expect(inTopic.prompt).toContain('the routine "Coach" wrote: "How is your knee?"');
    expect(inTopic.prompt).not.toContain('memory/tiles/');
    await answerRun(inTopic, 'Good.');
    await report(coach, 'And your foot?');
    await patchRecord(await world.records('alice'), TILE_CHAT, 'todo', { threadId: null, topicFrom: null });
    expect(await asked(90031, 'Fine too')).toContain('And your foot?');
  });

  it('entities refused in a topic: the plain text once more, into the same topic', async () => {
    await paired(90004);
    const thread = await withTopic('todo', 'Groceries');
    telegram.topicText(90004, thread, 'list?');
    const run = await nextRun(1);
    telegram.hostile('sendMessage', { kind: 'refuse', status: 400, description: "Bad Request: can't parse entities" });
    await answerRun(run, 'Some **bold** words');
    const plain = await waitText(90004, 'Some bold words');
    expect(plain.body).toMatchObject({ message_thread_id: thread });
    expect(plain.body).not.toHaveProperty('entities');
    expect(telegram.to(90004).filter((m) => m.text.includes('bold words'))).toHaveLength(1);
  });

  it('a topic the person deleted: the answer goes once into the chat with the title in front, read as plain text, and the tile chat gets a new topic', async () => {
    await paired(90005);
    const thread = await withTopic('todo', 'My *list*_x');
    telegram.topicText(90005, thread, 'anything?');
    const run = await nextRun(1);
    telegram.topics.get(thread)!.deleted = true;
    await answerRun(run, 'Yes, **this**.');
    const sent = await waitText(90005, 'Yes, this.');
    expect(sent.text).toBe('My *list*_x\nYes, this.');
    expect(sent.body).not.toHaveProperty('message_thread_id');
    expect(sent.body.entities).toEqual([{ type: 'bold', offset: 'My *list*_x\nYes, '.length, length: 4 }]);
    expect(telegram.to(90005).filter((m) => m.text.includes('Yes, this.'))).toHaveLength(1);
    await vi.waitFor(
      async () => {
        expect(await threadOf('todo')).not.toBeNull();
        expect(await threadOf('todo')).not.toBe(thread);
      },
      { timeout: 5000 },
    );
  });

  it('suspended accounts with many tile chats that wait for a topic never hold up another account’s', async () => {
    for (let n = 0; n < 3; n++) {
      const handle = `idle${n}`;
      world.addUser(handle);
      server().db.prepare(`INSERT INTO channel_links (user_id, channel, chat_id, assistant, since) VALUES (?, 'telegram', ?, 0, '2026-12-01T00:00:00Z')`).run(idFor(handle), String(93000 + n));
      await putRecords(await world.records(handle), TILE_CHAT, ...Array.from({ length: 10 }, (_, i) => newTileChat(`w${i}`, 'Old', '2020-01-01T00:00:00.000Z')));
      server().db.prepare('UPDATE users SET suspended_at = ? WHERE id = ?').run('2026-12-01T00:00:00Z', idFor(handle));
    }
    await paired(90006);
    await withTopic('todo', 'Groceries');
    expect(telegram.count('createForumTopic')).toBe(1);
  });

  it('a topic of no tile chat of the account, or of another account’s, starts nothing and is told so in that topic', async () => {
    await ready('bob');
    await paired(90007);
    await paired(90008, 'bob');
    const bobs = await (async () => {
      await open('notes', 'Bob notes', 'bob');
      await vi.waitFor(async () => expect(await threadOf('notes', 'bob')).not.toBeNull(), { timeout: 5000 });
      return (await threadOf('notes', 'bob'))!;
    })();
    // A topic the person made in their own chat, of no tile chat: told in that topic.
    telegram.topics.set(4242, { chat_id: '90007', name: 'Mine', deleted: false });
    telegram.topicText(90007, 4242, 'hello?');
    await telegram.waitFor(() => telegram.to(90007).find((m) => m.text.includes('belongs to none of your tile chats') && m.body.message_thread_id === 4242));
    // The number of another account's topic, sent from this chat: no topic here, so told in the chat itself.
    telegram.topicText(90007, bobs, 'hello?');
    await telegram.waitFor(() => telegram.to(90007).filter((m) => m.text.includes('belongs to none of your tile chats')).length === 2);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(agentRuns()).toEqual([]);
    expect(await board('assistant')).toEqual([]);
  });

  it('removing a tile chat renames its topic as removed, in the person’s language, never closes or deletes it, stops its run without a word to Telegram, and a message there afterwards starts nothing', async () => {
    await paired(90009);
    const thread = await withTopic('todo', 'Groceries');
    telegram.topicText(90009, thread, 'think about it');
    await nextRun(1);
    const before = telegram.to(90009).length;
    expect((await world.api('DELETE', '/api/chat/tiles/todo', { as: 'alice' })).status).toBe(200);
    await vi.waitFor(() => expect(telegram.topics.get(thread)?.name).toBe('Groceries (removed)'), { timeout: 5000 });
    expect(telegram.count('closeForumTopic')).toBe(0);
    expect(telegram.count('deleteForumTopic')).toBe(0);
    expect(telegram.topics.get(thread)?.deleted).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(telegram.to(90009)).toHaveLength(before);
    telegram.topicText(90009, thread, 'still there?');
    await telegram.waitFor(() => telegram.to(90009).find((m) => m.text.includes('belongs to none of your tile chats')));
    expect(agentRuns()).toHaveLength(1);
    // Opened again: a new topic.
    const again = await withTopic('todo', 'Groceries');
    expect(again).not.toBe(thread);
    // In German, the word is German.
    server().db.prepare(`UPDATE users SET language = 'de' WHERE id = '${idFor('alice')}'`).run();
    expect((await world.api('DELETE', '/api/chat/tiles/todo', { as: 'alice' })).status).toBe(200);
    await vi.waitFor(() => expect(telegram.topics.get(again)?.name).toBe('Groceries (entfernt)'), { timeout: 5000 });
  });

  it('a rename that Telegram refuses is said in the log, and nothing else changes', async () => {
    await paired(90012);
    const thread = await withTopic('todo', 'Groceries');
    telegram.hostile('editForumTopic', { kind: 'refuse', status: 400, description: 'Bad Request: TOPIC_ID_INVALID' });
    const before = telegram.to(90012).length;
    expect((await world.api('DELETE', '/api/chat/tiles/todo', { as: 'alice' })).status).toBe(200);
    await vi.waitFor(() => expect(world.log.some((l) => l.startsWith('telegram.topic-not-renamed @alice'))).toBe(true), { timeout: 5000 });
    expect(telegram.topics.get(thread)).toMatchObject({ name: 'Groceries', deleted: false });
    expect(telegram.to(90012)).toHaveLength(before);
    expect(server().db.prepare('SELECT COUNT(*) AS n FROM telegram_topic_ends').get()).toEqual({ n: 0 });
  });

  it('the hub’s own replies to a message in a topic go into that topic', async () => {
    await paired(90013);
    const thread = await withTopic('todo', 'Groceries');
    for (let i = 0; i < 5; i++) telegram.topicText(90013, thread, `WRNG-XYZA-BCD${'EFGHJ'[i]}`);
    telegram.topicText(90013, thread, 'WRNG-XYZA-BCDK');
    const told = await waitText(90013, 'this chat has sent too many codes in the last 10 minutes');
    expect(told.body.message_thread_id).toBe(thread);
  });

  it('topics switched off after they were on: the tile chat’s messages go into the chat with its title, and its topic is kept for when they are on again', async () => {
    await paired(90014);
    const thread = await withTopic('todo', 'Groceries');
    expect((await world.api('PATCH', '/api/channels/telegram', { as: 'alice', body: { assistant: true } })).status).toBe(200);
    telegram.topicsOn = false;
    await vi.waitFor(() => expect(server().channels.topicsOn()).toBe(false), { timeout: 5000 });
    const run = (await world.api<{ run: { id: string } }>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'remind me', conversation: 'assistant:todo' } })).body.run;
    const trigger = await nextRun(1);
    expect((await world.api('POST', `/api/workspace/runs/${run.id}/tell`, { headers: { authorization: `Bearer ${trigger.runToken}` }, body: { text: 'Buy milk' } })).status).toBe(200);
    const sent = await waitText(90014, 'Buy milk');
    expect(sent.text).toBe('Groceries\nBuy milk');
    expect(sent.body).not.toHaveProperty('message_thread_id');
    expect(await threadOf('todo')).toBe(thread);
  });

  it('unpairing forgets the topics; a new pairing gets new ones', async () => {
    await paired(90010);
    const thread = await withTopic('todo', 'Groceries');
    expect((await world.api('DELETE', '/api/channels/telegram', { as: 'alice' })).status).toBe(200);
    expect(await threadOf('todo')).toBeNull();
    await paired(90011);
    await vi.waitFor(async () => expect(await threadOf('todo')).not.toBeNull(), { timeout: 5000 });
    expect(await threadOf('todo')).not.toBe(thread);
    expect(telegram.topics.get((await threadOf('todo'))!)?.chat_id).toBe('90011');
  });
});

describe('a message in a topic while the workspace is away', () => {
  beforeEach(() => begin(true, 60_000));

  it('the full inbox is said in that topic, and a topic’s service message is neither counted nor answered', async () => {
    await paired(90020);
    const thread = await withTopic('todo', 'Groceries');
    runner.close();
    await vi.waitFor(() => expect(server().triggers.isOnline(idFor('alice'))).toBe(false), { timeout: 5000 });
    for (let i = 0; i < 10; i++) telegram.topicText(90020, thread, `waiting ${i}`);
    await vi.waitFor(() => expect(server().db.prepare(`SELECT COUNT(*) AS n FROM telegram_inbox WHERE user_id = '${idFor('alice')}'`).get()).toEqual({ n: 10 }), { timeout: 5000 });
    const replies = () => telegram.to(90020).length;
    const before = replies();
    telegram.message(90020, { message_thread_id: thread, is_topic_message: true, forum_topic_edited: { name: 'Renamed' } });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(replies()).toBe(before);
    telegram.topicText(90020, thread, 'one more');
    const full = await telegram.waitFor(() => telegram.to(90020).at(before));
    expect(full.body.message_thread_id).toBe(thread);
  });
});

describe('topics switched on later', () => {
  beforeEach(() => begin(false));

  it('tile chats made before get their topic; a process that does not poll knows it, also after a restart', async () => {
    await paired(91001);
    await open('todo', 'Groceries');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await threadOf('todo')).toBeNull();
    expect(telegram.count('createForumTopic')).toBe(0);
    telegram.topicsOn = true;
    await vi.waitFor(async () => expect(await threadOf('todo')).not.toBeNull(), { timeout: 5000 });
    const thread = (await threadOf('todo'))!;
    await world.close();
    world = await startWorld({ dataDir: world.dataDir, poll: false });
    world.session('alice');
    expect(server().channels.topicsOn()).toBe(true);
    expect((await world.api<ChannelsResponse>('GET', '/api/channels', { as: 'alice' })).body.telegram?.topics).toBe(true);
    expect(await threadOf('todo')).toBe(thread);
  });
});

describe('without topics', () => {
  beforeEach(() => begin(false));

  it('a tile chat’s routine result and tell arrive in the chat with its title in front, never read as Markdown; Telegram reaches the board’s assistant only', async () => {
    await paired(92001);
    await open('todo', '*Shop*_list');
    expect((await world.api('PATCH', '/api/channels/telegram', { as: 'alice', body: { assistant: true } })).status).toBe(200);
    const routine = await world.api<{ id: string }>('POST', '/api/routines', { as: 'alice', body: { title: 'Morning', prompt: 'Check the list.', schedule: { kind: 'daily', times: ['07:00'] }, tell: ['telegram'], widget: 'todo' } });
    expect(routine.status).toBe(201);
    const started = await world.api<{ run: { id: string; conversation: string } }>('POST', `/api/routines/${routine.body.id}/run`, { as: 'alice' });
    expect(started.body.run.conversation).toBe('assistant:todo');
    const trigger = await nextRun(1);
    const told = await world.api('POST', `/api/workspace/runs/${started.body.run.id}/tell`, { headers: { authorization: `Bearer ${trigger.runToken}` }, body: { text: 'A **note**' } });
    expect(told.status).toBe(200);
    const tell = await waitText(92001, 'A note');
    expect(tell.text).toBe('*Shop*_list\nA note');
    expect(tell.body.entities).toEqual([{ type: 'bold', offset: '*Shop*_list\nA '.length, length: 4 }]);
    await answerRun(trigger, 'Milk.');
    const result = await waitText(92001, 'Milk.');
    expect(result.text).toBe('*Shop*_list\nMorning\n\nMilk.');
    expect(result.body).not.toHaveProperty('entities');
    expect(telegram.count('createForumTopic')).toBe(0);
    // What the person writes goes to the board's assistant.
    telegram.text(92001, 'hello');
    const run = await nextRun(2);
    await answerRun(run, 'Hi.');
    expect((await board('assistant')).map((m) => m.text)).toContain('hello');
  });

  it('a message to the board’s assistant is told what the tiles’ chats reported in the last 24 hours, each with its tile and where its notes are, once; one from the page is not', async () => {
    await paired(92011);
    await open('todo', 'My "coach"');
    await open('notes', 'Savings');
    const [coach, savings] = [await routineOf('Coach', 'todo'), await routineOf('Savings', 'notes')];
    await keptIn(world).keep(idFor('alice'), null, [aMessage('An old question?', { conversation: 'assistant:todo', routine: { id: coach, title: 'Coach' }, at: new Date(Date.now() - 25 * 60 * 60_000).toISOString() })]);
    await report(coach, 'How is your knee?');
    await report(savings, 'Move 50 to the holiday?');
    // On the page each chat is by itself.
    expect(await asked(null, 'Hello')).toBe('Hello');
    // A new conversation of the board's chat ends nothing in the tiles'.
    await world.api('POST', '/api/chat/new', { as: 'alice', body: { conversation: 'assistant' } });
    const prompt = await asked(92011, 'Fine again');
    expect(prompt).toContain('in the chat of "My \\"coach\\"", whose notes are in memory/tiles/todo/, wrote: "How is your knee?"');
    expect(prompt).toContain('in the chat of "Savings", whose notes are in memory/tiles/notes/, wrote: "Move 50 to the holiday?"');
    expect(prompt).toContain('write that answer, with its date, into the notes named there');
    expect(prompt).not.toContain('An old question?');
    expect(prompt).toMatch(/\n\nThe user's message:\nFine again$/);
    // Once; then only what is new.
    expect(await asked(92011, 'And the holiday: yes')).toBe('And the holiday: yes');
    await report(coach, 'And your foot?');
    const next = await asked(92011, 'Fine too');
    expect(next).toContain('And your foot?');
    expect(next).not.toContain('knee');
    // A new conversation in the tile's chat ends what was asked there.
    await report(coach, 'And your back?');
    await world.api('POST', '/api/chat/new', { as: 'alice', body: { conversation: 'assistant:todo' } });
    expect(await asked(92011, 'Hm')).toBe('Hm');
  });

  it('a notice that a message could not be sent stands in the tile chat it came from, and an agent that took over says so there too', async () => {
    await paired(92002);
    await open('todo', 'Groceries');
    expect((await world.api('PATCH', '/api/channels/telegram', { as: 'alice', body: { assistant: true } })).status).toBe(200);
    const run = (await world.api<{ run: { id: string } }>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'tell me later', conversation: 'assistant:todo' } })).body.run;
    const trigger = await nextRun(1);
    server().db.prepare(`UPDATE channel_days SET sent = 40 WHERE user_id = '${idFor('alice')}' AND channel = 'telegram'`).run();
    const told = await world.api<{ told: { sent: boolean; reason?: string }[] }>('POST', `/api/workspace/runs/${run.id}/tell`, { headers: { authorization: `Bearer ${trigger.runToken}` }, body: { text: 'Too many today' } });
    expect(told.body.told).toEqual([{ channel: 'telegram', sent: false, reason: 'daily_limit' }]);
    expect((await board('assistant:todo')).some((m) => m.notice === 'channel')).toBe(true);
    expect((await board('assistant')).some((m) => m.notice === 'channel' && m.run === run.id)).toBe(false);
    server().chat.agentTookOver(idFor('alice'), 'claude', 'codex');
    expect((await board('assistant:todo')).at(-1)).toMatchObject({ notice: 'agent' });
  });
});
