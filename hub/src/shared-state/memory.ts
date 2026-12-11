// The shared state in memory: what one hub process does today, with no server.
// A `MemoryRoom` holds everything; every `MemorySharedState` made on it is a process of that room.
// The hub makes one room and one state (it is alone); the tests make two states on one room, so that
// the same cases run here as on the server (test/shared-state-cases.ts), with two "processes".
//
// It behaves as the server does where a caller could tell: messages reach every listener of the room
// in the order they were published, a little later (never inside `publish`); every kept thing ends
// at its time; a duty has one holder among the room's processes, with tokens that only grow (from
// the wall clock in microseconds, as on the server, so that they grow across a restart too).

import { randomBytes } from 'node:crypto';
import { DutyRunner, SYSTEM_CLOCKS, lockValue, type Clocks, type LockBackend } from './duty.ts';
import type {
  DropListener,
  DropNotices,
  Duties,
  Duty,
  DutyEvents,
  DutyHolder,
  DutyOptions,
  Kept,
  PassOn,
  PassOnListener,
  SharedHealth,
  SharedState,
  Subscription,
  Window,
  WindowCount,
} from './types.ts';
import { checkKey, checkTtl, checkValue, checkWindow } from './limits.ts';

type Entry =
  | { type: 'string'; value: string; ends: number }
  | { type: 'hash'; fields: Map<string, string>; ends: number }
  | { type: 'list'; items: number[]; ends: number };

interface Delivery {
  listeners: { message(text: string): void }[];
  text: string;
}

const SWEEP_MS = 10_000;

export class MemoryRoom {
  readonly #entries = new Map<string, Entry>();
  readonly #channels = new Map<string, Set<{ message(text: string): void }>>();
  readonly #queue: Delivery[] = [];
  readonly #clocks: Clocks;
  #draining = false;
  #sweep: NodeJS.Timeout | null;

  constructor(clocks: Clocks = SYSTEM_CLOCKS) {
    this.#clocks = clocks;
    this.#sweep = setInterval(() => this.#sweepEnded(), SWEEP_MS);
    this.#sweep.unref();
  }

  get clocks(): Clocks {
    return this.#clocks;
  }

