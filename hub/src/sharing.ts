// Lists, audiences, public links and the audience log, kept in
// hub.sqlite next to the accounts.
//
// A tile is shared by name in two ways: with a list, whose members see it, and with one person, by
// their handle (person_shares), who needs no list. A share with a person is a row of its own, not a list
// of one: whatever reads lists (the lists page, "view as", the limits on lists, their names) knows
// nothing of it, and it has no name that could reach anybody. listPeople() is everyone of both ways.
//
// What a list is called is its owner's alone. `via` says that a visitor sees a tile through a list, never
// which, and `memberOf` names nobody but the owner.
//
// Every method takes the acting user as its first argument, and the caller has it from the session
// or the workspace token, never from the request. A list id or a widget name from a request only
// ever narrows a lookup that is already keyed by that user, so another user's list behaves exactly
// like one that does not exist. `admission` is the only place that decides whether a visitor may
// see someone else's widget, and whether they may change its data: a
// signed-in user, somebody who is not signed in (a page), or the stand-in the
// owner's "view as" uses. `admittedAmong` is the same decision about many users at once.
// shares.ts adds the published snapshot to it. Single notes that a person shows
// to others are none of this: entry-shares.ts keeps and decides them.
//
// The admin CLI opens the same database from another process, so every multi-step change runs in
// an IMMEDIATE transaction.

import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { toldOf, type KnownAccount } from './account-ids.ts';
import { hashSecret, randomSecret } from './secrets.ts';
import { say, storedSaid, type Sentence } from './said.ts';
import {
  isReservedHandle,
  widgetRef,
  type AccountUser,
  type EndedShare,
  type OwnedList,
  type ShareAccess,
  type SharedTitle,
  type ShareLogEntry,
} from './shared/types.ts';
import { transaction } from './sqlite-db.ts';

export const LIST_NAME_MAX = 40;
export const LIST_MAX_MEMBERS = 50;
export const LISTS_PER_USER = 20;
/** The most people one tile is shared with one by one: as many as a list holds. */
export const PERSONS_PER_TILE = LIST_MAX_MEMBERS;
export const SHARE_LOG_MAX = 200;
const LIST_ID_PATTERN = /^[A-Za-z0-9_-]{16}$/;
export const PUBLIC_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** How a share appears in `via`. */
const VIA_INSTANCE = 'instance';
export const VIA_PAGE = 'page';
/** Through a list of the owner's; never its name, which only the owner knows. */
const VIA_LIST = 'list';
/** Shared with this person, without a list. */
const VIA_PERSON = 'person';

/**
 * Whether somebody admitted by `via` may be told who changed a tile: by name or as a user of the server,
 * not by its owner's page alone.
 */
export const namesTold = (via: readonly string[]): boolean => via.some((way) => way !== VIA_PAGE);

/**
 * Who looks. Every read of someone else's widget names one:
 *
 * - `user`: a signed-in account, with the lists it is on looked up here;
 * - `anonymous`: nobody signed in, on a page;
 * - `stand-in`: the owner's "view as": a signed-in account that is on exactly these of the owner's
 *   lists and nothing else. It can never see more than a real member of those lists.
 */
export type Visitor = { kind: 'user'; id: string } | { kind: 'anonymous' } | { kind: 'stand-in'; lists: readonly string[] };

export const ANONYMOUS: Visitor = { kind: 'anonymous' };
export const asUser = (id: string): Visitor => ({ kind: 'user', id });

export interface PublicLinkRecord {
  owner: string;
  widget: string;
  token: string;
  /** SHA-256 of the token: the key of the link's event streams and sealed addresses. */
  hash: string;
  createdAt: string;
}

export interface AudienceRecord {
  lists: { id: string; name: string; access: ShareAccess }[];
  /** The people it is shared with one by one, by name. */
  persons: (KnownAccount & { access: ShareAccess })[];
  /** Everyone on this server, and what they may do; false when it is not shared with them. */
  instance: false | ShareAccess;
  /** Always view-only, like "on my page". */
  public: PublicLinkRecord | null;
  /** "On my page". Admits visitors only while the page is on. */
  page: boolean;
}

/**
 * Why and how a visitor sees someone else's widget. `via` are the
 * ways in; `access` is `edit` only for a signed-in user whom a share with them, a list or "everyone
 * on this server" with edit admits; `named` says whether names of editors may be shown to this visitor: only to
 * those it is shared with by name or as users of the server, never on a page alone.
 */
interface Admission {
  via: string[];
  access: ShareAccess;
  named: boolean;
}

/** What sharing knows a visitor as: the tile's owner, an account of this server, the owner's stand-in, or anybody else. */
type Standing = 'owner' | 'account' | 'stand-in' | 'nobody';

/** What a tile is shared with one visitor by name: with them alone, and through the owner's lists they are on (the most any of them allows). */
interface NamedShare {
  person: ShareAccess | null;
  list: ShareAccess | null;
}

/** What a tile is shared with whoever comes: everyone on this server, and the visitors of the owner's page while it is on. */
interface OpenShare {
  instance: ShareAccess | null;
  page: boolean;
}

/**
 * The rule itself: whether a visitor may see somebody else's tile, by which ways, and what they may do
 * with it. It stands here once: SharingStore's `admission` and `admittedAmong` only look up what it
 * decides from.
 */
function admit(who: Standing, named: NamedShare, open: OpenShare): Admission | null {
  if (who === 'owner') return null;
  const instance = who === 'nobody' ? null : open.instance;
  const via: string[] = [];
  if (named.person) via.push(VIA_PERSON);
  if (named.list) via.push(VIA_LIST);
  if (instance) via.push(VIA_INSTANCE);
  if (open.page) via.push(VIA_PAGE);
  if (via.length === 0) return null;
  // The strongest way in counts. Only an account that exists edits; a stand-in never writes.
  const edit = who === 'account' && [named.person, named.list, instance].includes('edit');
  return { via, access: edit ? 'edit' : 'view', named: namesTold(via) };
}

