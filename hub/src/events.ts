// Live updates, per user. The SSE endpoint subscribes; the watcher and the data API publish. The
// public pages have a bus of their own, keyed by link.
//
// An event is handed to the listeners when it is published. But handing a run's 1,000 events to 12
// streams of one account took the main loop about 130 ms, so what is
// published inside sliced() is handed on in slices: at most SLICE_MS, and to at most TURN_HANDED
// listeners in all, in one turn of the main loop; the rest waits, and later turns hand it on, a
// key's events in the order they were published, the keys in turn. While a key's events wait, what
// else is published for it waits behind them. A listener that takes many events at once (an event
// stream, sse.ts) gets those of a turn together. Each event goes to the listeners that were
// subscribed when it was published, and to none that unsubscribed meanwhile, as if it had been
// handed on at once.

import { performance } from 'node:perf_hooks';
import type { HubEvent } from './shared/types.ts';

/** How long one turn of the main loop hands events of sliced() on before the rest waits for a later turn. */
const SLICE_MS = 5;
/**
 * How many events one turn hands on at most, counted once for every listener that gets them: what
 * the turn's later work grows with, which the slice's own time does not see (each stream then writes
 * what it got to its connection, and the page reads it).
 */
export const TURN_HANDED = 1024;
/** At most this many events of one key at a time, before the next key's turn. */
const RUN_EVENTS = 64;

type Listener<E> = (event: E) => void;

interface Entry<E> {
  /** Ends the connection behind the listener, or null for one in the hub's own process. */
  end: (() => void) | null;
  /** Takes several events at once, in order; without it each is given on its own. */
  many: ((events: E[]) => void) | null;
}

interface Item<E> {
  event: E;
  /** Those subscribed when it was published (the same array for events published between two changes). */
  listeners: Listener<E>[];
}

interface EventBusOptions {
  /** False: every event is handed on at once, without giving the loop back between slices (tests measure the difference). */
  slices?: boolean;
}

export class EventBus<E = HubEvent> {
  /** Per user: each listener, how to end its connection, and how it takes several events. */
  readonly #listeners = new Map<string, Map<Listener<E>, Entry<E>>>();
  /** Per user, the listeners as an array, made anew after each change. */
  readonly #snapshots = new Map<string, Listener<E>[]>();
  /** Per user, the events still to be handed on, while there are any; those before `next` are. */
  readonly #waiting = new Map<string, { items: (Item<E> | undefined)[]; next: number }>();
  /** Per user, who waits until that user's events are handed on (settled()). */
  readonly #settling = new Map<string, (() => void)[]>();
  readonly #slices: boolean;
  /** Inside sliced() or a later turn's slice: when the slice began, and how many it handed on. */
  #sliceStart: number | null = null;
  #handed = 0;
  /** The keys whose events sliced() hands on now. */
  readonly #slicing = new Set<string>();
  /** The next turn, which hands on what waits. */
  #nextTurn: NodeJS.Immediate | null = null;
  /** Who in the hub's own process hears every event as it is published, for any key, open streams or not. */
  readonly #watchers: ((user: string, event: E) => void)[] = [];

  constructor(options: EventBusOptions = {}) {
    this.#slices = options.slices !== false;
  }

  /**
   * `end` closes the connection behind the listener (an open event stream); disconnect() calls it.
   * `many`, when given, takes several events at once. Returns the unsubscribe function.
   */
  subscribe(user: string, listener: Listener<E>, end: (() => void) | null = null, many: ((events: E[]) => void) | null = null): () => void {
    let map = this.#listeners.get(user);
    if (!map) {
      map = new Map();
      this.#listeners.set(user, map);
    }
    map.set(listener, { end, many });
    this.#snapshots.delete(user);
    return () => {
      const current = this.#listeners.get(user);
      if (!current) return;
      current.delete(listener);
      this.#snapshots.delete(user);
      if (current.size === 0) this.#listeners.delete(user);
    };
  }

  /**
   * Hears every event as it is published, for every key, whether anyone has it open or not: for the
   * hub's own parts that act on an event (devices' notifications, device-waits.ts). It must be quick
   * and must not throw. Returns the way to stop.
   */
  watch(watcher: (user: string, event: E) => void): () => void {
    this.#watchers.push(watcher);
    return () => {
      const at = this.#watchers.indexOf(watcher);
      if (at >= 0) this.#watchers.splice(at, 1);
    };
  }

