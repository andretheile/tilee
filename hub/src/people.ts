// A tile that knows its people, kept in hub.sqlite next to the shares.
//
// Four things are kept, each by the word of the one it belongs to, or by the hub's own record:
//
// - the owner's switch per tile, with whose page it was switched on for;
// - each person's answer, `yes` or `no`, for that person and that tile; with a yes, the id
//   by which the tile knows them: random, never the handle, gone with a no;
// - each person's marks: under a key the tile chose, one place per person that only that
//   person sets or clears, with what they set and when;
// - where a widget's page came from: the hub's own record of the last take of a gallery
//   entry or starter into that name, or of the last publish of a source, by its id.
//
// The answers and the marks go with the switch (the foreign key), and with the person's account.
// Who the tile's people are is never stored: it is the owner, whoever the tile is shared with one by
// one, and the members of the owner's lists in its audience at this moment (sharing.ts, listPeople), so
// a person who leaves is no longer one of them at once; settlePeople() then deletes what they left behind.
//
// tilePeople() is the one decision whether a tile knows its people now: the switch is on for the page
// that is published, its manifest is made for it, it is shared by name and with nobody unnamed,
// and it has at most 30 people. Every path of people-api.ts and every answer that carries
// `people` asks it. The published board decides, in the owner's draft view too.
//
// The admin CLI opens the same database from another process, so every multi-step change runs in an
// IMMEDIATE transaction.

import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { hasOwnPage } from '@tilee/rules/tile-kinds';
import { refOf } from './account-ids.ts';
import type { HubContext } from './context.ts';
import { say, type Sentence } from './said.ts';
import { ideaBy } from './library.ts';
import { sharedByName } from './sharing.ts';
import {
  ENTRY_ID_PATTERN,
  MARK_KEYS_MAX,
  GALLERY_IDEA_ID_PATTERN,
  STARTER_ID_PATTERN,
  TILE_PEOPLE_MAX,
  type DataBy,
  type PageAuthor,
  type PeopleAnswer,
  type PeopleState,
  type TileMark,
  type TilePeople,
  type TilePerson,
  type WidgetManifest,
  WIDGET_NAME_PATTERN,
} from './shared/types.ts';
import { transaction } from './sqlite-db.ts';

interface SwitchRecord {
  /** Whose page it was switched on for. */
  author: string;
  at: string;
}

interface MarkRow {
  key: string;
  person: string;
  /** The value as JSON text. */
  value: string;
  at: string;
}

/** The hub's own record of where a widget's page came from. */
interface OriginRecord {
  kind: 'entry' | 'starter' | 'source';
  /** The entry's or starter's id, or the source's id. */
  ref: string;
  /** Who offered the entry, by the name they had then (the server's once their account is deleted); the source's name; null for a starter. */
  authorName: string | null;
  at: string;
}

type SetMarkResult = 'ok' | 'off' | 'too_many_keys';

/** A tile's id for a person, `pp_` and 16 url-safe characters. */
const newTileId = (): string => `pp_${randomBytes(12).toString('base64url')}`;

/** The manifest says the tile is made to know its people; only one with a page of its own can be. */
export function madeForPeople(manifest: WidgetManifest | undefined): boolean {
  return manifest !== undefined && manifest.people === true && hasOwnPage(manifest);
}

interface PeopleStoreOptions {
  now?: () => number;
  /**
   * The people whose yes to the tile just ended (a no, leaving its people, the switch's end),
   * asked inside the change that ends it, before it is kept: the stored last writer of the tile's data
   * becomes nobody where it is one of them (hub.ts: the data store), so that neither a later yes with
   * its new id nor the switch going off tells who wrote under the old yes.
   */
  yesEnded?: (owner: string, widget: string, persons: readonly string[]) => void;
}

