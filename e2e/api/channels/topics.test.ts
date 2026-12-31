// The chats about tiles in Telegram. With the bot's topics on, each can have one topic in its person's chat with the bot, who
// is asked in General before it is made: what they write there goes to the tile's chat, and what comes of it goes back
// there. A topic is never closed or deleted by the server, only named as removed. Without topics everything goes into the
// one chat, with the tile chat's title in front.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { channelsOf, letTell, madeRoutine, messagesOf, remarks, withAssistant, type Assistant } from '../support/assistant.ts';
import { boardFiles, publish } from '../support/board.ts';
import { STAND_IN_BOT, type SentMessage } from '../support/telegram-stand-in.ts';
import { createTelegramWorld, pairTelegram, type TelegramWorld } from '../support/telegram-world.ts';
import type { TileChatsResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, DAY_MS } from '../support/world.ts';

const CHAT = 90001;
const NOBODYS_TOPIC = 'belongs to none of your tile chats';

let world: TelegramWorld;
let assistant: Assistant;
afterEach(closeWorlds);

async function begin(topics: boolean): Promise<void> {
  world = await createTelegramWorld({ topics });
  await joined('alice', CHAT);
  assistant = await withAssistant(world, 'alice');
}
/** Somebody with a board of these tiles and a chat with the bot. */
async function joined(handle: string, chat: number, tiles: string[] = ['todo', 'notes']): Promise<void> {
  await world.addUser(handle);
  const files = tiles.flatMap((tile) => [[`widgets/${tile}/index.html`, `<p>${tile}</p>`] as const, [`widgets/${tile}/widget.json`, JSON.stringify({ version: 1, title: tile })] as const]);
  const pinned = tiles.map((widget, n) => ({ widget, x: 0, y: 3 * n, w: 4, h: 3 }));
  await publish(world, handle, boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'Board', pinned }), ...Object.fromEntries(files) }));
  await pairTelegram(world, world.telegram, handle, chat);
}
const open = async (widget: string, title: string, as = 'alice'): Promise<void> => {
  const opened = await world.api('POST', '/api/chat/tiles', { as, body: { widget, title } });
  expect(opened.status, opened.text).toBeLessThan(300);
};
const remove = async (widget: string): Promise<void> => {
  expect((await world.api('DELETE', `/api/chat/tiles/${widget}`, { as: 'alice' })).status).toBe(200);
};
/** The number of a tile chat's topic, which is in the link that the page has to it; null when it has none. */
const topicOf = async (widget: string, as = 'alice'): Promise<number | null> => {
  const { tileChats } = (await world.api<TileChatsResponse>('GET', '/api/chat/tiles', { as })).body;
  const link = tileChats.find((chat) => chat.widget === widget)?.telegramLink;
  if (!link) return null;
  expect(link).toMatch(new RegExp(`^https://t\\.me/${STAND_IN_BOT}/\\d+$`));
  return Number(link.slice(link.lastIndexOf('/') + 1));
};
const itsTopic = (widget: string, as = 'alice'): Promise<number> => waitFor(async () => (await topicOf(widget, as)) ?? undefined);
/** The question in General that waits for an answer: whether a tile chat gets a topic. */
const question = (title: string, chat = CHAT): Promise<SentMessage> =>
  world.telegram.waitFor(() => world.telegram.to(chat).findLast(({ text, buttons }) => buttons.length > 0 && text.startsWith(`Should your tile chat “${title}” get a topic of its own here?`)));
/** Presses a button of it, and gives what is said on the screen. */
const press = async (label: string, title: string, chat = CHAT): Promise<string> => world.telegram.saidAfter(world.telegram.press(chat, await question(title, chat), label));
/** A tile chat whose topic is made, after a yes. */
const withTopic = async (widget: string, title: string, as = 'alice', chat = CHAT): Promise<number> => {
  await open(widget, title, as);
  await press('Yes', title, chat);
  return itsTopic(widget, as);
};
/** What is said in a chat's topic. */
const saidIn = (chat: number, thread: number, part: string) => world.telegram.waitFor(() => world.telegram.to(chat).find(({ text, body }) => body.message_thread_id === thread && text.includes(part)));
const written = async (conversation: string) => (await messagesOf(world, 'alice', conversation)).map(({ text }) => text);
/** A tile's routine that tells its result in Telegram. */
const routineOf = (title: string, widget: string) => madeRoutine(world, 'alice', title, { tell: ['telegram'], widget });
/** What the assistant is given with what the person writes from their phone, where it says "Noted." to it. */
const givenWith = async (write: () => unknown): Promise<string> => {
  const number = assistant.runs().length;
  await write();
  const run = await assistant.run(number);
  await assistant.answers(run, 'Noted.');
  return run.prompt;
};

