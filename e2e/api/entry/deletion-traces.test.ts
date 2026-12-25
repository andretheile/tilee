// What is left on the server's disk of an account that was deleted: nothing, in no row, no file and no byte
// of a database, also not of what they wrote for others. The others keep what is theirs.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { publish } from '../support/board.ts';
import { createMailWorld, PASSWORD, type MailWorld, type MailWorldOptions } from '../support/mail-world.ts';
import { idFor } from '../support/numbers.ts';
import { fillEveryTable, NAMES_NO_ACCOUNT, twoPeople } from '../support/one-of-everything.ts';
import { accountsFiles, both, bytesWith, columnsWith, eachRow, holds, SERVERS, tablesOf, tracesOf } from '../support/traces.ts';
import type { ProjectsResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';

let world: MailWorld;
const start = async ({ env, waits }: MailWorldOptions = {}) => {
  world = await createMailWorld({ env, waits: { 'deletion-logout': 200, 'deletion-keep': 0, 'deletion-checkpoint': 50, ...waits }, every: { deletions: 50 } });
};
afterEach(() => world.close());

const deletes = async (handle: string, pageAccounts?: string[]) => {
  const { status, body } = await world.api('DELETE', '/api/me', { as: handle, body: { password: PASSWORD, handle, pageAccounts } });
  expect([status, body]).toEqual([202, { deleted: true }]);
  await waitFor(() => !world.db.prepare('SELECT 1 FROM account_deletions').get(), 10_000);
  // The mail that tells of it names them until it is sent.
  await world.settled();
};
/** Waits for something that the server does by itself and says in its log. */
const says = (what: () => boolean, ms = 20_000) =>
  waitFor(async () => {
    await world.caughtUp();
    return what();
  }, ms);
/** The database's log is written back and emptied, after the last account went and the last mail. */
const emptied = () => says(() => world.log.findLastIndex((line) => /^account\.checkpoint[: ]/.test(line)) > world.log.findLastIndex((line) => line.startsWith('account.deleted ')));

/** Every row that names `who` and not `not`, by table. */
function rowsNaming(who: string, not: string): Record<string, string[]> {
  const rows: Record<string, string[]> = {};
  eachRow(world.db, (table, row) => {
    const values = Object.values(row);
    if (values.some((value) => holds(value, both(who))) && !values.some((value) => holds(value, both(not)))) (rows[table] ??= []).push(JSON.stringify(row, (_, value: unknown) => (value instanceof Uint8Array ? Buffer.from(value).toString('base64') : value)));
  });
  for (const list of Object.values(rows)) list.sort();
  return rows;
}
const filesOf = (handle: string) => fs.readdirSync(path.join(world.dataDir, 'users', idFor(handle)), { recursive: true }).map(String).sort();

it('of somebody of whom the server kept one of everything, and of the page account that goes with them; their friend keeps all that is hers', async () => {
  await start({ env: { WORKSPACE_MODE: 'hybrid' } });
  const { tap } = await twoPeople(world);
  const filled = fillEveryTable(world.db, 'quentin', new Set(Object.keys(NAMES_NO_ACCOUNT)));
  const named = new Set([...columnsWith(world.db, both('quentin')).map((column) => column.split('.')[0]!), ...filled.map(({ table }) => table)]);
  expect(tablesOf(world.db).filter((table) => !named.has(table) && !Object.hasOwn(NAMES_NO_ACCOUNT, table)), 'tables that hold nothing of him').toEqual([]);

  // Her place in his list goes with his list. Her row of the tile that she took names the server in his place.
  const his = new Set((world.db.prepare('SELECT id FROM lists WHERE owner_id = ?').all(idFor('quentin')) as { id: string }[]).map(({ id }) => id));
  const rosas = () => Object.fromEntries(Object.entries(rowsNaming('rosa', 'quentin')).map(([table, rows]) => [table, rows.filter((row) => !row.includes('tapcount') && !his.has(JSON.parse(row).list_id))] as const).filter(([, rows]) => rows.length > 0));
  const [herRows, herFiles] = [rosas(), filesOf('rosa')];
  const origin = () => world.db.prepare("SELECT ref, author_name, author_id FROM widget_origins WHERE owner_id = ? AND widget = 'tapcount'").get(idFor('rosa'));
  expect(origin()).toEqual({ ref: tap, author_name: 'Quentin', author_id: idFor('quentin') });
  // His words: numbers, handles, names and the passwords' hashes, but for a name that somebody else's holds too ("Club" in "sharedclub").
  const users = world.db.prepare('SELECT id, handle, name, password FROM users').all() as Record<'id' | 'handle' | 'name' | 'password', string>[];
  const gone = (handle: string) => ['quentin', 'quentinclub'].includes(handle);
  const others = users.filter(({ handle }) => !gone(handle)).map(({ handle, name }) => `${handle} ${name}`.toLowerCase());
  const words = users.filter(({ handle }) => gone(handle)).flatMap(({ id, handle, name, password }) => [id, handle, name, password]).filter((word) => word && !others.some((other) => other.includes(word.toLowerCase())));
  expect(words).toEqual(expect.arrayContaining([...both('quentin'), ...both('quentinclub'), 'Quentin']));

  await deletes('quentin', ['quentinclub']);
  expect((await world.mailsTo('quentin.gone@example.org')).map(({ subject }) => subject)).toContain('Your Example account was deleted');
  expect(tracesOf(world, 'quentin')).toEqual([]);
  expect(columnsWith(world.db, ['Quentin'])).toEqual([]);
  for (const { table, rowid } of filled) expect(world.db.prepare(`SELECT rowid FROM "${table}" WHERE rowid = ?`).get(rowid), `${table} row ${rowid}`).toBeUndefined();
  // Once the last of the two accounts is gone, and the mail that tells of it.
  await expect.poll(() => bytesWith(world, [...words, 'Quentin.Gone@example.org']), { timeout: 20_000 }).toEqual([]);

  expect([rosas(), filesOf('rosa')]).toEqual([herRows, herFiles]);
  expect(origin()).toEqual({ ref: tap, author_name: 'Example', author_id: null });
  const { projects, requests } = (await world.api<ProjectsResponse>('GET', '/api/projects', { as: 'rosa' })).body;
  expect(projects.find(({ name }) => name === 'tapcount')).toMatchObject({ offered: { by: null } });
  expect(requests.find(({ name }) => name === 'tapcount')).toMatchObject({ take: { entry: tap, title: 'Tap count', by: null } });
  expect((await world.api('GET', '/api/page-accounts', { as: 'rosa' })).body.accounts).toEqual([expect.objectContaining({ handle: 'sharedclub', owner: 'rosa', managers: [{ handle: 'rosa', name: 'Rosa' }] })]);
  // What he wrote on her tile stays, by nobody.
  expect((await world.api('GET', '/api/data/todo', { as: 'rosa' })).body).toMatchObject({ data: { written: 'by her friend' }, by: null });
}, 60_000);

describe('in the files of others', () => {
  /** rosa and her friend, who wrote on her tiles: a longer first version of each, whose bytes are free now. */
  const friends = async (options: MailWorldOptions = {}, tiles = 5, size = 200) => {
    await start(options);
    for (const handle of ['quintessa', 'rosa', 'zed']) await world.person(handle, `${handle}@example.org`);
    const names = Array.from({ length: tiles }, (_, i) => `w${i}`);
    await publish(world, 'rosa', { 'board.json': JSON.stringify({ version: 1, title: 'Hers', pinned: [] }), ...Object.fromEntries(names.flatMap((name) => [[`widgets/${name}/index.html`, '<p>x</p>'], [`widgets/${name}/widget.json`, JSON.stringify({ version: 1, title: name })]])) });
    const writes = async (name: string, value: unknown) => {
      expect((await world.api('PUT', `/api/shared/rosa/${name}/data`, { as: 'quintessa', body: value })).status).toBe(200);
    };
    for (const name of names) {
      expect((await world.api('PUT', `/api/shares/${name}/people/quintessa`, { as: 'rosa', body: { access: 'edit' } })).status).toBe(200);
      await writes(name, { note: 'x'.repeat(size) });
    }
    for (const name of names) await writes(name, { item: name });
    expect((await world.api('PUT', '/api/data/w1', { as: 'rosa', body: { mine: true } })).status).toBe(200);
  };
  const data = async (name: string) => (await world.api('GET', `/api/data/${name}`, { as: 'rosa' })).body;
  const bytes = () => bytesWith(world, [idFor('quintessa')], accountsFiles('rosa'));
  /** Another program reads her file and keeps what it saw of it until it is let go. */
  const reads = (file: string): (() => void) => {
    const db = new DatabaseSync(path.join(world.dataDir, file), { readOnly: true });
    db.exec('BEGIN');
    db.prepare('SELECT count(*) FROM sqlite_schema').get();
    return () => db.close();
  };

  it('nothing says who wrote there; what was written stays', async () => {
    await friends();
    expect(await data('w0')).toMatchObject({ data: { item: 'w0' }, by: { id: 'quintessa' } });
    expect(bytes()).not.toEqual([]);
    await deletes('quintessa');
    await emptied();
    await waitFor(() => bytes().length === 0, 10_000);
    expect([await data('w0'), await data('w1')]).toEqual([expect.objectContaining({ data: { item: 'w0' }, by: null }), expect.objectContaining({ data: { mine: true }, by: expect.objectContaining({ id: 'rosa' }) })]);
    expect((await world.api('PUT', '/api/data/w2', { as: 'rosa', body: { later: true } })).status).toBe(200);
  });

  it('a file that somebody else reads is cleared once they are done with it', async () => {
    await friends({ waits: { 'deletion-checkpoint': 100 } });
    const letGo = reads(accountsFiles('rosa')[0]!);
    try {
      await deletes('quintessa');
      // No row says it any more; the bytes wait.
      expect((await data('w0')).by).toBeNull();
    } finally {
      letGo();
    }
    await waitFor(() => bytes().length === 0, 10_000);
    expect(world.log.filter((line) => line.startsWith('account.scrub'))).toEqual([]);
  });

  it('one that is held for all the tries is cleared with the next account that is deleted, as the log says', async () => {
    await friends({ waits: { 'deletion-checkpoint': 5 } });
    const letGo = reads(accountsFiles('rosa')[0]!);
    try {
      await deletes('quintessa');
      await says(() => world.logged('account.scrub-held').length === 1);
    } finally {
      letGo();
    }
    expect(bytes()).not.toEqual([]);
    await deletes('zed');
    await waitFor(() => bytes().length === 0, 10_000);
  }, 60_000);

  it('a large one is cleared where it stands, not written anew', async () => {
    await friends({}, 60, 200 * 1024);
    const file = path.join(world.dataDir, accountsFiles('rosa')[0]!);
    await deletes('quintessa');
    await says(() => world.logged('account.scrub-large').length === 1);
    expect(world.logged('account.scrub-large')).toEqual([expect.stringMatching(/@rosa\b.*data\.sqlite is \d+\.\d MB/)]);
    // The space that the shorter rows left is still free.
    const db = new DatabaseSync(file, { readOnly: true });
    expect((db.prepare('PRAGMA freelist_count').get() as { freelist_count: number }).freelist_count).toBeGreaterThan(0);
    db.close();
    await waitFor(() => (fs.statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0) === 0, 10_000);
    expect(bytes()).toEqual([]);
  }, 60_000);
});

it("a program that reads the server's database holds nobody up; the bytes go once it is done", async () => {
  await start({ waits: { 'deletion-checkpoint': 100 } });
  await world.person('quintessa', 'Quintessa.Forensic@example.org');
  await world.person('rosa');
  const { password } = world.db.prepare("SELECT password FROM users WHERE handle = 'quintessa'").get() as { password: string };
  const backup = new DatabaseSync(path.join(world.dataDir, 'hub.sqlite'), { readOnly: true });
  backup.exec('BEGIN');
  backup.prepare('SELECT count(*) FROM users').get();
  await deletes('quintessa');
  // Many tries go by meanwhile, and none of them waits.
  let longest = 0;
  for (const until = performance.now() + 1500; performance.now() < until; ) {
    const asked = performance.now();
    expect((await world.api('GET', '/api/me', { as: 'rosa' })).status).toBe(200);
    longest = Math.max(longest, performance.now() - asked);
  }
  expect(longest).toBeLessThan(1000);
  expect(world.logged('account.checkpoint')).toEqual([]);
  backup.close();
  await says(() => world.logged('account.checkpoint').length === 1);
  expect(bytesWith(world, [...both('quintessa'), 'Quintessa.Forensic@example.org', password], SERVERS)).toEqual([]);
});
