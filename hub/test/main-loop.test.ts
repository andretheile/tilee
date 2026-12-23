// Each kind of heavy work that the hub runs beside its main loop, with the largest input the hub
// accepts, while the main loop's longest pause is measured: at most 50 ms, and another account's
// small request is answered meanwhile. In the hub as the tests start it (in this process, so that
// its main loop is the one measured).
//
// The test machine is shared, and a busy machine holds the main loop too: its thread waits for a
// processor, or for the collector's helper threads, which wait for one themselves. That is not the
// hub's pause, and a test that failed whenever the machine is busy would soon be ignored. So what
// is judged is the hub's own work in a turn of the loop: for every turn (the time between two runs
// of a timer due every millisecond), the processor time the main thread spent in it
// (process.threadCpuUsage), the computing that must stay off the loop. The longest turn by the
// clock, and by the clock less the time the thread waited for a processor (Linux counts it,
// /proc/thread-self/schedstat), are printed beside it, with "machine busy" when the clock saw much
// more. What the thread waits for without computing (the disk under SQLite's writes, the
// collector's helper threads) is in the second of these and not in what is judged: what must stay
// off the loop is computing. A slower processor, or one shared with another thread of the machine,
// computes the same turn longer too: so before each try the machine's pace is taken (pace(), a fixed
// piece of the kind of computing a turn does, by the main thread's processor time, the best of five
// rounds), and a pause is judged as it would be on the machine on which the limit was set
// (PACE_MS), never as less than it was measured. Each kind is also tried up to three times and the
// best try counts.
// What the work itself would cost the loop is measured too, and must fail the test when the work
// runs there: the main thread's processor time while the kind's work runs is compared with the time
// the workers spent on it, and the pool must have done the work in a worker. With
// MAIN_LOOP_INLINE=1 the hub runs every task on its main loop (HubOptions.workersInline): then
// every test here fails, also on a quiet machine, and the lines it prints are the numbers without
// workers.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance, PerformanceObserver } from 'node:perf_hooks';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { MAX_STREAMS_PER_USER } from '../src/session-streams.ts';
import { native } from '../src/native.ts';
import type { TaskKind } from '../src/workers.ts';
import { standIn, type StandIn } from './embed-stand-in.ts';
import { removeTempDirs, waitFor } from './helpers.ts';
import { createWorld, REPORT, type World } from './world.ts';

const PAUSE_LIMIT_MS = 50;
/**
 * What pace() takes on the quiet machine on which the limit and the sizes of these tests were set
 * (the events test computes about 41 ms in its longest turn there, 120 ms and more on the main loop).
 */
const PACE_MS = 7;
const TRIES = 3;
const INLINE = process.env.MAIN_LOOP_INLINE === '1';
const EMBED_URL = 'http://board-embed:8080';

let world: World | null = null;
let service: StandIn;
afterEach(async () => {
  await world?.close();
  world = null;
});
afterAll(removeTempDirs);

async function setUp(embed = false): Promise<World> {
  service = standIn();
  world = await createWorld({
    routineTickMs: 0,
    triggerTimeoutMs: 60_000,
    workersInline: INLINE,
    ...(embed ? { config: { embedUrl: EMBED_URL }, embedFetch: service.fetch, embedTimers: false } : {}),
  });
  world.addUser('alice');
  world.addUser('bob');
  // Started as the hub starts them, so that a worker's own start is not in what is measured.
  world.hub.context.workers.start();
  // The first rounds of pace() run while the heap grows to the size of the work: not the machine's pace.
  pace();
  return world;
}

/** The time the main thread waited for a processor, in milliseconds, or null where the system does not count it. */
function waited(fd: number | null): number | null {
  if (fd === null) return null;
  const buffer = Buffer.alloc(128);
  const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
  const wait = Number(buffer.toString('latin1', 0, read).trim().split(/\s+/)[1]);
  return Number.isFinite(wait) ? wait / 1e6 : null;
}

/** The main thread's processor time so far, in milliseconds. */
function computed(): number {
  const used = process.threadCpuUsage();
  return (used.user + used.system) / 1000;
}

/** A run's batch of 1,000 activity lines, as the runner sends them: what pace() writes and reads. */
const PACE_SAMPLE = (() => {
  const values = (count: number, inner = 0): Record<string, unknown> =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`v${i}`, i < inner ? { code: 'run.part', values: values(20) } : `the board's file ${i}, ok`]));
  const detail = values(20, 2);
  return Array.from({ length: 1000 }, (_, i) => ({ type: 'activity', label: `Step ${i} of the run`, labelSaid: { code: 'run.reading', values: detail } }));
})();

