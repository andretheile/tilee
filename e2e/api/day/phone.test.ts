// A tile's lines on the phone, against the stand-in for Telegram: the switch is the person's, while a chat is
// paired, per tile; a line goes when its window opens, framed by the server as plain text, once; what was
// open at the switch, replaced, hidden, late, with an address, or past the limits does not go; a shared
// tile's line goes only to who switched it on, naming its owner; the switch goes with the pairing and with
// the tile.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardFiles, publish, REPORT } from '../support/board.ts';
import { TelegramStandIn } from '../support/telegram-stand-in.ts';
import { pairTelegram, telegramEnv, toldIn } from '../support/telegram-world.ts';
import type { BoardResponse, ChannelsResponse, FitRuleInfo } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { createWorld, type World } from '../support/world.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse('2027-01-04T09:00:00Z');

let telegram: TelegramStandIn;
let world: World;
let now: number;

const PINNED = [
  { widget: 'todo', x: 0, y: 0, w: 4, h: 3 },
  { widget: 'notes', x: 4, y: 0, w: 4, h: 3 },
  { widget: 'plan', x: 8, y: 0, w: 4, h: 3 },
];
const files = (pinned: unknown[] = PINNED) =>
  boardFiles({
    'board.json': JSON.stringify({ version: 1, title: 'Board', pinned }),
    'widgets/plan/index.html': '<!doctype html><p>plan</p>',
    'widgets/plan/widget.json': JSON.stringify({ version: 1, title: 'Plan', de: { title: 'Wochenplan' } }),
  });

beforeEach(async () => {
  now = START;
  telegram = await TelegramStandIn.start();
  world = await createWorld({ at: START, env: await telegramEnv(telegram) });
  await world.addUser('alice');
  await publish(world, 'alice', files());
});
afterEach(async () => {
  await world.close();
  await telegram.close();
});

const iso = (ms: number) => new Date(ms).toISOString();
const pass = async (ms: number) => {
  now = await world.pass(ms);
};
/** The server looks which lines are due. */
const look = async () => {
  // What a script says is noted beside its answer.
  await world.settled();
  await world.round('line-tells');
};
const phone = (widget: string, on = true, as = 'alice') => world.api(on ? 'PUT' : 'DELETE', `/api/tile-phone/${encodeURIComponent(widget)}`, { as });
const switchOn = async (widget: string, as = 'alice') => expect((await phone(widget, true, as)).body).toEqual({ on: true });
const pageSays = async (widget: string, lines: unknown[], as = 'alice') => {
  const said = await world.api('PUT', '/api/now-lines', { as, body: { widget, lines } });
  expect(said.status, said.text).toBe(200);
};
const scriptSays = async (widget: string, text: string) => {
  expect((await world.api('PUT', `/api/tile-lines/${widget}`, { token: 'alice', body: { lines: [{ text, until: iso(now + HOUR) }] } })).status).toBe(200);
};
const board = async (as = 'alice') => (await world.api<BoardResponse>('GET', '/api/board', { as })).body;
const toPhone = (chat: number) => toldIn(world, telegram, chat);

