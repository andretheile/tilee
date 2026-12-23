// What the store keeps of a tile's contents before a change (earlier-data.ts): which writes are a change
// of their own, the limits, and who is named. The routes are in contents-api.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DataWriter } from '../src/earlier-data.ts';
import type { ContentsWriterKind } from '../src/shared/types.ts';
import { DataStore } from '../src/store.ts';
import { idFor, removeTempDirs, tempDir } from './helpers.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

let dir: string;
let store: DataStore;
let now: number;
let log: string[];

const open = (options: ConstructorParameters<typeof DataStore>[1] = {}) => new DataStore(dir, { now: () => now, log: (line) => log.push(line), ...options });
const later = (ms: number) => void (now += ms);

beforeEach(async () => {
  dir = await tempDir('earlier-');
  now = Date.now();
  log = [];
  store = open();
});
afterEach(() => store.close());
afterAll(removeTempDirs);

type Who = Partial<DataWriter> & { by?: string | null };
const person = (handle: string, by: string | null = handle): Who => ({ kind: 'person', person: idFor(handle), by: by && idFor(by) });
const machine = (kind: ContentsWriterKind): Who => ({ kind });
const run = (id: string, kind: ContentsWriterKind = 'assistant'): Who => ({ kind, run: id });

/** Writes `data` into Alice's tile, as the hub does for `who`. */
async function write(who: Who, data: unknown, widget = 'list'): Promise<string> {
  const { by = null, ...writer } = who;
  const result = await store.write(idFor('alice'), widget, JSON.stringify(data), { by, writer: { kind: 'unknown', person: null, run: null, dataVersion: 1, ...writer } });
  if (!result.ok) throw new Error(result.reason);
  return result.updatedAt;
}
const earlier = async (widget = 'list') => (await store.history(idFor('alice'), widget)).earlier;
/** The contents that are kept, the newest first. */
const kept = async (widget = 'list') => Promise.all((await earlier(widget)).map(async (e) => JSON.parse((await store.earlierContents(idFor('alice'), widget, e.id))!.json) as unknown));
const thing = (text: string) => ({ id: text, text });
const file = () => path.join(dir, 'users', idFor('alice'), 'data.sqlite');
/** Whether the bytes of the account's file, its log included, hold `text`. */
const onDisk = (text: string) => [file(), `${file()}-wal`].some((name) => fs.existsSync(name) && fs.readFileSync(name).includes(text));

