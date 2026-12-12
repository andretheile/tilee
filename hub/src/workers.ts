// The hub's heavy work beside its main loop: worker threads of the
// hub's own process (HUB_WORKERS, default 2), which the hub owns, starts with itself and ends with
// itself.
//
// What crosses to a worker is data that the main loop read first, never the database handle, a
// token or a secret of the hub's: the files of a copy and the owner's data as text, the vectors of a
// search as buffers, the text of a page, the bytes of an upload, the folder of a stored snapshot.
// What the work does is in worker.ts, which calls the functions of the hub's modules that do it.
//
// Each kind of task has a limit of tasks that wait for a worker and a limit of time once it runs.
// A task beyond the first is refused at once, one beyond the second is ended by ending its worker
// (a thread cannot be stopped otherwise), and both are a BusyError, which the routes answer with
// 503 `busy`. A worker that throws, runs out of memory or exits fails its own task alone and is
// replaced. Waiting tasks get a free worker by kind, what a person waits for first and the index's
// background work last, and within a kind in their order.

import { performance } from 'node:perf_hooks';
import { Worker, type Transferable } from 'node:worker_threads';

export type TaskKind = 'judge' | 'search' | 'events' | 'prepare' | 'snapshot' | 'snapshot-load' | 'history' | 'publish' | 'compress' | 'gallery' | 'library' | 'archive';

export interface KindLimit {
  /** Tasks that may wait for a worker; one more is refused. */
  waiting: number;
  /** How long a task may run; then its worker is ended. */
  timeoutMs: number;
}

/**
 * The limits of each kind:
 * - judge: judging a prepared copy, at most 20 an account a minute, a tenth of
 *   a second each at most when the machine is quiet;
 * - search: comparing a request with vectors, 30 an account a minute;
 * - prepare: a widget's text for the index, one at a time from the index's queue; a page that the
 *   preparation cannot finish in its time counts as one the service refused (embed.ts);
 * - snapshot: reading, checking and validating an upload, from each runner;
 * - snapshot-load: reading a stored snapshot after a start, once per account and view;
 * - history: reading and checking the runner's history (8 MB at most), and reading what the page
 *   asks of it (measured too long for the main loop);
 * - events: reading and checking a run's events of more than 16 KB from the runner, at most
 *   one batch at a time per run, every 300 ms; a page watches them come;
 * - publish: reading and checking a widget a source publishes, up to 8 MB of
 *   JSON, at most 30 a source an hour and one at a time per name;
 * - compress: compressing a widget document of more than 64 KB, at most once at a time per version
 *   and encoding and two at a time per account; nobody waits for it, the document
 *   goes out as it is meanwhile, and one refused is tried again at the next request.
 * - gallery: reading a gallery's index (1 MB at most) and judging one of its ideas (its files
 *   against their hashes, and as an offer is judged), one at a time per gallery in
 *   a round; also a take's judgment again and a person's contribution, which the takes' and the
 *   judgments' limits bound.
 * - library: hashing a file of a tile's library that the hub fetched (10 MB at most) and reading what
 *   it names in turn, at most four at a time, as many as fetches run at once;
 *   before an archive's part, which takes a worker for longer, so that a frame that waits for the file
 *   waits behind no download that has not begun.
 * - archive: a part of a person's download of their tiles: about 8 MB of files deflated
 *   into the records of a zip archive, one part at a time for each download, at most two downloads at
 *   once (TileExports).
 */
const TASK_LIMITS: Record<TaskKind, KindLimit> = {
  search: { waiting: 32, timeoutMs: 2_000 },
  judge: { waiting: 16, timeoutMs: 2_000 },
  events: { waiting: 32, timeoutMs: 5_000 },
  'snapshot-load': { waiting: 64, timeoutMs: 10_000 },
  history: { waiting: 32, timeoutMs: 10_000 },
  snapshot: { waiting: 16, timeoutMs: 10_000 },
  prepare: { waiting: 4, timeoutMs: 5_000 },
  publish: { waiting: 16, timeoutMs: 5_000 },
  compress: { waiting: 8, timeoutMs: 5_000 },
  gallery: { waiting: 16, timeoutMs: 5_000 },
  library: { waiting: 16, timeoutMs: 5_000 },
  archive: { waiting: 4, timeoutMs: 20_000 },
};

