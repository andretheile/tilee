// The lane in which pictures given from a workspace are drawn anew. A small queue of its own beside
// the pool of workers (workers.ts): one
// picture is drawn at a time for the whole server, each by a process of its own (picture-child.ts),
// started with an empty environment, given only the paths in and out and the bounds, and ended for
// good when its time or its memory is up. The hub's own process never loads the decoder: a fault that
// a hostile file reaches in it finds neither the database nor the hub's secret nor the bot's token,
// and the memory a picture takes is that process's own.
//
// The queue: at most LANE_WAITING pictures wait, whatever else the hub is doing; an account has at
// most LANE_PER_ACCOUNT in the lane (waiting or being drawn), and the accounts take turns, the one
// whose last picture was drawn longest ago first. Beyond either the giving is refused busy. (The route
// also keeps an account's place among the arriving bodies until its picture is drawn, so that what
// waits on disk for the lane counts toward the room for arriving bodies: given-files-api.ts.)
//
// The limits of the drawing process. On Linux (the hub's image): no core file (RLIMIT_CORE 0), 20
// seconds of processor time (RLIMIT_CPU; the kernel ends it), 1.5 GB of private writable memory
// (RLIMIT_DATA, which counts what malloc and V8 commit and not the address space they only reserve),
// a JavaScript heap of 128 MB, and its resident memory read from /proc every 25 ms and ended beyond
// PICTURE_BOUNDS.memoryBytes. The address space (RLIMIT_AS) is not limited: V8 and libvips reserve
// about 10 GB of it that they never use, so any limit that lets the largest picture be drawn bounds
// nothing. "No children of its own" is not a limit either: RLIMIT_NPROC counts every thread of the
// hub's Unix user, the hub's included; the drawing process runs no program, and has no PATH. On other
// systems (a developer's Mac) only the core file and the processor time are limited, and the resident
// memory is not watched. On every system the hub ends it after PICTURE_BOUNDS.ms by the clock.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { PICTURE_BOUNDS, type PictureOutcome, type PictureRefusal, type PictureTask } from './picture-rules.ts';

/** Pictures that may wait for the lane, from every account together. */
export const LANE_WAITING = 8;
/** Pictures of one account in the lane at once, waiting or being drawn. */
export const LANE_PER_ACCOUNT = 2;
/** RLIMIT_DATA of the drawing process, in KB: the largest picture within the bounds needs between 1 and 1.5 GB (measured). */
export const CHILD_DATA_KB = 1536 * 1024;
/** RLIMIT_CPU of the drawing process, in seconds of processor time. */
export const CHILD_CPU_SECONDS = 20;
/** The drawing process's JavaScript heap, in MB (the file is no part of it: a Buffer is outside the heap). */
const CHILD_HEAP_MB = 128;
const RSS_EVERY_MS = 25;
/** A decoder that could not be started is asked again after this long, when a picture comes. */
const CHECK_AGAIN_MS = 5 * 60_000;
/** The most of the drawing process's answer that is read: one line of JSON. */
const ANSWER_MAX = 64 * 1024;

/** picture-child.ts beside this file: from the sources in the tests and `pnpm dev`, picture-child.js in hub/dist. */
function pictureChildUrl(): URL {
  return new URL(import.meta.url.endsWith('.ts') ? './picture-child.ts' : './picture-child.js', import.meta.url);
}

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
  /** Files the drawing process answered are no picture (a bound, or not readable as one). */
  notPictures: number;
  /** Refused because the lane or the account's places in it were full (`busy` says which). */
  refused: number;
  busy: { lane: number; account: number };
  /** How long pictures waited before their drawing began: counts per bucket of LANE_WAIT_BUCKETS_MS (not cumulative), their number and sum. */
  waits: { buckets: number[]; count: number; sum: number };
  /** Ended by the clock or by the processor time. */
  timedOut: number;
  /** Ended for its resident memory, or out of memory itself. */
  memory: number;
  /** The drawing process ended by a signal or an error of its own. */
  failed: number;
  /** Whether the drawing process could be started, once asked; null before. */
  available: boolean | null;
  /** The decoder's versions, as the drawing process said them. */
  decoder: string | null;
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
  log: (line: string) => void;
  /** The drawing process's code (tests give one that cannot load the decoder). */
  childUrl?: URL;
  /** How long a picture may take, by the clock (PICTURE_BOUNDS.ms). */
  timeoutMs?: number;
  /** The drawing process's resident memory (PICTURE_BOUNDS.memoryBytes). */
  memoryBytes?: number;
}

