// The allowance: one limit per workspace for the file space and the database
// together, set when the workspace is made (BOARD_ALLOWANCE, from BOARD_WS_ALLOWANCE in
// scripts/add-workspace; 8 GB by default). It is a limit the runner keeps, not the file system: it
// measures, reports, tells every script and job before it starts (BOARD_USAGE), refuses a job and
// does not start a refresh script that declares that it writes files ("files": true) while the
// workspace is over. A program that is already running is not stopped, and nothing stops a write.
//
// Measuring:
//   - The database's size (pg_database_size) is cheap and asked every minute.
//   - The file space is walked (board_exec.py du, as runner, in the group files; no link followed,
//     no recursion, at most 2 million entries and 256 folders deep): once at the start, after every
//     job and after a run's attached files were written (each counts at once), and
//     every 10 minutes while something that writes it has run since (a builder run, a script, a
//     job), never more often than every 10 minutes otherwise; a walk that takes long makes the next
//     one wait longer (20 times its own time).
//   - What the runner cannot look into (a folder closed to the group files, a tree too deep or too
//     large) is not counted, and the workspace counts as over its allowance until it can: otherwise
//     a folder of mode 700 would hide any amount from the limit. bin/board files says where.
//
// Reporting: PUT /api/workspace/usage with { files, database, limit, over } at the start, every 10
// minutes while something changed, and at once when `over` changes. A report that could not measure
// the database (it was not answering yet, as right after a start, which every wake of a sleeping
// workspace is) is followed by one as soon as it can: its size is asked every 5 seconds for the next
// 2 minutes, every minute after that, and reported as soon as it is known.

import { plain, say, type Sentence } from './said.ts';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { EXEC_SCRIPT } from './exec.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';

export interface Usage {
  files: number;
  database: number;
  /** False while the workspace has no database yet; left out otherwise. */
  databasePresent?: boolean;
  limit: number;
  over: boolean;
}

export interface FilesMeasure {
  bytes: number;
  entries: number;
  unreadable: number;
  examples: string[];
  truncated: string | null;
}

interface UsageView extends Usage {
  /** When the file space was last walked; null before the first walk. */
  measuredAt: string | null;
  /** Whether there is a file space: `ready`, `missing` (no volume), `not-prepared`. */
  filesState: string;
  /** Where the runner could not look (counts as over). */
  unmeasured: { folders: number; examples: string[]; truncated: string | null };
}

export const DEFAULT_ALLOWANCE = 8 * 1024 ** 3;

/** "8g", "500M", "1073741824": bytes, or null. */
export function parseAllowance(text: string | undefined): number | null {
  if (text === undefined || !text.trim()) return null;
  const m = /^(\d+(?:\.\d+)?)\s*([kmgt]?)(?:i?b)?$/i.exec(text.trim());
  if (!m) return null;
  const unit = { '': 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4 }[m[2]!.toLowerCase() as '' | 'k' | 'm' | 'g' | 't'];
  const bytes = Math.round(Number(m[1]) * unit);
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
}

/** Whether `path` is a mount point (the file space is a volume of its own). */
export function isMounted(path: string, mountinfo = '/proc/self/mountinfo'): boolean {
  try {
    return fs.readFileSync(mountinfo, 'utf8').split('\n').some((line) => line.split(' ')[4] === path);
  } catch {
    return false;
  }
}