describe('what is kept', () => {
  it('the contents before a change, with who wrote them, who replaced them, and what changed', async () => {
    const first = await write(person('alice'), { items: [thing('Milk')] });
    later(MINUTE);
    await write(run('run_1'), { items: [thing('Bread')] });
    expect(await kept()).toEqual([{ items: [thing('Milk')] }]);
    expect(await earlier()).toEqual([
      {
        id: expect.any(Number),
        storedAt: first,
        writer: { kind: 'person', by: idFor('alice'), other: false },
        dataVersion: 1,
        change: {
          at: new Date(now).toISOString(),
          until: new Date(now).toISOString(),
          writer: { kind: 'assistant', by: null, other: false },
          putBack: null,
          changes: { lists: [{ list: 'items', added: { count: 1, names: ['Bread'] }, removed: { count: 1, names: ['Milk'] } }], other: false },
        },
      },
    ]);
  });

  it.each<[string, Who, Who, boolean]>([
    ['a person, then another', person('alice'), person('bob'), true],
    ['a person, then a script', person('alice'), machine('script'), true],
    ['a script, then a person', machine('script'), person('alice'), true],
    ['a push, then a routine', machine('push'), run('r', 'routine'), true],
    ['one run, then another', run('r1'), run('r2'), true],
    ['a builder, then an app', run('r1', 'builder'), machine('app'), true],
    ['an app, then an app', machine('app'), machine('app'), true],
    ['unknown, then unknown (local mode)', machine('unknown'), machine('unknown'), true],
    ['a script, then a script', machine('script'), machine('script'), false],
    ['a script, then a push', machine('script'), machine('push'), false],
    ['the same person', person('alice'), person('alice'), false],
    ['the same run', run('r1'), run('r1'), false],
  ])('%s', async (_what, one, two, isKept) => {
    await write(one, { n: 1 });
    await write(two, { n: 2 });
    expect(await kept()).toEqual(isKept ? [{ n: 1 }] : []);
  });

  it('nothing when nothing changed, and the contents stay whose they were', async () => {
    await write(machine('script'), { a: 0 });
    await write(run('r1'), { a: 1, b: 2 });
    await write(person('bob'), { a: 1, b: 2 });
    await write(machine('script'), { b: 2, a: 1 });
    expect(await kept()).toEqual([{ a: 0 }]);
    // What the run wrote is not lost to the script that wrote the same again, and then went on.
    await write(machine('script'), { a: 3 });
    expect(await kept()).toEqual([{ a: 1, b: 2 }, { a: 0 }]);
    expect((await earlier())[0]!.writer.kind).toBe('assistant');
  });

  it('a tile whose script writes each minute keeps what people wrote, and none of the script’s copies', async () => {
    for (let i = 0; i < 50; i++) (await write(machine('script'), { i }), later(MINUTE));
    expect(await kept()).toEqual([]);
    await write(person('alice'), { i: 'mine' });
    for (let i = 100; i < 150; i++) (later(MINUTE), await write(machine('script'), { i }));
    expect(await kept()).toEqual([{ i: 'mine' }, { i: 49 }]);
  });
});

describe('writes that are one change', () => {
  const list = (...names: string[]) => ({ items: names.map(thing) });

  it('one person’s, at most two minutes apart: the first contents stay, and one summary says it all', async () => {
    await write(machine('script'), list('a'));
    for (const names of [['a', 'b'], ['a', 'b', 'c'], ['b', 'c']]) (later(MINUTE), await write(person('alice'), list(...names)));
    expect(await kept()).toEqual([list('a')]);
    const [{ change }] = await earlier() as [Awaited<ReturnType<typeof earlier>>[0]];
    expect(change.changes?.lists).toEqual([{ list: 'items', added: { count: 2, names: ['b', 'c'] }, removed: { count: 1, names: ['a'] } }]);
    expect(Date.parse(change.until) - Date.parse(change.at)).toBe(2 * MINUTE);
    later(2 * MINUTE + 1);
    await write(person('alice'), list('d'));
    expect(await kept()).toEqual([list('b', 'c'), list('a')]);
  });

  it('for ten minutes at most', async () => {
    await write(machine('script'), { n: -1 });
    for (let n = 0; n <= 12; n++) (await write(person('alice'), { n }), later(MINUTE));
    expect(await kept()).toEqual([{ n: 10 }, { n: -1 }]);
  });

  it('two people in turn: each write is a change', async () => {
    for (let n = 0; n < 6; n++) (await write(person(n % 2 ? 'bob' : 'alice'), { n }), later(1000));
    expect(await kept()).toEqual([{ n: 4 }, { n: 3 }, { n: 2 }, { n: 1 }, { n: 0 }]);
  });

  it('all of a run’s in a row, however long it takes', async () => {
    await write(person('alice'), { n: 0 });
    for (let n = 1; n < 5; n++) (later(30 * MINUTE), await write(run('r1'), { n }));
    expect(await kept()).toEqual([{ n: 0 }]);
  });

  it('writes that come to nothing are no change, and the next one still has the first contents', async () => {
    await write(machine('script'), { n: 0 });
    await write(person('alice'), { n: 1 });
    await write(person('alice'), { n: 0 });
    expect(await earlier()).toEqual([]);
    await write(person('alice'), { n: 2 });
    expect(await kept()).toEqual([{ n: 0 }]);
    await write(person('alice'), { n: 0 });
    await write(person('bob'), { n: 3 });
    expect(await kept()).toEqual([{ n: 0 }]);
    expect((await earlier())[0]!.change.writer.by).toBe(idFor('bob'));
  });

  it('people who may not be named are told apart, and neither their names nor their runs are stored', async () => {
    await write(machine('script'), { n: 0 });
    await write(person('quentin', null), { n: 1 });
    await write(person('quentin', null), { n: 2 });
    await write(person('rosamund', null), { n: 3 });
    await write({ kind: 'assistant', person: idFor('rosamund'), run: 'run_secret', by: null }, { n: 4 });
    await write({ kind: 'assistant', person: idFor('rosamund'), run: 'run_secret', by: null }, { n: 5 });
    expect(await kept()).toEqual([{ n: 3 }, { n: 2 }, { n: 0 }]);
    expect((await earlier())[0]!.change.writer).toEqual({ kind: 'assistant', by: null, other: true });
    for (const name of ['quentin', 'rosamund', 'run_secret']) expect(onDisk(name), name).toBe(false);
  });

  it('putting back stands for itself, before and after', async () => {
    await write(machine('script'), { n: 0 });
    await write(person('alice'), { n: 1 });
    await write({ ...person('alice'), putBack: '2026-12-01T00:00:00.000Z' }, { n: 0 });
    await write(person('alice'), { n: 2 });
    expect(await kept()).toEqual([{ n: 0 }, { n: 1 }, { n: 0 }]);
    expect((await earlier()).map((e) => e.change.putBack)).toEqual([null, '2026-12-01T00:00:00.000Z', null]);
  });
});

