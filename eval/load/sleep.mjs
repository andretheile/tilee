// The provisioner, for the stage in which workspaces sleep: the stand-in of the tests
// (e2e/api/support/stand-in-provisioner.ts, which speaks the hub's Unix socket as the real provisioner does)
// driven here. It tells the hub in its inventory that it starts and stops the stand-in runners'
// workspaces, and plays each job: a `stop` is accepted, the runner's stream ends (its container
// stops), and the job is done; a `start` is accepted and done, and the runner connects again and
// sends what it sends at every start.
//
// With `budget`, it refuses a start while that many workspaces are awake, as the real provisioner
// refuses one that would overfill its memory budget (code `memory_budget`), and the hub then puts
// another to sleep first (docs/running-a-server.md, "Workspaces that sleep").

import path from 'node:path';
import { REPO } from './hub-process.mjs';

const MEMORY = 1610612736;

export class SleepDriver {
  /**
   * @param {string} socketPath the hub's provisioner socket
   * @param {string} token the provisioner's token
   * @param {Map<string, import('./runner.mjs').StandInRunner>} runners by handle
   * @param {import('./stats.mjs').Recorder} recorder
   * @param {{ budget?: number, asleep?: boolean }} options at most `budget` workspaces awake at once; whether all of them sleep at first
   */
  constructor(socketPath, token, runners, recorder, { budget = Infinity, asleep = false } = {}) {
    this.budget = budget;
    this.refused = 0;
    this.socketPath = socketPath;
    this.token = token;
    this.runners = runners;
    this.recorder = recorder;
    this.seen = 0;
    this.stops = 0;
    this.starts = 0;
    this.timer = null;
    this.busy = false;
    this.asleep = new Set(asleep ? runners.keys() : []);
  }

  async connect() {
    const { StandInProvisioner } = await import(path.join(REPO, 'e2e', 'api', 'support', 'stand-in-provisioner.ts'));
    this.provisioner = new StandInProvisioner(this.socketPath, this.token);
    const status = await this.provisioner.connect();
    if (status !== 200) throw new Error(`the hub refused the provisioner's stream: ${status}`);
    await this.inventory();
    this.timer = setInterval(() => void this.#jobs(), 100);
  }

  /** Every stand-in runner's workspace, running unless it sleeps, and that this provisioner may stop. */
  async inventory() {
    const workspaces = [...this.runners.keys()].map((handle) => ({ handle, running: !this.asleep.has(handle), managed: true, memory: MEMORY, deleteAt: null, sleep: true }));
    const answer = await this.provisioner.inventory({
      machine: 'load',
      workspaces,
      capacity: {
        maxWorkspaces: workspaces.length + 8,
        workspaces: workspaces.length - this.asleep.size,
        memoryBudget: Number.isFinite(this.budget) ? this.budget * MEMORY : '1024g',
        memoryCommitted: (workspaces.length - this.asleep.size) * MEMORY,
      },
    });
    if (answer.status !== 200) throw new Error(`the hub refused the inventory: ${answer.status} ${answer.text.slice(0, 200)}`);
  }

  async #jobs() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.seen < this.provisioner.jobs.length) {
        const job = this.provisioner.jobs[this.seen++];
        const runner = this.runners.get(job.handle);
        if (!runner || (job.type !== 'stop' && job.type !== 'start')) continue;
        void this.#play(job, runner);
      }
    } finally {
      this.busy = false;
    }
  }

  async #play(job, runner) {
    const kind = job.type === 'stop' ? 'provisioner.stop' : 'provisioner.start';
    await this.recorder.time(kind, async () => {
      const accepted = await this.provisioner.step(job.id, 'accepted');
      if (accepted.status !== 200) throw new Error(`accepted: ${accepted.status}`);
      if (job.type === 'stop') {
        await runner.sleep();
        this.asleep.add(job.handle);
        this.stops += 1;
        const done = await this.provisioner.done(job.id, true, null, 'stopped');
        if (done.status !== 200) throw new Error(`done: ${done.status}`);
      } else if (this.runners.size - this.asleep.size >= this.budget) {
        this.refused += 1;
        const done = await this.provisioner.done(job.id, false, 'memory_budget', 'the running workspaces fill the memory budget');
        if (done.status !== 200) throw new Error(`done: ${done.status}`);
      } else {
        // Counted as awake from here, so that starts at the same moment see it in the budget.
        this.asleep.delete(job.handle);
        const done = await this.provisioner.done(job.id, true, null, 'started');
        if (done.status !== 200) throw new Error(`done: ${done.status}`);
        this.starts += 1;
        await runner.wake();
      }
    });
  }

  async close() {
    clearInterval(this.timer);
    await this.provisioner?.disconnect();
  }
}