/**
 * The machine's pace now: the main thread's processor time, in milliseconds, for writing 2 MB of
 * events as JSON, encoding, decoding and reading them back (what a turn of the loop does most), the
 * best of five rounds. It grows with a slower processor and with one that another thread shares, as
 * a turn's computing does, and not with anything the hub does.
 */
function pace(): number {
  let best = Infinity;
  for (let round = 0; round < 5; round++) {
    const started = computed();
    const back = JSON.parse(new TextDecoder().decode(new TextEncoder().encode(JSON.stringify(PACE_SAMPLE)))) as unknown[];
    best = Math.min(best, computed() - started);
    expect(back).toHaveLength(PACE_SAMPLE.length);
  }
  return best;
}

/**
 * Watches the turns of the main loop by a timer due every millisecond: the most the main thread
 * computed in one turn, which is judged, and the longest turn by the clock and by the clock less the
 * time the thread waited for a processor.
 */
function watchTurns(): { stop(): { cpuMs: number; wallMs: number; readyMs: number; gcMs: number } } {
  // The collector's longest pause on the main thread, for the report: it is in the computing.
  let gcMs = 0;
  const collector = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) gcMs = Math.max(gcMs, entry.duration);
  });
  collector.observe({ entryTypes: ['gc'] });
  let fd: number | null = null;
  try {
    fd = fs.openSync('/proc/thread-self/schedstat', 'r');
  } catch {
    fd = null;
  }
  let last = { at: performance.now(), cpu: computed(), wait: waited(fd) };
  let cpuMs = 0;
  let wallMs = 0;
  let readyMs = 0;
  const timer = setInterval(() => {
    const now = { at: performance.now(), cpu: computed(), wait: waited(fd) };
    const wall = now.at - last.at;
    cpuMs = Math.max(cpuMs, now.cpu - last.cpu);
    wallMs = Math.max(wallMs, wall);
    readyMs = Math.max(readyMs, now.wait !== null && last.wait !== null ? wall - (now.wait - last.wait) : wall);
    last = now;
  }, 1);
  return {
    stop() {
      clearInterval(timer);
      if (fd !== null) fs.closeSync(fd);
      for (const entry of collector.takeRecords()) gcMs = Math.max(gcMs, entry.duration);
      collector.disconnect();
      return { cpuMs, wallMs, readyMs, gcMs };
    },
  };
}

interface Try {
  /** The most the main thread computed in one turn of the loop (watchTurns). */
  pauseMs: number;
  /** The machine's pace just before (pace()), and the pause at the pace of PACE_MS, which is judged. */
  paceMs: number;
  judgedMs: number;
  /** The longest turn by the clock, and by the clock less the time the thread waited for a processor. */
  wallMs: number;
  readyMs: number;
  /** The collector's longest pause meanwhile. */
  gcMs: number;
  /** Bob's requests answered while the heavy work ran, and the longest of them. */
  answered: number;
  slowestMs: number;
  heavyMs: number;
}

interface Watched {
  best: Try;
  tries: number;
}

interface Measured extends Watched {
  /** The main thread's processor time while the heavy work ran once more, without bob's requests. */
  mainBusyMs: number;
  /** What the workers spent on that run, and how many tasks of the kind a worker did. */
  workerBusyMs: number;
  doneInWorker: number;
}

/** Runs `heavy` while bob asks a small request again and again, and measures the main loop meanwhile. */
async function once(w: World, heavy: () => Promise<void>): Promise<Try> {
  let running = true;
  let answered = 0;
  let slowestMs = 0;
  const paceMs = pace();
  const turns = watchTurns();
  // Its timer runs once before the work, so that a pause at the very start is measured too.
  await new Promise((resolve) => setTimeout(resolve, 5));
  const started = performance.now();
  const small = (async () => {
    while (running) {
      const asked = performance.now();
      const res = await w.request('GET', '/api/me', { as: 'bob' });
      expect(res.status).toBe(200);
      await res.text();
      if (running) {
        answered++;
        slowestMs = Math.max(slowestMs, performance.now() - asked);
      }
      await new Promise((resolve) => setTimeout(resolve, 3));
    }
  })();
  try {
    await heavy();
  } finally {
    running = false;
  }
  const heavyMs = performance.now() - started;
  // A turn is measured only once the timer ran after it: one turn more, so that the last one is in.
  await new Promise((resolve) => setTimeout(resolve, 5));
  const seen = turns.stop();
  await small;
  const judgedMs = seen.cpuMs * Math.min(1, PACE_MS / paceMs);
  return { pauseMs: seen.cpuMs, paceMs, judgedMs, wallMs: seen.wallMs, readyMs: seen.readyMs, gcMs: seen.gcMs, answered, slowestMs, heavyMs };
}

