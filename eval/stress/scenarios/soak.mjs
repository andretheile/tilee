// `soak` (only when named; --minutes, 30 by default): steady activity at several times the usual
// rate with chats, and churn, because churn finds the leaks a steady state hides: every minute some
// pages sign out, sign in again and open their streams again, some runners lose their connection and
// connect again, and workspaces without a page fall asleep and are woken by a visit. Once a minute,
// when the churn of that minute is over, it samples the hub: its resident memory, its heap right
// after a collection (the hub runs with --expose-gc, a process flag, and the observer collects once
// a minute), its active handles, its streams, hub.sqlite and its log, the data folder, and the main
// loop's 99th of that minute. The verdicts look at the time after the first fifth.

import fs from 'node:fs';
import path from 'node:path';
import { folderBytes } from '../../load/hub-process.mjs';
import { spread } from '../../load/stats.mjs';
import { fitLine, verdict } from '../verdicts.mjs';
import { ChatLoop } from '../drivers.mjs';
import { sleep, until } from '../world.mjs';

/** Several times the usual rate of a page's actions. */
const RATE_FACTOR = 4;
/** A tenth of the pages, and of the runners, churn each minute. */
const CHURN_SHARE = 0.1;
/** A fifth of the runners have no page and may fall asleep; one of them is visited each minute. */
const SLEEPER_SHARE = 0.2;
/** A visit to a sleeping workspace lasts this long; then its page closes again. */
const VISIT_MS = 20_000;
/**
 * The heap after a collection may grow at most 10 MB an hour: a hub on a server runs for weeks
 * between deployments, and 10 MB an hour is 1.7 GB a week, the most a small server could lose.
 */
const HEAP_MB_PER_HOUR = 10;
/** Open files and streams are back at the baseline when within 10 % and 20 files (sockets come and go with requests), and 2 streams. */
const HANDLES_SLACK = 0.1;
const HANDLES_ROOM = 20;
const STREAMS_ROOM = 2;
/** hub.sqlite's log may not keep growing: at most 5 MB an hour by a line through its sizes (SQLite checkpoints it into the database). */
const WAL_MB_PER_HOUR = 5;
const MINUTE_MS = 60_000;

const mb = (bytes) => (bytes === null ? null : Math.round((bytes / 1e6) * 10) / 10);

