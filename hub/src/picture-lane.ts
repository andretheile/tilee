// The lane in which pictures given from a workspace are drawn anew, each by a program of its own in Rust
// (crates/pictures): it is started for one picture, with an empty environment, the paths in and out and its
// limits, and ends with it. What a hostile file reaches in a decoder finds neither the database nor the
// hub's secret nor the bot's token there, and one that takes too long is ended for good.
//
// The queue: half as many pictures as there are processors are drawn at once; at most LANE_WAITING wait,
// whatever else the hub is doing; an account has at most LANE_PER_ACCOUNT in the lane (waiting or being
// drawn), and the accounts take turns, the one whose last picture was begun longest ago first. Beyond
// either the giving is refused busy. (The route also keeps an account's place among the arriving bodies
// until its picture is drawn, so that what waits on disk for the lane counts toward the room for arriving
// bodies: given-files-api.ts.)

import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { PICTURE_BOUNDS, type PictureOutcome, type PictureTask } from './picture-rules.ts';

/** Pictures that may wait for the lane, from every account together. */
export const LANE_WAITING = 8;
/** Pictures of one account in the lane at once, waiting or being drawn. */
export const LANE_PER_ACCOUNT = 2;
/** The most of the program's answer that is read: one line of JSON. */
const ANSWER_MAX = 64 * 1024;

export class LaneBusyError extends Error {
  readonly reason: 'waiting' | 'account' | 'closed';
  constructor(reason: 'waiting' | 'account' | 'closed') {
    super(
      reason === 'waiting'
        ? `${LANE_WAITING} pictures wait to be drawn already; give it again in a moment`
        : reason === 'account'
          ? `${LANE_PER_ACCOUNT} pictures of this account are being drawn or wait for it; give it again when one is done`
          : 'the hub is shutting down',
    );
    this.name = 'LaneBusyError';
    this.reason = reason;
  }
}

/**
 * The fixed buckets of how long a picture waited in the lane before its drawing began, in
 * milliseconds (a histogram's `le` comes from a fixed list).
 */
export const LANE_WAIT_BUCKETS_MS = [10, 100, 1000, 5000, 15000, 30000, 60000] as const;

export interface LaneStats {
  waiting: number;
  drawing: number;
  /** Pictures drawn anew. */
  done: number;
  /** Files the program answered are no picture (a bound, or not readable as one). */
  notPictures: number;
  /** Refused because the lane or the account's places in it were full (`busy` says which). */
  refused: number;
  busy: { lane: number; account: number };
  /** How long pictures waited before their drawing began: counts per bucket of LANE_WAIT_BUCKETS_MS (not cumulative), their number and sum. */
  waits: { buckets: number[]; count: number; sum: number };
  /** Ended by the clock. */
  timedOut: number;
  /** Ended for the memory they needed. */
  memory: number;
  /** The program could not be started, or ended by an error of its own. */
  failed: number;
}

interface Entry {
  user: string;
  task: PictureTask;
  seq: number;
  /** When it came into the lane (performance.now()). */
  at: number;
  resolve: (outcome: PictureOutcome) => void;
}

interface PictureLaneOptions {
  /** The program that draws one picture (`tilee-picture`). */
  program: string;
  log: (line: string) => void;
  /** How many are drawn at once. */
  atOnce?: number;
  /** How long a picture may take, by the clock (PICTURE_BOUNDS.ms). */
  timeoutMs?: number;
  /** The memory the program may take (PICTURE_BOUNDS.memoryBytes). */
  memoryBytes?: number;
}

export class PictureLane {
  readonly #options: PictureLaneOptions;
  readonly #atOnce: number;
  readonly #waiting: Entry[] = [];
  /** The pictures that are drawn now, each by its program. */
  readonly #drawing = new Map<Entry, ChildProcess>();
  /** For each account, the turn at which its last picture was begun: the oldest goes first. */
  readonly #turns = new Map<string, number>();
  #turn = 0;
  #seq = 0;
  readonly #counts = { done: 0, notPictures: 0, refused: 0, timedOut: 0, memory: 0, failed: 0 };
  readonly #busy = { lane: 0, account: 0 };
  readonly #waits = { buckets: new Array<number>(LANE_WAIT_BUCKETS_MS.length).fill(0), count: 0, sum: 0 };
  #closed = false;

  constructor(options: PictureLaneOptions) {
    this.#options = options;
    this.#atOnce = options.atOnce ?? Math.max(1, Math.floor(os.availableParallelism() / 2));
  }

  /** Pictures of `user` in the lane now. */
  #ofUser(user: string): number {
    return [...this.#waiting, ...this.#drawing.keys()].filter((entry) => entry.user === user).length;
  }

  /** Whether one more picture of `user` would be taken now. */
  canTake(user: string): boolean {
    return !this.#closed && this.#waiting.length < LANE_WAITING && this.#ofUser(user) < LANE_PER_ACCOUNT;
  }

  /** A deleted account's turn is forgotten (its pictures waiting are drawn or time out, for nobody). */
  forget(user: string): void {
    this.#turns.delete(user);
  }

