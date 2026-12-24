// The administrator's takedowns after a restore: a database put back from a backup older than a
// takedown brings back what was taken down, and the hub's start takes it down again from the record
// outside the database ({DATA_DIR}/takedowns), as it deletes again the accounts deleted since
// (account-delete.test.ts). A takedown lifted since stays lifted.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import { noteTakedowns, readTakedowns, TAKEDOWNS_FILE, TAKEDOWNS_MAX_BYTES, TAKEDOWNS_REMEDY, type Takedown } from '../src/takedowns.ts';
import { idFor, removeTempDirs, tempDir } from './helpers.ts';
import { createWorld, type World } from './world.ts';

const worlds: World[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) await w.close();
});
afterAll(removeTempDirs);

const FILE = '/npm/chart.js@4.4.1/dist/chart.umd.min.js';

const admin = (w: World, ...args: string[]): { code: number; text: string } => {
  const lines: string[] = [];
  const code = runAdmin(args, w.hub.config, { out: (l) => lines.push(l), err: (l) => lines.push(l) });
  return { code, text: lines.join('\n') };
};

async function started(dataDir?: string): Promise<World> {
  const w = await createWorld({ routineTickMs: 0, ...(dataDir ? { dataDir } : {}) });
  worlds.push(w);
  return w;
}

/** The hub's database as it is now, as a backup holds it. */
async function backupOf(w: World): Promise<string> {
  const file = path.join(await tempDir('hub-takedown-backup-'), 'hub.sqlite');
  w.hub.context.server!.db.exec(`VACUUM INTO '${file}'`);
  return file;
}

/** Stops the hub, puts the backup's database alone in place (the record stays the current one), starts it again. */
async function restored(w: World, backup: string): Promise<World> {
  worlds.splice(worlds.indexOf(w), 1);
  await w.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(path.join(w.dataDir, `hub.sqlite${suffix}`), { force: true });
  fs.copyFileSync(backup, path.join(w.dataDir, 'hub.sqlite'));
  return started(w.dataDir);
}

async function restarted(w: World): Promise<World> {
  worlds.splice(worlds.indexOf(w), 1);
  await w.close();
  return started(w.dataDir);
}

interface Kind {
  name: string;
  take: string[];
  lift: string[];
  down(w: World): boolean;
}

const KINDS: Kind[] = [
  { name: 'account', take: ['suspend', 'alice'], lift: ['unsuspend', 'alice'], down: (w) => w.hub.context.server!.accounts.suspended(idFor('alice')) },
  {
    name: 'mirror',
    take: ['mirror', 'block', FILE],
    lift: ['mirror', 'unblock', FILE],
    down: (w) => Boolean(w.hub.context.server!.db.prepare("SELECT 1 FROM tile_library_files WHERE path = ? AND state = 'blocked'").get(FILE)),
  },
  { name: 'library', take: ['library', 'remove', 'st_todo'], lift: ['library', 'restore', 'st_todo'], down: (w) => w.hub.context.server!.library.starterHidden('todo') },
  { name: 'gallery', take: ['galleries', 'hide', 'product'], lift: ['galleries', 'show', 'product'], down: (w) => w.hub.context.server!.galleries.store.hidden('product', '') },
];

describe('a takedown since the backup', () => {
  it.each(KINDS)('$name: is taken down again at the start, once', async (kind) => {
    let w = await started();
    w.addUser('alice');
    const backup = await backupOf(w);
    const taken = admin(w, ...kind.take);
    expect(taken.code, taken.text).toBe(0);
    expect(kind.down(w)).toBe(true);
    w = await restored(w, backup);
    expect(kind.down(w)).toBe(true);
    expect(w.log.filter((line) => line.startsWith(`takedown.restored ${kind.name} `))).toHaveLength(1);
    // Idempotent: the next start finds it down and does nothing.
    w = await restarted(w);
    expect(kind.down(w)).toBe(true);
    expect(w.log.filter((line) => line.startsWith('takedown.'))).toEqual([]);
  });

  it.each(KINDS)('$name: lifted since, it stays lifted', async (kind) => {
    let w = await started();
    w.addUser('alice');
    const backup = await backupOf(w);
    expect(admin(w, ...kind.take).code).toBe(0);
    const lifted = admin(w, ...kind.lift);
    expect(lifted.code, lifted.text).toBe(0);
    expect([...readTakedowns(w.dataDir).entries.values()].map((t) => t.down)).toEqual([false]);
    w = await restored(w, backup);
    expect(kind.down(w)).toBe(false);
    expect(w.log.filter((line) => line.startsWith('takedown.'))).toEqual([]);
  });
});