export class PeopleStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #yesEnded: (owner: string, widget: string, persons: readonly string[]) => void;

  constructor(db: DatabaseSync, options: PeopleStoreOptions = {}) {
    this.#db = db;
    this.#now = options.now ?? Date.now;
    this.#yesEnded = options.yesEnded ?? (() => {});
  }

  /** The people of the tile whose yes stands, by handle. */
  #yesOf(owner: string, widget: string): string[] {
    return (this.#db.prepare("SELECT person_id FROM people_answers WHERE owner_id = ? AND widget = ? AND answer = 'yes' ORDER BY person_id").all(owner, widget) as { person_id: string }[]).map(
      (r) => r.person_id,
    );
  }

  /** Ends the switch with every answer and mark; whoever said yes is told to #yesEnded first. In a transaction. */
  #end(owner: string, widget: string): boolean {
    const yes = this.#yesOf(owner, widget);
    if (yes.length > 0) this.#yesEnded(owner, widget, yes);
    return this.#db.prepare('DELETE FROM people_switches WHERE owner_id = ? AND widget = ?').run(owner, widget).changes > 0;
  }

  #iso(): string {
    return new Date(this.#now()).toISOString();
  }

  // --- the switch ----------------------------------------------------------------------------

  /** Every switch of `owner`, by widget. */
  switches(owner: string): Map<string, SwitchRecord> {
    const rows = this.#db.prepare('SELECT widget, author, switched_at FROM people_switches WHERE owner_id = ? ORDER BY widget').all(owner) as {
      widget: string;
      author: string;
      switched_at: string;
    }[];
    return new Map(rows.map((r) => [r.widget, { author: r.author, at: r.switched_at }]));
  }

  switched(owner: string, widget: string): SwitchRecord | null {
    const row = this.#db.prepare('SELECT author, switched_at FROM people_switches WHERE owner_id = ? AND widget = ?').get(owner, widget) as
      | { author: string; switched_at: string }
      | undefined;
    return row ? { author: row.author, at: row.switched_at } : null;
  }

  /**
   * Switches it on for `author`'s page. A switch kept for another page goes first, with every answer
   * and mark. Returns false when it was on for this page already.
   */
  switchOn(owner: string, widget: string, author: string): boolean {
    return transaction(this.#db, () => {
      const before = this.switched(owner, widget);
      if (before?.author === author) return false;
      if (before) this.#end(owner, widget);
      this.#db.prepare('INSERT INTO people_switches (owner_id, widget, author, switched_at) VALUES (?, ?, ?, ?)').run(owner, widget, author, this.#iso());
      return true;
    });
  }

  /** Switches it off: every answer and mark of the tile goes with it, and every yes ends. False when it was off. */
  switchOff(owner: string, widget: string): boolean {
    return transaction(this.#db, () => this.#end(owner, widget));
  }

  // --- the answers and the tile's ids ----------------------------------------------------------

  answer(owner: string, widget: string, person: string): PeopleAnswer | null {
    const row = this.#db.prepare('SELECT answer FROM people_answers WHERE owner_id = ? AND widget = ? AND person_id = ?').get(owner, widget, person) as
      | { answer: string }
      | undefined;
    return row?.answer === 'yes' ? 'yes' : row?.answer === 'no' ? 'no' : null;
  }

  /** Every answer of the tile, by person, with the tile's id of a person who said yes. */
  answers(owner: string, widget: string): Map<string, { answer: PeopleAnswer; tileId: string | null }> {
    const rows = this.#db.prepare('SELECT person_id, answer, tile_id FROM people_answers WHERE owner_id = ? AND widget = ?').all(owner, widget) as {
      person_id: string;
      answer: string;
      tile_id: string | null;
    }[];
    return new Map(rows.map((r) => [r.person_id, { answer: r.answer === 'yes' ? 'yes' : 'no', tileId: r.answer === 'yes' ? r.tile_id : null }]));
  }

  /**
   * Keeps `person`'s answer for the tile. A yes keeps the tile's id the person has, or gives them a
   * new one; a no takes the id away and the person's marks with it (a person who said no has
   * none), and a yes that ends so ends in the same step (#yesEnded). False when the switch is off.
   */
  setAnswer(owner: string, widget: string, person: string, answer: PeopleAnswer): boolean {
    return transaction(this.#db, () => {
      if (!this.switched(owner, widget)) return false;
      const before = this.#db.prepare('SELECT answer, tile_id FROM people_answers WHERE owner_id = ? AND widget = ? AND person_id = ?').get(owner, widget, person) as
        | { answer: string; tile_id: string | null }
        | undefined;
      const tileId = answer === 'yes' ? (before?.answer === 'yes' && before.tile_id ? before.tile_id : newTileId()) : null;
      if (answer === 'no' && before?.answer === 'yes') this.#yesEnded(owner, widget, [person]);
      this.#db
        .prepare(
          `INSERT INTO people_answers (owner_id, widget, person_id, answer, at, tile_id) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (owner_id, widget, person_id) DO UPDATE SET answer = excluded.answer, at = excluded.at, tile_id = excluded.tile_id`,
        )
        .run(owner, widget, person, answer, this.#iso(), tileId);
      if (answer === 'no') this.#db.prepare('DELETE FROM people_marks WHERE owner_id = ? AND widget = ? AND person_id = ?').run(owner, widget, person);
      return true;
    });
  }

  /** Every answer `person` gave, newest first (shown in their settings). */
  answersOf(person: string): { owner: string; widget: string; answer: PeopleAnswer; at: string }[] {
    const rows = this.#db
      .prepare('SELECT owner_id, widget, answer, at FROM people_answers WHERE person_id = ? ORDER BY at DESC, owner_id, widget')
      .all(person) as { owner_id: string; widget: string; answer: string; at: string }[];
    return rows.map((r) => ({ owner: r.owner_id, widget: r.widget, answer: r.answer === 'yes' ? 'yes' : 'no', at: r.at }));
  }

  // --- the marks -----------------------------------------------------------------------------

  /** The tile's marks, or one key's, or one person's, in the order they were set. */
  marks(owner: string, widget: string, key?: string, person?: string): MarkRow[] {
    const where = ['owner_id = ?', 'widget = ?'];
    const args: string[] = [owner, widget];
    if (key !== undefined) (where.push('key = ?'), args.push(key));
    if (person !== undefined) (where.push('person_id = ?'), args.push(person));
    const rows = this.#db.prepare(`SELECT key, person_id, value, at FROM people_marks WHERE ${where.join(' AND ')} ORDER BY key, at, person_id`).all(...args) as {
      key: string;
      person_id: string;
      value: string;
      at: string;
    }[];
    return rows.map((r) => ({ key: r.key, person: r.person_id, value: r.value, at: r.at }));
  }

  /**
   * Sets `person`'s own mark under `key` to `value` (JSON text). A key that has no mark yet counts
   * toward the tile's 500 keys. `off` when the switch is off.
   */
  setMark(owner: string, widget: string, key: string, person: string, value: string): SetMarkResult {
    return transaction(this.#db, () => {
      if (!this.switched(owner, widget)) return 'off';
      const known = this.#db.prepare('SELECT 1 FROM people_marks WHERE owner_id = ? AND widget = ? AND key = ? LIMIT 1').get(owner, widget, key);
      if (!known) {
        const { count } = this.#db.prepare('SELECT COUNT(DISTINCT key) AS count FROM people_marks WHERE owner_id = ? AND widget = ?').get(owner, widget) as {
          count: number;
        };
        if (count >= MARK_KEYS_MAX) return 'too_many_keys';
      }
      this.#db
        .prepare(
          `INSERT INTO people_marks (owner_id, widget, key, person_id, value, at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (owner_id, widget, key, person_id) DO UPDATE SET value = excluded.value, at = excluded.at`,
        )
        .run(owner, widget, key, person, value, this.#iso());
      return 'ok';
    });
  }

  /** Clears `person`'s own marks under `keys`. Returns the keys that had one. */
  clearMarks(owner: string, widget: string, keys: readonly string[], person: string): string[] {
    return transaction(this.#db, () =>
      keys.filter((key) => this.#db.prepare('DELETE FROM people_marks WHERE owner_id = ? AND widget = ? AND key = ? AND person_id = ?').run(owner, widget, key, person).changes > 0),
    );
  }

  /** Clears every mark under `keys` (the owner's). Returns the keys that had any. */
  clearKeys(owner: string, widget: string, keys: readonly string[]): string[] {
    return transaction(this.#db, () => keys.filter((key) => this.#db.prepare('DELETE FROM people_marks WHERE owner_id = ? AND widget = ? AND key = ?').run(owner, widget, key).changes > 0));
  }

  /**
   * Deletes the answers and marks of everyone who is no longer among `people`, whose yes ends
   * with it. Returns who lost something.
   */
  keepOnly(owner: string, widget: string, people: ReadonlySet<string>): string[] {
    return transaction(this.#db, () => {
      const held = this.#db
        .prepare('SELECT person_id FROM people_answers WHERE owner_id = ? AND widget = ? UNION SELECT person_id FROM people_marks WHERE owner_id = ? AND widget = ?')
        .all(owner, widget, owner, widget) as { person_id: string }[];
      const gone = held.map((r) => r.person_id).filter((p) => !people.has(p));
      const ended = this.#yesOf(owner, widget).filter((p) => !people.has(p));
      if (ended.length > 0) this.#yesEnded(owner, widget, ended);
      for (const person of gone) {
        this.#db.prepare('DELETE FROM people_answers WHERE owner_id = ? AND widget = ? AND person_id = ?').run(owner, widget, person);
        this.#db.prepare('DELETE FROM people_marks WHERE owner_id = ? AND widget = ? AND person_id = ?').run(owner, widget, person);
      }
      return gone;
    });
  }

  // --- where a page came from -----------------------------------------------------------------

  /**
   * Records a take into `widget`, or a source's publish of it, replacing what was recorded for that
   * name. `authorId` is the account whose entry was taken (null for a starter, an idea of a gallery
   * and a source): when it is deleted, the server's name stands as the author (deletions.ts).
   */
  noteOrigin(owner: string, widget: string, origin: Omit<OriginRecord, 'at'> & { authorId: string | null }): void {
    this.#db
      .prepare(
        `INSERT INTO widget_origins (owner_id, widget, kind, ref, author_name, author_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (owner_id, widget) DO UPDATE SET kind = excluded.kind, ref = excluded.ref, author_name = excluded.author_name, author_id = excluded.author_id, at = excluded.at`,
      )
      .run(owner, widget, origin.kind, origin.ref, origin.authorName, origin.authorId, this.#iso());
  }

  origin(owner: string, widget: string): OriginRecord | null {
    const row = this.#db.prepare('SELECT kind, ref, author_name, at FROM widget_origins WHERE owner_id = ? AND widget = ?').get(owner, widget) as
      | { kind: string; ref: string; author_name: string | null; at: string }
      | undefined;
    if (!row || (row.kind !== 'entry' && row.kind !== 'starter' && row.kind !== 'source')) return null;
    return { kind: row.kind, ref: row.ref, authorName: row.author_name, at: row.at };
  }
}

// --- whose page ----------------------------------------------------------------------------------------

/**
 * Whose page a tile is, as far as the hub can know it: its own record of a take or a publish, held
 * against what the manifest says of itself. `key` is what the switch remembers; `author` what the
 * dialog and the step say.
 *
 * - The manifest says nothing of where it came from: the owner's own builder's page (`''`). A page a
 *   builder copied in by hand without its `from`, or a taken page whose `from` the builder took out,
 *   is the owner's own act, and counts as theirs.
 * - It says it was taken from an entry or a starter, or published by a source, and the hub's record
 *   of that name says the same: that take or that source, by the record's ids (a source of the same
 *   name made anew has another id), and its author by the record.
 * - It says so and the record says otherwise, or the hub has no record: the hub cannot say who wrote
 *   it (`unknown`), and the key names what the page claims.
 */
export function whosePage(ctx: HubContext, owner: string, widget: string, manifest: WidgetManifest): { key: string; author?: PageAuthor } {
  const server = ctx.server;
  const claim = manifest.published ? { kind: 'source' as const, name: manifest.published.source } : manifest.from ? { kind: 'entry' as const, id: manifest.from.entry } : null;
  if (!claim) return { key: '' };
  const record = server?.people.origin(owner, widget) ?? null;
  if (claim.kind === 'entry' && record && record.kind !== 'source' && record.ref === claim.id) {
    if (record.kind === 'starter' || STARTER_ID_PATTERN.test(record.ref)) return { key: `starter:${record.ref}` };
    // An entry of a person, or an idea of a gallery the hub follows, by the name it is credited by.
    if (ENTRY_ID_PATTERN.test(record.ref) || GALLERY_IDEA_ID_PATTERN.test(record.ref)) return { key: `entry:${record.ref}`, author: { kind: 'gallery', name: record.authorName ?? '' } };
  }
  // A source is known by the id it had when it published (an ended source's row is gone; the record keeps its name).
  if (claim.kind === 'source' && record && record.kind === 'source' && record.authorName === claim.name) {
    return { key: `source:${record.ref}`, author: { kind: 'source', name: claim.name } };
  }
  return { key: `unknown:${claim.kind === 'source' ? `source:${claim.name}` : `entry:${claim.id}`}`, author: { kind: 'unknown' } };
}

/**
 * The hub's own record of a take of `entry` (a gallery entry, or a starter, which is the
 * server's own and names nobody) into `widget`, with who offered the entry by the name they have now.
 * Written before the board that holds the copy can be seen with the switch offered: on a board the hub
 * edits, right before the edit is written (hub-board.ts); on a workspace's, when the runner answers,
 * and until then the switch waits (originPending).
 */
export function noteTake(ctx: HubContext, owner: string, widget: string, entry: string): void {
  const server = ctx.server;
  if (!server || !WIDGET_NAME_PATTERN.test(widget)) return;
  if (STARTER_ID_PATTERN.test(entry)) server.people.noteOrigin(owner, widget, { kind: 'starter', ref: entry, authorName: null, authorId: null });
  else if (ENTRY_ID_PATTERN.test(entry)) {
    const found = server.library.entry(entry);
    server.people.noteOrigin(owner, widget, { kind: 'entry', ref: entry, authorName: found?.ownerName ?? null, authorId: found?.user ?? null });
  } else if (GALLERY_IDEA_ID_PATTERN.test(entry)) {
    // An idea of a gallery, by the name its maker typed, else its gallery's.
    const idea = server.galleries.store.idea(entry);
    server.people.noteOrigin(owner, widget, { kind: 'entry', ref: entry, authorName: idea ? ideaBy(idea, server.galleries.store.setting(idea.gallery), ctx.config.appName) : null, authorId: null });
  }
}

/**
 * Whether the hub's record of where the published page came from may
 * still be on its way, so that the switch waits for it rather than being switched on for a page the
 * hub knows nothing of and ending by itself a moment later: the page says it was taken from an entry
 * or a starter, or published by a source, the hub has no record that says the same, and a take of
 * that entry by the account, or a publish into that name, still waits for the workspace's answer.
 */
export function originPending(ctx: HubContext, owner: string, widget: string, manifest: WidgetManifest): boolean {
  const server = ctx.server;
  if (!server || !whosePage(ctx, owner, widget, manifest).key.startsWith('unknown:')) return false;
  if (manifest.published) return server.publishes.busy(owner, 'widget', widget);
  const entry = manifest.from?.entry;
  return entry !== undefined && server.takes.waiting(owner).some((wait) => wait.entry === entry);
}

// --- the decision and what follows from it ----------------------------------------------------------

/**
 * The owner and the people it is shared with by name, owner first, as they are now, suspended or not: whose
 * answers and marks are kept, since suspending deletes nothing.
 */
function listedPeople(ctx: HubContext, owner: string, widget: string): string[] {
  const server = ctx.server;
  if (!server) return [];
  return [owner, ...server.sharing.listPeople(owner, widget)];
}

/**
 * The tile's people, owner first, as they are now, whether or not the tile knows them: who
 * may answer, who is counted and told. A suspended account is among nobody's
 * people, and a suspended owner's tiles have none: nobody is asked.
 */
export function namedPeople(ctx: HubContext, owner: string, widget: string): string[] {
  const server = ctx.server;
  if (!server || server.accounts.suspended(owner)) return [];
  return listedPeople(ctx, owner, widget).filter((person) => person === owner || !server.accounts.suspended(person));
}

/** The published manifest of the tile, as the hub holds it (the caller reads it first). */
function publishedManifest(ctx: HubContext, owner: string, widget: string): WidgetManifest | undefined {
  return ctx.server?.snapshots.current(owner, 'published')?.snapshot.widgets[widget]?.manifest;
}

/**
 * The tile's people when it knows them now, owner first; null otherwise. On
 * the published snapshot as the hub holds it (the caller reads it first): the switch is on for the
 * page that is published, the manifest is made for it, the tile is shared with someone by name and
 * not with everyone on the server, and it has at most 30 people.
 */
export function tilePeople(ctx: HubContext, owner: string, widget: string): string[] | null {
  const server = ctx.server;
  if (!server) return null;
  const record = server.people.switched(owner, widget);
  if (!record) return null;
  const manifest = publishedManifest(ctx, owner, widget);
  if (!manifest || !madeForPeople(manifest) || whosePage(ctx, owner, widget, manifest).key !== record.author) return null;
  const audience = server.sharing.audience(owner, widget);
  if (!sharedByName(audience) || audience.instance) return null;
  const people = namedPeople(ctx, owner, widget);
  return people.length <= TILE_PEOPLE_MAX ? people : null;
}

/**
 * What the page is told for `person` to put the step that asks them before the tile: only when the tile knows
 * its people now and `person` is one of them.
 */
export function peopleInfo(ctx: HubContext, owner: string, widget: string, person: string): TilePeople | undefined {
  const server = ctx.server;
  const people = tilePeople(ctx, owner, widget);
  const manifest = publishedManifest(ctx, owner, widget);
  if (!server || !people || !people.includes(person) || !manifest) return undefined;
  const { author } = whosePage(ctx, owner, widget, manifest);
  const audience = server.sharing.audience(owner, widget);
  const alsoShown = [...(audience.page ? (['page'] as const) : []), ...(audience.public ? (['link'] as const) : [])];
  return {
    answer: server.people.answer(owner, widget, person),
    others: people.length - 1,
    ...(author ? { author } : {}),
    ...(alsoShown.length > 0 ? { alsoShown } : {}),
  };
}

/** The marks of rows, as the tile is told them: only of people who said yes, each by the tile's id for them. */
function marksOf(rows: readonly MarkRow[], named: ReadonlyMap<string, TilePerson>): Record<string, TileMark[]> {
  const out: Record<string, TileMark[]> = {};
  for (const row of rows) {
    const person = named.get(row.person);
    if (!person) continue;
    (out[row.key] ??= []).push({ by: { id: person.id, name: person.name }, value: JSON.parse(row.value) as unknown, at: row.at });
  }
  for (const list of Object.values(out)) list.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return out;
}

/** The people who said yes, by account, as the tile is told them: by its id for them, owner first and then by name. */
export function yesPeople(ctx: HubContext, owner: string, widget: string, people: readonly string[]): Map<string, TilePerson> {
  const server = ctx.server;
  if (!server) return new Map();
  const answers = server.people.answers(owner, widget);
  const out: [string, TilePerson][] = [];
  for (const person of people) {
    const given = answers.get(person);
    if (given?.answer !== 'yes' || !given.tileId) continue;
    const account = server.accounts.user(person);
    if (account) out.push([person, { id: given.tileId, name: account.name, ...(person === owner ? { owner: true as const } : {}) }]);
  }
  out.sort(([, a], [, b]) => Number(Boolean(b.owner)) - Number(Boolean(a.owner)) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return new Map(out);
}

/**
 * What the tile is given for `person`: the people who said yes, by the tile's id for each and
 * the name they chose, whether `person` is one of them, and their marks. Null when the tile does not
 * know its people now or `person` is not one of them.
 */
export function peopleState(ctx: HubContext, owner: string, widget: string, person: string): PeopleState | null {
  const server = ctx.server;
  const people = tilePeople(ctx, owner, widget);
  if (!server || !people || !people.includes(person)) return null;
  const named = yesPeople(ctx, owner, widget, people);
  return { people: [...named.values()], me: named.get(person)?.id ?? null, marks: marksOf(server.people.marks(owner, widget), named) };
}

/** Who said yes, as a fingerprint that changes only when the people the tile is given do. */
export function yesFingerprint(ctx: HubContext, owner: string, widget: string): string {
  const people = tilePeople(ctx, owner, widget);
  if (!people) return 'none';
  return JSON.stringify([...yesPeople(ctx, owner, widget, people).values()]);
}

/** One key's marks as they are now, as the tile is told them. */
export function keyMarks(ctx: HubContext, owner: string, widget: string, key: string): TileMark[] {
  const server = ctx.server;
  const people = tilePeople(ctx, owner, widget);
  if (!server || !people) return [];
  return marksOf(server.people.marks(owner, widget, key), yesPeople(ctx, owner, widget, people))[key] ?? [];
}

/**
 * Who a change of the tile's data is by. While its switch is on, a person it
 * is shared with by name who did not say yes is nobody (`store` null: the hub keeps no name of them for
 * that write, so that nothing later can bring it back), and a person who said yes is told by
 * the tile's id for them, except while they are suspended (their yes tells
 * nothing then, and comes back with them). Anyone else is stored as the writer and told by their
 * handle and name.
 */
export function writerOf(ctx: HubContext, owner: string, widget: string, writer: string | null): { store: string | null; tell: DataBy } {
  const server = ctx.server;
  if (!server || !writer) return { store: writer, tell: null };
  const account = server.accounts.user(writer);
  if (!server.people.switched(owner, widget) || !listedPeople(ctx, owner, widget).includes(writer)) {
    return { store: writer, tell: account ? { id: account.handle, name: account.name } : null };
  }
  const given = server.people.answers(owner, widget).get(writer);
  if (given?.answer !== 'yes' || !given.tileId || !account) return { store: null, tell: null };
  if (!namedPeople(ctx, owner, widget).includes(writer)) return { store: writer, tell: null };
  return { store: writer, tell: { id: given.tileId, name: account.name } };
}

/** Tells each of `persons` that something of the tile changed: one key's marks, or everything. */
export function notifyPeople(ctx: HubContext, owner: string, widget: string, persons: Iterable<string>, change?: { key: string; marks: TileMark[] }): void {
  if (!ctx.server) return;
  const ref = refOf(ctx.server.db, owner, widget);
  for (const person of new Set(persons)) {
    ctx.bus.publish(person, { event: 'people', data: { ref: person === owner ? widget : ref, ...(change ?? {}) } });
  }
}

/**
 * After something that may change a tile's people (an audience, a list, its members, a new published
 * board): a switch whose tile is no longer shared by name, or is with everyone on the server, or whose
 * published page is no longer the one it was switched on for or no longer asks for it, goes with every
 * answer and mark, and the share log says so; the answers and marks of anyone no longer among a tile's
 * people go. Everyone concerned hears of it. A published snapshot the hub does not hold yet is
 * judged later. The questions to the people of the owner's tiles follow (asks.ts), and what is kept of
 * when each person last looked at them (tile-news.ts).
 */
export function settlePeople(ctx: HubContext, owner: string): void {
  const server = ctx.server;
  if (!server) return;
  const snapshot = server.snapshots.current(owner, 'published')?.snapshot ?? null;
  for (const [widget, record] of server.people.switches(owner)) {
    const people = namedPeople(ctx, owner, widget);
    const end = (change: Sentence | null) => {
      if (!server.people.switchOff(owner, widget)) return;
      if (change) server.sharing.note(owner, widget, change);
      notifyPeople(ctx, owner, widget, people);
      ctx.bus.publish(owner, { event: 'shares', data: {} });
    };
    const audience = server.sharing.audience(owner, widget);
    if (!sharedByName(audience)) {
      end(say('share.people_ended_lists'));
      continue;
    }
    if (audience.instance) {
      end(say('share.people_ended_instance'));
      continue;
    }
    if (snapshot) {
      const manifest = snapshot.widgets[widget]?.manifest;
      // A widget that left the published board loses its whole audience (shares.ts), which the log says.
      if (!manifest) {
        end(null);
        continue;
      }
      if (!madeForPeople(manifest) || whosePage(ctx, owner, widget, manifest).key !== record.author) {
        end(say('share.people_ended_page'));
        continue;
      }
    }
    // A suspended person keeps what they had, for when the suspension is lifted.
    const gone = server.people.keepOnly(owner, widget, new Set(listedPeople(ctx, owner, widget)));
    if (gone.length > 0) notifyPeople(ctx, owner, widget, [...people, ...gone]);
  }
  server.asks.settle(owner);
  server.tileNews.settle(owner);
}