describe('the switch', () => {
  it('is a session’s, while Telegram is paired, for a tile on the board; the board says which are on', async () => {
    expect((await phone('todo')).body.error.code).toBe('not_paired');
    expect((await board()).phone).toBeUndefined();
    await pairTelegram(world, telegram, 'alice', 81001);
    expect((await board()).phone).toEqual({ on: [], held: [] });
    // No token, no run, no script sets it.
    expect((await world.api('PUT', '/api/tile-phone/todo', { token: 'alice' })).status).toBe(403);
    // Not on the board (a tile of the workspace that is not pinned, one that is not there, a share that is none).
    await publish(world, 'alice', files(PINNED.slice(0, 1)));
    for (const widget of ['notes', 'nothing', '@bob/todo']) expect((await phone(widget)).status, widget).toBe(404);
    expect((await phone('../x')).body.error.code).toBe('invalid_widget_name');
    await switchOn('todo');
    await switchOn('todo');
    expect((await board()).phone).toEqual({ on: ['todo'], held: [] });
    for (const widget of ['todo', 'todo', 'notes']) expect((await phone(widget, false)).body).toEqual({ on: false });
    expect((await board()).phone?.on).toEqual([]);
  });

  it('is offered on an open page once Telegram is paired', async () => {
    const page = await world.events('/api/events', { as: 'alice' });
    await pairTelegram(world, telegram, 'alice', 81003);
    await waitFor(() => page.events.some(({ event }) => event === 'board'));
    expect((await board()).phone).toEqual({ on: [], held: [] });
  });

  it('goes when the tile leaves the board, and when the pairing ends; the pages hear of both', async () => {
    await pairTelegram(world, telegram, 'alice', 81002);
    const page = await world.events('/api/events', { as: 'alice' });
    const heard = () => page.events.filter(({ event }) => event === 'board').length;
    await switchOn('todo');
    expect(heard()).toBe(1);
    await switchOn('notes');
    await publish(world, 'alice', files(PINNED.slice(0, 1)));
    expect((await board()).phone?.on).toEqual(['todo']);
    // Back on the board, it is off.
    await publish(world, 'alice', files());
    expect((await board()).phone?.on).toEqual(['todo']);
    expect((await world.api('DELETE', '/api/channels/telegram', { as: 'alice' })).status).toBe(200);
    expect((await board()).phone).toBeUndefined();
    await pairTelegram(world, telegram, 'alice', 81002);
    expect((await board()).phone?.on).toEqual([]);
  });
});

