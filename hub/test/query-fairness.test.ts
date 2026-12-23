// Visitors cannot take the owner's turn, and the last answers the hub keeps are a cache.
//
// Otherwise a stranger with a public link could keep the 4 statements a workspace runs at once, and
// the line of 16 behind them, busy with slow questions, so that the owner's own board waited and then
// got 429 or an old answer; and the last answers, whose parameters a visitor chooses, would count
// toward the owner's limit for stored data (a visitor could make the owner's own writes fail with 413)
// and push out the owner's own last answers.
//
// So visitors together hold at most 2 of the 4 and wait in a line of their own; strangers and people
// on lists are counted apart per minute; the kept answers have a budget of their own, outside the
// data's limit, and the owner's own sets of parameters are kept apart from visitors'.

import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { QUEUE_MAX, QueryHub, RUNNING_MAX, VISITOR_WIDGET_PER_MINUTE, VISITORS_PER_MINUTE, VISITORS_RUNNING_MAX, type QueryAsker } from '../src/queries.ts';
import type { WidgetQuery } from '../src/shared/types.ts';
import { ANSWERS_PER_QUERY, DataStore } from '../src/store.ts';
import type { TriggerHub } from '../src/triggers.ts';
import { boardFiles, idFor, removeTempDirs, tempDir, waitFor, type EventStream } from './helpers.ts';
import { runnerKey } from './runner-key.ts';
import { createWorld, REPORT, type World } from './world.ts';

afterAll(removeTempDirs);

