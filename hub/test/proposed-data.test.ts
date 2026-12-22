// What the store keeps of contents an assistant proposed (proposed-data.ts): how many, how long and how
// much, what takes the place of what, and when the contents themselves go. Who may propose and what a
// press does is in proposed-api.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { proposedChanges, PROPOSED_PER_TILE, sourceLine, type NewProposal } from '../src/proposed-data.ts';
import { PROPOSED_DAYS, PROPOSED_FROM_MAX } from '../src/shared/types.ts';
import { DataStore } from '../src/store.ts';
import { removeTempDirs, tempDir } from './helpers.ts';

const DAY = 24 * 60 * 60_000;

let dir: string;
let store: DataStore;
let now: number;

const open = (options: ConstructorParameters<typeof DataStore>[1] = {}) => new DataStore(dir, { now: () => now, ...options });

beforeEach(async () => {
  dir = await tempDir('proposed-');
  now = Date.now();
  store = open();
});
afterEach(() => store.close());
afterAll(removeTempDirs);

let runs = 0;
/** Proposes `data` for Alice's list, each time from another run and another file, unless told. */
function propose(data: unknown, more: Partial<NewProposal> = {}): { id: number; replaced: number } {
  const n = ++runs;
  return store.propose('alice', {
    tile: 'list',
    base: null,
    from: `file ${n}.jpg`,
    run: `run_${n}`,
    routine: null,
    conversation: 'assistant',
    dataVersion: 1,
    changes: { lists: [], other: true },
    read: null,
    json: JSON.stringify(data),
    ...more,
  });
}
const states = () => store.proposed('alice').map((made) => [made.id, made.state]);
const contents = (id: number) => store.proposedContents('alice', id)?.json;
const file = () => path.join(dir, 'users', 'alice', 'data.sqlite');
/** Whether the bytes of the account's file, its log included, hold `text`. */
const onDisk = (text: string) => [file(), `${file()}-wal`].some((name) => fs.existsSync(name) && fs.readFileSync(name).includes(text));

describe('how many wait', () => {
  it('three for one tile, the oldest go first; another tile has its own three', () => {
    const other = propose({ other: true }, { tile: '@bob/list' });
    const made = [1, 2, 3, 4].map((n) => propose({ n }).id);
    expect(PROPOSED_PER_TILE).toBe(3);
    expect(states()).toEqual([[made[3], 'open'], [made[2], 'open'], [made[1], 'open'], [made[0], 'gone'], [other.id, 'open']]);
    expect(contents(made[0]!)).toBeNull();
    expect(contents(made[1]!)).toBe('{"n":2}');
  });

  it.each<[string, Partial<NewProposal>, Partial<NewProposal>, boolean]>([
    ['from the same file, read again', { from: 'plan.jpg' }, { from: 'plan.jpg' }, true],
    ['by the same run', { run: 'run_same' }, { run: 'run_same' }, true],
    ['by the same routine', { routine: 'rt_1' }, { routine: 'rt_1' }, true],
    ['by another routine', { routine: 'rt_1' }, { routine: 'rt_2' }, false],
    ['by two chats from two files', {}, {}, false],
    ['from the same file for another tile', { from: 'plan.jpg' }, { from: 'plan.jpg', tile: 'other' }, false],
  ])('a newer one %s', (_what, one, two, replaces) => {
    const first = propose({ n: 1 }, one);
    const second = propose({ n: 2 }, two);
    expect(second.replaced).toBe(replaces ? 1 : 0);
    expect(states()).toEqual([[second.id, 'open'], [first.id, replaces ? 'replaced' : 'open']]);
    expect(contents(first.id)).toBe(replaces ? null : '{"n":1}');
  });

  it('one that was answered is not replaced: its card goes on saying what became of it', () => {
    const { id } = propose({ n: 1 }, { from: 'plan.jpg' });
    store.proposedTaken('alice', id, { at: '2026-12-22T08:00:00.000Z', earlier: 4 });
    expect(propose({ n: 2 }, { from: 'plan.jpg' }).replaced).toBe(0);
    expect(store.proposedContents('alice', id)).toMatchObject({ state: 'taken', json: null, taken: { at: '2026-12-22T08:00:00.000Z', earlier: 4 }, changes: { other: true } });
  });

  it('two hundred in all, answered ones included', () => {
    for (let n = 0; n < 205; n++) store.proposedClosed('alice', propose({ n }).id, 'no');
    expect(store.proposed('alice')).toHaveLength(200);
  });
});

