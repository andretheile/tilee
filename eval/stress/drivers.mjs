// What the stress scenarios have the stand-in pages do beside the load benchmark's activity, and
// what they check afterwards:
//
// - ChatLoop: each page sends the assistant a message, waits for its run's end on its event
//   stream, pauses, and sends the next; every message the hub accepted (a 2xx answer with a run) is
//   kept with its run's id.
// - DataWriter: each page writes a data entry of its own, one write after the other, numbered; it
//   keeps per page the number last sent and the number last acknowledged, and can pause, so that
//   what the hub holds is read back while nothing is on its way.
// - Gaps: from the recorder's answers, the time from the first failed request after a moment to the
//   first answered one after that.

import { sleep } from './world.mjs';

/** The tile whose data the writer writes: the runners of the scenarios upload it with their boards (world.mjs). */
export const PROBE = 'stress-probe';

export class ChatLoop {
  /**
   * @param {import('../load/page.mjs').StandInPage[]} pages pages with `trackRuns`, of accounts with a runner
   * @param {{ pauseMs?: number, waitMs?: number, each?: number }} options the pause after a run (random, up to), the longest wait for its end, and how many runs each page has at the most
   */
  constructor(pages, { pauseMs = 0, waitMs = 60_000, each = Infinity } = {}) {
    this.pages = pages;
    this.pauseMs = pauseMs;
    this.waitMs = waitMs;
    this.each = each;
    this.stopped = false;
    /** run id → { page, at } of every message the hub accepted. */
    this.accepted = new Map();
    this.sent = 0;
    this.loops = [];
  }

  start() {
    this.loops = this.pages.map((page) => this.#loop(page));
  }

  /** Resolves when every page has had its runs (`each`), or was stopped. */
  async done() {
    await Promise.all(this.loops);
  }

  async #loop(page) {
    for (let had = 0; had < this.each && !this.stopped; ) {
      this.sent += 1;
      const run = await page.sendChat();
      if (!run) {
        // Refused or no answer: the person tries again a moment later.
        await sleep(1000 + Math.random() * 1000);
        continue;
      }
      had += 1;
      this.accepted.set(run, { page, at: performance.now() });
      const end = performance.now() + this.waitMs;
      // Also once stopped: the run that goes is waited for.
      while (performance.now() < end && !(page.runs.get(run)?.ends > 0)) await sleep(100);
      if (this.pauseMs > 0) await sleep(Math.random() * this.pauseMs);
    }
  }

  /** Sends nothing more; waits for the runs that go to end (each at most `waitMs`). */
  async stop() {
    this.stopped = true;
    await this.done();
  }
}

export class DataWriter {
  /**
   * @param {import('../load/page.mjs').StandInPage[]} pages pages of accounts whose runner is connected (its board has the tile)
   * @param {{ everyMs: number, padBytes?: number }} options the pause between a page's writes (random, up to twice), and text added to each write to make it this much larger
   */
  constructor(pages, { everyMs, padBytes = 0 }) {
    this.pages = pages;
    this.everyMs = everyMs;
    this.pad = padBytes > 0 ? 'x'.repeat(padBytes) : null;
    this.stopped = false;
    this.paused = false;
    this.going = 0;
    /** per page: { sent, acked } */
    this.state = new Map(pages.map((p) => [p, { sent: 0, acked: 0 }]));
    this.loops = [];
  }

  start() {
    this.loops = this.pages.map((page) => this.#loop(page));
  }

  async #loop(page) {
    const state = this.state.get(page);
    while (!this.stopped) {
      await sleep(Math.random() * 2 * this.everyMs);
      if (this.stopped) return;
      if (this.paused) continue;
      this.going += 1;
      const seq = ++state.sent;
      const answer = await page.call('page.data-put', 'PUT', `/api/data/${PROBE}`, this.pad ? { seq, pad: this.pad } : { seq });
      if (answer) state.acked = Math.max(state.acked, seq);
      this.going -= 1;
    }
  }

  /** Writes nothing more until resume(); resolves once nothing is on its way. */
  async pause() {
    this.paused = true;
    while (this.going > 0) await sleep(50);
  }

  resume() {
    this.paused = false;
  }

  /**
   * Reads every page's entry back (while paused): a page whose hub holds less than its last
   * acknowledged write lost it. Returns the pages checked (those with a write acknowledged), the writes acknowledged, and the losses.
   * A page whose read fails counts as unread, not as lost.
   */
  async check() {
    let acked = 0;
    let checked = 0;
    let unread = 0;
    const lost = [];
    await Promise.all(
      this.pages.map(async (page) => {
        const state = this.state.get(page);
        if (state.acked === 0) return;
        acked += state.acked;
        const entry = await page.call('page.data-get', 'GET', `/api/data/${PROBE}`);
        if (!entry) {
          unread += 1;
          return;
        }
        checked += 1;
        const seq = entry.data?.seq ?? 0;
        if (seq < state.acked || seq > state.sent) lost.push({ acked: state.acked, sent: state.sent, read: seq });
      }),
    );
    return { pages: this.pages.length, checked, acked, unread, lost };
  }

  async stop() {
    this.stopped = true;
    await Promise.all(this.loops);
  }
}

/**
 * Watches a recorder's answers of the kinds `kinds` matches, and gives, after a moment `from`
 * (performance.now()), the time from the first failure after it to the first answer that went well
 * after that failure, in milliseconds; null when nothing failed.
 */
export class Gaps {
  constructor(recorder, kinds = /^page\./) {
    this.kinds = kinds;
    this.events = [];
    recorder.onRecord = (kind, ms, failure, at) => {
      if (this.kinds.test(kind)) this.events.push([at, failure === null]);
    };
    this.recorder = recorder;
  }

  gapAfter(from) {
    let firstFailure = null;
    for (const [at, ok] of this.events) {
      if (at < from) continue;
      if (firstFailure === null) {
        if (!ok) firstFailure = at;
      } else if (ok) {
        return at - firstFailure;
      }
    }
    return null;
  }

  close() {
    this.recorder.onRecord = null;
  }
}