/** The walk, as a program of its own (Python reads a big tree faster, and apart from the runner). */
export function walkFiles(dir: string, python = process.env.BOARD_PYTHON ?? (fs.existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3'), timeoutMs = 5 * 60_000): Promise<FilesMeasure> {
  return new Promise((resolve, reject) => {
    const child = spawn(python, ['-I', EXEC_SCRIPT, 'du', dir], { cwd: '/', env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (c: string) => (out += c));
    child.stderr.setEncoding('utf8').on('data', (c: string) => (err += c));
    child.on('error', reject);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (signal === 'SIGKILL') return resolve({ bytes: 0, entries: 0, unreadable: 0, examples: [], truncated: `the walk took longer than ${Math.round(timeoutMs / 1000)} seconds` });
      try {
        const r = JSON.parse(out) as FilesMeasure;
        resolve({ bytes: Number(r.bytes) || 0, entries: Number(r.entries) || 0, unreadable: Number(r.unreadable) || 0, examples: Array.isArray(r.examples) ? r.examples.slice(0, 5).map(String) : [], truncated: r.truncated ? String(r.truncated) : null });
      } catch {
        reject(new Error(err.trim() || `the walk of ${dir} failed (exit ${code})`));
      }
    });
  });
}

export interface AllowanceTimings {
  /** The first measurement after the start. */
  firstMs: number;
  /** The database's size. */
  databaseEveryMs: number;
  /** The database's size while a report went without it, for `databaseRetryForMs` after that report. */
  databaseRetryMs: number;
  databaseRetryForMs: number;
  /** The file space while something wrote it, and the report while something changed. */
  filesEveryMs: number;
  reportEveryMs: number;
}

const DEFAULT_ALLOWANCE_TIMINGS: AllowanceTimings = { firstMs: 0, databaseEveryMs: 60_000, databaseRetryMs: 5_000, databaseRetryForMs: 2 * 60_000, filesEveryMs: 10 * 60_000, reportEveryMs: 10 * 60_000 };

interface AllowanceOptions {
  limit: number;
  /** The file space, or null when there is none (its state says why). */
  filesDir: string | null;
  filesState: string;
  walk: (dir: string) => Promise<FilesMeasure>;
  databaseSize: () => Promise<number | null>;
  /** Whether the workspace currently has a database (false while absent). */
  databasePresent?: () => boolean;
  report: (usage: Usage) => Promise<unknown>;
  /** The first measurement waits for this (the database's start, up to a limit). */
  before?: () => Promise<unknown>;
  log: Logger;
  timings?: Partial<AllowanceTimings>;
}

export class Allowance {
  private readonly opts: AllowanceOptions;
  private readonly timings: AllowanceTimings;
  private files = 0;
  /** The sizes of the files the runner wrote since the walk that last began. */
  private uploaded: number[] = [];
  private database = 0;
  /** Whether the database's size was measured at its last asking (it answered). */
  private databaseKnown = false;
  /** When a report went out without the database's size (null: none did); the next one goes as soon as it is known. */
  private databaseOwed: number | null = null;
  private databaseTimer: ReturnType<typeof setTimeout> | null = null;
  private measured: FilesMeasure | null = null;
  private measuredAt: number | null = null;
  private lastWalkMs = 0;
  private dirty = true;
  private reported: Usage | null = null;
  private reportedAt = 0;
  private timers: Array<ReturnType<typeof setInterval> | ReturnType<typeof setTimeout>> = [];
  private walking: Promise<void> | null = null;
  private stopped = false;
  private readonly listeners: Array<(usage: Usage) => void> = [];
  private firstDone!: () => void;
  /** Resolves once the first measurement is done: scripts and jobs start only then. */
  readonly measuredOnce: Promise<void> = new Promise((resolve) => {
    this.firstDone = resolve;
  });

  constructor(opts: AllowanceOptions) {
    this.opts = opts;
    this.timings = { ...DEFAULT_ALLOWANCE_TIMINGS, ...opts.timings };
  }

  start(): void {
    const first = setTimeout(
      () =>
        void (this.opts.before?.() ?? Promise.resolve())
          .then(() => this.measureAll())
          .finally(() => {
            this.firstDone();
            this.scheduleDatabase();
          }),
      this.timings.firstMs,
    );
    const files = setInterval(() => {
      if (this.dirty && Date.now() - (this.measuredAt ?? 0) >= this.walkGap() - 1000) void this.measureFiles().then(() => this.maybeReport());
      else void this.maybeReport();
    }, Math.min(this.timings.filesEveryMs, this.timings.reportEveryMs));
    for (const t of [first, files]) (t as { unref?: () => void }).unref?.();
    this.timers.push(first, files);
  }

