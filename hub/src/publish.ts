// Publishes on their way into a workspace: the one class that holds them between requests.
//
// A publish that the hub has checked waits here, by its id, until the workspace has taken it or it
// failed: at most one per account, kind and name (another is answered 409). What it carries waits on disk, never
// in memory, in a folder of the hub's own data that nothing else reads:
//
//   {DATA_DIR}/publish/<user>/<id>.part   while its body arrives (a site's files, as they stream in)
//   {DATA_DIR}/publish/<user>/<id>        once it is whole and checked: for a widget the JSON of its two
//                                         files, for a site the body of a site's upload form with
//                                         the hub's site.json
//   {DATA_DIR}/publish/<user>/<id>.data   a widget's data, which the hub stores itself once the
//                                         workspace has taken the widget; never sent to the runner
//
// The runner fetches it with its workspace token (`GET /api/workspace/publish/:id`, its own user's only,
// and only once it was sent), takes it as one commit and says how that went
// (`POST /api/workspace/publish/:id/done`). Its file goes then, whatever the outcome; and when the
// publish fails otherwise: a wake that did not work, no answer in its time (2 minutes for a widget, 10
// for a site), the body cut off half way or refused. The folder is emptied whole at every start of
// the hub: what a hub before this process had on its way went with it (its sources' last outcome
// becomes `lost`, sources.ts), and nothing is taken twice.
//
// What a restart loses: every publish on its way. The source got 202, or its request ended with the
// connection; it publishes again (a project's pipeline runs again), and Settings says `lost`.
//
// What is on its way is bounded: a body goes to disk as it arrives, never into memory whole;
// an account has at most 2 publishes arriving at once (a widget, its data or a site), and the hub at
// most PUBLISH_ARRIVING_MB of bodies arriving from everyone, reserved before a byte is read (by the
// body's announced length, or its kind's most); a body that does not come whole in its time is dropped
// by the route and its name is free. Ending a source drops what it has on its way: what
// arrives, waits or was sent; one the runner has begun to take (`take`, right before its commit) stays
// taken, but its data is not stored any more.

import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { assertAccountStands } from './account-stands.ts';
import { USER_ID_PATTERN } from './config.ts';
import type { SourceRecord } from './sources.ts';
import type { DirectTrigger, TriggerHub } from './triggers.ts';

export type PublishKind = 'widget' | 'site';

/** How a publish ended, as the route that waits for it answers the source. */
export type PublishEnd =
  /** `data`: for a widget that carried data, whether it was stored (`stored`) or the account's storage was full. */
  | { ok: true; commit: string; data?: string }
  | { ok: false; code: string; message: string };

export interface Pending {
  id: string;
  user: string;
  source: SourceRecord;
  kind: PublishKind;
  name: string;
  version: string;
  /** Whether a widget or site it publishes for the first time is placed. */
  place: boolean;
  /** A widget's publish that carries data. */
  data: boolean;
  /**
   * `arriving`: its body is being read and checked; `ready`: on disk, waiting for the runner; `sent`:
   * the runner has it; `taking`: the runner said it commits it now (from then on it is taken).
   */
  state: 'arriving' | 'ready' | 'sent' | 'taking';
  since: string;
  /** The bytes of its file, once whole. */
  size: number;
  /** Its source was ended after the runner began to take it: what the runner commits stays, its data is not stored. */
  ended: boolean;
  /** Aborted when the publish is dropped while its body arrives (its source was ended, or its time ran out). */
  abort: AbortController;
}

/** A body on its way in: whose, how many bytes it holds a place for, how many came. */
export interface Arrival {
  id: number;
  user: string;
  reserved: number;
  received: number;
  /** A widget's or a site's body, whose bytes count toward the account's day as they arrive (data's do not). */
  counted: boolean;
}

/** At most this many publishes of one account arrive at once. */
const ARRIVING_PER_ACCOUNT = 2;
/** What a refused arrival is told to wait (`Retry-After`). */
const ARRIVING_RETRY_MS = 10_000;

interface PublishHubOptions {
  dataDir: string;
  triggers: Pick<TriggerHub, 'isOnline' | 'push'>;
  /** Whether the hub gives the runner work now (not while it gets ready to sleep). */
  holds: (user: string) => boolean;
  /** How long the runner has for a widget and for a site, from the trigger on. */
  answerMs?: { widget: number; site: number };
  /** How many bytes of bodies may arrive at once, from every account together (PUBLISH_ARRIVING_MB). */
  arrivingBytes?: number;
  /**
   * The largest body of any kind (a site's), which one account may always hold, so that a site
   * at its limit can arrive while the hub has room for it, also where a quarter of the room is less.
   */
  largestBodyBytes?: number;
  /** How long a body has to arrive whole, by its kind (tests make them short). */
  bodyMs?: { widget: number; data: number; site: number };
  /** A publish began or ended (`hub admin busy`). */
  changed?: () => void;
  log?: (line: string) => void;
}

