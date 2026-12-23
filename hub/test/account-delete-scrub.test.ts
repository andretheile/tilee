// Scrubbing a deleted handle out of a data file: the scrub never writes a large file anew, and a write
// waits little while it writes a small one.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Worker } from 'node:worker_threads';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { DataStore } from '../src/store.ts';
import { SCRUB_VACUUM_MAX_BYTES, scrubFile } from '../src/sqlite-scrub.ts';
import { idFor, removeTempDirs, tempDir, waitFor } from './helpers.ts';
import { createMailWorld, PASSWORD, type MailWorld } from './mail-world.ts';

const TIMES = { logoutMs: 300, syncMs: 50, keepMs: 0, removeWaitMs: 60_000, inventoryWaitMs: 0, checkpointMs: 50 };
const worlds: MailWorld[] = [];

afterEach(async () => {
  for (const w of worlds.splice(0)) await w.close();
});
afterAll(removeTempDirs);

describe('the scrub writes only a small file anew, and a write meanwhile waits little', () => {
  /**
   * rosa's data file filled to about `bytes`, its log written back into it, and every third row written
   * over shorter by `writer`, so that space is freed.
   */
  const filled = async (store: DataStore, dir: string, bytes: number, writer: string) => {
    const value = JSON.stringify({ s: 'x'.repeat(200 * 1024) });
    const file = path.join(dir, 'users', idFor('rosa'), 'data.sqlite');
    const checkpoint = () => {
      const db = new DatabaseSync(file);
      try {
        db.exec('PRAGMA busy_timeout = 2000');
        db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
      } finally {
        db.close();
      }
    };
    let i = 0;
    for (;;) {
      for (let k = 0; k < 4; k++, i++) expect((await store.write(idFor('rosa'), `w${i}`, value, { by: idFor('rosa') })).ok).toBe(true);
      checkpoint();
      if (fs.statSync(file).size >= bytes) break;
    }
    for (let j = 0; j < i; j += 3) expect((await store.write(idFor('rosa'), `w${j}`, '{"short":1}', { by: idFor(writer) })).ok).toBe(true);
    checkpoint();
    return { file, size: () => fs.statSync(file).size };
  };

  it(`a write during the scrub of a file at the bound (${SCRUB_VACUUM_MAX_BYTES / 1024 / 1024} MB) waits less than 250 ms`, async () => {
    const dir = await tempDir('third-scrub-bound-');
    // No earlier contents: their copies would make the file larger than the size this test is about.
    const store = new DataStore(dir, { limitBytes: 500 * 1024 * 1024, earlierBudgetBytes: 0 });
    try {
      const running = new Set<Worker>();
      const waits: number[] = [];
      let overlapped = 0;
      for (let attempt = 0; attempt < 10; attempt++) {
        // Filled anew each time: a scrub that ran shrank it.
        const { file, size } = await filled(store, dir, SCRUB_VACUUM_MAX_BYTES - 1024 * 1024, 'rosa');
        expect(size()).toBeLessThanOrEqual(SCRUB_VACUUM_MAX_BYTES);
        let answeredAt = 0;
        const scrub = scrubFile(file, running).then((answer) => {
          answeredAt = performance.now();
          return answer;
        });
        // The thread starts and opens the file; the write comes at a different moment each time.
        await new Promise((resolve) => setTimeout(resolve, 4 + attempt * 4));
        const at = performance.now();
        expect((await store.write(idFor('rosa'), 'todo', `{"n":${attempt}}`, { by: idFor('rosa') })).ok).toBe(true);
        waits.push(performance.now() - at);
        const answer = await scrub;
        if (answer === 'done' && answeredAt > at) overlapped++;
      }
      expect(overlapped).toBeGreaterThan(0);
      expect(Math.max(...waits)).toBeLessThan(250);
    } finally {
      await store.close();
    }
  }, 120_000);

  it('a file over the bound is not written anew: its log is emptied, the deleted name is in none of its bytes, and the log says so', async () => {
    const w = await createMailWorld({ config: { registration: 'invite' }, hub: { deletionTimes: { ...TIMES, checkpointMs: 50 } } });
    worlds.push(w);
    const server = w.hub.context.server!;
    await w.person('quintessa', 'quintessa@example.org');
    await w.person('rosa', 'rosa@example.org');
    const { file, size } = await filled(w.hub.context.store, w.dataDir, SCRUB_VACUUM_MAX_BYTES * 1.5, 'quintessa');
    expect(size()).toBeGreaterThan(SCRUB_VACUUM_MAX_BYTES);
    w.session('quintessa');
    expect((await w.api('DELETE', '/api/me', { as: 'quintessa', body: { password: PASSWORD, handle: 'quintessa' } })).status).toBe(202);
    await server.deletions.settled();
    await waitFor(() => (w.log.some((line) => line.startsWith('account.scrub-large @rosa: ')) ? true : undefined), 10_000);
    expect(w.log.find((line) => line.startsWith('account.scrub-large @rosa: '))).toMatch(
      /^account\.scrub-large @rosa: users\/\d{15}\/data\.sqlite is \d+\.\d MB, more than 8\.0 MB, and is not written anew; its log is emptied/,
    );
    // Not written anew: the space its shorter rows freed is still free (a VACUUM leaves none).
    const reader = new DatabaseSync(file, { readOnly: true });
    try {
      expect((reader.prepare('PRAGMA freelist_count').get() as { freelist_count: number }).freelist_count).toBeGreaterThan(0);
    } finally {
      reader.close();
    }
    // Every connection overwrote what it freed: the name is in none of the bytes.
    await waitFor(() => (fs.statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0) === 0 ? true : undefined, 10_000);
    for (const name of [file, `${file}-wal`, `${file}-shm`]) {
      if (fs.existsSync(name)) expect(fs.readFileSync(name).toString('latin1').includes('quintessa'), name).toBe(false);
    }
  }, 60_000);
});
