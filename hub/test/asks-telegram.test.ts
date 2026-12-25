// A question in Telegram (asks.ts, ask-telegram.ts, channels.ts), against the stand-in for its API: it
// goes to the paired chat of whoever is asked with a button per answer; a press counts for the account
// that chat is paired with at that moment and for no other, wakes no workspace and starts no run; pressed
// twice, late, or after the share ended; the reminder there; the switch and the day's 40; and a question
// an assistant prepared, sent off by its own person's press and by nothing else.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { askMessage, askPress, preparedMessage } from '../src/ask-telegram.ts';
import type { Ask, AsksResponse, ChannelsResponse, PreparedAsk, TelegramPairingResponse } from '../src/shared/types.ts';
import { allMessages } from './chat-records.ts';
import { boardFiles, idFor, removeTempDirs, tempDir, type EventStream } from './helpers.ts';
import { STAND_IN_TOKEN, TelegramStandIn, type SentMessage } from './telegram-stand-in.ts';
import { createWorld, REPORT, type World } from './world.ts';

const TIMES = { pollSeconds: 1, backoffMs: [60, 120, 240], refusedMs: 400, conflictMs: 300, emptyMinMs: 100, requestMs: 1500, outboxEveryMs: 100 };
const CHAT = { alice: 81001, bob: 81002, carol: 81003 };

let telegram: TelegramStandIn;
let tokenFile: string;
let world: World;
let clock = 0;
const server = () => world.hub.context.server!;

beforeAll(async () => {
  tokenFile = path.join(await tempDir('hub-telegram-secret-'), 'telegram-token');
  fs.writeFileSync(tokenFile, `${STAND_IN_TOKEN}\n`, { mode: 0o600 });
});
beforeEach(async () => {
  clock = Date.parse('2027-01-04T11:00:00Z') - Date.now();
  telegram = await TelegramStandIn.start();
  world = await createWorld({ now: () => Date.now() + clock, askTickMs: 0, routineTickMs: 0, lineTellTickMs: 0, triggerTimeoutMs: 60_000, telegramTimes: TIMES, telegramOfflineWaitMs: 300, config: { appName: 'Example', telegram: { tokenFile, apiUrl: telegram.url } } });
  server().channels.start();
  for (const [handle, name] of [['alice', 'Alice'], ['bob', 'Bob'], ['carol', 'Carol']] as const) {
    world.addUser(handle, name);
    server().accounts.setTimezone(idFor(handle), 'Europe/Berlin');
  }
  const files = boardFiles({
    'board.json': JSON.stringify({ version: 1, title: 'Board', pinned: [{ widget: 'rides', x: 0, y: 0, w: 4, h: 3 }] }),
    'widgets/rides/widget.json': JSON.stringify({ version: 1, title: 'Rides', de: { title: 'Fahrten' } }),
    'widgets/rides/index.html': '<!doctype html><p>x</p>',
  });
  for (const view of ['published', 'draft']) await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: 'alice', body: { commit: 'abc1234', files } });
  await world.api('PUT', '/api/data/rides', { as: 'alice', body: { days: [{ id: 'thu', name: 'Thursday' }] } });
  for (const person of ['bob', 'carol']) await give(person);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await world.close();
  await telegram.close();
});
afterAll(removeTempDirs);

