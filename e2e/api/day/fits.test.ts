// What must fit, kept and checked by the hub (fits.ts, fits-api.ts): an assistant proposes and only the
// person watches; the check runs after a change, at midnight and at a start, reads the tiles the person
// has on their board with the right they have then, and what it finds is theirs alone; a rule that cannot
// be checked any more says so and never looks as if all were well.

import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it,  } from 'vitest';
import { boardFiles, REPORT } from '../support/board.ts';
import { PASSWORD } from '../support/mail-world.ts';
import { idFor } from '../support/numbers.ts';
import type { BoardResponse, FitRuleInfo, FitRulesResponse, NoticesResponse, NowRead } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { createWorld, type World, type WorldOptions } from '../support/world.ts';

type Trigger = { id: string; run: string; runToken: string };
let world: World;
let clock: number;
let runners: Record<string, EventStream>;

const GATHER = 5_000;
// Monday, 4 January 2027, 10:00 in Berlin.
const START = Date.parse('2027-01-04T09:00:00Z');
const tile = (widget: string, x: number) => ({ widget, x, y: 0, w: 4, h: 3 });
const manifest = (title: string, more: Record<string, unknown> = {}) => JSON.stringify({ version: 1, title, ...more });
const files = (pinned: unknown[], more: Record<string, string> = {}) =>
  boardFiles({
    'board.json': JSON.stringify({ version: 1, title: 'Board', pinned }),
    'widgets/football/index.html': '<p>football</p>',
    'widgets/football/widget.json': manifest('Football'),
    'widgets/away/index.html': '<p>away</p>',
    'widgets/away/widget.json': manifest('Who is away'),
    ...more,
  });
const PINNED = [tile('football', 0), tile('away', 4)];
const upload = async (handle: string, pinned: unknown[] = PINNED, more: Record<string, string> = {}) => {
  for (const kind of ['published', 'draft']) expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files: files(pinned, more) } })).status).toBe(200);
};
const open = async (options: WorldOptions = { at: clock }) => {
  world = await createWorld(options);
  runners = {};
  for (const handle of ['alice', 'bob']) {
    await world.addUser(handle, undefined, { password: PASSWORD });
    await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT });
    await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } });
    await world.api('PUT', '/api/me', { as: handle, body: { timezone: 'Europe/Berlin' } });
    runners[handle] = await world.runner(handle);
  }
};
beforeEach(async () => {
  clock = START;
  await open();
  await upload('alice');
  await store('football', { matches: MATCHES });
  await store('away', { times: [] });
});
afterEach(() => world.close());

const MATCHES = [
  { id: 1, title: 'Training', date: '2027-01-06', drivers: ['kim', 'alex', 'sam', 'jo'] },
  { id: 2, title: 'Home match', date: '2027-01-09', drivers: ['kim'] },
  { id: 3, title: 'Away match', date: '2027-01-16', drivers: [] },
];
const store = async (widget: string, data: unknown, as = 'alice') => expect((await world.api('PUT', `/api/data/${widget}`, { as, body: data })).status).toBe(200);
/** The time the hub gathers changes in passes, and it looks. */
const settle = async (ms = GATHER) => {
  clock = await world.pass(ms);
  await world.round('fits');
};
async function runOf(handle = 'alice', conversation = 'assistant'): Promise<{ run: string; token: string }> {
  const posted = await world.api('POST', '/api/chat/messages', { as: handle, body: { text: 'Every match has four cars', conversation } });
  expect(posted.status, posted.text).toBe(202);
  const run: string = posted.body.run.id;
  const trigger = (await runners[handle]!.waitFor((e) => e.event === 'trigger' && (e.data as Trigger).run === run)).data as Trigger;
  await world.answer(handle, trigger.id, true);
  return { run, token: trigger.runToken };
}
const end = (run: string, handle = 'alice') => world.api('POST', `/api/workspace/runs/${run}/events`, { token: handle, body: { events: [{ type: 'end', ok: true, text: 'Done.', error: null, commit: null }] } });
const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });
const CARS = { say: 'Every match has four cars', each: { tile: 'football', list: 'matches', day: 'date', within: 14 }, must: { atLeast: 4, in: 'drivers' }, gap: '{title}: too few cars', gaps: '{n} matches: too few cars' };
const propose = (token: string, rule: unknown, replaces?: string) => world.api<FitRuleInfo>('POST', '/api/rules', { ...bearer(token), body: { rule, ...(replaces ? { replaces } : {}) } });
const rules = async (as = 'alice') => (await world.api<FitRulesResponse>('GET', '/api/rules', { as })).body.rules;
const press = (id: string, body: unknown, as = 'alice') => world.api<FitRuleInfo>('PATCH', `/api/rules/${id}`, { as, body });
const lines = async (as = 'alice') => (await world.api<BoardResponse>('GET', '/api/board', { as })).body.nowLines.filter((line) => line.rule);
const shown = async (as = 'alice') => (await lines(as)).filter((line) => !line.dismissed && !line.later).map((line) => line.text);
const problems = async (as = 'alice') => (await world.api<NoticesResponse>('GET', '/api/notices', { as })).body.notices.filter((notice) => notice.kind === 'rule-unchecked');
const code = (res: { body: any }) => res.body.error?.code as string | undefined;
/** A rule the person watches. */
async function watched(rule: unknown = CARS, handle = 'alice'): Promise<string> {
  const { run, token } = await runOf(handle);
  const made = await propose(token, rule);
  expect(made.status, made.text).toBe(201);
  await end(run, handle);
  expect((await press(made.body.id, { watch: true }, handle)).status).toBe(200);
  return made.body.id;
}