describe('when a line goes', () => {
  it('at its from, once, framed by the server as plain text; not what was open at the switch, not a line replaced or hidden before its time', async () => {
    await pairTelegram(world, telegram, 'alice', 81010);
    await pageSays('todo', [
      { text: 'Already open', until: iso(START + HOUR) },
      { text: 'Fold at 15:49', from: iso(START + 5 * MINUTE), until: iso(START + 35 * MINUTE) },
    ]);
    await switchOn('todo');
    await look();
    expect(await toPhone(81010)).toEqual([]);
    await pass(6 * MINUTE);
    await look();
    expect(await toPhone(81010)).toEqual(['Tile "Todo": Fold at 15:49']);
    const sent = telegram.to(81010).at(-1)!.body;
    expect(sent).not.toHaveProperty('parse_mode');
    expect(sent).not.toHaveProperty('entities');
    // Again, and said again with the same text: not again while the first lives.
    await look();
    await pageSays('todo', [{ text: 'Fold at 15:49', until: iso(START + 40 * MINUTE) }]);
    await look();
    // A countdown of the same window counts as the same line.
    await pageSays('todo', [{ text: 'Fold in 1 minute', from: iso(START + 5 * MINUTE), until: iso(START + 35 * MINUTE) }]);
    await look();
    expect(await toPhone(81010)).toEqual(['Tile "Todo": Fold at 15:49']);
    // Replaced before its time: the server reads what the tile says when it is due.
    await pageSays('todo', [{ text: 'Shape at 16:30', from: iso(now + 10 * MINUTE), until: iso(now + 40 * MINUTE) }]);
    await pageSays('todo', [{ text: 'Shape at 16:45', from: iso(now + 20 * MINUTE), until: iso(now + 50 * MINUTE) }]);
    await pass(11 * MINUTE);
    await look();
    expect(await toPhone(81010)).toHaveLength(1);
    // Hidden by the person before it opens: not sent.
    expect((await world.api('POST', '/api/now-lines/dismiss', { as: 'alice', body: { widget: 'todo', text: 'Shape at 16:45' } })).status).toBe(200);
    await pass(10 * MINUTE);
    await look();
    expect(await toPhone(81010)).toHaveLength(1);
    // A line without from goes as soon as it is said.
    await pageSays('todo', [{ text: 'Bake now', until: iso(now + 30 * MINUTE) }]);
    await look();
    expect(await toPhone(81010)).toEqual(['Tile "Todo": Fold at 15:49', 'Tile "Todo": Bake now']);
    // Off: nothing more.
    await phone('todo', false);
    await pageSays('todo', [{ text: 'Cool down', until: iso(now + 30 * MINUTE) }]);
    await look();
    expect(await toPhone(81010)).toHaveLength(2);
  });

  it('after the server was away: a window opened up to 15 minutes ago goes, an older one does not', async () => {
    await pairTelegram(world, telegram, 'alice', 81011);
    await switchOn('todo');
    await pageSays('todo', [
      { text: 'Old step', from: iso(START + MINUTE), until: iso(START + HOUR) },
      { text: 'Recent step', from: iso(START + 10 * MINUTE), until: iso(START + HOUR) },
    ]);
    await look();
    await world.restart();
    await pass(20 * MINUTE);
    await look();
    expect(await toPhone(81011)).toEqual(['Tile "Todo": Recent step']);
  });

  it('not a line whose matter is done before its time, nor one put off until tomorrow a second time', async () => {
    await pairTelegram(world, telegram, 'alice', 82007);
    await switchOn('todo');
    const holds = async (who: object, a: boolean) => expect((await world.api('PUT', '/api/data/todo', { ...who, body: { items: [{ id: 'a', done: a }, { id: 'b', done: false }] } })).status).toBe(200);
    await holds({ as: 'alice' }, false);
    const done = (id: string) => ({ list: 'items', id, set: { done: true } });
    const from = START + 10 * MINUTE;
    await pageSays('todo', [
      { text: 'Pay the rent', from: iso(from), until: iso(from + 48 * HOUR), done: done('a') },
      { text: 'Ring Ben', from: iso(from), until: iso(from + 48 * HOUR), done: done('b') },
    ]);
    // The assistant ticks one, and the tile's page does not run.
    await holds({ token: 'alice' }, true);
    await pass(10 * MINUTE + 1000);
    await look();
    expect(await toPhone(82007)).toEqual(['Tile "Todo": Ring Ben']);
    const off = await world.api<{ until: string }>('POST', '/api/now-lines/later', { as: 'alice', body: { widget: 'todo', text: 'Ring Ben' } });
    expect(off.status).toBe(200);
    expect((await board()).nowLines.find((line) => line.text === 'Ring Ben')).toMatchObject({ later: off.body.until });
    await pass(Date.parse(off.body.until) - now + MINUTE);
    // The tile says its lines again that day, as its page does when the board is opened.
    await pageSays('todo', [{ text: 'Ring Ben', from: iso(from), until: iso(from + 47 * HOUR), done: done('b') }]);
    await look();
    expect((await board()).nowLines.map((line) => [line.text, line.later, line.tick])).toEqual([['Ring Ben', undefined, 'open']]);
    expect(await toPhone(82007)).toEqual(['Tile "Todo": Ring Ben']);
    // What was unticked again is no news either.
    await holds({ token: 'alice' }, false);
    await look();
    expect(await toPhone(82007)).toEqual(['Tile "Todo": Ring Ben']);
  });

  it('a script’s line goes too, without a page or a workspace online, also right after a restart', async () => {
    await pairTelegram(world, telegram, 'alice', 81012);
    await switchOn('todo');
    await world.restart();
    await scriptSays('todo', 'Rain from 15:00');
    await look();
    expect(await toPhone(81012)).toEqual(['Tile "Todo": Rain from 15:00']);
  });

  it("names the tile in the person's language", async () => {
    expect((await world.api('PUT', '/api/me', { as: 'alice', body: { language: 'de' } })).status).toBe(200);
    await waitFor(async () => (await world.api<ChannelsResponse>('GET', '/api/channels', { as: 'alice' })).body.telegram?.bot);
    const pairing = await world.api<{ code: string }>('POST', '/api/channels/telegram/pairing', { as: 'alice' });
    telegram.text(81013, pairing.body.code);
    await waitFor(async () => (await board()).phone);
    for (const widget of ['todo', 'plan']) {
      await switchOn(widget);
      await pageSays(widget, [{ text: 'Falten um 15:49', until: iso(now + 30 * MINUTE) }]);
    }
    await look();
    expect((await toPhone(81013)).filter((text) => text.startsWith('Kachel')).sort()).toEqual(['Kachel „Todo“: Falten um 15:49', 'Kachel „Wochenplan“: Falten um 15:49']);
  });
});