describe('limits', () => {
  it('20 per tile, the oldest go first', async () => {
    for (let n = 0; n < 30; n++) await write(run(`r${n}`), { n });
    await write(run('x'), { other: 1 }, 'other');
    await write(run('y'), { other: 2 }, 'other');
    expect(await kept()).toEqual(Array.from({ length: 20 }, (_, i) => ({ n: 28 - i })));
    expect(await kept('other')).toEqual([{ other: 1 }]);
  });

  it('30 days: not listed any more, and deleted by the sweep, also in a file that is closed', async () => {
    await write(run('r1'), { secret: 'marmalade' });
    await write(run('r2'), { n: 2 });
    const { id } = (await earlier())[0]!;
    later(30 * DAY - 1);
    expect(await earlier()).toHaveLength(1);
    expect((await store.sweep()).gone).toBe(0);
    later(1);
    expect(await earlier()).toEqual([]);
    expect(await store.earlierContents(idFor('alice'), 'list', id)).toBeNull();
    await store.close();
    store = open();
    expect((await store.sweep()).gone).toBe(1);
    await store.close();
    expect(onDisk('marmalade')).toBe(false);
    store = open();
    expect((await store.get(idFor('alice'), 'list'))?.json).toBe('{"n":2}');
  });

  it('a budget per account, over all its tiles; what is kept does not count toward the data limit', async () => {
    await store.close();
    store = open({ earlierBudgetBytes: 10_000, limitBytes: 5000 });
    const big = (n: number) => ({ n, text: 'x'.repeat(2000) });
    for (let n = 0; n < 8; n++) await write(run(`r${n}`), big(n), n % 2 ? 'one' : 'two');
    expect([...await kept('one'), ...await kept('two')].map((c) => (c as { n: number }).n).sort()).toEqual([2, 3, 4, 5]);
    expect((await store.usage(idFor('alice'))).used).toBeLessThan(5000);
  });

  it('a write goes through when the contents before it cannot be kept, and the log quotes nothing of them', async () => {
    await write(person('alice'), { text: 'private' });
    const other = new DatabaseSync(file());
    other.exec('DROP TABLE earlier_data');
    other.close();
    await write(person('bob'), { n: 2 });
    expect(await store.get(idFor('alice'), 'list')).toMatchObject({ json: '{"n":2}', by: idFor('bob') });
    expect(log).toHaveLength(1);
    expect(log[0]).toMatch(new RegExp(`^data\\.earlier-not-kept @${idFor('alice')} list: `));
    expect(log[0]).not.toContain('private');
  });

  it('contents nested too deep to compare are kept all the same', async () => {
    const deep = `${'['.repeat(100_000)}${']'.repeat(100_000)}`;
    await store.write(idFor('alice'), 'list', deep, { writer: { kind: 'person', person: idFor('alice'), run: null, dataVersion: 1 }, by: idFor('alice') });
    expect((await store.write(idFor('alice'), 'list', `[${deep}]`, { writer: { kind: 'assistant', person: null, run: 'r', dataVersion: 1 } })).ok).toBe(true);
    expect(await earlier()).toMatchObject([{ change: { changes: null } }]);
    expect(log).toEqual([]);
  });
});

