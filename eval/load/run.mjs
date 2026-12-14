// One run of the load benchmark (eval/README.md, "The hub under load"): its own hub, seeded with
// made-up accounts, through the stages in order, each adding to the one before:
//
//   start      the hub's time from its start to its first answer, with N accounts and with 10
//   idle       N accounts, nobody connected
//   connected  the stand-in runners and pages connect, and then do only what they do by themselves
//   active     the pages read, write, visit shared tiles, ask queries, search; chats run
//   ramp       the pages' reads, writes and visits doubled step by step, until the main loop's 99th
//              of 100 is over 100 ms, more than 1 % of requests fail, or the ceiling
//   sleep      workspaces fall asleep once their pages are closed, and wake at a page's visit
//
// Everything the run started is ended by its process id, and its temporary folder removed, also
// when it fails or is interrupted.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Activity } from './activity.mjs';
import { boardOf } from './board.mjs';
import { HubProcess, REPO, folderBytes } from './hub-process.mjs';
import { StageMeter, sqliteBytes } from './meter.mjs';
import { StandInPage } from './page.mjs';
import { StandInRunner, recordedRun } from './runner.mjs';
import { addressOf, allShared, eachLimited, seedBoards, seedShares, seedStore } from './seed.mjs';
import { SleepDriver } from './sleep.mjs';
import { Recorder, spread } from './stats.mjs';

export const RESULT_FORMAT = 1;
export const STAGES = ['start', 'idle', 'connected', 'active', 'ramp', 'sleep'];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The machine the numbers are of: nothing that names a person or a place. */
export function machine() {
  const cpus = os.cpus();
  return { cpu: cpus[0]?.model ?? 'unknown', cores: cpus.length, memoryBytes: os.totalmem(), os: `${os.type()} ${os.release()} ${os.arch()}`, node: process.version };
}

function commit() {
  try {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();
    const dirty = execFileSync('git', ['status', '--porcelain', '--', 'hub', 'runner', 'shell'], { cwd: REPO, encoding: 'utf8' }).trim() !== '';
    return { sha, hubChanged: dirty };
  } catch {
    return { sha: null, hubChanged: null };
  }
}

/**
 * The boards are uploaded through a hub restarted after every SEED_CHUNK accounts: a hub keeps the
 * data file of every account whose data it touched open (hub/src/store.ts, three file descriptors
 * each), and one hub that wrote every account's data would hold more files than a process may have
 * open on macOS (10,240) from about 3,400 accounts on. A hub in the stages touches only the files of
 * the accounts that are active.
 */
const SEED_CHUNK = 2000;

