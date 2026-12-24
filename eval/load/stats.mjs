// What the stand-ins saw, per kind of request: every answer's time and how it ended, collected for
// one stage at a time; and the numbers of a list (median, 95th, 99th of 100, longest).

import { HubError } from '../lib/hub.mjs';

/** The value below which `p` per cent of the sorted numbers lie (nearest rank). */
export function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[rank];
}

const round = (n) => (n === null ? null : Math.round(n * 10) / 10);

/** Median, 95th, 99th and longest of a list of milliseconds. */
export function spread(numbers) {
  const sorted = [...numbers].sort((a, b) => a - b);
  return { median: round(percentile(sorted, 50)), p95: round(percentile(sorted, 95)), p99: round(percentile(sorted, 99)), max: round(sorted.at(-1) ?? null) };
}

/**
 * What a histogram of the hub's (its buckets as an answer for Prometheus has them) counted from `before` to
 * `after`, over all its labels: how many, and within how many milliseconds half and 99 of 100 were. The hub counts
 * in steps, so each is the step's end, and Infinity beyond the last. Null for a hub that has no such number.
 */
export function timesBetween(before, after, name) {
  const steps = new Map();
  for (const [key, value] of Object.entries(after)) {
    const step = key.startsWith(`${name}_bucket{`) && /le="([^"]+)"/.exec(key)?.[1];
    if (!step) continue;
    const upTo = step === '+Inf' ? Infinity : Number(step);
    steps.set(upTo, (steps.get(upTo) ?? 0) + value - (before[key] ?? 0));
  }
  const count = steps.get(Infinity);
  if (!count) return null;
  const sorted = [...steps].sort((a, b) => a[0] - b[0]);
  const within = (share) => sorted.find(([, n]) => n >= share * count)[0];
  return { count, median: within(0.5), p99: within(0.99) };
}

/** How a request ended that did not end well: `<status> <code>`, status 0 for no answer at all. */
export function failureOf(error) {
  if (error instanceof HubError) return `${error.status} ${error.code}`;
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return '0 timeout';
  return `0 ${error?.cause?.code ?? 'network'}`;
}

export class Recorder {
  constructor() {
    this.kinds = new Map();
    /** Called with every answer as it is recorded: (kind, ms, failure, at), `at` the time it ended (performance.now()). */
    this.onRecord = null;
  }

  /** Forgets what was recorded, for the next stage. */
  reset() {
    this.kinds = new Map();
  }

  #kind(kind) {
    let entry = this.kinds.get(kind);
    if (!entry) {
      entry = { times: [], count: 0, failures: new Map() };
      this.kinds.set(kind, entry);
    }
    return entry;
  }

  /** One answer: its time, and null when it went well or its failure (`503 busy`). */
  record(kind, ms, failure = null) {
    const entry = this.#kind(kind);
    entry.count += 1;
    if (failure) entry.failures.set(failure, (entry.failures.get(failure) ?? 0) + 1);
    else entry.times.push(ms);
    this.onRecord?.(kind, ms, failure, performance.now());
  }

  /** Runs `fn`, records its time and how it ended; resolves with its value, or undefined after a failure. */
  async time(kind, fn) {
    const started = performance.now();
    try {
      const value = await fn();
      this.record(kind, performance.now() - started);
      return value;
    } catch (error) {
      this.record(kind, performance.now() - started, failureOf(error));
      return undefined;
    }
  }

  /** The requests and failures of every kind; the times of the answers that went well. */
  summary() {
    const out = {};
    for (const [kind, entry] of [...this.kinds].sort((a, b) => a[0].localeCompare(b[0]))) {
      const failures = Object.fromEntries([...entry.failures].sort((a, b) => b[1] - a[1]));
      out[kind] = { count: entry.count, failed: entry.count - entry.times.length, ...spread(entry.times), failures };
    }
    return out;
  }

  /**
   * All requests and the failed ones, over every kind; of the failed, those the hub refused because
   * it or a limit was full (429, and 503 `busy`), which a client is to send again later.
   */
  totals() {
    let count = 0;
    let failed = 0;
    let refused = 0;
    for (const entry of this.kinds.values()) {
      count += entry.count;
      failed += entry.count - entry.times.length;
      for (const [failure, n] of entry.failures) if (/^429 |^503 busy$/.test(failure)) refused += n;
    }
    return { count, failed, refused };
  }
}
