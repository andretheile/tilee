// The hub's one hold on its shared state: what it opens at its start and
// closes at its end, and what its health check reads.
//
// Without REDIS_URL nothing of the server is loaded and no connection is started: the health check
// is always ok, and the state, when a part of the hub asks for it, is in memory (one process). With
// REDIS_URL the client is loaded at the start (`import()` of ./redis.ts, the only way it is ever
// loaded) and connects in the background: the hub starts whether or not the server can be reached,
// and its health check fails while it cannot. The hub uses its duties for what one process
// does at a time: Telegram's polling, the collector of snapshot files and the fetching of galleries
// (hub.ts).

import { MemorySharedState } from './memory.ts';
import type { RedisSettings } from './settings.ts';
import type { SharedHealth, SharedState } from './types.ts';

export class SharedLink {
  readonly #settings: RedisSettings | null;
  readonly #log: (line: string) => void;
  #state: SharedState | null = null;

  constructor(settings: RedisSettings | null, log: (line: string) => void) {
    this.#settings = settings;
    this.#log = log;
  }

  /** Whether REDIS_URL switched the server on. */
  get onServer(): boolean {
    return this.#settings !== null;
  }

  /** Loads the client and starts connecting, with REDIS_URL; nothing otherwise. Does not wait for the server. */
  async start(): Promise<void> {
    if (!this.#settings || this.#state) return;
    const { RedisSharedState } = await import('./redis.ts');
    this.#state = new RedisSharedState(this.#settings, { log: this.#log });
  }

  /**
   * The state: on the server after `start()` with REDIS_URL; in memory without it (made at the first
   * call). With REDIS_URL and before `start()` there is none: a hub never mixes the two.
   */
  state(): SharedState {
    if (this.#state) return this.#state;
    if (this.#settings) throw new Error('the shared state is on the server and the hub has not started');
    this.#state = new MemorySharedState({ log: this.#log });
    return this.#state;
  }

  /** What the health check reads: always ok without REDIS_URL; with it, ok while the server is ready. */
  health(): SharedHealth {
    if (this.#state) return this.#state.health();
    if (!this.#settings) return { ok: true, mode: 'memory', state: 'memory', since: 0, reason: null };
    return { ok: false, mode: 'redis', state: 'connecting', since: 0, reason: 'not-started' };
  }

  async close(): Promise<void> {
    const state = this.#state;
    this.#state = null;
    await state?.close();
  }
}
