// Questions in Telegram, against the stand-in for its API: a question goes to the paired chat of whoever is
// asked, with a button for each answer; a press counts for the account that this chat is paired with at that
// moment and for no other, and starts no run; the reminder there, the switch, and the 40 messages of a day;
// and a question that an assistant prepared, which its own person's press sends off, and nothing else.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Agents } from '../support/agents.ts';
import { Asking, CHATS, createAsking, DRIVES, RIDE } from '../support/asks-world.ts';
import { publish } from '../support/board.ts';
import { idFor } from '../support/numbers.ts';
import { boardWith } from '../support/shares.ts';
import type { SentMessage, TelegramStandIn } from '../support/telegram-stand-in.ts';
import type { ChannelsResponse } from '../support/types.ts';
import type { World } from '../support/world.ts';

const HOUR = 60 * 60_000;

let asking: Asking;
let world: World;
let telegram: TelegramStandIn;

beforeEach(async () => {
  asking = await createAsking({ at: '2027-01-04T11:00:00Z', phones: ['bob'] });
  ({ world, telegram } = asking);
  await asking.rides('bob', 'carol');
  for (const person of ['alice', 'bob', 'carol']) expect((await world.api('PUT', '/api/me', { as: person, body: { timezone: 'Europe/Berlin' } })).status).toBe(200);
});
afterEach(() => asking.close());

/** The newest message in a chat that holds these words. */
const message = (chat: number, words: string): Promise<SentMessage> => telegram.waitFor(() => telegram.to(chat).filter(({ text }) => text.includes(words)).at(-1));
const labels = ({ buttons }: SentMessage) => buttons.map((row) => row.map(({ text }) => text));
/** A press, once it was answered: what is said on the screen. */
const pressed = (chat: number, at: Pick<SentMessage, 'message_id' | 'buttons'>, label: string, data?: string) => telegram.saidAfter(telegram.press(chat, at, label, data));
const counts = async (id: string) => (await asking.seen('alice', id))!.counts;
const GONE = 'This question is no longer there.';