/** Which of alice's rules the server looks at while `work` is done, by what they say: it writes over a result that no look has. */
async function lookedAt(work: () => Promise<unknown>): Promise<string[]> {
  const file = world.file('alice');
  for (const { id } of file.records('fit-rule')) file.patchRecord('fit-rule', id, { result: { can: true, looked: 77_777, count: 0, unread: 0, gaps: [] } });
  await work();
  // The server writes what it found by the way; once it answers what it keeps of alice, that is done.
  expect((await world.api('GET', '/api/routines', { as: 'alice' })).status).toBe(200);
  return file.records('fit-rule').flatMap(({ rule, result }) => (result?.looked === 77_777 ? [] : [rule.say]));
}

describe('who makes a rule', () => {
  it('an assistant’s run in a chat proposes it, with what does not fit now; it is watched only after the person’s press', async () => {
    const { run, token } = await runOf();
    const made = await propose(token, CARS);
    expect(made.status).toBe(201);
    expect(made.body).toEqual({
      id: made.body.id, rule: CARS, watched: false, on: true, tiles: [{ tile: 'football', title: 'Football' }], proposedRun: run, replaces: null,
      result: { can: true, looked: 3, count: 2, unread: 0, gaps: [{ name: 'Home match', day: '2027-01-09', text: 'Home match: too few cars' }, { name: 'Away match', day: '2027-01-16', text: 'Away match: too few cars' }] },
    });
    await settle();
    expect(await lines()).toEqual([]);
    // No run says yes, switches or deletes; nor does the workspace.
    for (const init of [bearer(token), { token: 'alice' }]) {
      expect((await world.api('PATCH', `/api/rules/${made.body.id}`, { ...init, body: { watch: true } })).status).toBe(403);
      expect((await world.api('DELETE', `/api/rules/${made.body.id}`, init)).status).toBe(403);
    }
    expect((await world.api('POST', '/api/rules', { token: 'alice', body: { rule: CARS } })).status).toBe(403);
    expect(code(await world.api('POST', '/api/rules', { as: 'alice', body: { rule: CARS } }))).toBe('assistant_only');
    const builder = await runOf('alice', 'builder');
    expect((await propose(builder.token, CARS)).status).toBe(403);

    expect((await press(made.body.id, { watch: true })).body).toMatchObject({ watched: true, on: true });
    expect(await lines()).toEqual([{ widget: 'football', text: '2 matches: too few cars · 9 Jan, 16 Jan', until: '2027-01-16T23:00:00.000Z', due: '2027-01-09', tomorrow: '2027-01-04T23:00:00.000Z', rule: made.body.id }]);
    // The run reads it, and what does not fit; Today has the line for it, without what only the page needs.
    expect((await world.api<FitRulesResponse>('GET', '/api/rules', bearer(token))).body.rules).toHaveLength(1);
    expect((await world.api<NowRead>('GET', '/api/now', bearer(token))).body.lines).toMatchObject([{ widget: 'football', text: '2 matches: too few cars · 9 Jan, 16 Jan' }]);
  });

  it('one that cannot be checked is refused, with what the tile has instead', async () => {
    const { token } = await runOf();
    const said = async (rule: unknown) => {
      const res = await propose(token, rule);
      return `${res.status} ${(res.body as any).error?.message}`;
    };
    expect(await said({ ...CARS, each: { ...CARS.each, tile: 'garden' } })).toBe('409 this rule cannot be checked: "garden" is not on the board; the tiles there are "football", "away"');
    // In the workspace, but not on the board.
    expect(await said({ ...CARS, each: { ...CARS.each, tile: 'notes' } })).toContain('"notes" is not on the board');
    expect(await said({ ...CARS, each: { ...CARS.each, tile: '@bob/football' } })).toContain('"@bob/football" is not on the board');
    expect(await said({ ...CARS, each: { ...CARS.each, list: 'games' } })).toContain('has no list "games" of entries; its lists are "matches"');
    expect(await said({ ...CARS, must: { atLeast: 4, in: 'cars' } })).toContain('no entry there has the field "cars" ("football"); the entries have "id", "title", "date", "drivers"');
    expect(await said({ ...CARS, each: { ...CARS.each, day: 'title' } })).toContain('"title" of "football" holds no date the hub can read (YYYY-MM-DD, with a time or without), but for example "Training"');
    expect(await said({ ...CARS, gap: '{name}: too few cars' })).toContain('gap: no entry has the field "name"');
    expect(await said({ ...CARS, must: { nothingIn: { tile: 'away', list: 'times', same: { who: 'drivers' } } } })).toContain('201');
    expect(await said({ ...CARS, must: { least: 4 } })).toBe('400 must is exactly one of "filled", "atLeast" with "in", "nothingIn", "somethingIn", or "date" with "notAfter"');
    expect((await rules()).filter((rule) => rule.rule.gap.includes('{name}'))).toEqual([]);
  });

  it('said again in the same run it takes the place of the one before; five wait at most, twenty are watched', async () => {
    const { token } = await runOf();
    const first = (await propose(token, CARS)).body.id;
    const second = (await propose(token, { ...CARS, must: { atLeast: 3, in: 'drivers' } })).body.id;
    expect((await rules()).map((rule) => rule.id)).toEqual([second]);
    expect(code(await press(first, { watch: true }))).toBe('unknown_rule');
    for (let i = 1; i <= 6; i++) await propose(token, { ...CARS, say: `Rule ${i}` });
    expect((await rules()).map((rule) => rule.rule.say)).toEqual(['Rule 2', 'Rule 3', 'Rule 4', 'Rule 5', 'Rule 6']);
    for (let i = 1; i <= 20; i++) {
      const { id } = (await propose(token, { ...CARS, say: `Kept ${i}` })).body;
      expect((await press(id, { watch: true })).status).toBe(200);
      if (i === 19) await propose(token, { ...CARS, say: 'Waits' });
    }
    expect(code(await propose(token, { ...CARS, say: 'One more' }))).toBe('too_many_rules');
    const waits = (await rules()).find((rule) => rule.rule.say === 'Waits')!;
    expect(code(await press(waits.id, { watch: true }))).toBe('too_many_rules');
    expect(code(await propose(token, { ...CARS, say: 'Kept 1' }))).toBe('rule_watched');
    // In the place of another there is room.
    const old = (await rules()).find((rule) => rule.rule.say === 'Kept 1')!;
    const next = await propose(token, { ...CARS, say: 'Kept 1, better' }, old.id);
    expect((await press(next.body.id, { watch: true })).status).toBe(200);
    const said = (await rules()).filter((rule) => rule.watched).map((rule) => rule.rule.say);
    expect([said.length, said.includes('Kept 1'), said.includes('Kept 1, better')]).toEqual([20, false, true]);
    expect(code(await propose(token, CARS, 'f_nobody'))).toBe('unknown_rule');
  });

  it('is the person’s alone: nobody else reads, switches or deletes it', async () => {
    await upload('bob');
    const id = await watched();
    expect(await rules('bob')).toEqual([]);
    for (const res of [await press(id, { on: false }, 'bob'), await press(id, { watch: true }, 'bob'), await world.api('DELETE', `/api/rules/${id}`, { as: 'bob' })]) expect([res.status, code(res)]).toEqual([404, 'unknown_rule']);
    const { token } = await runOf('bob');
    await store('football', { matches: MATCHES }, 'bob');
    expect(code(await propose(token, CARS, id))).toBe('unknown_rule');
    expect((await press(id, { watch: false })).status).toBe(400);
    expect((await press(id, { on: true, rule: CARS })).status).toBe(400);
  });
});