describe('what goes with what', () => {
  it('a tile’s data that is deleted takes its earlier contents along', async () => {
    for (const widget of ['list', 'other']) (await write(run('r1'), { n: 1 }, widget), await write(run('r2'), { n: 2 }, widget));
    await store.keepOnly(idFor('alice'), ['other']);
    expect(await earlier()).toHaveLength(1);
    later(7 * DAY);
    expect(await store.keepOnly(idFor('alice'), ['other'])).toEqual(['list']);
    expect(await earlier()).toEqual([]);
    expect(await earlier('other')).toHaveLength(1);
  });

  it('an archive holds none, and one that is brought in deletes them', async () => {
    await write(run('r1'), { text: 'marmalade' });
    await write(run('r2'), { n: 2 });
    const archive = await store.exportUserData(idFor('alice'));
    expect(JSON.stringify(archive)).not.toContain('marmalade');
    await store.importUserData(idFor('alice'), archive);
    expect(await earlier()).toEqual([]);
    // Who wrote what came in is not known: it is kept, from nobody.
    await write(machine('script'), { n: 3 });
    expect(await earlier()).toMatchObject([{ writer: { kind: 'unknown', by: null }, dataVersion: null }]);
  });

  it('deleting them leaves the contents and their bytes nowhere, and the tile’s data as it is', async () => {
    await write(run('r1'), { text: 'marmalade' });
    const at = await write(run('r2'), { n: 2 });
    expect(onDisk('marmalade')).toBe(true);
    expect(await store.dropEarlier(idFor('alice'), 'list')).toBe(1);
    expect(await earlier()).toEqual([]);
    expect(onDisk('marmalade')).toBe(false);
    expect(await store.get(idFor('alice'), 'list')).toMatchObject({ json: '{"n":2}', updatedAt: at });
    // The run goes on: its change began before, and what it wrote in between is no contents to go back to.
    await write(run('r2'), { n: 3 });
    expect(await earlier()).toEqual([]);
  });

  it('an id is never used again', async () => {
    await write(run('r1'), { n: 1 });
    await write(run('r2'), { n: 2 });
    const { id } = (await earlier())[0]!;
    await store.dropEarlier(idFor('alice'), 'list');
    await write(run('r3'), { n: 3 });
    expect((await earlier())[0]!.id).toBeGreaterThan(id);
  });
});