export class PictureLane {
  readonly #options: PictureLaneOptions;
  readonly #childPath: string;
  readonly #waiting: Entry[] = [];
  #drawing: { entry: Entry; kill: () => void } | null = null;
  /** For each account, the turn at which its last picture was drawn: the oldest goes first. */
  readonly #turns = new Map<string, number>();
  #turn = 0;
  #seq = 0;
  readonly #counts = { done: 0, notPictures: 0, refused: 0, timedOut: 0, memory: 0, failed: 0 };
  readonly #busy = { lane: 0, account: 0 };
  readonly #waits = { buckets: new Array<number>(LANE_WAIT_BUCKETS_MS.length).fill(0), count: 0, sum: 0 };
  #available: { ok: boolean; at: number; decoder: string | null } | null = null;
  #checking: Promise<boolean> | null = null;
  #closed = false;

  constructor(options: PictureLaneOptions) {
    this.#options = options;
    this.#childPath = fileURLToPath(options.childUrl ?? pictureChildUrl());
  }

  /** How the drawing process is started: under its limits, with no environment, by an absolute path. */
  #command(args: readonly string[]): { command: string; argv: string[] } {
    const limits = process.platform === 'linux' ? `ulimit -c 0 && ulimit -t ${CHILD_CPU_SECONDS} && ulimit -d ${CHILD_DATA_KB}` : `ulimit -c 0 && ulimit -t ${CHILD_CPU_SECONDS}`;
    const node = [process.execPath, `--max-old-space-size=${CHILD_HEAP_MB}`, '--disable-warning=ExperimentalWarning', this.#childPath, ...args];
    // `exec` makes the shell the drawing process itself: the process the hub ends is the one that draws.
    return { command: '/bin/sh', argv: ['-c', `${limits} && exec "$0" "$@"`, ...node] };
  }

  /**
   * Whether the drawing process can be started and load the decoder: asked once (at the hub's start,
   * or with the first picture), and said once in the log. One that could not is asked again 5 minutes
   * later, when a picture comes; meanwhile pictures are refused with a sentence that says so.
   */
  check(): Promise<boolean> {
    if (this.#available?.ok) return Promise.resolve(true);
    if (this.#available && Date.now() - this.#available.at < CHECK_AGAIN_MS) return Promise.resolve(false);
    this.#checking ??= this.#runCheck().finally(() => {
      this.#checking = null;
    });
    return this.#checking;
  }

