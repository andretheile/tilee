// The hub's parts written in Rust (crates/node), as TypeScript sees them: the one place that loads
// them, and what each part offers. The file is hub/native/tilee.node, beside src/ and dist/ alike;
// `pnpm native` builds it, and so do `pnpm dev`, `pnpm build` and every command that runs tests of the hub.

import { createRequire } from 'node:module';
import type { OwnBuild } from './own-build.ts';
import type { FarShare, ServerStanding, SharedTitle } from './shared/types.ts';

/** What every account has (crates/storage). Questions, options and what is said are JSON; store.ts, chat-store.ts and account-records.ts have their types. */
export interface NativeStore {
  /**
   * Each question has a number, with which its answer comes. A closed store throws. `now` in
   * milliseconds; `contents`: those of a tile that the question brings.
   */
  ask(number: number, account: string, stands: boolean, now: number, question: string, contents?: string): void;
  sweep(number: number, now: number): void;
  underway(number: number, now: number): void;
  due(number: number, kind: string, until: number, now: number): void;
  forgetPerson(number: number, person: { id: string; handle: string }, accounts: string[], everywhere: boolean, now: number): void;
  close(number: number): void;
}

/** An answer of the store: an error, or what is said with the contents of a tile that it holds. The calls come in the order of the answers. */
export type Answered = (number: number, error: string | null, said: string | null, contents: string | null) => void;

/** What SQL takes and gives: NULL, a number (a whole one goes in as INTEGER), text and bytes. */
export type SqlValue = null | number | string | Uint8Array;

/** A SQLite file that is asked in SQL (crates/node/src/sqlite.rs): it answers at once, and sqlite-db.ts is what the hub calls. */
export interface NativeSqlite {
  /** What hub.sqlite says to a question of crates/storage/src/directory; both are JSON. */
  ask(now: number, question: string): string;
  exec(sql: string): void;
  run(sql: string, values: SqlValue[]): { changes: number; lastInsertRowid: number };
  get(sql: string, values: SqlValue[]): Record<string, SqlValue> | undefined;
  all(sql: string, values: SqlValue[]): Record<string, SqlValue>[];
  readonly inTransaction: boolean;
  close(): void;
}

/** The files that are asked in SQL: hub.sqlite, and the tile-libraries.sqlite of a hub without accounts. */
type Kept = 'hub' | 'tileLibraries';

/** Everything the addon offers, part by part. */
export interface Native {
  /** Makes such a file, or brings its tables to this hub's version; throws for one of a version that it does not read, and leaves that as it is. */
  bringTables(file: string, of: Kept): void;
  /** The oldest version of such a file that is read, and this hub's. */
  tableVersions(of: Kept): { oldest: number; newest: number };
  Sqlite: {
    new (file: string, readOnly: boolean): NativeSqlite;
    /** The `hub.sqlite` of a data folder, made or brought to this hub's version; `settings` are JSON. */
    hub(dataDir: string, settings: string): NativeSqlite;
  };
  /** Until it is closed, a store keeps the process from ending. */
  Store: new (dataDir: string, options: string, answered: Answered) => NativeStore;
  Views: new (dataDir: string) => NativeViews;
  /** What a view takes on the disk with its record, before it is written. */
  viewSize(head: ViewHead, files: readonly { path: string; bytes: number }[]): number;
  Sites: new (dataDir: string) => NativeSites;
  History: new (dataDir: string) => NativeHistory;
  /** An archive whose files are all of midnight of `day` ("2026-12-06"). */
  Archive: new (day: string) => NativeArchive;
  Vectors: new () => NativeVectors;
  Servers: { open(folder: string, name: string, build: OwnBuild): Servers };
  Events: { open(file: string, countForMs: number): Events };
  /** The version of `prepareText`: a change of it makes every text be embedded again. */
  PREPARATION: string;
  /** The text of a tile that the index embeds, from its `widget.json` and its `index.html`, in time that grows with the page. */
  prepareText(name: string, title: string, description: string, page: string): Promise<PreparedText>;
  /** The texts that say how high a request scores against anything. */
  referenceTexts(): string[];
  /**
   * What answers a request by meaning (crates/search): everything in `own` with its score, by its best
   * vector, and what of `library` scores at least `floor` and at least `margin` above `rest`, the
   * median score of `reference`.
   */
  compare(request: Float32Array, own: NativeVectors, library: NativeVectors, reference: NativeVectors, floor: number, margin: number): Promise<{ own: NativeFound[]; library: NativeFound[]; rest: number }>;
}

