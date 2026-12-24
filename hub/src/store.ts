// What the tiles hold, as the hub asks for it: their contents and what those were before, what was
// proposed for them, the last answers of their queries, the texts of the account's Today and the copies of
// the notes it shows to others. The store itself is written in Rust (crates/storage, the module `tiles`),
// which says what is kept, for how long and in what form; here is what can be asked, in TypeScript's types.
//
// Every call answers with a promise, and what is asked of one account takes effect in the order it was
// asked. So whoever writes checks the right in the same step as the call, with nothing awaited between
// them (data-write.ts), and a read asked after a write sees it, whether or not the write was awaited.
//
// An account that is deleted or being deleted gets no file: what is read of it is empty, and what is
// written goes nowhere. Whether it stands is asked in the same step as the question (account-stands.ts).

import type { DataChanges } from '@tilee/rules/data-changes';
import { isAccountId } from './account-ids.ts';
import { accountStands } from './account-stands.ts';
import { native, type NativeTiles } from './native.ts';
import {
  EARLIER_CONTENTS_DAYS,
  EARLIER_CONTENTS_PER_TILE,
  PROPOSED_DAYS,
  WIDGET_NAME_PATTERN,
  WIDGET_REF_PATTERN,
  type ContentsWriterKind,
  type Conversation,
  type ProposedState,
  type Unsure,
} from './shared/types.ts';

export interface StoredData {
  /** JSON text as stored. */
  json: string;
  updatedAt: string;
  /** The user id of the person who wrote it, or null for a script or an agent. */
  by: string | null;
}

/** Who writes, as the request that writes signed in (auth.ts, writerOfRequest). */
export interface DataWriter {
  kind: ContentsWriterKind;
  /** The person who writes, or whose assistant or app does. Never stored from here. */
  person: string | null;
  /** The run that writes, if one does. */
  run: string | null;
  /** The tile's `dataVersion` at this moment, null when it is not known. */
  dataVersion: number | null;
  /** The write puts earlier contents back: when those were stored. It stands for itself, never joined with another. */
  putBack?: string;
  /** The write is one change of its own as well: never joined with the one before or after it. */
  alone?: true;
}

/** Whoever nothing is known of. */
const UNKNOWN_WRITER: DataWriter = { kind: 'unknown', person: null, run: null, dataVersion: null };

interface WriteOptions {
  /** Who writes, where the tile may name them: a person's user id, or null. */
  by?: string | null;
  /** What writes; left out, it is unknown. */
  writer?: DataWriter;
  /**
   * The `updatedAt` the write is based on, null for "nothing stored yet"; left out, the write
   * replaces whatever is there.
   */
  base?: string | null;
}

export type WriteResult =
  /**
   * `replaced`: the earlier contents that hold what was there before, or null when none were kept.
   * `changed`: for a write of a run, what it changed so far; null when nothing of it is kept.
   */
  | { ok: true; updatedAt: string; replaced: number | null; changed: RunChanges | null }
  | { ok: false; reason: 'changed'; current: StoredData | null }
  | { ok: false; reason: 'full'; used: number; limit: number };

/** Who wrote: `other` is a person other than the owner, or what acts for them, also where the tile may not name them. */
interface ContentsWriter {
  kind: ContentsWriterKind;
  by: string | null;
  other: boolean;
}

/** Earlier contents without the contents, with the change that replaced them. */
export interface EarlierRecord {
  id: number;
  storedAt: string;
  writer: ContentsWriter;
  dataVersion: number | null;
  /** `changes` is null when they cannot be told. */
  change: { at: string; until: string; writer: ContentsWriter; putBack: string | null; changes: DataChanges | null };
}

/** What a widget's data is now, by whom, and what it was before. */
export interface ContentsHistory {
  updatedAt: string | null;
  /** Who wrote it, in which run, and the earlier contents it replaced; null when that is not known. */
  present: { writer: ContentsWriter; run: string | null; replaced: number | null } | null;
  /** The newest first. */
  earlier: EarlierRecord[];
}

/** One change of a tile since a time: who made it, and what it did; null when that cannot be told. */
export interface ChangeSince {
  by: string | null;
  changes: DataChanges | null;
}

/** What a run changed in a widget's data so far; null when that cannot be told in one, as when somebody else's change stands between two of its. */
export interface RunChanges {
  changes: DataChanges | null;
}