/** A file's size; 0 when it is not there (SQLite removes its log when the last connection closes). */
function sizeOf(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

export default {
  name: 'soak',
  summary: 'steady activity at several times the usual rate with chats, and churn of pages, runners and sleeping workspaces, for --minutes',
  minutes: (o) => o.minutes + 2,
  key: (entry) => {
    const n = entry.numbers;
    return `heap ${n.heapSlopeMBPerHour} MB an hour, open files ${n.openFiles.baseline} → ${n.openFiles.last}, streams ${n.streams.baseline} → ${n.streams.last}, log ${n.walSlopeMBPerHour} MB an hour over ${n.samples.length} minutes`;
  },
  async run(world, o) {
    await world.start({ exposeGc: true, sleepAfterMinutes: 1 });
    const runnerCount = Math.min(o.runners, world.accounts.length);
    const sleepers = Math.max(1, Math.floor(runnerCount * SLEEPER_SHARE));
    const indices = [...Array(runnerCount).keys()];
    await world.addRunners(indices);
    const awake = indices.slice(sleepers);
    const sleeperIndices = indices.slice(0, sleepers);
    // The pages: of accounts with a runner that stays awake, then of accounts without one.
    const pageIndices = [...awake, ...Array.from({ length: Math.max(0, o.pages - awake.length) }, (_, i) => runnerCount + i)].slice(0, o.pages).filter((i) => i < world.accounts.length);
    const pages = (await world.addPages(pageIndices, { reopen: true, trackRuns: true })).filter((p) => p.board);
    const sleeperRunners = new Map(sleeperIndices.map((i) => [world.accounts[i].handle, world.runners.get(world.accounts[i].handle)]));
    const driver = await world.provisioner(sleeperRunners);
    world.log(`  ${world.runners.size} runners (${sleepers} may sleep), ${pages.length} pages; ${o.minutes} minutes`);

    const activity = world.activity(pages, { rate: o.rate * RATE_FACTOR, chatsPerPageMinute: 0 });
    const chatPages = pages.filter((p) => p.options.chat);
    const chats = new ChatLoop(chatPages.slice(0, Math.ceil(chatPages.length / 2)), { pauseMs: 10_000, waitMs: o.runMs + 60_000 });
    chats.start();
    const meter = world.meter('soak');
    const samples = [];
    const startedAt = performance.now();
    let visit = 0;
    for (let minute = 1; minute <= o.minutes; minute++) {
      const minuteStart = performance.now();
      // The churn of this minute.
      const churned = pages.filter(() => Math.random() < CHURN_SHARE);
      const churn = churned.map(async (page) => {
        page.close();
        await page.hub.signOut();
        page.hub.cookies.clear();
        page.closed = false;
        if (await page.signIn()) await page.load();
      });
      for (const runner of [...world.runners.values()].filter((r, n) => n >= sleepers && Math.random() < CHURN_SHARE)) runner.dropStream();
      const asleep = [...driver.asleep];
      if (asleep.length > 0) {
        const handle = asleep[visit++ % asleep.length];
        const i = world.accounts.findIndex((a) => a.handle === handle);
        const page = world.pageOf(i, { reopen: false });
        world.pages.push(page);
        churn.push(
          (async () => {
            if (await page.signIn()) await page.load();
            await sleep(VISIT_MS);
            page.close();
            await page.hub.signOut();
            world.pages.splice(world.pages.indexOf(page), 1);
          })(),
        );
      }
      await Promise.all(churn);
      // Level: every churned page back, every runner that may be connected connected again.
      await until(() => pages.every((p) => p.events.isOpen) && [...world.runners.values()].slice(sleepers).every((r) => r.connected), 20_000, 250);
      await sleep(Math.max(0, minuteStart + MINUTE_MS - 2000 - performance.now()));
      const lines = world.hub.observed(0).lines.filter((l) => l.at > Date.now() - MINUTE_MS);
      const last = lines.at(-1) ?? {};
      const collected = world.hub.observed(0).lines.filter((l) => l.heapAfterGc !== undefined).at(-1);
      const report = world.hub.loadReport();
      const sample = {
        minute,
        rss: last.rss ?? null,
        heapAfterGc: collected?.heapAfterGc ?? null,
        handles: last.handles ?? null,
        openFiles: world.hub.openFiles(),
        streams: report?.streams?.board ?? null,
        hubSqlite: sizeOf(path.join(world.dataDir, 'hub.sqlite')),
        wal: sizeOf(path.join(world.dataDir, 'hub.sqlite-wal')),
        dataFolder: folderBytes(world.dataDir),
        loopP99: spread(lines.flatMap((l) => l.lag)).p99,
        asleep: driver.asleep.size,
      };
      samples.push(sample);
      world.log(`  minute ${minute}: RSS ${mb(sample.rss)} MB, heap after collection ${mb(sample.heapAfterGc)} MB, ${sample.handles} handles, ${sample.openFiles} open files, ${sample.streams} streams, log ${mb(sample.wal)} MB, loop 99th ${sample.loopP99} ms, ${sample.asleep} asleep`);
      await sleep(Math.max(0, minuteStart + MINUTE_MS - performance.now()));
    }
    await chats.stop();
    await world.stopActivity(activity);
    const stage = meter.finish({ minutes: o.minutes });

    // After the first fifth.
    const settled = samples.slice(Math.floor(samples.length / 5));
    const base = settled[0] ?? null;
    const heapLine = fitLine(settled.filter((s) => s.heapAfterGc !== null).map((s) => [s.minute / 60, s.heapAfterGc]));
    const heapSlope = heapLine ? Math.round((heapLine.slope / 1e6) * 10) / 10 : null;
    const walLine = fitLine(settled.map((s) => [s.minute / 60, s.wal]));
    const walSlope = walLine ? Math.round((walLine.slope / 1e6) * 10) / 10 : null;
    // Open files, not Node's list of active resources: that list counts timers that come and go
    // with every request, and is kept in the samples as a number only.
    const handlesOver = base && base.openFiles !== null ? settled.filter((s) => s.openFiles !== null && s.openFiles > base.openFiles * (1 + HANDLES_SLACK) + HANDLES_ROOM) : [];
    const streamsOff = base ? settled.filter((s) => s.streams !== null && Math.abs(s.streams - base.streams) > STREAMS_ROOM) : [];
    const verdicts = [
      verdict(`the heap after a collection grows less than ${HEAP_MB_PER_HOUR} MB an hour after the first fifth (a line through the samples)`, heapSlope !== null && heapSlope < HEAP_MB_PER_HOUR, { MBPerHour: heapSlope, samples: settled.length }, { MBPerHour: HEAP_MB_PER_HOUR }),
      verdict(
        `open files and streams are back at the baseline whenever the churn is level (files within ${HANDLES_SLACK * 100} % and ${HANDLES_ROOM}, streams within ${STREAMS_ROOM})`,
        base !== null && base.openFiles !== null && handlesOver.length === 0 && streamsOff.length === 0,
        { baseline: base ? { handles: base.handles, openFiles: base.openFiles, streams: base.streams } : null, openFilesOverAt: handlesOver.map((s) => s.minute), streamsOffAt: streamsOff.map((s) => s.minute) },
        { handlesSlack: HANDLES_SLACK, handlesRoom: HANDLES_ROOM, streamsRoom: STREAMS_ROOM },
      ),
      verdict(`hub.sqlite's log does not keep growing (less than ${WAL_MB_PER_HOUR} MB an hour)`, walSlope !== null && walSlope < WAL_MB_PER_HOUR, { MBPerHour: walSlope }, { MBPerHour: WAL_MB_PER_HOUR }),
    ];
    return {
      verdicts,
      notes: samples.length < 5 ? ['fewer than five minutes: the first fifth is less than a sample, the verdicts look at nearly everything'] : [],
      stages: [stage],
      numbers: {
        heapSlopeMBPerHour: heapSlope,
        walSlopeMBPerHour: walSlope,
        handles: { baseline: base?.handles ?? null, last: samples.at(-1)?.handles ?? null },
        openFiles: { baseline: base?.openFiles ?? null, last: samples.at(-1)?.openFiles ?? null },
        streams: { baseline: base?.streams ?? null, last: samples.at(-1)?.streams ?? null },
        chats: { sent: chats.sent, accepted: chats.accepted.size },
        seconds: Math.round((performance.now() - startedAt) / 1000),
        samples,
      },
    };
  },
};
