// What one stage records: how long the hub let a question wait that needs nothing, its memory and its
// processor's time over the stage (watch.mjs), what the hub says of itself (the most that was connected and
// waited, and how long its own storage waited), what the stand-ins saw per kind of request, the size of
// hub.sqlite and of the data folder, and how late the benchmark's own loop was (a busy benchmark would
// measure itself).

import fs from 'node:fs';
import path from 'node:path';
import { folderBytes } from './hub-process.mjs';
import { spread, timesBetween } from './stats.mjs';

const SAMPLE_MS = 10;

/** How late a timer due every 10 ms fires in this process. */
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

/** The hub's own numbers of which a stage keeps the most that was seen. */
const PEAKS = {
  pages: 'tilee_sse_streams_open{bus="board"}',
  runners: 'tilee_runners_connected',
  triggers: 'tilee_triggers_waiting',
};

const most = (numbers) => (numbers.length > 0 ? Math.max(...numbers) : null);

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
    this.startedAt = Date.now();
    this.own = new LoopLag();
  }

  /** The stage's record; `extra` is added as it is. The stage ends with the call: what comes while the folder is measured is not in it. */
  async finish(extra = {}) {
    const own = this.own.stop();
    const endedAt = Date.now();
    const lines = this.hub.seen(this.startedAt);
    const waits = lines.flatMap((line) => line.waits);
    const measured = lines.filter((line) => line.rss !== null);
    const [first, last] = [measured[0], measured.at(-1)];
    const said = lines.filter((line) => line.own !== null);
    const totals = this.recorder.totals();
    // A hub that was started again counts its time from nothing.
    const cpuMs = first && last !== first && last.cpuMs >= first.cpuMs ? last.cpuMs - first.cpuMs : null;
    return {
      name: this.name,
      seconds: Math.round((endedAt - this.startedAt) / 100) / 10,
      wait: waits.length > 0 ? { ...spread(waits), samples: waits.length } : null,
      memory: first ? { rssStart: first.rss, rssEnd: last.rss, rssMax: most(measured.map((line) => line.rss)) } : null,
      // The share of one processor core the hub used over the stage, with the programs it started.
      cpu: cpuMs !== null ? Math.round((cpuMs / (last.at - first.at)) * 1000) / 1000 : null,
      peaks: Object.fromEntries(Object.entries(PEAKS).map(([what, name]) => [what, most(said.map((line) => line.own[name]).filter(Number.isFinite))])),
      storageWait: said.length > 1 ? timesBetween(said[0].own, said.at(-1).own, 'tilee_storage_wait_ms') : null,
      requests: this.recorder.summary(),
      totals,
      sizes: { hubSqlite: sqliteBytes(this.dataDir), dataFolder: await folderBytes(this.dataDir) },
      benchmarkLoop: { p99: own.p99, max: own.max },
      ...extra,
    };
  }
}
