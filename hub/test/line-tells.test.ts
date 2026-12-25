// A tile's lines on the phone (line-tells.ts), against the stand-in for Telegram's API: the switch is
// a session's, while Telegram is paired, per tile; a line goes when its window opens, framed by the hub
// as plain text, once; what was open at the switch, replaced, hidden, late, with an address, or past
// the caps does not go; a shared tile's line goes only to who switched it on, naming its owner; the
// switch goes with the pairing and with the tile.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { lineMessage, linksInTelegram } from '../src/line-tells.ts';
import type { BoardResponse, TelegramPairingResponse } from '../src/shared/types.ts';
import { boardFiles, idFor, removeTempDirs, tempDir } from './helpers.ts';
import { STAND_IN_BOT, STAND_IN_TOKEN, TelegramStandIn } from './telegram-stand-in.ts';
import { createWorld, type World } from './world.ts';

afterAll(removeTempDirs);

const TIMES = { pollSeconds: 1, backoffMs: [60, 120, 240], refusedMs: 400, conflictMs: 300, emptyMinMs: 250, requestMs: 1500, outboxEveryMs: 100 };
const MINUTE = 60_000;

let telegram: TelegramStandIn;
let tokenFile: string;
let world: World;
let skew = 0;

beforeAll(async () => {
  tokenFile = path.join(await tempDir('hub-phone-secret-'), 'telegram-token');
  fs.writeFileSync(tokenFile, `${STAND_IN_TOKEN}\n`, { mode: 0o600 });
});

const PINNED = [
  { widget: 'todo', x: 0, y: 0, w: 4, h: 3 },
  { widget: 'notes', x: 4, y: 0, w: 4, h: 3 },
  { widget: 'plan', x: 8, y: 0, w: 4, h: 3 },
];
const files = (pinned: unknown[] = PINNED) =>
  boardFiles({
    'board.json': JSON.stringify({ version: 1, title: 'Board', pinned }),
    'widgets/plan/index.html': '<!doctype html><p>plan</p>',
    'widgets/plan/widget.json': JSON.stringify({ version: 1, title: 'Plan' }),
  });
const upload = async (handle: string, body = files()) => {
  for (const kind of ['published', 'draft']) {
    expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files: body } })).status).toBe(200);
  }
};

beforeEach(async () => {
  skew = 0;
  telegram = await TelegramStandIn.start();
  world = await createWorld({
    now: () => Date.now() + skew,
    routineTickMs: 0,
    lineTellTickMs: 0,
    fits: { timer: false },
    triggerTimeoutMs: 60_000,
    telegramTimes: TIMES,
    config: { appName: 'Example', telegram: { tokenFile, apiUrl: telegram.url } },
  });
  world.hub.context.server!.channels.start();
  world.addUser('alice');
  await upload('alice');
  await vi.waitFor(() => expect(server().channels.state(idFor('alice')).telegram?.bot).toBe(STAND_IN_BOT), { timeout: 3000 });
});
afterEach(async () => {
  await world.close();
  await telegram.close();
});

const server = () => world.hub.context.server!;
const tick = () => server().lineTells.tick();
const iso = (ms: number) => new Date(ms).toISOString();
const now = () => Date.now() + skew;

async function paired(chat: number, handle = 'alice'): Promise<void> {
  const res = await world.api<TelegramPairingResponse>('POST', '/api/channels/telegram/pairing', { as: handle });
  expect(res.status).toBe(201);
  const said = (m: { text: string }) => m.text.includes(`now paired with @${handle}`) || m.text.includes(`jetzt mit @${handle} auf`);
  const before = telegram.to(chat).filter(said).length;
  telegram.text(chat, res.body.code);
  await telegram.waitFor(() => telegram.to(chat).filter(said).length > before);
}
const phone = async (widget: string, on = true, as = 'alice') => world.api(on ? 'PUT' : 'DELETE', `/api/tile-phone/${encodeURIComponent(widget)}`, { as });
const pageSays = async (widget: string, lines: unknown[], as = 'alice') => {
  expect((await world.api('PUT', '/api/now-lines', { as, body: { widget, lines } })).status).toBe(200);
};
const board = async (as = 'alice') => (await world.api<BoardResponse>('GET', '/api/board', { as })).body;
/** The lines that reached the chat, once nothing the hub queued is still on its way: a row leaves the outbox when its send was answered. */
const toPhone = async (chat: number) => {
  await vi.waitFor(() => expect(server().db.prepare('SELECT COUNT(*) AS n FROM telegram_outbox').get()).toEqual({ n: 0 }), { timeout: 10_000, interval: 20 });
  return telegram
    .to(chat)
    .map((m) => m.text)
    .filter((text) => !text.includes('paired with') && !text.includes('verbunden'));
};

