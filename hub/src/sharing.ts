// Lists, audiences, public links and the record of what was shared, kept in hub.sqlite next to the
// accounts. What they are, every change of them and the one decision who may see somebody else's tile,
// and what they may do with it, is in Rust (crates/storage/src/directory/sharing), which answers the
// questions that this file asks; shares.ts adds the published snapshot to that decision. Single notes
// that a person shows to others are none of this: entry-shares.ts keeps and decides them.
//
// Every method takes the acting user, or whose tile it is, from the session or the workspace token,
// never from the request. A list id or a widget name from a request only ever narrows a lookup that is
// already keyed by that user, so another user's list behaves exactly like one that does not exist.

import { randomBytes } from 'node:crypto';
import type { KnownAccount } from './account-ids.ts';
import { sayAgain, type HubCode } from './said.ts';
import { hashSecret, randomSecret } from './secrets.ts';
import { saidOf, type AccountUser, type EndedShare, type OwnedList, type ShareAccess, type SharedTitle, type ShareLogEntry } from './shared/types.ts';
import type { Database } from './sqlite-db.ts';

/** The most characters of a list's name. */
export const LIST_NAME_MAX = 40;
// What crates/storage/src/directory/sharing keeps to, for the messages and what is checked before it is asked.
export const LIST_MAX_MEMBERS = 50;
export const LISTS_PER_USER = 20;
/** The most people one tile is shared with one by one. */
export const PERSONS_PER_TILE = 50;
export const SHARE_LOG_MAX = 200;
export const PUBLIC_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * A way in which a visitor may see a tile: it is shared with them alone (`person`), with a list of the
 * owner's that they are on (`list`, never which), with everyone on this server (`instance`), or it is on
 * the owner's page (`page`).
 */
export type Way = 'person' | 'list' | 'instance' | 'page';

/** Whether somebody admitted by `via` may be told who changed a tile: not by its owner's page alone. */
export const namesTold = (via: readonly string[]): boolean => via.some((way) => way !== 'page');

/**
 * Who looks. Every read of someone else's widget names one:
 *
 * - `user`: a signed-in account;
 * - `anonymous`: nobody signed in, on a page;
 * - `stand-in`: the owner's "view as": a signed-in account that is on exactly these of the owner's
 *   lists and nothing else. It can never see more than a real member of those lists.
 */
export type Visitor = { kind: 'user'; id: string } | { kind: 'anonymous' } | { kind: 'stand-in'; lists: readonly string[] };

export const ANONYMOUS: Visitor = { kind: 'anonymous' };
export const asUser = (id: string): Visitor => ({ kind: 'user', id });

/**
 * How a visitor sees someone else's widget: by which ways, what they may do (`edit` only for an account
 * that a share with them, a list or "everyone on this server" lets edit), and whether they may be told
 * who changed it.
 */
interface Admission {
  via: Way[];
  access: ShareAccess;
  named: boolean;
}

export interface PublicLinkRecord {
  owner: string;
  tile: string;
  token: string;
  /** SHA-256 of the token: the key of the link's event streams and sealed addresses. */
  hash: string;
  createdAt: string;
}

export interface AudienceRecord {
  lists: { id: string; name: string; access: ShareAccess }[];
  /** The people it is shared with one by one, by name. */
  persons: (KnownAccount & { access: ShareAccess })[];
  /** Everyone on this server, and what they may do. */
  everyone: ShareAccess | null;
  /** The public link, which only shows it. */
  link: PublicLinkRecord | null;
  /** "On my page". Admits visitors only while the page is on. */
  page: boolean;
}

export function isEmptyAudience(audience: AudienceRecord): boolean {
  return !sharedByName(audience) && !audience.everyone && !audience.link && !audience.page;
}

/** Whether it is shared with people by name: with a list, or with somebody without one. */
export function sharedByName(audience: { lists: readonly unknown[]; persons: readonly unknown[] }): boolean {
  return audience.lists.length > 0 || audience.persons.length > 0;
}

/** A list or a person in an audience, and what they may do. */
export interface Share {
  id: string;
  access: ShareAccess;
}