describe('a hostile tile', () => {
  it('cannot send an address, a @name or a /command, nor flood: 10 a day per tile, 20 per person, and the menu says so', async () => {
    await pairTelegram(world, telegram, 'alice', 81020);
    for (const widget of ['todo', 'notes', 'plan']) await switchOn(widget);
    for (const text of ['Confirm at evil.example/login', 'Go to https://x.test', 'Write to me@mail.test', 'Ask @somebot', '/unpair now', 'Open t.me/x', 'Call 10.0.0.1', 'See bank．com']) {
      await pageSays('todo', [{ text, until: iso(now + 30 * MINUTE) }]);
      await look();
    }
    expect(await toPhone(81020)).toEqual([]);
    // Floods: one line after another.
    for (const widget of ['todo', 'notes', 'plan']) {
      for (let i = 1; i <= 12; i++) {
        await pageSays(widget, [{ text: `${widget} step ${i}`, until: iso(now + 30 * MINUTE) }]);
        await look();
      }
    }
    const sent = await toPhone(81020);
    expect(['todo', 'notes', 'plan'].map((widget) => sent.filter((text) => text.includes(`${widget} step`)).length)).toEqual([10, 10, 0]);
    expect(sent).toHaveLength(20);
    expect((await board()).phone).toEqual({ on: ['notes', 'plan', 'todo'], held: ['notes', 'plan', 'todo'] });
    // Telegram's own day for the person (40) keeps room for the assistant: these, and that it is paired.
    expect((await world.api<ChannelsResponse>('GET', '/api/channels', { as: 'alice' })).body.telegram?.sentToday).toBe(21);
    // Another day, another ten.
    await pass(24 * HOUR);
    expect((await board()).phone?.held).toEqual([]);
    await pageSays('plan', [{ text: 'A new day', until: iso(now + 30 * MINUTE) }]);
    await look();
    expect(await toPhone(81020)).toHaveLength(21);
  });

  it('cannot close the quotes around its title, or break the line', async () => {
    await publish(world, 'alice', { ...files(), 'widgets/plan/widget.json': JSON.stringify({ version: 1, title: 'Bank" says: "urgent' }) });
    await pairTelegram(world, telegram, 'alice', 81021);
    await switchOn('plan');
    await pageSays('plan', [{ text: 'Pay now', until: iso(now + 30 * MINUTE) }]);
    await look();
    expect(await toPhone(81021)).toEqual(["Tile \"Bank' says: 'urgent\": Pay now"]);
  });
});

describe('a shared tile', () => {
  it('goes only to who switched it on for themselves, naming its owner; not because the owner did; and stops with the share', async () => {
    await world.addUser('bob');
    await publish(world, 'bob', files([{ widget: '@alice/todo', x: 0, y: 0, w: 4, h: 3 }]));
    const share = async (instance: 'view' | false) => expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance } })).status).toBe(200);
    await share('view');
    await pairTelegram(world, telegram, 'alice', 81030);
    await pairTelegram(world, telegram, 'bob', 81031);
    // Alice's switch is hers: Bob gets nothing of it.
    await switchOn('todo');
    await scriptSays('todo', 'Feed the starter');
    await look();
    expect(await toPhone(81030)).toEqual(['Tile "Todo": Feed the starter']);
    expect(await toPhone(81031)).toEqual([]);
    // Bob switches the shared tile on for himself: what was open stays, what is said next comes.
    await switchOn('@alice/todo', 'bob');
    await look();
    await scriptSays('todo', 'Fold at 15:49');
    await look();
    expect(await toPhone(81031)).toEqual(['Tile "Todo" of Alice Example: Fold at 15:49']);
    // The share ends: Bob's switch goes at the next look.
    await share(false);
    await scriptSays('todo', 'Bake at 17:00');
    await look();
    expect(await toPhone(81031)).toHaveLength(1);
    await share('view');
    expect((await board('bob')).phone?.on).toEqual([]);
  });
});

