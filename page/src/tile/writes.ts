// The changes of tiles on their way to the hub: which goes when, which another takes the place of, and
// what becomes of one whose answer was lost. While the hub cannot be reached they wait here, in memory.
//
// data.ts sends them and knows the account and the tiles; this knows nothing of the page or of HTTP, so that a test can
// ask it.

import { ChangedError, ReplacedError, type DataEntry, type WriteHow } from './data-source.ts';
import { t } from '../i18n/index.ts';

/** What the hub said to a write. */
export type WriteAnswer =
  /** It is stored; `entry` is the tile's data now, with its version. */
  | { as: 'stored'; entry: DataEntry & { updatedAt: string } }
  /** The tile holds another version than the write's base: `error` has the data stored now. */
  | { as: 'changed'; error: ChangedError }
  /** Anything else: it is not tried again. */
  | { as: 'refused'; error: unknown };

/** What this needs of the page. */
export interface WritesAround {
  /** Whose board the page shows; null on a hub without accounts. */
  account(): string | null;
  /** Whether the hub still knows this browser as `account`; null when that could not be asked. */
  isStill(account: string | null): Promise<boolean | null>;
  /** The hub does not answer. */
  down(): boolean;
  /** Resolves once the hub answers again, at once when it does now. */
  back(): Promise<void>;
  /**
   * Sends one write, and resolves to null when the hub could not be reached: whether the write arrived is
   * then not known. `now`: the person pressed or typed just before, and it did not have to wait.
   */
  send(write: { name: string; data: unknown; base: string | null | undefined; now: boolean }): Promise<WriteAnswer | null>;
  /** Whether it was `account` who wrote what a tile holds, by whom the hub names as its writer (`by`). */
  isTheirs(name: string, by: DataEntry['by'], account: string | null): Promise<boolean>;
  /** The data of a tile as the page knows it. */
  stored(name: string): DataEntry;
  /** The hub said what a tile holds now: for every frame of it. */
  heard(name: string, entry: DataEntry): void;
  /** The tiles with a change that waits for the hub, whenever they are others. */
  waiting(names: readonly string[]): void;
  /** A write was refused for another reason than newer data. `waited`: the person may long look elsewhere. */
  refused(name: string, error: unknown, waited: boolean): void;
  /** Somebody else is signed in by now: nothing that waited was sent. The page calls `dropAll`. */
  notTheirs(): void;
}

/** One write on its way. */
interface Write {
  readonly name: string;
  readonly data: unknown;
  base: string | null | undefined;
  after: Write | null;
  readonly waits: ((waiting: boolean) => void) | undefined;
  /** Counts up over all writes: which one is the newer. */
  readonly n: number;
  /** Whose board the page showed when it was made; it is never sent for another account. */
  readonly account: string | null;
  /** The person pressed or typed just before: it is their change, not one the tile's page makes by itself. */
  readonly pressed: boolean;
  /** It was sent at least once, so it may have arrived. */
  sent: boolean;
  /** It has waited for the hub. */
  waited: boolean;
  /** Its outcome is known: `stored` is its version, `current` what a refused one met. */
  ended: boolean;
  stored: string | null;
  current: DataEntry | null;
  /** Resolves once it ended, or stands in the tile's line. */
  readonly placed: Promise<void>;
  readonly place: () => void;
  readonly resolve: (updatedAt: string) => void;
  readonly reject: (error: unknown) => void;
}

/**
 * How long a tile still counts as waiting after a write refused for newer data: board.update tries
 * again on it within moments (a frame out of sight has its timers held back by up to a second).
 */
const RERUN_MS = 2500;
/** Between two questions whose browser this still is. */
const ASK_AGAIN_MS = 1000;