/** Something an account's folder holds, written whole beside what it replaces and seen by nobody yet. */
export interface Written {
  /** Swaps it in before it returns; the promise ends once what it replaced is removed. */
  putInPlace(): Promise<void>;
  /** Removes it. */
  discard(): Promise<void>;
}

/**
 * The files of every board on the disk (crates/views): an account's two views, `draft` and `published`,
 * and one copy of what boards have in common. The calls for one account come one after another.
 */
export interface NativeViews {
  /** Writes a view beside the one in use; nobody sees it before `putInPlace`. */
  write(account: string, view: string, head: ViewHead, files: readonly { path: string; text: string }[]): Promise<NewView>;
  /** A view, each of its files checked; null when there is none. */
  read(account: string, view: string): Promise<StoredView | null>;
  /** The size of a view's record, 0 without one. */
  recordSize(account: string, view: string): Promise<number>;
  /** The store's copy of a file, when it is what its name says. */
  copy(sha256: string): Promise<string | null>;
  accounts(): Promise<string[]>;
  /** Why boards cannot share files on this disk, or null. */
  cannotShare(): Promise<string | null>;
  /** Removes what interrupted writes of the account left; with `share`, gives what it has in common with others one place. */
  tidy(account: string, share: boolean): Promise<{ leftovers: number; shared: number; repaired: string[] }>;
  /** Removes what no view uses any more from one of the store's 256 shelves; safe beside everything else, also from another process. */
  sweep(shelf: number): Promise<{ kept: number; removed: number; removedBytes: number; leftovers: number }>;
}

/** What is recorded with a view's files. */
export interface ViewHead {
  commit: string | undefined;
  uploadedAt: string;
  /** As JSON. */
  problems: string;
}

/** A view that is written whole. */
export interface NewView extends Written {
  files(): { path: string; sha256: string; bytes: number }[];
}

export interface StoredView {
  commit?: string;
  uploadedAt?: string;
  problems?: string;
  /** A file without a text is damaged or gone. */
  files: { path: string; sha256: string; bytes: number; text?: string }[];
  /** What the folder has in the place of a record of its files; they are then not read. */
  unrecorded?: string;
}

/**
 * The files of the sites that workspaces publish (crates/sites), each site in one of an account's two
 * views. What a site is, is JSON; sites.ts has its type. The calls that write in one view of an account
 * come one after another.
 */
export interface NativeSites {
  names(account: string, view: string): Promise<string[]>;
  /** What the site is; null when there is none, or not all of it. */
  index(account: string, view: string, name: string): Promise<string | null>;
  /** Where a file of this version of the site lies. Nothing is there once the site has another version. */
  file(account: string, view: string, name: string, version: string, path: string): string;
  /** Writes a site beside the one in use; nobody sees it before `putInPlace`. */
  write(account: string, view: string, name: string, head: SiteHead, files: readonly { path: string; bytes: Uint8Array }[]): Promise<NewSite>;
  /** Whether there was one. */
  remove(account: string, view: string, name: string): Promise<boolean>;
}

/** What is recorded with a site's files. */
export interface SiteHead {
  commit: string | undefined;
  hash: string;
  /** As JSON. */
  manifest: string;
  uploadedAt: string;
}

/** A site that is written whole. */
export interface NewSite extends Written {
  index(): string;
}

/**
 * The last states of the boards that live on the hub (crates/history). What is JSON has its type in
 * hub-history.ts. The calls that write for one account come one after another.
 */
export interface NativeHistory {
  /** The states that are kept, newest first, as JSON. */
  states(account: string): Promise<string>;
  /** The text of a file of a state, when it is what its SHA-256 says. */
  text(account: string, sha256: string): Promise<string | null>;
  /** Adds the newest state; the oldest one beyond the twentieth goes. */
  record(account: string, head: { id: string; at: string; message: string; author: string }, files: readonly { path: string; text: string }[]): Promise<void>;
  /** The oldest states go until the history takes at most `most` bytes; the newest stays. */
  trim(account: string, most: number): Promise<void>;
  size(account: string): Promise<number>;
  clear(account: string): Promise<void>;
  /** The tiles the board took, as JSON. */
  taken(account: string): Promise<string>;
  noteTaken(account: string, name: string, entry: string, html: string, manifest: string): Promise<void>;
}

/** A zip archive that is made in parts and sent while it is made (crates/zip). */
export interface NativeArchive {
  /** The next bytes of the archive, with these files. The files' bytes may not change meanwhile. */
  part(files: readonly ArchiveFile[]): Promise<Uint8Array>;
  /** The last bytes. */
  end(): Uint8Array;
}

