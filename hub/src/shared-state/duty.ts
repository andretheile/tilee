// One holder of a duty, what must happen once and in one process only: the same state machine for
// both implementations, over a lock that has an end (`LockBackend`: in memory, or on the server).
//
// - A process that does not hold the duty tries to take its lock every second (and at once when the
//   holder gives it up). The lock ends 10 seconds after it was last renewed; its holder renews it
//   every third of that. A holder that is ended without giving it up is so replaced within about
//   11 seconds (another must take a duty within 15).
// - The holder's own view of its lease ends earlier than the server's lock: at the moment it sent
//   the last renewal that was answered, plus the lock's time, less a tenth of it (at least 200 ms,
//   at most a quarter).
//   It is measured on two clocks, the monotonic one and the wall clock, and `held()` is false as
//   soon as either has passed it, without waiting for a timer: so a process that was paused, or
//   whose loop was held, longer than its lease sees at once when it wakes that the lease is gone, and
//   it never believes it holds the lease while another process may.
// - A lost lease is told to the caller at once (`lost`, and its `signal` is aborted), whether its
//   end passed, a renewal found the lock gone, or the duty was stopped. Every lease has a token that
//   is greater than every earlier holder's (`Lease.token`), for work that must refuse a stale holder.

import { LeaseLost, type Duty, type DutyEvents, type DutyHolder, type DutyOptions, type Lease, type LostReason } from './types.ts';

export interface LockBackend {
  /** Takes the lock when nobody holds it: the new token, or null when it is held. */
  acquire(name: string, owner: string, ttlMs: number): Promise<number | null>;
  /** A new end for the holder's lock: false when it is not the holder's any more. */
  renew(name: string, owner: string, token: number, ttlMs: number): Promise<boolean>;
  /** Gives the lock up, if it is still the holder's, and tells the others at once. */
  release(name: string, owner: string, token: number): Promise<boolean>;
  holder(name: string): Promise<DutyHolder | null>;
  /** Called when a holder gave the lock up: the others try at once. Returns how to stop listening. */
  onReleased(name: string, listener: () => void): () => void;
}

export interface Clocks {
  /** Monotonic ms (`performance.now`). */
  mono(): number;
  /** Wall-clock ms (`Date.now`). */
  wall(): number;
}

export const SYSTEM_CLOCKS: Clocks = { mono: () => performance.now(), wall: () => Date.now() };

const DUTY_TTL_MS = 10_000;
const DUTY_TRY_EVERY_MS = 1000;
/** The value a lock holds: its holder and its token, so that a renewal or release is the holder's own. */
export const lockValue = (owner: string, token: number): string => `${owner} ${token}`;

class HeldLease implements Lease {
  readonly name: string;
  readonly owner: string;
  readonly token: number;
  readonly #clocks: Clocks;
  readonly #controller = new AbortController();
  readonly #expired: () => void;
  #monoEnd: number;
  #wallEnd: number;
  #lost: LostReason | null = null;

  constructor(name: string, owner: string, token: number, ends: { mono: number; wall: number }, clocks: Clocks, expired: () => void) {
    this.name = name;
    this.owner = owner;
    this.token = token;
    this.#monoEnd = ends.mono;
    this.#wallEnd = ends.wall;
    this.#clocks = clocks;
    this.#expired = expired;
  }

  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  get monoEnd(): number {
    return this.#monoEnd;
  }