  /**
   * The database's size every minute; every 5 seconds while a report went without it, so
   * that the hub has it moments after the database answers.
   */
  private scheduleDatabase(): void {
    if (this.stopped) return;
    if (this.databaseTimer) clearTimeout(this.databaseTimer);
    this.databaseTimer = setTimeout(() => {
      this.databaseTimer = null;
      void this.measureDatabase()
        .then(() => this.maybeReport())
        .finally(() => this.scheduleDatabase());
    }, this.databaseOwed !== null && Date.now() - this.databaseOwed < this.timings.databaseRetryForMs ? Math.min(this.timings.databaseRetryMs, this.timings.databaseEveryMs) : this.timings.databaseEveryMs);
    (this.databaseTimer as { unref?: () => void }).unref?.();
  }

  stop(): void {
    this.stopped = true;
    this.firstDone();
    for (const t of this.timers) clearTimeout(t as ReturnType<typeof setTimeout>);
    this.timers = [];
    if (this.databaseTimer) clearTimeout(this.databaseTimer);
    this.databaseTimer = null;
  }

  /** Called whenever what is measured changed: `fn` hears the new use. */
  onChange(fn: (usage: Usage) => void): void {
    this.listeners.push(fn);
  }

  /** Something that writes the file space ran (a builder run, a script). */
  touch(): void {
    this.dirty = true;
  }

  /** A job has ended: the file space is walked now (jobs are long, so this is never often). */
  afterJob(): Promise<void> {
    this.dirty = true;
    return this.measureFiles().then(() => this.measureDatabase()).then(() => this.maybeReport());
  }

  /**
   * The runner wrote a file the user attached. It counts at once, until a walk that
   * began after it was written has measured the file space (one that was going may not have seen it).
   */
  added(bytes: number): void {
    this.uploaded.push(bytes);
    this.dirty = true;
    void this.maybeReport();
  }

  /** A run's attached files are written; the file space is walked now, as after a job. */
  async afterUploads(): Promise<void> {
    if (this.walking) await this.walking;
    return this.afterJob();
  }

  private walkGap(): number {
    return Math.max(this.timings.filesEveryMs, 20 * this.lastWalkMs);
  }

  /** Not counted, so the workspace counts as over: what the runner could not look into. */
  private get hidden(): boolean {
    return Boolean(this.measured && (this.measured.unreadable > 0 || this.measured.truncated));
  }

  get current(): Usage {
    const files = this.files + this.uploaded.reduce((sum, n) => sum + n, 0);
    const present = this.opts.databasePresent ? this.opts.databasePresent() : undefined;
    const database = present === false ? 0 : this.database;
    const over = files + database > this.opts.limit || this.hidden;
    return { files, database, ...(present === false ? { databasePresent: false } : {}), limit: this.opts.limit, over };
  }

  /** Re-measures database size and reports immediately when DB presence changes (absent <-> ready). */
  async refreshDatabase(): Promise<void> {
    if (this.stopped) return;
    await this.measureDatabase();
    await this.maybeReport(true);
  }

  view(): UsageView {
    return {
      ...this.current,
      measuredAt: this.measuredAt === null ? null : new Date(this.measuredAt).toISOString(),
      filesState: this.opts.filesState,
      unmeasured: { folders: this.measured?.unreadable ?? 0, examples: this.measured?.examples ?? [], truncated: this.measured?.truncated ?? null },
    };
  }

  /** BOARD_USAGE for a script or job: what it is told before it starts. */
  env(): Record<string, string> {
    const u = this.current;
    return { BOARD_USAGE: JSON.stringify(u), ...(u.over ? { BOARD_OVER_ALLOWANCE: '1' } : {}), ...(this.opts.filesDir ? { BOARD_FILES: this.opts.filesDir } : {}) };
  }