describe('when it is checked', () => {
  it('five seconds after the last change, a minute after the first at the latest, and only where a tile it reads changed', async () => {
    await watched();
    await store('football', { matches: MATCHES.slice(0, 2) });
    clock = await world.pass(GATHER - 1);
    await world.round('fits');
    expect(await shown()).toEqual(['2 matches: too few cars · 9 Jan, 16 Jan']);
    await settle(1);
    expect(await shown()).toEqual(['Home match: too few cars · 9 Jan']);
    // A script that writes every four seconds.
    const began = clock;
    for (let i = 0; (await shown())[0] === 'Home match: too few cars · 9 Jan'; i++) {
      await store('football', { matches: MATCHES, n: i });
      await settle(4_000);
    }
    expect(clock - began).toBe(60_000);
    // Another tile, and a tile of the same name of somebody else.
    await settle();
    const looked = await lookedAt(async () => {
      await store('away', { times: [], n: 1 });
      await upload('bob');
      await store('football', { matches: [] }, 'bob');
      await settle();
    });
    expect(looked).toEqual([]);
  });

  it('at midnight in the person’s time zone, also when a change came just before it', async () => {
    await watched({ ...CARS, each: { ...CARS.each, within: 4 } });
    expect(await shown()).toEqual([]);
    // 23:59:58 in Berlin on the 4th; the 9th is five days ahead until the day is over.
    clock = await world.setClock(Date.parse('2027-01-04T22:59:58Z'));
    await store('football', { matches: MATCHES, n: 1 });
    await world.round('fits');
    expect(await shown()).toEqual([]);
    await settle(2_000);
    expect(await shown()).toEqual(['Home match: too few cars · 9 Jan']);
    // It is over with its day.
    clock = await world.setClock(Date.parse('2027-01-09T23:00:00Z'));
    await world.round('fits');
    expect(await shown()).toEqual([]);
    // Moved to New York it is the 9th again.
    await world.api('PUT', '/api/me', { as: 'alice', body: { timezone: 'America/New_York' } });
    await settle();
    expect(await shown()).toEqual(['Home match: too few cars · 9 Jan']);
  });

  it('after a start, for what changed while the hub was down', async () => {
    const id = await watched();
    world.file('alice').patchRecord('fit-rule', id, { result: { can: true, looked: 3, count: 0, gaps: [], unread: 0 } });
    await world.restart();
    await world.session('alice');
    expect(await shown()).toEqual([]);
    await settle();
    expect(await shown()).toEqual(['2 matches: too few cars · 9 Jan, 16 Jan']);
  });

  /** A rule that the person watches, brought by another process; its id. */
  function bringRule(rule: object, tile: { tile: string; title: string; version: number }): string {
    const id = 'f_broughtback1';
    const record = { id, rule, tiles: [tile], watched: true, on: true, proposedRun: null, replaces: null, createdAt: new Date(clock).toISOString(), result: null, known: null, hidden: [], later: null, news: null };
    // It was looked at never, so it is due.
    world.file('alice').putRecord('fit-rule', id, record, new Date(0).toISOString());
    return id;
  }

  it('for rules another process brought back (hub admin import-account), without a start', async () => {
    bringRule(CARS, { tile: 'football', title: 'Football', version: 1 });
    await settle();
    expect(await lines()).toEqual([]);
    await settle(10 * 60_000);
    await settle();
    expect(await shown()).toHaveLength(1);
  });

  it('for rules another process put in place of the ones the hub knows (hub admin import-account --replace), from then on too', async () => {
    const old = await watched();
    await store('away', { times: [{ who: 'kim', from: '2027-01-06' }] });
    await settle();
    const rule = { say: 'Somebody stands in', each: { tile: 'away', list: 'times', day: 'from', within: 14 }, must: { filled: ['by'] }, gap: '{who} has nobody' };
    world.file('alice').removeRecord('fit-rule', old);
    const put = bringRule({ ...rule, must: { filled: ['who'] } }, { tile: 'away', title: 'Who is away', version: 1 });
    expect(await lines()).toEqual([]);
    await settle(10 * 60_000);
    await settle();
    expect(world.file('alice').record('fit-rule', put)?.result).toMatchObject({ looked: 1 });
    expect(await lines()).toEqual([]);
    // A tile only the new rule reads is heard, and the old rule's is not looked at any more.
    await store('away', { times: [{ who: 'kim', from: '2027-01-06' }, { who: '', from: '2027-01-07' }] });
    await settle();
    expect(await shown()).toEqual(['has nobody · 7 Jan']);
    // Nothing is looked at again while nothing changes, and nothing once the other process took the rules away.
    const looked = await lookedAt(async () => {
      await store('football', { matches: [] });
      await settle();
    });
    expect(looked).toEqual([]);
    world.file('alice').removeRecord('fit-rule', put);
    await settle(10 * 60_000);
    await store('away', { times: [] });
    await settle();
    expect(await rules()).toEqual([]);
  });

  it('only for whom a rule reads the tile now: not after it was put in place of another, switched off or deleted', async () => {
    const other = { say: 'Somebody stands in', each: { tile: 'away', list: 'times', day: 'from', within: 14 }, must: { filled: ['who'] }, gap: '{who} has nobody' };
    await store('away', { times: [{ who: 'kim', from: '2027-01-06' }] });
    await watched();
    const second = await watched(other);
    await settle();
    let n = 0;
    /** How many rules are looked at after a change to the tile. */
    const looksAt = async (widget: string, data: Record<string, unknown>) =>
      (
        await lookedAt(async () => {
          await store(widget, { ...data, n: ++n });
          await settle();
        })
      ).length;
    const away = { times: [{ who: 'kim', from: '2027-01-06' }] };
    expect([await looksAt('football', { matches: MATCHES }), await looksAt('away', away)]).toEqual([1, 1]);
    // The rule of one tile reads the other from now on.
    const { run, token } = await runOf();
    const made = await propose(token, { ...CARS, say: 'Every match still has four cars' }, second);
    await end(run);
    expect((await press(made.body.id, { watch: true })).status).toBe(200);
    await settle();
    expect([await looksAt('football', { matches: MATCHES }), await looksAt('away', away)]).toEqual([2, 0]);
    await press(made.body.id, { on: false });
    expect(await looksAt('football', { matches: MATCHES })).toBe(1);
    for (const { id } of await rules()) expect((await world.api('DELETE', `/api/rules/${id}`, { as: 'alice' })).status).toBe(200);
    expect(await looksAt('football', { matches: MATCHES })).toBe(0);
  });

  it('by the hub’s own timer, for each person at their time', async () => {
    await world.close();
    // In real time, so with days of now.
    await open({ every: { fits: 50 }, waits: { 'fits-gather': 100, 'fits-most': 400 } });
    const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const [home, away] = [{ title: 'Home match', date: inDays(4), drivers: [] }, { title: 'Away match', date: inDays(6), drivers: [] }];
    for (const handle of ['alice', 'bob']) {
      await upload(handle);
      await store('football', { matches: [home, away] }, handle);
      await watched(CARS, handle);
    }
    await store('football', { matches: [home] });
    await store('football', { matches: [] }, 'bob');
    await waitFor(async () => ((await shown())[0]?.startsWith('Home match: too few cars') && (await shown('bob')).length === 0 ? true : undefined));
    await store('football', { matches: [away] }, 'bob');
    await waitFor(async () => ((await shown('bob')).length === 1 ? true : undefined));
  });

  it('again at its next change after a check that met a fault, which does not end the server', async () => {
    await watched();
    await store('football', { matches: MATCHES.slice(0, 2) });
    const file = new DatabaseSync(world.file('alice').path);
    file.exec('ALTER TABLE tiles RENAME TO away');
    await settle();
    expect(world.logged('rules.check-failed')).toHaveLength(1);
    file.exec('ALTER TABLE away RENAME TO tiles');
    file.close();
    await store('football', { matches: MATCHES.slice(0, 2), n: 1 });
    await settle();
    expect(await shown()).toEqual(['Home match: too few cars · 9 Jan']);
  });

  it('when somebody asks for the rules', async () => {
    await watched();
    await store('football', { matches: MATCHES.slice(0, 1) });
    expect((await rules())[0]!.result).toMatchObject({ can: true, count: 0, looked: 1 });
    expect(await shown()).toEqual([]);
  });
});

