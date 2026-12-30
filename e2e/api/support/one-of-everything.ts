// Two people who share a server: quentin, of whom it keeps one of everything that it can keep of an account,
// and rosa, with whom he shares much of it. For what is left of him once he is gone (entry/deletion-traces.test.ts).
//
// Most of it is made as people make it. What is left, a row in every table that can name an account, is
// filled in from the tables themselves (fillEveryTable), so that a table of tomorrow is not forgotten.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { boardFiles, REPORT } from './board.ts';
import { pair, putView } from './hub-board.ts';
import { PASSWORD, type MailWorld } from './mail-world.ts';
import { notePage, notesWorkspace } from './notes-workspace.ts';
import { idFor } from './numbers.ts';
import { runnerKey } from './runner-key.ts';
import { invite } from './sign-up.ts';
import { both, columnsWith, tablesOf } from './traces.ts';
import { LIBRARY_CONSENT_VERSION } from './types.ts';
import { waitFor } from './wait.ts';
import type { RequestInit } from './world.ts';

/** What is kept on purpose, and what names no account at all: tables that nothing is filled into, each with its reason. */
export const NAMES_NO_ACCOUNT: Record<string, string> = {
  gallery_ideas: 'the ideas of the galleries the hub follows: a gallery\'s, nobody\'s on this server',
  gallery_refusals: 'the same galleries\' ideas the hub refused',
  gallery_marks: 'an administrator\'s marks on a gallery\'s ideas',
  gallery_projects: 'the projects of packages of the galleries the hub follows: a gallery\'s, nobody\'s on this server',
  gallery_project_refusals: 'the same galleries\' projects the hub refused',
  gallery_project_marks: 'an administrator\'s marks on a gallery\'s projects',
  gallery_looks: 'the looks of the galleries the hub follows: a gallery\'s, nobody\'s on this server',
  gallery_look_refusals: 'the same galleries\' looks the hub refused',
  gallery_look_marks: 'an administrator\'s marks on a gallery\'s looks, and how often each was taken',
  gallery_sources: 'the galleries the hub follows',
  gallery_account: 'the hub\'s own account at the gallery\'s host: its login there and when it was last asked',
  library_starters: 'the build\'s starters, and whether an administrator hid one',
  passkey_server: 'the server\'s own values for passkeys',
  hub_settings: 'the one row of what administrators set for the server in the page; it names nobody',
  models: 'the AI models of the server; whom one is given to and who spent what are tables of their own',
  model_computers: 'the computers that have some of them, by the name that each says it has; who made the code is model_codes\'',
  model_paid: 'what a paid model is asked with, what it costs, and the limit for each account',
  model_key: 'the server\'s own key to the provider of paid models',
  telegram_offset: 'where the bot\'s updates go on',
  provisioners: 'the provisioners\' machines and tokens; the inventory is the provisioner\'s own report of its machine, which names a removed workspace while its volumes wait for their day, replaced by its next report every 5 minutes',
  open_signups: 'HMACs of a client and an address, kept 24 hours to count sign-ups; they name nobody',
  retired_handles: 'the retired handle as an HMAC, kept on purpose',
  account_deletions: 'the deletion\'s mark itself, which goes at the end of the deletion',
  workspace_removals: 'the entry of a workspace that waits to be removed, kept on purpose until an administrator says it is removed',
  invites: 'filled above: the invitation the account accepted and one it made',
  mail_waiting: 'filled above: a mail waiting for the account\'s address',
  tile_library_files: 'the scripts the hub fetched from the two code hosts, by their path there; which account names one is tile_library_names\', which goes with the account, and a file nobody names any more goes at the collector\'s next round',
  tile_library_parts: 'what such a script names in turn, by path at its host: nobody\'s',
  tile_library_hub_days: 'what the hub fetched in a day, everyone\'s together; an account\'s deletion does not lower it',
  oauth_clients: 'the apps as they identified themselves to the hub\'s authorization server; an app names no account, and goes when no grant names it',
};