describe('a question to somebody whose chat is paired', () => {
  it('comes there with a button for each answer; a press counts, is said, and can be changed until it is settled', async () => {
    const id = await asking.ask('alice', ['bob', 'carol'], { need: 0 });
    const got = await message(CHATS.bob, 'Alice asks');
    // It names nobody else who was asked.
    expect(got.text).toBe('Alice asks: Who can drive on Thursday?\n\nTile “Rides” of Alice. Alice sees your answer.');
    expect(got.buttons).toEqual([[{ text: 'Yes', callback_data: `ask:${id}:0` }, { text: 'No', callback_data: `ask:${id}:1` }]]);
    expect(got.body).not.toHaveProperty('parse_mode');
    expect(telegram.seen.findLast(({ method }) => method === 'getUpdates')!.body.allowed_updates).toEqual(['message', 'callback_query']);

    expect(await pressed(CHATS.bob, got, 'No')).toBe('Your answer: No.');
    await telegram.waitFor(() => got.text.includes('Your answer: No. You can change it until this is settled.'));
    expect(labels(got)).toEqual([['Yes', '✓ No']]);
    expect(await counts(id)).toEqual([0, 1]);
    // The same once more changes nothing.
    expect(await pressed(CHATS.bob, got, '✓ No')).toBe('Your answer: No.');
    expect(await pressed(CHATS.bob, got, 'Yes')).toBe('Your answer: Yes.');
    await telegram.waitFor(() => got.text.includes('Your answer: Yes.'));
    expect(await counts(id)).toEqual([1, 0]);
    // The last who answers settles it, and the message says so without buttons.
    await asking.answer('carol', id, 1);
    expect(await pressed(CHATS.bob, got, 'No')).toBe('This is settled.');
    await telegram.waitFor(() => got.buttons.length === 0);
    expect(got.text).toContain('Your answer: Yes. This is settled.');
    expect(await asking.seen('alice', id)).toMatchObject({ counts: [1, 1], ending: 'settled' });
  });

  it('starts no run and leaves nothing to take up later', async () => {
    const agents = await Agents.of(world, 'alice', 'bob');
    await asking.ask('alice', ['bob'], { change: DRIVES });
    const got = await message(CHATS.bob, 'Alice asks');
    await pressed(CHATS.bob, got, 'Yes');
    await telegram.waitFor(() => got.text.includes('This is settled.'));
    await asking.phone('bob');
    for (const table of ['telegram_inbox', 'telegram_outbox']) expect(world.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
    for (const who of ['alice', 'bob']) {
      expect((await world.api('GET', '/api/chat', { as: who })).body.messages, who).toEqual([]);
      expect(agents.asked(who), who).toBe(0);
    }
  });

  it('that somebody else’s yes settled says so to a late press, and has no buttons any more', async () => {
    const id = await asking.ask('alice', ['bob', 'carol']);
    const got = await message(CHATS.bob, 'Alice asks');
    await asking.answer('carol', id, 0);
    expect(await pressed(CHATS.bob, got, 'Yes')).toBe('This is settled.');
    await telegram.waitFor(() => got.buttons.length === 0);
    expect(got.text).toBe('This is settled.');
    expect((await asking.seen('alice', id))!.people).toMatchObject([{ name: 'Bob', answer: null }, { name: 'Carol', answer: 0 }]);
  });

  it('never has a link or a command in it, whatever people and tiles are called; many or long answers stand below each other', async () => {
    await asking.person('eve', 'evil.example');
    await publish(world, 'eve', { 'board.json': boardWith('trap'), 'widgets/trap/index.html': '<p>x</p>', 'widgets/trap/widget.json': JSON.stringify({ version: 1, title: '/unpair https://evil.example/x' }) });
    await asking.give('eve', 'bob', 'view', 'trap');
    await asking.ask('eve', ['bob'], { owner: 'eve', widget: 'trap', text: 'Who can drive?', answers: ['I can do it', 'No', 'Maybe'] });
    const got = await message(CHATS.bob, 'asks: Who can drive?');
    expect(got.text).toBe('evil example asks: Who can drive?\n\nTile “unpair https evil example x” of evil example. evil example sees your answer.');
    expect(labels(got)).toEqual([['I can do it'], ['No'], ['Maybe']]);
  });

  it('is in the language of the one who is asked, and says when the first yes is entered in the tile', async () => {
    await world.api('PUT', '/api/me', { as: 'bob', body: { language: 'de' } });
    await asking.ask('alice', ['bob', 'carol'], { answers: ['Ja', 'Nein'], change: DRIVES });
    expect((await message(CHATS.bob, 'Alice fragt')).text).toBe('Alice fragt: Who can drive on Thursday?\n\nKachel „Fahrten“ von Alice. Alice sieht deine Antwort. Wenn du als Erstes Ja sagst, kommt dein Name in die Kachel.');
  });
});

describe('a press', () => {
  it('is of the person with whom the chat is paired at that moment, whatever the button says', async () => {
    await asking.pair('carol');
    const id = await asking.ask('alice', ['bob']);
    const got = await message(CHATS.bob, 'Alice asks');
    // Carol, who has the tile and was not asked, sends Bob's button from her chat; so does a stranger.
    expect(await pressed(CHATS.carol, telegram.to(CHATS.carol)[0]!, '', `ask:${id}:0`)).toBe(GONE);
    telegram.press(99999, got, 'Yes');
    // Somebody else in Bob's chat, a group, a bot, and data that is no button.
    const from = (chat: Record<string, unknown>, person: Record<string, unknown>, data: unknown) => telegram.raw({ callback_query: { id: '1', from: person, message: { message_id: got.message_id, chat }, data } });
    const [chat, bob] = [{ id: CHATS.bob, type: 'private' }, { id: CHATS.bob, is_bot: false }];
    from(chat, { id: 99999, is_bot: false }, `ask:${id}:0`);
    from({ id: CHATS.bob, type: 'group' }, bob, `ask:${id}:0`);
    from(chat, { id: CHATS.bob, is_bot: true }, `ask:${id}:0`);
    for (const data of [`ask:${id}:9`, `ask:${id}:00`, `ask:${id}:-1`, `ask:${id}:0\n`, `ask:${id}`, 'ask:as_x:0', `x ask:${id}:0`, `ask:${id}:0 `, '', null, 7, { a: 1 }, 'x'.repeat(500)]) from(chat, bob, data);
    telegram.raw({ callback_query: 'text' });
    telegram.raw({ callback_query: { id: '1' } });
    // They are taken in their turn: once this one is answered, so are those before it.
    expect(await pressed(CHATS.carol, telegram.to(CHATS.carol)[0]!, '', `ask:${id}:0`)).toBe(GONE);
    expect(await counts(id)).toEqual([0, 0]);
    expect(got.text).toContain('Alice asks');

    // Carol pairs the chat that was Bob's: from then on his button there is hers, and she was not asked.
    await world.api('DELETE', '/api/channels/telegram', { as: 'bob' });
    telegram.press(CHATS.bob, got, 'Yes');
    await asking.pair('carol', CHATS.bob);
    expect(await pressed(CHATS.bob, got, 'Yes')).toBe(GONE);
    expect(await counts(id)).toEqual([0, 0]);
  });

  it('finds nothing once the share has ended, and the message says so; one of a suspended account gets no answer', async () => {
    await asking.ask('alice', ['bob', 'carol']);
    const got = await message(CHATS.bob, 'Alice asks');
    await asking.stop('alice', 'bob', 'rides');
    expect(await pressed(CHATS.bob, got, 'Yes')).toBe(GONE);
    await telegram.waitFor(() => got.buttons.length === 0);
    expect(got.text).toBe(GONE);

    await asking.rides('bob');
    await asking.pair('carol');
    const id = await asking.ask('alice', ['bob'], { text: 'And on Friday?' });
    const other = await message(CHATS.bob, 'And on Friday?');
    await world.admin('suspend', 'bob');
    const press = telegram.press(CHATS.bob, other, 'Yes');
    await pressed(CHATS.carol, telegram.to(CHATS.carol)[0]!, '', `ask:${id}:0`);
    expect(telegram.seen.some(({ body }) => body.callback_query_id === press)).toBe(false);
    expect(await counts(id)).toEqual([0, 0]);
  });

  it('after a press changes the answer: the last one is it; of a hundred at once 60 are taken', async () => {
    const id = await asking.ask('alice', ['bob', 'carol'], { need: 0 });
    const got = await message(CHATS.bob, 'Alice asks');
    const [yes, no] = got.buttons[0]!.map(({ callback_data }) => callback_data);
    for (let i = 0; i < 5; i++) for (const data of [yes, no]) telegram.press(CHATS.bob, got, '', data);
    await telegram.waitFor(() => telegram.count('answerCallbackQuery') === 10);
    await telegram.waitFor(() => labels(got)[0]?.[1] === '✓ No');
    expect(await counts(id)).toEqual([0, 1]);
    for (let i = 0; i < 90; i++) telegram.press(CHATS.bob, got, '', yes);
    await telegram.waitFor(() => telegram.count('answerCallbackQuery') === 100, 10_000);
    expect(telegram.seen.filter(({ method, body }) => method === 'answerCallbackQuery' && body.text === 'Too many at once. Try again in a moment.')).toHaveLength(40);
  }, 20_000);
});

describe('what comes there', () => {
  const reminders = async () => (await asking.phone('bob')).filter((text) => text.startsWith('Reminder'));

  it('is the reminder, once, which says that it is one, with its buttons', async () => {
    const id = await asking.ask('alice', ['bob', 'carol'], { need: 0 });
    const got = await message(CHATS.bob, 'Alice asks');
    await world.pass(29 * HOUR);
    await world.round('asks');
    expect(await reminders()).toEqual([]);
    await world.pass(2 * HOUR);
    for (let i = 0; i < 2; i++) await world.round('asks');
    const reminder = await message(CHATS.bob, 'Reminder. Alice asks: Who can drive on Thursday?');
    expect(labels(reminder)).toEqual([['Yes', 'No']]);
    await pressed(CHATS.bob, reminder, 'Yes');
    // The first message still has its buttons; pressed there, it says the same.
    await pressed(CHATS.bob, got, 'Yes');
    await telegram.waitFor(() => got.text.includes('Your answer: Yes.'));
    await world.round('asks');
    expect(telegram.sent.filter(({ body }) => String(body.text).startsWith('Reminder'))).toHaveLength(1);
    expect(await counts(id)).toEqual([1, 0]);
  });

  it('is the question once more when the asker asks again; and nothing that ended before it went', async () => {
    const id = await asking.ask('alice', ['bob', 'carol']);
    await asking.press('alice', id, 'again');
    expect((await message(CHATS.bob, 'Alice asks again')).text).toContain('Alice asks again: Who can drive on Thursday?');
    // Telegram asks for a moment's patience, and in that moment the share ends.
    const before = await asking.phone('bob');
    telegram.hostile('sendMessage', { kind: 'refuse', status: 429, retryAfter: 1 });
    await asking.ask('alice', ['bob'], { text: 'Gone before it went?' });
    await telegram.waitFor(() => telegram.seen.some(({ hostile }) => hostile));
    await asking.stop('alice', 'bob', 'rides');
    await world.pass(2000);
    expect(await asking.phone('bob')).toEqual(before);
  });

  it('is what the person wants: the switch is on with the pairing, and stays as it was chosen; off, a question is in the bell only', async () => {
    const state = async () => (await world.api<ChannelsResponse>('GET', '/api/channels', { as: 'bob' })).body.telegram!;
    expect(await state()).toMatchObject({ asks: true, assistant: false });
    const off = await world.api<ChannelsResponse>('PATCH', '/api/channels/telegram', { as: 'bob', body: { asks: false } });
    expect(off.body.telegram).toMatchObject({ asks: false, assistant: false });
    expect((await world.api('PATCH', '/api/channels/telegram', { as: 'bob', body: { asks: 'no' } })).status).toBe(400);
    await asking.ask('alice', ['bob']);
    expect(await asking.phone('bob')).toEqual([]);
    expect(await asking.bell('bob')).toHaveLength(1);
    // Paired anew, the choice is kept.
    await asking.pair('bob');
    expect(await state()).toMatchObject({ asks: false });
  });

  it('is at most 40 messages a day; past them a question stays in the bell without a word', async () => {
    world.db.prepare("UPDATE channel_days SET sent = 39 WHERE user_id = ? AND channel = 'telegram'").run(idFor('bob'));
    await asking.ask('alice', ['bob']);
    await message(CHATS.bob, 'Alice asks');
    await asking.ask('alice', ['bob'], { text: 'And on Friday?' });
    expect((await asking.phone('bob')).filter((text) => text.includes('Friday'))).toEqual([]);
    expect(await asking.bell('bob')).toHaveLength(2);
    expect((await world.api<ChannelsResponse>('GET', '/api/channels', { as: 'bob' })).body.telegram!.sentToday).toBe(40);
  });
});

describe('a prepared question in the chat of the person for whom it was prepared', () => {
  let agents: Agents;
  beforeEach(async () => {
    agents = await Agents.of(world, 'alice');
    await asking.pair('alice');
  });
  const prepare = async ({ run, token }: { run: string; token: string }, more: Record<string, unknown> = {}): Promise<string> => {
    const made = await world.api('POST', `/api/workspace/runs/${run}/asks`, { token, body: { widget: 'rides', text: RIDE, to: 'everyone', ...more } });
    expect(made.status, made.text).toBe(201);
    return made.body.id;
  };
  /** Alice writes in Telegram, and the run that answers her prepares a question. */
  async function preparedThere(more: Record<string, unknown> = {}): Promise<{ id: string; got: SentMessage }> {
    telegram.message(CHATS.alice, { text: 'Ask who can drive', date: Math.floor((await world.now()) / 1000) });
    const run = await agents.comes('alice');
    const id = await prepare(run, more);
    expect((await asking.phone()).filter((text) => text.includes('Ready to send'))).toEqual([]);
    await agents.end('alice', run, 'I prepared it.');
    const got = await message(CHATS.alice, 'Ready to send');
    expect((await message(CHATS.alice, 'I prepared it.')).message_id).toBeLessThan(got.message_id);
    return { id, got };
  }

  it('stands after the answer with everything that it would send, and goes by that person’s press alone', async () => {
    const { id, got } = await preparedThere({ until: '2027-01-06T18:00', change: DRIVES });
    expect(got.text).toBe(
      'Ready to send. Nobody has been asked yet.\n\n“Who can drive on Thursday?”\n\nTo: Bob, Carol.\nAnswers: Yes, No.\nWhen is it decided? As soon as one person says yes. Ends Wed 6 Jan, 18:00.\nThe first “yes” goes into the tile: Thursday, who = their name.\nTile “Rides”.\n\nTo change it, open your board.',
    );
    expect(got.buttons).toEqual([[{ text: 'Ask 2 people', callback_data: `ask:${id}:1` }, { text: 'No', callback_data: `ask:${id}:0` }]]);
    expect(await asking.phone('bob')).toEqual([]);
    // Bob knows its id and presses for it from his own chat.
    expect(await pressed(CHATS.bob, telegram.to(CHATS.bob)[0]!, '', `ask:${id}:1`)).toBe(GONE);
    expect((await asking.all('bob')).asks).toEqual([]);

    const twice = [telegram.press(CHATS.alice, got, 'Ask 2 people'), telegram.press(CHATS.alice, got, 'Ask 2 people')];
    for (const press of twice) await telegram.saidAfter(press);
    await telegram.waitFor(() => got.buttons.length === 0);
    expect(got.text).toBe('Asked Bob, Carol: “Who can drive on Thursday?”');
    expect((await message(CHATS.bob, 'Alice asks')).buttons).toHaveLength(1);
    const { asks, prepared } = await asking.all('alice');
    expect(asks).toHaveLength(1);
    expect(prepared).toMatchObject([{ id, ask: asks[0]!.id }]);
  });

  it('is dropped with “No”, and a press after that finds nothing', async () => {
    const { got } = await preparedThere();
    const buttons = got.buttons;
    await pressed(CHATS.alice, got, 'No');
    await telegram.waitFor(() => got.buttons.length === 0);
    expect(got.text).toBe('Not asked: “Who can drive on Thursday?”');
    expect(await pressed(CHATS.alice, { ...got, buttons }, 'Ask 2 people')).toBe(GONE);
    expect(await asking.all('alice')).toEqual({ asks: [], prepared: [] });
  });

  it('that cannot go any more says why, and keeps its buttons', async () => {
    const { got } = await preparedThere({ until: '2027-01-04T18:00' });
    await world.pass(8 * HOUR);
    expect(await pressed(CHATS.alice, got, 'Ask 2 people')).toBe('Its time is over. Change it on your board.');
    expect(labels(got)).toEqual([['Ask 2 people', 'No']]);
    expect((await asking.all('bob')).asks).toEqual([]);
  });

  it('by a routine goes there where the routine’s result does, and one from the board’s chat stays on the board', async () => {
    for (const [title, tell] of [['Loud', ['telegram']], ['Silent', []]] as const) {
      const run = await agents.routine('alice', { title, tell });
      await prepare(run, { text: `${title}, who can drive?` });
      await agents.end('alice', run, 'NOTHING');
    }
    const run = await agents.chat('alice');
    await prepare(run, { text: 'From the board, who can drive?' });
    await agents.end('alice', run);
    await message(CHATS.alice, 'Loud, who can drive?');
    expect((await asking.phone()).filter((text) => /Silent|From the board/.test(text))).toEqual([]);
    expect((await asking.all('alice')).prepared).toHaveLength(3);
  });
});