describe('with the bot’s topics on', () => {
  beforeEach(() => begin(true));

  it('that a tile chat is opened makes no topic: the person is asked in General, once, and after a no what it tells them comes there', async () => {
    await open('todo', 'Groceries');
    const asked = await question('Groceries');
    expect(asked.body).not.toHaveProperty('message_thread_id');
    expect(asked.buttons.map((row) => row.map(({ text }) => text))).toEqual([['Yes', 'No']]);
    expect(await press('No', 'Groceries')).toBe('“Groceries” gets no topic here.');
    await letTell(world, 'alice');
    expect((await assistant.tells(await assistant.asked('remind me', 'assistant:todo'), 'Buy milk')).status).toBe(200);
    const { text, body } = await world.said(CHAT, 'Buy milk');
    expect([text, body.message_thread_id]).toEqual(['Groceries\nBuy milk', undefined]);
    expect([await topicOf('todo'), world.telegram.count('createForumTopic')]).toEqual([null, 0]);
    // They can change their mind where they said no.
    await world.telegram.waitFor(() => asked.text.includes('gets no topic here.'));
    await world.telegram.saidAfter(world.telegram.press(CHAT, asked, 'Make one after all'));
    expect(world.telegram.topics.get(await itsTopic('todo'))?.name).toBe('Groceries');
    expect(world.telegram.to(CHAT).filter(({ text }) => text.includes('topic'))).toEqual([asked]);
    expect([asked.text, asked.buttons]).toEqual(['“Groceries” gets a topic of its own here.', []]);
  });

  it('a tile chat gets one topic, named by its title, however quickly it is asked for twice; the page has a link to it', async () => {
    await Promise.all([open('todo', 'Groceries'), open('todo', 'Groceries')]);
    await press('Yes', 'Groceries');
    const thread = await itsTopic('todo');
    expect(world.telegram.topics.get(thread)).toMatchObject({ chat_id: String(CHAT), name: 'Groceries' });
    expect((await channelsOf(world, 'alice')).telegram?.topics).toBe(true);
    // The next one is made after whatever was still to be made for the first.
    await withTopic('notes', 'Notes');
    expect([...world.telegram.topics.values()].map(({ name }) => name)).toEqual(['Groceries', 'Notes']);
  });

  it('what is written in the topic goes to the tile chat and its answer back into the topic, what is written in General to the board’s assistant, nothing to the builder', async () => {
    const thread = await withTopic('todo', 'Groceries');
    world.telegram.topicText(CHAT, thread, 'what do I need?');
    const inTopic = await assistant.run(0);
    expect(inTopic).toMatchObject({ mode: 'assistant', newConversation: true });
    expect(inTopic.prompt).toContain('"Groceries"');
    expect(inTopic.prompt).toContain('what do I need?');
    await assistant.answers(inTopic, 'Milk and **eggs**.');
    expect((await saidIn(CHAT, thread, 'Milk and eggs.')).body.entities).toEqual([{ type: 'bold', offset: 9, length: 4 }]);
    expect(await written('assistant:todo')).toEqual(['what do I need?', 'Milk and **eggs**.']);

    world.telegram.text(CHAT, 'how is my day?');
    const inGeneral = await assistant.run(1);
    expect(inGeneral.mode).toBe('assistant');
    expect(inGeneral.conversation).not.toBe(inTopic.conversation);
    await assistant.answers(inGeneral, 'Calm.');
    expect((await world.said(CHAT, 'Calm.')).body).not.toHaveProperty('message_thread_id');
    expect(await written('assistant')).toEqual(['how is my day?', 'Calm.']);
    expect(await written('builder')).toEqual([]);
  });

  it('what the server itself answers to words in a topic goes into that topic: a command, and too many codes', async () => {
    const thread = await withTopic('todo', 'Groceries');
    world.telegram.topicText(CHAT, thread, '/help');
    await saidIn(CHAT, thread, '/new');
    for (const last of 'EFGHJK') world.telegram.topicText(CHAT, thread, `WRNG-XYZA-BCD${last}`);
    await saidIn(CHAT, thread, 'this chat has sent too many codes in the last 10 minutes');
  });

  it('what the tile chat’s assistant tells by itself goes into its topic, and stands in the tile chat', async () => {
    const thread = await withTopic('todo', 'Groceries');
    await letTell(world, 'alice');
    const run = await assistant.asked('remind me', 'assistant:todo');
    expect((await assistant.tells(run, 'Buy milk')).status).toBe(200);
    await saidIn(CHAT, thread, 'Buy milk');
    const told = async (conversation: string) => (await messagesOf(world, 'alice', conversation)).filter(({ notice }) => notice === 'told').map(({ text }) => text);
    expect([await told('assistant:todo'), await told('assistant')]).toEqual([['Buy milk'], []]);
  });

  it('what a tile chat reported into its topic is known to who answers there, and not brought up in General', async () => {
    const thread = await withTopic('todo', 'Coach');
    await assistant.reports(await routineOf('Coach', 'todo'), 'How is your knee?');
    await saidIn(CHAT, thread, 'How is your knee?');
    expect(await givenWith(() => world.telegram.text(CHAT, 'Fine again'))).toBe('Fine again');
    const inTopic = await givenWith(() => world.telegram.topicText(CHAT, thread, 'Fine again'));
    expect(inTopic).toContain('the routine "Coach" wrote: "How is your knee?"');
    expect(inTopic).not.toContain('memory/tiles/');
  });

  it('entities refused in a topic: the plain text once more, into the same topic', async () => {
    const thread = await withTopic('todo', 'Groceries');
    world.telegram.topicText(CHAT, thread, 'list?');
    const run = await assistant.run(0);
    world.telegram.hostile('sendMessage', { kind: 'refuse', status: 400, description: "Bad Request: can't parse entities" });
    await assistant.answers(run, 'Some **bold** words');
    expect((await saidIn(CHAT, thread, 'Some bold words')).body).not.toHaveProperty('entities');
    expect(world.telegram.to(CHAT).filter(({ text }) => text.includes('bold words'))).toHaveLength(1);
  });

  it('a topic that the person deleted: the answer goes once into the chat, the title in front as it is, and the person is asked whether there is to be a new topic', async () => {
    const thread = await withTopic('todo', 'My *list*_x');
    world.telegram.topicText(CHAT, thread, 'anything?');
    const run = await assistant.run(0);
    world.telegram.topics.get(thread)!.deleted = true;
    await assistant.answers(run, 'Yes, **this**.');
    const { text, body } = await world.said(CHAT, 'Yes, this.');
    expect(text).toBe('My *list*_x\nYes, this.');
    expect(body).not.toHaveProperty('message_thread_id');
    expect(body.entities).toEqual([{ type: 'bold', offset: 'My *list*_x\nYes, '.length, length: 4 }]);
    await question('My *list*_x');
    expect([await topicOf('todo'), world.telegram.count('createForumTopic')]).toEqual([null, 1]);
    await press('Yes', 'My *list*_x');
    expect(world.telegram.topics.get(await itsTopic('todo'))?.name).toBe('My *list*_x');
    expect(world.telegram.to(CHAT).filter((message) => message.text.includes('Yes, this.'))).toHaveLength(1);
  });

  it('a topic that is no tile chat of the account starts nothing and is told so there; the number of another’s topic counts for nothing', async () => {
    await joined('bob', 90002);
    const bobs = await withTopic('notes', 'Bob notes', 'bob', 90002);
    // One that the person made in their own chat.
    world.telegram.topics.set(4242, { chat_id: String(CHAT), name: 'Mine', deleted: false });
    world.telegram.topicText(CHAT, 4242, 'hello?');
    await saidIn(CHAT, 4242, NOBODYS_TOPIC);
    // Bob's is none in this chat, so it is told in the chat itself.
    await world.taken(world.telegram.topicText(CHAT, bobs, 'hello?'));
    await world.telegram.waitFor(() => world.telegram.to(CHAT).filter(({ text }) => text.includes(NOBODYS_TOPIC)).length === 2);
    expect(assistant.runs()).toEqual([]);
    expect(await written('assistant')).toEqual([]);
    expect(await messagesOf(world, 'bob', 'assistant:notes')).toEqual([]);
  });

  it('removing a tile chat names its topic as removed, in the person’s language, and stops its run without a word to Telegram; what is written there afterwards starts nothing', async () => {
    const thread = await withTopic('todo', 'Groceries');
    world.telegram.topicText(CHAT, thread, 'think about it');
    await assistant.run(0);
    const before = world.telegram.to(CHAT).length;
    await remove('todo');
    await world.telegram.waitFor(() => world.telegram.topics.get(thread)?.name === 'Groceries (removed)');
    world.telegram.topicText(CHAT, thread, 'still there?');
    await saidIn(CHAT, thread, NOBODYS_TOPIC);
    expect(world.telegram.to(CHAT)).toHaveLength(before + 1);
    expect(assistant.runs()).toHaveLength(1);

    const again = await withTopic('todo', 'Groceries');
    expect(again).not.toBe(thread);
    expect((await world.api('PUT', '/api/me', { as: 'alice', body: { language: 'de' } })).status).toBe(200);
    await remove('todo');
    await world.telegram.waitFor(() => world.telegram.topics.get(again)?.name === 'Groceries (entfernt)');
    expect(world.telegram.topics.get(thread)).toMatchObject({ name: 'Groceries (removed)', deleted: false });
    expect(['closeForumTopic', 'deleteForumTopic'].map((method) => world.telegram.count(method))).toEqual([0, 0]);
  });

  it('a new name that Telegram refuses is said in the log and not tried again, and nothing else changes', async () => {
    const thread = await withTopic('todo', 'Groceries');
    world.telegram.hostile('editForumTopic', { kind: 'refuse', status: 400, description: 'Bad Request: TOPIC_ID_INVALID' });
    const before = world.telegram.to(CHAT).length;
    await remove('todo');
    await waitFor(async () => {
      await world.settled();
      return world.logged('telegram.topic-not-renamed').length > 0;
    });
    expect(world.logged('telegram.topic-not-renamed')[0]).toMatch(/@alice\b/);
    await withTopic('notes', 'Notes');
    expect(world.telegram.topics.get(thread)).toMatchObject({ name: 'Groceries', deleted: false });
    expect(world.telegram.count('editForumTopic')).toBe(1);
    // Nothing but the question about the other tile chat.
    expect(world.telegram.to(CHAT)).toHaveLength(before + 1);
  });

  it('while the workspace is away ten messages wait, and the topic is told that there is no more room; that a topic was renamed is no message', async () => {
    const thread = await withTopic('todo', 'Groceries');
    assistant.runner.close();
    await waitFor(async () => !(await world.online('alice')));
    for (let n = 0; n < 10; n++) world.telegram.topicText(CHAT, thread, `waiting ${n}`);
    const before = world.telegram.to(CHAT).length;
    await world.taken(world.telegram.message(CHAT, { message_thread_id: thread, is_topic_message: true, forum_topic_edited: { name: 'Renamed' } }));
    expect(world.telegram.to(CHAT)).toHaveLength(before);
    world.telegram.topicText(CHAT, thread, 'one more');
    const full = await world.telegram.waitFor(() => world.telegram.to(CHAT)[before]);
    expect(full.body.message_thread_id).toBe(thread);
    // They all reach the tile chat when it is back.
    assistant = await withAssistant(world, 'alice');
    await waitFor(async () => (await written('assistant:todo')).includes('waiting 0'));
    expect(await written('assistant:todo')).not.toContain('one more');
  });

  it('unpairing forgets the topics, and a new pairing gets new ones of those that the person said yes to', async () => {
    const thread = await withTopic('todo', 'Groceries');
    expect((await world.api('DELETE', '/api/channels/telegram', { as: 'alice' })).status).toBe(200);
    expect(await topicOf('todo')).toBeNull();
    await pairTelegram(world, world.telegram, 'alice', 90011);
    const again = await itsTopic('todo');
    expect(again).not.toBe(thread);
    expect(world.telegram.topics.get(again)?.chat_id).toBe('90011');
  });

  it('switched off for the bot, everything goes into the chat again with its title; switched on again, the topic is the one it was', async () => {
    const thread = await withTopic('todo', 'Groceries');
    await letTell(world, 'alice');
    world.telegram.topicsOn = false;
    await world.restart();
    assistant = await withAssistant(world, 'alice');
    await waitFor(async () => (await channelsOf(world, 'alice')).telegram?.topics === false);
    expect((await assistant.tells(await assistant.asked('remind me', 'assistant:todo'), 'Buy milk')).status).toBe(200);
    const { text, body } = await world.said(CHAT, 'Buy milk');
    expect(text).toBe('Groceries\nBuy milk');
    expect(body).not.toHaveProperty('message_thread_id');
    world.telegram.topicsOn = true;
    await world.restart();
    expect(await itsTopic('todo')).toBe(thread);
    expect(world.telegram.count('createForumTopic')).toBe(1);
  });
});

