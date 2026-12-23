// Single notes that a person shows to others: who may see which, in which words.
//
// An entry is a page's head (its title, kind and first words, by the page's id) or one fact of it (by the
// fact's id). The notes themselves are files of the owner's workspace, which their assistants write; so
// nothing in them says who sees what, and nothing here follows from them:
//
// - Without a right nobody but the owner sees an entry. A fact that is new on a page of which somebody
//   sees others has none.
// - A right opens what it names and nothing else: not the page a link leads to, nor another fact.
// - A right holds for words. It keeps their hash, and what somebody gets is the copy with that hash,
//   made when the person saw those words and pressed for it (or wrote them). Whatever an assistant makes
//   of the file since, another text under the same id included, waits for the person's yes; a change of
//   the person's own passes on what it changed in that entry, and nothing that waits beside it.
// - A link to a page that the reader does not see is left out, and nothing says that there was one.
// - Entries are looked at, by single people with an account of their own: no page account, no list, no
//   link, not everyone on the server.
//
// `sees` is the only place that decides whether somebody sees an entry, as `admission` (sharing.ts) is
// for tiles; everything that goes to a reader passes it, and nobody is told why something is missing.
// Rights are written only on the word of a person's own session (notes-api.ts, shown-api.ts).
//
// The rights are in hub.sqlite (entry_shares), without a word of the notes; the copies in the owner's
// data.sqlite (shown-notes.ts). An owner's copies are read once for a question, and held against the
// rights as they are after that; changes of what one owner shows go one after the other, since each
// follows from the copies there are. A right ends before its copy does, so that a hub that stops in
// between shows less and never more; copies without a right are looked for at every start and every six hours, in
// the pass over all accounts' files (DataStore.sweep).

import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { CONTROL_OR_BIDI } from '@tilee/rules/text';
import { NOTE_LIMITS, type EntryFact, type PageEntries, type ShownFact, type ShownHead } from '@tilee/rules/note-types';
import { toldOf, type KnownAccount } from './account-ids.ts';
import type { AccountStore } from './accounts.ts';
import { InTurn } from './in-turn.ts';
import type { AccountUser, NoteReader, ShownNotePage, ShownOffer, ShownToPerson } from './shared/types.ts';
import { transaction } from './sqlite-db.ts';
import type { DataStore } from './store.ts';
import type { ShownCopy } from './shown-notes.ts';

/** Facts one person can be shown by one owner, and people one owner can show anything to. */
export const ENTRIES_PER_PERSON = 200;
export const PEOPLE_PER_OWNER = 30;

/** Whose assistant's notes: the key of a tile or a folder, null for the board's. */
type SetKey = string | null;

const ENTRY = /^[pf]-[a-z0-9]{4,32}$/;
const isPage = (entry: string): boolean => entry.startsWith('p-');

const HIDDEN = new RegExp(CONTROL_OR_BIDI.source, 'g');
/** The words as others get them: without characters that nobody sees, which the person did not see either. */
const seen = (text: string): string => text.replace(HIDDEN, (c) => (c === '\n' ? c : ' '));

/** What is shown of an entry, in one form: the same words are always the same text, and have the same hash. */
const headWords = ({ title, kind, about }: ShownHead): string => JSON.stringify({ title: seen(title), kind, about: seen(about) } satisfies ShownHead);
const factWords = ({ page, date, text, links, linksSha }: EntryFact): string =>
  JSON.stringify({ page, date, text: seen(text), links: links.map(({ to, why, needs }) => ({ to, why: seen(why), needs })), linksSha } satisfies EntryFact);
/** The hash is of the entry and its words, so that the words of one entry are never another's. */
const hashOf = (entry: string, words: string): string => createHash('sha256').update(`${entry}\n${words}`).digest('hex');

function copyOf(set: SetKey, page: string, entry: string, words: string): ShownCopy {
  return { entry, sha: hashOf(entry, words), set, page, words };
}
/** A page's entries as copies: its head, then its facts. */
const copiesOf = (set: SetKey, { id, head, facts }: PageEntries): ShownCopy[] => [copyOf(set, id, id, headWords(head)), ...facts.map((fact) => copyOf(set, id, fact.id, factWords({ ...fact, page: id })))];