/** The order in which waiting tasks get a free worker. */
const PRIORITY: readonly TaskKind[] = ['search', 'judge', 'events', 'snapshot-load', 'history', 'snapshot', 'publish', 'gallery', 'library', 'archive', 'compress', 'prepare'];

export const TASK_KINDS: readonly TaskKind[] = PRIORITY;

/** The most workers HUB_WORKERS may ask for. */
export const MAX_WORKERS = 16;
/** Memory of one worker's own heap: what a task needs, with room, and never the whole machine's. */
const WORKER_HEAP_MB = 512;

/** Workers in a row that cannot start before what waits is refused and the pool waits. */
const FAILED_STARTS_BEFORE_WAIT = 3;
/** The first wait then; each wait after a try that fails again is twice the one before, up to the cap. */
const START_WAIT_MS = 5_000;
const START_WAIT_CAP_MS = 60_000;
/** A cause of failed starts is logged once, and again at most this often while starts keep failing. */
const CANNOT_START_LOG_MS = 60 * 60_000;

/**
 * The flags of Node a worker gets of the hub's own, each with whether it takes a
 * value: those that decide how the hub's modules are found and loaded, and which warnings are printed
 * (a worker's go to the hub's own output). A worker runs the hub's own code in the hub's own process:
 * every other flag is the process's, which the worker shares anyway or which Node refuses for a worker
 * (`ERR_WORKER_INVALID_EXEC_ARGV`), or the main script's alone (`--input-type`, which ends a worker
 * that is given it). A list of what is needed, so that no flag Node adds keeps a worker from starting:
 * Node 25's watch mode (`pnpm dev`) lists all of its options in `process.execArgv`, among them several
 * that a worker refuses.
 */
const WORKER_FLAGS: ReadonlyMap<string, boolean> = new Map([
  ['--conditions', true],
  ['-C', true],
  ['--import', true],
  ['--require', true],
  ['-r', true],
  ['--experimental-loader', true],
  ['--loader', true],
  ['--experimental-strip-types', false],
  ['--no-experimental-strip-types', false],
  ['--experimental-transform-types', false],
  ['--disable-warning', true],
  ['--no-warnings', false],
  ['--no-deprecation', false],
]);

/** Of the hub's flags of Node (`process.execArgv`), those a worker gets: WORKER_FLAGS, as `--flag=value` or `--flag value`. */
function workerFlags(execArgv: readonly string[]): string[] {
  const kept: string[] = [];
  for (let i = 0; i < execArgv.length; i++) {
    const flag = execArgv[i]!;
    const equals = flag.startsWith('--') ? flag.indexOf('=') : -1;
    const takesValue = WORKER_FLAGS.get(equals > 0 ? flag.slice(0, equals) : flag);
    if (takesValue === undefined) continue;
    kept.push(flag);
    if (takesValue && equals < 0 && i + 1 < execArgv.length) kept.push(execArgv[++i]!);
  }
  return kept;
}

/** What a log line names of an error: its code, or its name. */
function codeOf(error: unknown): string {
  return (error as NodeJS.ErrnoException | null)?.code ?? (error as Error | null)?.name ?? 'Error';
}

/** Why a task did not run: too many waiting, too long, its worker ended, or the hub is closing. */
type BusyReason = 'waiting' | 'time' | 'ended' | 'closed';

export class BusyError extends Error {
  readonly kind: TaskKind;
  readonly reason: BusyReason;
  constructor(kind: TaskKind, reason: BusyReason) {
    super(
      reason === 'waiting'
        ? `the hub is busy with other ${kind} work; try again in a moment`
        : reason === 'time'
          ? `the ${kind} work took longer than it may and was ended; try again in a moment`
          : reason === 'ended'
            ? `the ${kind} work could not be finished; try again in a moment`
            : 'the hub is shutting down',
    );
    this.name = 'BusyError';
    this.kind = kind;
    this.reason = reason;
  }
}