export interface ArchiveFile {
  path: string;
  bytes: Uint8Array;
  /** Whether it may be run. */
  executable: boolean;
}

export interface PreparedText {
  /** As the model gets it. */
  text: string;
  /** SHA-256 of the text and the preparation's version. */
  hash: string;
}

/** The vectors of things that can be found by meaning; one may have several. */
export interface NativeVectors {
  /** Adds a vector as the database holds it; false for what is not one. */
  add(name: string, stored: Uint8Array): boolean;
}

export interface NativeFound {
  name: string;
  score: number;
}

// --- events for a monitoring program (crates/events, docs/events.md) ------------------------------

export interface Events {
  /** Takes an event into memory. Throws for one that is not on the list. */
  tell<K extends keyof EventFields>(kind: K, fields: EventFields[K]): void;
  /** What an account is called in the events. */
  account(id: string): string;
  /** Writes down what waits in memory; `all` also what is still being counted. */
  keep(all: boolean): Promise<void>;
  after(last: string | null): Promise<EventPage>;
}

export type SharedWith = 'person' | 'list' | 'everyone' | 'page' | 'link';
type ShareNow = 'offered' | 'accepted' | 'ended';

/** The events the hub tells of, as crates/events/src/kinds.rs lists them; `events.lost` is that part's own. */
export interface EventFields {
  'account.made': { account: string; how: 'open' | 'invitation' | 'page' };
  'account.deleted': { account: string };
  'signin.done': { account: string; how: 'password' | 'passkey' | 'provider' | 'code' };
  'signin.refused': { account: string | null; how: 'password' | 'passkey' };
  'request.limited': { account: string | null };
  'tile.shared': { account: string; with: SharedWith };
  'tile.unshared': { account: string; with: SharedWith | 'all' };
  'tile.given': { account: string; server: string; now: ShareNow };
  'tile.received': { account: string; server: string; now: ShareNow };
  'server.met': { server: string; standing: ServerStanding };
  'server.doubted': { server: string };
  'server.refused': { server: string | null; why: ServerRefusal };
  'run.ended': { account: string; cause: 'chat' | 'routine'; outcome: 'done' | 'failed' | 'cancelled'; seconds: number };
  'library.offered': { account: string };
}

export interface EventPage {
  events: ({ id: string; at: string; kind: string } & Record<string, string | number | null>)[];
  /** Where the next request goes on. */
  next: string;
  /** Events after the reader's last one were removed before it came for them. */
  missed: boolean;
}

// --- other servers (crates/servers, docs/between-servers.md) --------------------------------------

/** What this server is to other ones: its key, the shares with people there, and what is to be said to whom. */
export interface Servers {
  card(): Promise<ServerAnswer>;
  receive(headers: MessageHeaders, body: string): Promise<ServerStep>;
  /** The answer to a question of receive() or of the reply before; null for one that waited too long. */
  reply(question: string, fact: ServerFact): Promise<ServerStep | null>;
  /** What is to be sent now, and in how many milliseconds there may be more. How each went is said by sent(). */
  due(): Promise<{ sendings: ServerSending[]; wait: number | null }>;
  sent(id: string, answer: ServerAnswer | null): Promise<ServerNews[]>;
  /** The request for a server's card, before somebody shares with a person there; null for one that nobody shares with. */
  meet(server: string): Promise<ServerSending | null>;
  /** How a server stands; null while nothing is exchanged with it. */
  standing(server: string): Promise<ServerStanding | null>;

  propose(wish: { session: string; owner: ServerPerson; widget: string; titles: SharedTitle; handle: string; server: string }): Promise<Decided<ShareProposal>>;
  /** The widget a code of propose() would share; null for a code that is none in this session. */
  proposed(session: string, owner: string, code: string): Promise<string | null>;
  confirm(session: string, owner: string, code: string, titles: SharedTitle): Promise<Decided<GivenShare>>;
  given(owner: string): Promise<GivenShare[]>;
  stop(owner: string, share: string): Promise<Decided<GivenShare>>;
  tileGone(owner: string, widget: string): Promise<GivenShare[]>;
  /** Whether anybody has to hear of it. */
  tileChanged(owner: string, widget: string): Promise<boolean>;