/** The entries of these pages by their ids, without those whose id stands at more than one of them. */
function named(set: SetKey, pages: readonly PageEntries[]): Map<string, ShownCopy> {
  const found = new Map<string, ShownCopy | null>();
  for (const copy of pages.flatMap((page) => copiesOf(set, page))) found.set(copy.entry, found.has(copy.entry) ? null : copy);
  return new Map([...found].filter((one): one is [string, ShownCopy] => one[1] !== null));
}

/** These entries without a page that has none of its facts among them, or a fact without its page: neither is shown alone. */
function whole(copies: readonly ShownCopy[]): string[] {
  const heads = new Set(copies.filter((copy) => isPage(copy.entry)).map((copy) => copy.entry));
  const pages = new Set(copies.filter((copy) => !isPage(copy.entry)).map((copy) => copy.page));
  return copies.filter((copy) => heads.has(copy.page) && pages.has(copy.page)).map((copy) => copy.entry);
}

/**
 * What somebody who sees the words `theirs` of an entry gets when the person makes `now` of what was
 * `was`: each part that the person changed, or that was the same as theirs, as it is now. Every other
 * part is an assistant's, and stays as they see it until the person says yes to it.
 */
function passedOn(entry: string, theirs: string, was: string, now: string): string {
  const part = <T>(mine: T, before: T, after: T): T => (mine === before || before !== after ? after : mine);
  if (isPage(entry)) {
    const [a, b, c] = [theirs, was, now].map((words) => JSON.parse(words) as ShownHead) as [ShownHead, ShownHead, ShownHead];
    return headWords({ title: part(a.title, b.title, c.title), kind: part(a.kind, b.kind, c.kind), about: part(a.about, b.about, c.about) });
  }
  const [a, b, c] = [theirs, was, now].map((words) => JSON.parse(words) as EntryFact) as [EntryFact, EntryFact, EntryFact];
  // Of its links the hash says whether they are others: what they lead to can come and go without the fact.
  const linksSha = part(a.linksSha, b.linksSha, c.linksSha);
  return factWords({ page: c.page, date: part(a.date, b.date, c.date), text: part(a.text, b.text, c.text), links: linksSha === c.linksSha ? c.links : a.links, linksSha });
}

/** An owner's copies as they were read, by their entry and hash. */
type Copies = ReadonlyMap<string, ShownCopy>;

export type ShowResult = 'ok' | 'changed' | 'never' | 'too_many_people' | 'too_many_entries' | 'too_long';

interface Options {
  db: DatabaseSync;
  store: DataStore;
  accounts: Pick<AccountStore, 'person' | 'suspended' | 'stands'>;
  now?: () => number;
  /** What `people` see of `owner`'s notes is another now, or what the owner sees of that. */
  changed(owner: string, people: readonly string[]): void;
}

export class EntryShares {
  readonly #db: DatabaseSync;
  readonly #store: DataStore;
  readonly #accounts: Options['accounts'];
  readonly #now: () => number;
  readonly #changed: Options['changed'];
  /** The changes of what an owner shows. */
  readonly #changes = new InTurn();

  constructor(options: Options) {
    this.#db = options.db;
    this.#store = options.store;
    this.#accounts = options.accounts;
    this.#now = options.now ?? Date.now;
    this.#changed = options.changed;
  }

  // --- who sees what ------------------------------------------------------------------------------

  /**
   * What `reader` sees of the entry `entry` of `owner`'s notes now, or null: the only place that decides
   * it. It needs a right of exactly this reader to exactly this entry, their yes to being shown anything
   * by this owner, two people who may use the server, and the copy the right's hash names. A fact needs
   * its page's head too. Every null is the same: nobody learns which of these was missing.
   */
  async sees(reader: string, owner: string, entry: string): Promise<ShownHead | ShownFact | null> {
    return this.#answer(owner, reader) === 'yes' ? this.#seesIn(await this.#copiesOf(owner), reader, owner, entry) : null;
  }