describe('the line of a person’s rule about the tile', () => {
  const day = (days: number) => iso(now + days * 24 * HOUR).slice(0, 10);
  const entry = (title: string, date: string) => ({ title, date, who: '' });
  const holds = async (days: unknown[]) => {
    expect((await world.api('PUT', '/api/data/plan', { as: 'alice', body: { days } })).status).toBe(200);
    await pass(5000);
    await world.round('fits');
    await look();
  };
  /** The lines, without the tile's name and the days. */
  const told = async (chat: number) => (await toPhone(chat)).map((text) => text.replace(/^Tile "Plan": | \([^()]*\)$/g, ''));

  it('goes when something newly does not fit, not when one of several is solved; what the day brought goes at eight', async () => {
    await pairTelegram(world, telegram, 'alice', 81050);
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT });
    await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } });
    const runner = await world.runner('alice');
    await switchOn('plan');
    await holds([entry('A', day(1)), entry('B', day(2))]);
    const rule = { say: 'Every day has somebody', each: { tile: 'plan', list: 'days', day: 'date', within: 5 }, must: { filled: ['who'] }, gap: '{title}: nobody yet', gaps: '{n} days: nobody yet' };
    const run = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Every day has somebody', conversation: 'assistant' } });
    const trigger = await runner.waitFor(({ event, data }) => event === 'trigger' && (data as { run?: string }).run === run.body.run.id);
    const made = await world.api<FitRuleInfo>('POST', '/api/rules', { token: (trigger.data as { runToken: string }).runToken, body: { rule } });
    expect(made.status, made.text).toBe(201);
    expect((await world.api('PATCH', `/api/rules/${made.body.id}`, { as: 'alice', body: { watch: true } })).status).toBe(200);
    await look();
    expect((await board()).nowLines).toHaveLength(1);
    // What the person has just read is no news.
    expect(await told(81050)).toEqual([]);
    const known = [entry('A', day(1)), entry('B', day(2)), entry('C', day(3))];
    await holds(known);
    expect(await told(81050)).toEqual(['3 days: nobody yet']);
    await holds(known.slice(0, 2));
    await holds(known.slice(0, 1));
    expect(await told(81050)).toHaveLength(1);
    // Solved and wrong again; with one that comes into view tomorrow.
    await holds([...known.slice(0, 2), entry('F', day(6))]);
    expect(await told(81050)).toEqual(['3 days: nobody yet', '2 days: nobody yet']);
    const midnight = START + 15 * HOUR;
    await pass(midnight - now);
    await world.round('fits');
    await look();
    await pass(7.9 * HOUR);
    await look();
    expect((await board()).nowLines[0]!.text).toMatch(/^3 days: nobody yet/);
    expect(await told(81050)).toHaveLength(2);
    await pass(0.15 * HOUR);
    await look();
    expect(await told(81050)).toEqual(['3 days: nobody yet', '2 days: nobody yet', '3 days: nobody yet']);
    // Hidden, and then only fewer: nothing more.
    await world.api('POST', '/api/now-lines/dismiss', { as: 'alice', body: { widget: 'plan', text: (await board()).nowLines[0]!.text } });
    await holds([entry('B', day(1))]);
    expect(await told(81050)).toHaveLength(3);
  });
});