describe('the switch', () => {
  it('is a session’s, while Telegram is paired, for a tile on the board; the board says which are on', async () => {
    expect((await phone('todo')).status).toBe(409);
    expect((await board()).phone).toBeUndefined();
    await paired(81001);
    expect((await board()).phone).toEqual({ on: [], held: [] });
    // No token, no run, no script sets it.
    expect((await world.api('PUT', '/api/tile-phone/todo', { token: 'alice' })).status).toBe(403);
    // Not on the board (a widget of the workspace that is not pinned, one that is not there, a share that is none).
    await upload('alice', files(PINNED.slice(0, 1)));
    expect((await phone('notes')).status).toBe(404);
    expect((await phone('nothing')).status).toBe(404);
    expect((await phone('@bob/todo')).status).toBe(404);
    expect((await phone('../x')).status).toBe(400);
    expect((await phone('todo')).status).toBe(200);
    expect((await board()).phone).toEqual({ on: ['todo'], held: [] });
    expect((await phone('todo', false)).status).toBe(200);
    expect((await board()).phone?.on).toEqual([]);
  });

  it('goes when the tile leaves the board, and when the pairing ends', async () => {
    await paired(81002);
    expect((await phone('todo')).status).toBe(200);
    expect((await phone('notes')).status).toBe(200);
    await upload('alice', files(PINNED.slice(0, 1)));
    expect((await board()).phone?.on).toEqual(['todo']);
    // Back on the board, it is off.
    await upload('alice');
    expect((await board()).phone?.on).toEqual(['todo']);
    expect((await world.api('DELETE', '/api/channels/telegram', { as: 'alice' })).status).toBe(200);
    await paired(81002);
    expect((await board()).phone?.on).toEqual([]);
  });
});