  async #runCheck(): Promise<boolean> {
    const before = this.#available;
    const { command, argv } = this.#command(['--check']);
    const answer = await new Promise<{ code: number | null; out: string }>((resolve) => {
      let out = '';
      let child;
      try {
        child = spawn(command, argv, { env: {}, stdio: ['ignore', 'pipe', 'ignore'] });
      } catch {
        resolve({ code: -1, out: '' });
        return;
      }
      const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
      child.stdout.on('data', (chunk: Buffer) => {
        if (out.length < ANSWER_MAX) out += chunk.toString('utf8');
      });
      child.on('error', () => resolve({ code: -1, out: '' }));
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, out });
      });
    });
    let versions: { sharp: string; vips: string } | null = null;
    try {
      const said = JSON.parse(answer.out.trim()) as { ok?: unknown; sharp?: unknown; vips?: unknown };
      const clean = (v: unknown) => (typeof v === 'string' && /^[\w.+-]{1,40}$/.test(v) ? v : null);
      const sharp = clean(said.sharp);
      const vips = clean(said.vips);
      if (answer.code === 0 && said.ok === true && sharp && vips) versions = { sharp, vips };
    } catch {
      versions = null;
    }
    const decoder = versions ? `sharp ${versions.sharp}, libvips ${versions.vips}` : null;
    this.#available = { ok: decoder !== null, at: Date.now(), decoder };
    if (versions && !before?.ok) this.#options.log(`pictures.ready sharp=${versions.sharp} vips=${versions.vips}`);
    if (decoder === null && before === null) {
      this.#options.log(`pictures.unavailable the program that draws pictures could not start or load its decoder (exit ${answer.code ?? 'signal'}); pictures are kept as downloads, and refused for widgets`);
    }
    return decoder !== null;
  }

  /** Pictures of `user` in the lane now. */
  #ofUser(user: string): number {
    return this.#waiting.filter((e) => e.user === user).length + (this.#drawing?.entry.user === user ? 1 : 0);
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

  /** The next picture, when none is drawn: the account whose last picture was drawn longest ago, its oldest. */
  #next(): void {
    if (this.#drawing || this.#closed || this.#waiting.length === 0) return;
    let best = 0;
    for (let i = 1; i < this.#waiting.length; i++) {
      const a = this.#waiting[i]!;
      const b = this.#waiting[best]!;
      const ta = this.#turns.get(a.user) ?? 0;
      const tb = this.#turns.get(b.user) ?? 0;
      if (ta < tb || (ta === tb && a.seq < b.seq)) best = i;
    }
    const [entry] = this.#waiting.splice(best, 1);
    // How long it waited, into its fixed bucket (the last holds everything beyond).
    const waited = Math.max(0, performance.now() - entry!.at);
    const bucket = LANE_WAIT_BUCKETS_MS.findIndex((le) => waited <= le);
    if (bucket >= 0) this.#waits.buckets[bucket]!++;
    this.#waits.count++;
    this.#waits.sum += waited;
    this.#turns.set(entry!.user, ++this.#turn);
    if (this.#turns.size > 10_000) this.#turns.clear();
    void this.#draw(entry!);
  }

  async #draw(entry: Entry): Promise<void> {
    let killed = false;
    this.#drawing = { entry, kill: () => (killed = true) };
    let outcome: PictureOutcome;
    try {
      outcome = (await this.check()) ? await this.#child(entry, () => killed) : { ok: false, refusal: 'unavailable' };
    } catch {
      this.#counts.failed++;
      outcome = { ok: false, refusal: 'invalid' };
    }
    this.#drawing = null;
    if (outcome.ok) this.#counts.done++;
    entry.resolve(outcome);
    this.#next();
  }

  /** One drawing process for one picture: its outcome, or why the hub ended it. */
  #child(entry: Entry, closing: () => boolean): Promise<PictureOutcome> {
    const timeoutMs = this.#options.timeoutMs ?? PICTURE_BOUNDS.ms;
    const memoryBytes = this.#options.memoryBytes ?? PICTURE_BOUNDS.memoryBytes;
    const { command, argv } = this.#command([entry.task.input, entry.task.output, String(entry.task.maxBytes), String(timeoutMs)]);
    const started = performance.now();
    return new Promise<PictureOutcome>((resolve) => {
      const child = spawn(command, argv, { env: {}, stdio: ['ignore', 'pipe', 'ignore'] });
      let out = '';
      let ended: PictureRefusal | null = null;
      const end = (why: PictureRefusal) => {
        if (ended) return;
        ended = why;
        child.kill('SIGKILL');
      };
      if (this.#drawing) this.#drawing.kill = () => end('invalid');
      const timer = setTimeout(() => end('time'), timeoutMs);
      // Its resident memory, as its own: /proc/<pid>/status, VmRSS in kB (Linux only).
      const watch =
        process.platform === 'linux'
          ? setInterval(() => {
              fs.promises
                .readFile(`/proc/${child.pid}/status`, 'utf8')
                .then((status) => {
                  const kb = Number(/^VmRSS:\s+(\d+)\s+kB/m.exec(status)?.[1] ?? 0);
                  if (kb * 1024 > memoryBytes) end('memory');
                })
                .catch(() => {});
            }, RSS_EVERY_MS)
          : null;
      child.stdout.on('data', (chunk: Buffer) => {
        if (out.length < ANSWER_MAX) out += chunk.toString('utf8');
      });
      child.on('error', () => end('unavailable'));
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        if (watch) clearInterval(watch);
        const ms = performance.now() - started;
        if (ended === 'time' || ended === 'memory') {
          if (ended === 'time') this.#counts.timedOut++;
          else this.#counts.memory++;
          this.#options.log(`pictures.ended ${ended} after ${Math.round(ms)} ms`);
          return resolve({ ok: false, refusal: ended });
        }
        if (ended === 'unavailable') return resolve({ ok: false, refusal: 'unavailable' });
        if (closing() || ended) return resolve({ ok: false, refusal: 'invalid' });
        // The processor time (RLIMIT_CPU ends it with SIGKILL or SIGXCPU), and V8 or libvips out of its memory.
        if (signal === 'SIGKILL' || signal === 'SIGXCPU') {
          this.#counts.timedOut++;
          return resolve({ ok: false, refusal: 'time' });
        }
        if (signal === 'SIGABRT' || signal === 'SIGTRAP' || code === 134) {
          this.#counts.memory++;
          return resolve({ ok: false, refusal: 'memory' });
        }
        let said: PictureOutcome | null = null;
        try {
          said = JSON.parse(out.trim()) as PictureOutcome;
        } catch {
          said = null;
        }
        if (code === 0 && said && typeof said.ok === 'boolean') {
          if (!said.ok && said.refusal === 'memory') this.#counts.memory++;
          else if (!said.ok) this.#counts.notPictures++;
          return resolve(said);
        }
        this.#counts.failed++;
        this.#options.log(`pictures.failed exit=${code ?? '-'} signal=${signal ?? '-'}`);
        resolve({ ok: false, refusal: 'invalid' });
      });
    });
  }

  stats(): LaneStats {
    return {
      waiting: this.#waiting.length,
      drawing: this.#drawing ? 1 : 0,
      ...this.#counts,
      busy: { ...this.#busy },
      waits: { buckets: [...this.#waits.buckets], count: this.#waits.count, sum: this.#waits.sum },
      available: this.#available ? this.#available.ok : null,
      decoder: this.#available?.decoder ?? null,
    };
  }

  /** Ends the drawing process at once; what waits is answered as the hub closes. */
  async close(): Promise<void> {
    this.#closed = true;
    this.#drawing?.kill();
    for (const entry of this.#waiting.splice(0)) entry.resolve({ ok: false, refusal: 'unavailable' });
  }
}
