// A deletion that is under way when the server stops, or that somebody else began: whatever happens, it ends,
// and the person hears of it once.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { publish } from '../support/board.ts';
import { createDeletingWorld, deleted, deletedMails, deletesOwn, gone, logouts, runnerThatIsAsked } from '../support/deletions.ts';
import { tempDir } from '../support/folders.ts';
import type { MailWorld, MailWorldOptions } from '../support/mail-world.ts';
import { tracesOf } from '../support/traces.ts';
import { waitFor } from '../support/wait.ts';
import { DAY_MS } from '../support/world.ts';

let worlds: MailWorld[] = [];
const start = async (options: MailWorldOptions = {}, ...people: string[]) => {
  const world = await createDeletingWorld(options);
  worlds.push(world);
  for (const handle of people) await world.person(handle, `${handle}@example.org`);
  return world;
};
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.close();
});

/** What names them still, but for the note that a workspace that the server made is to be removed by hand (deletion-workspaces.test.ts). */
const left = (world: MailWorld, handle: string) => tracesOf(world, handle).filter((place) => place !== 'workspace_removals.handle');
const deletions = (world: MailWorld) => world.db.prepare('SELECT handle FROM account_deletions').all().map(({ handle }) => handle);
const accounts = (world: MailWorld) => world.db.prepare('SELECT handle FROM users ORDER BY handle').all().map(({ handle }) => handle);

describe('a server that stops', () => {
  it('while a workspace is asked to sign out does not wait for the answer, and goes on when it starts', async () => {
    const world = await start({ waits: { 'deletion-logout': 60_000 } }, 'quentin', 'rosa');
    const runner = await runnerThatIsAsked(world, 'quentin');
    expect((await deletesOwn(world, 'quentin')).status).toBe(202);
    await waitFor(() => logouts(runner).length > 0);
    const began = performance.now();
    await world.restart();
    expect(performance.now() - began).toBeLessThan(5000);
    // Nobody is connected any more who could answer.
    await gone(world, 'quentin');
    expect([left(world, 'quentin'), (await deletedMails(world, 'quentin@example.org')).length, accounts(world)]).toEqual([[], 1, ['rosa']]);
  });

  it('before it looked at what the operator marked goes on when it starts', async () => {
    const world = await start({ every: { deletions: 0 } }, 'quentin', 'rosa');
    await publish(world, 'quentin');
    const marked = world.adminReading('quentin\n', 'delete-account', 'quentin');
    await waitFor(() => deletions(world).length > 0);
    await world.restart();
    await gone(world, 'quentin');
    expect((await marked).out.at(-1)).toMatch(/^Deleted "quentin"\./);
    expect([left(world, 'quentin'), (await deletedMails(world, 'quentin@example.org')).length]).toEqual([[], 1]);
  });

  it('while the mail that tells of it waits for the relay sends it when it starts, once', async () => {
    const world = await start({}, 'quentin');
    world.relay.fail('message-later');
    expect((await deletesOwn(world, 'quentin')).status).toBe(202);
    await waitFor(() => accounts(world).length === 0);
    world.relay.fail(null);
    await world.restart();
    await world.pass(DAY_MS / 24);
    await world.round('mail');
    await gone(world, 'quentin');
    expect([left(world, 'quentin'), (await deletedMails(world, 'quentin@example.org')).length]).toEqual([[], 1]);
  });
});