describe('when a line goes', () => {
  it('at its from, once, framed by the hub as plain text; not what was open at the switch, not a line replaced or hidden before its time', async () => {
    await paired(81010);
    const t = now();
    await pageSays('todo', [{ text: 'Already open', until: iso(t + 60 * MINUTE) }, { text: 'Fold at 15:49', from: iso(t + 5 * MINUTE), until: iso(t + 35 * MINUTE) }]);
    expect((await phone('todo')).status).toBe(200);
    await tick();
    expect(await toPhone(81010)).toEqual([]);
    skew += 6 * MINUTE;
    await tick();
    expect(await toPhone(81010)).toEqual(['Tile "Todo": Fold at 15:49']);
    const sent = telegram.to(81010).at(-1)!.body;
    expect(sent).not.toHaveProperty('parse_mode');
    expect(sent).not.toHaveProperty('entities');
    // Again, and said again with the same text: not again while the first lives.
    await tick();
    await pageSays('todo', [{ text: 'Fold at 15:49', until: iso(t + 40 * MINUTE) }]);
    await tick();
    // A countdown of the same window counts as the same line.
    await pageSays('todo', [{ text: 'Fold in 1 minute', from: iso(t + 5 * MINUTE), until: iso(t + 35 * MINUTE) }]);
    await tick();
    expect(await toPhone(81010)).toEqual(['Tile "Todo": Fold at 15:49']);
    // Replaced before its time: the hub reads what the tile says when it is due.
    await pageSays('todo', [{ text: 'Shape at 16:30', from: iso(now() + 10 * MINUTE), until: iso(now() + 40 * MINUTE) }]);
    await pageSays('todo', [{ text: 'Shape at 16:45', from: iso(now() + 20 * MINUTE), until: iso(now() + 50 * MINUTE) }]);
    skew += 11 * MINUTE;
    await tick();
    expect(await toPhone(81010)).toHaveLength(1);
    // Hidden by the person before it opens: not sent.
    expect((await world.api('POST', '/api/now-lines/dismiss', { as: 'alice', body: { widget: 'todo', text: 'Shape at 16:45' } })).status).toBe(200);
    skew += 10 * MINUTE;
    await tick();
    expect(await toPhone(81010)).toHaveLength(1);
    // A line without from goes as soon as it is said.
    await pageSays('todo', [{ text: 'Bake now', until: iso(now() + 30 * MINUTE) }]);
    await tick();
    expect(await toPhone(81010)).toEqual(['Tile "Todo": Fold at 15:49', 'Tile "Todo": Bake now']);
    // Off: nothing more.
    await phone('todo', false);
    await pageSays('todo', [{ text: 'Cool down', until: iso(now() + 30 * MINUTE) }]);
    await tick();
    expect(await toPhone(81010)).toHaveLength(2);
  });

  it('after the hub was away: a window opened up to 15 minutes ago goes, an older one does not', async () => {
    await paired(81011);
    expect((await phone('todo')).status).toBe(200);
    const t = now();
    await pageSays('todo', [
      { text: 'Old step', from: iso(t + 1 * MINUTE), until: iso(t + 60 * MINUTE) },
      { text: 'Recent step', from: iso(t + 10 * MINUTE), until: iso(t + 60 * MINUTE) },
    ]);
    await tick();
    skew += 20 * MINUTE;
    await tick();
    expect(await toPhone(81011)).toEqual(['Tile "Todo": Recent step']);
    expect(world.log.some((line) => line.startsWith('phone.late @alice todo'))).toBe(true);
  });

  it('not a line whose matter is done before its time, nor one put off until tomorrow a second time', async () => {
    await paired(82007);
    await phone('todo');
    expect((await world.api('PUT', '/api/data/todo', { as: 'alice', body: { items: [{ id: 'a', done: false }, { id: 'b', done: false }] } })).status).toBe(200);
    const done = (id: string) => ({ list: 'items', id, set: { done: true } });
    const start = now() + 10 * MINUTE;
    await pageSays('todo', [
      { text: 'Pay the rent', from: iso(start), until: iso(start + 48 * 60 * MINUTE), done: done('a') },
      { text: 'Ring Ben', from: iso(start), until: iso(start + 48 * 60 * MINUTE), done: done('b') },
    ]);
    // The assistant ticks one, and the tile's page does not run.
    expect((await world.api('PUT', '/api/data/todo', { token: 'alice', body: { items: [{ id: 'a', done: true }, { id: 'b', done: false }] } })).status).toBe(200);
    skew = 10 * MINUTE + 1000;
    await tick();
    expect(await toPhone(82007)).toEqual(['Tile "Todo": Ring Ben']);
    const off = await world.api<{ until: string }>('POST', '/api/now-lines/later', { as: 'alice', body: { widget: 'todo', text: 'Ring Ben' } });
    expect(off.status).toBe(200);
    expect((await board()).nowLines.find((line) => line.text === 'Ring Ben')).toMatchObject({ later: off.body.until });
    skew = Date.parse(off.body.until) - Date.now() + MINUTE;
    // The tile says its lines again that day, as its page does when the board is opened.
    await pageSays('todo', [{ text: 'Ring Ben', from: iso(start), until: iso(start + 47 * 60 * MINUTE), done: done('b') }]);
    await tick();
    expect((await board()).nowLines.map((line) => [line.text, line.later, line.tick])).toEqual([['Ring Ben', undefined, 'open']]);
    expect(await toPhone(82007)).toEqual(['Tile "Todo": Ring Ben']);
    // What was unticked again is no news either.
    expect((await world.api('PUT', '/api/data/todo', { token: 'alice', body: { items: [{ id: 'a', done: false }, { id: 'b', done: false }] } })).status).toBe(200);
    await tick();
    expect(await toPhone(82007)).toEqual(['Tile "Todo": Ring Ben']);
  });

  it('a script’s line goes too, without a page or a workspace online', async () => {
    await paired(81012);
    expect((await phone('todo')).status).toBe(200);
    const res = await world.api('PUT', '/api/tile-lines/todo', { token: 'alice', body: { lines: [{ text: 'Rain from 15:00', until: iso(now() + 60 * MINUTE) }] } });
    expect(res.status).toBe(200);
    await tick();
    expect(await toPhone(81012)).toEqual(['Tile "Todo": Rain from 15:00']);
  });

  it('in German for a person who chose it', async () => {
    server().accounts.setLanguage(idFor('alice'), 'de');
    await paired(81013);
    expect((await phone('todo')).status).toBe(200);
    await pageSays('todo', [{ text: 'Falten um 15:49', until: iso(now() + 30 * MINUTE) }]);
    await tick();
    expect(await toPhone(81013)).toEqual(['Kachel „Todo“: Falten um 15:49']);
  });

  it("names the tile by its title in the person's language where its widget.json gives one", async () => {
    const plan = JSON.stringify({ version: 1, title: 'Plan', de: { title: 'Wochenplan' } });
    await upload('alice', { ...files(), 'widgets/plan/widget.json': plan });
    server().accounts.setLanguage(idFor('alice'), 'de');
    await paired(81014);
    expect((await phone('plan')).status).toBe(200);
    await pageSays('plan', [{ text: 'Einkaufen um 17:00', until: iso(now() + 30 * MINUTE) }]);
    await tick();
    expect(await toPhone(81014)).toEqual(['Kachel „Wochenplan“: Einkaufen um 17:00']);
  });
});