describe('the line in Today', () => {
  it('hidden, it stays away until something new does not fit; and goes when all fits', async () => {
    await watched();
    const hide = async () => world.api('POST', '/api/now-lines/dismiss', { as: 'alice', body: { widget: 'football', text: (await shown())[0] } });
    expect((await hide()).status).toBe(200);
    expect(await shown()).toEqual([]);
    // One of the two is solved: no reason to show the other again.
    await store('football', { matches: MATCHES.slice(0, 2) });
    await settle();
    expect([await shown(), (await lines()).map((line) => line.dismissed)]).toEqual([[], [true]]);
    await store('football', { matches: [...MATCHES.slice(0, 2), { id: 9, title: 'Cup', date: '2027-01-12', drivers: [] }] });
    await settle();
    expect(await shown()).toEqual(['2 matches: too few cars · 9 Jan, 12 Jan']);
    // The new one is solved again: what is left was hidden.
    await store('football', { matches: MATCHES.slice(0, 2) });
    await settle();
    expect(await shown()).toEqual([]);
    await store('football', { matches: MATCHES.slice(0, 1) });
    await settle();
    expect(await lines()).toEqual([]);
    // Hidden once, solved, and wrong again is news.
    await store('football', { matches: MATCHES.slice(0, 2) });
    await settle();
    expect(await shown()).toEqual(['Home match: too few cars · 9 Jan']);
    expect((await world.api('POST', '/api/now-lines/dismiss', { as: 'alice', body: { widget: 'away', text: 'Home match: too few cars · 9 Jan' } })).status).toBe(404);
  });

  it('put off until tomorrow, unless something new comes; not on the day itself', async () => {
    await watched();
    const later = (text: string) => world.api('POST', '/api/now-lines/later', { as: 'alice', body: { widget: 'football', text } });
    expect((await later('2 matches: too few cars · 9 Jan, 16 Jan')).body).toEqual({ until: '2027-01-04T23:00:00.000Z' });
    expect(await shown()).toEqual([]);
    clock = await world.setClock(Date.parse('2027-01-04T23:00:00Z'));
    expect(await shown()).toHaveLength(1);
    await world.round('fits');
    await later((await shown())[0]!);
    expect(await shown()).toEqual([]);
    await store('football', { matches: [...MATCHES, { id: 9, title: 'Cup', date: '2027-01-12', drivers: [] }] });
    await settle();
    expect(await shown()).toEqual(['3 matches: too few cars · 9 Jan, 12 Jan, 16 Jan']);
    clock = await world.setClock(Date.parse('2027-01-09T10:00:00Z'));
    await world.round('fits');
    expect((await lines())[0]).toMatchObject({ due: '2027-01-09' });
    expect((await lines())[0]).not.toHaveProperty('tomorrow');
    expect(code(await later((await shown())[0]!))).toBe('last_day');
  });

  it('is in the account’s language, one short line of plain text whatever the entries hold', async () => {
    await world.api('PUT', '/api/me', { as: 'alice', body: { language: 'de' } });
    const { gaps, ...cars } = CARS;
    void gaps;
    await store('football', { matches: [...MATCHES.slice(1), ...[20, 11, 12, 13].map((day) => ({ id: day, title: 'x', date: `2027-01-${day}`, drivers: [] }))] });
    await watched({ ...cars, each: { ...CARS.each, within: 20 }, say: 'Jedes Spiel hat vier Autos' });
    expect(await shown()).toEqual(['Jedes Spiel hat vier Autos: 6 passen nicht · 9. Jan., 11. Jan., 12. Jan. …']);
    await store('football', { matches: [{ id: 1, title: `\u202egnp.exe\n<b>$&${'x'.repeat(500)}`, date: '2027-01-09', drivers: [] }] });
    await settle();
    const [text] = await shown();
    expect([...text!].length).toBeLessThanOrEqual(80);
    expect(text).toMatch(/^gnp\.exe <b>\$&x+….*· 9\. Jan\.$/);
  });

  it('switched off it is gone and nothing is checked; on again it is there at once; deleted, for good', async () => {
    const id = await watched();
    expect((await press(id, { on: false })).body).toMatchObject({ on: false, result: null });
    expect(await lines()).toEqual([]);
    const looked = await lookedAt(async () => {
      await store('football', { matches: MATCHES, n: 1 });
      await settle();
    });
    expect([looked, await lines()]).toEqual([[], []]);
    expect((await press(id, { on: true })).body).toMatchObject({ on: true, result: { can: true, count: 2 } });
    expect(await shown()).toHaveLength(1);
    expect((await world.api('DELETE', `/api/rules/${id}`, { as: 'alice' })).status).toBe(200);
    expect([await rules(), await lines()]).toEqual([[], []]);
  });
});