/** The task's own code threw: the error as the worker described it (its name and message only). */
export class TaskError extends Error {
  constructor(name: string, message: string) {
    super(message);
    this.name = name;
  }
}

/** Per kind, what waits and runs now, and what happened since the start. */
export interface KindStats {
  waiting: number;
  running: number;
  done: number;
  /** Refused because too many waited. */
  refused: number;
  /** Ended because they ran too long. */
  timedOut: number;
  /** Their worker ended under them, or their code threw. */
  failed: number;
  /** The milliseconds the workers spent on them. */
  busyMs: number;
  /** Done on the main loop instead, by a pool made `inline` (tests only). */
  onLoop: number;
}

interface Task {
  kind: TaskKind;
  payload: unknown;
  transfer: Transferable[];
  resolve(value: unknown): void;
  reject(error: Error): void;
}

interface Slot {
  worker: Worker;
  ready: boolean;
  task: (Task & { id: number; timer: NodeJS.Timeout }) | null;
  ended: boolean;
  /** The code of the error that ended it before it was ready: the cause of a failed start. */
  cause: string | null;
}

export interface HubWorkersOptions {
  /** How many workers (HUB_WORKERS). */
  size?: number;
  limits?: Partial<Record<TaskKind, Partial<KindLimit>>>;
  /** Counts and codes only, never what a task was about. */
  log?: (line: string) => void;
  /** The worker's code (tests give their own). */
  url?: URL;
  /** Hears each finished task's time in ms (the numbers for Prometheus). */
  onTaskDuration?: (kind: TaskKind, ms: number) => void;
  /**
   * Tests only: every task runs on the main loop, with the same code and the
   * same limits of waiting; to measure what the workers spare it (hub/test/main-loop.test.ts).
   */
  inline?: boolean;
}

/** The buffer of `bytes` to move to a worker instead of copying it, when it holds those bytes alone. */
export function transferOf(bytes: Uint8Array): Transferable[] {
  return bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? [bytes.buffer] : [];
}

/** worker.ts beside this file: from the sources in the tests and `pnpm dev`, worker.js in hub/dist. */
export function workerUrl(): URL {
  return new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url);
}

export class HubWorkers {
  readonly size: number;
  readonly #limits: Record<TaskKind, KindLimit>;
  readonly #waiting = new Map<TaskKind, Task[]>(TASK_KINDS.map((kind) => [kind, []]));
  readonly #stats = new Map<TaskKind, Omit<KindStats, 'waiting' | 'running'>>(TASK_KINDS.map((kind) => [kind, { done: 0, refused: 0, timedOut: 0, failed: 0, busyMs: 0, onLoop: 0 }]));
  readonly #inline: boolean;
  readonly #slots = new Set<Slot>();
  readonly #log: (line: string) => void;
  readonly #url: URL;
  readonly #execArgv: string[];
  readonly #onTaskDuration: ((kind: TaskKind, ms: number) => void) | null;
  #nextId = 1;
  #started = false;
  #closed = false;
  /** Workers in a row that ended or failed before they were ready: a worker that cannot start is not started again and again. */
  #failedStarts = 0;
  /** The waits in this row of failed starts (each twice the one before), and when the next try may be. */
  #waits = 0;
  #nextStart = 0;
  #retry: NodeJS.Timeout | null = null;
  /** Per cause of a failed start (its code): when it was last logged, and the failed starts since. */
  readonly #causes = new Map<string, { loggedAt: number; since: number }>();
  /** Whether this row of failed starts was logged, so that its end is logged too. */
  #rowLogged = false;