/** What each person may do by these shares; the strongest of a person's counts. */
function accessByPerson(shares: readonly { person: string; access: string }[]): Map<string, ShareAccess> {
  const out = new Map<string, ShareAccess>();
  for (const { person, access } of shares) if (out.get(person) !== 'edit') out.set(person, accessOf(access));
  return out;
}

/** A list in an audience, and what its members may do. */
interface AudienceList {
  id: string;
  access: ShareAccess;
}

type CreateListResult = { ok: true; list: OwnedList } | { ok: false; reason: 'taken' | 'too_many' };
type RenameListResult = 'ok' | 'not_found' | 'taken';
/** A person in an audience, and what they may do. */
interface AudiencePerson {
  id: string;
  access: ShareAccess;
}

/** Why a share did not change: a list that is not the owner's, an account that is not there (its id), the owner's own, or too many people. */
type SetAudienceResult = { ok: true } | { ok: false; reason: 'unknown_list' | 'self' | 'too_many' } | { ok: false; reason: 'unknown_user'; person: string };
type SharePersonResult = 'ok' | 'unknown_user' | 'self' | 'too_many';
type AddMemberResult = 'added' | 'already' | 'not_found' | 'unknown_user' | 'self' | 'full';

/** A stored access; anything unexpected counts as the narrower one. */
function accessOf(value: string): ShareAccess {
  return value === 'edit' ? 'edit' : 'view';
}

const emptyAudience = (): AudienceRecord => ({ lists: [], persons: [], instance: false, public: null, page: false });

export function isEmptyAudience(audience: AudienceRecord): boolean {
  return !sharedByName(audience) && !audience.instance && audience.public === null && !audience.page;
}

/** Whether it is shared with people by name: with a list, or with somebody without one. */
export function sharedByName(audience: Pick<AudienceRecord, 'lists' | 'persons'>): boolean {
  return audience.lists.length > 0 || audience.persons.length > 0;
}

