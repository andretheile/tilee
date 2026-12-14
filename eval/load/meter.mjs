// What one stage records: the main loop's delay of that stage alone (from the observer in the hub's
// process), the hub's memory and processor time over it, the hub's own report at its end (load.json:
// its loop over the last 10 minutes, its streams, runners and waiting work, the most of each seen
// during the stage), what the stand-ins saw per kind of request, the size of hub.sqlite and of the
// data folder, and how late the benchmark's own loop was (a busy benchmark would measure itself).

import fs from 'node:fs';
import path from 'node:path';
import { folderBytes } from './hub-process.mjs';
import { spread } from './stats.mjs';

const LOAD_POLL_MS = 5000;
const SAMPLE_MS = 10;

/** How late a timer due every 10 ms fires in this process: the hub's own measure (load.ts), for the benchmark. */
class LoopLag {
  constructor() {
    this.samples = [];
    this.expected = performance.now() + SAMPLE_MS;
    this.timer = setTimeout(this.tick, SAMPLE_MS);
  }

  tick = () => {
    const now = performance.now();
    this.samples.push(Math.max(0, now - this.expected));
    this.expected = now + SAMPLE_MS;
    this.timer = setTimeout(this.tick, SAMPLE_MS);
  };

  stop() {
    clearTimeout(this.timer);
    return spread(this.samples);
  }
}

/** hub.sqlite with its write-ahead log. */
export function sqliteBytes(dataDir) {
  let total = 0;
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      total += fs.statSync(path.join(dataDir, `hub.sqlite${suffix}`)).size;
    } catch {
      // Not there.
    }
  }
  return total;
}

/** The waiting work of the hub's report that is worth the most seen: triggers, and per kind of task. */
function peaks(report, into) {
  if (!report) return;
  into.triggers = Math.max(into.triggers ?? 0, report.triggers ?? 0);
  into.runners = Math.max(into.runners ?? 0, report.runners ?? 0);
  for (const [kind, t] of Object.entries(report.tasks ?? {})) into[`waiting.${kind}`] = Math.max(into[`waiting.${kind}`] ?? 0, t.waiting ?? 0);
}

export class StageMeter {
  /**
   * @param {import('./hub-process.mjs').HubProcess} hub
   * @param {import('./stats.mjs').Recorder} recorder the stand-ins' recorder, emptied for this stage
   */
  constructor(hub, dataDir, name, recorder) {
    this.hub = hub;
    this.dataDir = dataDir;
    this.name = name;
    this.recorder = recorder;
    recorder.reset();
    this.peaks = {};
    this.from = hub.observed(0).next;
    this.startedAt = Date.now();
    this.own = new LoopLag();
    this.poll = setInterval(() => peaks(hub.loadReport(), this.peaks), LOAD_POLL_MS);
  }

  /** The stage's record; `extra` is added as it is. */
  finish(extra = {}) {
    clearInterval(this.poll);
    const own = this.own.stop();
    const endedAt = Date.now();
    const lines = this.hub.observed(this.from).lines.filter((line) => line.at > this.startedAt && line.at <= endedAt + 1000);
    const lag = lines.flatMap((line) => line.lag);
    const first = lines[0];
    const last = lines.at(-1);
    const cpuMs = first && last && last !== first ? (last.cpuUser + last.cpuSystem - first.cpuUser - first.cpuSystem) / 1000 : null;
    const wallMs = first && last ? last.at - first.at : null;
    const report = this.hub.loadReport();
    peaks(report, this.peaks);
    return {
      name: this.name,
      seconds: Math.round((endedAt - this.startedAt) / 100) / 10,
      loop: lag.length ? { ...spread(lag), samples: lag.length } : null,
      memory: lines.length
        ? { rssStart: first.rss, rssEnd: last.rss, rssMax: Math.max(...lines.map((l) => l.rss)), heapEnd: last.heap, externalEnd: last.external }
        : null,
      // The share of one processor core the hub used over the stage (its workers included).
      cpu: cpuMs !== null && wallMs ? Math.round((cpuMs / wallMs) * 1000) / 1000 : null,
      hubReport: report ? { loop: report.loop, streams: report.streams, runners: report.runners, triggers: report.triggers, workers: report.workers, tasks: report.tasks, sleep: report.sleep, files: report.files } : null,
      peaks: this.peaks,
      requests: this.recorder.summary(),
      totals: this.recorder.totals(),
      sizes: { hubSqlite: sqliteBytes(this.dataDir), dataFolder: folderBytes(this.dataDir) },
      benchmarkLoop: { p99: own.p99, max: own.max },
      ...extra,
    };
  }
}