describe('a rule that asks for an entry on each day', () => {
  const DAILY = { say: 'Every weekday somebody collects', each: { tile: 'football', list: 'days', day: 'date', within: 3, every: ['mon', 'tue', 'wed', 'thu', 'fri'], except: { tile: 'away', list: 'closed', day: 'from', until: 'to' } }, must: { filled: ['collect'] }, gap: 'Nobody collects' };
  const on = (...days: number[]) => ({ days: days.map((day) => ({ date: `2027-01-${String(day).padStart(2, '0')}`, collect: 'kim' })) });
  /** When the phone is to hear of it. */
  const news = async () => world.file('alice').records('fit-rule')[0]?.news ?? undefined;
  beforeEach(async () => {
    await store('away', { times: [], closed: [] });
  });

  it('says which days have none, before the yes and in Today, and leaves out those another tile has as closed', async () => {
    await store('football', on(4, 6));
    await store('away', { closed: [{ from: '2027-01-07', to: '2027-01-10' }] });
    const { token } = await runOf();
    const made = await propose(token, DAILY);
    expect(made.body).toMatchObject({
      rule: DAILY, tiles: [{ tile: 'football' }, { tile: 'away' }],
      result: { can: true, looked: 3, count: 1, unread: 0, days: { asked: 3, missing: 1, left: 1 }, gaps: [{ name: '', day: '2027-01-05', text: 'Nobody collects', missing: true }] },
    });
    await press(made.body.id, { watch: true });
    expect(await shown()).toEqual(['Nobody collects · 5 Jan']);
    // The other tile alone changes: it is no longer closed on the 7th.
    await store('away', { closed: [] });
    await settle();
    expect(await shown()).toEqual(['Nobody collects · 5 Jan, 7 Jan']);
    await store('football', on(4, 5, 6, 7));
    await settle();
    expect(await lines()).toEqual([]);
    // The tile with the closed days is gone from the board: the rule says so, and never asks for all of them.
    await upload('alice', [tile('football', 0)]);
    await settle();
    expect((await rules())[0]!.result).toMatchObject({ can: false, why: 'tile', tile: 'away' });
    expect(await problems()).toHaveLength(1);
    expect(await lines()).toEqual([]);
  });

  it('is refused with what is there instead, and without a day', async () => {
    await store('football', on(4));
    await store('away', { closed: [{ start: '2027-01-07' }] });
    const { token } = await runOf();
    const said = async (each: Record<string, unknown>) => ((await propose(token, { ...DAILY, each: { ...DAILY.each, ...each } })).body as any).error?.message as string;
    expect(await said({})).toContain('no entry there has the field "from" ("away"); the entries have "start"');
    expect(await said({ except: { tile: 'holidays', list: 'closed', day: 'from' } })).toContain('"holidays" is not on the board');
    expect(await said({ except: { list: 'closed', day: 'from' } })).toContain('the data of "football" has no list "closed" of entries; its lists are "days"');
    expect(await said({ every: ['monday'] })).toContain('each.every is "day" or a list of weekdays');
  });

  it('tells the phone when a day comes into view without one, but not each morning again while days are open', async () => {
    await store('football', on(4, 5, 6, 7));
    await watched(DAILY);
    expect(await news()).toBeUndefined();
    const midnight = async (day: number) => {
      clock = await world.setClock(Date.parse(`2027-01-${String(day - 1).padStart(2, '0')}T23:00:00Z`));
      await world.round('fits');
    };
    // On the 5th the 8th comes into view: told at eight.
    await midnight(5);
    expect([await shown(), await news()]).toEqual([['Nobody collects · 8 Jan'], '2027-01-05T07:00:00.000Z']);
    // On the 8th the 11th does as well: Today names both, the phone has nothing new.
    await midnight(8);
    expect([await shown(), await news()]).toEqual([['Nobody collects · 8 Jan, 11 Jan'], '2027-01-05T07:00:00.000Z']);
    // An entry without somebody is the same day still open.
    await store('football', { days: [...on(4, 5, 6, 7).days, { date: '2027-01-08', collect: '' }] });
    await settle();
    expect(await news()).toBe('2027-01-05T07:00:00.000Z');
    // Everything is entered; what comes into view after that is news again.
    await store('football', on(8, 11));
    await settle();
    expect(await lines()).toEqual([]);
    await midnight(9);
    expect(await news()).toBe('2027-01-09T07:00:00.000Z');
    // Somebody takes an entry back, nearer than that: told at once.
    clock = await world.pass(12 * 3_600_000);
    await store('football', on(8));
    await settle();
    expect([await shown(), await news()]).toEqual([['Nobody collects · 11 Jan, 12 Jan'], new Date(clock).toISOString()]);
  });
});