const give = (person: string) => world.api('PUT', `/api/shares/rides/people/${person}`, { as: 'alice', body: { access: 'view' } });
async function pair(handle: keyof typeof CHAT, chat = CHAT[handle]): Promise<void> {
  const { body } = await world.api<TelegramPairingResponse>('POST', '/api/channels/telegram/pairing', { as: handle });
  telegram.text(chat, body.code);
  await telegram.waitFor(() => telegram.to(chat).find((m) => m.text.includes(`@${handle}`)));
}
async function ask(people: string[] = ['bob'], more: Record<string, unknown> = {}): Promise<string> {
  const res = await world.api<Ask>('POST', '/api/asks', { as: 'alice', body: { owner: 'alice', widget: 'rides', text: 'Who can drive on Thursday?', answers: ['Yes', 'No'], need: 0, until: null, people, ...more } });
  expect(res.status, res.text).toBe(201);
  return res.body.id;
}
const asks = async (as: string) => (await world.api<AsksResponse>('GET', '/api/asks', { as })).body;
/** The newest message to a chat that holds `part`. */
const message = (chat: number, part: string): Promise<SentMessage> => telegram.waitFor(() => telegram.to(chat).filter((m) => m.text.includes(part)).at(-1));
const labels = (one: SentMessage) => one.buttons.map((row) => row.map((button) => button.text));
/** What was asked and answered so far has gone through the loop. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 300));

describe('a question to somebody whose chat is paired', () => {
  it('comes there with a button per answer; a press counts, is said, and can be changed until it is settled', async () => {
    await pair('bob');
    const id = await ask(['bob', 'carol']);
    const got = await message(CHAT.bob, 'Alice asks');
    expect(got.text).toBe('Alice asks: Who can drive on Thursday?\n\nTile “Rides” of Alice. Alice sees your answer.');
    expect(got.buttons).toEqual([[{ text: 'Yes', callback_data: `ask:${id}:0` }, { text: 'No', callback_data: `ask:${id}:1` }]]);
    expect(got.body).not.toHaveProperty('parse_mode');
    // The bot asks Telegram for presses; the message names nobody else who was asked.
    expect(telegram.seen.findLast((s) => s.method === 'getUpdates')!.body.allowed_updates).toEqual(['message', 'callback_query']);
    expect(got.text).not.toContain('Carol');
    expect(await telegram.saidAfter(telegram.press(CHAT.bob, got, 'No'))).toBe('Your answer: No.');
    await telegram.waitFor(() => got.text.includes('Your answer'));
    expect(got.text).toContain('Your answer: No. You can change it until this is settled.');
    expect(labels(got)).toEqual([['Yes', '✓ No']]);
    expect((await asks('alice')).asks[0]).toMatchObject({ id, counts: [0, 1] });
    // The same once more changes nothing and disturbs nobody.
    expect(await telegram.saidAfter(telegram.press(CHAT.bob, got, '✓ No'))).toBe('Your answer: No.');
    await telegram.saidAfter(telegram.press(CHAT.bob, got, 'Yes'));
    await telegram.waitFor(() => got.text.includes('Your answer: Yes.'));
    expect((await asks('alice')).asks[0]).toMatchObject({ counts: [1, 0] });
    // The last who answers settles it, and the message says so without buttons.
    await pair('carol');
    await world.api('PUT', `/api/asks/${id}/answer`, { as: 'carol', body: { answer: 1 } });
    expect(await telegram.saidAfter(telegram.press(CHAT.bob, got, 'No'))).toBe('This is settled.');
    await telegram.waitFor(() => got.buttons.length === 0);
    expect(got.text).toContain('Your answer: Yes. This is settled.');
    expect((await asks('alice')).asks[0]).toMatchObject({ counts: [1, 1], ending: 'settled' });
  });

  it('wakes no workspace, starts no run and leaves nothing to take up later', async () => {
    await pair('bob');
    const awake = vi.spyOn(server().sleep, 'awake');
    await ask(['bob'], { need: 1 });
    const got = await message(CHAT.bob, 'Alice asks');
    await telegram.saidAfter(telegram.press(CHAT.bob, got, 'Yes'));
    await telegram.waitFor(() => got.text.includes('This is settled.'));
    expect(awake).not.toHaveBeenCalled();
    for (const table of ['telegram_inbox', 'telegram_outbox']) expect(server().db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
    expect([...server().chat.underway()]).toEqual([]);
    for (const who of ['alice', 'bob']) expect((await allMessages(world, idFor(who))).filter((m) => m.role === 'user')).toEqual([]);
  });

  it('somebody else’s yes settles it: a late press hears that, and the message has no buttons any more', async () => {
    await pair('bob');
    const id = await ask(['bob', 'carol'], { need: 1 });
    const got = await message(CHAT.bob, 'Alice asks');
    await world.api('PUT', `/api/asks/${id}/answer`, { as: 'carol', body: { answer: 0 } });
    expect(await telegram.saidAfter(telegram.press(CHAT.bob, got, 'Yes'))).toBe('This is settled.');
    await telegram.waitFor(() => got.buttons.length === 0);
    expect(got.text).toBe('This is settled.');
    expect((await asks('alice')).asks[0]!.people).toMatchObject([{ name: 'Bob', answer: null }, { name: 'Carol', answer: 0 }]);
  });
});

describe('whose press it is', () => {
  it('only the chat paired with the person who was asked, at that moment, whatever the button says', async () => {
    await pair('bob');
    await pair('carol');
    const id = await ask(['bob']);
    const got = await message(CHAT.bob, 'Alice asks');
    // Carol, who has the tile and was not asked, sends Bob's button from her chat; so does a stranger.
    const carols = telegram.to(CHAT.carol)[0]!;
    expect(await telegram.saidAfter(telegram.press(CHAT.carol, carols, '', `ask:${id}:0`))).toBe('This question is no longer there.');
    telegram.press(99999, got, 'Yes');
    // Somebody else's name in a press from Bob's chat, a group, a channel's bot, and data that is no button.
    const from = (chat: Record<string, unknown>, person: Record<string, unknown>, data: unknown) => telegram.raw({ callback_query: { id: '1', from: person, message: { message_id: got.message_id, chat }, data } });
    from({ id: CHAT.bob, type: 'private' }, { id: 99999, is_bot: false }, `ask:${id}:0`);
    from({ id: CHAT.bob, type: 'group' }, { id: CHAT.bob, is_bot: false }, `ask:${id}:0`);
    from({ id: CHAT.bob, type: 'private' }, { id: CHAT.bob, is_bot: true }, `ask:${id}:0`);
    for (const data of [`ask:${id}:9`, `ask:${id}:00`, `ask:${id}:-1`, `ask:${id}`, `ask:as_x:0`, `ask:${id}:0 `, '', null, 7, { a: 1 }, 'x'.repeat(500)]) from({ id: CHAT.bob, type: 'private' }, { id: CHAT.bob, is_bot: false }, data);
    telegram.raw({ callback_query: 'text' });
    telegram.raw({ callback_query: { id: '1' } });
    await quiet();
    expect((await asks('alice')).asks[0]).toMatchObject({ counts: [0, 0] });
    expect(got.text).toContain('Alice asks');
    // The chat goes to Carol: from then on Bob's button there is hers, and she was not asked.
    await world.api('DELETE', '/api/channels/telegram', { as: 'bob' });
    telegram.press(CHAT.bob, got, 'Yes');
    await quiet();
    await pair('carol', CHAT.bob);
    await telegram.saidAfter(telegram.press(CHAT.bob, got, 'Yes'));
    expect((await asks('alice')).asks[0]).toMatchObject({ counts: [0, 0] });
  });

  it('the pairing that ends while the press is on its way ends the press', async () => {
    await pair('bob');
    const id = await ask(['bob']);
    const got = await message(CHAT.bob, 'Alice asks');
    const hold = server().snapshots.hold.bind(server().snapshots);
    vi.spyOn(server().snapshots, 'hold').mockImplementationOnce(async (...args) => {
      server().channels.unpair(idFor('bob'));
      return hold(...args);
    });
    await telegram.saidAfter(telegram.press(CHAT.bob, got, 'Yes'));
    expect((await asks('alice')).asks[0]).toMatchObject({ id, counts: [0, 0] });
  });

  it('after the share ended the question is gone from the message; a suspended account is silent', async () => {
    await pair('bob');
    await ask(['bob', 'carol']);
    const got = await message(CHAT.bob, 'Alice asks');
    await world.api('DELETE', '/api/shares/rides/people/bob', { as: 'alice' });
    expect(await telegram.saidAfter(telegram.press(CHAT.bob, got, 'Yes'))).toBe('This question is no longer there.');
    await telegram.waitFor(() => got.buttons.length === 0);
    expect(got.text).toBe('This question is no longer there.');
    await give('bob');
    await ask(['bob'], { text: 'And on Friday?' });
    const other = await message(CHAT.bob, 'And on Friday?');
    server().accounts.setSuspended(idFor('bob'), true);
    const press = telegram.press(CHAT.bob, other, 'Yes');
    await quiet();
    expect(telegram.seen.some((s) => s.body.callback_query_id === press)).toBe(false);
    expect((await asks('alice')).asks.find((one) => one.text === 'And on Friday?')).toMatchObject({ counts: [0, 0] });
  });

  it('two presses in a row: the last one is the answer; a hundred at once are held back', async () => {
    await pair('bob');
    await ask(['bob', 'carol']);
    const got = await message(CHAT.bob, 'Alice asks');
    const [yes, no] = [got.buttons[0]![0]!.callback_data, got.buttons[0]![1]!.callback_data];
    for (let i = 0; i < 5; i++) for (const data of [yes, no]) telegram.press(CHAT.bob, got, '', data);
    await telegram.waitFor(() => telegram.count('answerCallbackQuery') === 10);
    await telegram.waitFor(() => labels(got)[0]?.[1] === '✓ No');
    expect((await asks('alice')).asks[0]).toMatchObject({ counts: [0, 1] });
    for (let i = 0; i < 90; i++) telegram.press(CHAT.bob, got, '', yes);
    await telegram.waitFor(() => telegram.count('answerCallbackQuery') === 100, 10_000);
    expect(telegram.seen.filter((s) => s.method === 'answerCallbackQuery' && s.body.text === 'Too many at once. Try again in a moment.')).toHaveLength(40);
  }, 20_000);
});

describe('the reminder, the switch and the day', () => {
  it('the reminder comes there once with its buttons, and says that it is one', async () => {
    await pair('bob');
    await ask(['bob', 'carol']);
    const got = await message(CHAT.bob, 'Alice asks');
    clock += 25 * 60 * 60_000;
    server().asks.tick();
    await quiet();
    expect(telegram.to(CHAT.bob).filter((m) => m.text.startsWith('Reminder'))).toEqual([]);
    clock += 6 * 60 * 60_000;
    server().asks.tick();
    server().asks.tick();
    const reminder = await message(CHAT.bob, 'Reminder. Alice asks: Who can drive on Thursday?');
    expect(labels(reminder)).toEqual([['Yes', 'No']]);
    await telegram.saidAfter(telegram.press(CHAT.bob, reminder, 'Yes'));
    await quiet();
    // The first message still has its buttons; pressed there, it says the same.
    await telegram.saidAfter(telegram.press(CHAT.bob, got, 'Yes'));
    await telegram.waitFor(() => got.text.includes('Your answer: Yes.'));
    server().asks.tick();
    await quiet();
    expect(telegram.to(CHAT.bob).filter((m) => String(m.body.text).startsWith('Reminder'))).toHaveLength(1);
  });

  it('is not sent to who has answered or was taken off before it went, and "Ask again" says so', async () => {
    await pair('bob');
    const id = await ask(['bob', 'carol']);
    await message(CHAT.bob, 'Alice asks');
    expect((await world.api('POST', `/api/asks/${id}/again`, { as: 'alice' })).status).toBe(200);
    expect((await message(CHAT.bob, 'Alice asks again')).text).toContain('Alice asks again: Who can drive on Thursday?');
    // Queued, and its share gone before it went: nothing goes.
    server().db.prepare('UPDATE telegram_offset SET next = next').run();
    const before = telegram.to(CHAT.bob).length;
    const queued = ask(['bob'], { text: 'Gone before it went?' });
    vi.spyOn(server().asks, 'inTelegram').mockImplementationOnce(async (person, one) => {
      await world.api('DELETE', '/api/shares/rides/people/bob', { as: 'alice' });
      vi.restoreAllMocks();
      return server().asks.inTelegram(person, one);
    });
    await queued;
    await quiet();
    expect(telegram.to(CHAT.bob)).toHaveLength(before);
    expect(server().db.prepare('SELECT COUNT(*) AS n FROM telegram_outbox').get()).toEqual({ n: 0 });
  });

  it('the switch is on with the pairing, stays as it was chosen, and off keeps questions in the bell only', async () => {
    await pair('bob');
    const state = async () => (await world.api<ChannelsResponse>('GET', '/api/channels', { as: 'bob' })).body.telegram!;
    expect(await state()).toMatchObject({ asks: true, assistant: false });
    const off = await world.api<ChannelsResponse>('PATCH', '/api/channels/telegram', { as: 'bob', body: { asks: false } });
    expect(off.body.telegram).toMatchObject({ asks: false, assistant: false });
    expect((await world.api('PATCH', '/api/channels/telegram', { as: 'bob', body: { asks: 'no' } })).status).toBe(400);
    const sent = telegram.to(CHAT.bob).length;
    await ask(['bob']);
    await quiet();
    expect(telegram.to(CHAT.bob)).toHaveLength(sent);
    expect((await asks('bob')).asks).toHaveLength(1);
    // Paired anew, the choice is kept.
    await pair('bob');
    expect(await state()).toMatchObject({ asks: false });
  });

  it('counts toward the 40 a day of the channel, and past them it stays in the bell without a word', async () => {
    await pair('bob');
    server().db.prepare(`UPDATE channel_days SET sent = 39 WHERE user_id = '${idFor('bob')}' AND channel = 'telegram'`).run();
    await ask(['bob']);
    await message(CHAT.bob, 'Alice asks');
    await ask(['bob'], { text: 'And on Friday?' });
    await quiet();
    expect(telegram.to(CHAT.bob).some((m) => m.text.includes('Friday'))).toBe(false);
    expect((await asks('bob')).asks).toHaveLength(2);
    expect((await world.api<ChannelsResponse>('GET', '/api/channels', { as: 'bob' })).body.telegram!.sentToday).toBe(40);
  });
});

describe('a prepared question in the chat of the person it is prepared for', () => {
  let runner: EventStream;
  beforeEach(async () => {
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT });
    await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } });
    runner = await world.runner('alice');
    await pair('alice');
    await pair('bob');
  });
  const runs = () => runner.events.filter((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run').map((e) => e.data as Record<string, any>);
  /** A run that came by Telegram prepares a question and answers. */
  async function preparedThere(more: Record<string, unknown> = {}): Promise<{ id: string; got: SentMessage }> {
    const n = runs().length;
    telegram.message(CHAT.alice, { text: 'Ask who can drive', date: Math.floor((Date.now() + clock) / 1000) });
    const run = await telegram.waitFor(() => runs()[n]);
    await world.answer('alice', run.id, true);
    const made = await world.api<PreparedAsk>('POST', `/api/workspace/runs/${run.run}/asks`, { headers: { authorization: `Bearer ${run.runToken}` }, body: { widget: 'rides', text: 'Who can drive on Thursday?', to: 'everyone', ...more } });
    expect(made.status, made.text).toBe(201);
    await quiet();
    expect(telegram.to(CHAT.alice).some((m) => m.text.includes('Ready to send'))).toBe(false);
    await world.api('POST', `/api/workspace/runs/${run.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'I prepared it.', error: null, commit: null }] } });
    await message(CHAT.alice, 'I prepared it.');
    return { id: made.body.id, got: await message(CHAT.alice, 'Ready to send') };
  }

  it('stands after the answer with everything it would send, and goes by the person’s press alone', async () => {
    const { id, got } = await preparedThere({ until: '2027-01-06T18:00', change: { list: 'days', id: 'thu', set: { who: '$name' } } });
    expect(got.text).toBe(
      'Ready to send. Nobody has been asked yet.\n\n“Who can drive on Thursday?”\n\nTo: Bob, Carol.\nAnswers: Yes, No.\nSettled when: One says yes. Ends Wed 6 Jan, 18:00.\nThe first yes is entered: Thursday, who = their name.\nTile “Rides”.\n\nTo change it, open your board.',
    );
    expect(got.buttons).toEqual([[{ text: 'Ask 2 people', callback_data: `ask:${id}:1` }, { text: 'No', callback_data: `ask:${id}:0` }]]);
    expect(telegram.to(CHAT.bob).some((m) => m.text.includes('Alice asks'))).toBe(false);
    // Bob knows its id and presses for it from his own chat.
    expect(await telegram.saidAfter(telegram.press(CHAT.bob, telegram.to(CHAT.bob)[0]!, '', `ask:${id}:1`))).toBe('This question is no longer there.');
    expect((await asks('bob')).asks).toEqual([]);
    telegram.press(CHAT.alice, got, 'Ask 2 people');
    telegram.press(CHAT.alice, got, 'Ask 2 people');
    await telegram.waitFor(() => got.buttons.length === 0);
    expect(got.text).toBe('Asked Bob, Carol: “Who can drive on Thursday?”');
    expect((await message(CHAT.bob, 'Alice asks')).buttons).toHaveLength(1);
    await quiet();
    expect((await asks('alice')).asks).toHaveLength(1);
    expect((await asks('alice')).prepared).toMatchObject([{ id, ask: (await asks('alice')).asks[0]!.id }]);
  });

  it('"No" drops it, and a press after that finds nothing', async () => {
    const { id, got } = await preparedThere();
    const buttons = { ...got, buttons: got.buttons };
    telegram.press(CHAT.alice, got, 'No');
    await telegram.waitFor(() => got.buttons.length === 0);
    expect(got.text).toBe('Not asked: “Who can drive on Thursday?”');
    expect(await telegram.saidAfter(telegram.press(CHAT.alice, buttons, 'Ask 2 people'))).toBe('This question is no longer there.');
    expect(await asks('alice')).toEqual({ asks: [], prepared: [] });
    expect(id).toMatch(/^pa_/);
  });

  it('one that cannot go any more says why, and keeps its buttons', async () => {
    const { got } = await preparedThere({ until: '2027-01-04T18:00' });
    clock += 8 * 60 * 60_000;
    expect(await telegram.saidAfter(telegram.press(CHAT.alice, got, 'Ask 2 people'))).toBe('Its time is over. Change it on your board.');
    await quiet();
    expect(labels(got)).toEqual([['Ask 2 people', 'No']]);
    expect((await asks('bob')).asks).toEqual([]);
  });

  it('a routine’s goes there where its result does; one of the board’s chat stays on the board', async () => {
    for (const [title, tell] of [['Loud', ['telegram']], ['Silent', []]] as const) {
      const { body } = await world.api('POST', '/api/routines', { as: 'alice', body: { title, prompt: 'Plan.', schedule: { kind: 'daily', times: ['07:00'] }, tell } });
      const started = await world.api('POST', `/api/routines/${body.id}/run`, { as: 'alice' });
      const run = await telegram.waitFor(() => runs().find((one) => one.run === started.body.run.id));
      await world.answer('alice', run.id, true);
      await world.api('POST', `/api/workspace/runs/${run.run}/asks`, { headers: { authorization: `Bearer ${run.runToken}` }, body: { widget: 'rides', text: `${title}, who can drive?`, to: ['Bob'] } });
      await world.api('POST', `/api/workspace/runs/${run.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'NOTHING', error: null, commit: null }] } });
    }
    await message(CHAT.alice, 'Loud, who can drive?');
    await quiet();
    expect(telegram.to(CHAT.alice).some((m) => m.text.includes('Silent'))).toBe(false);
    expect((await asks('alice')).prepared).toHaveLength(2);
  });
});

