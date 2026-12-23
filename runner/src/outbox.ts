// Delivers things to the hub in order: sign-in steps one by one, run events in batches at most every
// 300 ms. A failure the hub may get over (unreachable, 5xx, 429) is
// retried with backoff; a refusal (other 4xx) drops that delivery, since sending it again cannot help.

import { HubError } from './hub.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import { retryDelay, sleep } from './timing.ts';

interface OutboxOptions<T> {
  send: (items: T[]) => Promise<unknown>;
  /** One delivery per item (false), or everything queued in one (true). */
  batch: boolean;
  /** Least time between the starts of two deliveries. */
  minIntervalMs?: number;
  /** Combines a batch before it is sent, such as adjacent pieces of text. */
  merge?: (items: T[]) => T[];
  retryMinMs?: number;
  retryMaxMs?: number;
  /** Gives up on one delivery after this long. */
  giveUpMs?: number;
  log: Logger;
  /** For log lines: what is being delivered, such as "run.events". */
  what: string;
  /** Extra fields for log lines (ids only). */
  fields?: Record<string, string>;
}

export class Outbox<T> {
  private readonly opts: OutboxOptions<T>;
  private readonly queue: T[] = [];
  private running: Promise<void> | null = null;
  private lastStart = 0;
  private readonly stopper = new AbortController();

  constructor(opts: OutboxOptions<T>) {
    this.opts = opts;
  }

  push(item: T): void {
    if (this.stopper.signal.aborted) return;
    this.queue.push(item);
    this.kick();
  }

  /** Resolves once everything pushed so far was delivered or given up. */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  /** Stops retrying; what is still queued is dropped. */
  stop(): void {
    this.stopper.abort();
  }

  private kick(): void {
    if (this.running) return;
    this.running = this.loop().finally(() => {
      this.running = null;
      if (this.queue.length && !this.stopper.signal.aborted) this.kick();
    });
  }

  private async loop(): Promise<void> {
    const { log, what, fields } = this.opts;
    const signal = this.stopper.signal;
    while (this.queue.length && !signal.aborted) {
      const wait = this.lastStart + (this.opts.minIntervalMs ?? 0) - Date.now();
      if (wait > 0) await sleep(wait, signal);
      const items = this.opts.batch ? this.queue.splice(0) : this.queue.splice(0, 1);
      if (items.length === 0) continue;
      const payload = this.opts.merge ? this.opts.merge(items) : items;
      const firstTry = Date.now();
      for (let attempt = 0; ; attempt++) {
        this.lastStart = Date.now();
        try {
          await this.opts.send(payload);
          break;
        } catch (error) {
          if (error instanceof HubError && !error.retryable) {
            log.warn(`${what}.rejected`, { ...fields, error: errorText(error) });
            break;
          }
          if (signal.aborted || Date.now() - firstTry > (this.opts.giveUpMs ?? 10 * 60_000)) {
            log.warn(`${what}.dropped`, { ...fields, error: errorText(error) });
            break;
          }
          const delay = retryDelay(attempt, this.opts.retryMinMs ?? 1000, this.opts.retryMaxMs ?? 30_000, error);
          log.warn(`${what}.retry`, { ...fields, error: errorText(error), retryInMs: delay });
          await sleep(delay, signal);
        }
      }
    }
  }
}