describe('a rule that cannot be checked any more', () => {
  const cannot = async () => (await rules()).map((rule) => (rule.result?.can === false ? `${rule.result.why} ${rule.result.tile} ${rule.result.name}`.trim() : 'checked'));

  it('says so in the notices, has no line and is no “all fits”: a field, a list, a tile, another form', async () => {
    const id = await watched();
    const ways: [() => Promise<unknown>, string][] = [
      [() => store('football', { matches: MATCHES.map(({ drivers, ...one }) => ({ ...one, cars: drivers })) }), 'field football drivers'],
      [() => store('football', { games: MATCHES }), 'list football matches'],
      [() => store('football', { matches: MATCHES.map((one) => ({ ...one, date: 'soon' })) }), 'date football date'],
      [() => upload('alice', [tile('away', 0)]), 'tile football'],
      [() => upload('alice', PINNED, { 'widgets/football/widget.json': manifest('Football', { dataVersion: 2 }) }), 'version football'],
    ];
    for (const [change, why] of ways) {
      clock = await world.pass(60_000);
      await change();
      await settle();
      expect(await cannot(), why).toEqual([why]);
      expect(await lines()).toEqual([]);
      const since = new Date(clock).toISOString();
      expect(await problems()).toMatchObject([{ kind: 'rule-unchecked', key: `rule-unchecked:${id}:${since}`, group: 'problems', rule: { id, say: CARS.say }, tile: { widget: 'football' }, why: why.split(' ')[0] }]);
      // As it was, all is checked again, and the notice goes by itself.
      await upload('alice');
      await store('football', { matches: MATCHES });
      await settle();
      expect([await cannot(), await problems()]).toEqual([['checked'], []]);
      expect(await shown()).toHaveLength(1);
    }
  });

  it('is repaired by a new one in its place, for the form the tile has now', async () => {
    const id = await watched();
    await upload('alice', PINNED, { 'widgets/football/widget.json': manifest('Football', { dataVersion: 2 }) });
    await settle();
    expect(await cannot()).toEqual(['version football']);
    const { token } = await runOf();
    const next = await propose(token, CARS, id);
    expect(next.body).toMatchObject({ replaces: id, watched: false, result: { can: true, count: 2 } });
    // The old one stays until the person says yes.
    expect(await problems()).toHaveLength(1);
    expect((await press(next.body.id, { watch: true })).status).toBe(200);
    expect((await rules()).map((rule) => [rule.id, rule.watched, rule.replaces])).toEqual([[next.body.id, true, null]]);
    expect([await problems(), (await shown()).length]).toEqual([[], 1]);
  });

  it('a proposal that cannot be checked by the time of the press is not watched', async () => {
    const { token } = await runOf();
    const { id } = (await propose(token, CARS)).body;
    await store('football', { matches: [{ title: 'x' }] });
    expect(code(await press(id, { watch: true }))).toBe('rule_unchecked');
    expect([await problems(), (await rules())[0]!.watched]).toEqual([[], false]);
  });

  it('a board the hub does not have (yet) says nothing about it', async () => {
    await watched();
    await world.restart(() => fs.rm(path.join(world.dataDir, 'users', idFor('alice'), 'snapshots'), { recursive: true }));
    await settle();
    expect(world.file('alice').records('fit-rule').map(({ result }) => result?.can)).toEqual([true]);
  });
});

