// The tool calls of apps with access that wait for a run of the assistant to end (ask_assistant,
// get_assistant_reply in mcp-tools.ts), in memory only. A call waits at most the time it names, and
// ends earlier when the run ends (hub.ts calls `ended` from the chat's onRunEnded), when its request
// goes away (`signal`), or when the hub closes. At most 4 calls of one account wait at once, and 200
// in the whole hub; one more answers `full` at once, and its tool says the run is still going. What
// a wait settles to is only that it ended: the caller reads the run's report from the chat itself.

/** At most this many waits of one account at once. */
export const WAITS_PER_ACCOUNT = 4;
/** At most this many waits in the whole hub at once. */
export const WAITS_MAX = 200;

interface Wait {
  user: string;
  run: string;
  settle: (outcome: 'ended' | 'timeout') => void;
}

export class RunWaits {
  readonly #waits = new Set<Wait>();

  /**
   * Waits until the user's run `run` ends, at most `ms`: `ended` when it did, `timeout` when the
   * time ran out, the request went away or the hub closes, `full` when too many wait already. It does
   * not look whether the run has ended before: the caller does, after this resolves too.
   */
  wait(user: string, run: string, ms: number, signal?: AbortSignal): Promise<'ended' | 'timeout' | 'full'> {
    if (signal?.aborted) return Promise.resolve('timeout');
    if (this.#waits.size >= WAITS_MAX) return Promise.resolve('full');
    let mine = 0;
    for (const w of this.#waits) if (w.user === user) mine += 1;
    if (mine >= WAITS_PER_ACCOUNT) return Promise.resolve('full');
    return new Promise((resolve) => {
      const wait: Wait = {
        user,
        run,
        settle: (outcome) => {
          if (!this.#waits.delete(wait)) return;
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          resolve(outcome);
        },
      };
      const onAbort = () => wait.settle('timeout');
      const timer = setTimeout(() => wait.settle('timeout'), Math.max(0, ms));
      timer.unref();
      signal?.addEventListener('abort', onAbort, { once: true });
      this.#waits.add(wait);
    });
  }

  /** The user's run `run` ended: every call that waits for it goes on. */
  ended(user: string, run: string): void {
    for (const w of [...this.#waits]) if (w.user === user && w.run === run) w.settle('ended');
  }

  /** The hub closes: every wait ends as if its time had run out. */
  close(): void {
    for (const w of [...this.#waits]) w.settle('timeout');
  }
}
