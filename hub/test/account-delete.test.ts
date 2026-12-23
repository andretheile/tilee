// Deleting an account. The first test finds by itself every table and every column of the hub's
// database and every path under its data folder that holds the deleted account's id, handle or
// address, and every row that holds its display name (where another account took a tile from it, the
// server's name stands instead): a table added later is filled by the filler below (from its columns and foreign keys) and
// caught by the scan, until the deletion takes it with the account or it is named below as kept.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { parseAddress } from '../src/addresses.ts';
import { runAdmin, runDeleteAccount } from '../src/admin-commands.ts';
import { RETIRED_KEEP_MS } from '../src/accounts.ts';
import { DELETION_STEPS, DELETION_TIMES, RETIRED_FILE, type DeletionTimes } from '../src/deletions.ts';
import type { HubOptions } from '../src/hub.ts';
import { readTakedowns } from '../src/takedowns.ts';
import { holdWorkspace } from '../src/workspace-hold.ts';
import { whosePage } from '../src/people.ts';
import { LIBRARY_CONSENT_VERSION, type AdminAccountsResponse, type NewAccountsResponse, type LibraryEntryFull, type PreparedOffer, type ProjectsResponse, type WidgetManifest } from '../src/shared/types.ts';
import { boardFiles, freePort, idFor, readEvents, removeTempDirs, tempDir, waitFor, type EventStream } from './helpers.ts';
import { codeIn, createMailWorld, PASSWORD, type Browser, type MailWorld } from './mail-world.ts';
import { runnerKey } from './runner-key.ts';
import { StandInProvisioner } from './stand-in-provisioner.ts';
import { BASE, REPORT } from './world.ts';

let world: MailWorld | null = null;
const streams: EventStream[] = [];

afterEach(async () => {
  for (const stream of streams.splice(0)) stream.close();
  await world?.close();
  world = null;
});
afterAll(removeTempDirs);

/** What is kept on purpose, and what holds no account at all: tables the filler leaves alone, each with its reason. */
export const NAMES_NO_ACCOUNT: Record<string, string> = {
  gallery_ideas: 'the ideas of the galleries the hub follows: a gallery\'s, nobody\'s on this server',
  gallery_refusals: 'the same galleries\' ideas the hub refused',
  gallery_marks: 'an administrator\'s marks on a gallery\'s ideas',
  gallery_projects: 'the projects of packages of the galleries the hub follows: a gallery\'s, nobody\'s on this server',
  gallery_project_refusals: 'the same galleries\' projects the hub refused',
  gallery_project_marks: 'an administrator\'s marks on a gallery\'s projects',
  gallery_sources: 'the galleries the hub follows',
  gallery_account: 'the hub\'s own account at the gallery\'s host: its login there and when it was last asked',
  library_starters: 'the build\'s starters, and whether an administrator hid one',
  passkey_server: 'the server\'s own values for passkeys',
  hub_settings: 'the one row of what administrators set for the server in the page; it names nobody',
  telegram_offset: 'where the bot\'s updates go on',
  provisioners: 'the provisioners\' machines and tokens; the inventory is the provisioner\'s own report of its machine, which names a removed workspace while its volumes wait for their day, replaced by its next report every 5 minutes',
  open_signups: 'HMACs of a client and an address, kept 24 hours to count sign-ups; they name nobody',
  retired_handles: 'the retired handle as an HMAC, kept on purpose',
  account_deletions: 'the deletion\'s mark itself, which goes at the end of the deletion',
  workspace_removals: 'the entry of a workspace that waits to be removed, kept on purpose until an administrator says it is removed',
  invites: 'filled by the test through the product: the invitation the account accepted and one it made',
  mail_waiting: 'filled by the test: a mail waiting for the account\'s address',
  tile_library_files: 'the scripts the hub fetched from the two code hosts, by their path there; which account names one is tile_library_names\', which goes with the account, and a file nobody names any more goes at the collector\'s next round',
  tile_library_parts: 'what such a script names in turn, by path at its host: nobody\'s',
  tile_library_hub_days: 'what the hub fetched in a day, everyone\'s together; an account\'s deletion does not lower it',
  oauth_clients: 'the apps as they identified themselves to the hub\'s authorization server; an app names no account, and goes when no grant names it',
};

/** Columns that name an account by their name, besides a foreign key to `users`. */
const NAMES_AN_ACCOUNT = /^(user_id|owner_id|person_id|manager_id|account_id|created_by|made_by|offered_by|offered_by_id|author|author_id|used_by|handle|acting_as)$/;

interface Column {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}
interface ForeignKey {
  id: number;
  table: string;
  from: string;
  to: string;
}

const tableNames = (db: DatabaseSync): string[] =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
const columnsOf = (db: DatabaseSync, table: string): Column[] => db.prepare(`SELECT * FROM pragma_table_info(?)`).all(table) as unknown as Column[];
const foreignKeysOf = (db: DatabaseSync, table: string): ForeignKey[] => db.prepare(`SELECT * FROM pragma_foreign_key_list(?)`).all(table) as unknown as ForeignKey[];

function contains(value: unknown, needles: readonly string[]): boolean {
  if (typeof value === 'string') return needles.some((needle) => value.includes(needle));
  if (value instanceof Uint8Array) return needles.some((needle) => Buffer.from(value).includes(needle));
  return false;
}

/** What says that something is of the account with this handle: the handle and the account's number. */
const both = (handle: string): string[] => [handle, idFor(handle)];

/** Every row of every table, by a look at every column: `table.column` for each value that holds one of `needles`. */
function scanDatabase(db: DatabaseSync, needles: readonly string[]): string[] {
  const found: string[] = [];
  for (const table of tableNames(db)) {
    for (const row of db.prepare(`SELECT * FROM "${table}"`).all() as Record<string, unknown>[]) {
      for (const [column, value] of Object.entries(row)) if (contains(value, needles)) found.push(`${table}.${column}`);
    }
  }
  // The files of the galleries' ideas are what the product ships and what galleries publish, never an
  // account's data: a short handle may stand inside a word of theirs ("pia" in a tile's "Ethiopia").
  // A password's hash is random letters, and those of the accounts that stay spell a short handle
  // by chance now and then.
  const never = new Set(['gallery_ideas.files', 'users.password']);
  return [...new Set(found)].filter((place) => !never.has(place)).sort();
}

/**
 * What the bytes of the hub's database files (hub.sqlite, its -wal and -shm) and of every account's
 * data file (users/<number>/data.sqlite, its -wal and -shm) still hold of each needle, in any case: a
 * row the deletion deleted or changed may stay in a freed page or in the log, where no query finds it.
 */
function scanRawDatabase(dataDir: string, needles: readonly string[]): string[] {
  const found: string[] = [];
  const files = ['hub.sqlite', 'hub.sqlite-wal', 'hub.sqlite-shm'];
  const users = path.join(dataDir, 'users');
  if (fs.existsSync(users)) {
    for (const user of fs.readdirSync(users).sort()) for (const suffix of ['', '-wal', '-shm']) files.push(path.join('users', user, `data.sqlite${suffix}`));
  }
  for (const name of files) {
    const file = path.join(dataDir, name);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file).toString('latin1').toLowerCase();
    for (const needle of needles) if (text.includes(needle.toLowerCase())) found.push(`${name}: ${needle}`);
  }
  return found;
}

/** Every path under the folder that names one of `needles`, and every file whose content holds one (SQLite files by their rows). */
function scanFolder(dir: string, needles: readonly string[]): string[] {
  const found: string[] = [];
  const walk = (at: string) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      const rel = path.relative(dir, full);
      if (contains(entry.name, needles)) found.push(rel);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      // The hub's own database is scanned by its rows; its journal files hold pages, not rows.
      if (/\.sqlite-(wal|shm|journal)$/.test(entry.name) || entry.name === 'hub.sqlite') continue;
      if (entry.name.endsWith('.sqlite')) {
        const other = new DatabaseSync(full, { readOnly: true });
        try {
          for (const hit of scanDatabase(other, needles)) found.push(`${rel}:${hit}`);
        } finally {
          other.close();
        }
        continue;
      }
      if (fs.statSync(full).size < 4 * 1024 * 1024 && contains(fs.readFileSync(full), needles)) found.push(`${rel} (its content)`);
    }
  };
  walk(dir);
  return found.sort();
}

/** The rows of every table that name the account `who` and not the account `not`, as text, to compare before and after. */
function rowsNaming(db: DatabaseSync, who: string, not: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const table of tableNames(db)) {
    const rows = (db.prepare(`SELECT * FROM "${table}"`).all() as Record<string, unknown>[])
      .filter((row) => Object.values(row).some((v) => contains(v, both(who))) && !Object.values(row).some((v) => contains(v, both(not))))
      .map((row) => JSON.stringify(row, (_, v: unknown) => (v instanceof Uint8Array ? Buffer.from(v).toString('base64') : typeof v === 'bigint' ? String(v) : v)))
      .sort();
    if (rows.length > 0) out.set(table, rows);
  }
  return out;
}

/**
 * Gives `handle` a row in every table that names an account and has none of it yet: a column named
 * for an account, or a foreign key to `users`, gets the account's number, and `handle` the handle; a foreign key to another table the
 * row of that table that is the account's; a CHECK of a list of values its first; the rest a value
 * of its type. Returns the rows it made, as table and rowid. Tables in `skip` are left alone.
 */
