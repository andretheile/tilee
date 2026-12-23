// The store's walks over every account's file: the pass that takes what is no longer kept and names the
// accounts that show notes to others (DataStore.sweep), and a deleted person's name going from every file
// (forgetWriter). What each does in one file is in earlier-data, proposed-data and entry-shares.test.ts.

import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeEach, expect, it } from 'vitest';
import { EARLIER_CONTENTS_DAYS } from '../src/shared/types.ts';
import { DataStore } from '../src/store.ts';
import { idFor, removeTempDirs, tempDir } from './helpers.ts';

const PEOPLE = ['ann', 'ben', 'cleo', 'dora'];

let dir: string;
let store: DataStore;
let now: number;

const open = () => new DataStore(dir, { now: () => now });
const write = (user: string, by: string, n: number) =>
  store.write(idFor(user), 'list', JSON.stringify({ n }), { by, writer: { kind: 'person', person: by, run: null, dataVersion: 1 } });
/** How many earlier contents the account's file holds, also past their days. */
const kept = (user: string) => {
  const db = new DatabaseSync(store.pathFor(idFor(user)), { readOnly: true });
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
    await write(user, idFor('quentin'), 1);
    await write(user, idFor(user), 2);
  }
  for (const user of ['ann', 'cleo']) await store.setShownCopies(idFor(user), [{ entry: 'f-train001', sha: 'a'.repeat(64), set: null, page: 'p-lindau01', words: '{}' }], [`f-train001 ${'a'.repeat(64)}`]);
  await store.close();
  store = open();
});
afterEach(() => store.close());
afterAll(removeTempDirs);

it('one pass takes what is past its days from every file, and names the accounts that show notes', async () => {
  const { gone, showing } = await store.sweep();
  expect([gone, showing.sort()]).toEqual([0, [idFor('ann'), idFor('cleo')].sort()]);
  now += EARLIER_CONTENTS_DAYS * 24 * 60 * 60_000;
  expect(PEOPLE.map(kept)).toEqual([1, 1, 1, 1]);
  expect((await store.sweep()).gone).toBe(4);
  expect(PEOPLE.map(kept)).toEqual([0, 0, 0, 0]);
});

it('a store that is closed meanwhile ends the pass, and not the walk of a deletion, which must be a whole one', async () => {
  now += EARLIER_CONTENTS_DAYS * 24 * 60 * 60_000;
  const pass = store.sweep();
  await store.close();
  expect((await pass).gone).toBeLessThan(PEOPLE.length);
  store = open();
  const forgetting = store.forgetWriter({ id: idFor('quentin'), handle: 'quentin' }, [], true);
  await store.close();
  expect((await forgetting).changed).toBe(PEOPLE.length);
});