const ID = /^pb_[A-Za-z0-9_-]{16}$/;

export class PublishHub {
  readonly #dir: string;
  readonly #options: PublishHubOptions;
  readonly #pending = new Map<string, Pending>();
  readonly #names = new Map<string, string>();
  readonly #timers = new Map<string, NodeJS.Timeout>();
  readonly #waiters = new Map<string, Set<(end: PublishEnd) => void>>();
  readonly #arrivals = new Map<number, Arrival>();
  #arrivalIds = 0;
  #ended: ((pending: Pending, end: PublishEnd) => Promise<PublishEnd>) | null = null;
  #closed = false;

  constructor(options: PublishHubOptions) {
    this.#options = options;
    this.#dir = path.join(options.dataDir, 'publish');
    // What a hub before this one had on its way goes: its publishes went with it.
    fs.rmSync(this.#dir, { recursive: true, force: true });
    fs.mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
  }

  /** What the routes do at a publish's end: store a widget's data, note the outcome (publish-api.ts). */
  onEnded(fn: (pending: Pending, end: PublishEnd) => Promise<PublishEnd>): void {
    this.#ended = fn;
  }

  #key(user: string, kind: PublishKind, name: string): string {
    return `${user}\u0000${kind}\u0000${name}`;
  }

  /** Whether a publish of this name is on its way (409 while it is). */
  busy(user: string, kind: PublishKind, name: string): boolean {
    return this.#names.has(this.#key(user, kind, name));
  }

