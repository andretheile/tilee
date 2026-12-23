// An account's write-ahead log gives its space back: it stays small however much is written, and a
// file the store closes leaves an empty log; a deleted account's file goes with its log.

import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DataStore } from '../src/store.ts';
import { idFor, removeTempDirs, tempDir } from './helpers.ts';

afterAll(removeTempDirs);

const logBytes = (store: DataStore, user: string) => {
  try {
    return fs.statSync(`${store.pathFor(idFor(user))}-wal`).size;
  } catch {
    return 0;
  }
};

describe('the write-ahead log', () => {
  let store: DataStore;

  beforeEach(async () => {
    store = new DataStore(await tempDir('log-'), { openFiles: 2 });
  });
  afterEach(() => store.close());

  it('stays small however much is written', async () => {
    let largest = 0;
    for (let i = 0; i < 3000; i++) {
      await store.write(idFor('alice'), `w${i % 5}`, JSON.stringify({ seen: i, text: 'x'.repeat(300) }));
      largest = Math.max(largest, logBytes(store, 'alice'));
    }
    // About 100 pages of 4 KB before it is written back, never SQLite's 4 MB.
    expect(largest).toBeLessThan(600 * 1024);
    expect(logBytes(store, 'alice')).toBeLessThan(600 * 1024);
  });

  it('is emptied when the store closes a file to open others, also while another connection has it open, and the rows stay', async () => {
    for (let i = 0; i < 50; i++) await store.write(idFor('alice'), 'notes', JSON.stringify({ i }));
    expect(logBytes(store, 'alice')).toBeGreaterThan(0);
    // Another process's connection (the admin CLI's), idle: the store's close is not the last one.
    const other = new DatabaseSync(store.pathFor(idFor('alice')));
    try {
      other.prepare('SELECT COUNT(*) FROM widget_data').get();
      await store.get(idFor('bob'), 'notes');
      await store.get(idFor('carol'), 'notes');
      expect(store.isOpen(idFor('alice'))).toBe(false);
      expect(logBytes(store, 'alice')).toBe(0);
    } finally {
      other.close();
    }
    expect(JSON.parse((await store.get(idFor('alice'), 'notes'))!.json)).toEqual({ i: 49 });
  });

  it("leaves nothing of a deleted account's file, its log included", async () => {
    for (let i = 0; i < 50; i++) await store.write(idFor('alice'), 'notes', JSON.stringify({ i }));
    await store.forgetAccount(idFor('alice'));
    for (const suffix of ['', '-wal', '-shm']) expect(fs.existsSync(`${store.pathFor(idFor('alice'))}${suffix}`)).toBe(false);
  });
});