describe('the words', () => {
  const question = (more: Partial<Ask> = {}): Ask => ({
    id: 'as_0123456789abcdef', ref: '@alice/rides', title: 'Rides', owner: 'Alice', asker: 'Alice', byMe: false, byOwner: true, text: 'Who can drive?', answers: ['Yes', 'No'], need: 1,
    at: '', until: '', timed: false, ending: null, endedAt: null, asked: 1, counts: [0, 0], mine: { answer: null }, ...more,
  });

  it('a name or a title never becomes a link or a command, and long answers stand below each other', () => {
    const message = askMessage(question({ asker: 'evil.example', owner: '@bob', title: '/unpair https://evil.example/x', answers: ['I can do it', 'No', 'Maybe'] }), 'asks', 'en')!;
    expect(message.text).toBe('evil example asks: Who can drive?\n\nTile “unpair https evil example x” of bob. evil example sees your answer.');
    expect(message.buttons.map((row) => row.length)).toEqual([1, 1, 1]);
    // A title that would be read as one across the hub's own words is not sent at all.
    expect(askMessage(question({ text: 'See evil.example' }), 'asks', 'en')).toBeNull();
    const prepared: PreparedAsk = { id: 'pa_0123456789abcdef', ref: 'rides', title: 'a.example', text: 'Who?', answers: ['Yes', 'No'], need: 1, until: null, people: [{ id: 'b', name: 'Bob' }, { id: 'c', name: 'Carol', not: 'today' }], change: { list: 'l', id: '1', item: 'www.example', values: [['done', true]] }, run: 'r', routine: null, at: '', ask: null };
    const ready = preparedMessage(prepared, 'en', 'UTC')!;
    expect(ready.text).toContain('To: Bob.');
    expect(ready.text).toContain('The first yes is entered: www example, done = yes.');
    expect(ready.buttons[0]![0]!.text).toBe('Ask 1 person');
    expect(preparedMessage({ ...prepared, people: [] }, 'en', 'UTC')).toBeNull();
  });

  it('in German', () => {
    const message = askMessage(question({ answers: ['Ja', 'Nein'], change: { list: 'l', id: '1', item: 'x', values: [['who', '$name']] } }), 'reminder', 'de')!;
    expect(message.text).toBe('Erinnerung. Alice fragt: Who can drive?\n\nKachel „Rides“ von Alice. Alice sieht deine Antwort. Ist deins das erste Ja, wird dein Name in die Kachel eingetragen.');
  });

  it('a button’s data is read strictly', () => {
    expect(askPress('ask:as_0123456789abcdef:4')).toEqual({ id: 'as_0123456789abcdef', prepared: false, value: 4 });
    expect(askPress('ask:pa_0123456789abcdef:1')).toEqual({ id: 'pa_0123456789abcdef', prepared: true, value: 1 });
    for (const none of ['ask:xx_0123456789abcdef:1', 'ask:as_0123456789abcde:1', 'ask:as_0123456789abcdef:12', 'x ask:as_0123456789abcdef:1', 'ask:as_0123456789abcdef:1\n', undefined, 1]) expect(askPress(none), String(none)).toBeNull();
  });
});