  constructor(options: HubWorkersOptions = {}) {
    this.size = Math.max(1, Math.min(MAX_WORKERS, Math.floor(options.size ?? 2)));
    this.#limits = Object.fromEntries(TASK_KINDS.map((kind) => [kind, { ...TASK_LIMITS[kind], ...options.limits?.[kind] }])) as Record<TaskKind, KindLimit>;
    this.#log = options.log ?? ((line) => console.error(line));
    this.#url = options.url ?? workerUrl();
    this.#execArgv = workerFlags(process.execArgv);
    this.#inline = options.inline === true;
    this.#onTaskDuration = options.onTaskDuration ?? null;
  }

  /** Starts every worker (the hub's start). Before it, a worker is started when a task needs one. */
  start(): void {
    if (this.#closed || this.#inline) return;
    this.#started = true;
    this.#fill();
  }

  /** Whether one more task of `kind` would wait within its limit (a caller that counts first asks this). */
  canTake(kind: TaskKind): boolean {
    if (this.#closed) return false;
    return this.#idle() !== null || this.#waiting.get(kind)!.length < this.#limits[kind].waiting;
  }

  /** Runs a task in a worker. Rejects with BusyError (503 `busy` for a request) or TaskError. */
  run<T>(kind: TaskKind, payload: unknown, transfer: Transferable[] = []): Promise<T> {
    if (this.#closed) return Promise.reject(new BusyError(kind, 'closed'));
    const queue = this.#waiting.get(kind)!;
    if (this.#idle() === null && queue.length >= this.#limits[kind].waiting) {
      this.#stats.get(kind)!.refused++;
      return Promise.reject(new BusyError(kind, 'waiting'));
    }
    if (this.#inline) return this.#runInline<T>(kind, payload);
    return new Promise<T>((resolve, reject) => {
      queue.push({ kind, payload, transfer, resolve: resolve as (value: unknown) => void, reject });
      this.#dispatch();
    });
  }

  async #runInline<T>(kind: TaskKind, payload: unknown): Promise<T> {
    const { runTask } = (await import(this.#url.href)) as { runTask: (kind: string, payload: unknown) => Promise<unknown> };
    const stats = this.#stats.get(kind)!;
    const started = performance.now();
    try {
      return (await runTask(kind, payload)) as T;
    } catch (error) {
      stats.failed++;
      throw new TaskError((error as Error).name, (error as Error).message);
    } finally {
      const elapsed = performance.now() - started;
      stats.onLoop++;
      stats.busyMs += elapsed;
      this.#onTaskDuration?.(kind, elapsed);
    }
  }

  stats(): Record<TaskKind, KindStats> {
    const running = new Map<TaskKind, number>();
    for (const slot of this.#slots) if (slot.task) running.set(slot.task.kind, (running.get(slot.task.kind) ?? 0) + 1);
    return Object.fromEntries(
      TASK_KINDS.map((kind) => [kind, { waiting: this.#waiting.get(kind)!.length, running: running.get(kind) ?? 0, ...this.#stats.get(kind)! }]),
    ) as Record<TaskKind, KindStats>;
  }

  /** How many workers are there now (tests). */
  get workers(): number {
    return this.#slots.size;
  }

  /** Ends every worker; what waits or runs is refused as the hub closes. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#retry) clearTimeout(this.#retry);
    for (const queue of this.#waiting.values()) for (const task of queue.splice(0)) task.reject(new BusyError(task.kind, 'closed'));
    const ending: Promise<unknown>[] = [];
    for (const slot of [...this.#slots]) {
      slot.ended = true;
      if (slot.task) {
        clearTimeout(slot.task.timer);
        slot.task.reject(new BusyError(slot.task.kind, 'closed'));
        slot.task = null;
      }
      ending.push(slot.worker.terminate().catch(() => {}));
    }
    this.#slots.clear();
    await Promise.all(ending);
  }

  #idle(): Slot | null {
    for (const slot of this.#slots) if (slot.ready && !slot.task && !slot.ended) return slot;
    return null;
  }

  #next(): Task | null {
    for (const kind of PRIORITY) {
      const task = this.#waiting.get(kind)!.shift();
      if (task) return task;
    }
    return null;
  }

  #hasWaiting(): boolean {
    for (const queue of this.#waiting.values()) if (queue.length > 0) return true;
    return false;
  }

  #starting(): boolean {
    for (const slot of this.#slots) if (!slot.ready && !slot.ended) return true;
    return false;
  }

  #dispatch(): void {
    if (this.#closed) return;
    for (let slot = this.#idle(); slot; slot = this.#idle()) {
      const task = this.#next();
      if (!task) return;
      this.#begin(slot, task);
    }
    if (!this.#hasWaiting()) return;
    // No worker is there and none starting, and the next try is further away than the first wait: what
    // waits would wait longer for a worker than it did before the waits grew, and is refused now.
    if (this.#slots.size === 0 && this.#nextStart - Date.now() > START_WAIT_MS) this.#refuseWaiting();
    // Tasks wait and no worker is free: one more is started, up to the size, unless the last ones could not start.
    else this.#fill();
  }

  /**
   * Starts what is missing: a started pool up to its size, one not started one worker while tasks
   * wait and none is starting. While starts fail, one at a time, and none before the wait is over;
   * then a timer tries again, so that a cause that passes heals by itself.
   */
  #fill(): void {
    while (!this.#closed && !this.#inline && this.#slots.size < this.size) {
      const starting = this.#starting();
      if (!this.#started && (starting || !this.#hasWaiting())) return;
      if (this.#failedStarts > 0 && starting) return;
      const wait = this.#nextStart - Date.now();
      if (wait > 0) {
        this.#retry ??= setTimeout(() => {
          this.#retry = null;
          this.#fill();
        }, wait).unref();
        return;
      }
      // A worker that cannot start at all counts a failed start here, so that this ends after three.
      this.#spawn();
    }
  }

  #begin(slot: Slot, task: Task): void {
    const id = this.#nextId++;
    const timer = setTimeout(() => this.#timedOut(slot, id), this.#limits[task.kind].timeoutMs);
    slot.task = { ...task, id, timer };
    try {
      slot.worker.postMessage({ id, kind: task.kind, payload: task.payload }, task.transfer);
    } catch (error) {
      // What could not be sent (data that cannot cross to a thread): the task's own fault.
      clearTimeout(timer);
      slot.task = null;
      this.#stats.get(task.kind)!.failed++;
      task.reject(new TaskError((error as Error).name, (error as Error).message));
      this.#dispatch();
    }
  }

  #spawn(): void {
    let worker: Worker;
    try {
      // Of the hub's own flags those a worker needs (WORKER_FLAGS): never one a worker refuses, nor `--input-type` (`-e`, as a check of the image runs it).
      worker = new Worker(this.#url, { execArgv: this.#execArgv, resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB } });
    } catch (error) {
      this.#cannotStart(codeOf(error));
      return;
    }
    const slot: Slot = { worker, ready: false, task: null, ended: false, cause: null };
    this.#slots.add(slot);
    // A worker holds the process open only while it has work; the hub's own listeners keep it running.
    worker.unref();
    worker.on('message', (message: { ready?: true; id?: number; ok?: boolean; result?: unknown; ms?: number; error?: { name: string; message: string } }) => {
      if (message.ready) {
        slot.ready = true;
        if (this.#failedStarts > 0) this.#startsAgain();
        if (this.#started) this.#fill();
        this.#dispatch();
        return;
      }
      const task = slot.task;
      if (!task || task.id !== message.id) return;
      clearTimeout(task.timer);
      slot.task = null;
      const elapsed = typeof message.ms === 'number' ? message.ms : 0;
      this.#stats.get(task.kind)!.busyMs += elapsed;
      this.#onTaskDuration?.(task.kind, elapsed);
      if (message.ok) {
        this.#stats.get(task.kind)!.done++;
        task.resolve(message.result);
      } else {
        this.#stats.get(task.kind)!.failed++;
        task.reject(new TaskError(message.error?.name ?? 'Error', message.error?.message ?? 'the task failed'));
      }
      this.#dispatch();
    });
    worker.on('messageerror', () => {
      const task = slot.task;
      if (!task) return;
      clearTimeout(task.timer);
      slot.task = null;
      this.#stats.get(task.kind)!.failed++;
      task.reject(new BusyError(task.kind, 'ended'));
      this.#dispatch();
    });
    // An error in the worker's own code outside a task, or its heap running out: 'exit' follows. Before
    // the worker was ready, it is the cause of a failed start, which #cannotStart logs.
    worker.on('error', (error: Error) => {
      if (slot.ready) this.#log(`workers.error ${codeOf(error)}`);
      else slot.cause ??= codeOf(error);
    });
    worker.on('exit', () => this.#ended(slot));
  }

  /**
   * A worker failed before it was ready. After three in a row what waits is refused and the pool waits
   * 5 seconds, after each further one twice as long as before, up to a minute. The log names each
   * cause once, and again at most once an hour while starts keep failing, never each try.
   */
  #cannotStart(code: string): void {
    this.#failedStarts++;
    const now = Date.now();
    const cause = this.#causes.get(code);
    if (!cause || now - cause.loggedAt >= CANNOT_START_LOG_MS) {
      this.#log(cause ? `workers.cannot-start ${code} (still: ${cause.since + 1} failed starts since its last line)` : `workers.cannot-start ${code}`);
      this.#causes.set(code, { loggedAt: now, since: 0 });
      this.#rowLogged = true;
    } else cause.since++;
    if (this.#failedStarts >= FAILED_STARTS_BEFORE_WAIT) {
      // A failure of a worker started before this wait began does not make the wait longer.
      if (now >= this.#nextStart) this.#nextStart = now + Math.min(START_WAIT_CAP_MS, START_WAIT_MS * 2 ** Math.min(this.#waits++, 16));
      // Nothing waits for a worker that does not come: what waits now is refused, and the next try is in a while.
      this.#refuseWaiting();
    }
  }

  /** A worker is ready after failed starts: the waits begin anew, and the log says so if it said they failed. */
  #startsAgain(): void {
    if (this.#rowLogged) this.#log(`workers.started again after ${this.#failedStarts} failed starts`);
    this.#failedStarts = 0;
    this.#waits = 0;
    this.#nextStart = 0;
    this.#rowLogged = false;
  }

  #refuseWaiting(): void {
    for (const queue of this.#waiting.values()) {
      for (const task of queue.splice(0)) {
        this.#stats.get(task.kind)!.failed++;
        task.reject(new BusyError(task.kind, 'ended'));
      }
    }
  }

  #timedOut(slot: Slot, id: number): void {
    const task = slot.task;
    if (!task || task.id !== id) return;
    slot.task = null;
    slot.ended = true;
    this.#stats.get(task.kind)!.timedOut++;
    this.#log(`workers.timeout ${task.kind} after ${this.#limits[task.kind].timeoutMs} ms: the worker is ended and replaced`);
    task.reject(new BusyError(task.kind, 'time'));
    // A thread cannot be interrupted: ending it is the only way to stop the work.
    void slot.worker.terminate().catch(() => {});
    this.#slots.delete(slot);
    this.#replace();
  }

  #ended(slot: Slot): void {
    if (!this.#slots.has(slot)) return;
    this.#slots.delete(slot);
    const wasReady = slot.ready;
    slot.ended = true;
    if (slot.task) {
      clearTimeout(slot.task.timer);
      this.#stats.get(slot.task.kind)!.failed++;
      this.#log(`workers.ended ${slot.task.kind}: the worker ended during its task and is replaced`);
      slot.task.reject(new BusyError(slot.task.kind, 'ended'));
      slot.task = null;
    }
    if (this.#closed) return;
    if (!wasReady) this.#cannotStart(slot.cause ?? 'exited');
    this.#replace();
  }

  #replace(): void {
    if (this.#closed) return;
    if (this.#started) this.#fill();
    this.#dispatch();
  }
}