/** How a run's change of a widget's data stands. */
export interface RunChange {
  /** Whether what was there before was put back, and nothing changed since. */
  back: boolean;
  /** The earlier contents that undoing it puts back, and the version they replace; null when the data was changed again since. */
  undo: { id: number; base: string } | null;
}

/** The states a proposal is stored with; `changed` is worked out when it is read. */
type StoredState = Exclude<ProposedState, 'changed'>;

/** Contents proposed for a tile, without them. */
export interface ProposedRecord {
  id: number;
  /** The tile's name, or `@owner/name` for one somebody shares with the person. */
  tile: string;
  at: string;
  /** The version they were made from; null for a tile without any. */
  base: string | null;
  from: string;
  run: string;
  routine: string | null;
  conversation: Conversation;
  dataVersion: number | null;
  state: StoredState;
  taken: { at: string; earlier: number | null } | null;
  changes: DataChanges | null;
  /** One that the tile's own reader made: the file it read, as the workspace has it, and what it did not know in it. */
  read: { file: string; unsure: Unsure | null } | null;
}

export interface NewProposal extends Pick<ProposedRecord, 'tile' | 'base' | 'from' | 'run' | 'routine' | 'conversation' | 'dataVersion' | 'read'> {
  /** The new contents, and those they were made from; null for a tile without any. JSON text, both. */
  json: string;
  before: string | null;
}

type ProposedAnswer = { taken: { at: string; earlier: number | null } } | 'no' | 'again' | 'gone' | 'back';

/**
 * What an account's Today is made of, as its modules wrote it: the entries with the assistant's note, what
 * the tiles' pages said for this person (by the tile's name or @owner/name), what the account's own tiles
 * said from their scripts (by name), and the board's order for a day. Null, or no text, for what is not there.
 */
export interface TodayTexts {
  entries: string | null;
  page: Map<string, string>;
  script: Map<string, string>;
  order: string | null;
}

/** One of these texts; `widget` is '' for the entries and the order, of which there is one. */
export interface TodayPlace {
  kind: 'entries' | 'page' | 'script' | 'order';
  widget: string;
}

/** A copy of a note that the account shows to others (entry-shares.ts), which trusts it only by its hash. */
export interface ShownCopy {
  /** The id of a page or of a fact. */
  entry: string;
  /** The hash of the words. */
  sha: string;
  /** The key of the tile or folder whose assistant noted it, null for the board's. */
  set: string | null;
  /** The id of the page it is on. */
  page: string;
  /** What is shown, as JSON text. */
  words: string;
}

/** Whose question a kept answer answered: the owner's own board's, or a visitor's. */
type AnswerAsker = 'owner' | 'visitor';

/** A query as the snapshots have it, for keepAnswersOnly. */
export interface PresentQuery {
  widget: string;
  query: string;
  sqlHash: string;
}

/** An account's stored data as an archive holds it. */
export interface UserData {
  widgets: { widget: string; json: string; updatedAt: string; bySelf: boolean; goneSince: string | null }[];
  nowZone: { entries: string; updatedAt: string } | null;
}

/** An account whose file is too large to be written anew, and its bytes: only its log was emptied. */
export interface LargeFile {
  account: string;
  bytes: number;
}

interface StoreOptions {
  /** How much a user's data may take in all, in bytes. */
  limitBytes?: number;
  now?: () => number;
  /** What a user's kept answers, earlier contents and proposals may take, in bytes, where tests make it smaller (crates/storage has them). */
  budgets?: { answers?: number; earlier?: number; proposed?: number };
}

/** What a row costs besides its JSON: its name, its times, the row itself. */
const ROW_BYTES = 100;
/** A user's data may take this much in all unless DATA_LIMIT_MB says otherwise. */
const DEFAULT_DATA_LIMIT_BYTES = 200 * 1024 * 1024;

/** What a row of `json` counts toward the limit. */
export function rowBytes(json: string): number {
  return Buffer.byteLength(json, 'utf8') + ROW_BYTES;
}

export class DataStore {
  readonly #tiles: NativeTiles;
  readonly #dataDir: string;
  /** The data limit of every account, in bytes as rows count them. */
  readonly limitBytes: number;
  readonly #now: () => number;