describe('with a tile somebody shares', () => {
  const AWAY = { say: 'Nobody drives while away', each: { tile: 'football', list: 'matches', day: 'date', within: 14 }, must: { nothingIn: { tile: '@bob/away', list: 'times', day: 'from', until: 'to', same: { who: 'drivers' } } }, gap: '{title}: a driver is away' };
  const share = async (access: 'view' | false) => expect((await world.api('PUT', '/api/shares/away', { as: 'bob', body: { lists: [], instance: access } })).status).toBe(200);
  beforeEach(async () => {
    await upload('bob');
    await store('away', { times: [{ who: 'Kim', from: '2027-01-08', to: '2027-01-10' }] }, 'bob');
    await share('view');
    await upload('alice', [...PINNED, tile('@bob/away', 8)]);
  });

  it('it is read with the right the person has at that moment, changes there count, and its owner learns nothing', async () => {
    const id = await watched(AWAY);
    expect((await rules())[0]).toMatchObject({ tiles: [{ tile: 'football' }, { tile: '@bob/away', title: 'Who is away', owner: 'Bob Example' }] });
    expect(await shown()).toEqual(['Home match: a driver is away · 9 Jan']);
    await store('away', { times: [{ who: 'KIM', from: '2027-01-06', to: '2027-01-10' }] }, 'bob');
    await settle();
    expect(await shown()).toEqual(['Nobody drives while away: 2 do not fit · 6 Jan, 9 Jan']);
    expect([await lines('bob'), await rules('bob'), await problems('bob')]).toEqual([[], [], []]);

    // The share ends: the line is gone with the very next look at the board, and the rule says why.
    await share(false);
    expect(await lines()).toEqual([]);
    await settle();
    expect(await problems()).toMatchObject([{ rule: { id }, tile: { widget: '@bob/away', title: 'Who is away' }, why: 'tile' }]);
    // What changes there from now on is not read.
    await store('away', { times: [{ who: 'sam', from: '2027-01-06', to: '2027-01-06' }] }, 'bob');
    await settle();
    expect((await rules())[0]!.result).toMatchObject({ can: false, why: 'tile', tile: '@bob/away' });
    await share('view');
    await settle();
    expect([await problems(), await shown()]).toEqual([[], ['Training: a driver is away · 6 Jan']]);
  });

  it('what others see of the person’s own shared tile has no line of a rule', async () => {
    await watched();
    expect((await world.api('PUT', '/api/shares/football', { as: 'alice', body: { lists: [], instance: 'view' } })).status).toBe(200);
    await upload('bob', [...PINNED, tile('@alice/football', 8)]);
    expect(await shown()).toHaveLength(1);
    const { text } = await world.api('GET', '/api/board', { as: 'bob' });
    expect(text).toContain('@alice/football');
    expect(text).not.toContain('too few cars');
    expect((await world.api('GET', '/api/now', { as: 'bob' })).text).not.toContain('too few cars');
  });

  it('a deleted account takes its rules with it', async () => {
    await watched(AWAY);
    runners.alice!.close();
    expect((await world.api('DELETE', '/api/me', { as: 'alice', body: { password: PASSWORD, handle: 'alice' } })).status).toBeLessThan(300);
    await waitFor(() => (existsSync(world.file('alice').path) ? undefined : true));
    expect(existsSync(world.file('alice').path)).toBe(false);
    await store('away', { times: [] }, 'bob');
    await settle();
    expect(world.logged('rules.round-failed')).toEqual([]);
  });
});