/**
 * The best of up to three tries with bob's requests: noise on a shared machine makes a try worse, never
 * better, and the work itself on the main loop makes every try fail.
 */
async function watch(w: World, heavy: () => Promise<void>): Promise<Watched> {
  let best: Try | null = null;
  let tries = 0;
  while (tries < TRIES && (best === null || best.judgedMs > PAUSE_LIMIT_MS || best.answered === 0)) {
    tries++;
    const t = await once(w, heavy);
    if (best === null || t.judgedMs < best.judgedMs) best = t;
  }
  return { best: best!, tries };
}

/** The pause (`watch`), then the best of up to three tries without bob's requests: the busy times; one try when `busy` is false. */
async function measure(w: World, kind: TaskKind, heavy: () => Promise<void>, busy = true): Promise<Measured> {
  const watched = await watch(w, heavy);
  let times: { mainBusyMs: number; workerBusyMs: number; doneInWorker: number } | null = null;
  for (let i = 0; i < (busy ? TRIES : 1) && (times === null || times.mainBusyMs >= 0.5 * times.workerBusyMs); i++) {
    const before = w.hub.context.workers.stats()[kind];
    const cpu = computed();
    await heavy();
    const used = computed() - cpu;
    const after = w.hub.context.workers.stats()[kind];
    const t = { mainBusyMs: used, workerBusyMs: after.busyMs - before.busyMs, doneInWorker: after.done - before.done };
    if (times === null || t.mainBusyMs / Math.max(t.workerBusyMs, 0.001) < times.mainBusyMs / Math.max(times.workerBusyMs, 0.001)) times = t;
  }
  return { ...watched, ...times! };
}

function report(kind: string, input: string, m: Watched & Partial<Measured>): void {
  console.log(
    `main loop: ${kind} (${input}): longest pause ${m.best.pauseMs.toFixed(1)} ms of computing, ${m.best.judgedMs.toFixed(1)} ms at the pace of the limit (pace ${m.best.paceMs.toFixed(2)} ms; best of ${m.tries}; the longest turn by the clock ${m.best.wallMs.toFixed(1)} ms, ` +
      `without waiting for a processor ${m.best.readyMs.toFixed(1)} ms${m.best.wallMs - m.best.pauseMs > 15 ? ', machine busy' : ''}; the collector's longest ${m.best.gcMs.toFixed(1)} ms), ` +
      `${m.best.answered} small requests answered meanwhile ` +
      `(slowest ${m.best.slowestMs.toFixed(1)} ms) during ${m.best.heavyMs.toFixed(0)} ms` +
      (m.mainBusyMs === undefined || m.workerBusyMs === undefined
        ? ''
        : `; main loop busy ${m.mainBusyMs.toFixed(1)} ms, ${INLINE ? 'on the main loop' : 'in the workers'} ${m.workerBusyMs.toFixed(1)} ms${INLINE ? ' (MAIN_LOOP_INLINE)' : ''}`),
  );
}

/** The pause's limit and another account's answer. */
function expectFree(m: Watched): void {
  expect(m.best.judgedMs, "the main loop's longest pause: its computing in one turn, at the pace of the limit").toBeLessThanOrEqual(PAUSE_LIMIT_MS);
  expect(m.best.answered, "another account's small request answered while the work ran").toBeGreaterThan(0);
}

/** The same, and what shows that the work ran beside the loop: the pool did it, and the loop was busy for much less than the work took. */
function expectBeside(m: Measured, options: { busy?: boolean } = {}): void {
  expectFree(m);
  expect(m.doneInWorker, 'done by a worker').toBeGreaterThan(0);
  if (options.busy !== false) expect(m.mainBusyMs, "the main thread's processor time, against the workers' time on the same work").toBeLessThan(0.5 * m.workerBusyMs);
}

const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

/** A widget.json of 1 MB of fields the hub's check does not know: what costs the validation of a snapshot most. */
const WIDE = (() => {
  const fields: string[] = [];
  for (let i = 0, length = 0; length < 1_000_000 - 100; i++) {
    const field = `"k${i}":${i}`;
    fields.push(field);
    length += field.length + 1;
  }
  return `{"version":1,"title":"Wide","size":{"w":4,"h":3},${fields.join(',')}}`;
})();
const raw = (body: Uint8Array) => ({ raw: body, headers: { 'content-type': 'application/json' } });