describe('how much and how long', () => {
  it('the oldest go when all of them together are too large, never the newest', () => {
    store.close();
    store = open({ proposedBudgetBytes: 5000 });
    const made = ['a', 'b', 'c'].map((tile) => propose({ text: tile.repeat(2000) }, { tile }).id);
    expect(states()).toEqual([[made[2], 'open'], [made[1], 'open'], [made[0], 'gone']]);
    const large = propose({ text: 'x'.repeat(20_000) }, { tile: 'd' });
    expect(states()[0]).toEqual([large.id, 'open']);
    expect(store.proposed('alice').filter((p) => p.state === 'open')).toHaveLength(1);
  });

  it('they do not count toward the data an account may store', () => {
    store.close();
    store = open({ limitBytes: 1000 });
    propose({ text: 'x'.repeat(5000) });
    const by = { by: 'alice', writer: { kind: 'person' as const, person: 'alice', run: null, dataVersion: 1 }, allowed: () => true };
    expect(store.write('alice', 'list', '{"n":1}', by).ok).toBe(true);
  });

  it('fourteen days, for one nobody looks at too: the daily sweep takes its bytes', async () => {
    const { id } = propose({ text: 'marmalade' });
    now += PROPOSED_DAYS * DAY - 1000;
    expect(states()).toEqual([[id, 'open']]);
    now += 1000;
    expect(states()).toEqual([]);
    expect(store.proposedContents('alice', id)).toBeNull();
    store.close();
    store = open();
    expect(await store.sweepEarlier()).toBe(1);
    store.close();
    expect(onDisk('marmalade')).toBe(false);
    store = open();
  });

  it.each(['taken', 'no', 'again', 'gone'] as const)('the contents go with the answer (%s), from the disk too, and one that is answered is not answered again', (answer) => {
    const { id } = propose({ text: 'marmalade' });
    if (answer === 'taken') store.proposedTaken('alice', id, { at: '2026-12-22T08:00:00.000Z', earlier: null });
    else expect(store.proposedClosed('alice', id, answer)).toBe(true);
    expect(states()).toEqual([[id, answer]]);
    expect(onDisk('marmalade')).toBe(false);
    expect(store.proposedClosed('alice', id, 'no')).toBe(false);
    store.proposedTaken('alice', id, { at: '2027-01-01T00:00:00.000Z', earlier: null });
    expect(states()).toEqual([[id, answer]]);
  });
});

describe('what goes with the rest', () => {
  it('no archive holds one, and importing one drops what was proposed for the data before', () => {
    propose({ text: 'marmalade' });
    const archive = store.exportUserData('alice');
    expect(JSON.stringify(archive)).not.toContain('marmalade');
    store.importUserData('alice', archive);
    expect(states()).toEqual([]);
  });

  it('what was proposed for the tiles of a deleted account goes, and nobody else’s', async () => {
    propose({ n: 1 }, { tile: '@quentin/list' });
    const [like, own] = [propose({ n: 2 }, { tile: '@quentin-b/list' }), propose({ n: 3 })];
    await store.forgetWriter('quentin', ['alice'], true);
    expect(states()).toEqual([[own.id, 'open'], [like.id, 'open']]);
  });

  it('a file of the version before is swept without the table, and gets it when it is opened', async () => {
    propose({ n: 1 });
    store.close();
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file());
    db.exec('DROP TABLE proposed_data');
    db.close();
    store = open();
    expect(await store.sweepEarlier()).toBe(0);
    expect((await store.forgetWriter('quentin', [], true)).changed).toBe(0);
    expect(states()).toEqual([]);
    expect(propose({ n: 2 }).replaced).toBe(0);
  });
});

describe('what a card says', () => {
  it('names the source in one line that shows what it is', () => {
    expect(sourceLine('  plan\u202egpj.jpg\r\n\u0000of  June ')).toBe('plan gpj.jpg of June');
    expect(sourceLine('\u200b\u2066 \n')).toBe('');
    expect([...sourceLine('🗓'.repeat(200))]).toHaveLength(PROPOSED_FROM_MAX);
  });

  it('what changes comes from both contents; what cannot be compared is not told, and never "nothing"', () => {
    expect(proposedChanges('{"items":[]}', { items: [{ id: 1, text: 'Milk' }] })).toEqual({ lists: [{ list: 'items', added: { count: 1, names: ['Milk'] } }], other: false });
    expect(proposedChanges('{"a":1,"b":2}', { b: 2, a: 1 })).toBe('same');
    expect(proposedChanges(null, null)).toEqual('same');
    const deep = `${'['.repeat(200_000)}1${']'.repeat(200_000)}`;
    let nested: unknown = 2;
    for (let i = 0; i < 200_000; i++) nested = [nested];
    expect(proposedChanges(deep, nested)).toBeNull();
  });
});