  held(): boolean {
    if (this.#lost) return false;
    if (this.#clocks.mono() < this.#monoEnd && this.#clocks.wall() < this.#wallEnd) return true;
    // Past its end: lost, told to the duty once the caller's step is over.
    queueMicrotask(this.#expired);
    return false;
  }

  check(): number {
    if (!this.held()) throw new LeaseLost(this.name, this.#lost ?? 'expired');
    return this.token;
  }

  extend(ends: { mono: number; wall: number }): void {
    if (this.#lost) return;
    this.#monoEnd = Math.max(this.#monoEnd, ends.mono);
    this.#wallEnd = Math.max(this.#wallEnd, ends.wall);
  }

  lose(reason: LostReason): void {
    if (this.#lost) return;
    this.#lost = reason;
    this.#controller.abort(new LeaseLost(this.name, reason));
  }
}

export class DutyRunner implements Duty {
  readonly name: string;
  readonly #backend: LockBackend;
  readonly #owner: string;
  readonly #events: DutyEvents;
  readonly #clocks: Clocks;
  readonly #log: (line: string) => void;
  readonly #ttlMs: number;
  readonly #tryEveryMs: number;
  readonly #renewEveryMs: number;
  readonly #marginMs: number;
  #lease: HeldLease | null = null;
  #timer: NodeJS.Timeout | null = null;
  #deadline: NodeJS.Timeout | null = null;
  #stopped = false;
  #trying = false;
  #released: (() => void) | null = null;

  constructor(backend: LockBackend, name: string, owner: string, events: DutyEvents, options: DutyOptions = {}, clocks: Clocks = SYSTEM_CLOCKS, log: (line: string) => void = () => {}) {
    const ttlMs = options.ttlMs ?? DUTY_TTL_MS;
    if (!Number.isInteger(ttlMs) || ttlMs < 300 || ttlMs > 600_000) throw new RangeError('a duty lasts 300 ms to 10 minutes between renewals');
    this.name = name;
    this.#backend = backend;
    this.#owner = owner;
    this.#events = events;
    this.#clocks = clocks;
    this.#log = log;
    this.#ttlMs = ttlMs;
    this.#tryEveryMs = options.tryEveryMs ?? DUTY_TRY_EVERY_MS;
    this.#renewEveryMs = Math.floor(ttlMs / 3);
    // A tenth, at least 200 ms, but never more than a quarter (a short lease in the tests).
    this.#marginMs = Math.min(Math.max(200, Math.floor(ttlMs / 10)), Math.floor(ttlMs / 4));
  }

  get lease(): Lease | null {
    return this.#lease && this.#lease.held() ? this.#lease : null;
  }

  start(): void {
    this.#released = this.#backend.onReleased(this.name, () => {
      if (this.#stopped || this.#lease) return;
      this.#schedule(() => void this.#try(), 0);
    });
    void this.#try();
  }

  async stop(): Promise<void> {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#clear();
    this.#released?.();
    this.#released = null;
    const lease = this.#lease;
    if (!lease) return;
    this.#lose(lease, 'stopped');
    try {
      await this.#backend.release(this.name, this.#owner, lease.token);
    } catch {
      // The server is away: the lock ends by itself.
    }
  }

  #ends(sentMono: number, sentWall: number): { mono: number; wall: number } {
    const span = this.#ttlMs - this.#marginMs;
    return { mono: sentMono + span, wall: sentWall + span };
  }

  async #try(): Promise<void> {
    if (this.#stopped || this.#lease || this.#trying) return;
    this.#trying = true;
    const sentMono = this.#clocks.mono();
    const sentWall = this.#clocks.wall();
    let token: number | null = null;
    try {
      token = await this.#backend.acquire(this.name, this.#owner, this.#ttlMs);
    } catch {
      token = null;
    } finally {
      this.#trying = false;
    }
    if (this.#stopped) {
      if (token !== null) await this.#backend.release(this.name, this.#owner, token).catch(() => false);
      return;
    }
    if (token === null) {
      this.#schedule(() => void this.#try(), this.#tryEveryMs);
      return;
    }
    const lease: HeldLease = new HeldLease(this.name, this.#owner, token, this.#ends(sentMono, sentWall), this.#clocks, () => this.#expiredNow(lease));
    if (!lease.held()) {
      // The answer came after the lease's own end (the process slept meanwhile): never acquired.
      await this.#backend.release(this.name, this.#owner, token).catch(() => false);
      if (!this.#stopped) this.#schedule(() => void this.#try(), this.#tryEveryMs);
      return;
    }
    this.#lease = lease;
    this.#arm(lease);
    this.#schedule(() => void this.#renew(lease), this.#renewEveryMs);
    this.#log(`duty.acquired ${this.name} token=${token}`);
    try {
      this.#events.acquired(lease);
    } catch (error) {
      this.#log(`duty.handler-failed ${this.name} ${(error as Error).name}`);
    }
  }

  async #renew(lease: HeldLease): Promise<void> {
    if (this.#lease !== lease || this.#stopped) return;
    if (!lease.held()) return;
    const sentMono = this.#clocks.mono();
    const sentWall = this.#clocks.wall();
    let result: boolean | 'away';
    try {
      result = await this.#backend.renew(this.name, this.#owner, lease.token, this.#ttlMs);
    } catch {
      result = 'away';
    }
    if (this.#lease !== lease) {
      // Lost meanwhile by its end, or stopped: a lock the server still has for it goes at once.
      if (result === true) await this.#backend.release(this.name, this.#owner, lease.token).catch(() => false);
      return;
    }
    if (result === true) {
      lease.extend(this.#ends(sentMono, sentWall));
      this.#arm(lease);
      this.#schedule(() => void this.#renew(lease), this.#renewEveryMs);
    } else if (result === false) {
      this.#lose(lease, 'gone');
    } else {
      // The server is away: tried again soon; its end decides.
      this.#schedule(() => void this.#renew(lease), Math.min(500, this.#renewEveryMs));
    }
  }

  /** The timer at the lease's end on the monotonic clock (`held()` also looks at the wall clock). */
  #arm(lease: HeldLease): void {
    if (this.#deadline) clearTimeout(this.#deadline);
    this.#deadline = setTimeout(() => {
      this.#deadline = null;
      if (this.#lease !== lease) return;
      if (lease.held()) this.#arm(lease);
      else this.#expiredNow(lease);
    }, Math.max(1, Math.ceil(lease.monoEnd - this.#clocks.mono())));
  }

  #expiredNow(lease: HeldLease): void {
    if (this.#lease !== lease) return;
    this.#lose(lease, 'expired');
    // Its lock ends on the server within the margin anyway; given up at once if it is still there.
    void this.#backend.release(this.name, this.#owner, lease.token).catch(() => false);
  }

  #lose(lease: HeldLease, reason: LostReason): void {
    if (this.#lease !== lease) return;
    this.#lease = null;
    this.#clear();
    lease.lose(reason);
    this.#log(`duty.lost ${this.name} token=${lease.token} reason=${reason}`);
    try {
      this.#events.lost(lease, reason);
    } catch (error) {
      this.#log(`duty.handler-failed ${this.name} ${(error as Error).name}`);
    }
    if (!this.#stopped) this.#schedule(() => void this.#try(), this.#tryEveryMs);
  }

  #schedule(step: () => void, ms: number): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      step();
    }, ms);
  }

  #clear(): void {
    if (this.#timer) clearTimeout(this.#timer);
    if (this.#deadline) clearTimeout(this.#deadline);
    this.#timer = null;
    this.#deadline = null;
  }
}