function fillEveryTable(db: DatabaseSync, handle: string, skip: ReadonlySet<string>): { table: string; rowid: number }[] {
  const made: { table: string; rowid: number }[] = [];
  const tables = tableNames(db);
  const ordered: string[] = [];
  const visit = (table: string, path: Set<string>) => {
    if (ordered.includes(table) || path.has(table)) return;
    path.add(table);
    for (const fk of foreignKeysOf(db, table)) if (fk.table !== table && tables.includes(fk.table)) visit(fk.table, path);
    ordered.push(table);
  };
  for (const table of tables) visit(table, new Set());
  const whose = (column: string) => (column === 'handle' ? handle : idFor(handle));
  let n = 0;
  for (const table of ordered) {
    if (skip.has(table) || table === 'users') continue;
    const columns = columnsOf(db, table);
    const fks = foreignKeysOf(db, table);
    const toUsers = new Set(fks.filter((fk) => fk.table === 'users').map((fk) => fk.from));
    if (!columns.some((c) => NAMES_AN_ACCOUNT.test(c.name) || toUsers.has(c.name)) && !fks.some((fk) => fk.table !== 'users')) continue;
    if (scanDatabase(db, both(handle)).some((hit) => hit.startsWith(`${table}.`))) continue;
    const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string }).sql;
    const values = new Map<string, unknown>();
    // Foreign keys to other tables: the parent row of the account, all its columns of one key at once.
    const byKey = new Map<number, ForeignKey[]>();
    for (const fk of fks) if (fk.table !== 'users') byKey.set(fk.id, [...(byKey.get(fk.id) ?? []), fk]);
    let parentMissing = false;
    for (const parts of byKey.values()) {
      const parent = parts[0]!.table;
      const parentColumns = columnsOf(db, parent).map((c) => c.name);
      const accountColumns = parentColumns.filter((c) => NAMES_AN_ACCOUNT.test(c) || foreignKeysOf(db, parent).some((fk) => fk.table === 'users' && fk.from === c));
      const where = accountColumns.length > 0 ? `WHERE ${accountColumns.map((c) => `"${c}" = ?`).join(' OR ')}` : '';
      const row = db.prepare(`SELECT ${parts.map((p) => `"${p.to}"`).join(', ')} FROM "${parent}" ${where} LIMIT 1`).get(...accountColumns.map((c) => whose(c))) as Record<string, unknown> | undefined;
      if (!row) {
        parentMissing = true;
        break;
      }
      for (const p of parts) values.set(p.from, row[p.to]);
    }
    if (parentMissing) continue;
    for (const column of columns) {
      if (values.has(column.name)) continue;
      if (NAMES_AN_ACCOUNT.test(column.name) || toUsers.has(column.name)) {
        values.set(column.name, whose(column.name));
        continue;
      }
      if (column.pk === 1 && column.type === 'INTEGER' && columns.filter((c) => c.pk > 0).length === 1) continue;
      if (!column.notnull && column.dflt_value === null && column.pk === 0) continue;
      if (column.dflt_value !== null && column.pk === 0) continue;
      const choice = new RegExp(`CHECK \\(${column.name} IN \\(([^)]*)\\)\\)`).exec(sql);
      if (choice) {
        const first = choice[1]!.split(',')[0]!.trim();
        values.set(column.name, first.startsWith("'") ? first.slice(1, -1) : Number(first));
        continue;
      }
      if (new RegExp(`CHECK \\(${column.name} = 1\\)`).test(sql)) {
        values.set(column.name, 1);
        continue;
      }
      n += 1;
      if (column.type === 'INTEGER') values.set(column.name, n);
      else if (column.type === 'REAL') values.set(column.name, n + 0.5);
      else if (column.type === 'BLOB') values.set(column.name, Buffer.from([n]));
      else if (/_at$|^at$|^since$|^until$|_until$|^day$/.test(column.name)) values.set(column.name, new Date(Date.now() + n).toISOString());
      else values.set(column.name, `filled-${table}-${column.name}-${n}`);
    }
    const names = [...values.keys()];
    const inserted = db
      .prepare(`INSERT INTO "${table}" (${names.map((c) => `"${c}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
      .run(...(names.map((c) => values.get(c)) as never[]));
    made.push({ table, rowid: Number(inserted.lastInsertRowid) });
  }
  return made;
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function stream(w: MailWorld, token: string): Promise<EventStream> {
  const controller = new AbortController();
  const res = await w.hub.shellApp.request(`${BASE}/api/workspace/triggers`, { headers: bearer(token), signal: controller.signal });
  const events = await readEvents(res, controller);
  streams.push(events);
  return events;
}