  /** Draws one picture in its turn; rejects with LaneBusyError when the lane or the account's places are full. */
  draw(user: string, task: PictureTask): Promise<PictureOutcome> {
    if (this.#closed) return Promise.reject(new LaneBusyError('closed'));
    if (this.#ofUser(user) >= LANE_PER_ACCOUNT) {
      this.#counts.refused++;
      this.#busy.account++;
      return Promise.reject(new LaneBusyError('account'));
    }
    if (this.#waiting.length >= LANE_WAITING) {
      this.#counts.refused++;
      this.#busy.lane++;
      return Promise.reject(new LaneBusyError('waiting'));
    }
    return new Promise<PictureOutcome>((resolve) => {
      this.#waiting.push({ user, task, seq: ++this.#seq, at: performance.now(), resolve });
      this.#next();
    });
  }

  /** Begins what may begin: of the pictures that wait, the account's whose last one was begun longest ago, its oldest. */
  #next(): void {
    while (!this.#closed && this.#drawing.size < this.#atOnce && this.#waiting.length > 0) {
      let best = 0;
      for (let i = 1; i < this.#waiting.length; i++) {
        const a = this.#waiting[i]!;
        const b = this.#waiting[best]!;
        const ta = this.#turns.get(a.user) ?? 0;
        const tb = this.#turns.get(b.user) ?? 0;
        if (ta < tb || (ta === tb && a.seq < b.seq)) best = i;
      }
      const [entry] = this.#waiting.splice(best, 1);
      // How long it waited, into its fixed bucket (what is beyond the last is only in the count).
      const waited = Math.max(0, performance.now() - entry!.at);
      const bucket = LANE_WAIT_BUCKETS_MS.findIndex((le) => waited <= le);
      if (bucket >= 0) this.#waits.buckets[bucket]!++;
      this.#waits.count++;
      this.#waits.sum += waited;
      this.#turns.set(entry!.user, ++this.#turn);
      if (this.#turns.size > 10_000) this.#turns.clear();
      this.#begin(entry!);
    }
  }

  #begin(entry: Entry): void {
    const { framePixels, frames, totalPixels, ms, memoryBytes } = PICTURE_BOUNDS;
    const { program, timeoutMs = ms, memoryBytes: memory = memoryBytes, log } = this.#options;
    const { input, output, kind, maxBytes } = entry.task;
    // Its time on a processor ends it too should the hub be gone, and with it the clock below.
    const limits = JSON.stringify({ framePixels, frames, totalPixels, bytes: maxBytes, memory, seconds: Math.ceil(timeoutMs / 1000) });
    const child = spawn(program, [kind, input, output, limits], { env: {}, stdio: ['ignore', 'pipe', 'ignore'] });
    this.#drawing.set(entry, child);
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    let said = '';
    child.stdout.on('data', (chunk: Buffer) => {
      if (said.length < ANSWER_MAX) said += chunk.toString('utf8');
    });
    let ended = false;
    const end = (outcome: PictureOutcome, count: 'done' | 'notPictures' | 'timedOut' | 'memory' | 'failed' | null) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      this.#drawing.delete(entry);
      if (count) this.#counts[count]++;
      entry.resolve(outcome);
      this.#next();
    };
    // It could not be started. A picture that it began to draw ends with 'close' alone.
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (child.pid !== undefined) return;
      log(`pictures.failed: the program that draws them did not start: ${error.code ?? error.name}`);
      end({ ok: false, refusal: 'unavailable' }, 'failed');
    });
    child.on('close', (code, signal) => {
      if (this.#closed) return end({ ok: false, refusal: 'unavailable' }, null);
      if (late || signal === 'SIGXCPU' || signal === 'SIGKILL') {
        log('pictures.ended: a picture took too long');
        return end({ ok: false, refusal: 'time' }, 'timedOut');
      }
      // A program in Rust that gets no memory ends itself so.
      if (signal === 'SIGABRT') {
        log('pictures.ended: a picture needed too much memory');
        return end({ ok: false, refusal: 'memory' }, 'memory');
      }
      if (code === 0) {
        try {
          const outcome = JSON.parse(said) as { size: number; width: number; height: number; frames: number } | { refusal: 'invalid'; found?: number };
          if ('refusal' in outcome) return end({ ok: false, ...outcome }, 'notPictures');
          return end({ ok: true, type: `image/${kind}`, ...outcome }, 'done');
        } catch {
          // No answer of its: it failed.
        }
      }
      log(`pictures.failed exit=${code ?? '-'} signal=${signal ?? '-'}`);
      end({ ok: false, refusal: 'invalid' }, 'failed');
    });
  }

  stats(): LaneStats {
    return {
      waiting: this.#waiting.length,
      drawing: this.#drawing.size,
      ...this.#counts,
      busy: { ...this.#busy },
      waits: { buckets: [...this.#waits.buckets], count: this.#waits.count, sum: this.#waits.sum },
    };
  }

  /** Ends every drawing at once; what waits is answered as the hub closes. */
  close(): void {
    this.#closed = true;
    for (const child of this.#drawing.values()) child.kill('SIGKILL');
    for (const entry of this.#waiting.splice(0)) entry.resolve({ ok: false, refusal: 'unavailable' });
  }
}