  received(person: string): Promise<ReceivedShare[]>;
  /** The tile somebody took and still has. Looking at it is what has a newer copy fetched. */
  look(person: string, server: string, handle: string, widget: string): Promise<ReceivedShare | null>;
  page(person: string, server: string, share: string): Promise<{ version: string; html: string } | null>;
  data(person: string, server: string, share: string): Promise<{ version: string; at: string | null; value: unknown } | null>;
  accept(person: ServerPerson, server: string, share: string): Promise<Decided<ReceivedShare>>;
  leave(person: string, server: string, share: string): Promise<Decided<ReceivedShare>>;

  forgetAccount(id: string): Promise<void>;
  setReleases(list: string): Promise<void>;
  sweep(): Promise<ServerNews[]>;

  known(): Promise<KnownServer[]>;
  trust(server: string): Promise<boolean>;
  block(server: string): Promise<void>;
  unblock(server: string): Promise<boolean>;
  /** The id of this server's key. */
  keyId(): Promise<string>;
  renewKey(): Promise<string>;
}

type MessageHeaders = Record<string, string>;
export type ServerAnswer = { status: number; headers: MessageHeaders; body: string };
/** A request the hub makes: with a message to the other server's inbox, without one for its card. */
export type ServerSending = { id: string; to: string; path: string; message: { headers: MessageHeaders; body: string } | null };
/** Somebody of this server by their number, which stays here; or somebody of another one by the id that it calls them. */
export type ServerPerson = { id: string; handle: string; name: string };
/** What a person asked for, or why it cannot be done. */
export type Decided<T> = { done: T } | { refused: ShareRefusal };
export type ShareRefusal = 'own_build' | { server: 'unknown' | 'doubted' | 'changed' | 'blocked' } | 'already' | 'full' | 'code' | 'different' | 'gone';

export type ServerStep = { step: 'answer'; answer: ServerAnswer; news: ServerNews[] } | { step: 'ask'; question: string; about: ServerAbout };
/** What only the hub knows. */
export type ServerAbout =
  | { about: 'card'; sending: ServerSending }
  | { about: 'person'; handle: string }
  | { about: 'tile'; owner: string; widget: string; have: { page?: string; data?: string } };
/** `manifest` and the data's `value` are JSON as it is written. */
export type ServerFact =
  | { fact: 'asked' }
  | { fact: 'person'; id: string | null }
  | { fact: 'gone' }
  | { fact: 'not_now' }
  | { fact: 'tile'; from: ServerPerson; manifest: string; page: { version: string; html: string } | null; data: { version: string; at: string | null; value: string } | null };

export type ServerNews =
  | { news: 'given' | 'heard'; share: GivenShare }
  | { news: 'offered' | 'outdated' | 'ended'; share: ReceivedShare }
  | { news: 'changed'; share: ReceivedShare; parts: ('page' | 'data' | 'tile')[] }
  | { news: 'met'; server: string; standing: ServerStanding }
  | { news: 'doubted'; server: string }
  | { news: 'refused'; server: string | null; why: ServerRefusal };

/** Why a message of another server is refused. */
type ServerRefusal = 'not_understood' | 'not_signed' | 'not_welcome' | 'gone' | 'not_now' | 'slow_down';

interface ShareAnywhere extends Pick<FarShare, 'share' | 'state' | 'why'> {
  server: string;
  widget: string;
  titles: SharedTitle;
  offeredAt: number;
  answeredAt: number | null;
  endedAt: number | null;
}
/** A tile of somebody here, shared with a person on another server. */
export interface GivenShare extends ShareAnywhere {
  owner: string;
  handle: string;
  /** What the other person calls themselves, once they took it. */
  name: string | null;
  /** The other server has yet to hear of the offer or of its end. */
  onItsWay: boolean;
}
/** A tile of somebody on another server, shared with a person here. `copy` is null while there is none to show. */
export interface ReceivedShare extends ShareAnywhere {
  person: string;
  owner: ServerPerson;
  copy: { manifest: string; page: string; data: string; readAt: number } | null;
}
export interface ShareProposal {
  code: string;
  until: number;
  widget: string;
  titles: SharedTitle;
  handle: string;
  server: string;
  standing: ServerStanding;
}
export interface KnownServer {
  server: string;
  key: string | null;
  /** Another key that it shows now and that the one it had does not vouch for. */
  doubted: string | null;
  standing: ServerStanding | null;
  metAt: number | null;
  blockedAt: number | null;
  shares: number;
}

// ----------------------------------------------------------------------------------------------------

function load(): Native {
  try {
    return createRequire(import.meta.url)('../native/tilee.node') as Native;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw error;
    throw new Error('hub/native/tilee.node is missing, the parts of the hub written in Rust: `pnpm native` builds it (docs/rust.md)', { cause: error });
  }
}

export const native: Native = load();