/** quentin: a person with one of everything an account can have, beside rosa, who keeps hers. */
async function fixture(w: MailWorld): Promise<{ token: string; rosaToken: string; tap: string }> {
  const server = w.hub.context.server!;
  const db = server.db;
  await w.person('quentin', 'Quentin.Gone@example.org');
  await w.person('rosa', 'rosa@example.org');
  w.session('quentin');
  w.session('rosa');
  const as = (who: string) => ({ as: who });
  // The invitation quentin accepted is person()'s; one quentin made while an administrator.
  const made = server.accounts.createInvite(null);
  db.prepare('UPDATE invites SET made_by = ? WHERE made_by IS NULL AND used_by IS NULL AND hash = (SELECT hash FROM invites WHERE used_by IS NULL ORDER BY created_at DESC LIMIT 1)').run(idFor('quentin'));
  expect(made).toBeTruthy();
  // A workspace of quentin's own, made from a board on the hub, and rosa's.
  server.accounts.moveWorkspace(idFor('quentin'), 'hub');
  const own = await w.api('POST', '/api/me/workspace/token', { ...as('quentin'), body: { password: PASSWORD } });
  expect(own.status, own.text).toBe(201);
  const token = own.body.token as string;
  const mark = server.accounts.boardHandover(idFor('quentin'));
  if (mark) server.accounts.boardHandedOver(idFor('quentin'), mark);
  const rosaToken = w.tokenFor('rosa');
  server.accounts.moveWorkspace(idFor('rosa'), 'byo');
  const rosaMark = server.accounts.boardHandover(idFor('rosa'));
  if (rosaMark) server.accounts.boardHandedOver(idFor('rosa'), rosaMark);
  const runner = (t: string) => ({ headers: bearer(t) });
  for (const [t, page] of [
    [token, '<!doctype html><p>a list of things</p>'],
    [rosaToken, '<!doctype html><p>a board of her own</p>'],
  ] as const) {
    for (const view of ['draft', 'published']) {
      const put = await w.api('PUT', `/api/workspace/snapshot/${view}`, { ...runner(t), body: { commit: 'abc1234', files: boardFiles({ 'widgets/todo/index.html': page }) } });
      expect(put.status, put.text).toBe(200);
    }
  }
  expect((await w.api('PUT', '/api/workspace/agents', { ...runner(token), body: REPORT })).status).toBe(200);
  // Separate users and a key, so that files can be attached and secrets reported.
  w.separateUsers('quentin');
  expect((await w.api('PUT', '/api/workspace/secrets', { ...runner(token), body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
  expect((await w.api('PUT', '/api/workspace/usage', { ...runner(token), body: { files: 1, database: 1, limit: 100, over: false } })).status).toBe(200);
  // Lists both ways, and shares both ways (rosa's to quentin with editing, so that quentin writes her data).
  const mine = (await w.api('POST', '/api/lists', { ...as('quentin'), body: { name: 'Mine' } })).body.id as string;
  expect((await w.api('PUT', `/api/lists/${mine}/members/rosa`, as('quentin'))).status).toBe(200);
  const hers = (await w.api('POST', '/api/lists', { ...as('rosa'), body: { name: 'Friends' } })).body.id as string;
  expect((await w.api('PUT', `/api/lists/${hers}/members/quentin`, as('rosa'))).status).toBe(200);
  expect((await w.api('PUT', '/api/shares/todo', { ...as('quentin'), body: { lists: [{ id: mine, access: 'edit' }], instance: 'view', page: true } })).status).toBe(200);
  expect((await w.api('PUT', '/api/shares/todo', { ...as('rosa'), body: { lists: [{ id: hers, access: 'edit' }], instance: false } })).status).toBe(200);
  // And with each other by name, without a list.
  expect((await w.api('PUT', '/api/shares/todo/people/rosa', { ...as('quentin'), body: { access: 'view' } })).status).toBe(200);
  expect((await w.api('PUT', '/api/shares/todo/people/quentin', { ...as('rosa'), body: { access: 'view' } })).status).toBe(200);
  expect((await w.api('PUT', '/api/data/todo', { ...as('quentin'), body: { mine: true } })).status).toBe(200);
  // A longer first version, whose freed bytes in her file would name him.
  const first = await w.api('PUT', '/api/shared/rosa/todo/data', { ...as('quentin'), body: { written: 'by her friend, at first at much greater length than in the end' } });
  expect(first.status, first.text).toBe(200);
  const shared = await w.api('PUT', '/api/shared/rosa/todo/data', { ...as('quentin'), body: { written: 'by her friend' } });
  expect(shared.status, shared.text).toBe(200);
  expect((await w.api('POST', '/api/shares/todo/public-link', as('quentin'))).status).toBe(201);
  expect((await w.api('PUT', '/api/me/page', { ...as('quentin'), body: { enabled: true } })).status).toBe(200);
  expect((await w.api('PUT', '/api/me/embed-hosts', { ...as('quentin'), body: { hosts: ['quentin.example.net'] } })).status).toBe(200);
  expect((await w.api('POST', '/api/widgets/todo/push-address', as('quentin'))).status).toBe(201);
  const source = await w.api('POST', '/api/sources', { ...as('quentin'), body: { name: 'quentin-repo', widgets: ['todo'], sites: [], place: true, ends: null } });
  expect(source.status, source.text).toBe(201);
  const routine = await w.api('POST', '/api/routines', { ...as('quentin'), body: { title: 'Morning', prompt: 'Look', schedule: { kind: 'every', minutes: 15 }, arranges: true } });
  expect(routine.status, routine.text).toBe(201);
  // It arranges his board: today's order is kept in his data file, which goes with the account.
  expect((await w.hub.context.server!.arranged.set(idFor('quentin'), ['todo'], 'run_quentin', { id: routine.body.id, title: 'Morning' })).ok).toBe(true);
  // Page accounts: one quentin alone manages (it goes with him), one he manages with rosa (it stays).
  expect((await w.api('POST', '/api/page-accounts', { ...as('quentin'), body: { handle: 'quentinclub', name: 'Club' } })).status).toBe(201);
  expect((await w.api('POST', '/api/page-accounts', { ...as('rosa'), body: { handle: 'sharedclub', name: 'Shared' } })).status).toBe(201);
  expect((await w.api('PUT', '/api/page-accounts/sharedclub/managers/quentin', as('rosa'))).status).toBe(200);
  // Projects: one of each kind, made by the builder's request, quentin's yes and the runner's word,
  // with the runner's report of each; then a request of each kind that waits, to update them.
  const runnerEvents = await stream(w, token);
  const project = async (body: Record<string, unknown>, carriedOut: boolean): Promise<void> => {
    const asked = await w.api('POST', '/api/workspace/projects/requests', { ...runner(token), body });
    expect(asked.status, asked.text).toBe(201);
    if (!carriedOut) return;
    const id = asked.body.id as string;
    expect((await w.api('POST', `/api/projects/requests/${id}/approve`, as('quentin'))).status).toBe(202);
    await runnerEvents.waitFor((e) => e.event === 'trigger' && (e.data as { type?: string; id?: string }).type === 'project-apply' && (e.data as { id?: string }).id === id);
    expect((await w.api('POST', `/api/workspace/projects/requests/${id}/done`, { ...runner(token), body: { ok: true, message: 'quentin\'s apply' } })).status).toBe(200);
  };
  const repository = { name: 'quentin_coach', url: 'https://example.org/quentin/coach.git', how: 'commit', hosts: ['quentin.example.net'], fetchSecret: null, purpose: 'quentin\'s coach', bytes: 10, fileCount: 1, locks: [] };
  const lock1 = `quentin-tally==1.0.0 --hash=sha256:${'a'.repeat(64)}\n`;
  const lock2 = `quentin-tally==1.1.0 --hash=sha256:${'b'.repeat(64)}\n`;
  const packages = { source: 'packages', name: 'quentin_tally', package: 'quentin-tally', hosts: ['quentin.example.net'], purpose: 'quentin\'s tally' };
  await project({ ...repository, kind: 'add', commit: '1'.repeat(40), fetchSecret: { name: 'QUENTIN_TOKEN', host: 'example.org' }, committedAt: '2026-12-01T10:00:00Z', licence: { file: 'LICENSE', line: 'MIT License', spdx: 'MIT' } }, true);
  await project({ ...packages, kind: 'add', lock: lock1 }, true);
  const lock1Sha = createHash('sha256').update(lock1, 'utf8').digest('hex');
  // A project whose texts name nothing of quentin's, for the tile rosa takes from him below.
  const tapLock = `tap-count==1.0.0 --hash=sha256:${'c'.repeat(64)}\n`;
  await project({ source: 'packages', kind: 'add', name: 'tapcount', package: 'tap-count', lock: tapLock, hosts: ['count.example.net'], purpose: 'Counts taps' }, true);
  const state = await w.api('PUT', '/api/workspace/projects/state', {
    ...runner(token),
    body: {
      projects: [
        { name: 'quentin_coach', state: 'ready', commit: '1'.repeat(40), env: 'python', message: 'quentin\'s checkout' },
        {
          name: 'quentin_tally',
          state: 'ready',
          commit: null,
          lock: lock1Sha,
          env: 'python',
          message: 'quentin\'s environment',
          // What the package's contract declares, as the runner read it: kept with his project, so it goes with it.
          contract: {
            lock: lock1Sha,
            found: true,
            problem: null,
            settings: { no_dotenv_env: 'TALLY_NO_DOTENV', optional: [{ env: 'TALLY_KINDS', type: 'choices', default: 'a', label: 'quentin\'s kinds', choices: [{ value: 'a' }, { value: 'b' }] }] },
            settingsProblem: null,
            commands: { scripts: ['quentin-tally'], commands: [{ name: 'tally-show', argv: ['quentin-tally', 'show'], summary: 'Shows quentin\'s tally', writes: false, tables: [], timeout_s: 30 }], exit_codes: { ok: 0 } },
            commandsProblem: null,
          },
        },
        { name: 'tapcount', state: 'ready', commit: null, lock: createHash('sha256').update(tapLock, 'utf8').digest('hex'), env: 'python', message: null },
      ],
    },
  });
  expect(state.status, state.text).toBe(200);
  // He set one of that project's settings: the value and the mark that he saved go with the project.
  const saved = await w.api('PUT', '/api/projects/quentin_tally/settings', { ...as('quentin'), body: { values: { TALLY_KINDS: ['b'] } } });
  expect(saved.status, saved.text).toBe(200);
  expect(db.prepare(`SELECT COUNT(*) AS n FROM project_settings WHERE user_id = '${idFor('quentin')}'`).get()).toEqual({ n: 1 });
  // A value his assistant proposed for it waits, every column filled: it goes with the project.
  db.prepare(
    `INSERT INTO project_setting_proposals (id, user_id, project, name, value, by_whom, run, proposed_at) VALUES ('pq1', '${idFor('quentin')}', 'quentin_tally', 'TALLY_KINDS', 'a', 'assistant', 'run_quentinsrun1', '2026-12-16T10:00:00.000Z')`,
  ).run();
  await project({ ...repository, kind: 'update', commit: '2'.repeat(40), fromCommit: '1'.repeat(40) }, false);
  await project({ ...packages, kind: 'update', lock: lock2, fromLock: lock1Sha }, false);
  // A project a take makes names who offered the tile; quentin's names rosa, as one of hers would.
  db.prepare(`UPDATE workspace_projects SET offered_by = 'Rosa', offered_by_id = '${idFor('rosa')}' WHERE user_id = '${idFor('quentin')}' AND name = 'quentin_tally'`).run();
  // The library: quentin offers his tile, which goes with his project of packages.
  const files = [
    { path: 'index.html', content: '<!doctype html><html><head><meta charset="utf-8"></head><body><p>tally</p></body></html>\n' },
    { path: 'widget.json', content: `${JSON.stringify({ version: 1, title: 'Tally', description: 'Counts what you tap', size: { w: 3, h: 2 }, dataVersion: 1, project: 'quentin_tally' }, null, 2)}\n` },
    { path: 'example.json', content: '{ "count": 3 }\n' },
  ];
  expect((await w.api('PUT', '/api/workspace/offers/todo', { ...runner(token), body: { commit: 'abc1234', files, hash: 'a'.repeat(64) } })).status).toBe(200);
  const shown = await w.api<PreparedOffer>('GET', '/api/library/prepared/todo', as('quentin'));
  const offered = await w.api<LibraryEntryFull>('POST', '/api/library', { ...as('quentin'), body: { widget: 'todo', consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } });
  expect(offered.status, offered.text).toBe(201);
  expect(offered.body.project?.name).toBe('quentin_tally');
  // Every column of his projects and requests holds a value in a row of his, so that the scan sees each go.
  for (const table of ['workspace_projects', 'project_requests']) {
    const rows = db.prepare(`SELECT * FROM ${table} WHERE user_id = '${idFor('quentin')}'`).all() as Record<string, unknown>[];
    expect(new Set(rows.map((r) => r.source)), table).toEqual(new Set(['repository', 'packages']));
    const empty = Object.keys(rows[0]!).filter((column) => rows.every((r) => r[column] === null));
    expect(empty, `${table}: columns no row of quentin's fills`).toEqual([]);
  }
  expect(db.prepare('SELECT project FROM library_versions WHERE entry_id = ?').get(offered.body.id)).toEqual({ project: expect.stringContaining('quentin-tally') });
  // rosa takes another tile of his, with its project, through the product: the offer, her take with
  // the project's packages seen, the project first and the tile after her runner's word. Her tile's
  // origin, her project and her request of that take name him as who offered it.
  const tapFiles = [
    { path: 'index.html', content: '<!doctype html><html><head><meta charset="utf-8"></head><body><p>taps</p></body></html>\n' },
    { path: 'widget.json', content: `${JSON.stringify({ version: 1, title: 'Tap count', description: 'Counts taps', size: { w: 2, h: 2 }, dataVersion: 1, project: 'tapcount' }, null, 2)}\n` },
    { path: 'example.json', content: '{ "taps": 3 }\n' },
  ];
  expect((await w.api('PUT', '/api/workspace/offers/tapcount', { ...runner(token), body: { commit: 'abc1234', files: tapFiles, hash: 'b'.repeat(64) } })).status).toBe(200);
  const tapShown = await w.api<PreparedOffer>('GET', '/api/library/prepared/tapcount', as('quentin'));
  expect(tapShown.body.problems, JSON.stringify(tapShown.body.problems)).toEqual([]);
  const tap = await w.api<LibraryEntryFull>('POST', '/api/library', { ...as('quentin'), body: { widget: 'tapcount', consent: LIBRARY_CONSENT_VERSION, shown: tapShown.body.shown } });
  expect(tap.status, tap.text).toBe(201);
  w.separateUsers('rosa');
  expect((await w.api('PUT', '/api/workspace/secrets', { ...runner(rosaToken), body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
  const rosaEvents = await stream(w, rosaToken);
  const taken = await w.api('POST', `/api/library/${tap.body.id}/take`, { ...as('rosa'), body: { version: tap.body.version, project: tap.body.project!.digest } });
  expect(taken.status, taken.text).toBe(202);
  const apply = await rosaEvents.waitFor((e) => e.event === 'trigger' && (e.data as { type?: string }).type === 'project-apply');
  expect((await w.api('POST', `/api/workspace/projects/requests/${(apply.data as { id: string }).id}/done`, { ...runner(rosaToken), body: { ok: true } })).status).toBe(200);
  const tile = await rosaEvents.waitFor((e) => e.event === 'trigger' && (e.data as { type?: string }).type === 'library-take');
  expect((await w.api('POST', `/api/workspace/triggers/${(tile.data as { id: string }).id}/result`, { ...runner(rosaToken), body: { ok: true, message: '', widget: 'tapcount' } })).status).toBe(200);
  expect(db.prepare(`SELECT ref, author_name, author_id FROM widget_origins WHERE owner_id = '${idFor('rosa')}' AND widget = 'tapcount'`).get()).toEqual({ ref: tap.body.id, author_name: 'Quentin', author_id: idFor('quentin') });
  expect(db.prepare(`SELECT offered_by, offered_by_id FROM workspace_projects WHERE user_id = '${idFor('rosa')}' AND name = 'tapcount'`).get()).toEqual({ offered_by: 'Quentin', offered_by_id: idFor('quentin') });
  // Notes he shows to her, and one of hers, about him, that she shows to him alone.
  const notes = (id: string, title: string) => ({ path: 'x.md', sha: 'a'.repeat(64), id: `p-${id}`, head: { title, kind: 'person' as const, about: '' }, facts: [{ id: `f-${id}`, page: `p-${id}`, date: null, text: `A note of ${title}`, links: [], linksSha: 'b'.repeat(64) }] });
  expect(await server.entryShares.show(idFor('quentin'), idFor('rosa'), null, notes('quentins1', 'Quentin'), ['f-quentins1'])).toBe('ok');
  expect(await server.entryShares.show(idFor('rosa'), idFor('quentin'), null, notes('rosas0001', 'My friend Quentin'), ['f-rosas0001'])).toBe('ok');
  await server.entryShares.answer(idFor('quentin'), idFor('rosa'), 'look');
  expect(await server.entryShares.shownTo(idFor('quentin'))).toHaveLength(1);
  // A new address being proven (a code challenge in memory), a chat attachment waiting, a hold.
  expect((await w.api('POST', '/api/me/address', { ...as('quentin'), body: { address: 'quentin.new@example.org', password: PASSWORD } })).status).toBe(202);
  const upload = await w.request('POST', '/api/chat/uploads', { ...as('quentin'), headers: { 'x-upload-name': 'notes.txt', 'content-type': 'text/plain' }, raw: Buffer.from('some notes') });
  expect(upload.status, await upload.clone().text()).toBe(201);
  holdWorkspace(w.dataDir, idFor('quentin'), 'a test', 60_000, 'account-delete-test');
  // What only the hub's disk holds: the board's history on the hub, a given file, a site, its host name.
  for (const dir of ['hub-history', 'given', 'sites/published/blog']) fs.mkdirSync(path.join(w.dataDir, 'users', idFor('quentin'), dir), { recursive: true });
  fs.writeFileSync(path.join(w.dataDir, 'users', idFor('quentin'), 'given', 'gf_test'), 'a given file');
  fs.writeFileSync(path.join(w.dataDir, 'users', idFor('quentin'), 'sites', 'published', 'blog', 'index.json'), '{}');
  fs.writeFileSync(path.join(w.dataDir, 'site-hosts.json'), JSON.stringify({ version: 1, hosts: [{ host: 'blog.example.net', user: idFor('quentin'), site: 'blog', since: new Date().toISOString() }, { host: 'rosa.example.net', user: idFor('rosa'), site: 'notes', since: new Date().toISOString() }] }));
  // A mail waiting for quentin's address (no mail goes to it but the one that says it was deleted).
  db.prepare("INSERT INTO mail_waiting (kind, code, recipient, ref, subject, body, queued_at, tries, delivering) VALUES ('told', 0, 'Quentin.Gone@example.org', 'abcd1234', 's', 'b', ?, 0, 0)").run(Date.now());
  return { token, rosaToken, tap: tap.body.id };
}

describe('nothing is left', () => {
  it('a person with one of everything, and the page account that goes with them: no row, column or path names them afterwards; rosa keeps everything', async () => {
    world = await createMailWorld({
      config: { registration: 'invite', pages: true, workspaceMode: 'hybrid' },
      hub: { deletionTimes: { logoutMs: 200, syncMs: 50, keepMs: 0, checkpointMs: 50 } },
    });
    const w = world;
    const server = w.hub.context.server!;
    const db = server.db;
    const { tap } = await fixture(w);
    const filled = fillEveryTable(db, 'quentin', new Set(Object.keys(NAMES_NO_ACCOUNT)));
    // The sign-ins through identity providers are among them, and go with the account (ON DELETE CASCADE).
    expect(filled.map((f) => f.table)).toContain('account_identities');
    // Every table that can name an account names quentin now (or was filled), so the scan below sees it go.
    const named = new Set(scanDatabase(db, both('quentin')).map((hit) => hit.split('.')[0]!));
    for (const { table } of filled) named.add(table);
    const uncovered = tableNames(db).filter((t) => !named.has(t) && !Object.hasOwn(NAMES_NO_ACCOUNT, t));
    expect(uncovered, 'tables that hold no row of quentin before the deletion').toEqual([]);
    const rosaBefore = rowsNaming(db, 'rosa', 'quentin');
    // Her place in quentin's list goes with his list: the one row of hers that was in something of his.
    const hisLists = new Set((db.prepare(`SELECT id FROM lists WHERE owner_id = '${idFor('quentin')}'`).all() as { id: string }[]).map((r) => r.id));
    const inHisLists = (rosaBefore.get('list_members') ?? []).filter((row) => !hisLists.has((JSON.parse(row) as { list_id: string }).list_id));
    if (inHisLists.length > 0) rosaBefore.set('list_members', inHisLists);
    else rosaBefore.delete('list_members');
    const rosaFiles = fs.readdirSync(path.join(w.dataDir, 'users', idFor('rosa')), { recursive: true }).map(String).sort();
    // What the database's files must not hold afterwards, in any case.
    // A name that another account's handle or name holds as well ("Club" in "sharedclub") says nothing.
    const others = (db.prepare(`SELECT handle, name FROM users WHERE id NOT IN ('${idFor('quentin')}', '${idFor('quentinclub')}')`).all() as { handle: string; name: string }[]).map((u) => `${u.handle} ${u.name}`.toLowerCase());
    const secrets = (db.prepare(`SELECT id, handle, name, password FROM users WHERE id IN ('${idFor('quentin')}', '${idFor('quentinclub')}')`).all() as { id: string; handle: string; name: string; password: string }[])
      .flatMap((u) => [u.id, u.handle, u.name, u.password])
      .filter((v) => v.length > 0 && !others.some((o) => o.includes(v.toLowerCase())));
    expect(secrets).toEqual(expect.arrayContaining([...both('quentin'), ...both('quentinclub'), 'Quentin']));
    // Their display names, which no row of anybody's may hold afterwards; rosa's rows of the tile she took hold his now.
    const names = (db.prepare(`SELECT name FROM users WHERE id IN ('${idFor('quentin')}', '${idFor('quentinclub')}')`).all() as { name: string }[]).map((u) => u.name).filter((n) => !others.some((o) => o.includes(n.toLowerCase())));
    expect(names).toEqual(expect.arrayContaining(['Quentin']));
    expect(scanDatabase(db, ['Quentin'])).toEqual(expect.arrayContaining(['project_requests.body', 'widget_origins.author_name', 'workspace_projects.offered_by']));

    const deleted = await w.api('DELETE', '/api/me', { as: 'quentin', body: { password: PASSWORD, handle: 'quentin', pageAccounts: ['quentinclub'] } });
    expect(deleted.status, deleted.text).toBe(202);
    expect(deleted.body).toEqual({ deleted: true });
    await server.deletions.settled();
    const mails = await w.mailsTo('quentin.gone@example.org');
    expect(mails.map((m) => m.subject)).toContain('Your Example account was deleted');
    await w.settle();

    expect(scanDatabase(db, both('quentin'))).toEqual([]);
    for (const name of names) expect(scanDatabase(db, [name]), name).toEqual([]);
    for (const { table, rowid } of filled) expect(db.prepare(`SELECT rowid FROM "${table}" WHERE rowid = ?`).get(rowid), `${table} row ${rowid}`).toBeUndefined();
    expect(scanFolder(w.dataDir, both('quentin'))).toEqual([]);
    // rosa keeps every row that named her and not quentin, and every file. Her rows of the tile she
    // took from him (the tile, its project and the request of the take) name the server as who offered it.
    const butTheTake = (rows: Map<string, string[]>) => new Map([...rows].map(([table, list]) => [table, list.filter((row) => !row.includes('tapcount'))] as const).filter(([, list]) => list.length > 0));
    expect(butTheTake(rowsNaming(db, 'rosa', 'quentin'))).toEqual(butTheTake(rosaBefore));
    expect(db.prepare(`SELECT ref, author_name, author_id FROM widget_origins WHERE owner_id = '${idFor('rosa')}' AND widget = 'tapcount'`).get()).toEqual({ ref: tap, author_name: 'Example', author_id: null });
    expect(db.prepare(`SELECT offered_by, offered_by_id FROM workspace_projects WHERE user_id = '${idFor('rosa')}' AND name = 'tapcount'`).get()).toEqual({ offered_by: 'Example', offered_by_id: null });
    const request = db.prepare(`SELECT body FROM project_requests WHERE user_id = '${idFor('rosa')}' AND name = 'tapcount'`).get() as { body: string };
    expect((JSON.parse(request.body) as { take: unknown }).take).toEqual({ entry: tap, version: 1, title: 'Tap count', by: 'Example' });
    // What she sees: her project and her request, and the author of the tile's page.
    const projects = (await w.api('GET', '/api/projects', { as: 'rosa' })).body as ProjectsResponse;
    expect(projects.projects.find((p) => p.name === 'tapcount')).toMatchObject({ offeredBy: 'Example' });
    expect(projects.requests.find((r) => r.name === 'tapcount')).toMatchObject({ take: { entry: tap, title: 'Tap count', by: 'Example' } });
    const manifest = { version: 1, title: 'Tap count', size: { w: 2, h: 2 }, from: { entry: tap, version: 1, by: 'Quentin' } } as unknown as WidgetManifest;
    expect(whosePage(w.hub.context, idFor('rosa'), 'tapcount', manifest).author).toEqual({ kind: 'gallery', name: 'Example' });
    expect(fs.readdirSync(path.join(w.dataDir, 'users', idFor('rosa')), { recursive: true }).map(String).sort()).toEqual(rosaFiles);
    // The page account quentin managed with rosa stays, with rosa alone; rosa's data names no writer now.
    expect(server.accounts.managers(idFor('sharedclub')).map((m) => m.id)).toEqual([idFor('rosa')]);
    expect((await w.hub.context.store.get(idFor('rosa'), 'todo'))?.by).toBeNull();
    // The handle is retired, so taken, and nobody signs in to it.
    expect(server.accounts.handleProblem('quentin')).toBe('taken');
    expect(server.accounts.handleProblem('quentinclub')).toBe('taken');
    expect((await w.browser().api('POST', '/api/session', { login: 'quentin', password: PASSWORD })).status).toBe(401);
    // Once the last mail went, the log is written back and emptied; the files' bytes hold
    // neither the numbers, the handles, the names, the address nor the password's hash, in any case.
    const checkpointed = () => w.log.lastIndexOf('account.checkpoint: the database log is written back and emptied') > Math.max(w.log.lastIndexOf('account.deleted @quentin'), w.log.lastIndexOf('account.deleted @quentinclub'));
    await waitFor(() => (checkpointed() ? true : undefined), 20_000);
    expect(scanRawDatabase(w.dataDir, [...secrets, 'Quentin.Gone@example.org'])).toEqual([]);
  });
});

// --- each part of a deletion ---------------------------------------------------------------------

/** Times short enough for a test; the steps' own waits otherwise. */
const TIMES = { logoutMs: 300, syncMs: 50, keepMs: 0, removeWaitMs: 60_000, inventoryWaitMs: 0 };

/** The steps the hub logged for `user`, in order. */
const stepsOf = (w: MailWorld, user: string) => w.log.filter((line) => line.startsWith(`account.step @${user} `)).map((line) => line.split(' ')[2]);

/** The mails "Your Example account was deleted" to `address`. */
const deletedMails = async (w: MailWorld, address: string) => (await w.mailsTo(address)).filter((m) => /account was deleted|Konto bei Example wurde gelöscht/.test(m.subject));

/** A workspace of the person's own with a board of one tile, `todo`. */
async function ownBoard(w: MailWorld, handle: string): Promise<void> {
  w.hub.context.server!.accounts.moveWorkspace(idFor(handle), 'byo');
  for (const view of ['draft', 'published']) {
    const put = await w.api('PUT', `/api/workspace/snapshot/${view}`, { token: handle, body: { commit: 'abc1234', files: boardFiles({ 'widgets/todo/index.html': '<!doctype html><p>a list</p>' }) } });
    expect(put.status, put.text).toBe(200);
  }
}

/** A person with an address, a board of their own with a tile and its data, a list, a share, a public link and a page account. */
async function someone(w: MailWorld, handle: string, address: string): Promise<void> {
  await w.person(handle, address);
  w.session(handle);
  await ownBoard(w, handle);
  expect((await w.api('PUT', '/api/data/todo', { as: handle, body: { items: 3 } })).status).toBe(200);
  const list = (await w.api('POST', '/api/lists', { as: handle, body: { name: 'Mine' } })).body.id as string;
  expect((await w.api('PUT', '/api/shares/todo', { as: handle, body: { lists: [{ id: list, access: 'view' }], instance: 'view', page: false } })).status).toBe(200);
  expect((await w.api('POST', '/api/shares/todo/public-link', { as: handle })).status).toBe(201);
  expect((await w.api('POST', '/api/page-accounts', { as: handle, body: { handle: `${handle}club`, name: 'Club' } })).status).toBe(201);
}

describe('who deletes, and each refusal', () => {
  it('DELETE /api/me: only the person themselves, from the page, with the password and the handle typed again; nothing is marked by a refusal', async () => {
    world = await createMailWorld({ config: { registration: 'invite', pages: true, admins: ['root'] }, hub: { deletionTimes: TIMES } });
    const w = world;
    const server = w.hub.context.server!;
    await w.person('quentin', 'quentin@example.org');
    await w.person('rosa');
    await w.person('root');
    for (const who of ['quentin', 'rosa', 'root']) w.session(who);
    expect((await w.api('POST', '/api/page-accounts', { as: 'quentin', body: { handle: 'quentinclub', name: 'Club' } })).status).toBe(201);
    expect((await w.api('POST', '/api/page-accounts', { as: 'rosa', body: { handle: 'sharedclub', name: 'Shared' } })).status).toBe(201);
    expect((await w.api('PUT', '/api/page-accounts/sharedclub/managers/quentin', { as: 'rosa' })).status).toBe(200);
    const body = { password: PASSWORD, handle: 'quentin', pageAccounts: ['quentinclub'] };
    // Not signed in; the workspace's token; another origin; no origin.
    expect((await w.api('DELETE', '/api/me', { body })).status).toBe(401);
    expect((await w.api('DELETE', '/api/me', { token: 'quentin', body })).status).toBe(403);
    expect((await w.api('DELETE', '/api/me', { as: 'quentin', body, headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect((await w.api('DELETE', '/api/me', { as: 'quentin', body, noOrigin: true })).status).toBe(403);
    // The handle typed again: the own one, and nobody else's.
    for (const handle of [undefined, 'rosa', 'quentin2', '']) {
      const refused = await w.api('DELETE', '/api/me', { as: 'quentin', body: { ...body, handle } });
      expect(refused.status, String(handle)).toBe(400);
      expect(refused.body.error.code).toBe('handle_mismatch');
    }
    // An administrator is not deleted from the page.
    const admin = await w.api('DELETE', '/api/me', { as: 'root', body: { password: PASSWORD, handle: 'root' } });
    expect([admin.status, admin.body.error.code]).toEqual([409, 'administrator']);
    // The page accounts whose last manager quentin is, named exactly: not the one he shares with rosa.
    for (const named of [undefined, [], ['sharedclub'], ['quentinclub', 'sharedclub'], ['quentinclub', 'otherclub']]) {
      const last = await w.api('DELETE', '/api/me', { as: 'quentin', body: { ...body, pageAccounts: named } });
      expect(last.status, JSON.stringify(named)).toBe(409);
      expect(last.body).toMatchObject({ error: { code: 'last_manager' }, pageAccounts: ['quentinclub'] });
    }
    // A session that acts for a page account.
    expect((await w.api('POST', '/api/session/act-as', { as: 'quentin', body: { handle: 'quentinclub' } })).status).toBe(200);
    const acting = await w.api('DELETE', '/api/me', { as: 'quentin', body });
    expect([acting.status, acting.body.error.code]).toEqual([409, 'acting_as_page']);
    expect((await w.api('DELETE', '/api/session/act-as', { as: 'quentin' })).status).toBe(200);
    // A wrong password counts as a failed sign-in: after five, the sign-in from there waits too.
    const browser = await w.signedIn('quentin');
    for (let i = 0; i < 5; i++) {
      const wrong = await browser.api('DELETE', '/api/me', { ...body, password: 'not the password at all' });
      expect([wrong.status, wrong.body.error.code]).toEqual([401, 'bad_credentials']);
    }
    expect((await browser.api('POST', '/api/session', { login: 'quentin', password: PASSWORD })).status).toBe(429);
    expect((await browser.api('DELETE', '/api/me', body)).status).toBe(429);
    // Nothing was marked, and quentin signs in from elsewhere.
    expect(server.accounts.deletions()).toEqual([]);
    expect(server.accounts.handleProblem('quentin')).toBe('taken');
    expect((await w.browser().api('POST', '/api/session', { login: 'quentin', password: PASSWORD })).status).toBe(200);
    // The one that goes: 202, and the cookie cleared.
    const other = await w.signedIn('quentin');
    const gone = await other.api('DELETE', '/api/me', body);
    expect([gone.status, gone.body]).toEqual([202, { deleted: true }]);
    expect(other.cookies.size).toBe(0);
    // Asked twice (another tab): the session is gone already.
    expect((await w.api('DELETE', '/api/me', { as: 'quentin', body })).status).toBe(401);
  });

  it('DELETE /api/page-accounts/:handle: its only manager deletes a page account alone; one with other managers is refused', async () => {
    world = await createMailWorld({ config: { registration: 'invite', pages: true }, hub: { deletionTimes: TIMES } });
    const w = world;
    const server = w.hub.context.server!;
    await w.person('quentin', 'quentin@example.org');
    await w.person('rosa');
    w.session('quentin');
    w.session('rosa');
    expect((await w.api('POST', '/api/page-accounts', { as: 'quentin', body: { handle: 'quentinclub', name: 'Club' } })).status).toBe(201);
    expect((await w.api('POST', '/api/page-accounts', { as: 'rosa', body: { handle: 'sharedclub', name: 'Shared' } })).status).toBe(201);
    expect((await w.api('POST', '/api/page-accounts', { as: 'rosa', body: { handle: 'rosaclub', name: 'Hers' } })).status).toBe(201);
    expect((await w.api('PUT', '/api/page-accounts/sharedclub/managers/quentin', { as: 'rosa' })).status).toBe(200);
    await ownBoard(w, 'quentin');
    expect((await w.api('PUT', '/api/data/todo', { as: 'quentin', body: { mine: 1 } })).status).toBe(200);
    const del = (handle: string, body: Record<string, unknown>, init: { as?: string; token?: string } = { as: 'quentin' }) => w.api('DELETE', `/api/page-accounts/${handle}`, { ...init, body });
    const refusal = async (answer: Promise<{ status: number; body: any }>) => {
      const res = await answer;
      return [res.status, res.body.error?.code];
    };
    // Only its owner, rosa, who made it, deletes it, and she only alone.
    expect(await refusal(del('sharedclub', { password: PASSWORD, handle: 'sharedclub' }))).toEqual([403, 'not_owner']);
    expect(await refusal(del('sharedclub', { password: PASSWORD, handle: 'sharedclub' }, { as: 'rosa' }))).toEqual([409, 'other_managers']);
    expect(await refusal(del('rosaclub', { password: PASSWORD, handle: 'rosaclub' }))).toEqual([404, 'unknown_page_account']);
    expect(await refusal(del('quentin', { password: PASSWORD, handle: 'quentin' }))).toEqual([404, 'unknown_page_account']);
    expect(await refusal(del('quentinclub', { password: PASSWORD, handle: 'sharedclub' }))).toEqual([400, 'handle_mismatch']);
    expect(await refusal(del('quentinclub', { password: 'not the password at all', handle: 'quentinclub' }))).toEqual([401, 'bad_credentials']);
    expect((await del('quentinclub', { password: PASSWORD, handle: 'quentinclub' }, { token: 'quentin' })).status).toBe(403);
    expect((await w.api('POST', '/api/session/act-as', { as: 'quentin', body: { handle: 'quentinclub' } })).status).toBe(200);
    expect(await refusal(del('quentinclub', { password: PASSWORD, handle: 'quentinclub' }))).toEqual([409, 'acting_as_page']);
    expect((await w.api('DELETE', '/api/session/act-as', { as: 'quentin' })).status).toBe(200);
    expect(server.accounts.deletions()).toEqual([]);

    const gone = await del('quentinclub', { password: PASSWORD, handle: 'quentinclub' });
    expect([gone.status, gone.body]).toEqual([202, { deleted: true }]);
    await server.deletions.settled();
    expect(server.accounts.user(idFor('quentinclub'))).toBeFalsy();
    expect(scanDatabase(server.db, both('quentinclub'))).toEqual([]);
    expect(scanFolder(w.dataDir, both('quentinclub'))).toEqual([]);
    expect(server.accounts.handleProblem('quentinclub')).toBe('taken');
    // quentin and what he has stay; a page account sends no mail.
    expect((await w.api('GET', '/api/me', { as: 'quentin' })).status).toBe(200);
    expect(JSON.parse((await w.hub.context.store.get(idFor('quentin'), 'todo'))!.json)).toEqual({ mine: 1 });
    expect(await deletedMails(w, 'quentin@example.org')).toEqual([]);
    // He is no page account's last manager now: his own deletion names none.
    const own = await w.api('DELETE', '/api/me', { as: 'quentin', body: { password: PASSWORD, handle: 'quentin' } });
    expect(own.status).toBe(202);
  });
});

describe('the order of the steps', () => {
  it('logout to every agent signed in, answered, then every step in its order; the runner is refused afterwards and its board stream ends', async () => {
    // A workspace the server made (made by hand here: no provisioner); only such a one gets `logout`.
    world = await createMailWorld({ config: { registration: 'invite', workspaceMode: 'provisioned' }, hub: { deletionTimes: { ...TIMES, logoutMs: 10_000 } } });
    const w = world;
    const server = w.hub.context.server!;
    await w.person('quentin', 'quentin@example.org');
    w.session('quentin');
    server.accounts.moveWorkspace(idFor('quentin'), 'provisioned');
    const runner = await w.runner('quentin');
    expect((await w.api('PUT', '/api/workspace/agents', { token: 'quentin', body: REPORT })).status).toBe(200);
    const board = await w.shell('quentin');
    const started = Date.now();
    const deleted = await w.api('DELETE', '/api/me', { as: 'quentin', body: { password: PASSWORD, handle: 'quentin' } });
    expect(deleted.status).toBe(202);
    // The mark ended the page's stream at once; the runner gets `logout` for Claude Code, which is
    // signed in, and none for Codex, which is not.
    await board.ended;
    const logout = await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'logout');
    expect(logout.data).toMatchObject({ type: 'logout', agent: 'claude' });
    expect(stepsOf(w, 'quentin')).toEqual([]);
    // The runner answers, with its token, while the deletion waits for it.
    expect(await w.answer('quentin', (logout.data as { id: string }).id, true)).toBe(200);
    await server.deletions.settled();
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(runner.events.filter((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'logout')).toHaveLength(1);
    expect(stepsOf(w, 'quentin')).toEqual(['logout', 'tokens', 'remove', 'database', 'disk', 'memory', 'workspace', 'mailed']);
    expect(w.log).toContain('account.deleted @quentin');
    await runner.ended;
    expect((await w.api('GET', '/api/workspace/triggers', { token: 'quentin' })).status).toBe(401);
    const mail = (await deletedMails(w, 'quentin@example.org'))[0]!;
    expect(mail.text).toContain('Your Example account @quentin and everything in it was deleted, as you asked.');
    expect(mail.text).toContain('The files of your workspace are removed from the server within 7 days.');
  });

  it('a workspace of one\'s own gets no `logout`: nothing of the server reaches into it', async () => {
    world = await createMailWorld({ config: { registration: 'invite', workspaceMode: 'byo' }, hub: { deletionTimes: { ...TIMES, logoutMs: 10_000 } } });
    const w = world;
    const server = w.hub.context.server!;
    await w.person('quentin', 'quentin@example.org');
    w.session('quentin');
    server.accounts.moveWorkspace(idFor('quentin'), 'byo');
    const runner = await w.runner('quentin');
    expect((await w.api('PUT', '/api/workspace/agents', { token: 'quentin', body: REPORT })).status).toBe(200);
    const started = Date.now();
    expect((await w.api('DELETE', '/api/me', { as: 'quentin', body: { password: PASSWORD, handle: 'quentin' } })).status).toBe(202);
    await server.deletions.settled();
    // Not waited for: no trigger went, and the runner was disconnected with its token.
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(runner.events.filter((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'logout')).toEqual([]);
    expect(w.log.filter((line) => line.startsWith('account.logout @quentin'))).toEqual([]);
    expect(stepsOf(w, 'quentin')).toEqual(['logout', 'tokens', 'remove', 'database', 'disk', 'memory', 'workspace', 'mailed']);
    await runner.ended;
    const mail = (await deletedMails(w, 'quentin@example.org'))[0]!;
    expect(mail.text).toContain('Your own workspace is disconnected. Its files are on your computer and stay there until you delete them.');
  });

  it('a runner that does not answer is waited for 30 seconds at most (here shorter); one that is not connected not at all', async () => {
    // Longer than all else a deletion does, the password's hash included, takes on a busy machine: only
    // then does the time tell whether it was waited for.
    const logoutMs = 3000;
    world = await createMailWorld({ config: { registration: 'invite', workspaceMode: 'provisioned' }, hub: { deletionTimes: { ...TIMES, logoutMs } } });
    const w = world;
    const server = w.hub.context.server!;
    expect(DELETION_TIMES.logoutMs).toBe(30_000);
    for (const who of ['quentin', 'olga']) {
      await w.person(who);
      w.session(who);
      server.accounts.moveWorkspace(idFor(who), 'provisioned');
    }
    const runner = await w.runner('quentin');
    expect((await w.api('PUT', '/api/workspace/agents', { token: 'quentin', body: REPORT })).status).toBe(200);
    expect((await w.api('PUT', '/api/workspace/agents', { token: 'olga', body: REPORT })).status).toBe(200);
    let started = Date.now();
    expect((await w.api('DELETE', '/api/me', { as: 'quentin', body: { password: PASSWORD, handle: 'quentin' } })).status).toBe(202);
    await server.deletions.settled();
    expect(Date.now() - started).toBeGreaterThanOrEqual(logoutMs - 10);
    expect(runner.events.some((e) => e.event === 'trigger')).toBe(true);
    started = Date.now();
    expect((await w.api('DELETE', '/api/me', { as: 'olga', body: { password: PASSWORD, handle: 'olga' } })).status).toBe(202);
    await server.deletions.settled();
    expect(Date.now() - started).toBeLessThan(logoutMs - 10);
    expect(w.log.filter((line) => line.startsWith('account.logout @olga'))).toEqual([]);
    expect(server.accounts.user(idFor('quentin'))).toBeFalsy();
    expect(server.accounts.user(idFor('olga'))).toBeFalsy();
  });
});

describe('a hub stopped after each step finishes at its next start', () => {
  for (const step of DELETION_STEPS) {
    it(`stopped after "${step}"`, async () => {
      const config = { registration: 'invite' as const, pages: true, workspaceMode: 'byo' as const };
      const first = await createMailWorld({ config, hub: { deletionTimes: TIMES, deletionAfterStep: (_user, done) => (done === step ? 'stop' : undefined) } });
      world = first;
      await someone(first, 'quentin', 'quentin@example.org');
      await first.runner('quentin');
      expect((await first.api('PUT', '/api/workspace/agents', { token: 'quentin', body: REPORT })).status).toBe(200);
      expect((await first.api('DELETE', '/api/me', { as: 'quentin', body: { password: PASSWORD, handle: 'quentin', pageAccounts: ['quentinclub'] } })).status).toBe(202);
      await first.hub.context.server!.deletions.settled();
      expect(first.hub.context.server!.accounts.deletion(idFor('quentin'))?.step).toBe(step);
      // Stopped there: nobody signs in, nothing of it is served.
      expect((await first.browser().api('POST', '/api/session', { login: 'quentin', password: PASSWORD })).status).toBe(401);
      const before = await deletedMails(first, 'quentin@example.org');
      world = null;
      await first.close();

      const second = await createMailWorld({ config, hub: { deletionTimes: TIMES, dataDir: first.dataDir } as HubOptions });
      world = second;
      const server = second.hub.context.server!;
      await waitFor(() => (server.accounts.deletion(idFor('quentin')) === null && server.accounts.deletion(idFor('quentinclub')) === null ? true : undefined), 10_000);
      await server.deletions.settled();
      // The mail that tells of the deletion names the handle while it waits to be sent (mail_waiting); sent, nothing does.
      await second.settle();
      expect(scanDatabase(server.db, both('quentin'))).toEqual([]);
      expect(scanFolder(second.dataDir, both('quentin'))).toEqual([]);
      // The mail that tells of the deletion went once, from whichever hub got to it.
      expect([...before, ...(await deletedMails(second, 'quentin@example.org'))]).toHaveLength(1);
      expect(server.accounts.handleProblem('quentin')).toBe('taken');
    });
  }
});

describe('the three kinds of workspace, and the provisioner', () => {
  const stands: StandInProvisioner[] = [];
  afterEach(async () => {
    for (const stand of stands.splice(0)) await stand.disconnect();
  });

  /** A hub with a provisioner's socket, ADMIN_MAIL and root as its administrator; the stand-in provisioner connected. */
  async function provisioned(times: Partial<DeletionTimes> = {}): Promise<{ w: MailWorld; stand: StandInProvisioner }> {
    const socket = path.join(await tempDir('hub-delete-prov-'), 'hub.sock');
    world = await createMailWorld({
      config: { registration: 'invite', workspaceMode: 'hybrid', provisionerSocket: socket, port: await freePort(), widgetPort: await freePort(), admins: ['root'], maxWorkspaces: 10 },
      mail: { adminMail: parseAddress('root@example.org') },
      hub: { provisionSyncMs: 0, triggerTimeoutMs: 400, tokenCheckMs: 100, deletionTimes: { ...TIMES, ...times } },
    });
    await world.hub.start();
    await world.person('root');
    world.session('root');
    const out: string[] = [];
    expect(runAdmin(['provisioner-token'], world.hub.config, { out: (line) => out.push(line), err: () => {} })).toBe(0);
    const stand = new StandInProvisioner(socket, out[0]!);
    stands.push(stand);
    expect(await stand.connect()).toBe(200);
    return { w: world, stand };
  }

  /** `handle` signs up with an invitation, in `language`; its workspace is made and its runner reports Claude Code signed in. */
  async function managed(w: MailWorld, stand: StandInProvisioner, handle: string, language: 'en' | 'de' = 'en'): Promise<Browser> {
    const browser = w.browser();
    const invite = w.hub.context.server!.accounts.createInvite(null);
    const address = `${handle}@example.org`;
    expect((await browser.api('POST', '/api/codes', { purpose: 'signup', invite, address, language })).status).toBe(202);
    expect((await browser.api('POST', '/api/codes/current/verify', { code: codeIn((await w.mailsTo(address)).at(-1)) })).status).toBe(200);
    expect((await browser.api('POST', '/api/signup', { handle, name: 'Pia', password: PASSWORD })).status).toBe(201);
    const create = await stand.waitForJob((job) => job.handle === handle && job.type === 'create');
    await stand.steps(create.id);
    expect((await stand.done(create.id, true)).status).toBe(200);
    const token = stand.copy(create.id)!.token!;
    await stream(w, token);
    expect((await w.api('PUT', '/api/workspace/agents', { headers: bearer(token), body: REPORT })).status).toBe(200);
    return browser;
  }

  it('a board on the hub has nothing to remove, and its mail says the first sentence alone', async () => {
    const { w } = await provisioned();
    const server = w.hub.context.server!;
    await w.person('hanna', 'hanna@example.org');
    w.session('hanna');
    server.accounts.moveWorkspace(idFor('hanna'), 'hub');
    expect((await w.api('DELETE', '/api/me', { as: 'hanna', body: { password: PASSWORD, handle: 'hanna' } })).status).toBe(202);
    await server.deletions.settled();
    const mail = (await deletedMails(w, 'hanna@example.org'))[0]!;
    expect(mail.subject).toBe('Your Example account was deleted');
    expect(mail.text).toContain('Your Example account @hanna and everything in it was deleted, as you asked.');
    expect(mail.text).not.toMatch(/workspace/i);
    expect(server.db.prepare("SELECT COUNT(*) AS n FROM workspace_jobs WHERE type = 'remove'").get()).toEqual({ n: 0 });
  });

  it('a workspace the server made: remove, with its volumes\' day from the provisioner\'s inventory in the mail, in the person\'s language', async () => {
    const { w, stand } = await provisioned({ inventoryWaitMs: 60_000 });
    const server = w.hub.context.server!;
    const pia = await managed(w, stand, 'pia', 'de');
    expect((await pia.api('DELETE', '/api/me', { password: PASSWORD, handle: 'pia' })).status).toBe(202);
    const logout = await waitFor(() => w.log.find((line) => line.startsWith('account.logout @pia')), 4000);
    expect(logout).toBe('account.logout @pia claude');
    const remove = await stand.waitForJob((job) => job.handle === 'pia' && job.type === 'remove', 4000);
    expect((await stand.step(remove.id, 'accepted')).status).toBe(200);
    expect((await stand.done(remove.id, true, null, 'Removed.')).status).toBe(200);
    // The step waits for the inventory that names the day the volumes go.
    await server.deletions.settled();
    expect(server.accounts.deletion(idFor('pia'))?.step).toBe('memory');
    const deleteAt = new Date(w.clock.now + 5 * 86_400_000 - 60_000).toISOString();
    const inventory = await stand.inventory({
      machine: 'main',
      workspaces: [{ handle: 'pia', running: false, managed: true, memory: 0, deleteAt }],
      capacity: { maxWorkspaces: 8, workspaces: 0, memoryBudget: '12g', memoryCommitted: 0 },
    });
    expect(inventory.status, inventory.text).toBe(200);
    await waitFor(() => (server.accounts.deletion(idFor('pia')) === null ? true : undefined), 4000);
    const mail = (await deletedMails(w, 'pia@example.org'))[0]!;
    expect(mail.subject).toBe('Dein Konto bei Example wurde gelöscht');
    expect(mail.text).toContain('Die Dateien deines Arbeitsbereichs werden innerhalb von 5 Tagen vom Server entfernt.');
    expect(server.accounts.workspaceRemovals()).toEqual([]);
    expect(server.db.prepare("SELECT COUNT(*) AS n FROM workspace_jobs WHERE handle = 'pia'").get()).toEqual({ n: 0 });
    // The provisioner's own last report of its machine names the volumes it keeps until their day
    // (NAMES_NO_ACCOUNT); its next report after that day does not.
    expect(scanDatabase(server.db, both('pia'))).toEqual(['provisioners.inventory']);
  });

  it('removals off (`invalid_job`): the workspace waits for the administrator, under its own heading with the command, one mail to ADMIN_MAIL, 7 days in the person\'s mail; "Removed" ends it', async () => {
    const { w, stand } = await provisioned();
    const server = w.hub.context.server!;
    const pia = await managed(w, stand, 'pia');
    expect((await pia.api('DELETE', '/api/me', { password: PASSWORD, handle: 'pia' })).status).toBe(202);
    const remove = await stand.waitForJob((job) => job.handle === 'pia' && job.type === 'remove', 4000);
    expect((await stand.done(remove.id, false, 'invalid_job', 'Removals are off (PROVISION_REMOVE).')).status).toBe(200);
    await waitFor(() => (server.accounts.deletion(idFor('pia')) === null ? true : undefined), 4000);
    const mail = (await deletedMails(w, 'pia@example.org'))[0]!;
    expect(mail.text).toContain('The files of your workspace are removed from the server within 7 days.');
    const until = new Date(Date.parse(server.db.prepare('SELECT deleted_at FROM workspace_removals').get()!.deleted_at as string) + 7 * 86_400_000).toISOString().slice(0, 10);
    const told = (await w.mailsTo('root@example.org')).filter((m) => m.subject === 'Example: remove the workspace of the deleted account @pia');
    expect(told).toHaveLength(1);
    expect(told[0]!.text).toContain('On the server: scripts/remove-workspace pia --delete-volumes --no-dump');
    expect(told[0]!.text).toContain(`by ${until}`);
    expect(w.log.some((line) => line.startsWith('account.workspace-waits @pia invalid_job: remove it by hand by '))).toBe(true);
    // The administrators' Accounts: the entry, the one place the handle stays readable; New accounts: the invitation, its account deleted.
    const list = (await w.api<AdminAccountsResponse>('GET', '/api/admin/accounts', { as: 'root' })).body;
    expect(list.removals).toEqual([{ handle: 'pia', deletedAt: expect.any(String), since: expect.any(String), until: expect.stringMatching(new RegExp(`^${until}`)), reason: 'invalid_job', command: 'scripts/remove-workspace pia --delete-volumes --no-dump' }]);
    const invitations = (await w.api<NewAccountsResponse>('GET', '/api/admin/new-accounts', { as: 'root' })).body.invitations;
    expect(invitations.filter((i) => i.state === 'used' && i.account === null)).toHaveLength(1);
    expect(scanDatabase(server.db, both('pia'))).toEqual(['workspace_removals.handle']);
    // Only an administrator says it is removed.
    expect((await w.api('DELETE', '/api/admin/workspace-removals/pia', { as: 'nobody' })).status).toBe(401);
    expect((await w.api('DELETE', '/api/admin/workspace-removals/pia', { token: 'root' })).status).toBe(403);
    const removed = await w.api<AdminAccountsResponse>('DELETE', '/api/admin/workspace-removals/pia', { as: 'root' });
    expect(removed.status).toBe(200);
    expect(removed.body.removals).toEqual([]);
    expect(w.log).toContain('account.workspace-removed @pia by @root');
    expect((await w.api('DELETE', '/api/admin/workspace-removals/pia', { as: 'root' })).status).toBe(404);
    expect(scanDatabase(server.db, both('pia'))).toEqual([]);
    // The handle stays retired.
    expect(server.accounts.handleProblem('pia')).toBe('taken');
  });

  it('a provisioner that does not take the remove in time: the workspace waits for the administrator; it ends the entry when it removes it after all', async () => {
    const { w, stand } = await provisioned({ removeWaitMs: 60 * 60_000 });
    const server = w.hub.context.server!;
    const pia = await managed(w, stand, 'pia');
    await stand.disconnect();
    expect((await pia.api('DELETE', '/api/me', { password: PASSWORD, handle: 'pia' })).status).toBe(202);
    await server.deletions.settled();
    expect(server.accounts.deletion(idFor('pia'))?.step).toBe('memory');
    w.clock.advance(60 * 60_000 + 1);
    await waitFor(() => (server.accounts.deletion(idFor('pia')) === null ? true : undefined), 4000);
    expect(server.accounts.workspaceRemovals().map((r) => [r.handle, r.reason])).toEqual([['pia', 'no_provisioner']]);
    // The provisioner comes back and removes it: the entry goes by itself.
    const again = new StandInProvisioner(stand.socketPath, stand.token);
    stands.push(again);
    expect(await again.connect()).toBe(200);
    const remove = await again.waitForJob((job) => job.handle === 'pia' && job.type === 'remove', 4000);
    expect((await again.step(remove.id, 'accepted')).status).toBe(200);
    const done = await again.done(remove.id, true, null, 'Removed.');
    expect(done.status, done.text).toBe(200);
    await waitFor(() => (server.accounts.workspaceRemovals().length === 0 ? true : undefined), 4000);
    expect(w.log).toContain('account.workspace-removed @pia: the provisioner removed it after all');
    // Once the mails went (the person's, and the one to ADMIN_MAIL), nothing names pia.
    await w.settle();
    expect(scanDatabase(server.db, both('pia'))).toEqual([]);
  });

  it('no provisioner at all (PROVISIONER_SOCKET not set): a workspace made by hand waits for the administrator; without ADMIN_MAIL the log says so', async () => {
    world = await createMailWorld({ config: { registration: 'invite', admins: ['root'] }, hub: { deletionTimes: TIMES } });
    const w = world;
    const server = w.hub.context.server!;
    await w.person('pia', 'pia@example.org');
    w.session('pia');
    expect(server.accounts.user(idFor('pia'))?.workspaceMode).toBe('provisioned');
    await w.runner('pia');
    expect((await w.api('DELETE', '/api/me', { as: 'pia', body: { password: PASSWORD, handle: 'pia' } })).status).toBe(202);
    await server.deletions.settled();
    expect(server.accounts.workspaceRemovals().map((r) => [r.handle, r.reason])).toEqual([['pia', 'no_provisioner']]);
    expect(w.log).toContain('mail.no-admin-mail workspace-removal @pia');
    expect((await deletedMails(w, 'pia@example.org'))[0]!.text).toContain('within 7 days');
    // The entry's command (scripts/remove-workspace) revokes the token with the admin CLI: for the
    // deleted account that ends well, so the script does not say "the old one may still work".
    const said: string[] = [];
    const quiet = { out: (line: string) => said.push(line), err: (line: string) => said.push(line) };
    expect(runAdmin(['revoke-token', 'pia'], w.hub.config, quiet)).toBe(0);
    expect(said.join('\n')).toContain('"pia" was deleted; its workspace token ended with it, nothing to revoke.');
    expect(runAdmin(['revoke-token', 'nobody'], w.hub.config, quiet)).toBe(1);
    // One whose workspace was never made has nothing to remove.
    await w.person('ida', 'ida@example.org');
    w.session('ida');
    expect((await w.api('DELETE', '/api/me', { as: 'ida', body: { password: PASSWORD, handle: 'ida' } })).status).toBe(202);
    await server.deletions.settled();
    expect(server.accounts.workspaceRemovals().map((r) => r.handle)).toEqual(['pia']);
    expect((await deletedMails(w, 'ida@example.org'))[0]!.text).not.toMatch(/workspace/i);
  });
});

describe('a retired handle', () => {
  it('is taken by nobody: not by a sign-up, an invitation, a page account or the admin CLI; free again after 12 months', async () => {
    world = await createMailWorld({ config: { registration: 'open', pages: true, workspaceMode: 'byo' }, hub: { deletionTimes: TIMES } });
    const w = world;
    const server = w.hub.context.server!;
    await w.person('quentin', 'quentin@example.org');
    await w.person('rosa');
    w.session('quentin');
    w.session('rosa');
    expect((await w.api('DELETE', '/api/me', { as: 'quentin', body: { password: PASSWORD, handle: 'quentin' } })).status).toBe(202);
    // Taken from the mark on, before the row went.
    expect(server.accounts.handleProblem('quentin')).toBe('taken');
    await server.deletions.settled();
    expect(server.accounts.user(idFor('quentin'))).toBeFalsy();
    expect(server.accounts.handleProblem('quentin')).toBe('taken');
    // A sign-up with the same address may come back, under another handle.
    const browser = w.browser();
    expect((await browser.api('POST', '/api/codes', { purpose: 'signup', address: 'quentin@example.org', language: 'en' })).status).toBe(202);
    expect((await browser.api('POST', '/api/codes/current/verify', { code: codeIn((await w.mailsTo('quentin@example.org')).at(-1)) })).status).toBe(200);
    expect((await browser.api('GET', '/api/signup/handle?handle=quentin')).body).toMatchObject({ available: false, problem: 'taken' });
    const taken = await browser.api('POST', '/api/signup', { handle: 'quentin', name: 'Q', password: PASSWORD, language: 'en' });
    expect(taken.status).toBe(409);
    expect((await browser.api('POST', '/api/signup', { handle: 'quentin2', name: 'Q', password: PASSWORD, language: 'en' })).status).toBe(201);
    expect(server.accounts.acceptInvite(server.accounts.createInvite(null), { handle: 'quentin', name: 'Q', password: 'x' })).toMatchObject({ ok: false });
    expect((await w.api('POST', '/api/page-accounts', { as: 'rosa', body: { handle: 'quentin', name: 'Q' } })).status).toBe(409);
    expect(runAdmin(['page-account', 'quentin', '--manager', 'rosa'], w.hub.config, { out: () => {}, err: () => {} })).not.toBe(0);
    // The hash, not the handle, is what stays; after 12 months it goes and the handle is free.
    expect(server.db.prepare('SELECT hash FROM retired_handles').all()).toEqual([{ hash: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    expect(fs.readFileSync(path.join(w.dataDir, RETIRED_FILE), 'utf8')).toMatch(/^[0-9a-f]{64} \d{4}-\d\d-\d\dT[0-9:.]+Z\n$/);
    const year = new Date(Date.now() - RETIRED_KEEP_MS - 60_000).toISOString();
    server.db.prepare('UPDATE retired_handles SET retired_at = ?').run(year);
    fs.writeFileSync(path.join(w.dataDir, RETIRED_FILE), '');
    server.accounts.prune();
    expect(server.db.prepare('SELECT COUNT(*) AS n FROM retired_handles').get()).toEqual({ n: 0 });
    expect(server.accounts.handleProblem('quentin')).toBeNull();
  });

  it('an account that a database restored from a backup brings back is deleted again at the start, without a second mail', async () => {
    const config = { registration: 'invite' as const, pages: true, workspaceMode: 'byo' as const };
    const first = await createMailWorld({ config, hub: { deletionTimes: TIMES } });
    world = first;
    await someone(first, 'quentin', 'quentin@example.org');
    const backup = path.join(await tempDir('hub-delete-backup-'), 'hub.sqlite');
    first.hub.context.server!.db.exec(`VACUUM INTO '${backup}'`);
    expect((await first.api('DELETE', '/api/me', { as: 'quentin', body: { password: PASSWORD, handle: 'quentin', pageAccounts: ['quentinclub'] } })).status).toBe(202);
    await first.hub.context.server!.deletions.settled();
    expect(await deletedMails(first, 'quentin@example.org')).toHaveLength(1);
    world = null;
    await first.close();
    // The database alone comes back from the backup, from before the deletion.
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(path.join(first.dataDir, `hub.sqlite${suffix}`), { force: true });
    fs.copyFileSync(backup, path.join(first.dataDir, 'hub.sqlite'));
    const second = await createMailWorld({ config, hub: { deletionTimes: TIMES, dataDir: first.dataDir } as HubOptions });
    world = second;
    const server = second.hub.context.server!;
    expect(second.log.some((line) => line.startsWith('account.restored @quentin: its handle is retired') && line.includes('@quentinclub'))).toBe(true);
    // Marked before the hub served anything: nobody signs in.
    expect((await second.browser().api('POST', '/api/session', { login: 'quentin', password: PASSWORD })).status).toBe(401);
    await waitFor(() => (server.accounts.deletions().length === 0 ? true : undefined), 10_000);
    expect(server.accounts.user(idFor('quentin'))).toBeFalsy();
    expect(server.accounts.user(idFor('quentinclub'))).toBeFalsy();
    await second.settle();
    expect(scanDatabase(server.db, both('quentin'))).toEqual([]);
    expect(scanFolder(second.dataDir, both('quentin'))).toEqual([]);
    expect(await deletedMails(second, 'quentin@example.org')).toEqual([]);
  });
});

describe('several processes: the admin CLI is the other one', () => {
  /** The admin CLI's delete-account, with what is typed at its question. */
  async function cli(w: MailWorld, typed: string, ...args: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runDeleteAccount(args, w.hub.config, { out: (line) => out.push(line), err: (line) => err.push(line), in: () => `${typed}\n` }, { waitMs: 5_000, pollMs: 20 });
    return { code, out, err };
  }

  it('delete-account refuses an unknown handle, an administrator, a last manager without --with-page-accounts and a handle typed wrong; nothing is marked', async () => {
    world = await createMailWorld({ config: { registration: 'invite', pages: true, admins: ['root'] }, hub: { deletionTimes: TIMES } });
    const w = world;
    const server = w.hub.context.server!;
    await w.person('quentin', 'quentin@example.org');
    await w.person('root');
    w.session('quentin');
    expect((await w.api('POST', '/api/page-accounts', { as: 'quentin', body: { handle: 'quentinclub', name: 'Club' } })).status).toBe(201);
    expect(await cli(w, 'nobody', 'nobody')).toMatchObject({ code: 1, err: ['Failed: there is no account "nobody"'] });
    expect((await cli(w, 'root', 'root')).err.join('\n')).toContain('Refused: "root" is named in ADMINS');
    const last = await cli(w, 'quentin', 'quentin');
    expect(last.code).toBe(1);
    expect(last.err.join('\n')).toContain('the last manager of the page accounts quentinclub');
    const typo = await cli(w, 'quentn', 'quentin', '--with-page-accounts');
    expect(typo.code).toBe(1);
    expect(typo.err.at(-1)).toBe('The handle did not match: nothing was deleted.');
    expect(await cli(w, '', '--with-page-accounts')).toMatchObject({ code: 2 });
    expect(server.accounts.deletions()).toEqual([]);
    expect((await w.api('GET', '/api/me', { as: 'quentin' })).status).toBe(200);
  });

  it('the CLI marks; at once nothing of the account is served by the running hub, which finds the mark by itself and finishes; a suspended person too', async () => {
    // syncMs 0: the hub looks at the marks only when told, so that the moment between is seen.
    world = await createMailWorld({ config: { registration: 'invite', pages: true, workspaceMode: 'byo' }, hub: { deletionTimes: { ...TIMES, syncMs: 0 } } });
    const w = world;
    const server = w.hub.context.server!;
    await someone(w, 'quentin', 'quentin@example.org');
    await w.person('rosa');
    w.session('rosa');
    const link = server.db.prepare(`SELECT hash FROM public_links WHERE owner_id = '${idFor('quentin')}'`).get() as { hash: string };
    expect(link).toBeTruthy();
    const board = await w.shell('quentin');
    const runner = await w.runner('quentin');
    const before = await cli(w, 'quentin', 'quentin', '--with-page-accounts');
    // The CLI waited, and the hub did not look: it says so.
    expect(before.code).toBe(0);
    // True of the place in MAX_ACCOUNTS; quentin's board is on the hub.
    expect(before.out[0]).toBe('Marked "quentin", "quentinclub" as being deleted: nobody signs in to it any more, and its place in MAX_ACCOUNTS is free.');
    expect(before.out.at(-1)).toMatch(/^The hub has not finished deleting "quentin", "quentinclub" yet\. Is it running\?/);
    const users: string[] = [];
    expect(runAdmin(['users'], w.hub.config, { out: (line) => users.push(line), err: () => {} })).toBe(0);
    expect(users.find((line) => line.includes('quentin '))).toContain('[being deleted]');
    // Every check asks the database: what the CLI marked is gone for the running hub at once.
    expect((await w.browser().api('POST', '/api/session', { login: 'quentin', password: PASSWORD })).status).toBe(401);
    expect((await w.api('GET', '/api/me', { as: 'quentin' })).status).toBe(401);
    expect((await w.api('GET', '/api/workspace/triggers', { token: 'quentin' })).status).toBe(401);
    expect((await w.api('GET', '/api/shared', { as: 'rosa' })).text).not.toContain('quentin');
    expect(server.accounts.suspended(idFor('quentin'))).toBe(true);
    expect(server.accounts.accountCounts()).toEqual({ accounts: 1, persons: 1 });
    // The hub's next look: the streams end, and the steps run.
    server.deletions.sync();
    await board.ended;
    await server.deletions.settled();
    await runner.ended;
    expect(server.accounts.deletions()).toEqual([]);
    await w.settle();
    expect(scanDatabase(server.db, both('quentin'))).toEqual([]);
    expect(scanFolder(w.dataDir, both('quentin'))).toEqual([]);
    expect(await w.hub.context.store.get(idFor('rosa'), 'todo')).toBeNull();
    const mail = (await deletedMails(w, 'quentin@example.org'))[0]!;
    expect(mail.text).toContain('Your Example account @quentin and everything in it was deleted by the person who runs Example.');
    // A suspended person is deleted by the CLI too.
    expect(runAdmin(['suspend', 'rosa'], w.hub.config, { out: () => {}, err: () => {} })).toBe(0);
    expect(readTakedowns(w.dataDir).entries.get(`account ${idFor('rosa')}`)?.down).toBe(true);
    const marked = cli(w, 'rosa', 'rosa');
    await new Promise((resolve) => setTimeout(resolve, 50));
    server.deletions.sync();
    const done = await marked;
    expect(done.code).toBe(0);
    expect(done.out.at(-1)).toMatch(/^Deleted "rosa"\./);
    expect(server.accounts.user(idFor('rosa'))).toBeFalsy();
    // The record of takedowns keeps no handle of a deleted account.
    expect(readTakedowns(w.dataDir).entries.has('account rosa')).toBe(false);
  });
});

describe('a deletion frees its place among the accounts left at once', () => {
  /** What anyone is told about the places left. */
  const left = async (w: MailWorld) => (await w.browser().api('GET', '/api/signin/options')).body.accountsLeft as number | null;

  async function openSignUp(w: MailWorld, address: string, handle: string): Promise<Browser> {
    const browser = w.browser();
    const started = await browser.api('POST', '/api/codes', { purpose: 'signup', address, language: 'en' });
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    expect((await browser.api('POST', '/api/codes/current/verify', { code: codeIn((await w.mailsTo(address)).at(-1)) })).status).toBe(200);
    expect((await browser.api('POST', '/api/signup', { handle, name: handle.toUpperCase(), password: PASSWORD, language: 'en' })).status).toBe(201);
    return browser;
  }

  it('a person\'s place in accountsLeft before the later steps ran, a page account\'s in MAX_ACCOUNTS; a suspended person keeps the place; a sign-up refused for lack of room goes right after', async () => {
    // Every deletion stops right after its mark: what follows is the mark's alone.
    world = await createMailWorld({
      config: { registration: 'open', workspaceMode: 'byo', pages: true, maxAccounts: 4, maxPeople: 2 },
      hub: { deletionTimes: TIMES, deletionAfterStep: (_user, step) => (step === 'marked' ? 'stop' : undefined) },
    });
    const w = world;
    const server = w.hub.context.server!;
    const alice = await openSignUp(w, 'alice@example.org', 'alice');
    const bob = await openSignUp(w, 'bob@example.org', 'bob');
    expect(await left(w)).toBe(0);
    expect((await bob.api('POST', '/api/page-accounts', { handle: 'bobclub', name: 'Club' })).status).toBe(201);
    expect((await alice.api('POST', '/api/page-accounts', { handle: 'aliceclub', name: 'Club' })).status).toBe(201);
    expect((await alice.api('POST', '/api/page-accounts', { handle: 'alicetwo', name: 'Two' })).body.error.code).toBe('accounts_full');
    // carol finds no room.
    const refused = await w.browser().api('POST', '/api/codes', { purpose: 'signup', address: 'carol@example.org', language: 'en' });
    expect([refused.status, refused.body.error.code]).toEqual([409, 'accounts_full']);
    // A suspended person keeps the place.
    expect(runAdmin(['suspend', 'alice'], w.hub.config, { out: () => {}, err: () => {} })).toBe(0);
    expect(await left(w)).toBe(0);
    // bob's deletion begins, with his page account; its later steps have not run.
    expect((await bob.api('DELETE', '/api/me', { password: PASSWORD, handle: 'bob', pageAccounts: ['bobclub'] })).status).toBe(202);
    await server.deletions.settled();
    expect(server.accounts.user(idFor('bob'))).toBeTruthy();
    expect(server.accounts.user(idFor('bobclub'))).toBeTruthy();
    expect(await left(w)).toBe(1);
    expect(server.accounts.accountCounts()).toEqual({ accounts: 2, persons: 1 });
    // carol now gets in, and her page account takes the place bobclub left in MAX_ACCOUNTS.
    const carol = await openSignUp(w, 'carol@example.org', 'carol');
    expect(await left(w)).toBe(0);
    expect((await carol.api('POST', '/api/page-accounts', { handle: 'carolclub', name: 'Club' })).status).toBe(201);
    expect((await carol.api('POST', '/api/page-accounts', { handle: 'caroltwo', name: 'Two' })).body.error.code).toBe('accounts_full');
  });
});

// --- the terms of use ---------------------------------------------------------------------------

describe('the terms of use and an account that is deleted', () => {
  const TERMS = '# Terms of use\n\nEach person answers for what they do here.\n';

  /** A terms file outside the data folder, and the hash the hub keeps of it. */
  async function termsFile(): Promise<{ file: string; hash: string }> {
    const file = path.join(await tempDir('hub-terms-'), 'terms.md');
    fs.writeFileSync(file, TERMS);
    return { file, hash: createHash('sha256').update(TERMS).digest('hex') };
  }

  it('an account that accepted the terms is deleted: nothing of the acceptance is left, neither by the handle nor by the hash of the text', async () => {
    const { file, hash } = await termsFile();
    world = await createMailWorld({ config: { registration: 'invite', pages: true, workspaceMode: 'byo', admins: ['root'], termsFile: file }, hub: { deletionTimes: TIMES } });
    const w = world;
    const server = w.hub.context.server!;
    await someone(w, 'quentin', 'quentin@example.org');
    await w.person('root');
    w.session('root');
    expect((await w.api('POST', '/api/me/terms', { as: 'quentin', body: { terms: hash } })).status).toBe(200);
    expect(server.accounts.termsAccepted(idFor('quentin'))).toEqual({ hash, at: expect.any(String) });
    // quentin alone accepted: the hash is in his row and nowhere else; the administrators' list names root alone.
    expect(scanDatabase(server.db, [hash])).toEqual(['users.terms_hash']);
    const list = async () => (await w.api('GET', '/api/admin/accounts', { as: 'root' })).body.terms;
    expect(await list()).toEqual({ count: 1, people: [{ handle: 'root', name: 'Root' }] });

    const deleted = await w.api('DELETE', '/api/me', { as: 'quentin', body: { password: PASSWORD, handle: 'quentin', pageAccounts: ['quentinclub'] } });
    expect(deleted.status, deleted.text).toBe(202);
    await server.deletions.settled();
    await w.settle();
    expect(server.accounts.deletions()).toEqual([]);
    expect(scanDatabase(server.db, both('quentin'))).toEqual([]);
    expect(scanDatabase(server.db, [hash])).toEqual([]);
    expect(scanFolder(w.dataDir, both('quentin'))).toEqual([]);
    expect(scanFolder(w.dataDir, [hash])).toEqual([]);
    expect(server.accounts.termsAccepted(idFor('quentin'))).toBeNull();
    expect(await list()).toEqual({ count: 1, people: [{ handle: 'root', name: 'Root' }] });
  });

  it('an account being deleted is for the terms what a suspended one is, from its mark on: no notice, and not on the administrators\' list', async () => {
    const { file, hash } = await termsFile();
    // Every deletion stops right after its mark: what follows is the mark's alone.
    world = await createMailWorld({
      config: { registration: 'invite', pages: true, workspaceMode: 'byo', admins: ['root'], termsFile: file },
      hub: { deletionTimes: TIMES, deletionAfterStep: (_user, step) => (step === 'marked' ? 'stop' : undefined) },
    });
    const w = world;
    const server = w.hub.context.server!;
    for (const handle of ['root', 'cleo', 'dora']) {
      await w.person(handle);
      w.session(handle);
    }
    const list = async () => (await w.api('GET', '/api/admin/accounts', { as: 'root' })).body.terms;
    const [root, cleo, dora] = [
      { handle: 'root', name: 'Root' },
      { handle: 'cleo', name: 'Cleo' },
      { handle: 'dora', name: 'Dora' },
    ];
    expect(await list()).toEqual({ count: 3, people: [cleo, dora, root] });
    expect((await w.api('GET', '/api/me', { as: 'cleo' })).body.terms).toBe('new');

    expect((await w.api('DELETE', '/api/me', { as: 'cleo', body: { password: PASSWORD, handle: 'cleo' } })).status).toBe(202);
    await server.deletions.settled();
    expect(server.accounts.deletion(idFor('cleo'))).toBeTruthy();
    expect(server.accounts.user(idFor('cleo'))).toBeTruthy();
    expect(await list()).toEqual({ count: 2, people: [dora, root] });
    expect(server.accounts.personsWithoutTerms(hash, 50)).toEqual({ count: 2, people: [dora, root] });
    expect((await w.api('GET', '/api/me', { as: 'cleo' })).status).toBe(401);
    expect((await w.api('POST', '/api/me/terms', { as: 'cleo', body: { terms: hash } })).status).toBe(401);
    // A suspended person is left out the same way.
    server.accounts.setSuspended(idFor('dora'), true);
    expect(await list()).toEqual({ count: 1, people: [root] });
  });
});
