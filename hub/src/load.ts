// What tells whether a limit of the hub is near, from the running hub:
// the main loop's delay over the last 10 minutes, the open streams, the runners, the triggers that
// wait, the index's and the mail's waiting work, and the work beside the main loop per kind.
//
// The hub measures its main loop itself: a timer due every 10 ms, and how late it fires. A request
// that holds the loop for 100 ms makes it fire about 100 ms late. The lateness of every minute is
// kept in a histogram, ten of them, so that the median, the 99th of 100 and the longest of the last
// 10 minutes are read without keeping a sample.
//
// `hub admin load` is a process of its own beside the hub: the hub writes these numbers to
// {DATA_DIR}/load.json every 10 seconds (written whole and then renamed, readable by the hub's own
// user only), and the command reads that file. The data volume is the hub's alone; nothing listens
// for it and no port or socket is opened for it. The hub also writes one such line to its log every
// hour and whenever the longest pause of a minute was over 200 ms. Nothing in it names an account:
// it holds counts and times.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHistogram, performance, type RecordableHistogram } from 'node:perf_hooks';
import { TASK_KINDS, type KindStats, type TaskKind } from './workers.ts';
import type { LaneStats } from './picture-lane.ts';
import type { GivenAnswers } from './given-files.ts';

export const LOAD_FILE = 'load.json';
/** How often the loop's timer is due. */
const SAMPLE_MS = 10;
/** The minutes the report looks back. */
const LOAD_MINUTES = 10;
/** How often the file is written. */
const LOAD_WRITE_MS = 10_000;
/** A file older than this was not written by a hub that runs (or its main loop was held all that time). */
const LOAD_STALE_MS = 30_000;
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
/** A minute whose longest pause is over this is logged. */
const SLOW_PAUSE_MS = 200;

/** The main loop's delay in milliseconds: the median, the 99th of 100 and the longest, over `minutes`. */
export interface LoopDelay {
  median: number;
  p99: number;
  max: number;
  minutes: number;
}

/** What the hub reads of its parts for a report; the counts of every account together. */
export interface LoadCounts {
  streams: { board: number; pages: number; public: number; admin: number };
  runners: number;
  triggers: number;
  /** Accounts the index has still to look at, and whether it works now; null without EMBED_URL. */
  index: { accounts: number; working: boolean } | null;
  /** Mails waiting or being sent; null while mail is not set up. */
  mail: number | null;
  workers: number;
  tasks: Record<TaskKind, KindStats>;
  /** The picture lane; null in local mode. */
  pictures: LaneStats | null;
  /** What `/f/` answered since the start; null in local mode. */
  files: GivenAnswers | null;
  /** How many workspaces are in each state; null without a provisioner. */
  sleep: { awake: number; falling_asleep: number; asleep: number; waking: number } | null;
}

interface LoadReport extends LoadCounts {
  at: string;
  loop: LoopDelay;
}

/** The main loop's delay, minute by minute (a named place of the hub's memory). */
export class LoopWatch {
  /** The last minutes, the current one last. */
  readonly #minutes: { start: number; histogram: RecordableHistogram }[] = [];
  readonly #onMinute: (maxMs: number) => void;
  #timer: NodeJS.Timeout | null = null;
  #expected = 0;

  /** `onMinute` hears the longest pause of every minute that ends. */
  constructor(onMinute: (maxMs: number) => void = () => {}) {
    this.#onMinute = onMinute;
  }