  #seesIn(copies: Copies, reader: string, owner: string, entry: string): ShownHead | ShownFact | null {
    if (this.#answer(owner, reader) !== 'yes' || !this.#both(owner, reader)) return null;
    const copy = this.#copyFor(copies, owner, reader, entry);
    if (!copy || (!isPage(entry) && this.#copyFor(copies, owner, reader, copy.page) === null)) return null;
    if (isPage(entry)) return JSON.parse(copy.words) as ShownHead;
    // The hash of its links is over those too that are left out, so it stays here.
    const { linksSha: _, ...fact } = JSON.parse(copy.words) as EntryFact;
    return fact;
  }

  #both(owner: string, reader: string): boolean {
    return owner !== reader && [owner, reader].every((id) => this.#accounts.person(id) !== null && !this.#accounts.suspended(id));
  }

  async #copiesOf(owner: string): Promise<Copies> {
    return new Map((await this.#store.shownCopies(owner)).map((copy) => [`${copy.entry} ${copy.sha}`, copy]));
  }

  /** The copy that a right of `person` names, when it is there and is what the right was given for. */
  #copyFor(copies: Copies, owner: string, person: string, entry: string): ShownCopy | null {
    if (!ENTRY.test(entry)) return null;
    const right = this.#db.prepare('SELECT sha FROM entry_shares WHERE owner_id = ? AND entry = ? AND person_id = ?').get(owner, entry, person) as { sha: string } | undefined;
    const copy = right && copies.get(`${entry} ${right.sha}`);
    return copy && hashOf(entry, copy.words) === right.sha ? copy : null;
  }

  #answer(owner: string, person: string): 'asked' | 'yes' | 'never' | null {
    const row = this.#db.prepare('SELECT answer FROM entry_share_people WHERE owner_id = ? AND person_id = ?').get(owner, person) as { answer: 'asked' | 'yes' | 'never' } | undefined;
    return row?.answer ?? null;
  }

  /** The entries `person` has a right to, the first given first. */
  #entries(owner: string, person: string): string[] {
    return (this.#db.prepare('SELECT entry FROM entry_shares WHERE owner_id = ? AND person_id = ? ORDER BY rowid').all(owner, person) as { entry: string }[]).map((row) => row.entry);
  }

  /** The pages of `owner` that `reader` sees, each with the facts they see and the links between those pages. */
  async pagesFor(reader: string, owner: string): Promise<ShownNotePage[]> {
    const copies = await this.#copiesOf(owner);
    const heads = new Map<string, ShownHead>();
    const facts = new Map<string, (ShownFact & { id: string })[]>();
    for (const id of this.#entries(owner, reader)) {
      const words = this.#seesIn(copies, reader, owner, id);
      if (words && 'title' in words) heads.set(id, words);
      else if (words && 'page' in words) facts.set(words.page, [...(facts.get(words.page) ?? []), { id, ...words }]);
    }
    const day = (fact: { date: string | null }) => fact.date ?? '';
    return [...heads].flatMap(([id, head]): ShownNotePage[] => {
      const own = facts.get(id)?.sort((a, b) => (day(a) < day(b) ? -1 : day(a) > day(b) ? 1 : 0));
      return own ? [{ id, ...head, facts: own.map(({ page: _, links, ...fact }) => ({ ...fact, links: links.filter((link) => facts.has(link.to)) })) }] : [];
    });
  }

  /** Everybody whose notes `reader` sees, with their pages. */
  async shownTo(reader: string): Promise<{ owner: AccountUser; pages: ShownNotePage[] }[]> {
    const all = await Promise.all(this.#owners(reader, 'yes').map(async ({ id, owner }) => ({ owner, pages: await this.pagesFor(reader, id) })));
    return all.filter(({ pages }) => pages.length > 0);
  }

  /** Who wants to show `reader` notes and has no answer yet, with how many pages: nothing of what is on them. */
  async offers(reader: string): Promise<ShownOffer[]> {
    const all = await Promise.all(
      this.#owners(reader, 'asked').map(async ({ id, owner, at }) => {
        const copies = await this.#copiesOf(id);
        const shown = this.#both(id, reader) ? this.#entries(id, reader).filter((entry) => isPage(entry) && this.#copyFor(copies, id, reader, entry) !== null) : [];
        return { owner, pages: shown.length, at };
      }),
    );
    return all.filter(({ pages }) => pages > 0);
  }