  publish(user: string, event: E): void {
    for (const watcher of this.#watchers) watcher(user, event);
    const map = this.#listeners.get(user);
    if (!map) return;
    let listeners = this.#snapshots.get(user);
    if (!listeners) {
      listeners = [...map.keys()];
      this.#snapshots.set(user, listeners);
    }
    const item = { event, listeners };
    const waiting = this.#waiting.get(user);
    if (waiting) {
      // Behind what waits for this user.
      waiting.items.push(item);
      return;
    }
    if (this.#slicing.has(user) && this.#spent()) {
      // This slice has handed on enough: a later turn hands it on.
      this.#waiting.set(user, { items: [item], next: 0 });
      this.#later();
      return;
    }
    this.#hand(user, [item]);
  }

  /**
   * Runs `work`; what it publishes for `user` is handed on in slices:
   * as much as one turn may at once, the rest in later turns. settled() says when all of it is.
   */
  sliced<T>(user: string, work: () => T): T {
    if (!this.#slices || this.#slicing.has(user)) return work();
    this.#slicing.add(user);
    const outer = this.#sliceStart === null;
    if (outer) {
      this.#sliceStart = performance.now();
      this.#handed = 0;
    }
    try {
      return work();
    } finally {
      this.#slicing.delete(user);
      if (outer) this.#sliceStart = null;
    }
  }

  /** Resolves once every event published for `user` so far has been handed on. */
  settled(user: string): Promise<void> {
    if (!this.#waiting.has(user)) return Promise.resolve();
    return new Promise((resolve) => {
      const list = this.#settling.get(user);
      if (list) list.push(resolve);
      else this.#settling.set(user, [resolve]);
    });
  }

  /** Events that wait to be handed on, for all users. */
  get waiting(): number {
    let total = 0;
    for (const waiting of this.#waiting.values()) total += waiting.items.length - waiting.next;
    return total;
  }

  /**
   * Ends every open stream under a key: a page switched off, a public link revoked. The streams of
   * a session end with the session instead (session-streams.ts).
   * Returns how many were ended.
   */
  disconnect(user: string): number {
    const ends = [...(this.#listeners.get(user)?.values() ?? [])].map((entry) => entry.end).filter((end) => end !== null);
    for (const end of ends) end();
    return ends.length;
  }

  /** Users with at least one subscription. */
  users(): string[] {
    return [...this.#listeners.keys()];
  }

  /** Number of open subscriptions, for one user or for all. */
  count(user?: string): number {
    if (user !== undefined) return this.#listeners.get(user)?.size ?? 0;
    let total = 0;
    for (const map of this.#listeners.values()) total += map.size;
    return total;
  }

  /** A later turn of the main loop hands on what waits. */
  #later(): void {
    this.#nextTurn ??= setImmediate(() => {
      this.#nextTurn = null;
      this.#drain();
    });
  }

  /** Whether this slice has handed on enough. */
  #spent(): boolean {
    return this.#sliceStart !== null && (this.#handed >= TURN_HANDED || performance.now() - this.#sliceStart >= SLICE_MS);
  }

  /** Hands on what waits, a few events of each user in turn, until this turn's slice has handed on enough. */
  #drain(): void {
    if (this.#waiting.size === 0) return;
    this.#sliceStart = performance.now();
    this.#handed = 0;
    try {
      this.#drainSlice();
    } finally {
      this.#sliceStart = null;
    }
    if (this.#waiting.size > 0) this.#later();
  }

  #drainSlice(): void {
    while (this.#waiting.size > 0) {
      for (const [user, waiting] of this.#waiting) {
        const first = waiting.items[waiting.next]!;
        const room = Math.max(1, Math.min(RUN_EVENTS, Math.floor((TURN_HANDED - this.#handed) / Math.max(1, first.listeners.length))));
        const items: Item<E>[] = [];
        while (items.length < room && waiting.next < waiting.items.length) {
          items.push(waiting.items[waiting.next]!);
          waiting.items[waiting.next++] = undefined;
        }
        if (waiting.next === waiting.items.length) {
          this.#waiting.delete(user);
          for (const resolve of this.#settling.get(user)?.splice(0) ?? []) resolve();
          this.#settling.delete(user);
        }
        this.#hand(user, items);
        if (this.#spent()) return;
      }
    }
  }

  /**
   * Hands events of one user on, in their order, to the listeners each was published to that are
   * still subscribed; events published to the same listeners go to each of them at once.
   */
  #hand(user: string, items: Item<E>[]): void {
    for (let start = 0; start < items.length; ) {
      const listeners = items[start]!.listeners;
      let end = start + 1;
      while (end < items.length && items[end]!.listeners === listeners) end++;
      const events = items.slice(start, end).map((item) => item.event);
      start = end;
      this.#handed += events.length * listeners.length;
      for (const listener of listeners) {
        const entry = this.#listeners.get(user)?.get(listener);
        if (!entry) continue;
        if (entry.many && events.length > 1) {
          try {
            entry.many(events);
          } catch (error) {
            console.error('event listener failed:', error);
          }
          continue;
        }
        for (let i = 0; i < events.length && (i === 0 || this.#listeners.get(user)?.has(listener)); i++) {
          try {
            listener(events[i]!);
          } catch (error) {
            console.error('event listener failed:', error);
          }
        }
      }
    }
  }
}