describe('without topics', () => {
  beforeEach(() => begin(false));

  it('what a tile chat’s routine and assistant tell arrives in the chat with its title in front, never read as Markdown; what is written there goes to the board’s assistant', async () => {
    const title = '*Shop*_list';
    await open('todo', title);
    await letTell(world, 'alice');
    const { id } = await routineOf('Morning', 'todo');
    expect((await world.api('POST', `/api/routines/${id}/run`, { as: 'alice' })).body.run.conversation).toBe('assistant:todo');
    const run = await assistant.run(0);
    expect((await assistant.tells(run, 'A **note**')).status).toBe(200);
    const tell = await world.said(CHAT, 'A note');
    expect(tell.text).toBe(`${title}\nA note`);
    expect(tell.body.entities).toEqual([{ type: 'bold', offset: `${title}\nA `.length, length: 4 }]);
    await assistant.answers(run, 'Milk.');
    const result = await world.said(CHAT, 'Milk.');
    expect(result.text).toBe(`${title}\nMorning\n\nMilk.`);
    expect(result.body).not.toHaveProperty('entities');
    world.telegram.text(CHAT, 'hello');
    await assistant.answers(await assistant.run(1), 'Hi.');
    expect(await written('assistant')).toEqual(['hello', 'Hi.']);
    expect(world.telegram.count('createForumTopic')).toBe(0);
  });

  it('who answers from the phone is understood: the board’s assistant is given what the tiles’ chats reported in the last 24 hours, with where their notes are, once; from the page it is not', async () => {
    await open('todo', 'My "coach"');
    await open('notes', 'Savings');
    const [coach, savings] = [await routineOf('Coach', 'todo'), await routineOf('Savings', 'notes')];
    await assistant.reports(coach, 'An old question?');
    await world.pass(DAY_MS + 60_000);
    await assistant.reports(coach, 'How is your knee?');
    await assistant.reports(savings, 'Move 50 to the holiday?');
    // On the page each chat is by itself.
    const onPage = await assistant.asked('Hello');
    expect(onPage.prompt).toBe('Hello');
    await assistant.answers(onPage, 'Hi.');
    // A new conversation of the board's chat ends nothing in the tiles'.
    await world.api('POST', '/api/chat/new', { as: 'alice', body: { conversation: 'assistant' } });
    const first = await givenWith(() => world.writes(CHAT, 'Fine again'));
    expect(first).toContain('in the chat of "My \\"coach\\"", whose notes are in memory/tiles/todo/, wrote: "How is your knee?"');
    expect(first).toContain('in the chat of "Savings", whose notes are in memory/tiles/notes/, wrote: "Move 50 to the holiday?"');
    expect(first).toContain('write that answer, with its date, into the notes named there');
    expect(first).not.toContain('An old question?');
    expect(first).toMatch(/\n\nThe user's message:\nFine again$/);
    // Once; then only what is new.
    expect(await givenWith(() => world.writes(CHAT, 'And the holiday: yes'))).toBe('And the holiday: yes');
    await assistant.reports(coach, 'And your foot?');
    const second = await givenWith(() => world.writes(CHAT, 'Fine too'));
    expect(second).toContain('And your foot?');
    expect(second).not.toContain('knee');
    // A new conversation in the tile's chat ends what was asked there.
    await assistant.reports(coach, 'And your back?');
    await world.api('POST', '/api/chat/new', { as: 'alice', body: { conversation: 'assistant:todo' } });
    expect(await givenWith(() => world.writes(CHAT, 'Hm'))).toBe('Hm');
  });

  it('that something could not be sent is said in the tile chat it came from', async () => {
    await open('todo', 'Groceries');
    await letTell(world, 'alice');
    const run = await assistant.asked('tell me later', 'assistant:todo');
    world.telegram.hostile('sendMessage', { kind: 'refuse', status: 403, description: 'Forbidden: bot was blocked by the user' });
    expect((await assistant.tells(run, 'Not to be')).status).toBe(200);
    await waitFor(async () => (await remarks(world, 'alice', 'assistant:todo')).length > 0);
    expect([await remarks(world, 'alice', 'assistant:todo'), await remarks(world, 'alice')]).toEqual([['channel.telegram.refused'], []]);
  });

  it('topics switched on later: the person is asked about tile chats made before, once, and suspended accounts with many of them hold up nobody', async () => {
    await open('todo', 'Groceries');
    const tiles = Array.from({ length: 10 }, (_, n) => `w${n}`);
    for (const [n, handle] of ['ida', 'ivo'].entries()) {
      await joined(handle, 93000 + n, tiles);
      for (const tile of tiles) await open(tile, 'Old', handle);
      await world.admin('suspend', handle);
    }
    expect([await topicOf('todo'), world.telegram.count('createForumTopic')]).toEqual([null, 0]);
    world.telegram.topicsOn = true;
    await world.restart();
    await press('Yes', 'Groceries');
    const thread = await itsTopic('todo');
    await world.restart();
    await waitFor(async () => (await channelsOf(world, 'alice')).telegram?.topics === true);
    expect(await topicOf('todo')).toBe(thread);
    expect(world.telegram.count('createForumTopic')).toBe(1);
  });
});
