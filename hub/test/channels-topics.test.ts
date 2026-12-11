// Tile chats in Telegram, against the stand-in for Telegram's API (telegram-stand-in.ts). With the
// bot's topics on: each tile chat gets one topic in the paired chat (one for two quick openings,
// made also when topics are switched on later, known to a process that does not poll and after a
// restart); a message in it goes to that tile chat, one in General to the board's assistant, never
// to the builder; answers, a tell and its notice stay with the tile chat; entities in a topic and
// the plain resend keep the topic; a topic the person deleted, or closed, sends that message once
// into the chat with the tile chat's title; removing a tile chat closes its topic and never deletes
// it; a topic of no tile chat of the account starts nothing; unpairing forgets the topics. Without
// topics: a tile chat's routine result and tell arrive in the chat with its title in front, never
// read as Markdown; a notice that a message could not be sent is in the tile chat it came from.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelsResponse, ChatMessage, ChatResponse, TelegramPairingResponse, TileChatsResponse } from '../src/shared/types.ts';
import { boardFiles, removeTempDirs, tempDir, type EventStream } from './helpers.ts';
import { STAND_IN_BOT, STAND_IN_TOKEN, TelegramStandIn } from './telegram-stand-in.ts';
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

async function startWorld(options: { dataDir?: string; poll?: boolean } = {}): Promise<World> {
  const made = await createWorld({
    routineTickMs: 0,
    triggerTimeoutMs: 60_000,
    telegramTimes: TIMES,
    telegramOfflineWaitMs: 300,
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

async function begin(topicsOn: boolean): Promise<void> {
  telegram = await TelegramStandIn.start();
  telegram.topicsOn = topicsOn;
  world = await startWorld();
  await ready('alice');
  runner = await world.runner('alice');
  await vi.waitFor(() => expect(server().channels.state('alice').telegram?.bot).toBe(STAND_IN_BOT), { timeout: 3000 });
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
const threadOf = (widget: string, user = 'alice') => server().tileChats.get(user, widget)?.threadId ?? null;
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
/** A tile chat with its topic made. */
async function withTopic(widget: string, title: string): Promise<number> {
  await open(widget, title);
  await vi.waitFor(() => expect(threadOf(widget)).not.toBeNull(), { timeout: 3000 });
  return threadOf(widget)!;
}

describe('with the bot’s topics on', () => {
  beforeEach(() => begin(true));

  it('a tile chat gets one topic, named by its title, however quickly it is asked for twice; the page gets a link to it', async () => {
    await paired(90001);
    await Promise.all([open('todo', 'Groceries'), open('todo', 'Groceries')]);
    await vi.waitFor(() => expect(threadOf('todo')).not.toBeNull(), { timeout: 3000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(telegram.count('createForumTopic')).toBe(1);
    const thread = threadOf('todo')!;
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
      () => {
        expect(threadOf('todo')).not.toBeNull();
        expect(threadOf('todo')).not.toBe(thread);
      },
      { timeout: 3000 },
    );
  });

  it('a topic the person closed: the answer goes once into the chat with the title in front, and the topic stays the tile chat’s', async () => {
    await paired(90006);
    const thread = await withTopic('todo', 'Groceries');
    telegram.topicText(90006, thread, 'anything?');
    const run = await nextRun(1);
    telegram.topics.get(thread)!.closed = true;
    await answerRun(run, 'Still here.');
    const sent = await waitText(90006, 'Still here.');
    expect(sent.text).toBe('Groceries\nStill here.');
    expect(sent.body).not.toHaveProperty('message_thread_id');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(threadOf('todo')).toBe(thread);
    expect(telegram.count('createForumTopic')).toBe(1);
  });

  it('a topic of no tile chat of the account, or of another account’s, starts nothing and is told so in that topic', async () => {
    await ready('bob');
    await paired(90007);
    await paired(90008, 'bob');
    const bobs = await (async () => {
      await open('notes', 'Bob notes', 'bob');
      await vi.waitFor(() => expect(threadOf('notes', 'bob')).not.toBeNull(), { timeout: 3000 });
      return threadOf('notes', 'bob')!;
    })();
    // A topic the person made in their own chat, of no tile chat: told in that topic.
    telegram.topics.set(4242, { chat_id: '90007', name: 'Mine', closed: false, deleted: false });
    telegram.topicText(90007, 4242, 'hello?');
    await telegram.waitFor(() => telegram.to(90007).find((m) => m.text.includes('belongs to none of your tile chats') && m.body.message_thread_id === 4242));
    // The number of another account's topic, sent from this chat: no topic here, so told in the chat itself.
    telegram.topicText(90007, bobs, 'hello?');
    await telegram.waitFor(() => telegram.to(90007).filter((m) => m.text.includes('belongs to none of your tile chats')).length === 2);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(agentRuns()).toEqual([]);
    expect(await board('assistant')).toEqual([]);
  });

  it('removing a tile chat closes its topic, never deletes it, stops its run without a word to Telegram, and a message there afterwards starts nothing', async () => {
    await paired(90009);
    const thread = await withTopic('todo', 'Groceries');
    telegram.topicText(90009, thread, 'think about it');
    await nextRun(1);
    const before = telegram.to(90009).length;
    expect((await world.api('DELETE', '/api/chat/tiles/todo', { as: 'alice' })).status).toBe(200);
    await vi.waitFor(() => expect(telegram.topics.get(thread)?.closed).toBe(true), { timeout: 3000 });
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
  });

  it('unpairing forgets the topics; a new pairing gets new ones', async () => {
    await paired(90010);
    const thread = await withTopic('todo', 'Groceries');
    expect((await world.api('DELETE', '/api/channels/telegram', { as: 'alice' })).status).toBe(200);
    expect(threadOf('todo')).toBeNull();
    await paired(90011);
    await vi.waitFor(() => expect(threadOf('todo')).not.toBeNull(), { timeout: 3000 });
    expect(threadOf('todo')).not.toBe(thread);
    expect(telegram.topics.get(threadOf('todo')!)?.chat_id).toBe('90011');
  });
});

describe('topics switched on later', () => {
  beforeEach(() => begin(false));

  it('tile chats made before get their topic; a process that does not poll knows it, also after a restart', async () => {
    await paired(91001);
    await open('todo', 'Groceries');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(threadOf('todo')).toBeNull();
    expect(telegram.count('createForumTopic')).toBe(0);
    telegram.topicsOn = true;
    await vi.waitFor(() => expect(threadOf('todo')).not.toBeNull(), { timeout: 3000 });
    const thread = threadOf('todo')!;
    await world.close();
    world = await startWorld({ dataDir: world.dataDir, poll: false });
    world.session('alice');
    expect(server().channels.topicsOn()).toBe(true);
    expect((await world.api<ChannelsResponse>('GET', '/api/channels', { as: 'alice' })).body.telegram?.topics).toBe(true);
    expect(threadOf('todo')).toBe(thread);
  });
});

describe('without topics', () => {
  beforeEach(() => begin(false));

  it('a tile chat’s routine result and tell arrive in the chat with its title in front, never read as Markdown; Telegram reaches the board’s assistant only', async () => {
    await paired(92001);
    await open('todo', '*Shop*_list');
    expect((await world.api('PATCH', '/api/channels/telegram', { as: 'alice', body: { assistant: true } })).status).toBe(200);
    const routine = await world.api<{ id: string }>('POST', '/api/routines', { as: 'alice', body: { title: 'Morning', prompt: 'Check the list.', schedule: { kind: 'daily', time: '07:00' }, tell: ['telegram'], widget: 'todo' } });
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

  it('a notice that a message could not be sent stands in the tile chat it came from, and an agent that took over says so there too', async () => {
    await paired(92002);
    await open('todo', 'Groceries');
    expect((await world.api('PATCH', '/api/channels/telegram', { as: 'alice', body: { assistant: true } })).status).toBe(200);
    const run = (await world.api<{ run: { id: string } }>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'tell me later', conversation: 'assistant:todo' } })).body.run;
    const trigger = await nextRun(1);
    server().db.prepare("UPDATE channel_days SET sent = 40 WHERE user_id = 'alice' AND channel = 'telegram'").run();
    const told = await world.api<{ told: { sent: boolean; reason?: string }[] }>('POST', `/api/workspace/runs/${run.id}/tell`, { headers: { authorization: `Bearer ${trigger.runToken}` }, body: { text: 'Too many today' } });
    expect(told.body.told).toEqual([{ channel: 'telegram', sent: false, reason: 'daily_limit' }]);
    expect((await board('assistant:todo')).some((m) => m.notice === 'channel')).toBe(true);
    expect((await board('assistant')).some((m) => m.notice === 'channel' && m.run === run.id)).toBe(false);
    server().chat.agentTookOver('alice', 'claude', 'codex');
    expect((await board('assistant:todo')).at(-1)).toMatchObject({ notice: 'agent' });
  });
});
