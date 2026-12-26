// What one stress scenario runs in: its own copy of the seeded data folder, its own hub process on
// 127.0.0.1, and the stand-ins of the load benchmark (eval/load/) it makes: runners, pages, the
// pages' activity, the stand-in provisioner. end() ends all of it by its process ids and handles,
// also after a failure; the caller removes the folder.

import fs from 'node:fs';
import path from 'node:path';
import { Activity } from '../load/activity.mjs';
import { boardOf } from '../load/board.mjs';
import { HubProcess } from '../load/hub-process.mjs';
import { StageMeter } from '../load/meter.mjs';
import { StandInPage } from '../load/page.mjs';
import { StandInRunner } from '../load/runner.mjs';
import { addressOf, eachLimited } from '../load/seed.mjs';
import { SleepDriver } from '../load/sleep.mjs';
import { Recorder } from '../load/stats.mjs';
import { PROBE } from './drivers.mjs';

/**
 * The tile the scenarios' own writes go to (drivers.mjs, DataWriter): in the workspace, not on the
 * board, so that the load benchmark's activity never touches it. A runner uploads it with its board.
 */
const PROBE_FILES = {
  [`widgets/${PROBE}/index.html`]: '<!doctype html>\n<html><head><meta charset="utf-8"><title>Probe</title></head><body><p id="seq"></p></body></html>\n',
  [`widgets/${PROBE}/widget.json`]: `${JSON.stringify({ version: 1, title: 'Probe', description: 'Where the stress scenarios write.', size: { w: 3, h: 2 } }, null, 2)}\n`,
};

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until `ok()` is true, looking every `everyMs`, at most `ms`; resolves with whether it became true. */
export async function until(ok, ms, everyMs = 250) {
  const end = performance.now() + ms;
  for (;;) {
    if (await ok()) return true;
    if (performance.now() >= end) return false;
    await sleep(everyMs);
  }
}

export class World {
  /**
   * @param {{ dir: string, seed: { dataDir: string, seeded: { accounts: object[], password: string, provisionerToken: string } }, options: object, log: (line: string) => void }} params
   */
  constructor({ dir, seed, options, log }) {
    this.dir = dir;
    this.seed = seed;
    this.options = options;
    this.log = log;
    this.accounts = seed.seeded.accounts;
    this.password = seed.seeded.password;
    this.dataDir = path.join(dir, 'data');
    this.recorder = new Recorder();
    this.hub = null;
    this.runners = new Map();
    this.pages = [];
    this.activities = new Set();
    this.drivers = new Set();
    this.closers = new Set();
  }

  /** Copies the seeded data folder and starts the hub on it, once `prepare` changed the copy; `env` are settings of the scenario's own. */
  async start({ prepare = () => {}, env = {} } = {}) {
    fs.cpSync(this.seed.dataDir, this.dataDir, { recursive: true });
    prepare(this.dataDir);
    this.hub = new HubProcess({ dir: this.dir, dataDir: this.dataDir, accounts: this.accounts.length, env, log: this.log });
    return this.hub.start();
  }

  /** Stops the hub and starts it again on the same data with other settings, as an operator does who changes them. */
  async restart(env) {
    await this.hub.stop();
    this.hub.options.env = env;
    return this.hub.start();
  }

  /** A stage's meter; it empties the recorder for the stage. */
  meter(name) {
    return new StageMeter(this.hub, this.dataDir, name, this.recorder);
  }

  /** The runner of account number `i`, not started; its board has the probe tile too. */
  runnerOf(i, { runMs = this.options.runMs, recorder = this.recorder } = {}) {
    const board = boardOf(i, this.options.tiles, { query: this.accounts[i].query });
    const files = { ...board.files, ...PROBE_FILES };
    const account = { ...this.accounts[i], files, commit: board.commit, history: board.history };
    return new StandInRunner({ origin: this.hub.origin, account, address: addressOf(i, 'runner'), recorder, runMs });
  }

  /** Starts the runners of the accounts numbered in `indices`, 20 at once; resolves when each is connected or refused. */
  async addRunners(indices, options = {}) {
    const made = indices.map((i) => {
      const runner = this.runnerOf(i, options);
      this.runners.set(this.accounts[i].handle, runner);
      return runner;
    });
    await eachLimited(made, 20, (runner) => runner.start());
    return made;
  }

  /** A page of account number `i`, not signed in. */
  pageOf(i, { reopen = false, trackRuns = false, address = addressOf(i, 'page'), recorder = this.recorder } = {}) {
    const account = this.accounts[i];
    return new StandInPage({ origin: this.hub.origin, account, password: this.password, address, recorder, chat: this.runners.has(account.handle), reopen, trackRuns });
  }

  /** Pages of the accounts numbered in `indices`, each signed in and loaded, 20 at once. */
  async addPages(indices, options = {}) {
    const made = indices.map((i) => this.pageOf(i, options));
    this.pages.push(...made);
    // As many as the hub checks passwords at once: more of them is what `signins` is for.
    const signedIn = new Set();
    await eachLimited(made, 2, async (page) => {
      if (await page.signIn()) signedIn.add(page);
    });
    await eachLimited([...signedIn], 20, (page) => page.load());
    return made;
  }

  /** The pages' activity of the load benchmark's active stage, started. */
  activity(pages, options) {
    const activity = new Activity(pages, options);
    this.activities.add(activity);
    activity.start();
    return activity;
  }

  async stopActivity(activity) {
    await activity.stop({ wait: true });
    this.activities.delete(activity);
  }

  /** The stand-in provisioner, connected, for the runners in `runners` (by handle). */
  async provisioner(runners, options = {}) {
    const driver = new SleepDriver(this.hub.socketPath, this.seed.seeded.provisionerToken, runners, this.recorder, options);
    this.drivers.add(driver);
    await driver.connect();
    return driver;
  }

  /** Something else to end with the world (a scenario's own sockets). */
  onEnd(close) {
    this.closers.add(close);
  }

  /** The lines of the hub's log from byte `from` on that report an error. */
  errorsInLog(from) {
    return this.hub.logLines(/"level":"error"|\berror\b|uncaught|unhandled/i, from);
  }

  async end() {
    for (const activity of this.activities) await activity.stop();
    for (const close of this.closers) await Promise.resolve(close()).catch(() => {});
    for (const driver of this.drivers) await driver.close().catch(() => {});
    for (const page of this.pages) page.close();
    await Promise.all([...this.runners.values()].map((r) => r.stop().catch(() => {})));
    await this.hub?.stop();
  }
}