describe('names', () => {
  const byQuentin = async () => {
    await write(person('alice'), { n: 1 });
    await write(person('quentin'), { n: 2 });
    await write({ kind: 'assistant', person: idFor('quentin'), run: 'run_of_q', by: idFor('quentin') }, { n: 3 });
  };

  it('a yes that ended takes the name, and the run beside it, out of the file’s bytes', async () => {
    await byQuentin();
    expect(onDisk(idFor('quentin'))).toBe(true);
    expect(await store.forgetWriters(idFor('alice'), 'list', [idFor('quentin')])).toBe(true);
    for (const text of [idFor('quentin'), 'run_of_q']) expect(onDisk(text), text).toBe(false);
    expect((await earlier()).map((e) => [e.writer, e.change.writer])).toEqual([
      [{ kind: 'person', by: null, other: true }, { kind: 'assistant', by: null, other: true }],
      [{ kind: 'person', by: idFor('alice'), other: false }, { kind: 'person', by: null, other: true }],
    ]);
    expect(await kept()).toEqual([{ n: 2 }, { n: 1 }]);
  });

  it('also when the present contents are somebody else’s, and in no other tile', async () => {
    await byQuentin();
    await write(person('alice'), { n: 4 });
    await write(person('quentin'), { n: 1 }, 'other');
    expect(await store.forgetWriters(idFor('alice'), 'list', [idFor('quentin')])).toBe(false);
    expect(JSON.stringify(await earlier())).not.toContain(idFor('quentin'));
    expect((await store.get(idFor('alice'), 'other'))?.by).toBe(idFor('quentin'));
  });

  it.each([true, false])('a deleted account’s goes from every tile, with the file open (%s)', async (isOpen) => {
    await byQuentin();
    await write(person('quentin'), { n: 1 }, 'other');
    await write(person('alice'), { n: 2 }, 'other');
    if (!isOpen) {
      await store.close();
      store = open();
    }
    expect((await store.forgetWriter({ id: idFor('quentin'), handle: 'quentin' }, [], true)).changed).toBeGreaterThan(0);
    for (const text of [idFor('quentin'), 'run_of_q']) expect(onDisk(text), text).toBe(false);
    expect(await kept('other')).toEqual([{ n: 1 }]);
  });
});

describe('a file of the version before', () => {
  /** As version 0.4.0 made it. */
  const before = () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    const db = new DatabaseSync(file());
    db.exec(`
      CREATE TABLE widget_data (widget TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at TEXT NOT NULL, by_id TEXT, size INTEGER, gone_since TEXT) STRICT;
      CREATE TABLE now_zone (id INTEGER PRIMARY KEY CHECK (id = 1), entries TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
      INSERT INTO widget_data VALUES ('list', '{"n":1}', '2026-12-01T00:00:00.000Z', '${idFor('quentin')}', 107, NULL);
    `);
    db.close();
  };

  it('opens, keeps its contents, and the first change keeps what was there, by a writer nobody knows', async () => {
    before();
    expect(await store.get(idFor('alice'), 'list')).toEqual({ json: '{"n":1}', updatedAt: '2026-12-01T00:00:00.000Z', by: idFor('quentin') });
    expect(await earlier()).toEqual([]);
    await write(person('alice'), { n: 2 });
    expect(await earlier()).toMatchObject([{ storedAt: '2026-12-01T00:00:00.000Z', writer: { kind: 'unknown', by: idFor('quentin'), other: true }, dataVersion: null }]);
    expect(await kept()).toEqual([{ n: 1 }]);
  });

  it('a deleted account’s name goes from it before this version opened it, and the sweep passes it by', async () => {
    before();
    expect((await store.sweep()).gone).toBe(0);
    expect((await store.forgetWriter({ id: idFor('quentin'), handle: 'quentin' }, [], true)).changed).toBe(1);
    expect(onDisk(idFor('quentin'))).toBe(false);
  });

  it('who wrote what another program put there is unknown', async () => {
    await write(person('alice'), { n: 1 });
    const other = new DatabaseSync(file());
    other.prepare("UPDATE widget_data SET json = '{\"n\":7}', updated_at = '2026-12-02T00:00:00.000Z', by_id = NULL").run();
    other.close();
    await write(person('alice'), { n: 2 });
    expect(await earlier()).toMatchObject([{ writer: { kind: 'unknown', by: null } }]);
    expect(await kept()).toEqual([{ n: 7 }]);
  });
});