  /**
   * A place for a body that is about to arrive, holding `reserve` bytes of the hub's room for
   * arriving bodies; refused while the account has 2 arriving or the room is taken. Given back with `arrived`.
   */
  arrive(user: string, reserve: number, counted = false): { ok: true; arrival: Arrival } | { ok: false; retryAfterMs: number } {
    let mine = 0;
    let mineBytes = 0;
    let held = 0;
    for (const a of this.#arrivals.values()) {
      if (a.user === user) {
        mine++;
        mineBytes += a.reserved;
      }
      held += a.reserved;
    }
    const room = this.#options.arrivingBytes ?? 64 * 1024 * 1024;
    if (this.#closed || mine >= ARRIVING_PER_ACCOUNT || mineBytes + reserve > this.accountShare() || held + reserve > room) return { ok: false, retryAfterMs: ARRIVING_RETRY_MS };
    const arrival: Arrival = { id: ++this.#arrivalIds, user, reserved: reserve, received: 0, counted };
    this.#arrivals.set(arrival.id, arrival);
    return { ok: true, arrival };
  }

  /**
   * What one account's arriving bodies may hold together, a quarter of the
   * hub's room, but never less than one body of the largest kind.
   */
  accountShare(): number {
    const room = this.#options.arrivingBytes ?? 64 * 1024 * 1024;
    return Math.max(Math.floor(room / 4), this.#options.largestBodyBytes ?? 0);
  }

  /** The body is whole, refused or gone: its place goes. */
  arrived(arrival: Arrival): void {
    this.#arrivals.delete(arrival.id);
  }

  /** How long a body of this kind has to arrive whole: 60 seconds for a widget and for data, 5 minutes for a site. */
  bodyMs(kind: 'widget' | 'data' | 'site'): number {
    return this.#options.bodyMs?.[kind] ?? (kind === 'site' ? 5 * 60_000 : 60_000);
  }

  /** The bytes of the account's widgets and sites arriving now, which the day's count has not taken yet. */
  arrivingCountedBytes(user: string): number {
    let bytes = 0;
    for (const a of this.#arrivals.values()) if (a.user === user && a.counted) bytes += a.received;
    return bytes;
  }

  /** Holds the place of a publish whose body is about to be read; null while another of the same name is on its way. */
  reserve(source: SourceRecord, kind: PublishKind, name: string, version: string, data = false): Pending | null {
    const key = this.#key(source.user, kind, name);
    if (this.#closed || this.#names.has(key)) return null;
    const pending: Pending = {
      id: `pb_${randomBytes(12).toString('base64url')}`,
      user: source.user,
      source,
      kind,
      name,
      version,
      place: source.place,
      data,
      state: 'arriving',
      since: new Date().toISOString(),
      size: 0,
      ended: false,
      abort: new AbortController(),
    };
    this.#pending.set(pending.id, pending);
    this.#names.set(key, pending.id);
    this.#options.changed?.();
    return pending;
  }

  /**
   * The folder of an account's publishes, made when missing; never through a link,
   * and never for an account that is deleted or being deleted.
   */
  folder(user: string): string {
    if (!USER_ID_PATTERN.test(user)) throw new Error('invalid user id');
    assertAccountStands(this.#options.dataDir, user);
    const dir = path.join(this.#dir, user);
    try {
      const stat = fs.lstatSync(dir);
      if (!stat.isDirectory()) throw new Error(`${dir} is not a directory`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      fs.mkdirSync(dir, { mode: 0o700 });
    }
    return dir;
  }

  /** Where a publish's body arrives, where it waits once whole, and a widget's data beside it (never sent to the runner). */
  files(pending: Pending): { part: string; whole: string; data: string } {
    this.folder(pending.user);
    return this.#paths(pending);
  }

  #paths(pending: Pending): { part: string; whole: string; data: string } {
    if (!USER_ID_PATTERN.test(pending.user)) throw new Error('invalid user id');
    const dir = path.join(this.#dir, pending.user);
    return { part: path.join(dir, `${pending.id}.part`), whole: path.join(dir, pending.id), data: path.join(dir, `${pending.id}.data`) };
  }

  /** A publish that will not go on (refused, cut off): its place and its files go. */
  drop(pending: Pending): void {
    if (this.#pending.get(pending.id) === pending) this.#forget(pending);
    // Ended meanwhile: what a worker wrote after that goes too.
    else this.#removeFiles(pending);
  }

  /**
   * Every publish of a deleted account ends as its sources' did,
   * also one a source of it had begun; the account's folder goes. Returns how many were dropped.
   */
  forgetUser(user: string): number {
    let dropped = 0;
    for (const pending of [...this.#pending.values()]) {
      if (pending.user !== user) continue;
      if (pending.state === 'taking') {
        pending.ended = true;
        continue;
      }
      pending.abort.abort('source_ended');
      dropped++;
      void this.end(pending.user, pending.id, { ok: false, code: 'source_ended', message: 'its account was deleted' });
    }
    if (USER_ID_PATTERN.test(user)) fs.rmSync(path.join(this.#dir, user), { recursive: true, force: true });
    return dropped;
  }

  /**
   * The source was ended. What it has arriving is cut off, what waits and what was sent goes
   * (the runner's `take` then finds nothing, and its answer is unknown), and a publish the runner has
   * begun to take is marked, so that its data is not stored. Returns how many were dropped.
   */
  dropSource(sourceId: string): number {
    let dropped = 0;
    for (const pending of [...this.#pending.values()]) {
      if (pending.source.id !== sourceId) continue;
      if (pending.state === 'taking') {
        pending.ended = true;
        continue;
      }
      pending.abort.abort('source_ended');
      dropped++;
      void this.end(pending.user, pending.id, { ok: false, code: 'source_ended', message: 'its source was ended' });
    }
    return dropped;
  }

  /**
   * The runner is about to commit a publish it was sent (`POST /api/workspace/publish/:id/take`):
   * from now on it is taken. False when it is not on its way any more (its source was ended).
   */
  take(user: string, id: string, holds: (source: SourceRecord) => boolean = () => true): boolean {
    const pending = this.#pending.get(id);
    if (!pending || pending.user !== user || pending.state !== 'sent' || pending.ended) return false;
    // A source that ended by another way than `dropSource` (its last day, a manager's removal): the same.
    if (!holds(pending.source)) {
      this.dropSource(pending.source.id);
      return false;
    }
    pending.state = 'taking';
    return true;
  }

  #forget(pending: Pending): void {
    this.#pending.delete(pending.id);
    if (this.#names.get(this.#key(pending.user, pending.kind, pending.name)) === pending.id) this.#names.delete(this.#key(pending.user, pending.kind, pending.name));
    const timer = this.#timers.get(pending.id);
    if (timer) clearTimeout(timer);
    this.#timers.delete(pending.id);
    this.#removeFiles(pending);
    this.#options.changed?.();
  }

  #removeFiles(pending: Pending): void {
    try {
      // Only the paths: removing files never makes the folder again.
      const { part, whole, data } = this.#paths(pending);
      fs.rmSync(part, { force: true });
      fs.rmSync(whole, { force: true });
      fs.rmSync(data, { force: true });
    } catch {
      // The folder is gone already.
    }
  }

  /** Its file is whole and checked: it waits for the runner, and goes at once when the runner is there. */
  ready(pending: Pending, size: number): void {
    if (this.#pending.get(pending.id) !== pending) return;
    pending.state = 'ready';
    pending.size = size;
    this.#send(pending);
  }

  /** The runner connected, or the workspace woke: what waits for it goes. */
  dispatch(user: string): void {
    for (const pending of this.#pending.values()) if (pending.user === user && pending.state === 'ready') this.#send(pending);
  }

  #send(pending: Pending): void {
    if (pending.state !== 'ready' || !this.#options.triggers.isOnline(pending.user) || this.#options.holds(pending.user)) return;
    const trigger: DirectTrigger = { type: 'publish', id: pending.id, kind: pending.kind, name: pending.name, source: pending.source.name, version: pending.version, place: pending.place };
    if (!this.#options.triggers.push(pending.user, trigger)) return;
    pending.state = 'sent';
    const answerMs = this.#options.answerMs ?? { widget: 2 * 60_000, site: 10 * 60_000 };
    const timer = setTimeout(() => void this.end(pending.user, pending.id, { ok: false, code: 'no_answer', message: 'the workspace did not say in time whether it took it' }), pending.kind === 'site' ? answerMs.site : answerMs.widget);
    timer.unref();
    this.#timers.set(pending.id, timer);
  }

  /** A publish that waits for a wake which did not work. */
  notWoken(user: string, id: string): void {
    const pending = this.#pending.get(id);
    if (!pending || pending.user !== user || pending.state !== 'ready') return;
    void this.end(user, id, { ok: false, code: 'not_woken', message: 'the workspace could not be woken' });
  }

  /** The file the runner fetches: its own user's, of a publish it was sent. */
  open(user: string, id: string): { pending: Pending; file: string } | null {
    if (!ID.test(id)) return null;
    const pending = this.#pending.get(id);
    if (!pending || pending.user !== user || (pending.state !== 'sent' && pending.state !== 'taking')) return null;
    return { pending, file: this.files(pending).whole };
  }

  /**
   * The end of a publish: the runner's word, or a failure of the hub's. What the routes do with it
   * runs first (a widget's data stored), then its file goes and whoever waits hears. False when no
   * such publish is on its way for `user`.
   */
  async end(user: string, id: string, given: PublishEnd, fromRunner = false): Promise<boolean> {
    const pending = this.#pending.get(id);
    if (!pending || pending.user !== user) return false;
    if (fromRunner && pending.state !== 'sent' && pending.state !== 'taking') return false;
    const timer = this.#timers.get(id);
    if (timer) clearTimeout(timer);
    this.#timers.delete(id);
    let end = given;
    try {
      if (this.#ended) end = await this.#ended(pending, given);
    } catch (error) {
      this.#options.log?.(`publish.end-failed @${user} ${pending.kind} ${pending.name}: ${(error as Error).name}`);
      end = { ok: false, code: 'failed', message: 'the hub could not finish it' };
    }
    this.#forget(pending);
    for (const waiter of this.#waiters.get(id) ?? []) waiter(end);
    this.#waiters.delete(id);
    return true;
  }

  /** Waits for a publish's end, at most `ms`; null when it is still on its way then. */
  wait(id: string, ms: number): Promise<PublishEnd | null> {
    if (!this.#pending.has(id)) return Promise.resolve(null);
    return new Promise((resolve) => {
      const set = this.#waiters.get(id) ?? new Set();
      this.#waiters.set(id, set);
      const timer = setTimeout(() => {
        set.delete(waiter);
        resolve(null);
      }, ms);
      timer.unref();
      const waiter = (end: PublishEnd) => {
        clearTimeout(timer);
        resolve(end);
      };
      set.add(waiter);
    });
  }

  /** Every publish on its way: whose, what, since when, how far. */
  all(): Array<{ user: string; kind: PublishKind; name: string; since: string; state: Pending['state'] }> {
    return [...this.#pending.values()].map((p) => ({ user: p.user, kind: p.kind, name: p.name, since: p.since, state: p.state }));
  }

  /**
   * What the workspace is busy with: a publish whose body is whole and has passed
   * the hub's check, never one that is still arriving.
   */
  inProgress(): Array<{ user: string; kind: PublishKind; name: string; since: string }> {
    return this.all().filter((p) => p.state !== 'arriving');
  }

  close(): void {
    this.#closed = true;
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
    for (const pending of this.#pending.values()) pending.abort.abort('hub_closing');
    for (const set of this.#waiters.values()) for (const waiter of set) waiter({ ok: false, code: 'hub_closing', message: 'the hub is shutting down' });
    this.#waiters.clear();
  }
}