/**
 * The writes of one page; all of them go through the same one of these.
 *
 * - The first of a tile goes at once. Those made while it is on its way or waits stand in the tile's
 *   line, and go one after the other; those of different tiles do not wait for each other.
 * - Of the writes that waited, all with a base are sent, in their order; of those without one only the
 *   newest, which is the value that counts. The others end with ReplacedError.
 * - Sending one again is safe: if it had arrived already, it meets its own data and is taken as stored.
 * - What waited is never sent for another account than the one it was made for.
 */
export class TileWrites {
  readonly #around: WritesAround;
  /** Counts the writes, and the newest one stored per tile: a replacing write never overtakes a newer one. */
  #count = 0;
  readonly #stored = new Map<string, number>();
  /** Every write without an outcome yet; those of a tile that go in turn stand in its line, oldest first. */
  readonly #writes = new Set<Write>();
  readonly #lines = new Map<string, Write[]>();
  /** The tiles that count as waiting (RERUN_MS). */
  #waiting: readonly string[] = [];
  /** The writes by the promise their frame was given (WriteHow, `after`). */
  readonly #of = new WeakMap<Promise<string>, Write>();

  constructor(around: WritesAround) {
    this.#around = around;
  }

  /**
   * Stores a tile's data, once the hub can be reached; resolves to its new version. With `base`, only while
   * that is the stored version, else it rejects with ChangedError, which has the data stored now.
   * `pressed`: the person pressed or typed just before.
   */
  put(name: string, data: unknown, base: string | null | undefined, how: WriteHow, pressed: boolean): Promise<string> {
    let resolve!: (updatedAt: string) => void;
    let reject!: (error: unknown) => void;
    let place!: () => void;
    const outcome = new Promise<string>((yes, no) => ((resolve = yes), (reject = no)));
    const placed = new Promise<void>((yes) => (place = yes));
    const write: Write = {
      name,
      data,
      base,
      after: (how.after && this.#of.get(how.after)) ?? null,
      waits: how.waits,
      n: ++this.#count,
      account: this.#around.account(),
      pressed,
      sent: false,
      waited: false,
      ended: false,
      stored: null,
      current: null,
      placed,
      place,
      resolve,
      reject,
    };
    this.#of.set(outcome, write);
    this.#writes.add(write);
    const line = this.#lines.get(name) ?? [];
    const before = write.after;
    if (before && !before.ended && !before.sent && line.at(-1) === before) {
      // The one it was made of was never sent and nothing came after it: this one goes in its place.
      write.base = before.base;
      write.after = before.after;
      line.pop();
      this.#end(before, new ReplacedError());
    }
    if (line.length > 0 || (write.after && !write.after.ended)) this.#standInLine(write);
    else void this.#deliver(write).then((ended) => ended || this.#standInLine(write));
    return outcome;
  }

  /** A change waits for the hub. */
  get wait(): boolean {
    return this.#waiting.length > 0;
  }

  /** The session ended: whatever has no outcome yet ends with ReplacedError, and an answer that still comes is not heard. */
  dropAll(): void {
    for (const write of [...this.#writes]) this.#end(write, new ReplacedError());
    this.#wait([]);
  }

  /** Puts a write into its tile's line, by its age, and has the line go on. */
  #standInLine(write: Write): void {
    if (write.ended) return;
    const running = this.#lines.get(write.name);
    const line = running ?? [];
    const at = line.findIndex((other) => other.n > write.n);
    line.splice(at < 0 ? line.length : at, 0, write);
    this.#lines.set(write.name, line);
    write.place();
    if (this.#around.down()) this.#waitForHub(write);
    if (!running) void this.#sendLine(write.name, line);
  }

  /** Sends the writes of a tile's line one after the other, each once the hub can be reached. */
  async #sendLine(name: string, line: Write[]): Promise<void> {
    let checked = true;
    for (;;) {
      const write = line[0];
      if (!write) break;
      if (write.ended) {
        line.shift();
        continue;
      }
      const before = write.after;
      if (before && !before.ended) {
        // Sent before there was a line: it ends, or takes its place at the head of this one.
        await before.placed;
        continue;
      }
      if (this.#around.down()) {
        checked = false;
        for (const one of line) this.#waitForHub(one);
        await this.#around.back();
        continue;
      }
      if (!checked) {
        // Meanwhile somebody else may have signed in, in another tab: what waited is not theirs to send.
        const same = await this.#around.isStill(write.account);
        if (same === null) {
          await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS));
          continue;
        }
        checked = true;
        if (!same) this.#around.notTheirs();
        continue;
      }
      const newer = write.waited && write.base === undefined && ((this.#stored.get(name) ?? 0) > write.n || line.some((other) => other !== write && other.base === undefined));
      if (newer) this.#end(write, new ReplacedError());
      else {
        if (write.waited) write.waits?.(false);
        if (!(await this.#deliver(write))) continue;
      }
      const at = line.indexOf(write);
      if (at >= 0) line.splice(at, 1);
    }
    this.#lines.delete(name);
  }

  /** Sends a write once. False when the hub could not be reached: it is then still to be sent. */
  async #deliver(write: Write): Promise<boolean> {
    const { name, after } = write;
    if (after && after.stored === null) {
      // It was made of a write that was refused: board.update makes it anew of what is stored now.
      this.#end(write, new ChangedError(t('A newer change replaced this one.'), after.current ?? this.#around.stored(name)));
      return true;
    }
    const again = write.sent;
    write.sent = true;
    let answer: WriteAnswer | null;
    try {
      answer = await this.#around.send({ name, data: write.data, base: after ? after.stored : write.base, now: write.pressed && !write.waited });
    } catch (error) {
      answer = { as: 'refused', error };
    }
    // Dropped meanwhile: it has its outcome, and nothing of the account is kept.
    if (write.ended) return true;
    if (!answer) return false;
    if (answer.as === 'stored') {
      this.#around.heard(name, answer.entry);
      this.#end(write, null, answer.entry.updatedAt);
    } else if (answer.as === 'changed') {
      const { current } = answer.error;
      // Every frame of the tile sees what is stored now, the one that wrote included.
      this.#around.heard(name, current);
      // Sent again although it had arrived the first time, only its answer was lost: it met itself.
      const isSame = again && current.updatedAt !== null && JSON.stringify(current.data) === JSON.stringify(write.data);
      const itself = isSame && (await this.#around.isTheirs(name, current.by, write.account));
      this.#end(write, itself ? null : answer.error, itself ? current.updatedAt : null);
    } else {
      this.#end(write, answer.error);
      this.#around.refused(name, answer.error, write.waited);
    }
    return true;
  }

  /** A write has its outcome: stored as `updatedAt`, or refused with `error`. */
  #end(write: Write, error: unknown, updatedAt: string | null = null): void {
    if (write.ended) return;
    write.ended = true;
    write.after = null;
    this.#writes.delete(write);
    if (updatedAt !== null) {
      write.stored = updatedAt;
      this.#stored.set(write.name, Math.max(write.n, this.#stored.get(write.name) ?? 0));
      write.resolve(updatedAt);
    } else {
      if (error instanceof ChangedError) write.current = error.current;
      write.reject(error);
    }
    write.place();
    // The line under the tile's bar goes with the last write; after a refusal by newer data, board.update makes one more at once.
    setTimeout(() => this.#nothingWaits(write.name), error instanceof ChangedError ? RERUN_MS : 0);
  }

  #waitForHub(write: Write): void {
    write.waited = true;
    write.waits?.(true);
    if (!this.#waiting.includes(write.name)) this.#wait([...this.#waiting, write.name]);
  }

  #nothingWaits(name: string): void {
    if (!this.#waiting.includes(name) || [...this.#writes].some((write) => write.name === name)) return;
    this.#wait(this.#waiting.filter((one) => one !== name));
  }

  #wait(names: readonly string[]): void {
    if (names.length === 0 && this.#waiting.length === 0) return;
    this.#waiting = names;
    this.#around.waiting(names);
  }
}