  /**
   * What is left of the allowance now, by the last measurement and what the runner
   * wrote since (none while the workspace counts as over): a file is kept only within it.
   */
  left(): number {
    const u = this.current;
    return u.over ? 0 : Math.max(0, u.limit - u.files - u.database);
  }

  /** Why a program that writes the file space or the database is not started now, or null. */
  refusal(): string | null {
    return this.refusalSentence()?.text ?? null;
  }

  /** `refusal` with the code of its sentence, where it has one. */
  refusalSentence(): Sentence | null {
    const u = this.current;
    if (!u.over) return null;
    if (!this.hidden) return say('allowance.over', { files: formatBytes(u.files), database: formatBytes(u.database), limit: formatBytes(u.limit) });
    const why = this.hidden
      ? `the runner cannot look into everything in ${this.opts.filesDir ?? 'the file space'} (${this.measured?.truncated ?? `${this.measured?.unreadable} folder(s) closed to it, such as ${this.measured?.examples[0] ?? '?'}`}), and what it cannot measure counts as over`
      : `files ${formatBytes(u.files)} and database ${formatBytes(u.database)} are together more than its allowance of ${formatBytes(u.limit)}`;
    // said-ignore: what the runner cannot look into holds parts of a sentence (a count, an example), so it is said as it is
    return plain(`The workspace is over its allowance: ${why}. Delete files in /files or rows in the database (bin/board files shows the use), or raise the allowance: on a server its administrator can, on your own computer BOARD_WS_ALLOWANCE in .env.workspace sets it.`);
  }

  async measureAll(): Promise<void> {
    await this.measureFiles();
    await this.measureDatabase();
    await this.maybeReport(true);
  }

  private measureFiles(): Promise<void> {
    if (this.walking) return this.walking;
    const dir = this.opts.filesDir;
    this.walking = (async () => {
      if (!dir || this.stopped) return;
      const started = Date.now();
      const counted = this.uploaded.length;
      this.dirty = false;
      try {
        const m = await this.opts.walk(dir);
        this.measured = m;
        this.files = m.bytes;
        this.uploaded.splice(0, counted);
        this.measuredAt = Date.now();
        this.lastWalkMs = Date.now() - started;
        if (m.unreadable || m.truncated) this.opts.log.warn('usage.unmeasured', { folders: m.unreadable, example: m.examples[0], truncated: m.truncated ?? undefined, effect: 'counts as over the allowance' });
      } catch (error) {
        this.dirty = true;
        this.opts.log.warn('usage.walk-failed', { error: errorText(error) });
      }
    })().finally(() => {
      this.walking = null;
    });
    return this.walking;
  }

  private async measureDatabase(): Promise<void> {
    const size = await this.opts.databaseSize().catch(() => null);
    this.databaseKnown = size !== null;
    if (size !== null) this.database = size;
  }

  private async maybeReport(force = false): Promise<void> {
    if (this.stopped) return;
    const u = this.current;
    const last = this.reported;
    const changed = !last || last.files !== u.files || last.database !== u.database || last.databasePresent !== u.databasePresent || last.limit !== u.limit || last.over !== u.over;
    if (changed) for (const fn of this.listeners) fn(u);
    // The database's size, once it is known, after a report that went without it.
    const owed = this.databaseOwed !== null && this.databaseKnown;
    const presenceChanged = last !== null && last.databasePresent !== u.databasePresent;
    const due = force || owed || presenceChanged || !last || last.over !== u.over || (changed && Date.now() - this.reportedAt >= this.timings.reportEveryMs);
    if (!due) return;
    if (last && last.over !== u.over) this.opts.log.warn('usage.over-changed', { over: u.over, files: u.files, database: u.database, limit: u.limit });
    const withDatabase = this.databaseKnown;
    try {
      await this.opts.report(u);
      this.reported = u;
      this.reportedAt = Date.now();
      this.databaseOwed = withDatabase ? null : (this.databaseOwed ?? Date.now());
    } catch (error) {
      this.opts.log.warn('usage.report-failed', { error: errorText(error) });
    }
  }
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