describe('a hostile tile', () => {
  it('cannot send an address, a @name or a /command, nor flood: 10 a day per tile, 20 per person, and the menu says so', async () => {
    await paired(81020);
    for (const widget of ['todo', 'notes', 'plan']) expect((await phone(widget)).status).toBe(200);
    for (const text of ['Confirm at evil.example/login', 'Go to https://x.test', 'Write to me@mail.test', 'Ask @somebot', '/unpair now', 'Open t.me/x', 'Call 10.0.0.1', 'See bank．com']) {
      await pageSays('todo', [{ text, until: iso(now() + 30 * MINUTE) }]);
      await tick();
    }
    expect(await toPhone(81020)).toEqual([]);
    expect(world.log.filter((line) => line.startsWith('phone.address @alice todo'))).toHaveLength(8);
    // Floods: one line after another.
    for (const widget of ['todo', 'notes', 'plan']) {
      for (let i = 1; i <= 12; i++) {
        await pageSays(widget, [{ text: `${widget} step ${i}`, until: iso(now() + 30 * MINUTE) }]);
        await tick();
      }
    }
    const sent = await toPhone(81020);
    expect(sent.filter((text) => text.includes('todo step'))).toHaveLength(10);
    expect(sent.filter((text) => text.includes('notes step'))).toHaveLength(10);
    expect(sent.filter((text) => text.includes('plan step'))).toHaveLength(0);
    expect(sent).toHaveLength(20);
    expect((await board()).phone).toEqual({ on: ['notes', 'plan', 'todo'], held: ['notes', 'plan', 'todo'] });
    // Telegram's own day for the person (40) keeps room for the assistant.
    expect(server().channels.state(idFor('alice')).telegram?.sentToday).toBe(21);
  });

  it('frames every line itself: a title cannot close the quotes or break the line', () => {
    expect(lineMessage('en', { title: 'Bank" says\nurgent' }, 'Pay now')).toBe("Tile \"Bank' says urgent\": Pay now");
    expect(lineMessage('en', { title: 'Sourdough', owner: 'Bob Example' }, 'Fold')).toBe('Tile "Sourdough" of Bob Example: Fold');
    expect(lineMessage('de', { title: 'Sauerteig', owner: 'Bob' }, 'Falten')).toBe('Kachel „Sauerteig“ von Bob: Falten');
    expect(lineMessage('en', { title: 'x'.repeat(100) }, 'y')).toBe(`Tile "${'x'.repeat(59)}…": y`);
    for (const text of ['Fold at 15:49', 'z.B. 3.5 kg', 'and/or 1/2 cup', 'Rain from 15:00 #weather', 'Mo.–Fr. 10.12.2026']) expect(linksInTelegram(text), text).toBe(false);
  });
});

