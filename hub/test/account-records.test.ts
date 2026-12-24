// An account's records, as the hub has them in its memory (account-records.ts). What the file promises is
// tested beside it (crates/storage/tests/records.rs).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AccountFiles } from '../src/account-files.ts';
import { AccountRecords, type Kind } from '../src/account-records.ts';
import { registerAccountCheck } from '../src/account-stands.ts';
import { idFor } from './helpers.ts';

interface Plant {
  name: string;
  water: string | null;
}
const PLANT: Kind<Plant> = { name: 'plant', id: (plant) => plant.name, due: (plant) => plant.water };
const POT: Kind<{ size: number }> = { name: 'pot', id: (pot) => String(pot.size) };
const [EARLY, LATE] = ['2026-12-24T08:00:00.000Z', '2026-12-24T20:00:00.000Z'];

let dataDir: string;
let open: AccountFiles[] = [];
const logged: string[] = [];

/** The records as a process of its own has them. */
function process(): AccountRecords {
  const files = new AccountFiles(dataDir);
  open.push(files);
  return new AccountRecords(files, (line) => logged.push(line));
}

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tilee-records-'));
  logged.length = 0;
});

afterEach(async () => {
  await Promise.all(open.map((files) => files.close()));
  open = [];
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('what an account has', () => {
  it('is in memory at once, and in the file when it is said to be', async () => {
    const own = await process().of(idFor('anna'));
    own.put(PLANT, { name: 'fern', water: EARLY });
    own.put(PLANT, { name: 'cactus', water: null });
    own.put(POT, { size: 12 });
    own.put(PLANT, { name: 'fern', water: LATE });
    expect(own.all(PLANT)).toEqual([{ name: 'fern', water: LATE }, { name: 'cactus', water: null }]);
    await own.saved();

    const read = await process().of(idFor('anna'));
    expect(read.all(PLANT)).toEqual(own.all(PLANT));
    expect(read.get(POT, '12')).toEqual({ size: 12 });
    expect(read.delete(PLANT, 'fern')).toBe(true);
    expect(read.delete(PLANT, 'fern')).toBe(false);
    read.put(PLANT, { name: 'fern', water: null });
    await read.saved();
    // One that went and came back is the newest.
    expect((await process().of(idFor('anna'))).all(PLANT).map((plant) => plant.name)).toEqual(['cactus', 'fern']);
  });

  it('is the same for all who ask at once', async () => {
    const records = process();
    const [one, other] = await Promise.all([records.of(idFor('anna')), records.of(idFor('anna'))]);
    expect(one).toBe(other);
    const third = records.of(idFor('anna'));
    one.put(POT, { size: 1 });
    expect((await third).all(POT)).toEqual([{ size: 1 }]);
    await one.saved();
    expect((await process().of(idFor('anna'))).all(POT)).toEqual([{ size: 1 }]);
    expect((await records.of(idFor('berta'))).all(POT)).toEqual([]);
  });

  it('is found by when it is due, among all accounts', async () => {
    const records = process();
    const [anna, berta] = await Promise.all([records.of(idFor('anna')), records.of(idFor('berta'))]);
    anna.put(PLANT, { name: 'fern', water: LATE });
    berta.put(PLANT, { name: 'fern', water: EARLY });
    berta.put(PLANT, { name: 'cactus', water: null });
    await Promise.all([anna.saved(), berta.saved()]);
    expect(await records.due(PLANT, Date.parse(EARLY))).toEqual([{ account: idFor('berta'), id: 'fern', at: EARLY }]);
    expect((await process().due(PLANT, Date.parse(LATE))).map((due) => due.account)).toEqual([idFor('berta'), idFor('anna')]);
    expect(await records.due(POT, Date.parse(LATE))).toEqual([]);
  });

  it('is nothing for an account that is deleted', async () => {
    const records = process();
    const own = await records.of(idFor('anna'));
    own.put(POT, { size: 1 });
    await own.saved();
    const gone = registerAccountCheck(dataDir, () => false);
    records.forget(idFor('anna'));
    const after = await records.of(idFor('anna'));
    expect(after.all(POT)).toEqual([]);
    after.put(POT, { size: 2 });
    await after.saved();
    gone();
    expect((await process().of(idFor('anna'))).all(POT)).toEqual([{ size: 1 }]);
  });
});

describe('when another process writes', () => {
  it('whoever asks next sees it', async () => {
    const [one, other] = [process(), process()];
    const own = await one.of(idFor('anna'));
    const theirs = await other.of(idFor('anna'));
    theirs.put(POT, { size: 5 });
    await theirs.saved();
    expect(own.all(POT)).toEqual([]);
    await one.of(idFor('anna'));
    expect(own.all(POT)).toEqual([{ size: 5 }]);
  });

  it('a change made without knowing of that is taken back, and said to have failed', async () => {
    const [one, other] = [process(), process()];
    const own = await one.of(idFor('anna'));
    const theirs = await other.of(idFor('anna'));
    theirs.put(POT, { size: 5 });
    await theirs.saved();
    own.put(POT, { size: 1 });
    const first = own.saved();
    own.put(POT, { size: 2 });
    await expect(own.saved()).rejects.toThrow('changed by another process');
    await expect(first).rejects.toThrow('changed by another process');
    await one.of(idFor('anna'));
    expect(own.all(POT)).toEqual([{ size: 5 }]);
    own.put(POT, { size: 6 });
    await own.saved();
    expect((await other.of(idFor('anna'))).all(POT)).toEqual([{ size: 5 }, { size: 6 }]);
    expect(logged).toEqual(Array(2).fill(expect.stringContaining(`records of @${idFor('anna')}: a change was not kept`)));
  });
});