/** Seeds `count` accounts into a new data folder in `dir`; the accounts, the password, the provisioner's token and what it took. */
async function seed(dir, count, tiles, runners, log) {
  const dataDir = path.join(dir, 'data');
  const started = performance.now();
  const seeded = await seedStore(dataDir, count);
  const storeMs = performance.now() - started;
  log(`  ${count} accounts in hub.sqlite in ${(storeMs / 1000).toFixed(1)} s`);
  const hub = new HubProcess({ dir, dataDir, accounts: count, log });
  let hubMs = 0;
  let sharedMs = null;
  let collectLoop = null;
  let hubStarts = 0;
  let lastStart = 0;
  try {
    for (let from = 0; from < count; from += SEED_CHUNK) {
      if (from > 0) await hub.stop();
      await hub.start();
      lastStart = performance.now();
      hubStarts += 1;
      const chunkStarted = performance.now();
      await seedBoards(hub.origin, seeded.accounts, { from, to: Math.min(count, from + SEED_CHUNK), tiles, runners });
      hubMs += performance.now() - chunkStarted;
    }
    const sharesStarted = performance.now();
    await seedShares(hub.origin, seeded.accounts);
    hubMs += performance.now() - sharesStarted;
    log(`  boards, data and shares through the hub in ${(hubMs / 1000).toFixed(1)} s${hubStarts > 1 ? ` (the hub started ${hubStarts} times)` : ''}`);
    // The hub's collector shares what the uploads marked, a minute after its start: waited for, at
    // most ten minutes, and the main loop's delay over that time kept.
    const from = hub.observed(0).next;
    const until = performance.now() + 10 * 60_000;
    while (!allShared(dataDir) && performance.now() < until) await sleep(1000);
    if (allShared(dataDir)) sharedMs = Math.round(performance.now() - lastStart);
    const lag = hub.observed(from).lines.flatMap((line) => line.lag);
    collectLoop = lag.length ? spread(lag) : null;
    log(`  ${sharedMs === null ? 'the collector had not shared every board after ten minutes' : `every board shared into the store ${(sharedMs / 1000).toFixed(0)} s after the hub's last start`}`);
  } finally {
    await hub.stop();
  }
  return {
    dataDir,
    seeded,
    seeding: {
      accounts: count,
      storeMs: Math.round(storeMs),
      throughHubMs: Math.round(hubMs),
      hubStarts,
      sharedAfterStartMs: sharedMs,
      loopUntilShared: collectLoop,
      dataFolderBytes: folderBytes(dataDir),
      hubSqliteBytes: sqliteBytes(dataDir),
    },
  };
}

/** The hub's start, `times` times over: the milliseconds to its first answer, each. */
async function starts(hub, times) {
  const out = [];
  for (let i = 0; i < times; i++) {
    out.push(Math.round(await hub.start()));
    if (i < times - 1) await hub.stop();
  }
  return out;
}

/**
 * @param {{ accounts: number, runners: number, pages: number, seconds: number, tiles: number, rate: number, runMs: number, rampCeiling: number, stages: string[], label: string }} options
 * @param {(line: string) => void} log
 */
export async function runLoad(options, log) {
  const startedAt = new Date().toISOString();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tilee-load-'));
  const stopping = [];
  const result = {
    format: RESULT_FORMAT,
    label: options.label,
    date: startedAt.slice(0, 10),
    startedAt,
    endedAt: null,
    commit: commit(),
    machine: machine(),
    options: { accounts: options.accounts, runners: options.runners, pages: options.pages, seconds: options.seconds, tiles: options.tiles, rate: options.rate, runMs: options.runMs, rampCeiling: options.rampCeiling, stages: options.stages },
    seeding: null,
    start: null,
    stages: [],
    ramp: null,
    notes: [],
  };
  const want = (stage) => options.stages.includes(stage);
  const recorder = new Recorder();
  let hub = null;
  const runners = new Map();
  const pages = [];
  let activity = null;
  let driver = null;
  const endEverything = async () => {
    await activity?.stop();
    await driver?.close().catch(() => {});
    for (const page of pages) page.close();
    await Promise.all([...runners.values()].map((r) => r.stop().catch(() => {})));
    await hub?.stop();
    for (const fn of stopping) await fn();
  };
  const onSignal = () => {
    log('Interrupted: ending the hub and removing the temporary folder …');
    void endEverything().finally(() => {
      fs.rmSync(dir, { recursive: true, force: true });
      process.exit(130);
    });
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    // --- the start with 10 accounts, for comparison -------------------------------------------
    if (want('start')) {
      log('Seeding 10 accounts, for the start to compare with …');
      const smallDir = path.join(dir, 'small');
      fs.mkdirSync(smallDir);
      const small = await seed(smallDir, 10, options.tiles, Math.min(options.runners, 10), log);
      const smallHub = new HubProcess({ dir: smallDir, dataDir: small.dataDir, accounts: 10, log });
      stopping.push(() => smallHub.stop());
      const smallStarts = await starts(smallHub, 3);
      await smallHub.stop();
      fs.rmSync(smallDir, { recursive: true, force: true });
      result.start = { small: { accounts: 10, ms: smallStarts } };
      log(`  start with 10 accounts: ${smallStarts.join(', ')} ms`);
    }

    // --- seeding ------------------------------------------------------------------------------
    log(`Seeding ${options.accounts} accounts …`);
    const mainDir = path.join(dir, 'main');
    fs.mkdirSync(mainDir);
    const { dataDir, seeded, seeding } = await seed(mainDir, options.accounts, options.tiles, options.runners, log);
    result.seeding = seeding;
    log(`  data folder ${(seeding.dataFolderBytes / 1e6).toFixed(1)} MB, hub.sqlite ${(seeding.hubSqliteBytes / 1e6).toFixed(1)} MB`);
    hub = new HubProcess({ dir: mainDir, dataDir, accounts: options.accounts, log });

    // --- start --------------------------------------------------------------------------------
    if (want('start')) {
      const ms = await starts(hub, 3);
      result.start.accounts = { accounts: options.accounts, ms };
      log(`Stage start: with ${options.accounts} accounts ${ms.join(', ')} ms to the first answer`);
    } else {
      await hub.start();
    }

    // --- idle ---------------------------------------------------------------------------------
    if (want('idle')) {
      log(`Stage idle: ${options.seconds} s, nobody connected …`);
      const meter = new StageMeter(hub, dataDir, 'idle', recorder);
      await sleep(options.seconds * 1000);
      result.stages.push(meter.finish());
    }

    // --- connected ----------------------------------------------------------------------------
    const accounts = seeded.accounts;
    const runnerCount = Math.min(options.runners, accounts.length);
    const pageCount = Math.min(options.pages, accounts.length);
    const run = await recordedRun();
    if (want('connected') || want('active') || want('ramp') || want('sleep')) {
      log(`Stage connected: ${runnerCount} runners and ${pageCount} pages connect, then ${options.seconds} s by themselves …`);
      const meter = new StageMeter(hub, dataDir, 'connected', recorder);
      const connectStarted = performance.now();
      // The runners are the first accounts; the pages' accounts are spread so that half of the
      // pages (at most) are of accounts whose runner is connected.
      for (let i = 0; i < runnerCount; i++) {
        const board = boardOf(i, options.tiles, { query: true });
        const account = { ...accounts[i], files: board.files, commit: board.commit, history: board.history };
        runners.set(accounts[i].handle, new StandInRunner({ origin: hub.origin, account, address: addressOf(i, 'runner'), recorder, run, runMs: options.runMs }));
      }
      await eachLimited([...runners.values()], 20, (runner) => runner.start());
      const withRunner = Math.min(runnerCount, Math.ceil(pageCount / 2));
      const pageAccounts = [...accounts.slice(0, withRunner).map((a, i) => [a, i]), ...accounts.slice(runnerCount, runnerCount + pageCount - withRunner).map((a, i) => [a, runnerCount + i])];
      for (const [account, i] of pageAccounts) {
        pages.push(new StandInPage({ origin: hub.origin, account, password: seeded.password, address: addressOf(i, 'page'), recorder, chat: runners.has(account.handle) }));
      }
      await eachLimited(pages, 20, async (page) => {
        if (await page.signIn()) await page.load();
      });
      const connectMs = Math.round(performance.now() - connectStarted);
      log(`  connected in ${(connectMs / 1000).toFixed(1)} s; ${pages.filter((p) => p.board).length} pages loaded, ${[...runners.values()].filter((r) => r.connected).length} runners connected`);
      await sleep(options.seconds * 1000);
      result.stages.push(meter.finish({ connectMs, runnersConnected: [...runners.values()].filter((r) => r.connected).length, pagesLoaded: pages.filter((p) => p.board).length }));
    }

    // --- active -------------------------------------------------------------------------------
    if (want('active')) {
      log(`Stage active: ${options.seconds} s, ${options.rate} actions per page and second, chats …`);
      const meter = new StageMeter(hub, dataDir, 'active', recorder);
      activity = new Activity(pages, { rate: options.rate });
      activity.start();
      await sleep(options.seconds * 1000);
      await activity.stop({ wait: true });
      result.stages.push(meter.finish({ rate: options.rate, actions: activity.started, skipped: activity.skipped }));
      activity = null;
    }

    // --- ramp ---------------------------------------------------------------------------------
    if (want('ramp')) {
      log(`Stage ramp: reads, writes and visits doubled every ${options.seconds} s, up to ${options.rampCeiling}× …`);
      activity = new Activity(pages, { rate: options.rate });
      activity.start();
      let gaveWay = null;
      for (let factor = 2; factor <= options.rampCeiling; factor *= 2) {
        activity.boardFactor = factor;
        const before = { started: activity.started, skipped: activity.skipped };
        const meter = new StageMeter(hub, dataDir, `ramp ×${factor}`, recorder);
        await sleep(options.seconds * 1000);
        const step = meter.finish({ factor, actions: activity.started - before.started, skipped: activity.skipped - before.skipped });
        result.stages.push(step);
        const { count, failed } = step.totals;
        const failedShare = count ? failed / count : 0;
        const why = [];
        if ((step.loop?.p99 ?? 0) > 100) why.push(`the main loop's 99th of 100 was ${step.loop.p99} ms`);
        if (failedShare > 0.01) why.push(`${(failedShare * 100).toFixed(1)} % of requests failed or were refused`);
        // A benchmark that cannot keep the pace measures itself, not the hub.
        if (step.skipped > 0 || step.benchmarkLoop.p99 > 100) why.push(`the benchmark could not keep the pace (${step.skipped} actions skipped, its own loop's 99th ${step.benchmarkLoop.p99} ms)`);
        log(`  ×${factor}: ${(count / step.seconds).toFixed(0)} requests/s, loop p99 ${step.loop?.p99 ?? '–'} ms, ${(failedShare * 100).toFixed(2)} % failed, hub ${step.cpu ?? '–'} cores`);
        if (why.length > 0) {
          gaveWay = { factor, why };
          break;
        }
      }
      await activity.stop({ wait: true });
      activity = null;
      result.ramp = { gaveWay, ceiling: options.rampCeiling };
      log(gaveWay ? `  gave way at ×${gaveWay.factor}: ${gaveWay.why.join('; ')}` : `  held up to the ceiling ×${options.rampCeiling}`);
    }

    // --- sleep --------------------------------------------------------------------------------
    if (want('sleep') && runners.size > 0) {
      log('Stage sleep: the provisioner says it starts and stops the runners\' workspaces; their pages close; then some wake at a visit …');
      const meter = new StageMeter(hub, dataDir, 'sleep', recorder);
      driver = new SleepDriver(hub.socketPath, seeded.provisionerToken, runners, recorder);
      await driver.connect();
      // Every page of an account with a runner closes, so that its workspace may fall asleep.
      const sleepers = pages.filter((p) => runners.has(p.options.account.handle));
      for (const page of sleepers) page.close();
      // SLEEP_AFTER is a minute, the hub looks every 15 seconds, and asks a runner connected for at
      // least two minutes: waited for until every runner sleeps, or at most four minutes.
      const until = Date.now() + 4 * 60_000;
      while (Date.now() < until && driver.asleep.size < runners.size) await sleep(1000);
      const asleep = driver.asleep.size;
      log(`  ${asleep} of ${runners.size} workspaces asleep after ${Math.round((Date.now() - meter.startedAt) / 1000)} s`);
      // A visit wakes it: the page loads again (a new event stream wakes its workspace).
      const woken = [];
      const visitors = sleepers.filter((p) => driver.asleep.has(p.options.account.handle)).slice(0, Math.max(1, Math.ceil(sleepers.length / 4)));
      await Promise.all(
        visitors.map(async (page) => {
          const handle = page.options.account.handle;
          const runner = runners.get(handle);
          const connectsBefore = runner.connects;
          const started = performance.now();
          page.closed = false;
          await page.load();
          while (runner.connects === connectsBefore && performance.now() - started < 90_000) await sleep(100);
          const ms = performance.now() - started;
          recorder.record('sleep.wake', ms, runner.connects === connectsBefore ? '0 not-woken' : null);
          woken.push(ms);
        }),
      );
      // The chat of a page that woke its workspace runs.
      await Promise.all(visitors.map((page) => page.chat()));
      result.stages.push(meter.finish({ asleep, stops: driver.stops, starts: driver.starts, visits: visitors.length }));
    } else if (want('sleep')) {
      result.notes.push('sleep: no runners, so nothing could sleep');
    }
    result.endedAt = new Date().toISOString();
    result.hubLog = { slow: hub.logLines(/load\.slow/).length, errors: hub.logLines(/"level":"error"|\berror\b/i).length };
    return result;
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    await endEverything();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