/** Columns that name an account by their name, besides a foreign key to `users`. */
const NAMES_AN_ACCOUNT = /^(user_id|owner_id|person_id|manager_id|account_id|created_by|made_by|offered_by|author|author_id|used_by|handle|acting_as)$/;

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

const columnsOf = (db: DatabaseSync, table: string) => db.prepare('SELECT * FROM pragma_table_info(?)').all(table) as unknown as Column[];
const foreignKeysOf = (db: DatabaseSync, table: string) => db.prepare('SELECT * FROM pragma_foreign_key_list(?)').all(table) as unknown as ForeignKey[];

/**
 * Gives `handle` a row in every table that names an account and has none of it yet: a column named
 * for an account, or a foreign key to `users`, gets the account's number, and `handle` the handle; a foreign key to another table the
 * row of that table that is the account's; a CHECK of a list of values its first; the rest a value
 * of its type. Returns the rows it made, as table and rowid. Tables in `skip` are left alone.
 */
export function fillEveryTable(db: DatabaseSync, handle: string, skip: ReadonlySet<string>): { table: string; rowid: number }[] {
  const made: { table: string; rowid: number }[] = [];
  const tables = tablesOf(db);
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
    if (columnsWith(db, both(handle)).some((hit) => hit.startsWith(`${table}.`))) continue;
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

export interface TwoPeople {
  /** The tile in the server's library that quentin made and rosa took. */
  tap: string;
  quentin: string;
  rosa: string;
}

export async function twoPeople(world: MailWorld): Promise<TwoPeople> {
  const does = async (status: number, method: string, url: string, init: RequestInit): Promise<any> => {
    const answer = await world.api(method, url, init);
    if (answer.status !== status) throw new Error(`${method} ${url} answered ${answer.status} ${answer.text}`);
    return answer.body;
  };
  const his = (body?: unknown) => ({ as: 'quentin', body });
  const hers = (body?: unknown) => ({ as: 'rosa', body });
  await world.person('quentin', 'Quentin.Gone@example.org');
  await world.person('rosa', 'rosa@example.org');
  // The invitation that he accepted is there already; one that he made while he was an administrator.
  await invite(world);
  world.db.prepare('UPDATE invites SET made_by = ? WHERE used_by IS NULL').run(idFor('quentin'));
  // The code for a computer at home, which he made then too, and what each of them has of a model of the server.
  world.db.prepare("INSERT INTO model_codes (code, made_by, ends) VALUES ('a hash', ?, '9999-01-01T00:00:00.000Z')").run(idFor('quentin'));
  const model = world.db.prepare("INSERT INTO models (has, for_chosen, added_at) VALUES ('provider', 1, '2026-12-01T00:00:00.000Z')").run().lastInsertRowid;
  for (const handle of ['quentin', 'rosa']) {
    world.db.prepare("INSERT INTO model_people (model, account, given_at) VALUES (?, ?, '2026-12-01T00:00:00.000Z')").run(model, idFor(handle));
    world.db.prepare("INSERT INTO model_spent (model, account, month, spent) VALUES (?, ?, '2026-12', 1)").run(model, idFor(handle));
  }
  // Each has a computer of their own.
  const [quentin, rosa] = [await ownBoard(world, 'quentin', '<!doctype html><p>a list of things</p>'), await ownBoard(world, 'rosa', '<!doctype html><p>a board of her own</p>')];
  for (const token of [quentin, rosa]) await does(200, 'PUT', '/api/workspace/agents', { token, body: REPORT });
  // Separate users and a key, so that files can be attached and secrets reported.
  for (const [handle, token] of [['quentin', quentin], ['rosa', rosa]] as const) {
    await world.separateUsers(handle);
    await does(200, 'PUT', '/api/workspace/secrets', { token, body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } });
  }
  await does(200, 'PUT', '/api/workspace/usage', { token: quentin, body: { files: 1, database: 1, limit: 100, over: false } });
  // They share both ways, by lists and by name; he changes hers, with a longer first version, whose bytes would name him.
  const mine = (await does(201, 'POST', '/api/lists', his({ name: 'Mine' }))).id;
  await does(200, 'PUT', `/api/lists/${mine}/members/rosa`, his());
  const friends = (await does(201, 'POST', '/api/lists', hers({ name: 'Friends' }))).id;
  await does(200, 'PUT', `/api/lists/${friends}/members/quentin`, hers());
  await does(200, 'PUT', '/api/shares/todo', his({ lists: [{ id: mine, access: 'edit' }], instance: 'view', page: true }));
  await does(200, 'PUT', '/api/shares/todo', hers({ lists: [{ id: friends, access: 'edit' }], instance: false }));
  await does(200, 'PUT', '/api/shares/todo/people/rosa', his({ access: 'view' }));
  await does(200, 'PUT', '/api/shares/todo/people/quentin', hers({ access: 'view' }));
  await does(200, 'PUT', '/api/data/todo', his({ mine: true }));
  await does(200, 'PUT', '/api/shared/rosa/todo/data', his({ written: 'by her friend, at first at much greater length than in the end' }));
  await does(200, 'PUT', '/api/shared/rosa/todo/data', his({ written: 'by her friend' }));
  // Each wishes for something in the other's.
  await does(201, 'POST', '/api/wishes', his({ owner: 'rosa', widget: 'todo', text: 'Room for what Quentin brings' }));
  await does(201, 'POST', '/api/wishes', hers({ owner: 'quentin', widget: 'todo', text: 'Larger letters' }));
  await does(201, 'POST', '/api/shares/todo/public-link', his());
  await does(200, 'PUT', '/api/me/page', his({ enabled: true }));
  await does(200, 'PUT', '/api/me/embed-hosts', his({ hosts: ['quentin.example.net'] }));
  await does(201, 'POST', '/api/widgets/todo/push-address', his());
  await does(201, 'POST', '/api/sources', his({ name: 'quentin-repo', widgets: ['todo'], sites: [], place: true, ends: null }));
  // A page account that he alone manages, and one that is hers, which he manages with her.
  await does(201, 'POST', '/api/page-accounts', his({ handle: 'quentinclub', name: 'Club' }));
  await does(201, 'POST', '/api/page-accounts', hers({ handle: 'sharedclub', name: 'Shared' }));
  await does(200, 'PUT', '/api/page-accounts/sharedclub/managers/quentin', hers());
  // Notes that he shows to her, and one of hers, about him, that she shows to him.
  for (const [owner, token, person, title] of [['quentin', quentin, 'rosa', 'Quentin'], ['rosa', rosa, 'quentin', 'My friend Quentin']] as const) {
    const notes = await notesWorkspace(world, token, { 'memory/board/friend.md': notePage('p-friend01', title, '', '2026-12-01: Met at the lake. <!-- f-lake0001 you -->') });
    const page = (await does(200, 'POST', '/api/notes/page', { as: owner, body: { set: null, path: 'friend.md' } })).page;
    await does(200, 'POST', '/api/notes/show', { as: owner, body: { set: null, path: 'friend.md', sha: page.sha, person, facts: ['f-lake0001'] } });
    notes.close();
  }
  // The assistant's routine arranged his board today.
  const runner = await world.runner(quentin);
  const told = (type: string, id?: string) => waitFor(() => runner.events.filter(({ event }) => event === 'trigger').map(({ data }) => data as Record<string, any>).find((data) => data.type === type && (id === undefined || data.id === id)));
  await does(200, 'PUT', '/api/agents/active', his({ agent: 'claude' }));
  const routine = await does(201, 'POST', '/api/routines', his({ title: 'Morning', prompt: 'Look', schedule: { kind: 'every', minutes: 15 }, arranges: true }));
  await does(202, 'POST', `/api/routines/${routine.id}/run`, his());
  const run = await told('agent-run');
  await does(200, 'PUT', `/api/workspace/runs/${run.run}/arrange`, { token: run.runToken, body: { order: ['todo'] } });
  await does(200, 'POST', `/api/workspace/runs/${run.run}/events`, { token: quentin, body: { events: [{ type: 'end', ok: true, text: 'Done.', error: null, commit: null }] } });

  // Projects: one of each kind, asked for, allowed and carried out; then a request of each kind that waits.
  const project = async (body: Record<string, unknown>, carriedOut = true): Promise<void> => {
    const { id } = await does(201, 'POST', '/api/workspace/projects/requests', { token: quentin, body });
    if (!carriedOut) return;
    await does(202, 'POST', `/api/projects/requests/${id}/approve`, his());
    await told('project-apply', id);
    await does(200, 'POST', `/api/workspace/projects/requests/${id}/done`, { token: quentin, body: { ok: true, message: "quentin's apply" } });
  };
  const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
  const locks = { first: `quentin-tally==1.0.0 --hash=sha256:${'a'.repeat(64)}\n`, second: `quentin-tally==1.1.0 --hash=sha256:${'b'.repeat(64)}\n`, tap: `tap-count==1.0.0 --hash=sha256:${'c'.repeat(64)}\n` };
  const repository = { name: 'quentin_coach', url: 'https://example.org/quentin/coach.git', how: 'commit', hosts: ['quentin.example.net'], fetchSecret: null, purpose: "quentin's coach", bytes: 10, fileCount: 1, locks: [] };
  const packages = { source: 'packages', name: 'quentin_tally', package: 'quentin-tally', hosts: ['quentin.example.net'], purpose: "quentin's tally" };
  await project({ ...repository, kind: 'add', commit: '1'.repeat(40), fetchSecret: { name: 'QUENTIN_TOKEN', host: 'example.org' }, committedAt: '2026-12-01T10:00:00Z', licence: { file: 'LICENSE', line: 'MIT License', spdx: 'MIT' } });
  await project({ ...packages, kind: 'add', lock: locks.first });
  // The words of this one name nothing of his: it goes with the tile that rosa takes from him.
  await project({ source: 'packages', kind: 'add', name: 'tapcount', package: 'tap-count', lock: locks.tap, hosts: ['count.example.net'], purpose: 'Counts taps' });
  const contract = {
    lock: sha(locks.first),
    found: true,
    problem: null,
    settings: { no_dotenv_env: 'TALLY_NO_DOTENV', optional: [{ env: 'TALLY_KINDS', type: 'choices', default: 'a', label: "quentin's kinds", choices: [{ value: 'a' }, { value: 'b' }] }] },
    settingsProblem: null,
    commands: { scripts: ['quentin-tally'], commands: [{ name: 'tally-show', argv: ['quentin-tally', 'show'], summary: "Shows quentin's tally", writes: false, tables: [], timeout_s: 30 }], exit_codes: { ok: 0 } },
    commandsProblem: null,
  };
  const ready = { state: 'ready', commit: null, env: 'python' };
  await does(200, 'PUT', '/api/workspace/projects/state', {
    token: quentin,
    body: {
      projects: [
        { ...ready, name: 'quentin_coach', commit: '1'.repeat(40), message: "quentin's checkout" },
        { ...ready, name: 'quentin_tally', lock: sha(locks.first), message: "quentin's environment", contract },
        { ...ready, name: 'tapcount', lock: sha(locks.tap), message: null },
      ],
    },
  });
  await does(200, 'PUT', '/api/projects/quentin_tally/settings', his({ values: { TALLY_KINDS: ['b'] } }));
  await project({ ...repository, kind: 'update', commit: '2'.repeat(40), fromCommit: '1'.repeat(40) }, false);
  await project({ ...packages, kind: 'update', lock: locks.second, fromLock: sha(locks.first) }, false);

  // He offers two tiles, each with its project; rosa takes the second.
  const offers = async (widget: string, title: string, projectOf: string, digit: string) => {
    const files = [
      { path: 'index.html', content: `<!doctype html><html><head><meta charset="utf-8"></head><body><p>${title}</p></body></html>\n` },
      { path: 'widget.json', content: `${JSON.stringify({ version: 1, title, description: 'Counts what you tap', size: { w: 3, h: 2 }, dataVersion: 1, project: projectOf }, null, 2)}\n` },
      { path: 'example.json', content: '{ "count": 3 }\n' },
    ];
    await does(200, 'PUT', `/api/workspace/offers/${widget}`, { token: quentin, body: { commit: 'abc1234', files, hash: digit.repeat(64) } });
    const { shown } = await does(200, 'GET', `/api/library/prepared/${widget}`, { as: 'quentin' });
    return does(201, 'POST', '/api/library', his({ widget, consent: LIBRARY_CONSENT_VERSION, shown }));
  };
  await offers('todo', 'Tally', 'quentin_tally', 'a');
  const tap = await offers('tapcount', 'Tap count', 'tapcount', 'b');
  const herRunner = await world.runner(rosa);
  const next = async (type: string) => (await herRunner.waitFor(({ event, data }) => event === 'trigger' && (data as { type?: string }).type === type)).data as { id: string };
  await does(202, 'POST', `/api/library/${tap.id}/take`, hers({ version: tap.version, project: tap.project.digest }));
  await does(200, 'POST', `/api/workspace/projects/requests/${(await next('project-apply')).id}/done`, { token: rosa, body: { ok: true } });
  await does(200, 'POST', `/api/workspace/triggers/${(await next('library-take')).id}/result`, { token: rosa, body: { ok: true, message: '', widget: 'tapcount' } });

  // A new address that he is proving, a file for a message that he never sent, and a hold of the operator's.
  await does(202, 'POST', '/api/me/address', his({ address: 'quentin.new@example.org', password: PASSWORD }));
  await does(201, 'POST', '/api/chat/uploads', { as: 'quentin', headers: { 'x-upload-name': 'notes.txt', 'content-type': 'text/plain' }, raw: Buffer.from('some notes') });
  await world.admin('hold', 'quentin', '--owner', 'account-delete-test', '--minutes', '1');
  // What only the disk has: the board's history from when it was on the server, a file he was given, and a site with its name.
  const folder = path.join(world.dataDir, 'users', idFor('quentin'));
  for (const [file, text] of [['hub-history/log', 'its history'], ['given/gf_test', 'a given file'], ['sites/published/blog/index.json', '{}']] as const) {
    fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    fs.writeFileSync(path.join(folder, file), text);
  }
  const host = (name: string, handle: string, site: string) => ({ host: name, user: idFor(handle), site, since: new Date().toISOString() });
  fs.writeFileSync(path.join(world.dataDir, 'site-hosts.json'), JSON.stringify({ version: 1, hosts: [host('blog.example.net', 'quentin', 'blog'), host('rosa.example.net', 'rosa', 'notes')] }));
  // The mails that tell of all this are out, and one waits for his address.
  await world.settled();
  world.db.prepare("INSERT INTO mail_waiting (kind, code, recipient, ref, subject, body, queued_at, tries, delivering) VALUES ('told', 0, 'Quentin.Gone@example.org', 'abcd1234', 's', 'b', ?, 0, 0)").run(Date.now());
  return { tap: tap.id, quentin, rosa };
}

/** A computer of the person's own, connected, with a todo tile of this page on its board. Its token. */
async function ownBoard(world: MailWorld, handle: string, page: string): Promise<string> {
  await world.workspace(handle, 'byo');
  const token = await pair(world, handle);
  for (const view of ['draft', 'published'] as const) {
    const put = await putView(world, token, view, boardFiles({ 'widgets/todo/index.html': page }));
    if (put.status !== 200) throw new Error(put.text);
  }
  return token;
}