export class SharingStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #pages: () => boolean;
  readonly #onChange: (owner: string, change: Sentence) => void;

  /**
   * `pages` is the instance's PAGES setting. While it is off, a stored "on my
   * page" counts for nothing: not in an audience as anyone reads it, not in a check, not for events.
   * `onChange` hears of every line of the record as it is written.
   */
  constructor(db: DatabaseSync, now: () => number = Date.now, pages: () => boolean = () => false, onChange: (owner: string, change: Sentence) => void = () => {}) {
    this.#db = db;
    this.#now = now;
    this.#pages = pages;
    this.#onChange = onChange;
  }

  #iso(): string {
    return new Date(this.#now()).toISOString();
  }

  // --- lists ------------------------------------------------------------------

  /** The user's own lists with their members, and whose lists the user is a member of (never what those are called). */
  lists(user: string): { owned: OwnedList[]; memberOf: { id: string; owner: KnownAccount }[] } {
    const owned = this.#db
      .prepare('SELECT id, name FROM lists WHERE owner_id = ? ORDER BY name COLLATE NOCASE, id')
      .all(user) as { id: string; name: string }[];
    const members = this.#db
      .prepare(
        `SELECT m.list_id, u.handle, u.name
         FROM list_members m
         JOIN lists l ON l.id = m.list_id
         JOIN users u ON u.id = m.user_id
         WHERE l.owner_id = ?
         ORDER BY u.name COLLATE NOCASE, u.handle`,
      )
      .all(user) as { list_id: string; handle: string; name: string }[];
    const memberOf = this.#db
      .prepare(
        `SELECT l.id, o.id AS owner_id, o.handle, o.name
         FROM list_members m
         JOIN lists l ON l.id = m.list_id
         JOIN users o ON o.id = l.owner_id
         WHERE m.user_id = ?
         ORDER BY o.name COLLATE NOCASE, o.handle, m.added_at, l.id`,
      )
      .all(user) as { id: string; owner_id: string; handle: string; name: string }[];
    return {
      owned: owned.map((list) => ({
        id: list.id,
        name: list.name,
        members: members.filter((m) => m.list_id === list.id).map(toldOf),
      })),
      memberOf: memberOf.map((row) => ({ id: row.id, owner: { id: row.owner_id, handle: row.handle, name: row.name } })),
    };
  }

  /** The list, only when `owner` owns it. */
  ownedList(owner: string, id: string): { id: string; name: string } | null {
    if (!LIST_ID_PATTERN.test(id)) return null;
    const row = this.#db.prepare('SELECT id, name FROM lists WHERE id = ? AND owner_id = ?').get(id, owner) as
      | { id: string; name: string }
      | undefined;
    return row ?? null;
  }

  /** Member ids of a list `owner` owns; empty for any other list. */
  members(owner: string, id: string): string[] {
    const rows = this.#db
      .prepare('SELECT m.user_id FROM list_members m JOIN lists l ON l.id = m.list_id WHERE l.id = ? AND l.owner_id = ?')
      .all(id, owner) as { user_id: string }[];
    return rows.map((r) => r.user_id);
  }

  createList(owner: string, name: string): CreateListResult {
    return transaction(this.#db, () => {
      const { count } = this.#db.prepare('SELECT COUNT(*) AS count FROM lists WHERE owner_id = ?').get(owner) as { count: number };
      if (count >= LISTS_PER_USER) return { ok: false, reason: 'too_many' };
      if (this.#nameTaken(owner, name, null)) return { ok: false, reason: 'taken' };
      const id = randomBytes(12).toString('base64url');
      this.#db.prepare('INSERT INTO lists (id, owner_id, name, created_at) VALUES (?, ?, ?, ?)').run(id, owner, name, this.#iso());
      return { ok: true, list: { id, name, members: [] } };
    });
  }

  renameList(owner: string, id: string, name: string): RenameListResult {
    return transaction(this.#db, () => {
      if (!this.ownedList(owner, id)) return 'not_found';
      if (this.#nameTaken(owner, name, id)) return 'taken';
      this.#db.prepare('UPDATE lists SET name = ? WHERE id = ? AND owner_id = ?').run(name, id, owner);
      return 'ok';
    });
  }

  /**
   * Deletes a list `owner` owns, which removes it from every audience (the foreign key cascades).
   * Returns who was on it and which widgets it was shared with, or null for any other list.
   */
  deleteList(owner: string, id: string): { name: string; members: string[]; widgets: string[] } | null {
    return transaction(this.#db, () => {
      const list = this.ownedList(owner, id);
      if (!list) return null;
      const members = this.members(owner, id);
      const widgets = (
        this.#db.prepare('SELECT widget FROM audience_lists WHERE owner_id = ? AND list_id = ? ORDER BY widget').all(owner, id) as {
          widget: string;
        }[]
      ).map((r) => r.widget);
      for (const widget of widgets) this.#log(owner, widget, say('share.list_deleted', { list: list.name }));
      this.#db.prepare('DELETE FROM lists WHERE id = ? AND owner_id = ?').run(id, owner);
      return { name: list.name, members, widgets };
    });
  }

  /** The widgets of `owner` that are shared with one of their lists. */
  listWidgets(owner: string, id: string): string[] {
    return (this.#db.prepare('SELECT widget FROM audience_lists WHERE owner_id = ? AND list_id = ? ORDER BY widget').all(owner, id) as { widget: string }[]).map((r) => r.widget);
  }

  /**
   * Whether `owner` shares something with `person` by name already, or has them on a list: a person
   * whose handle the owner knows, so that naming them again tells nothing.
   */
  knows(owner: string, person: string): boolean {
    return Boolean(
      this.#db
        .prepare(
          `SELECT 1 FROM person_shares WHERE owner_id = ? AND person_id = ?
           UNION ALL SELECT 1 FROM list_members m JOIN lists l ON l.id = m.list_id WHERE l.owner_id = ? AND m.user_id = ? LIMIT 1`,
        )
        .get(owner, person, owner, person),
    );
  }

  /** The people `knows` is true of, by name: whom the owner can be offered where they choose somebody. */
  known(owner: string): AccountUser[] {
    return this.#db
      .prepare(
        `SELECT handle, name FROM users WHERE kind = 'person' AND id IN (
           SELECT person_id FROM person_shares WHERE owner_id = ?1
           UNION SELECT m.user_id FROM list_members m JOIN lists l ON l.id = m.list_id WHERE l.owner_id = ?1 AND m.user_id <> ?1)
         ORDER BY name COLLATE NOCASE, handle`,
      )
      .all(owner) as unknown as AccountUser[];
  }

  /** Whether there is an account with this id. */
  #exists(id: string): boolean {
    return Boolean(this.#db.prepare('SELECT 1 FROM users WHERE id = ?').get(id));
  }

  addMember(owner: string, id: string, member: string): AddMemberResult {
    return transaction(this.#db, () => {
      if (!this.ownedList(owner, id)) return 'not_found';
      if (!this.#exists(member)) return 'unknown_user';
      if (member === owner) return 'self';
      if (this.#db.prepare('SELECT 1 FROM list_members WHERE list_id = ? AND user_id = ?').get(id, member)) return 'already';
      const { count } = this.#db.prepare('SELECT COUNT(*) AS count FROM list_members WHERE list_id = ?').get(id) as { count: number };
      if (count >= LIST_MAX_MEMBERS) return 'full';
      this.#db.prepare('INSERT INTO list_members (list_id, user_id, added_at) VALUES (?, ?, ?)').run(id, member, this.#iso());
      return 'added';
    });
  }

  /**
   * Takes `member` off a list. The list's owner may remove anyone; anyone else only themself, and
   * only from a list they are on. Returns the list's owner, or null (not found) otherwise.
   */
  removeMember(actor: string, id: string, member: string): { owner: string; removed: boolean } | null {
    if (!LIST_ID_PATTERN.test(id)) return null;
    return transaction(this.#db, () => {
      const list = this.#db.prepare('SELECT owner_id FROM lists WHERE id = ?').get(id) as { owner_id: string } | undefined;
      if (!list) return null;
      const isOwner = list.owner_id === actor;
      if (!isOwner && actor !== member) return null;
      const removed = this.#db.prepare('DELETE FROM list_members WHERE list_id = ? AND user_id = ?').run(id, member).changes > 0;
      if (!isOwner && !removed) return null;
      return { owner: list.owner_id, removed };
    });
  }

  #nameTaken(owner: string, name: string, except: string | null): boolean {
    return Boolean(
      this.#db.prepare('SELECT 1 FROM lists WHERE owner_id = ? AND name = ? COLLATE NOCASE AND id IS NOT ?').get(owner, name, except),
    );
  }

  // --- audiences --------------------------------------------------------------

  audience(owner: string, widget: string): AudienceRecord {
    return this.audiences(owner, widget).get(widget) ?? emptyAudience();
  }

  /** Every widget of `owner` with an audience (or just `only`). */
  audiences(owner: string, only?: string): Map<string, AudienceRecord> {
    const filter = (column: string) => (only === undefined ? '' : ` AND ${column} = ?`);
    const args = only === undefined ? [owner] : [owner, only];
    const out = new Map<string, AudienceRecord>();
    const entry = (widget: string): AudienceRecord => {
      let audience = out.get(widget);
      if (!audience) {
        audience = emptyAudience();
        out.set(widget, audience);
      }
      return audience;
    };
    const lists = this.#db
      .prepare(
        `SELECT a.widget, l.id, l.name, a.access FROM audience_lists a JOIN lists l ON l.id = a.list_id AND l.owner_id = a.owner_id
         WHERE a.owner_id = ?${filter('a.widget')} ORDER BY l.name COLLATE NOCASE, l.id`,
      )
      .all(...args) as { widget: string; id: string; name: string; access: string }[];
    for (const row of lists) entry(row.widget).lists.push({ id: row.id, name: row.name, access: accessOf(row.access) });
    const persons = this.#db
      .prepare(
        `SELECT s.widget, u.id, u.handle, u.name, s.access FROM person_shares s JOIN users u ON u.id = s.person_id
         WHERE s.owner_id = ?${filter('s.widget')} ORDER BY u.name COLLATE NOCASE, u.handle`,
      )
      .all(...args) as { widget: string; id: string; handle: string; name: string; access: string }[];
    for (const { widget, access, ...person } of persons) entry(widget).persons.push({ ...person, access: accessOf(access) });
    const instance = this.#db.prepare(`SELECT widget, access FROM instance_shares WHERE owner_id = ?${filter('widget')}`).all(...args) as {
      widget: string;
      access: string;
    }[];
    for (const row of instance) entry(row.widget).instance = accessOf(row.access);
    if (this.#pages()) {
      const page = this.#db.prepare(`SELECT widget FROM page_shares WHERE owner_id = ?${filter('widget')}`).all(...args) as { widget: string }[];
      for (const row of page) entry(row.widget).page = true;
    }
    const links = this.#db
      .prepare(`SELECT widget, token, hash, created_at FROM public_links WHERE owner_id = ?${filter('widget')}`)
      .all(...args) as { widget: string; token: string; hash: string; created_at: string }[];
    for (const row of links) {
      entry(row.widget).public = { owner, widget: row.widget, token: row.token, hash: row.hash, createdAt: row.created_at };
    }
    return new Map([...out.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  }

  /**
   * Replaces the list, instance and page part of an audience, with what each list and everyone on
   * the server may do; `page` undefined keeps the page part. The people it is shared with one by one
   * stay (sharePerson, stopPerson). Every list must
   * belong to `owner`; otherwise nothing changes and the result is `unknown_list`. A list named
   * twice counts with the access it was named with last.
   */
  setAudience(
    owner: string,
    widget: string,
    lists: readonly AudienceList[],
    instance: false | ShareAccess,
    page?: boolean,
  ): { ok: true } | { ok: false; reason: 'unknown_list' } {
    return transaction(this.#db, () => this.#setAudience(owner, widget, lists, instance, page, this.#iso()));
  }

  /**
   * Shares each of `widgets` with `lists`, `persons` and, unless false, everyone on the server, in one
   * go: what each widget is shared with besides stays, a list or person it has gets the access named
   * here, and every share it gets is made at the same moment (the receiver's notices tell such shares
   * together). Nothing changes when a list is not the owner's or a person cannot be shared with.
   */
  shareMany(owner: string, widgets: readonly string[], lists: readonly AudienceList[], persons: readonly AudiencePerson[], instance: false | ShareAccess): SetAudienceResult {
    const at = this.#iso();
    return transaction(this.#db, () => {
      if (lists.some((l) => !this.ownedList(owner, l.id))) return { ok: false, reason: 'unknown_list' };
      const unknown = persons.find((p) => !this.#exists(p.id));
      if (unknown) return { ok: false, reason: 'unknown_user', person: unknown.id };
      if (persons.some((p) => p.id === owner)) return { ok: false, reason: 'self' };
      const audiences = this.audiences(owner);
      for (const widget of widgets) {
        const all = new Set([...(audiences.get(widget)?.persons ?? []), ...persons].map((p) => p.id));
        if (all.size > PERSONS_PER_TILE) return { ok: false, reason: 'too_many' };
      }
      for (const widget of widgets) {
        for (const person of persons) this.#sharePerson(owner, widget, person.id, person.access, at);
        const before = this.audience(owner, widget);
        const kept = before.lists.filter((l) => !lists.some((c) => c.id === l.id)).map((l) => ({ id: l.id, access: l.access }));
        this.#setAudience(owner, widget, [...kept, ...lists], instance || before.instance, undefined, at);
      }
      return { ok: true };
    });
  }

  /**
   * Shares `widget` with one account, or changes what they may do. Whom else it is shared with stays.
   * An account that is not there is `unknown_user`, as for a list's member.
   */
  sharePerson(owner: string, widget: string, person: string, access: ShareAccess): SharePersonResult {
    return transaction(this.#db, () => {
      if (!this.#exists(person)) return 'unknown_user';
      if (person === owner) return 'self';
      const { persons } = this.audience(owner, widget);
      if (persons.length >= PERSONS_PER_TILE && !persons.some((p) => p.id === person)) return 'too_many';
      this.#sharePerson(owner, widget, person, access, this.#iso());
      return 'ok';
    });
  }

  /** The change itself, inside the caller's transaction, for a person that exists and is not the owner. */
  #sharePerson(owner: string, widget: string, person: string, access: ShareAccess, at: string): void {
    const before = this.#db.prepare('SELECT access FROM person_shares WHERE owner_id = ? AND widget = ? AND person_id = ?').get(owner, widget, person) as { access: string } | undefined;
    if (before && accessOf(before.access) === access) return;
    if (before) this.#db.prepare('UPDATE person_shares SET access = ? WHERE owner_id = ? AND widget = ? AND person_id = ?').run(access, owner, widget, person);
    else this.#db.prepare('INSERT INTO person_shares (owner_id, widget, person_id, access, shared_at) VALUES (?, ?, ?, ?, ?)').run(owner, widget, person, access, at);
    const code = before ? (access === 'edit' ? 'share.person_now_edit' : 'share.person_now_view') : access === 'edit' ? 'share.person_shared_edit' : 'share.person_shared';
    this.#log(owner, widget, say(code, this.#personValues(person)));
  }

  /** Stops sharing `widget` with one person. False when it was not shared with them this way. A list they are on still shows it. */
  stopPerson(owner: string, widget: string, person: string): boolean {
    return transaction(this.#db, () => {
      const said = say('share.person_stopped', this.#personValues(person));
      const removed = this.#db.prepare('DELETE FROM person_shares WHERE owner_id = ? AND widget = ? AND person_id = ?').run(owner, widget, person).changes > 0;
      if (removed) this.#log(owner, widget, said);
      return removed;
    });
  }

  /**
   * `person` no longer wants what `owner` shares with them one by one (a list is left by itself,
   * removeMember). Returns the widgets it ended for; the owner's log says who left.
   */
  leaveOwner(person: string, owner: string): string[] {
    return transaction(this.#db, () => {
      const widgets = this.personWidgets(owner, person);
      if (widgets.length === 0) return [];
      const said = say('share.person_left', this.#personValues(person));
      this.#db.prepare('DELETE FROM person_shares WHERE owner_id = ? AND person_id = ?').run(owner, person);
      for (const widget of widgets) this.#log(owner, widget, said);
      return widgets;
    });
  }

  /** The widgets `owner` shares with `person` without a list. */
  personWidgets(owner: string, person: string): string[] {
    return (this.#db.prepare('SELECT widget FROM person_shares WHERE owner_id = ? AND person_id = ? ORDER BY widget').all(owner, person) as { widget: string }[]).map((r) => r.widget);
  }

  /** Who shares something with `person` without a list, by name. */
  personOwners(person: string): KnownAccount[] {
    return this.#db
      .prepare('SELECT DISTINCT u.id, u.handle, u.name FROM person_shares s JOIN users u ON u.id = s.owner_id WHERE s.person_id = ? ORDER BY u.name COLLATE NOCASE, u.handle')
      .all(person) as unknown as KnownAccount[];
  }

  /** A person as the owner's log names them; deletions.ts finds such an entry by `handle`. */
  #personValues(person: string): { name: string; handle: string } {
    const row = this.#db.prepare('SELECT handle, name FROM users WHERE id = ?').get(person) as { handle: string; name: string } | undefined;
    return { name: row?.name ?? person, handle: row?.handle ?? person };
  }

  // --- the titles of tiles that were shared ---------------------------------------------------------

  /**
   * Keeps what a tile of another account on `viewer`'s board is called, while they may see it: what
   * their board still says of it once the share ended. Written only when it changed.
   */
  noteTitle(viewer: string, owner: string, widget: string, title: SharedTitle): void {
    const json = JSON.stringify(title);
    const row = this.#db.prepare('SELECT title FROM shared_titles WHERE viewer_id = ? AND owner_id = ? AND widget = ?').get(viewer, owner, widget) as { title: string } | undefined;
    if (row?.title === json) return;
    this.#db
      .prepare('INSERT INTO shared_titles (viewer_id, owner_id, widget, title) VALUES (?, ?, ?, ?) ON CONFLICT (viewer_id, owner_id, widget) DO UPDATE SET title = excluded.title')
      .run(viewer, owner, widget, json);
  }

  /** What `viewer`'s board last showed of a tile, with who shared it, by the name they have now; null when it never did. */
  keptTitle(viewer: string, owner: string, widget: string): EndedShare | null {
    const row = this.#db
      .prepare('SELECT t.title, u.handle, u.name FROM shared_titles t JOIN users u ON u.id = t.owner_id WHERE t.viewer_id = ? AND t.owner_id = ? AND t.widget = ?')
      .get(viewer, owner, widget) as { title: string; handle: string; name: string } | undefined;
    return row ? { owner: { handle: row.handle, name: row.name }, title: JSON.parse(row.title) as SharedTitle } : null;
  }

  /** Forgets the titles of the tiles that are not on `viewer`'s board (`refs`, `@owner/name`). */
  keepTitles(viewer: string, refs: ReadonlySet<string>): void {
    const rows = this.#db.prepare('SELECT t.owner_id, t.widget, u.handle FROM shared_titles t JOIN users u ON u.id = t.owner_id WHERE t.viewer_id = ?').all(viewer) as { owner_id: string; widget: string; handle: string }[];
    for (const row of rows) {
      if (refs.has(widgetRef(row.handle, row.widget))) continue;
      this.#db.prepare('DELETE FROM shared_titles WHERE viewer_id = ? AND owner_id = ? AND widget = ?').run(viewer, row.owner_id, row.widget);
    }
  }

  /** Forgets what `viewer`'s board showed of `owner`: the person left by themself, so nobody stopped sharing. */
  forgetTitles(viewer: string, owner: string): void {
    this.#db.prepare('DELETE FROM shared_titles WHERE viewer_id = ? AND owner_id = ?').run(viewer, owner);
  }

  /** setAudience's change, inside the caller's transaction, with its new shares made at `at`. */
  #setAudience(
    owner: string,
    widget: string,
    lists: readonly AudienceList[],
    instance: false | ShareAccess,
    page: boolean | undefined,
    at: string,
  ): { ok: true } | { ok: false; reason: 'unknown_list' } {
    const wanted = new Map(lists.map((l) => [l.id, l.access]));
    const names = new Map<string, string>();
    for (const id of wanted.keys()) {
      const list = this.ownedList(owner, id);
      if (!list) return { ok: false, reason: 'unknown_list' };
      names.set(id, list.name);
    }
    const before = this.audience(owner, widget);
    const had = new Map(before.lists.map((l) => [l.id, l.access]));
    for (const list of before.lists) {
      if (names.has(list.id)) continue;
      this.#db.prepare('DELETE FROM audience_lists WHERE owner_id = ? AND widget = ? AND list_id = ?').run(owner, widget, list.id);
      this.#log(owner, widget, say('share.list_stopped', { list: list.name }));
    }
    for (const [id, name] of names) {
      const access = wanted.get(id) ?? 'view';
      const previous = had.get(id);
      if (previous === access) continue;
      if (previous === undefined) {
        this.#db.prepare('INSERT INTO audience_lists (owner_id, widget, list_id, access, shared_at) VALUES (?, ?, ?, ?, ?)').run(owner, widget, id, access, at);
        this.#log(owner, widget, say(access === 'edit' ? 'share.list_shared_edit' : 'share.list_shared', { list: name }));
      } else {
        this.#db.prepare('UPDATE audience_lists SET access = ? WHERE owner_id = ? AND widget = ? AND list_id = ?').run(access, owner, widget, id);
        this.#log(owner, widget, say(access === 'edit' ? 'share.list_now_edit' : 'share.list_now_view', { list: name }));
      }
    }
    if (instance && !before.instance) {
      this.#db.prepare('INSERT INTO instance_shares (owner_id, widget, access, shared_at) VALUES (?, ?, ?, ?)').run(owner, widget, instance, at);
      this.#log(owner, widget, say(instance === 'edit' ? 'share.instance_shared_edit' : 'share.instance_shared'));
    } else if (instance && before.instance !== instance) {
      this.#db.prepare('UPDATE instance_shares SET access = ? WHERE owner_id = ? AND widget = ?').run(instance, owner, widget);
      this.#log(owner, widget, say(instance === 'edit' ? 'share.instance_now_edit' : 'share.instance_now_view'));
    } else if (!instance && before.instance) {
      this.#db.prepare('DELETE FROM instance_shares WHERE owner_id = ? AND widget = ?').run(owner, widget);
      this.#log(owner, widget, say('share.instance_stopped'));
    }
    if (page === true && !before.page) {
      this.#db.prepare('INSERT INTO page_shares (owner_id, widget) VALUES (?, ?)').run(owner, widget);
      this.#log(owner, widget, say('share.page_on'));
    } else if (page === false && before.page) {
      this.#db.prepare('DELETE FROM page_shares WHERE owner_id = ? AND widget = ?').run(owner, widget);
      this.#log(owner, widget, say('share.page_off'));
    }
    return { ok: true };
  }

  /** A new public link for the widget, replacing an existing one. Returns it and the replaced one. */
  createPublicLink(owner: string, widget: string): { link: PublicLinkRecord; replaced: PublicLinkRecord | null } {
    const token = randomSecret();
    return transaction(this.#db, () => {
      const replaced = this.audience(owner, widget).public;
      const link: PublicLinkRecord = { owner, widget, token, hash: hashSecret(token), createdAt: this.#iso() };
      this.#db
        .prepare(
          `INSERT INTO public_links (owner_id, widget, token, hash, created_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (owner_id, widget) DO UPDATE SET token = excluded.token, hash = excluded.hash, created_at = excluded.created_at`,
        )
        .run(owner, widget, link.token, link.hash, link.createdAt);
      this.#log(owner, widget, say(replaced ? 'share.link_replaced' : 'share.link_created'));
      return { link, replaced };
    });
  }

  /** Revokes the widget's public link. Returns the revoked link, or null when there was none. */
  revokePublicLink(owner: string, widget: string): PublicLinkRecord | null {
    return transaction(this.#db, () => {
      const link = this.audience(owner, widget).public;
      if (!link) return null;
      this.#db.prepare('DELETE FROM public_links WHERE owner_id = ? AND widget = ?').run(owner, widget);
      this.#log(owner, widget, say('share.link_revoked'));
      return link;
    });
  }

  /** The link behind a public token, or null for an unknown or revoked one. */
  publicLink(token: string): PublicLinkRecord | null {
    if (!PUBLIC_TOKEN_PATTERN.test(token)) return null;
    return this.publicLinkByHash(hashSecret(token));
  }

  publicLinkByHash(hash: string): PublicLinkRecord | null {
    const row = this.#db.prepare('SELECT owner_id, widget, token, hash, created_at FROM public_links WHERE hash = ?').get(hash) as
      | { owner_id: string; widget: string; token: string; hash: string; created_at: string }
      | undefined;
    return row ? { owner: row.owner_id, widget: row.widget, token: row.token, hash: row.hash, createdAt: row.created_at } : null;
  }

  /**
   * Deletes the whole audience of a widget, public link included, and logs `change`. Returns what
   * it was, or null when the widget had none.
   */
  removeAudience(owner: string, widget: string, change: Sentence): AudienceRecord | null {
    return transaction(this.#db, () => {
      const before = this.audience(owner, widget);
      // A stored "on my page" goes too, also while pages are off and it counts for nothing.
      const storedPage = this.#db.prepare('DELETE FROM page_shares WHERE owner_id = ? AND widget = ?').run(owner, widget).changes > 0;
      if (isEmptyAudience(before)) {
        if (storedPage) this.#log(owner, widget, change);
        return null;
      }
      this.#db.prepare('DELETE FROM audience_lists WHERE owner_id = ? AND widget = ?').run(owner, widget);
      this.#db.prepare('DELETE FROM person_shares WHERE owner_id = ? AND widget = ?').run(owner, widget);
      this.#db.prepare('DELETE FROM instance_shares WHERE owner_id = ? AND widget = ?').run(owner, widget);
      this.#db.prepare('DELETE FROM page_shares WHERE owner_id = ? AND widget = ?').run(owner, widget);
      this.#db.prepare('DELETE FROM public_links WHERE owner_id = ? AND widget = ?').run(owner, widget);
      this.#log(owner, widget, change);
      return before;
    });
  }

  /**
   * Deletes the stored "on my page" of every widget not in `keep` (the published snapshot), and
   * logs it. While pages are off such a flag is in no audience anyone reads, so the usual ending of a
   * share (shares.ts) does not see it; a later widget of the same name must not inherit it either.
   */
  dropPageShares(owner: string, keep: ReadonlySet<string>, change: Sentence): void {
    transaction(this.#db, () => {
      const rows = this.#db.prepare('SELECT widget FROM page_shares WHERE owner_id = ?').all(owner) as { widget: string }[];
      for (const { widget } of rows) {
        if (keep.has(widget)) continue;
        this.#db.prepare('DELETE FROM page_shares WHERE owner_id = ? AND widget = ?').run(owner, widget);
        this.#log(owner, widget, change);
      }
    });
  }

  // --- access ---------------------------------------------------------

  /**
   * Why `visitor` may see `owner`'s widget: `person` when it is shared with them, `list` when they are
   * on a list of the owner's in the widget's audience (never which, or how many), `instance` when it is shared
   * with every user and the visitor is signed in, and `page` when it is on the owner's page and the
   * page is on. Null when nothing admits the visitor, and always for the owner (who uses their own
   * paths). Whether the widget is in the published snapshot is checked by the caller (shares.ts).
   *
   * A stand-in counts as signed in and as a member of exactly its lists, so "view as" gets what a
   * real member would get, never more.
   */
  access(visitor: Visitor, owner: string, widget: string): string[] | null {
    return this.admission(visitor, owner, widget)?.via ?? null;
  }

  /**
   * `access`, and what the visitor may do: `edit` only for a signed-in user
   * whom a share with them, a list or "everyone on this server" admits with edit. The strongest way in
   * counts. Somebody who is not signed in, a stand-in, "on my page" and a public link only ever
   * view. Names of editors are for those admitted by name or as users of the server.
   */
  admission(visitor: Visitor, owner: string, widget: string): Admission | null {
    if (visitor.kind === 'user') return this.admittedAmong(owner, widget, [visitor.id]).get(visitor.id) ?? null;
    const open = this.#openShare(owner, widget);
    if (visitor.kind === 'anonymous') return admit('nobody', { person: null, list: null }, open);
    const lists = this.#db
      .prepare(
        `SELECT l.id FROM audience_lists a JOIN lists l ON l.id = a.list_id AND l.owner_id = a.owner_id
         WHERE a.owner_id = ? AND a.widget = ?`,
      )
      .all(owner, widget) as { id: string }[];
    // What the lists allow is not asked: a stand-in only views.
    return admit('stand-in', { person: null, list: lists.some((l) => visitor.lists.includes(l.id)) ? 'view' : null }, open);
  }

  /**
   * `admission` of many signed-in users at once: each of `users` whom it admits, with what it says of
   * them. For what goes to everybody who may see the widget, which can be everyone who has the board
   * open: what the widget is shared with is read once, however many are asked about.
   */
  admittedAmong(owner: string, widget: string, users: Iterable<string>): Map<string, Admission> {
    const asked = new Set(users);
    const out = new Map<string, Admission>();
    if (asked.size === 0) return out;
    const open = this.#openShare(owner, widget);
    // Of one user their own rows are read, of several everybody's: LISTS_PER_USER lists of LIST_MAX_MEMBERS at most.
    const [only] = asked.size === 1 ? asked : [];
    const narrow = (column: string) => (only === undefined ? '' : ` AND ${column} = ?`);
    const args = only === undefined ? [owner, widget] : [owner, widget, only];
    const persons = accessByPerson(
      this.#db.prepare(`SELECT person_id AS person, access FROM person_shares WHERE owner_id = ? AND widget = ?${narrow('person_id')}`).all(...args) as { person: string; access: string }[],
    );
    const members = accessByPerson(
      this.#db
        .prepare(
          `SELECT m.user_id AS person, a.access FROM audience_lists a
           JOIN lists l ON l.id = a.list_id AND l.owner_id = a.owner_id
           JOIN list_members m ON m.list_id = a.list_id
           WHERE a.owner_id = ? AND a.widget = ?${narrow('m.user_id')}`,
        )
        .all(...args) as { person: string; access: string }[],
    );
    const known = this.#db.prepare('SELECT u.id FROM json_each(?) asked JOIN users u ON u.id = asked.value').all(JSON.stringify([...asked])) as { id: string }[];
    const accounts = new Set(known.map((row) => row.id));
    for (const user of asked) {
      const who = user === owner ? 'owner' : accounts.has(user) ? 'account' : 'nobody';
      const admission = admit(who, { person: persons.get(user) ?? null, list: members.get(user) ?? null }, open);
      if (admission) out.set(user, admission);
    }
    return out;
  }

  /** What a widget is shared with whoever comes. */
  #openShare(owner: string, widget: string): OpenShare {
    const instance = this.#db.prepare('SELECT access FROM instance_shares WHERE owner_id = ? AND widget = ?').get(owner, widget) as { access: string } | undefined;
    return { instance: instance ? accessOf(instance.access) : null, page: this.#onPage(owner, widget) };
  }

  /** On the owner's page, and the page is on (a reserved handle never has one). */
  #onPage(owner: string, widget: string): boolean {
    if (!this.#pages()) return false;
    const on = this.#db
      .prepare('SELECT u.handle FROM page_shares s JOIN pages p ON p.user_id = s.owner_id AND p.enabled = 1 JOIN users u ON u.id = s.owner_id WHERE s.owner_id = ? AND s.widget = ?')
      .get(owner, widget) as { handle: string } | undefined;
    return on !== undefined && !isReservedHandle(on.handle);
  }

  /**
   * Candidates for a widget's events: the people it is shared with, members of its lists, and whether every signed-in user may
   * see it (shared with everyone, or on a page that is on).
   */
  viewers(owner: string, widget: string): { users: string[]; instance: boolean } {
    const rows = this.#db
      .prepare(
        `SELECT m.user_id FROM audience_lists a JOIN list_members m ON m.list_id = a.list_id
         WHERE a.owner_id = ? AND a.widget = ? AND m.user_id <> ?
         UNION SELECT person_id FROM person_shares WHERE owner_id = ? AND widget = ?`,
      )
      .all(owner, widget, owner, owner, widget) as { user_id: string }[];
    const instance = Boolean(this.#db.prepare('SELECT 1 FROM instance_shares WHERE owner_id = ? AND widget = ?').get(owner, widget));
    return { users: rows.map((r) => r.user_id), instance: instance || this.#onPage(owner, widget) };
  }

  /**
   * The people a widget is shared with by name: those it is shared with one by one and the members of
   * the owner's lists in its audience, each once, without the owner. "Everyone on this server", the page
   * and a public link name nobody.
   */
  listPeople(owner: string, widget: string): string[] {
    const rows = this.#db
      .prepare(
        `SELECT m.user_id FROM audience_lists a
         JOIN lists l ON l.id = a.list_id AND l.owner_id = a.owner_id
         JOIN list_members m ON m.list_id = a.list_id
         JOIN users u ON u.id = m.user_id
         WHERE a.owner_id = ? AND a.widget = ? AND m.user_id <> ?
         UNION SELECT person_id FROM person_shares WHERE owner_id = ? AND widget = ?
         ORDER BY 1`,
      )
      .all(owner, widget, owner, owner, widget) as { user_id: string }[];
    return rows.map((r) => r.user_id);
  }

  /** The owner's widgets that somebody else may change now: one person, a member of a list, or everyone on the server. */
  editedByOthers(owner: string): Set<string> {
    const rows = this.#db
      .prepare(
        `SELECT widget FROM person_shares WHERE owner_id = ?1 AND access = 'edit'
         UNION SELECT a.widget FROM audience_lists a
           JOIN lists l ON l.id = a.list_id AND l.owner_id = a.owner_id
           JOIN list_members m ON m.list_id = a.list_id
           WHERE a.owner_id = ?1 AND a.access = 'edit' AND m.user_id <> ?1
         UNION SELECT widget FROM instance_shares WHERE owner_id = ?1 AND access = 'edit'`,
      )
      .all(owner) as { widget: string }[];
    return new Set(rows.map((r) => r.widget));
  }

  /** The owner's lists by id, for the "view as" choices. */
  ownedLists(owner: string): { id: string; name: string }[] {
    return this.#db.prepare('SELECT id, name FROM lists WHERE owner_id = ? ORDER BY name COLLATE NOCASE, id').all(owner) as { id: string; name: string }[];
  }

  /** Every widget of another user that `viewer` may see, with the reasons, before the snapshot check. */
  sharedWith(viewer: string): { owner: string; widget: string; via: string[] }[] {
    const out = new Map<string, { owner: string; widget: string; via: string[] }>();
    const entry = (owner: string, widget: string) => {
      const key = `${owner}/${widget}`;
      let item = out.get(key);
      if (!item) {
        item = { owner, widget, via: [] };
        out.set(key, item);
      }
      return item;
    };
    const persons = this.#db.prepare('SELECT owner_id, widget FROM person_shares WHERE person_id = ?').all(viewer) as { owner_id: string; widget: string }[];
    for (const row of persons) entry(row.owner_id, row.widget).via.push(VIA_PERSON);
    const lists = this.#db
      .prepare(
        `SELECT DISTINCT a.owner_id, a.widget FROM list_members m
         JOIN audience_lists a ON a.list_id = m.list_id
         JOIN lists l ON l.id = a.list_id AND l.owner_id = a.owner_id
         WHERE m.user_id = ? AND a.owner_id <> ?`,
      )
      .all(viewer, viewer) as { owner_id: string; widget: string }[];
    for (const row of lists) entry(row.owner_id, row.widget).via.push(VIA_LIST);
    const instance = this.#db
      .prepare('SELECT owner_id, widget FROM instance_shares WHERE owner_id <> ? AND EXISTS (SELECT 1 FROM users WHERE id = ?)')
      .all(viewer, viewer) as { owner_id: string; widget: string }[];
    for (const row of instance) entry(row.owner_id, row.widget).via.push(VIA_INSTANCE);
    return [...out.values()];
  }

  /** The owner's lists in a widget's audience whose members may edit, and whether everyone on the server may. */
  editors(owner: string, widget: string): { lists: string[]; instance: boolean } {
    const audience = this.audience(owner, widget);
    return { lists: audience.lists.filter((l) => l.access === 'edit').map((l) => l.name), instance: audience.instance === 'edit' };
  }

  // --- the log -----------------------------------------------------------------------------

  /** The owner's last 200 audience changes, newest first, each with its code when it has one. */
  log(owner: string): ShareLogEntry[] {
    const rows = this.#db.prepare('SELECT at, widget, change, said FROM share_log WHERE owner_id = ? ORDER BY id DESC LIMIT ?').all(owner, SHARE_LOG_MAX) as unknown as (ShareLogEntry & {
      said: string | null;
    })[];
    return rows.map(({ said, ...entry }) => {
      const changeSaid = storedSaid(said);
      return changeSaid ? { ...entry, changeSaid } : entry;
    });
  }

  /** Records a change made elsewhere (the switch that lets a tile know its people, people.ts), with its code. */
  note(owner: string, widget: string, change: Sentence): void {
    transaction(this.#db, () => this.#log(owner, widget, change));
  }

  /** Records a change, with its code. Called inside the transaction that makes it. */
  #log(owner: string, widget: string, change: Sentence): void {
    this.#db
      .prepare('INSERT INTO share_log (owner_id, at, widget, change, said) VALUES (?, ?, ?, ?, ?)')
      .run(owner, this.#iso(), widget, change.text, change.said ? JSON.stringify(change.said) : null);
    this.#db
      .prepare(
        `DELETE FROM share_log WHERE owner_id = ? AND id NOT IN (
           SELECT id FROM share_log WHERE owner_id = ? ORDER BY id DESC LIMIT ?)`,
      )
      .run(owner, owner, SHARE_LOG_MAX);
    this.#onChange(owner, change);
  }
}