describe('two servers with the same data', () => {
  it('one of them deletes, and the other tells nobody and serves nothing of the account any more', async () => {
    // What was deleted stays noted for a moment, for the others with the same data.
    const one = await start({ waits: { 'deletion-keep': 1500 } }, 'quentin', 'rosa');
    await publish(one, 'quentin');
    const two = await start({ dataDir: one.dataDir, every: { deletions: 0 } });
    await two.session('quentin');
    const [runner, page] = [await two.runner('quentin'), await two.shell('quentin')];
    const { url } = (await two.api('GET', '/api/board', { as: 'quentin' })).body.widgets.todo;
    const tile = async () => (await fetch(url)).status;
    expect(await tile()).toBe(200);
    expect((await deletesOwn(one, 'quentin')).status).toBe(202);
    await waitFor(() => !accounts(one).includes('quentin'));
    // The other has not looked yet, and holds the board in its memory.
    expect([await tile(), (await two.api('GET', '/api/me', { as: 'quentin' })).status]).toEqual([404, 401]);
    await two.round('deletions');
    await Promise.all([runner.ended, page.ended]);
    await gone(one, 'quentin');
    expect([left(one, 'quentin'), accounts(two), two.relay.mails]).toEqual([[], ['rosa'], []]);
    // When all is done and the note may go, either of them takes it away, and only one says so.
    await waitFor(async () => {
      await Promise.all([one.caughtUp(), two.caughtUp()]);
      return [one, two].some((world) => world.logged('account.deleted').length > 0);
    });
    expect([one, two].flatMap((world) => world.logged('account.deleted'))).toHaveLength(1);
  });

  it('one that stops in the middle of it is relieved by the other, which leaves it alone until then', async () => {
    const one = await start({ waits: { 'deletion-logout': 60_000, 'deletion-lease': 500 } }, 'quentin');
    const runner = await runnerThatIsAsked(one, 'quentin');
    expect((await deletesOwn(one, 'quentin')).status).toBe(202);
    await waitFor(() => logouts(runner).length > 0);
    const two = await start({ dataDir: one.dataDir, waits: { 'deletion-lease': 500 } });
    // Longer than the time after which it takes the first one for gone.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect([deletions(two), two.logged('account.deleted')]).toEqual([['quentin'], []]);
    await one.close();
    await gone(two, 'quentin');
    expect([left(two, 'quentin'), one.relay.mails.length, (await deletedMails(two, 'quentin@example.org')).length]).toEqual([[], 0, 1]);
  });
});

describe('an account that a backup brings back', () => {
  /** The server's database as it is now; what `later` changes in it is not in the server's. */
  async function backupOf(world: MailWorld, later: (db: DatabaseSync) => void = () => {}): Promise<string> {
    const file = path.join(await tempDir('backup-'), 'hub.sqlite');
    world.db.prepare('VACUUM INTO ?').run(file);
    const db = new DatabaseSync(file);
    later(db);
    db.close();
    return file;
  }
  /** Only the database is of the backup; what the server keeps beside it stays, such as who was deleted. */
  const restore = (world: MailWorld, backup: string) => {
    for (const more of ['-wal', '-shm']) fs.rmSync(path.join(world.dataDir, `hub.sqlite${more}`), { force: true });
    fs.copyFileSync(backup, path.join(world.dataDir, 'hub.sqlite'));
  };

  it('is deleted again when the server starts with it, and its person hears nothing of that', async () => {
    const world = await start({}, 'quentin', 'rosa');
    await publish(world, 'quentin');
    const backup = await backupOf(world);
    await deleted(world, 'quentin');
    await world.restart(() => restore(world, backup));
    expect(world.logged('account.restored')).toEqual([expect.stringMatching(/@quentin\b/)]);
    await gone(world, 'quentin');
    expect([left(world, 'quentin'), accounts(world), (await deletedMails(world, 'quentin@example.org')).length]).toEqual([[], ['rosa'], 1]);
  });

  it('is known by the year of its handle: an account made after that, or deleted more than a year ago, stays', async () => {
    const people = ['backagain', 'newperson', 'oldperson'];
    const world = await start({}, ...people);
    const now = await world.now();
    const daysAgo = (days: number) => new Date(now - days * DAY_MS).toISOString();
    const made: Record<string, string> = { backagain: daysAgo(10), newperson: daysAgo(1), oldperson: daysAgo(800) };
    const deletedAt: Record<string, string> = { backagain: daysAgo(5), newperson: daysAgo(5), oldperson: daysAgo(400) };
    const backup = await backupOf(world, (db) => {
      for (const handle of people) db.prepare('UPDATE users SET created_at = ? WHERE handle = ?').run(made[handle]!, handle);
    });
    const file = path.join(world.dataDir, 'retired-handles');
    let lines = '';
    for (const handle of people) {
      const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
      await deleted(world, handle);
      const line = fs.readFileSync(file, 'utf8').split('\n').find((one) => !before.includes(one))!;
      lines += `${line.split(' ')[0]} ${deletedAt[handle]}\n`;
    }
    expect(accounts(world)).toEqual([]);
    await world.restart(() => {
      restore(world, backup);
      fs.writeFileSync(file, lines);
    });
    await gone(world, 'backagain');
    expect(accounts(world)).toEqual(['newperson', 'oldperson']);
  });
});
