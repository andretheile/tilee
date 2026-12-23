// The data store keeps a bounded number of accounts' files open: touching more accounts than the
// bound closes the files used longest ago, what it kept of them in memory is counted again at their
// next open without reading the contents, and a file in a transaction (a write whose right is checked
// meanwhile) is never closed.

import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Database } from '../src/sqlite-db.ts';
import { DataStore } from '../src/store.ts';
import { removeTempDirs, tempDir } from './helpers.ts';

afterAll(removeTempDirs);

const BOUND = 8;
const account = (i: number) => `person${String(i).padStart(3, '0')}`;
/** The descriptors this process holds now. */
const descriptors = () => fs.readdirSync('/dev/fd').length;

describe('open files', () => {
  let dataDir: string;
  let store: DataStore;

  beforeEach(async () => {
    dataDir = await tempDir('open-files-');
    store = new DataStore(dataDir, { openFiles: BOUND });
  });
  afterEach(() => store.close());

  it('keeps no more files open than its bound, however many accounts are touched', () => {
    const before = descriptors();
    for (let i = 0; i < 5 * BOUND; i++) store.set(account(i), 'notes', JSON.stringify({ i }));
    expect(store.openFiles).toBe(BOUND);
    // Three descriptors a file at most (the file, its log, its shared memory), and a few to spare.
    expect(descriptors() - before).toBeLessThanOrEqual(BOUND * 3 + 2);
    store.close();
    expect(store.openFiles).toBe(0);
    expect(descriptors()).toBeLessThanOrEqual(before + 2);
  });

  it('reads and counts a closed file again as at its first open', () => {
    store.set(account(0), 'notes', JSON.stringify({ text: 'x'.repeat(1000) }));
    store.set(account(0), 'list', JSON.stringify([1, 2, 3]));
    store.keepAnswer(account(0), 'notes', 'latest', '[7]', 'hash', JSON.stringify({ rows: [] }), '2026-12-14T10:00:00Z');
    const used = store.usage(account(0));
    const answers = store.answerUsage(account(0));
    // The first account's file is the one used longest ago, and closed.
    for (let i = 1; i <= BOUND; i++) store.get(account(i), 'notes');
    expect(store.openFiles).toBe(BOUND);
    expect(store.usage(account(0))).toEqual(used);
    expect(store.answerUsage(account(0))).toEqual(answers);
    expect(JSON.parse(store.get(account(0), 'list')!.json)).toEqual([1, 2, 3]);
  });

  it('counts a file it opens without reading the contents in it', () => {
    store.set(account(0), 'notes', JSON.stringify({ text: 'x'.repeat(1000) }));
    store.close();
    const asked = vi.spyOn(Database.prototype, 'prepare');
    try {
      store = new DataStore(dataDir, { openFiles: BOUND });
      expect(store.usage(account(0)).used).toBeGreaterThan(1000);
      const reads = [...new Set(asked.mock.calls.map(([sql]) => sql))].filter((sql) => /FROM (widget_data|query_answers)/.test(sql));
      expect(reads.length).toBeGreaterThan(0);
      const file = new DatabaseSync(store.pathFor(account(0)));
      // From an index that holds all the statement asks for, never from the rows.
      for (const sql of reads) expect(file.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(), sql).toEqual([expect.objectContaining({ detail: expect.stringContaining('USING COVERING INDEX') })]);
      file.close();
    } finally {
      asked.mockRestore();
    }
  });

  it('closes the file used longest ago, not the one opened longest ago', () => {
    for (let i = 0; i < BOUND; i++) store.set(account(i), 'notes', '1');
    // The first one is used again, so the second is the one used longest ago.
    store.get(account(0), 'notes');
    store.set(account(BOUND), 'notes', '1');
    expect(store.isOpen(account(0))).toBe(true);
    expect(store.isOpen(account(1))).toBe(false);
    expect(store.isOpen(account(BOUND))).toBe(true);
    expect(store.openFiles).toBe(BOUND);
  });

  it('never closes a file in a transaction, even when the right checked in it opens more files than the bound', () => {
    store.set(account(0), 'notes', '"before"');
    const result = store.write(account(0), 'notes', '"after"', {
      allowed: () => {
        for (let i = 1; i <= 3 * BOUND; i++) store.get(account(i), 'notes');
        return true;
      },
    });
    expect(result.ok).toBe(true);
    expect(store.get(account(0), 'notes')!.json).toBe('"after"');
    expect(store.openFiles).toBeLessThanOrEqual(BOUND);
    expect(store.usage(account(0)).used).toBe(store.exportUserData(account(0)).widgets.reduce((sum, w) => sum + Buffer.byteLength(w.json) + 100, 0));
  });
});