  /** From whom `reader` wants to be shown nothing. */
  never(reader: string): AccountUser[] {
    return this.#owners(reader, 'never').map(({ owner }) => owner);
  }

  #owners(reader: string, answer: 'asked' | 'yes' | 'never'): { id: string; owner: AccountUser; at: string }[] {
    const rows = this.#db
      .prepare('SELECT u.id, u.handle, u.name, p.asked_at AS at FROM entry_share_people p JOIN users u ON u.id = p.owner_id WHERE p.person_id = ? AND p.answer = ? ORDER BY u.name COLLATE NOCASE, u.handle')
      .all(reader, answer) as unknown as (KnownAccount & { at: string })[];
    return rows.map((row) => ({ id: row.id, owner: toldOf(row), at: row.at }));
  }

  /**
   * The reader's answer to being shown notes by `owner`: `look`, `stop` (nothing of what is shown now; the
   * owner may ask again), `never` (nothing any more) or `again` (they may ask again). An owner who never
   * asked is answered nothing and changes nothing, whether there is one or not.
   */
  async answer(reader: string, owner: string, answer: 'look' | 'stop' | 'never' | 'again'): Promise<void> {
    const was = this.#answer(owner, reader);
    if (was === null || (answer === 'look' ? was !== 'asked' : answer === 'again' ? was !== 'never' : was === 'never')) return;
    transaction(this.#db, () => {
      if (answer === 'look') this.#db.prepare("UPDATE entry_share_people SET answer = 'yes' WHERE owner_id = ? AND person_id = ?").run(owner, reader);
      else {
        this.#db.prepare('DELETE FROM entry_shares WHERE owner_id = ? AND person_id = ?').run(owner, reader);
        if (answer === 'never') this.#db.prepare("UPDATE entry_share_people SET answer = 'never' WHERE owner_id = ? AND person_id = ?").run(owner, reader);
        else this.#db.prepare('DELETE FROM entry_share_people WHERE owner_id = ? AND person_id = ?').run(owner, reader);
      }
    });
    await this.#tidy(owner);
    this.#changed(owner, [reader]);
  }

  // --- the owner's side ---------------------------------------------------------------------------

  /** Whether the owner shows anything of these notes (left out: of any) to anybody: without, nobody needs to be asked about them. */
  async shows(owner: string, set?: SetKey): Promise<boolean> {
    return (await this.sets(owner)).some((one) => set === undefined || one === set);
  }

  /** The sets of notes that anything is shown of. */
  async sets(owner: string): Promise<SetKey[]> {
    if (!this.#db.prepare('SELECT 1 FROM entry_shares WHERE owner_id = ? LIMIT 1').get(owner)) return [];
    return [...new Set((await this.#store.shownCopies(owner)).map((copy) => copy.set))];
  }

  /** The entries of one set that are shown to anybody. */
  async entriesOf(owner: string, set: SetKey): Promise<string[]> {
    return [...new Set((await this.#store.shownCopies(owner)).filter((copy) => copy.set === set).map((copy) => copy.entry))];
  }

  #people(owner: string): KnownAccount[] {
    return this.#db
      .prepare('SELECT DISTINCT u.id, u.handle, u.name FROM entry_shares s JOIN users u ON u.id = s.person_id WHERE s.owner_id = ? ORDER BY u.name COLLATE NOCASE, u.handle')
      .all(owner) as unknown as KnownAccount[];
  }

  /** Whether `owner` shows `person` anything: they know the handle, so naming it again tells nothing. */
  knows(owner: string, person: string): boolean {
    return this.#db.prepare('SELECT 1 FROM entry_shares WHERE owner_id = ? AND person_id = ? LIMIT 1').get(owner, person) !== undefined;
  }

  /** Everybody the owner shows anything to, and which pages: from the copies alone, so that it can be ended without a workspace. */
  async overview(owner: string): Promise<ShownToPerson[]> {
    const all = await this.#copiesOf(owner);
    return this.#people(owner).flatMap(({ id, handle, name }) => {
      const copies = this.#copies(all, owner, id);
      const pages = copies.filter((copy) => isPage(copy.entry)).map(({ entry, set, words }) => {
        const { title, kind } = JSON.parse(words) as ShownHead;
        return { id: entry, set, title, kind, facts: copies.filter((copy) => copy.page === entry && copy.entry !== entry).length };
      });
      return pages.length > 0 ? [{ handle, name, pages }] : [];
    });
  }

  /** Who sees anything of a page as it is now, each with what they still see in older words. */
  async readers(owner: string, set: SetKey, page: PageEntries): Promise<NoteReader[]> {
    return this.#readersIn(await this.#copiesOf(owner), owner, set, page);
  }

  #readersIn(copies: Copies, owner: string, set: SetKey, page: PageEntries): NoteReader[] {
    const now = new Map(copiesOf(set, page).map((copy) => [copy.entry, copy]));
    return this.#people(owner).flatMap(({ id, handle, name }): NoteReader[] => {
      const head = this.#copyFor(copies, owner, id, page.id);
      if (!head || head.set !== set) return [];
      const facts: NoteReader['facts'] = {};
      for (const { id: fact } of page.facts) {
        const copy = this.#copyFor(copies, owner, id, fact);
        if (copy && copy.set === set && copy.page === page.id) facts[fact] = this.#sameTo(copies, owner, id, copy, now.get(fact)!) ? null : (JSON.parse(copy.words) as ShownFact).text;
      }
      return [{ handle, name, head: head.sha === now.get(page.id)!.sha ? null : (JSON.parse(head.words) as ShownHead), facts }];
    });
  }

  /** Whether a fact is the same to `person` as it was: a link that leads to nothing they see is none to them. */
  #sameTo(copies: Copies, owner: string, person: string, was: ShownCopy, now: ShownCopy): boolean {
    if (was.sha === now.sha) return true;
    const [a, b] = [was, now].map(({ words }) => {
      const { links, linksSha: _, ...fact } = JSON.parse(words) as EntryFact;
      return JSON.stringify([fact, links.filter((link) => this.#copyFor(copies, owner, person, link.to) !== null)]);
    });
    return a === b;
  }

  /** Of these pages, those of which somebody still sees older words. */
  async older(owner: string, set: SetKey, pages: readonly PageEntries[]): Promise<string[]> {
    const copies = await this.#copiesOf(owner);
    return pages.filter((page) => this.#readersIn(copies, owner, set, page).some((reader) => reader.head !== null || Object.values(reader.facts).some((words) => words !== null))).map((page) => page.path);
  }

  /**
   * Shows `person` exactly the facts `ids` of a page, in the words `page` has them, and its head; what they
   * saw of it besides ends. With `beside`, those facts come to what they see of the page, which stays in the
   * words they see; its head is given in its new words only when `beside.head` says so, or when they see
   * nothing of the page yet. Only for a page the person looked at in these words: one that has not all of
   * `ids`, or has one at two texts, is another one (`changed`). Nothing at all ends the page.
   */
  show(owner: string, person: string, set: SetKey, page: PageEntries, ids: readonly string[], beside: { head: boolean } | null = null): Promise<ShowResult> {
    return this.#changes.run(owner, () => this.#show(owner, person, set, page, ids, beside));
  }

  async #show(owner: string, person: string, set: SetKey, page: PageEntries, ids: readonly string[], beside: { head: boolean } | null): Promise<ShowResult> {
    const facts = page.facts.filter((fact) => ids.includes(fact.id));
    if (facts.length !== new Set(ids).size || new Set(facts.map((fact) => fact.id)).size !== facts.length) return 'changed';
    if (facts.some((fact) => [...fact.text].length > NOTE_LIMITS.fact)) return 'too_long';
    const there = await this.#copiesOf(owner);
    const seesHead = this.#copyFor(there, owner, person, page.id) !== null;
    if (beside && !seesHead && facts.length === 0) return 'changed';
    const copies = facts.length === 0 && !beside ? [] : copiesOf(set, { ...page, facts }).filter((copy) => !isPage(copy.entry) || !beside || beside.head || !seesHead);
    const answer = this.#answer(owner, person);
    if (copies.length > 0 && answer === 'never') return 'never';
    if (copies.length > 0 && !this.knows(owner, person) && this.#people(owner).length >= PEOPLE_PER_OWNER) return 'too_many_people';
    const now = new Set(copies.map((copy) => copy.entry));
    const entries = whole([...this.#copies(there, owner, person).filter((copy) => !now.has(copy.entry) && (beside || copy.page !== page.id)), ...copies]);
    if (entries.filter((entry) => !isPage(entry)).length > ENTRIES_PER_PERSON) return 'too_many_entries';
    const at = new Date(this.#now()).toISOString();
    transaction(this.#db, () => {
      this.#only(owner, person, entries);
      const give = this.#db.prepare('INSERT INTO entry_shares (owner_id, entry, person_id, sha, since) VALUES (?, ?, ?, ?, ?) ON CONFLICT (owner_id, entry, person_id) DO UPDATE SET sha = excluded.sha');
      for (const copy of copies) give.run(owner, copy.entry, person, copy.sha, at);
      if (copies.length > 0 && answer === null) this.#db.prepare("INSERT INTO entry_share_people (owner_id, person_id, answer, asked_at) VALUES (?, ?, 'asked', ?)").run(owner, person, at);
      this.#unasked(owner);
    });
    await this.#tidy(owner, copies);
    this.#changed(owner, [person]);
    return 'ok';
  }

  /** `person` sees `entry` no more: one fact, or a page with all of its facts; null is everything. */
  stop(owner: string, person: string, entry: string | null): Promise<void> {
    return this.#changes.run(owner, async () => {
      this.#end(await this.#copiesOf(owner), owner, person, (copy) => entry !== null && copy.entry !== entry && copy.page !== entry);
      await this.#tidy(owner);
      this.#changed(owner, [person]);
    });
  }

  /** What `person` has a right to and there is a copy for. */
  #copies(copies: Copies, owner: string, person: string): ShownCopy[] {
    return this.#entries(owner, person).flatMap((entry) => this.#copyFor(copies, owner, person, entry) ?? []);
  }

  #end(copies: Copies, owner: string, person: string, stays: (copy: ShownCopy) => boolean): void {
    const left = whole(this.#copies(copies, owner, person).filter(stays));
    transaction(this.#db, () => {
      this.#only(owner, person, left);
      this.#unasked(owner);
    });
  }

  #only(owner: string, person: string, entries: readonly string[]): void {
    this.#db.prepare('DELETE FROM entry_shares WHERE owner_id = ? AND person_id = ? AND entry NOT IN (SELECT value FROM json_each(?))').run(owner, person, JSON.stringify(entries));
  }

  /** A question about nothing is taken back. */
  #unasked(owner: string): void {
    this.#db
      .prepare("DELETE FROM entry_share_people WHERE owner_id = ?1 AND answer = 'asked' AND NOT EXISTS (SELECT 1 FROM entry_shares s WHERE s.owner_id = ?1 AND s.person_id = entry_share_people.person_id)")
      .run(owner);
  }

  /**
   * The person changed their notes themselves: what they changed goes to those who see it, and what is gone
   * is taken away. `asked` names the entries the workspace was asked about; `was` and `now` are the pages
   * that hold them, right before the change and right after it. What an assistant had changed before that,
   * and the person left as it is, still waits, in the same entry too: so it is worked out for each of those
   * who see it, from the words they see (`passedOn`). A fact that was not there before the change, or
   * whose id stood at two texts (which names neither), is shown no more.
   */
  follow(owner: string, set: SetKey, asked: readonly string[], was: readonly PageEntries[], now: readonly PageEntries[]): Promise<void> {
    return this.#changes.run(owner, () => this.#follow(owner, set, asked, was, now));
  }

  async #follow(owner: string, set: SetKey, asked: readonly string[], was: readonly PageEntries[], now: readonly PageEntries[]): Promise<void> {
    const before = named(set, was);
    const copies = await this.#copiesOf(owner);
    const shown = new Map([...copies.values()].filter((copy) => copy.set === set).map((copy) => [copy.entry, copy.page]));
    const news: { person: string; copy: ShownCopy }[] = [];
    for (const copy of named(set, now).values()) {
      const old = before.get(copy.entry);
      if (!old || old.page !== copy.page || old.sha === copy.sha || shown.get(copy.entry) !== copy.page || !asked.includes(copy.entry)) continue;
      if ([...((JSON.parse(copy.words) as Partial<ShownFact>).text ?? '')].length > NOTE_LIMITS.fact) continue;
      for (const { id: person } of this.#people(owner)) {
        const theirs = this.#copyFor(copies, owner, person, copy.entry);
        const next = theirs && copyOf(set, copy.page, copy.entry, passedOn(copy.entry, theirs.words, old.words, copy.words));
        if (next && next.sha !== theirs.sha) news.push({ person, copy: next });
      }
    }
    if (news.length > 0) {
      transaction(this.#db, () => {
        const give = this.#db.prepare('UPDATE entry_shares SET sha = ? WHERE owner_id = ? AND entry = ? AND person_id = ?');
        for (const { person, copy } of news) give.run(copy.sha, owner, copy.entry, person);
      });
      await this.#tidy(owner, news.map(({ copy }) => copy));
      this.#changed(owner, [...new Set(news.map(({ person }) => person))]);
    }
    await this.#check(owner, set, asked, now.map((page) => ({ ...page, facts: page.facts.filter((fact) => before.has(fact.id)) })));
  }

  /**
   * Takes away what is no longer there: of the entries the workspace was `asked` about, those that are on
   * none of `pages`, or on another page than the one they were shown on.
   */
  check(owner: string, set: SetKey, asked: readonly string[], pages: readonly PageEntries[]): Promise<void> {
    return this.#changes.run(owner, () => this.#check(owner, set, asked, pages));
  }

  async #check(owner: string, set: SetKey, asked: readonly string[], pages: readonly PageEntries[]): Promise<void> {
    const there = new Set(pages.flatMap((page) => [`${page.id} ${page.id}`, ...page.facts.map((fact) => `${fact.id} ${page.id}`)]));
    const copies = await this.#copiesOf(owner);
    const gone = new Set([...copies.values()].filter((copy) => copy.set === set && asked.includes(copy.entry) && !there.has(`${copy.entry} ${copy.page}`)).map((copy) => copy.entry));
    if (gone.size === 0) return;
    const people = this.#people(owner).map((person) => person.id).filter((person) => this.#entries(owner, person).some((entry) => gone.has(entry)));
    for (const person of people) this.#end(copies, owner, person, (copy) => !gone.has(copy.entry));
    await this.#tidy(owner);
    this.#changed(owner, people);
  }

  /** Keeps `copies`, and deletes every copy that nobody has a right to. */
  async #tidy(owner: string, copies: readonly ShownCopy[] = []): Promise<void> {
    const wanted = (this.#db.prepare("SELECT DISTINCT entry || ' ' || sha AS copy FROM entry_shares WHERE owner_id = ?").all(owner) as { copy: string }[]).map((row) => row.copy);
    await this.#store.setShownCopies(owner, copies, wanted);
  }

  // --- what ends with something else ----------------------------------------------------------------

  /**
   * An account is about to be deleted, and its rights and answers go with its row. Returns what is to be
   * done once they are gone: the copies that only this person saw are deleted, and the others' pages hear of it.
   */
  leaving(user: string): () => Promise<void> {
    const owners = (this.#db.prepare('SELECT DISTINCT owner_id FROM entry_shares WHERE person_id = ?').all(user) as { owner_id: string }[]).map((row) => row.owner_id);
    const readers = this.#people(user).map((person) => person.id);
    return async () => {
      for (const owner of owners) {
        if (this.#accounts.stands(owner)) await this.#tidy(owner);
        this.#changed(owner, []);
      }
      if (readers.length > 0) this.#changed(user, readers);
    };
  }

  /** The owner's copies that nobody has a right to go: a hub stopped in between, or the file came from a backup. */
  async sweep(owner: string): Promise<void> {
    if (this.#accounts.stands(owner)) await this.#tidy(owner);
  }
}