type Trigger = { type: string; id: string; params: unknown[] };
const ROWS = { columns: [{ name: 'week', type: 'date' }, { name: 'km', type: 'float8' }], rows: [['2026-11-16', 42.5]], more: false };
const SPEC: WidgetQuery = { sql: 'select week, km from weekly where week >= $1 order by week', params: ['date'] };
const day = (i: number) => new Date(Date.UTC(2001, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);

describe('turns and lines', () => {
  let store: DataStore;
  let hub: QueryHub;
  let pushed: Trigger[];
  let auto: boolean;
  let clock: number;

  beforeEach(async () => {
    clock = Date.parse('2026-11-27T10:00:00Z');
    store = new DataStore(await tempDir('fair-'));
    pushed = [];
    auto = false;
    const triggers = {
      isOnline: () => true,
      push: (_owner: string, trigger: Trigger) => {
        pushed.push(trigger);
        if (auto) queueMicrotask(() => hub.answer(idFor('alice'), trigger.id, ROWS));
        return true;
      },
    } as unknown as TriggerHub;
    hub = new QueryHub({ triggers, store, available: () => ({ ok: true }), now: () => clock, waitMs: 60_000 });
  });
  afterEach(async () => {
    hub.close();
    await store.close();
  });

  const ask = (asker: QueryAsker, i: number, widget = 'runs') => hub.ask({ owner: idFor('alice'), widget, query: 'weeks', spec: SPEC, params: [day(i)], asker });
  const settle = () => new Promise((r) => setTimeout(r, 10));

  it('a stranger keeps four slow questions going, and the owner\'s board still gets its turn at once', async () => {
    const stranger = [0, 1, 2, 3].map((i) => ask('stranger', i));
    await settle();
    // Visitors hold at most 2 of the 4; the other two wait in their own line.
    expect(pushed).toHaveLength(VISITORS_RUNNING_MAX);
    expect(hub.running(idFor('alice'))).toBe(VISITORS_RUNNING_MAX);
    const owner = [100, 101].map((i) => ask('owner', i));
    await settle();
    expect(pushed).toHaveLength(RUNNING_MAX);
    expect(pushed.slice(2).map((t) => t.params[0])).toEqual([day(100), day(101)]);
    // A third of the owner's waits in the owner's own line, and gets the next free place first.
    const third = ask('owner', 102);
    await settle();
    expect(pushed).toHaveLength(RUNNING_MAX);
    expect(hub.answer(idFor('alice'), pushed[0]!.id, ROWS)).toEqual({ ok: true });
    await settle();
    expect(pushed.at(-1)!.params[0]).toBe(day(102));
    // Only when the owner's line is empty does a visitor's next one go.
    expect(hub.answer(idFor('alice'), pushed[1]!.id, ROWS)).toEqual({ ok: true });
    await settle();
    expect(pushed.at(-1)!.params[0]).toBe(day(2));
    for (const trigger of [...pushed]) hub.answer(idFor('alice'), trigger.id, ROWS);
    await settle();
    for (const trigger of [...pushed]) hub.answer(idFor('alice'), trigger.id, ROWS);
    const outcomes = await Promise.all([...stranger, ...owner, third]);
    expect(outcomes.every((o) => o.ok)).toBe(true);
    expect(hub.running(idFor('alice'))).toBe(0);
  });

  it('the visitors\' line holds 16; beyond it a visitor is refused while the owner still asks', async () => {
    const waiting = Array.from({ length: VISITORS_RUNNING_MAX + QUEUE_MAX }, (_, i) => ask(i % 2 ? 'shared' : 'stranger', i));
    await settle();
    expect(pushed).toHaveLength(VISITORS_RUNNING_MAX);
    const refused = await ask('stranger', 999);
    expect(refused).toMatchObject({ ok: false, status: 429, code: 'too_many_queries' });
    // The owner's own board is not in that line.
    const owner = ask('owner', 500);
    await settle();
    expect(pushed.at(-1)!.params[0]).toBe(day(500));
    auto = true;
    for (const trigger of [...pushed]) hub.answer(idFor('alice'), trigger.id, ROWS);
    expect((await owner).ok).toBe(true);
    await Promise.all(waiting);
  });

  it('per minute, strangers and people on lists are counted apart: 200 per owner for each', async () => {
    auto = true;
    // Strangers use up their 200 (on four widgets, each under its 60).
    const widgets = ['a', 'b', 'c', 'd', 'e'];
    let i = 0;
    for (const widget of widgets.slice(0, 4)) {
      for (let n = 0; n < VISITORS_PER_MINUTE / 4; n++) expect((await ask('stranger', i++, widget)).ok, `${widget} ${n}`).toBe(true);
    }
    expect(VISITORS_PER_MINUTE / 4).toBeLessThanOrEqual(VISITOR_WIDGET_PER_MINUTE);
    const over = await ask('stranger', i++, 'e');
    expect(over).toMatchObject({ ok: false, status: 429, code: 'too_many_queries' });
    // People on lists have their own 200, and the owner its own 300.
    expect((await ask('shared', i++, 'e')).ok).toBe(true);
    expect((await ask('owner', i++, 'e')).ok).toBe(true);
    // A minute later strangers may ask again.
    clock += 61_000;
    expect((await ask('stranger', i++, 'e')).ok).toBe(true);
  });
});

describe('kept answers are a cache', () => {
  it('do not count toward the limit for stored data; the owner\'s own sets are kept apart from visitors\'', async () => {
    const store = new DataStore(await tempDir('kept-'), { limitBytes: 64 * 1024 });
    try {
      const answer = (marker: string) => JSON.stringify({ ...ROWS, rows: [[marker, 'x'.repeat(10_000)]] });
      expect(await store.keepAnswer(idFor('alice'), 'runs', 'one', 'own-key', 'h', answer('own'), '2026-11-27T10:00:00.000Z', 'owner')).toBe(true);
      for (let i = 0; i < 12; i++) expect(await store.keepAnswer(idFor('alice'), 'runs', 'one', `v${i}`, 'h', answer(`visitor-${i}`), `2026-11-27T10:00:${String(i + 1).padStart(2, '0')}.000Z`, 'visitor')).toBe(true);
      // The limit of 64 KB is for data alone: kept answers of about 120 KB leave it untouched.
      expect((await store.usage(idFor('alice'))).used).toBe(0);
      expect((await store.write(idFor('alice'), 'notes', JSON.stringify({ text: 'y'.repeat(60_000) }), {})).ok).toBe(true);
      // Visitors' twelve sets kept their ten newest; the owner's own is still there.
      expect(await store.answerUsage(idFor('alice'))).toMatchObject({ count: ANSWERS_PER_QUERY + 1, owner: 1 });
      expect((await store.lastAnswer(idFor('alice'), 'runs', 'one', 'own-key', 'h'))?.json).toContain('own');
      expect(await store.lastAnswer(idFor('alice'), 'runs', 'one', 'v0', 'h')).toBeNull();
      expect((await store.lastAnswer(idFor('alice'), 'runs', 'one', 'v11', 'h'))?.json).toContain('visitor-11');
    } finally {
      await store.close();
    }
  });

  it('have a budget of their own: the oldest go first, visitors\' before the owner\'s own', async () => {
    const store = new DataStore(await tempDir('budget-'), { answersBudgetBytes: 100_000 });
    try {
      const answer = (marker: string) => JSON.stringify({ ...ROWS, rows: [[marker, 'x'.repeat(30_000)]] });
      let second = 0;
      const at = () => `2026-11-27T10:00:${String(++second).padStart(2, '0')}.000Z`;
      await store.keepAnswer(idFor('alice'), 'runs', 'one', 'own-1', 'h', answer('own-1'), at(), 'owner');
      await store.keepAnswer(idFor('alice'), 'runs', 'two', 'own-2', 'h', answer('own-2'), at(), 'owner');
      for (let i = 0; i < 5; i++) await store.keepAnswer(idFor('alice'), 'runs', 'one', `v${i}`, 'h', answer(`visitor-${i}`), at(), 'visitor');
      const usage = await store.answerUsage(idFor('alice'));
      expect(usage.bytes).toBeLessThanOrEqual(100_000);
      // Visitors' oldest went; the owner's two stay.
      expect(usage.owner).toBe(2);
      expect(await store.lastAnswer(idFor('alice'), 'runs', 'one', 'v4', 'h')).not.toBeNull();
      expect(await store.lastAnswer(idFor('alice'), 'runs', 'one', 'v0', 'h')).toBeNull();
      // The owner's own alone over the budget: the owner's oldest go.
      for (let i = 3; i <= 5; i++) await store.keepAnswer(idFor('alice'), 'runs', 'one', `own-${i}`, 'h', answer(`own-${i}`), at(), 'owner');
      expect((await store.answerUsage(idFor('alice'))).bytes).toBeLessThanOrEqual(100_000);
      expect(await store.lastAnswer(idFor('alice'), 'runs', 'one', 'own-5', 'h')).not.toBeNull();
      expect(await store.lastAnswer(idFor('alice'), 'runs', 'one', 'own-1', 'h')).toBeNull();
      // An answer larger than the whole budget is not kept.
      expect(await store.keepAnswer(idFor('alice'), 'runs', 'one', 'huge', 'h', JSON.stringify({ rows: ['z'.repeat(120_000)] }), at(), 'owner')).toBe(false);
    } finally {
      await store.close();
    }
  });

  it('a file whose kept answers lack whose question they were is not opened, and nothing in it is changed', async () => {
    const dir = await tempDir('other-answers-');
    const first = new DataStore(dir);
    await first.write(idFor('alice'), 'notes', '{"keep":true}');
    const file = first.pathFor(idFor('alice'));
    await first.close();
    const db = new DatabaseSync(file);
    db.exec(`DROP TABLE query_answers;
      CREATE TABLE query_answers (widget TEXT NOT NULL, query TEXT NOT NULL, key TEXT NOT NULL, sql_hash TEXT NOT NULL, answer TEXT NOT NULL, as_of TEXT NOT NULL, size INTEGER NOT NULL, PRIMARY KEY (widget, query, key)) STRICT;
      INSERT INTO query_answers VALUES ('runs', 'one', 'k', 'h', '{}', '2026-11-27T10:00:00.000Z', 102);`);
    db.close();
    const bytes = fs.readFileSync(file);
    const again = new DataStore(dir);
    try {
      const refused = `users/${idFor('alice')}/data.sqlite has another form than this hub writes (query_answers without asker); it was not opened, and nothing in it was changed`;
      await expect(again.answerUsage(idFor('alice'))).rejects.toThrow(refused);
      await expect(again.get(idFor('alice'), 'notes')).rejects.toThrow(refused);
      await expect(again.keepAnswer(idFor('alice'), 'runs', 'one', 'k', 'h', '{"rows":[]}', '2026-11-27T10:00:01.000Z', 'visitor')).rejects.toThrow(refused);
    } finally {
      await again.close();
    }
    expect(fs.readFileSync(file).equals(bytes)).toBe(true);
    expect(fs.existsSync(`${file}-wal`)).toBe(false);
  });
});

describe('the kept answers under a stranger\'s load, through the hub', () => {
  const MB = 1024 * 1024;
  let world: World;
  let runner: EventStream;
  let clock: number;

  beforeEach(async () => {
    clock = Date.parse('2026-11-27T10:00:00Z');
    world = await createWorld({ config: { dataLimitBytes: 3 * MB }, now: () => clock, routineTickMs: 0, jobSweepMs: 0, queryWaitMs: 3000 });
    world.addUser('alice');
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
    world.separateUsers('alice');
    await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } });
    await world.api('PUT', '/api/workspace/usage', { token: 'alice', body: { files: 1, database: 1, limit: 8 * 1024 ** 3, over: false } });
    const manifest = { version: 1, title: 'Runs', queries: { one: { sql: 'select ts, hr from activity_records where activity_id = $1 order by ts', params: ['number'] } } };
    for (const kind of ['published', 'draft']) {
      await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles({ 'widgets/runs/index.html': '<p>runs</p>', 'widgets/runs/widget.json': JSON.stringify(manifest) }) } });
    }
    runner = await world.runner('alice');
  });
  afterEach(() => world.close());

  it('a stranger\'s large answers neither make the owner\'s writes fail nor push out the owner\'s own last answer', async () => {
    const link = (await world.api('POST', '/api/shares/runs/public-link', { as: 'alice' })).body.url as string;
    const token = link.split('/p/')[1]!;
    // The runner answers each question at once with about 280 KB of rows.
    const answered = new Set<string>();
    const big = (marker: string) => ({ columns: [{ name: 'ts', type: 'text' }, { name: 'hr', type: 'integer' }], rows: Array.from({ length: 4000 }, (_, i) => [`${marker}-${String(i).padStart(50, '0')}`, 140]), more: false });
    const auto = setInterval(() => {
      for (const e of runner.events) {
        const t = e.data as Trigger;
        if (e.event !== 'trigger' || t.type !== 'db-query' || answered.has(t.id)) continue;
        answered.add(t.id);
        void world.api('POST', `/api/workspace/db-answers/${t.id}`, { token: 'alice', body: big(String(t.params[0])) });
      }
    }, 5);
    try {
      const own = { notes: 'x'.repeat(0.4 * MB) };
      expect((await world.api('PUT', '/api/data/runs', { as: 'alice', body: own })).status).toBe(200);
      expect((await world.api('POST', '/api/queries/runs/one', { as: 'alice', body: { params: [4242] } })).status).toBe(200);
      for (let i = 1; i <= 12; i++) {
        clock += 1000;
        expect((await world.api('POST', `/api/public/${token}/queries/one`, { body: { params: [i] } })).status).toBe(200);
      }
      // The owner's own data still grows, and the script's too: the answers are not counted toward
      // the data's limit of 3 MB, though both together are more than that now.
      const grow = await world.api('PUT', '/api/data/runs', { as: 'alice', body: { ...own, more: 'y'.repeat(200 * 1024) } });
      expect(grow.status, grow.text).toBe(200);
      expect((await world.api('PUT', '/api/data/notes', { token: 'alice', body: { fetched: 'z'.repeat(300 * 1024) } })).status).toBe(200);
      const store = world.hub.context.store;
      expect((await store.answerUsage(idFor('alice'))).bytes + (await store.usage(idFor('alice'))).used).toBeGreaterThan(3 * MB);
      // The workspace restarts: the owner's board gets its own last answer, marked stale.
      runner.close();
      await waitFor(() => (world.hub.context.server!.triggers.isOnline(idFor('alice')) ? undefined : true));
      clock += 11_000;
      const after = await world.api('POST', '/api/queries/runs/one', { as: 'alice', body: { params: [4242] } });
      expect(after.status).toBe(200);
      expect(after.body).toMatchObject({ stale: true });
      expect(JSON.stringify(after.body.rows[0])).toContain('4242-');
    } finally {
      clearInterval(auto);
    }
  });
});
