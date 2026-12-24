// Scrubbing a deleted handle out of a data file that is too large to be written anew. What the scrub of a
// small one does is in account-delete-leftovers.test.ts, and how the store does it in crates/storage.

import fs from 'node:fs';
import { afterAll, afterEach, expect, it } from 'vitest';
import { dataFile, rowsIn } from './data-files.ts';
import { idFor, removeTempDirs, waitFor } from './helpers.ts';
import { createMailWorld, PASSWORD, type MailWorld } from './mail-world.ts';

const TIMES = { logoutMs: 300, syncMs: 50, keepMs: 0, removeWaitMs: 60_000, inventoryWaitMs: 0, checkpointMs: 50 };
const MB = 1024 * 1024;
const worlds: MailWorld[] = [];

afterEach(async () => {
  for (const w of worlds.splice(0)) await w.close();
});
afterAll(removeTempDirs);

it('a file over the bound is not written anew: its log is emptied, the deleted name is in none of its bytes, and the log says so', async () => {
  const w = await createMailWorld({ config: { registration: 'invite' }, hub: { deletionTimes: { ...TIMES, checkpointMs: 50 } } });
  worlds.push(w);
  const server = w.hub.context.server!;
  await w.person('quintessa', 'quintessa@example.org');
  await w.person('rosa', 'rosa@example.org');
  // About 12 MB of Rosa's data, and every third tile written over with less by Quintessa.
  const { store } = w.hub.context;
  const value = JSON.stringify({ s: 'x'.repeat(200 * 1024) });
  for (let i = 0; i < 60; i++) expect((await store.write(idFor('rosa'), `w${i}`, value, { by: idFor('rosa') })).ok).toBe(true);
  for (let i = 0; i < 60; i += 3) expect((await store.write(idFor('rosa'), `w${i}`, '{"short":1}', { by: idFor('quintessa') })).ok).toBe(true);
  const file = dataFile(w.dataDir, idFor('rosa'));
  expect(fs.statSync(file).size).toBeGreaterThan(8 * MB);
  w.session('quintessa');
  expect((await w.api('DELETE', '/api/me', { as: 'quintessa', body: { password: PASSWORD, handle: 'quintessa' } })).status).toBe(202);
  await server.deletions.settled();
  await waitFor(() => (w.log.some((line) => line.startsWith('account.scrub-large @rosa: ')) ? true : undefined), 10_000);
  expect(w.log.find((line) => line.startsWith('account.scrub-large @rosa: '))).toMatch(
    /^account\.scrub-large @rosa: users\/\d{15}\/data\.sqlite is \d+\.\d MB, too large to be written anew; its log is emptied/,
  );
  // Not written anew: the space its shorter rows freed is still free (a VACUUM leaves none).
  expect(rowsIn<{ freelist_count: number }>(w.dataDir, idFor('rosa'), 'PRAGMA freelist_count')[0]!.freelist_count).toBeGreaterThan(0);
  // Every connection overwrote what it freed: the name is in none of the bytes.
  await waitFor(() => (fs.statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0) === 0 ? true : undefined, 10_000);
  for (const name of [file, `${file}-wal`, `${file}-shm`]) {
    if (!fs.existsSync(name)) continue;
    const bytes = fs.readFileSync(name).toString('latin1');
    for (const text of ['quintessa', idFor('quintessa')]) expect(bytes.includes(text), `${text} in ${name}`).toBe(false);
  }
}, 60_000);
