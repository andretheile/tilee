// Small timing helpers. They use the global timers, so tests can drive them with fake time.

/** Calls `fn` once, `delayMs` after the last `poke()`. */
export class Debouncer {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly delayMs: number;
  private readonly fn: () => void;

  constructor(delayMs: number, fn: () => void) {
    this.delayMs = delayMs;
    this.fn = fn;
  }

  poke(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.fn();
    }, this.delayMs);
  }

  get pending(): boolean {
    return this.timer !== undefined;
  }

  cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}

/**
 * Runs an async task one at a time. A request while it runs makes it run once more afterwards, so
 * the last request is always served by a run that started after it.
 */
export class Coalescer {
  private running: Promise<void> | null = null;
  private again = false;
  private readonly task: () => Promise<void>;

  constructor(task: () => Promise<void>) {
    this.task = task;
  }

  request(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.task();
        } while (this.again);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }
}

/** The longest a Retry-After is followed. The hub's own are a minute at most; a proxy in front of it may name an hour, and would keep a workspace away long after the hub is back. */
const MOST_ASKED_MS = 60_000;

/**
 * How long to wait before the next try. `attempt` counts the failures before this one, from 0, and
 * `failure` is what the last try threw.
 *
 * The wait doubles from `minMs` to `maxMs` and is drawn from the second half of that: when the hub
 * restarts, every workspace loses it in the same instant, and with waits of exactly 1, 2, 4 and 8
 * seconds they would all be back in the same instant too, each with its uploads. When the hub said
 * how long to wait (HubError, retryAfterMs), no try comes sooner, and those that were told the same are
 * spread over half as long again.
 */
export function retryDelay(attempt: number, minMs: number, maxMs: number, failure?: unknown, random: () => number = Math.random): number {
  const backoff = Math.min(maxMs, minMs * 2 ** Math.min(attempt, 30));
  const asked = Math.min(MOST_ASKED_MS, (failure as { retryAfterMs?: number } | null | undefined)?.retryAfterMs ?? 0);
  return Math.round(Math.max(backoff / 2, asked) + (random() * Math.max(backoff, asked)) / 2);
}

/** Resolves after `ms`, or early when the signal aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}