describe('the main loop while the heavy work runs', () => {
  it('judging a prepared copy: 512 KB of files and the owner\'s data of 1 MB, chosen so that the scan uses its budget', { timeout: 120_000 }, async () => {
    const w = await setUp();
    // A copy at the size limit of a prepared copy: every 12 characters of the files begin a string of the data.
    const starts = Array.from({ length: 42_000 }, (_, i) => `k${i.toString(36).padStart(11, '0')}`);
    const text = starts.join('');
    const manifest = { version: 1, title: 'Tally', size: { w: 3, h: 2 }, dataVersion: 1, refresh: { command: './refresh.mjs', every: '1h' }, connect: { command: './connect.mjs', title: 'Connect' } };
    const files = [
      { path: 'index.html', content: text.slice(0, 250_000) },
      { path: 'widget.json', content: JSON.stringify(manifest) },
      { path: 'example.json', content: '{ "count": 3 }' },
      { path: 'refresh.mjs', content: text.slice(250_000, 380_000) },
      { path: 'connect.mjs', content: text.slice(380_000, 500_000) },
    ];
    expect(files.reduce((n, f) => n + f.content.length, 0)).toBeLessThanOrEqual(512 * 1024);
    expect((await w.api('PUT', '/api/workspace/offers/slow', { token: 'alice', body: { commit: 'abc1234', files, problems: [], hash: 'a'.repeat(64) } })).status).toBe(200);
    const data = starts.map((s) => `${s}~data`);
    let version = 0;
    // Each judgment with another version of the data, so that none is answered from what was kept.
    const judge = async () => {
      await w.hub.context.store.write('alice', 'slow', JSON.stringify({ list: data, version: ++version }));
      const res = await w.request('GET', '/api/library/prepared/slow', { as: 'alice' });
      expect(res.status).toBe(200);
      await res.text();
    };
    expect(JSON.stringify({ list: data }).length).toBeGreaterThan(800_000);
    expect(JSON.stringify({ list: data }).length).toBeLessThanOrEqual(1024 * 1024);
    const m = await measure(w, 'judge', async () => {
      await judge();
      await judge();
    });
    report('judge', 'a copy of 500 KB, 42,000 strings of the owner\'s data', m);
    expectBeside(m);
  });

  it('comparing a search with vectors: the asker\'s 200 widgets and the library of a server at its default size', { timeout: 180_000 }, async () => {
    const w = await setUp(true);
    // 200 widgets of alice's, published (the most a snapshot may hold).
    const board: Record<string, string> = { 'board.json': '{ "version": 1, "title": "Many" }', 'theme.json': '{ "version": 1 }' };
    for (let i = 0; i < 200; i++) {
      board[`widgets/w${i}/widget.json`] = JSON.stringify({ version: 1, title: `Widget ${i}`, description: `Counts the ${i}th kind of thing for the plants and the garden`, size: { w: 4, h: 3 }, dataVersion: 1 });
      board[`widgets/w${i}/index.html`] = `<!doctype html><p>Widget ${i} for the garden</p>`;
    }
    expect((await w.api('PUT', '/api/workspace/snapshot/published', { token: 'alice', body: { commit: 'abc1234', files: board } })).status).toBe(200);
    // The library of a server with the default settings, full: 8 workspaces with 5 page accounts each, 50 entries each.
    const db = w.hub.context.server!.db;
    const now = new Date().toISOString();
    db.exec('BEGIN');
    const user = db.prepare("INSERT INTO users (id, handle, name, password, created_at) VALUES (?1, ?1, ?, '', ?)");
    const entry = db.prepare('INSERT INTO library_entries (id, user_id, widget, version, created_at, removed_at, taken) VALUES (?, ?, ?, 1, ?, NULL, 0)');
    const version = db.prepare(
      "INSERT INTO library_versions (entry_id, version, title, description, files, example, contacts, wants_secrets, has_script, size, shown, consent, offered_by, offered_at) VALUES (?, 1, ?, ?, '[]', 'null', '[]', '[]', 0, 1000, ?, '1', ?, ?)",
    );
    for (let a = 0; a < 48; a++) {
      user.run(`lib${a}`, `Library ${a}`, now);
      for (let e = 0; e < 50; e++) {
        const id = `le_${a.toString(36).padStart(3, '0')}${e.toString(36).padStart(9, '0')}`;
        entry.run(id, `lib${a}`, `w${e}`, now);
        version.run(id, `Entry ${e} of ${a}`, `Tracks the ${e}th thing of the ${a}th account, garden and plants`, `${a}`.padStart(64, '0'), `lib${a}`, now);
      }
    }
    db.exec('COMMIT');
    const index = w.hub.context.server!.embed!;
    await index.tick();
    expect(index.libraryReady()).toBe(true);
    const search = async () => {
      // Three of each: both searches count toward the account's 30 a minute, over every try.
      for (let i = 0; i < 3; i++) {
        const res = await w.api('POST', '/api/widgets/search', { as: 'alice', body: { q: `the garden plants widget ${i}` } });
        expect(res.status).toBe(200);
        expect(res.body.by).toBe('meaning');
        const gallery = await w.api('GET', `/api/library?q=${encodeURIComponent(`garden plants ${i}`)}`, { as: 'alice' });
        expect(gallery.status).toBe(200);
      }
    };
    const m = await watch(w, search);
    report('search', '200 own vectors, 2,400 entries and the starters', m);
    expectFree(m);
  });

  it('deflating a part of a download: 8 MB of text that has to be read closely', { timeout: 120_000 }, async () => {
    const w = await setUp();
    const words = Array.from({ length: 700_000 }, (_, i) => ((i * 2654435761) >>> 0).toString(36));
    const files = [{ path: 'tiles/data.json', bytes: Buffer.from(words.join(' ')).subarray(0, 8 * 1024 * 1024), executable: false }];
    const m = await watch(w, async () => {
      expect((await new native.Archive('2026-12-06').part(files)).byteLength).toBeGreaterThan(1024 * 1024);
    });
    report('archive', '8 MB of text', m);
    // What it computes is far more than the loop may be held for.
    expect(m.best.heavyMs).toBeGreaterThan(PAUSE_LIMIT_MS);
    expectFree(m);
  });

  it("preparing widgets' text for the index: a page of 1 MB, and one of tags that never close", { timeout: 120_000 }, async () => {
    const w = await setUp(true);
    const MB = 1024 * 1024;
    const lines: string[] = [];
    for (let i = 0; lines.join('\n').length < MB - 300; i++) lines.push(`  const label${i} = 'Item number ${i} shows the weather of today'; render(label${i}, { x: ${i}, y: ${i * 2} });`);
    const big = `<!doctype html><html><body><h1>Big</h1><script>\n${lines.join('\n').slice(0, MB - 300)}\n</script></body></html>`;
    // A page of tags that never close: the preparation reads it once, not in a time that grows with its square.
    const slow = `<!doctype html>${'<a'.repeat(12_000)}`;
    let round = 0;
    const prepare = async () => {
      round++;
      const board: Record<string, string> = { 'board.json': '{ "version": 1, "title": "Pages" }', 'theme.json': '{ "version": 1 }' };
      board['widgets/big/widget.json'] = JSON.stringify({ version: 1, title: 'Big', description: `round ${round}` });
      board['widgets/big/index.html'] = `${big}<!-- ${round} -->`;
      board['widgets/slow/widget.json'] = JSON.stringify({ version: 1, title: 'Slow', description: `round ${round}` });
      board['widgets/slow/index.html'] = `${slow}<!-- ${round} -->`;
      expect((await w.api('PUT', '/api/workspace/snapshot/published', { token: 'alice', body: { commit: 'abc1234', files: board } })).status).toBe(200);
    };
    await prepare();
    // The upload is measured with the snapshots; here only the index's round, which prepares both pages.
    const m = await measure(w, 'prepare', async () => {
      await w.hub.context.server!.embed!.tick();
      await prepare();
    });
    report('prepare', 'a page of 1 MB and one of 24 KB of tags that are never closed', m);
    // The preparation of the largest page takes the worker about as long as the main
    // loop takes to receive the upload and run the index's round, so the busy times cannot tell
    // them apart: the pause and the pool tell (and on the main loop, MAIN_LOOP_INLINE, the pool).
    expectBeside(m, { busy: false });
  });

  it('reading, checking and validating an uploaded snapshot of 8 MB', { timeout: 120_000 }, async () => {
    const w = await setUp();
    // As much as an upload may carry, and what costs its validation most: 4 pages of 1 MB of
    // quotation marks (2 MB each in JSON), and 4 manifests of 1 MB of fields the check does not know.
    const files: Record<string, string> = { 'board.json': '{ "version": 1, "title": "Big" }', 'theme.json': '{ "version": 1 }' };
    for (let i = 0; i < 4; i++) {
      files[`widgets/w${i}/index.html`] = '"'.repeat(1_000_000);
      files[`widgets/w${i}/widget.json`] = WIDE;
    }
    const total = Object.values(files).reduce((n, t) => n + Buffer.byteLength(t), 0);
    expect(total).toBeLessThanOrEqual(8 * 1024 * 1024);
    let n = 0;
    const bodies = Array.from({ length: TRIES + 1 }, () => json({ commit: (++n).toString(16).padStart(7, '0'), files }));
    const size = `${(bodies[0]!.length / 1e6).toFixed(1)} MB of JSON, ${(total / 1e6).toFixed(1)} MB of files`;
    const upload = async () => {
      const res = await w.request('PUT', '/api/workspace/snapshot/draft', { token: 'alice', ...raw(bodies.pop()!) });
      expect(res.status).toBe(200);
      await res.text();
    };
    const m = await measure(w, 'snapshot', upload, false);
    report('snapshot', size, m);
    // The main loop still reads the body, writes the files and keeps the pages in memory: much
    // memory to copy, at times collected while it runs, spread over many short turns. What the work
    // itself costs it is a pause of its own (MAIN_LOOP_INLINE).
    expectBeside(m, { busy: false });
  });

  it('reading and validating a stored snapshot of 8 MB after a start', { timeout: 120_000 }, async () => {
    const w = await setUp();
    // Stored as the hub stores one, for accounts whose snapshots it has not read since it started.
    const page = '<!doctype html><p>' + 'A page of text with words in it. '.repeat(29_000) + '</p>';
    const handles = Array.from({ length: 2 * TRIES }, (_, i) => `carol${i}`);
    for (const handle of handles) {
      w.addUser(handle);
      const dir = path.join(w.dataDir, 'users', handle, 'snapshots', 'draft');
      const stored: Record<string, string> = { 'board.json': '{ "version": 1, "title": "Stored" }', 'theme.json': '{ "version": 1 }' };
      for (let i = 0; i < 4; i++) Object.assign(stored, { [`widgets/w${i}/index.html`]: page, [`widgets/w${i}/widget.json`]: WIDE });
      const files: Record<string, { sha256: string; bytes: number }> = {};
      for (const [rel, text] of Object.entries(stored)) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), text);
        files[rel] = { sha256: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text) };
      }
      fs.writeFileSync(path.join(dir, '.snapshot.json'), JSON.stringify({ commit: 'abc1234', uploadedAt: new Date().toISOString(), problems: [], files }));
    }
    const load = async () => {
      const res = await w.request('GET', '/api/board', { as: handles.pop()! });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { board: { title: string } };
      expect(body.board.title).toBe('Stored');
    };
    const m = await measure(w, 'snapshot-load', load);
    report('snapshot-load', `4 pages of ${(page.length / 1e6).toFixed(1)} MB and 4 manifests of ${(WIDE.length / 1e6).toFixed(1)} MB`, m);
    expectBeside(m);
  });

  it("a run's 1,000 events in 2 MB from the runner, with twelve streams of the account open", { timeout: 120_000 }, async () => {
    const w = await setUp();
    expect((await w.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
    expect((await w.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
    await w.runner('alice');
    const posted = await w.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Build a long thing', conversation: 'builder' } });
    expect(posted.status).toBe(202);
    const run = posted.body.run.id as string;
    // Twelve pages of alice's (MAX_STREAMS_PER_USER), each reading its stream as a browser would.
    const pages = await Promise.all(Array.from({ length: MAX_STREAMS_PER_USER }, () => w.shell('alice')));
    // Activity lines that the hub hands to every page whole: a short line and its sentence's code with
    // as many values as a code may carry, 60, two of them codes of their own. A longer line would be
    // cut to 120 characters and lose its code, and a run's text beyond an answer's 100,000 characters
    // goes nowhere: so a batch like this one makes the hub hand on about as much as one can, nearly
    // 2 MB to every page (less than what may wait on a stream), and its pages read as much. Lines of
    // 2 KB alone, which are cut, cost the main loop 38 to 46 ms of a quiet machine with
    // MAIN_LOOP_INLINE=1: under the 50 ms by which this test must then fail.
    const values = (count: number, inner = 0): Record<string, unknown> =>
      Object.fromEntries(Array.from({ length: count }, (_, i) => [`v${i}`, i < inner ? { code: 'run.part', values: values(20) } : `the board's file ${i}, ok`]));
    const detail = values(20, 2);
    let n = 0;
    const batch = () => {
      const first = n + 1;
      const events = Array.from({ length: 1000 }, () => ({ type: 'activity', label: `Step ${++n} of the run`, labelSaid: { code: 'run.reading', values: detail } }));
      return { bytes: json({ events }), steps: Array.from({ length: 1000 }, (_, i) => first + i) };
    };
    const bodies = Array.from({ length: 2 * TRIES + 1 }, batch);
    const size = bodies[0]!.bytes.length;
    expect(size).toBeGreaterThan(1_900_000);
    expect(size).toBeLessThanOrEqual(2 * 1024 * 1024);
    const stepOf = (e: { event: string; data: unknown }) => {
      const label = e.event === 'chat' ? (e.data as { event?: { type: string; label?: string } }).event?.label : undefined;
      return label ? Number(/^Step (\d+) /.exec(label)?.[1]) : null;
    };
    const send = async () => {
      const { bytes, steps } = bodies.shift()!;
      const res = await w.request('POST', `/api/workspace/runs/${run}/events`, { token: 'alice', ...raw(bytes) });
      expect(res.status).toBe(200);
      await res.text();
      // The answer comes once every stream has the events; each page has read them by now or a
      // moment later, every one in its order. A page's events are taken as they come and let go, as a
      // page does with what it showed, so that the test does not keep 12,000 of them for the collector.
      const seen = pages.map(() => [] as number[]);
      let lastOfFirst: unknown = null;
      const take = () => {
        pages.forEach((page, i) => {
          for (const e of page.events.splice(0)) {
            const step = stepOf(e);
            if (step === null) continue;
            seen[i]!.push(step);
            if (i === 0) lastOfFirst = e.data;
          }
        });
        return seen.every((s) => s.at(-1) === steps.at(-1)) ? true : undefined;
      };
      await waitFor(take, 10_000);
      for (const s of seen) expect(s).toEqual(steps);
      expect(lastOfFirst).toMatchObject({ event: { labelSaid: { values: detail } } });
    };
    const m = await measure(w, 'events', send, false);
    // Once more, looking between the turns of the loop at what waits to be handed on.
    const bus = w.hub.context.bus;
    let waited = 0;
    const look = setInterval(() => (waited = Math.max(waited, bus.waiting)), 0);
    try {
      await send();
    } finally {
      clearInterval(look);
    }
    report('events', `1,000 events in ${(size / 1e6).toFixed(2)} MB, ${pages.length} streams; at most ${waited} waited between turns`, m);
    // Reading and checking the body is the worker's; handing 12,000 events to the streams stays on the
    // main loop, in slices: the pause and the pool tell, and that events waited while other turns ran.
    expectBeside(m, { busy: false });
    expect(waited, 'events that waited for a later turn of the main loop').toBeGreaterThan(0);
  });

  // A picture is drawn by a process of its own (the lane, picture-lane.ts), never in the hub's process,
  // where one 20 MB JPEG of empty segments would hold the main loop for over a second, and a valid
  // picture of 20 MB for about 70 ms. There is no running it on the main loop to compare with
  // (MAIN_LOOP_INLINE does not touch it), so the test judges the pause, another account's answers,
  // and that the lane did the work.
  it('decoding and encoding anew a picture given from a workspace: a 20 MB JPEG of empty segments, and a picture of 24 megapixels', { timeout: 300_000 }, async () => {
    const w = await setUp();
    for (const kind of ['published', 'draft']) {
      expect((await w.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: { 'board.json': '{ "version": 1, "title": "P" }', 'theme.json': '{ "version": 1 }' } } })).status).toBe(200);
    }
    const n = Math.floor((20 * 1024 * 1024 - 64) / 4);
    const segments = Buffer.alloc(n * 4);
    for (let i = 0; i < n; i++) segments.writeUInt32BE(0xffdb0002, i * 4);
    const bomb = Buffer.concat([Buffer.from([0xff, 0xd8]), segments, Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x10, 0x01, 0x01, 0x11, 0x00]), Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0x01]), Buffer.from([0xff, 0xd9])]);
    // 6,000 x 4,000: the most pixels a frame may have.
    const { default: sharp } = await import('sharp');
    const width = 6000;
    const height = 4000;
    const pixels = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixels.fill((x ^ y) & 255, (y * width + x) * 3, (y * width + x) * 3 + 3);
    const large = await sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 80 }).toBuffer();
    const give = (bytes: Buffer, name: string) => async () => {
      const res = await w.request('POST', '/api/workspace/files', { token: 'alice', raw: bytes, headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes.length), 'x-file-name': name } });
      const body = (await res.json()) as { picture?: boolean; error?: { code: string } };
      if (name.endsWith('.jpeg')) expect(body.picture, JSON.stringify(body)).toBe(true);
      else expect(res.status).toBe(201);
    };
    const lane = w.hub.context.server!.pictures;
    const measurePicture = async (heavy: () => Promise<void>): Promise<Measured> => {
      let best: Try | null = null;
      let tries = 0;
      while (tries < TRIES && (best === null || best.judgedMs > PAUSE_LIMIT_MS || best.answered === 0)) {
        tries++;
        const t = await once(w, heavy);
        if (best === null || t.judgedMs < best.judgedMs) best = t;
      }
      const before = lane.stats();
      const cpu = computed();
      const started = performance.now();
      await heavy();
      const mainBusyMs = computed() - cpu;
      const after = lane.stats();
      return { best: best!, tries, mainBusyMs, workerBusyMs: performance.now() - started, doneInWorker: after.done + after.notPictures - before.done - before.notPictures };
    };
    const reportPicture = (input: string, m: Measured) =>
      console.log(
        `main loop: picture (${input}): longest pause ${m.best.pauseMs.toFixed(1)} ms of computing, ${m.best.judgedMs.toFixed(1)} ms at the pace of the limit (pace ${m.best.paceMs.toFixed(2)} ms; best of ${m.tries}; the longest turn by the clock ${m.best.wallMs.toFixed(1)} ms), ` +
          `${m.best.answered} small requests answered meanwhile (slowest ${m.best.slowestMs.toFixed(1)} ms) during ${m.best.heavyMs.toFixed(0)} ms; ` +
          `main loop busy ${m.mainBusyMs.toFixed(1)} ms of the ${m.workerBusyMs.toFixed(0)} ms the giving took, the picture drawn by a process of its own`,
      );
    const hostile = await measurePicture(give(bomb, 'segments.jpg'));
    reportPicture(`${(bomb.length / 1e6).toFixed(1)} MB JPEG of ${n.toLocaleString('en')} empty segments`, hostile);
    // Receiving 20 MB and writing it to disk is the main loop's; judging the picture is not.
    expectBeside(hostile, { busy: false });
    const valid = await measurePicture(give(large, 'large.jpeg'));
    reportPicture(`a JPEG of ${width} x ${height}, ${(large.length / 1e6).toFixed(1)} MB`, valid);
    expectBeside(valid);
  });

  it("reading and checking the runner's history of 8 MB, and reading it for the page", { timeout: 120_000 }, async () => {
    const w = await setUp();
    // As much as the upload may carry (8 MB): the board's 200 commits with long messages, every widget's own 50.
    const sha = 'a'.repeat(40);
    const commits = Array.from({ length: 200 }, (_, i) => ({ sha, message: `Commit ${i} ${'m'.repeat(3900)}`, at: '2026-11-28T10:00:00Z', author: 'Builder', widgets: Array.from({ length: 10 }, (_, k) => `w${k}`) }));
    const widgets: Record<string, unknown[]> = {};
    for (let k = 0; k < 400; k++) widgets[`w${k}`] = Array.from({ length: 50 }, (_, i) => ({ sha, message: `Change ${i} ${'n'.repeat(250)}`, at: '2026-11-28T10:00:00Z', author: 'Builder', dataVersion: 1 }));
    let text = JSON.stringify({ head: sha, commits, widgets });
    while (text.length > 8 * 1024 * 1024 - 1000) {
      delete widgets[Object.keys(widgets).at(-1)!];
      text = JSON.stringify({ head: sha, commits, widgets });
    }
    let n = 0;
    const bodies = Array.from({ length: TRIES + 1 }, () => new TextEncoder().encode(text.replace('Commit 0 ', `Commit 0 ${++n} `)));
    const history = async () => {
      const up = await w.request('PUT', '/api/workspace/history', { token: 'alice', ...raw(bodies.pop()!) });
      expect(up.status).toBe(200);
      await up.text();
      const board = await w.api('GET', '/api/history', { as: 'alice' });
      expect(board.body.commits).toHaveLength(200);
      const one = await w.api('GET', '/api/widgets/w3/history', { as: 'alice' });
      expect(one.status).toBe(200);
      expect(one.body.commits).toHaveLength(50);
    };
    const m = await measure(w, 'history', history, false);
    report('history', `${(text.length / 1e6).toFixed(1)} MB, ${Object.keys(widgets).length} widgets of 50 commits`, m);
    // As with a snapshot, the main loop still reads the body and stores the bytes, and this test's
    // requests in this process copy them; what the work costs it is a pause of its own (MAIN_LOOP_INLINE).
    expectBeside(m, { busy: false });
  });
});