/** What became of a change of an audience: a list that is not the owner's, the owner's own tile, too many people, or an account that is not there. */
export type SharedResult = 'done' | 'noList' | 'own' | 'tooMany' | { noPerson: string };

/** The sentences about sharing that name nobody. */
export type SharingCode = Extract<HubCode, `share.${string}`>;

export class SharingStore {
  readonly #db: Database;
  readonly #now: () => number;
  readonly #onChange: (owner: string, change: SharingCode) => void;

  /** `onChange` hears of every line that a change here wrote in the owner's log, by its code. */
  constructor(db: Database, now: () => number = Date.now, onChange: (owner: string, change: SharingCode) => void = () => {}) {
    this.#db = db;
    this.#now = now;
    this.#onChange = onChange;
  }

  #ask<T>(question: Record<string, object>): T {
    return this.#db.ask<T>({ sharing: question }, this.#now());
  }

  /** Asks for a change of what `owner` shares, which may write lines in their log. */
  #change<T>(owner: string, question: Record<string, object>): T {
    const { answer, logged } = this.#ask<{ answer: T; logged: SharingCode[] }>(question);
    for (const change of logged) this.#onChange(owner, change);
    return answer;
  }

  // --- lists ------------------------------------------------------------------

  /** The user's own lists with their members, and whose lists the user is a member of (never what those are called). */
  lists(user: string): { owned: OwnedList[]; memberOf: { id: string; owner: KnownAccount }[] } {
    return this.#ask({ lists: { account: user } });
  }

  /** The list, only when `owner` owns it. */
  ownedList(owner: string, id: string): { id: string; name: string } | null {
    return this.#ask({ list: { owner, list: id } });
  }

  /** Member ids of a list `owner` owns; empty for any other list. */
  members(owner: string, id: string): string[] {
    return this.#ask({ members: { owner, list: id } });
  }

  createList(owner: string, name: string): { ok: true; list: OwnedList } | { ok: false; reason: 'taken' | 'tooMany' } {
    const id = randomBytes(12).toString('base64url');
    const created = this.#ask<'done' | 'taken' | 'tooMany'>({ createList: { owner, id, name } });
    return created === 'done' ? { ok: true, list: { id, name, members: [] } } : { ok: false, reason: created };
  }

  renameList(owner: string, id: string, name: string): 'done' | 'noList' | 'taken' {
    return this.#ask({ renameList: { owner, list: id, name } });
  }

  /** Deletes a list `owner` owns, and what is shared with it. Returns who was on it, or null for any other list. */
  deleteList(owner: string, id: string): { members: string[] } | null {
    return this.#change(owner, { deleteList: { owner, list: id } });
  }

  /** The widgets of `owner` that are shared with one of their lists. */
  listWidgets(owner: string, id: string): string[] {
    return this.#ask({ listTiles: { owner, list: id } });
  }

  /**
   * Whether `owner` shares something with `person` by name already, or has them on a list: a person
   * whose handle the owner knows, so that naming them again tells nothing.
   */
  knows(owner: string, person: string): boolean {
    return this.#ask({ knows: { owner, person } });
  }

  /** The people `knows` is true of, by name: whom the owner can be offered where they choose somebody. */
  known(owner: string): AccountUser[] {
    return this.#ask({ known: { owner } });
  }

  addMember(owner: string, id: string, member: string): 'done' | 'already' | 'noList' | 'noPerson' | 'own' | 'full' {
    return this.#ask({ addMember: { owner, list: id, person: member } });
  }

  /**
   * Takes `member` off a list. The list's owner may remove anyone; anyone else only themself, and
   * only from a list they are on. Returns the list's owner, or null (not found) otherwise.
   */
  removeMember(actor: string, id: string, member: string): { owner: string; removed: boolean } | null {
    return this.#ask({ removeMember: { asker: actor, list: id, person: member } });
  }

  // --- audiences --------------------------------------------------------------

  audience(owner: string, widget: string): AudienceRecord {
    return this.#ask({ audience: { owner, tile: widget } });
  }

  /** Every widget of `owner` with an audience, by its name. */
  audiences(owner: string): Map<string, AudienceRecord> {
    return new Map(Object.entries(this.#ask<Record<string, AudienceRecord>>({ audiences: { owner } })));
  }

  /**
   * Replaces the list, everyone and page part of an audience, with what each list and everyone on
   * the server may do; `page` undefined keeps the page part. The people it is shared with one by one
   * stay (sharePerson, stopPerson).
   */
  setAudience(owner: string, widget: string, lists: readonly Share[], everyone: ShareAccess | null, page?: boolean): 'done' | 'noList' {
    return this.#change(owner, { setAudience: { owner, tile: widget, lists: lists.map(shareOf), everyone, page: page ?? null } });
  }

  /**
   * Shares each of `widgets` with `lists`, `persons` and, unless null, everyone on the server, in one
   * go: what each widget is shared with besides stays, a list or person it has gets the access named
   * here, and every share it gets is made at the same moment (the receiver's notices tell such shares
   * together). Nothing changes when any of it is refused.
   */
  shareMany(owner: string, widgets: readonly string[], lists: readonly Share[], persons: readonly Share[], everyone: ShareAccess | null): SharedResult {
    return this.#change(owner, { shareMany: { owner, tiles: widgets, lists: lists.map(shareOf), persons: persons.map(shareOf), everyone } });
  }

  /** Shares `widget` with one account, or changes what they may do. Whom else it is shared with stays. */
  sharePerson(owner: string, widget: string, person: string, access: ShareAccess): SharedResult {
    return this.#change(owner, { sharePerson: { owner, tile: widget, person, access } });
  }

  /** Stops sharing `widget` with one person. False when it was not shared with them this way. A list they are on still shows it. */
  stopPerson(owner: string, widget: string, person: string): boolean {
    return this.#change(owner, { stopPerson: { owner, tile: widget, person } });
  }

  /**
   * `person` no longer wants what `owner` shares with them one by one (a list is left by itself,
   * removeMember). Returns the widgets it ended for.
   */
  leaveOwner(person: string, owner: string): string[] {
    return this.#change(owner, { leave: { person, owner } });
  }

  /** The widgets `owner` shares with `person` without a list. */
  personWidgets(owner: string, person: string): string[] {
    return this.#ask({ personTiles: { owner, person } });
  }

  /** Who shares something with `person` without a list, by name. */
  personOwners(person: string): KnownAccount[] {
    return this.#ask({ personOwners: { person } });
  }

  /** Deletes the whole audience of a widget, public link included, for this reason. Returns what it was, or null when the widget had none. */
  removeAudience(owner: string, widget: string, reason: SharingCode): AudienceRecord | null {
    return this.#change(owner, { endAudience: { owner, tile: widget, reason } });
  }

  /**
   * Deletes the stored "on my page" of every widget not in `keep` (the published snapshot), also while
   * pages are off, for this reason: a later widget of the same name must not inherit it.
   */
  dropPageShares(owner: string, keep: Iterable<string>, reason: SharingCode): void {
    this.#change(owner, { keepOnPage: { owner, tiles: [...keep], reason } });
  }

  // --- public links ---------------------------------------------------------------------------------

  /** A new public link for the widget, replacing an existing one. Returns its token and the replaced one. */
  createPublicLink(owner: string, widget: string): { token: string; replaced: PublicLinkRecord | null } {
    const token = randomSecret();
    return { token, replaced: this.#change(owner, { createLink: { owner, tile: widget, token, hash: hashSecret(token) } }) };
  }

  /** Revokes the widget's public link. Returns the revoked link, or null when there was none. */
  revokePublicLink(owner: string, widget: string): PublicLinkRecord | null {
    return this.#change(owner, { revokeLink: { owner, tile: widget } });
  }

  /** The link behind a public token, or null for an unknown or revoked one. */
  publicLink(token: string): PublicLinkRecord | null {
    return PUBLIC_TOKEN_PATTERN.test(token) ? this.publicLinkByHash(hashSecret(token)) : null;
  }

  publicLinkByHash(hash: string): PublicLinkRecord | null {
    return this.#ask({ link: { hash } });
  }

  // --- access ---------------------------------------------------------

  /**
   * Whether `visitor` may see `owner`'s widget, by which ways, and what they may do. Null when nothing
   * admits the visitor, for a widget of an account that is suspended, and always for the owner (who uses
   * their own paths). Whether the widget is in the published snapshot is checked by the caller (shares.ts).
   */
  admission(visitor: Visitor, owner: string, widget: string): Admission | null {
    return this.#ask({ admission: { visitor, owner, tile: widget } });
  }

  /**
   * `admission` of many signed-in users at once: each of `users` whom it admits, with what it says of
   * them. For what goes to everybody who may see the widget, which can be everyone who has the board open.
   */
  admittedAmong(owner: string, widget: string, users: Iterable<string>): Map<string, Admission> {
    return new Map(this.#ask<[string, Admission][]>({ admitted: { accounts: [...users], owner, tile: widget } }));
  }

  /**
   * Candidates for a widget's events: the people it is shared with, members of its lists, and whether every signed-in user may
   * see it (shared with everyone, or on a page that is on).
   */
  viewers(owner: string, widget: string): { accounts: string[]; everyone: boolean } {
    return this.#ask({ viewers: { owner, tile: widget } });
  }

  /**
   * The people a widget is shared with by name: those it is shared with one by one and the members of
   * the owner's lists in its audience, each once, without the owner. "Everyone on this server", the page
   * and a public link name nobody.
   */
  listPeople(owner: string, widget: string): string[] {
    return this.#ask({ people: { owner, tile: widget } });
  }

  /** The owner's widgets that somebody else may change now: one person, a member of a list, or everyone on the server. */
  editedByOthers(owner: string): Set<string> {
    return new Set(this.#ask<string[]>({ editedByOthers: { owner } }));
  }

  /** Every widget of another user that is shared with `viewer`, before the snapshot check. */
  sharedWith(viewer: string): { owner: string; tile: string }[] {
    return this.#ask({ sharedWith: { account: viewer } });
  }

  // --- the titles of tiles that were shared ---------------------------------------------------------

  /**
   * Keeps what a tile of another account on `viewer`'s board is called, while they may see it: what
   * their board still says of it once the share ended.
   */
  noteTitle(viewer: string, owner: string, widget: string, title: SharedTitle): void {
    this.#ask({ noteTitle: { viewer, owner, tile: widget, title } });
  }

  /** What `viewer`'s board last showed of a tile, with who shared it, by the name they have now; null when it never did. */
  keptTitle(viewer: string, owner: string, widget: string): EndedShare | null {
    return this.#ask({ title: { viewer, owner, tile: widget } });
  }

  /** Forgets the titles of the tiles that are not on `viewer`'s board (`refs`, `@owner/name`). */
  keepTitles(viewer: string, refs: Iterable<string>): void {
    this.#ask({ keepTitles: { viewer, tiles: [...refs] } });
  }

  /** Forgets what `viewer`'s board showed of `owner`: the person left by themself, so nobody stopped sharing. */
  forgetTitles(viewer: string, owner: string): void {
    this.#ask({ forgetTitles: { viewer, owner } });
  }

  // --- the log -----------------------------------------------------------------------------

  /** The owner's last audience changes, newest first, each with its code when it has one. */
  log(owner: string): ShareLogEntry[] {
    const lines = this.#ask<{ at: string; tile: string; text: string; said: unknown }[]>({ log: { owner } });
    return lines.map(({ at, tile, text, said }) => {
      const changeSaid = saidOf(said);
      return { at, widget: tile, change: text || (changeSaid ? sayAgain(changeSaid) : ''), ...(changeSaid ? { changeSaid } : {}) };
    });
  }

  /** Records a change made elsewhere (the switch that lets a tile know its people, people.ts). */
  note(owner: string, widget: string, change: SharingCode): void {
    this.#change(owner, { note: { owner, tile: widget, change } });
  }
}

/** A share alone, of what may have more to it. */
const shareOf = ({ id, access }: Share): Share => ({ id, access });