  constructor(dataDir: string, { limitBytes = DEFAULT_DATA_LIMIT_BYTES, now = Date.now, budgets }: StoreOptions = {}) {
    this.#dataDir = dataDir;
    this.limitBytes = limitBytes;
    this.#now = now;
    this.#tiles = new native.Tiles(
      dataDir,
      JSON.stringify({
        dataLimit: limitBytes,
        earlierPerTile: EARLIER_CONTENTS_PER_TILE,
        earlierDays: EARLIER_CONTENTS_DAYS,
        proposedDays: PROPOSED_DAYS,
        budgets,
      }),
    );
  }

  /**
   * Asks the account's file: the question's name, what it is about, and the contents it brings, which go as
   * the text they are. The answer has what is said of it and the contents it holds, if any.
   */
  async #ask<T>(user: string, question: string, about?: object, contents?: string): Promise<{ said: T; contents: string | null }> {
    const asked = JSON.stringify(about ? { [question]: about } : question);
    const answer = await this.#tiles.ask(known(user), accountStands(this.#dataDir, user), this.#now(), asked, contents);
    return { said: JSON.parse(answer.said) as T, contents: answer.contents ?? null };
  }

  async #said<T>(user: string, question: string, about?: object, contents?: string): Promise<T> {
    return (await this.#ask<T>(user, question, about, contents)).said;
  }

  /** For an answer about something that holds contents, or null when it is not there. */
  async #holding<T extends object>(user: string, question: string, about: object): Promise<(T & { json: string | null }) | null> {
    const { said, contents } = await this.#ask<T | null>(user, question, about);
    return said && { ...said, json: contents };
  }

  /** How much of the limit the user's data takes. */
  async usage(user: string): Promise<{ used: number; limit: number }> {
    return { used: await this.#said<number>(user, 'usage'), limit: this.limitBytes };
  }

  async get(user: string, widget: string): Promise<StoredData | null> {
    return (await this.#holding(user, 'get', { tile: named(widget) })) as StoredData | null;
  }

  /**
   * The widgets the user has data of, also data left behind by a widget that is gone (kept 7 days):
   * a copy taken from the library never gets such a name.
   */
  widgetsWithData(user: string): Promise<string[]> {
    return this.#said(user, 'tilesWithData');
  }

  /**
   * Writes a widget's data, with who wrote it, and only when `base` (if given) is still the stored
   * version; otherwise nothing changes and the current data comes back. The returned time is
   * strictly later than the previous one for this widget, so clients can order updates by it, and a
   * base names exactly one version. `json` must already be valid JSON text.
   *
   * What was there before is kept, unless it comes again by itself or belongs to the same change. A write
   * that makes a row larger and all of the user's data larger than the limit is refused.
   */
  async write(user: string, widget: string, json: string, { by = null, writer = UNKNOWN_WRITER, base }: WriteOptions = {}): Promise<WriteResult> {
    const { said, contents } = await this.#ask<WriteResult>(user, 'write', { tile: named(widget), by, base, ...writer }, json);
    if (!said.ok && said.reason === 'changed' && said.current) said.current.json = contents ?? '';
    return said;
  }

  /** What a widget's data is now, and what it was before its last changes. */
  async history(user: string, widget: string): Promise<ContentsHistory> {
    return this.#said(user, 'history', { tile: named(widget) });
  }

  /** One of the earlier contents with what it holds (JSON text), to be put back; null when it is gone. */
  async earlierContents(user: string, widget: string, id: number): Promise<(EarlierRecord & { json: string }) | null> {
    return (await this.#holding<EarlierRecord>(user, 'earlier', { tile: named(widget), id })) as (EarlierRecord & { json: string }) | null;
  }

  /**
   * What others than `reader` changed in the widget's data since a time, the first first. `changes` is null
   * for one that began before it. `gone`: a change that counts is no longer kept, or may not be.
   */
  async changesSince(user: string, widget: string, since: string, reader: string): Promise<{ changes: ChangeSince[]; gone: boolean }> {
    return this.#said(user, 'changesSince', { tile: named(widget), since, reader });
  }

  /** How a run's change of the widget's data stands, null when nothing is kept of it; with `by`, only of a run whose writes are recorded as that person's. */
  async runChange(user: string, widget: string, run: string, by: string | null): Promise<RunChange | null> {
    return this.#said(user, 'runChange', { tile: named(widget), run, by });
  }

  /** Deletes a widget's earlier contents, their bytes included; its data stays. Returns how many went. */
  async dropEarlier(user: string, widget: string): Promise<number> {
    return this.#said(user, 'dropEarlier', { tile: named(widget) });
  }

  /**
   * Keeps contents proposed to the user for one of their tiles, or one shared with them. Returns what
   * taking them over changes, and how many that waited they took the place of; null when they change nothing.
   * One made by the same run or the same routine, or from the same source, takes the place of the one before
   * it for that tile.
   */
  propose(user: string, { json, ...made }: NewProposal): Promise<{ id: number; replaced: number; changes: DataChanges | null } | null> {
    return this.#said(user, 'propose', made, json);
  }

  /** What was proposed to the user, the newest first, without the contents. */
  proposed(user: string): Promise<ProposedRecord[]> {
    return this.#said(user, 'proposed');
  }

  /** One of them, with its contents (JSON text) while it waits; null when it is not kept. */
  proposedContents(user: string, id: number): Promise<(ProposedRecord & { json: string | null }) | null> {
    return this.#holding(user, 'proposal', { id });
  }

  /**
   * Answers one: `taken` over, with what the write stored; `no`, `again` or `gone`, without; or `back`, once
   * what was there before one that was taken over is there again. Its contents go with the first answer, their
   * bytes included. False when it no longer waited for this answer.
   */
  answerProposed(user: string, id: number, answer: ProposedAnswer): Promise<boolean> {
    return this.#said(user, 'answerProposal', { id, answer });
  }

  /** Every copy of what the user shows. */
  shownCopies(user: string): Promise<ShownCopy[]> {
    return this.#said(user, 'shown');
  }

  /** Keeps `copies` beside those there are, and deletes every one that is not in `wanted` (`<entry> <sha>`), its bytes included. */
  async setShownCopies(user: string, copies: readonly ShownCopy[], wanted: readonly string[]): Promise<void> {
    await this.#ask(user, 'setShown', { copies, wanted });
  }

  /**
   * The last writer of `widget`'s data becomes nobody where it is one of
   * `persons`, whose yes to the tile just ended, and so do they among its earlier contents; the data
   * and its version stay as they are. Returns whether it was one of them.
   */
  async forgetWriters(user: string, widget: string, persons: readonly string[]): Promise<boolean> {
    return persons.length > 0 && this.#said(user, 'forgetWriters', { tile: named(widget), persons });
  }

  /**
   * The widgets of the user's two snapshots, after an upload: the data
   * of every other widget is marked as left behind, from now; the data of one that is back loses
   * the mark; and data left behind more than 7 days ago is deleted, with all that belongs to it. Returns
   * the widgets whose data was deleted.
   */
  keepOnly(user: string, present: Iterable<string>): Promise<string[]> {
    return this.#said(user, 'keepOnly', { tiles: [...new Set(present)].filter((name) => WIDGET_NAME_PATTERN.test(name)) });
  }

  /**
   * Keeps `json` as the last answer of `widget`'s query `query` for the parameters `key`, asked by
   * `asker`, so that a board still shows something while its workspace restarts. These answers are a cache
   * with a budget of their own and count toward no limit; one larger than the budget is not kept (false).
   */
  async keepAnswer(user: string, widget: string, query: string, key: string, sqlHash: string, json: string, asOf: string, asker: AnswerAsker = 'owner'): Promise<boolean> {
    return this.#said(user, 'keepAnswer', { tile: named(widget), query, key, sqlHash, asOf, asker }, json);
  }

  /**
   * The newest last answer kept for these parameters of this query, while its SQL is still
   * `sqlHash`, whoever asked it, with when the database gave it; null when there is none.
   */
  async lastAnswer(user: string, widget: string, query: string, key: string, sqlHash: string): Promise<{ json: string; asOf: string } | null> {
    return (await this.#holding(user, 'lastAnswer', { tile: named(widget), query, key, sqlHash })) as { json: string; asOf: string } | null;
  }

  /**
   * After an upload: the kept answers of every query that is in neither snapshot, with the SQL it
   * has there, are deleted at once. Returns how many were deleted.
   */
  keepAnswersOnly(user: string, present: readonly PresentQuery[]): Promise<number> {
    return this.#said(user, 'keepAnswersOnly', { queries: present.map(({ widget, query, sqlHash }) => ({ tile: widget, query, sqlHash })) });
  }

  /** What stands in the user's Today, as its modules wrote it. */
  async today(user: string): Promise<TodayTexts> {
    const texts = await this.#said<{ entries: string | null; page: Record<string, string>; script: Record<string, string>; order: string | null }>(user, 'today');
    return { ...texts, page: new Map(Object.entries(texts.page)), script: new Map(Object.entries(texts.script)) };
  }

  /**
   * Puts `is` in place of `was`, the text it was made from; null is none. False, and nothing changed, when
   * another one stands there by now: read again and change that (changeToday, now.ts).
   */
  async swapToday(user: string, { kind, widget }: TodayPlace, was: string | null, is: string | null): Promise<boolean> {
    return this.#said(user, 'swapToday', { kind, tile: widget === '' || WIDGET_REF_PATTERN.test(widget) ? widget : named(widget), was, is });
  }

  /**
   * Of each of these widgets whose stored data has an object `setup`, that part of it alone, as
   * `{ setup }` (setupDone in shared/setup.ts reads which steps are done from it).
   */
  async setupMarks(user: string, widgets: readonly string[]): Promise<Map<string, unknown>> {
    return new Map(Object.entries(await this.#said<Record<string, unknown>>(user, 'setupMarks', { tiles: widgets })).map(([widget, setup]) => [widget, { setup }]));
  }

  /** Whether the user has any stored widget data or Now zone entries. */
  hasUserData(user: string): Promise<boolean> {
    return this.#said(user, 'hasData');
  }

  /** All stored widget data and the Now zone of one user. */
  exportUserData(user: string): Promise<UserData> {
    return this.#said(user, 'export');
  }

  /**
   * Replaces a user's stored widget data and Now zone with an archive's, in one transaction, and only
   * within the data limit: nothing changes when it would pass it.
   * Rows written since `keepSince` (by the imported workspace's own runner, which starts before the
   * hub's rows are imported) are kept over the archive's.
   */
  async importUserData(user: string, data: UserData, keepSince: string | null = null): Promise<{ kept: string[] }> {
    for (const item of data.widgets) named(item.widget);
    return this.#said(user, 'import', { data, keepSince });
  }

  /**
   * The pass over every account's file, also of accounts nobody writes to any more: deletes the earlier
   * contents and the proposed ones that are older than they are kept. Returns how many went, and the
   * accounts whose file holds a copy of a shown note: only the rights say which of them may stay
   * (entry-shares.ts).
   */
  async sweep(): Promise<{ gone: number; showing: string[] }> {
    return JSON.parse(await this.#tiles.sweep(this.#now())) as { gone: number; showing: string[] };
  }

  /**
   * A deleted account's file is closed and deleted. A later call for it would make a new, empty file while
   * the account stands; the deletion removes the account's folder after this, and forgets it again at its
   * last step.
   */
  async forgetAccount(user: string): Promise<void> {
    await this.#ask(user, 'forget');
  }

  /**
   * For a deleted account: other accounts' data that names `person` as its last writer, or among its
   * earlier contents, names nobody instead; the data and its versions stay. What an assistant proposed
   * for a tile of `person` goes: it is kept under the tile's address, which has the handle. `owners` first
   * (those whose tiles the person could write, found before the person's rows went), then, with
   * `everywhere`, every other account's file that exists (a share that ended earlier left the name where
   * the person wrote then). A file it changed is scrubbed, so that its bytes hold the name no more; `held` are those another
   * process held back, which the deletion scrubs again. A file it cannot read makes all of it fail, to be
   * tried again.
   */
  async forgetWriter(person: { id: string; handle: string }, owners: readonly string[], everywhere: boolean): Promise<{ changed: number; held: string[]; large: LargeFile[] }> {
    return JSON.parse(await this.#tiles.forgetPerson({ ...person, id: known(person.id) }, owners.map(known), everywhere, this.#now())) as { changed: number; held: string[]; large: LargeFile[] };
  }

  /**
   * The account's data file written anew without its freed space, and its log emptied. `busy` while another
   * process holds it; `large` for one that is too large, of which only the log is emptied.
   */
  scrub(user: string): Promise<'done' | 'busy' | { large: number }> {
    return this.#said(user, 'scrub');
  }

  /** Answers what was asked before, then closes every file. What is asked after that fails. */
  close(): Promise<void> {
    return this.#tiles.close();
  }
}

/** An account's id, which it has to be: a handle in its place would find nothing and say nothing. */
function known(user: string): string {
  if (!isAccountId(user)) throw new Error(`invalid user id: ${JSON.stringify(user)}`);
  return user;
}

/** A widget's name, which it has to be. */
function named(widget: string): string {
  if (!WIDGET_NAME_PATTERN.test(widget)) throw new Error(`invalid widget name: ${JSON.stringify(widget)}`);
  return widget;
}