describe('a shared tile', () => {
  it('goes only to who switched it on for themselves, naming its owner; not because the owner did; and stops with the share', async () => {
    world.addUser('bob');
    await upload('bob', files([{ widget: '@alice/todo', x: 0, y: 0, w: 4, h: 3 }]));
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'view' } })).status).toBe(200);
    await paired(81030);
    await paired(81031, 'bob');
    // Alice's switch is hers: Bob gets nothing of it.
    expect((await phone('todo')).status).toBe(200);
    await world.api('PUT', '/api/tile-lines/todo', { token: 'alice', body: { lines: [{ text: 'Feed the starter', until: iso(now() + 60 * MINUTE) }] } });
    await tick();
    expect(await toPhone(81030)).toEqual(['Tile "Todo": Feed the starter']);
    expect(await toPhone(81031)).toEqual([]);
    // Bob switches the shared tile on for himself: what was open stays, what is said next comes.
    expect((await phone('@alice/todo', true, 'bob')).status).toBe(200);
    await tick();
    await world.api('PUT', '/api/tile-lines/todo', { token: 'alice', body: { lines: [{ text: 'Fold at 15:49', until: iso(now() + 60 * MINUTE) }] } });
    await tick();
    expect(await toPhone(81031)).toEqual(['Tile "Todo" of Alice Example: Fold at 15:49']);
    // The share ends: Bob's switch goes at the next look.
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: false } })).status).toBe(200);
    await world.api('PUT', '/api/tile-lines/todo', { token: 'alice', body: { lines: [{ text: 'Bake at 17:00', until: iso(now() + 60 * MINUTE) }] } });
    await tick();
    expect(await toPhone(81031)).toHaveLength(1);
    expect(server().lineTells.state(await world.records('bob')).on).toEqual([]);
  });
});

describe('the line of a person’s rule about the tile', () => {
  const HOUR = 3600_000;
  const day = (days: number) => iso(now() + days * 24 * HOUR).slice(0, 10);
  const entry = (name: string, date: string) => ({ title: name, date, who: '' });
  const store = async (days: unknown[]) => {
    expect((await world.api('PUT', '/api/data/plan', { as: 'alice', body: { days } })).status).toBe(200);
    await server().fits.check(idFor('alice'));
    await tick();
  };
  /** The lines, without the tile's name and the days. */
  const told = async (chat: number) => (await toPhone(chat)).map((text) => text.replace(/^Tile "Plan": | \([^()]*\)$/g, ''));

  it('goes when something newly does not fit, not when one of several is solved; what the day brought goes at eight', async () => {
    await paired(81050);
    // Noon, by the account's calendar (UTC).
    const noon = Math.ceil(Date.now() / (24 * HOUR)) * 24 * HOUR + 12 * HOUR;
    skew = noon - Date.now();
    await phone('plan');
    await store([entry('A', day(1)), entry('B', day(2))]);
    const rule = { say: 'Every day has somebody', each: { tile: 'plan', list: 'days', day: 'date', within: 5 }, must: { filled: ['who'] }, gap: '{title}: nobody yet', gaps: '{n} days: nobody yet' };
    const made = await server().fits.propose(await world.records('alice'), rule, 'run_1', null);
    if ('refused' in made) throw new Error(made.refused.detail);
    await server().fits.watch(await world.records('alice'), made.info.id);
    await tick();
    expect((await board()).nowLines).toHaveLength(1);
    // What the person has just read is no news.
    expect(await told(81050)).toEqual([]);
    const known = [entry('A', day(1)), entry('B', day(2)), entry('C', day(3))];
    await store(known);
    expect(await told(81050)).toEqual(['3 days: nobody yet']);
    await store(known.slice(0, 2));
    await store(known.slice(0, 1));
    expect(await told(81050)).toHaveLength(1);
    // Solved and wrong again; with one that comes into view tomorrow.
    await store([...known.slice(0, 2), entry('F', day(6))]);
    expect(await told(81050)).toEqual(['3 days: nobody yet', '2 days: nobody yet']);
    skew += 12 * HOUR;
    await server().fits.check(idFor('alice'));
    await tick();
    skew += 7.9 * HOUR;
    await tick();
    expect((await board()).nowLines[0]!.text).toMatch(/^3 days: nobody yet/);
    expect(await told(81050)).toHaveLength(2);
    skew += 0.15 * HOUR;
    await tick();
    expect(await told(81050)).toEqual(['3 days: nobody yet', '2 days: nobody yet', '3 days: nobody yet']);
    // Hidden, and then only fewer: nothing more.
    await world.api('POST', '/api/now-lines/dismiss', { as: 'alice', body: { widget: 'plan', text: (await board()).nowLines[0]!.text } });
    await store([entry('B', day(1))]);
    expect(await told(81050)).toHaveLength(3);
  });
});