  close(): void {
    if (this.#sweep) clearInterval(this.#sweep);
    this.#sweep = null;
  }

  /** How many things it keeps (for the tests). */
  get size(): number {
    this.#sweepEnded();
    return this.#entries.size;
  }

  entry(key: string): Entry | null {
    const entry = this.#entries.get(key);
    if (!entry) return null;
    if (entry.ends <= this.#clocks.mono()) {
      this.#entries.delete(key);
      return null;
    }
    return entry;
  }

  put(key: string, entry: Entry): void {
    this.#entries.set(key, entry);
  }

  remove(key: string): boolean {
    const there = this.entry(key) !== null;
    this.#entries.delete(key);
    return there;
  }

  publish(channel: string, text: string): void {
    const listeners = [...(this.#channels.get(channel) ?? [])];
    if (listeners.length === 0) return;
    this.#queue.push({ listeners, text });
    if (this.#draining) return;
    this.#draining = true;
    setImmediate(() => this.#drain());
  }

  listen(channel: string, listener: { message(text: string): void }): () => void {
    let set = this.#channels.get(channel);
    if (!set) {
      set = new Set();
      this.#channels.set(channel, set);
    }
    set.add(listener);
    return () => {
      const current = this.#channels.get(channel);
      if (!current?.delete(listener)) return;
      if (current.size === 0) this.#channels.delete(channel);
    };
  }

  #drain(): void {
    this.#draining = false;
    for (let delivery = this.#queue.shift(); delivery; delivery = this.#queue.shift()) {
      for (const listener of delivery.listeners) {
        try {
          listener.message(delivery.text);
        } catch {
          // A listener's own fault is its own; the others still hear it.
        }
      }
    }
  }

  #sweepEnded(): void {
    const now = this.#clocks.mono();
    for (const [key, entry] of this.#entries) if (entry.ends <= now) this.#entries.delete(key);
  }
}

class MemoryPassOn implements PassOn {
  readonly #room: MemoryRoom;
  readonly #prefix: string;
  constructor(room: MemoryRoom, prefix: string) {
    this.#room = room;
    this.#prefix = prefix;
  }

  async publish(channel: string, message: string): Promise<void> {
    checkKey(channel);
    checkValue(message);
    this.#room.publish(`${this.#prefix}pass:${channel}`, message);
  }

  subscribe(channel: string, listener: PassOnListener): Subscription {
    checkKey(channel);
    const stop = this.#room.listen(`${this.#prefix}pass:${channel}`, listener);
    return { ready: Promise.resolve(), close: stop };
  }
}

class MemoryKept implements Kept {
  readonly #room: MemoryRoom;
  readonly #prefix: string;
  constructor(room: MemoryRoom, prefix: string) {
    this.#room = room;
    this.#prefix = prefix;
  }

  #key(key: string): string {
    checkKey(key);
    return `${this.#prefix}keep:${key}`;
  }

  #ends(ttlMs: number): number {
    return this.#room.clocks.mono() + checkTtl(ttlMs);
  }

  #string(key: string): { type: 'string'; value: string; ends: number } | null {
    const entry = this.#room.entry(key);
    if (!entry) return null;
    if (entry.type !== 'string') throw new Error('WRONGTYPE');
    return entry;
  }

  async set(key: string, value: string, ttlMs: number): Promise<void> {
    this.#room.put(this.#key(key), { type: 'string', value: checkValue(value), ends: this.#ends(ttlMs) });
  }

  async add(key: string, value: string, ttlMs: number): Promise<boolean> {
    const full = this.#key(key);
    checkValue(value);
    const ends = this.#ends(ttlMs);
    if (this.#room.entry(full)) return false;
    this.#room.put(full, { type: 'string', value, ends });
    return true;
  }

  async get(key: string): Promise<string | null> {
    return this.#string(this.#key(key))?.value ?? null;
  }

  async take(key: string): Promise<string | null> {
    const full = this.#key(key);
    const entry = this.#string(full);
    if (!entry) return null;
    this.#room.remove(full);
    return entry.value;
  }

  async delete(key: string): Promise<boolean> {
    return this.#room.remove(this.#key(key));
  }

  async touch(key: string, ttlMs: number): Promise<boolean> {
    const ends = this.#ends(ttlMs);
    const entry = this.#room.entry(this.#key(key));
    if (!entry) return false;
    entry.ends = ends;
    return true;
  }

  async left(key: string): Promise<number | null> {
    const entry = this.#room.entry(this.#key(key));
    return entry ? Math.max(0, Math.round(entry.ends - this.#room.clocks.mono())) : null;
  }

  async increment(key: string, by: number, ttlMs: number): Promise<{ count: number; leftMs: number }> {
    const full = this.#key(key);
    if (!Number.isSafeInteger(by)) throw new RangeError('a step is a whole number');
    const ends = this.#ends(ttlMs);
    const entry = this.#string(full);
    const before = entry ? Number(entry.value) : 0;
    if (!Number.isSafeInteger(before)) throw new Error('ERR value is not an integer');
    const count = before + by;
    if (count <= 0) {
      this.#room.remove(full);
      return { count, leftMs: 0 };
    }
    if (entry) entry.value = String(count);
    else this.#room.put(full, { type: 'string', value: String(count), ends });
    const now = this.#room.clocks.mono();
    return { count, leftMs: Math.max(0, Math.round((entry?.ends ?? ends) - now)) };
  }

  async times(key: string, window: Window, op: 'take' | 'add' | 'look'): Promise<WindowCount> {
    const full = this.#key(key);
    checkWindow(window);
    const now = Math.floor(this.#room.clocks.wall());
    const entry = this.#room.entry(full);
    if (entry && entry.type !== 'list') throw new Error('WRONGTYPE');
    const items = (entry?.items ?? []).filter((t) => t > now - window.windowMs);
    let added = false;
    if (op === 'add' || (op === 'take' && items.length < window.limit)) {
      items.push(now);
      while (items.length > window.limit) items.shift();
      added = true;
    }
    const ends = added ? this.#room.clocks.mono() + window.windowMs : (entry?.ends ?? 0);
    if (items.length === 0) this.#room.remove(full);
    else this.#room.put(full, { type: 'list', items, ends });
    const oldest = items[0];
    const retryAfterMs = items.length >= window.limit && oldest !== undefined ? Math.max(0, oldest + window.windowMs - now) : 0;
    return { added, count: items.length, retryAfterMs };
  }

  async hashSet(key: string, fields: Record<string, string>, ttlMs: number): Promise<void> {
    const full = this.#key(key);
    const ends = this.#ends(ttlMs);
    const names = Object.keys(fields);
    if (names.length === 0 || names.length > 1000) throw new RangeError('a hash is set 1 to 1000 fields at a time');
    for (const name of names) checkValue(fields[name]!);
    const entry = this.#room.entry(full);
    if (entry && entry.type !== 'hash') throw new Error('WRONGTYPE');
    const map = entry?.fields ?? new Map<string, string>();
    for (const name of names) map.set(name, fields[name]!);
    this.#room.put(full, { type: 'hash', fields: map, ends });
  }

  #hash(full: string): Map<string, string> | null {
    const entry = this.#room.entry(full);
    if (!entry) return null;
    if (entry.type !== 'hash') throw new Error('WRONGTYPE');
    return entry.fields;
  }

  async hashGet(key: string, field: string): Promise<string | null> {
    return this.#hash(this.#key(key))?.get(field) ?? null;
  }

  async hashAll(key: string): Promise<Record<string, string>> {
    const out: Record<string, string> = Object.create(null);
    for (const [name, value] of this.#hash(this.#key(key)) ?? []) out[name] = value;
    return out;
  }

  async hashDelete(key: string, field: string): Promise<boolean> {
    const full = this.#key(key);
    const map = this.#hash(full);
    if (!map?.delete(field)) return false;
    if (map.size === 0) this.#room.remove(full);
    return true;
  }
}

class MemoryLocks implements LockBackend {
  readonly #room: MemoryRoom;
  readonly #prefix: string;
  constructor(room: MemoryRoom, prefix: string) {
    this.#room = room;
    this.#prefix = prefix;
  }

  async acquire(name: string, owner: string, ttlMs: number): Promise<number | null> {
    const lock = `${this.#prefix}duty:${name}`;
    if (this.#room.entry(lock)) return null;
    const fence = `${this.#prefix}fence:${name}`;
    const last = Number((this.#room.entry(fence) as { value?: string } | null)?.value ?? 0);
    const token = Math.max(last + 1, Math.floor(this.#room.clocks.wall()) * 1000);
    const now = this.#room.clocks.mono();
    this.#room.put(fence, { type: 'string', value: String(token), ends: now + FENCE_TTL_MS });
    this.#room.put(lock, { type: 'string', value: lockValue(owner, token), ends: now + ttlMs });
    return token;
  }

  async renew(name: string, owner: string, token: number, ttlMs: number): Promise<boolean> {
    const lock = this.#room.entry(`${this.#prefix}duty:${name}`);
    if (!lock || lock.type !== 'string' || lock.value !== lockValue(owner, token)) return false;
    const now = this.#room.clocks.mono();
    lock.ends = now + ttlMs;
    const fence = this.#room.entry(`${this.#prefix}fence:${name}`);
    if (fence) fence.ends = now + FENCE_TTL_MS;
    return true;
  }

  async release(name: string, owner: string, token: number): Promise<boolean> {
    const key = `${this.#prefix}duty:${name}`;
    const lock = this.#room.entry(key);
    if (!lock || lock.type !== 'string' || lock.value !== lockValue(owner, token)) return false;
    this.#room.remove(key);
    this.#room.publish(`${this.#prefix}released:${name}`, owner);
    return true;
  }

  async holder(name: string): Promise<DutyHolder | null> {
    const lock = this.#room.entry(`${this.#prefix}duty:${name}`);
    if (!lock || lock.type !== 'string') return null;
    return parseHolder(lock.value, Math.max(0, Math.round(lock.ends - this.#room.clocks.mono())));
  }

  onReleased(name: string, listener: () => void): () => void {
    return this.#room.listen(`${this.#prefix}released:${name}`, { message: () => listener() });
  }
}

/** A fence's end: renewed with its lock; a week after its last holder (every key has an end). */
export const FENCE_TTL_MS = 7 * 24 * 3600 * 1000;

export function parseHolder(value: string, leftMs: number): DutyHolder | null {
  const space = value.lastIndexOf(' ');
  const token = Number(value.slice(space + 1));
  if (space < 1 || !Number.isSafeInteger(token)) return null;
  return { owner: value.slice(0, space), token, leftMs };
}

class MemoryDuties implements Duties {
  readonly #locks: MemoryLocks;
  readonly #owner: string;
  readonly #clocks: Clocks;
  readonly #log: (line: string) => void;
  readonly #duties = new Set<DutyRunner>();
  constructor(locks: MemoryLocks, owner: string, clocks: Clocks, log: (line: string) => void) {
    this.#locks = locks;
    this.#owner = owner;
    this.#clocks = clocks;
    this.#log = log;
  }

  hold(name: string, events: DutyEvents, options?: DutyOptions): Duty {
    checkKey(name);
    const duty = new DutyRunner(this.#locks, name, this.#owner, events, options, this.#clocks, this.#log);
    this.#duties.add(duty);
    duty.start();
    const duties = this.#duties;
    return {
      name,
      get lease() {
        return duty.lease;
      },
      async stop() {
        duties.delete(duty);
        await duty.stop();
      },
    };
  }

  holder(name: string): Promise<DutyHolder | null> {
    return this.#locks.holder(name);
  }

  async stopAll(): Promise<void> {
    const all = [...this.#duties];
    this.#duties.clear();
    await Promise.all(all.map((duty) => duty.stop()));
  }
}

class MemoryDrops implements DropNotices {
  readonly #room: MemoryRoom;
  readonly #prefix: string;
  readonly #processId: string;
  constructor(room: MemoryRoom, prefix: string, processId: string) {
    this.#room = room;
    this.#prefix = prefix;
    this.#processId = processId;
  }

  async tell(kind: string, id: string): Promise<void> {
    checkKey(kind);
    checkValue(id);
    this.#room.publish(`${this.#prefix}drop:${kind}`, JSON.stringify({ from: this.#processId, id }));
  }

  listen(kind: string, listener: DropListener): Subscription {
    checkKey(kind);
    const own = this.#processId;
    const stop = this.#room.listen(`${this.#prefix}drop:${kind}`, {
      message(text: string) {
        const notice = parseNotice(text);
        if (notice && notice.from !== own) listener.drop(notice.id);
      },
    });
    return { ready: Promise.resolve(), close: stop };
  }
}

export function parseNotice(text: string): { from: string; id: string } | null {
  try {
    const value = JSON.parse(text) as { from?: unknown; id?: unknown };
    return typeof value.from === 'string' && typeof value.id === 'string' ? { from: value.from, id: value.id } : null;
  } catch {
    return null;
  }
}

export function newProcessId(): string {
  return randomBytes(6).toString('hex');
}

interface MemoryOptions {
  room?: MemoryRoom;
  /** In front of every key and channel, as on the server: `hub:`. */
  prefix?: string;
  processId?: string;
  log?: (line: string) => void;
}

export class MemorySharedState implements SharedState {
  readonly mode = 'memory' as const;
  readonly processId: string;
  readonly passOn: PassOn;
  readonly kept: Kept;
  readonly duties: Duties;
  readonly drops: DropNotices;
  readonly #room: MemoryRoom;
  readonly #ownRoom: boolean;
  readonly #since = Date.now();

  constructor(options: MemoryOptions = {}) {
    this.#ownRoom = !options.room;
    this.#room = options.room ?? new MemoryRoom();
    const prefix = options.prefix ?? 'hub:';
    this.processId = options.processId ?? newProcessId();
    this.passOn = new MemoryPassOn(this.#room, prefix);
    this.kept = new MemoryKept(this.#room, prefix);
    this.duties = new MemoryDuties(new MemoryLocks(this.#room, prefix), this.processId, this.#room.clocks, options.log ?? (() => {}));
    this.drops = new MemoryDrops(this.#room, prefix, this.processId);
  }

  health(): SharedHealth {
    return { ok: true, mode: 'memory', state: 'memory', since: this.#since, reason: null };
  }

  onHealth(): () => void {
    return () => {};
  }

  async close(): Promise<void> {
    await (this.duties as MemoryDuties).stopAll();
    if (this.#ownRoom) this.#room.close();
  }
}