describe('the record of takedowns', () => {
  it('a takedown lifted after the backup was taken stays as the database has it, and the log says how to lift it again', async () => {
    let w = await started();
    w.addUser('alice');
    expect(admin(w, 'suspend', 'alice').code).toBe(0);
    const backup = await backupOf(w);
    expect(admin(w, 'unsuspend', 'alice').code).toBe(0);
    w = await restored(w, backup);
    expect(w.hub.context.server!.accounts.suspended(idFor('alice'))).toBe(true);
    expect(w.log.find((line) => line.startsWith('takedown.lifted-but-down account @alice:'))).toContain('lift it again with unsuspend alice');
    // The record keeps the administrator's latest word.
    expect(readTakedowns(w.dataDir).entries.get(`account ${idFor('alice')}`)?.down).toBe(false);
  });

  it('notes at the start what the database has taken down and the record does not name', async () => {
    let w = await started();
    w.addUser('alice');
    // As before the record was kept: the database alone has it.
    w.hub.context.server!.accounts.setSuspended(idFor('alice'), true);
    expect(fs.existsSync(path.join(w.dataDir, TAKEDOWNS_FILE))).toBe(false);
    w = await restarted(w);
    expect(readTakedowns(w.dataDir).entries.get(`account ${idFor('alice')}`)).toMatchObject({ kind: 'account', subject: idFor('alice'), down: true });
    expect(fs.statSync(path.join(w.dataDir, TAKEDOWNS_FILE)).mode & 0o777).toBe(0o600);
  });

  it('skips a subject the restored database does not have, and an account made after the suspension; blocks a file the database does not have, with its bytes', async () => {
    let w = await started();
    w.addUser('bob');
    const made = w.hub.context.server!.accounts.user(idFor('bob'))!.createdAt;
    const sha = 'b'.repeat(64);
    const before = new Date(Date.parse(made) - 60_000).toISOString();
    const lines: Takedown[] = [
      { kind: 'account', subject: 'ghost', down: true, at: before },
      // Another account of the handle, suspended before this one was made.
      { kind: 'account', subject: 'bob', down: true, at: before },
      { kind: 'library', subject: 'le_AAAAAAAAAAAA', down: true, at: before },
      { kind: 'library', subject: 'st_nothing', down: true, at: before },
      { kind: 'mirror', subject: FILE, down: true, at: before, sha },
    ];
    fs.writeFileSync(path.join(w.dataDir, TAKEDOWNS_FILE), `${lines.map((l) => JSON.stringify(l)).join('\n')}\nnot json\n{"kind":"account","subject":"x"}\n`);
    w = await restarted(w);
    const server = w.hub.context.server!;
    expect(server.accounts.user(idFor('ghost'))).toBeNull();
    expect(server.accounts.suspended(idFor('bob'))).toBe(false);
    expect(server.db.prepare('SELECT state, sha256 FROM tile_library_files WHERE path = ?').get(FILE)).toEqual({ state: 'blocked', sha256: sha });
    expect(w.log.filter((line) => line.startsWith('takedown.'))).toEqual([
      'takedown.file-lines-skipped: 2 lines of takedowns did not read and are left out',
      `takedown.restored mirror ${FILE}: the administrator took it down on ${before.slice(0, 10)}, and the restored database had it back; it is taken down again`,
    ]);
    // The subjects that were skipped stay in the record, for a later restore that has them.
    expect([...readTakedowns(w.dataDir).entries.keys()].sort()).toEqual(['account bob', 'account ghost', `library le_AAAAAAAAAAAA`, 'library st_nothing', `mirror ${FILE}`]);
    expect(readTakedowns(w.dataDir).skipped).toBe(0);
  });

  it('a record that cannot be read stops no start, is said in the log and left as it is; a lifting is refused then, a takedown made', async () => {
    let w = await started();
    w.addUser('alice');
    expect(admin(w, 'suspend', 'alice').code).toBe(0);
    const file = path.join(w.dataDir, TAKEDOWNS_FILE);
    fs.rmSync(file);
    fs.mkdirSync(file);
    w = await restarted(w);
    const failed = w.log.filter((line) => line.startsWith('takedown.'));
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatch(/EISDIR/);
    expect(failed[0]!.startsWith(`takedown.file-failed: ${file} cannot be read (`)).toBe(true);
    expect(failed[0]!.endsWith(`); nothing is taken down again, and the file is left as it is. ${TAKEDOWNS_REMEDY}`)).toBe(true);
    expect(fs.statSync(file).isDirectory()).toBe(true);
    const refused = admin(w, 'unsuspend', 'alice');
    expect(refused.code).toBe(1);
    expect(refused.text).toContain(`could not note it in ${file} (`);
    expect(refused.text).toContain(`so nothing was lifted. ${TAKEDOWNS_REMEDY} Then lift it again.`);
    expect(w.hub.context.server!.accounts.suspended(idFor('alice'))).toBe(true);
    w.addUser('bob');
    const taken = admin(w, 'suspend', 'bob');
    expect(taken.code).toBe(0);
    expect(taken.text).toContain(`Could not note it in ${file}`);
    expect(w.hub.context.server!.accounts.suspended(idFor('bob'))).toBe(true);
    // As the message says: moved aside, the lifting goes through, and the next start notes the rest.
    fs.renameSync(file, `${file}.aside`);
    expect(admin(w, 'unsuspend', 'alice').code).toBe(0);
    w = await restarted(w);
    expect(readTakedowns(w.dataDir).entries.get(`account ${idFor('bob')}`)?.down).toBe(true);
  });

  it('writes at most TAKEDOWNS_MAX_BYTES and reads all of it again: past it, the lifted ones go first, then the oldest taken down', async () => {
    const dir = await tempDir('hub-takedowns-');
    // Long subjects, more of those taken down alone than the limit holds.
    const long = 'x'.repeat(4000);
    const count = Math.ceil((TAKEDOWNS_MAX_BYTES / 4000) * 1.3);
    const at = (i: number) => new Date(Date.now() - (count - i) * 1000).toISOString();
    const many: Takedown[] = [];
    for (let i = 0; i < count; i++) many.push({ kind: 'library', subject: `st_${i}_${long}`, down: i % 10 !== 9, at: at(i) });
    noteTakedowns(dir, many);
    const size = fs.statSync(path.join(dir, TAKEDOWNS_FILE)).size;
    expect(size).toBeLessThanOrEqual(TAKEDOWNS_MAX_BYTES);
    const { entries, skipped } = readTakedowns(dir);
    expect(skipped).toBe(0);
    // Every lifted one went, and of those taken down the oldest: the newest are all there.
    const kept = many.filter((t) => entries.has(`${t.kind} ${t.subject}`));
    expect(kept.every((t) => t.down)).toBe(true);
    const down = many.filter((t) => t.down);
    expect(kept).toEqual(down.slice(down.length - kept.length));
    // The next oldest would not have fitted.
    const next = down[down.length - kept.length - 1]!;
    expect(size + Buffer.byteLength(`${JSON.stringify(next)}\n`)).toBeGreaterThan(TAKEDOWNS_MAX_BYTES);

    // Full, a new takedown goes in and the oldest makes room; a new lifting is the first to go.
    const now = new Date().toISOString();
    noteTakedowns(dir, [{ kind: 'library', subject: `st_newest_${long}`, down: true, at: now }, { kind: 'library', subject: `st_lifted_${long}`, down: false, at: now }]);
    const after = readTakedowns(dir).entries;
    expect(after.get(`library st_newest_${long}`)?.down).toBe(true);
    expect(after.has(`library st_lifted_${long}`)).toBe(false);
    expect(after.has(`library ${kept[0]!.subject}`)).toBe(false);
    expect(after.has(`library ${kept.at(-1)!.subject}`)).toBe(true);
  });
});