  start(): void {
    if (this.#timer) return;
    this.#expected = performance.now() + SAMPLE_MS;
    this.#timer = setTimeout(this.#tick, SAMPLE_MS);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }

  /** Records one lateness in milliseconds (the timer does; tests may too). */
  record(lateMs: number, at: number = performance.now()): void {
    let current = this.#minutes.at(-1);
    if (!current || at - current.start >= MINUTE_MS) {
      if (current) this.#onMinute(current.histogram.max / 1000);
      current = { start: at, histogram: createHistogram() };
      this.#minutes.push(current);
      if (this.#minutes.length > LOAD_MINUTES) this.#minutes.shift();
    }
    // In microseconds; a histogram takes whole numbers from 1.
    current.histogram.record(Math.max(1, Math.round(lateMs * 1000)));
  }

  /** Over the last 10 minutes (or since the start, when that is shorter). */
  delay(): LoopDelay {
    const all = createHistogram();
    for (const minute of this.#minutes) all.add(minute.histogram);
    const ms = (us: number) => Math.round(us / 10) / 100;
    return { median: all.count ? ms(all.percentile(50)) : 0, p99: all.count ? ms(all.percentile(99)) : 0, max: all.count ? ms(all.max) : 0, minutes: this.#minutes.length };
  }

  #tick = (): void => {
    const now = performance.now();
    this.record(Math.max(0, now - this.#expected), now);
    this.#expected = now + SAMPLE_MS;
    this.#timer = setTimeout(this.#tick, SAMPLE_MS);
    this.#timer.unref();
  };
}

interface LoadMonitorOptions {
  /** {DATA_DIR}/load.json */
  file: string;
  counts: () => LoadCounts;
  log: (line: string) => void;
}

/** The load report: the loop's watch, the file `hub admin load` reads, and the line in the log. */
export class LoadMonitor {
  readonly watch: LoopWatch;
  readonly #options: LoadMonitorOptions;
  #write: NodeJS.Timeout | null = null;
  #hourly: NodeJS.Timeout | null = null;
  #writing: Promise<void> | null = null;
  /** The last report made (every 10 seconds, and for the log), for what must not ask the database itself. */
  #last: LoadReport | null = null;

  constructor(options: LoadMonitorOptions) {
    this.#options = options;
    this.watch = new LoopWatch((maxMs) => {
      if (maxMs > SLOW_PAUSE_MS) this.#options.log(loadLine(this.report(), 'slow'));
    });
  }

  start(): void {
    if (this.#write) return;
    this.watch.start();
    this.#write = setInterval(() => void this.write(), LOAD_WRITE_MS);
    this.#write.unref();
    this.#hourly = setInterval(() => this.#options.log(loadLine(this.report(), 'hour')), HOUR_MS);
    this.#hourly.unref();
    void this.write();
  }

  async close(): Promise<void> {
    this.watch.stop();
    if (this.#write) clearInterval(this.#write);
    if (this.#hourly) clearInterval(this.#hourly);
    this.#write = null;
    this.#hourly = null;
    await this.#writing;
  }

  report(): LoadReport {
    this.#last = { at: new Date().toISOString(), loop: this.watch.delay(), ...this.#options.counts() };
    return this.#last;
  }

  /** The last report made, or null before the first (the hub's start makes one). */
  last(): LoadReport | null {
    return this.#last;
  }

  /**
   * Writes the report whole, then renames it into place, readable by the hub's own user only; makes
   * its folder first, which a hub on a new data folder may not have made yet.
   */
  write(): Promise<void> {
    if (this.#writing) return this.#writing;
    const file = this.#options.file;
    const temporary = `${file}.${process.pid}.tmp`;
    this.#writing = (async () => {
      try {
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.writeFile(temporary, `${JSON.stringify(this.report())}\n`, { mode: 0o600 });
        await fsp.rename(temporary, file);
      } catch (error) {
        this.#options.log(`load.write-failed ${(error as NodeJS.ErrnoException).code ?? (error as Error).name}`);
        await fsp.rm(temporary, { force: true }).catch(() => {});
      } finally {
        this.#writing = null;
      }
    })();
    return this.#writing;
  }
}

/** The report in one line of the log: `load.hour` every hour, `load.slow` after a minute with a pause over 200 ms. */
export function loadLine(report: LoadReport, why: 'hour' | 'slow'): string {
  const tasks = TASK_KINDS.map((kind) => `${kind}=${report.tasks[kind].waiting}/${report.tasks[kind].running}`).join(' ');
  const ended = TASK_KINDS.reduce((sum, kind) => sum + report.tasks[kind].timedOut, 0);
  const refused = TASK_KINDS.reduce((sum, kind) => sum + report.tasks[kind].refused, 0);
  return (
    `load.${why} loop_ms=${report.loop.median}/${report.loop.p99}/${report.loop.max} over=${report.loop.minutes}min` +
    ` streams=${report.streams.board} pages=${report.streams.pages} public=${report.streams.public} runners=${report.runners} triggers=${report.triggers}` +
    ` index=${report.index ? report.index.accounts : '-'} mail=${report.mail ?? '-'} workers=${report.workers} ${tasks} refused=${refused} ended=${ended}` +
    (report.sleep ? ` awake=${report.sleep.awake} asleep=${report.sleep.asleep} waking=${report.sleep.waking} falling_asleep=${report.sleep.falling_asleep}` : '')
  );
}

/** The last report the running hub wrote, or null when there is none (or it cannot be read). */
function readLoadReport(dataDir: string): LoadReport | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dataDir, LOAD_FILE), 'utf8')) as LoadReport;
    return parsed && typeof parsed.at === 'string' && parsed.loop && parsed.tasks ? parsed : null;
  } catch {
    return null;
  }
}

/** `hub admin load`: the running hub's last report, as lines. Returns the exit code: 0, or 1 without a recent report. */
export function printLoad(dataDir: string, out: (line: string) => void, now: number = Date.now()): number {
  const report = readLoadReport(dataDir);
  if (!report) {
    out(`The hub has not written its load in ${dataDir} (it writes ${LOAD_FILE} every ${LOAD_WRITE_MS / 1000} seconds while it runs): it is not running, or not this hub's data.`);
    return 1;
  }
  const age = Math.max(0, Math.round((now - Date.parse(report.at)) / 1000));
  const stale = now - Date.parse(report.at) > LOAD_STALE_MS;
  out(
    stale
      ? `The hub's last load is ${age} seconds old: the hub is not running, or its main loop has been held all that time. As it was then:`
      : `The hub's load, ${age} seconds ago:`,
  );
  const loop = report.loop;
  out(`  Main loop      delay median ${loop.median} ms, 99th of 100 ${loop.p99} ms, longest ${loop.max} ms (over the last ${loop.minutes} ${loop.minutes === 1 ? 'minute' : 'minutes'})`);
  out(`  Open streams   ${report.streams.board} of boards, ${report.streams.pages} of pages, ${report.streams.public} of public links, ${report.streams.admin} of administrators`);
  out(`  Runners        ${report.runners} connected`);
  out(`  Triggers       ${report.triggers} waiting for an answer`);
  out(`  Index          ${report.index ? `${report.index.accounts} ${report.index.accounts === 1 ? 'account' : 'accounts'} waiting${report.index.working ? ', working' : ''}` : 'not set up (no EMBED_URL)'}`);
  out(`  Mail           ${report.mail === null ? 'not set up' : `${report.mail} waiting`}`);
  if (report.sleep) out(`  Workspaces     ${report.sleep.awake} awake, ${report.sleep.asleep} asleep, ${report.sleep.waking} waking, ${report.sleep.falling_asleep} falling asleep`);
  out(`  Workers        ${report.workers}; per kind waiting / running, and since the start: done, refused (too many waiting), ended (too long), failed`);
  for (const kind of TASK_KINDS) {
    const t = report.tasks[kind];
    if (!t) continue;
    out(`    ${kind.padEnd(14)} ${t.waiting} / ${t.running}   ${t.done} done, ${t.refused} refused, ${t.timedOut} ended, ${t.failed} failed`);
  }
  const p = report.pictures;
  if (p) {
    const decoder = p.available === null ? 'not asked yet' : p.available ? `ready (${p.decoder})` : 'cannot be started: pictures are kept as downloads, and refused for widgets';
    out(`  Pictures       ${p.waiting} waiting / ${p.drawing} drawn; since the start: ${p.done} done, ${p.refused} refused, ${p.timedOut} ended (time), ${p.memory} ended (memory), ${p.failed} failed; decoder ${decoder}`);
  }
  const f = report.files;
  if (f) out(`  Given files    since the start: ${f.served} served, ${f.notValid} refused (not valid), ${f.notFound} refused (not there), ${f.tooMany} refused (too many)`);
  return stale ? 1 : 0;
}
