// The store's walks over every account's file: the pass that takes what is no longer kept and names the
// accounts that show notes to others (DataStore.sweep), and a deleted person's name going from every file
// (forgetWriter). What each does in one file is in earlier-data, proposed-data and entry-shares.test.ts.

import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeEach, expect, it } from 'vitest';
import { EARLIER_CONTENTS_DAYS } from '../src/shared/types.ts';
import { DataStore } from '../src/store.ts';
import { removeTempDirs, tempDir } from './helpers.ts';

const PEOPLE = ['ann', 'ben', 'cleo', 'dora'];

let dir: string;
let store: DataStore;
let now: number;

const open = () => new DataStore(dir, { now: () => now });
const write = (user: string, by: string, n: number) =>
  store.write(user, 'list', JSON.stringify({ n }), { by, writer: { kind: 'person', person: by, run: null, dataVersion: 1 }, allowed: () => true });
/** How many earlier contents the account's file holds, also past their days. */
const kept = (user: string) => {
  const db = new DatabaseSync(store.pathFor(user), { readOnly: true });
  try {
    return (db.prepare('SELECT COUNT(*) AS n FROM earlier_data').get() as { n: number }).n;
  } finally {
    db.close();
  }
};

beforeEach(async () => {
  dir = await tempDir('sweep-');
  now = Date.now();
  store = open();
  // Everybody has one earlier contents; Ann and Cleo show a note to somebody. No file stays open.
  for (const user of PEOPLE) {
    write(user, 'quentin', 1);
    write(user, user, 2);
  }
  for (const user of ['ann', 'cleo']) store.setShownCopies(user, [{ entry: 'f-train001', sha: 'a'.repeat(64), set: null, page: 'p-lindau01', words: '{}' }], [`f-train001 ${'a'.repeat(64)}`]);
  store.close();
  store = open();
});
afterEach(() => store.close());
afterAll(removeTempDirs);

it('one pass takes what is past its days from every file, and names the accounts that show notes', async () => {
  const showing: string[] = [];
  expect(await store.sweep((user) => showing.push(user))).toBe(0);
  expect(showing.sort()).toEqual(['ann', 'cleo']);
  now += EARLIER_CONTENTS_DAYS * 24 * 60 * 60_000;
  expect(PEOPLE.map(kept)).toEqual([1, 1, 1, 1]);
  expect(await store.sweep()).toBe(4);
  expect(PEOPLE.map(kept)).toEqual([0, 0, 0, 0]);
});

it('an account whose copies cannot be looked after keeps no other from its turn, and the error is heard of', async () => {
  now += EARLIER_CONTENTS_DAYS * 24 * 60 * 60_000;
  const showing: string[] = [];
  const pass = store.sweep((user) => {
    showing.push(user);
    throw new Error(`${user} is ill`);
  });
  await expect(pass).rejects.toThrow('is ill');
  expect(showing.sort()).toEqual(['ann', 'cleo']);
  expect(PEOPLE.map(kept)).toEqual([0, 0, 0, 0]);
});

it('a store that is closed meanwhile ends the pass, and not the walk of a deletion, which must be a whole one', async () => {
  const told: string[] = [];
  await store.sweep((user) => {
    told.push(user);
    store.close();
  });
  expect(told).toHaveLength(1);
  store = open();
  const forgetting = store.forgetWriter('quentin', [], true);
  store.close();
  expect((await forgetting).changed).toBe(PEOPLE.length);
});
