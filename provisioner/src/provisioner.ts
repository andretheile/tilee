// The provisioner: it takes jobs from the hub's stream, checks them, holds what the day's limits do
// not allow yet, runs at most two at once and one per handle, runs scripts/add-workspace and
// scripts/remove-workspace for them, reports every step, sends its inventory, and deletes the
// volumes of a removed workspace once their grace is over. What it takes from a job is the kind,
// the handle and, for `create`, the token; everything else comes from its own settings.
//
// The order of a job's reports is the hub's: a job is held or not before it is accepted, never
// after; `accepted` names the token (for a create) and comes before every step; nothing of a job
// runs before the hub answered its `accepted` with 200; a refusal comes as a `done` with `ok`
// false, accepted or not.

import crypto from 'node:crypto';
import { checkJob, isSleepJob, redact, type DayJobType, type Job, type JobType, type SleepJobType } from './checks.ts';
import { COMMAND_USAGE, serveCommands, type CommandAnswer, type CommandRequest } from './commands.ts';
import { DEFAULT_RUNTIME, namedRuntime, type Settings } from './config.ts';
import { Docker, PROVISIONED_LABEL, WORKSPACE_LABEL, type ContainerInfo, type VolumeInfo } from './docker.ts';
import { HubClient, JobStream } from './hub.ts';
import { errorText, HUB_LINES_PER_MINUTE, LimitedLog, type Logger } from './log.ts';
import { baseEnvironment, type BaseEnvironment } from './run.ts';
import { EXIT_EXISTS_UNMANAGED, runCreate, runRemove, scriptTail, type ScriptOptions, type Step } from './scripts.ts';
import type { SseItem } from './sse.ts';
import {
  DAY_MS,
  endExpired,
  prune,
  SLEEP_KEPT_MS,
  windowEntry,
  StateStore,
  windowHasRoom,
  windowOpensAt,
  type HeldJob,
  type HoldReason,
  type AcceptedJob,
  type PendingDeletion,
  type RecentJob,
  type Adoption,
  type RecordedVolume,
  type State,
  TAKEN_KEPT,
} from './state.ts';

/** The codes of a failed job that come from the provisioner. */
export const FAIL_CODES = ['invalid_job', 'busy', 'exists_unmanaged', 'not_managed', 'full', 'memory_budget', 'image_missing', 'hub_missing', 'prepare_failed', 'start_failed', 'docker_error'] as const;
type FailCode = (typeof FAIL_CODES)[number];

interface Outcome {
  ok: boolean;
  code: FailCode | null;
  message: string;
  image: string;
}

/**
 * Where a job is here. `held`: told the hub it is held, not accepted. `pending`: through the day's
 * window, waiting for one of the two places to run, and not accepted yet. `accepting`: it
 * has its place, and its `accepted` is on its way. `stale`: the hub answered `stale_token`; a newer
 * copy is awaited, and it holds no place. `running`: its script runs.
 */
type Phase = 'held' | 'pending' | 'accepting' | 'stale' | 'running';

interface Active {
  id: string;
  type: JobType;
  handle: string;
  /** For create: the token of the newest copy of the job. Memory only. */
  token: string | null;
  /** Counts the copies that brought a token, so that an answer to an older copy's `accepted` is not taken for the newer's. */
  tokenSerial: number;
  phase: Phase;
  heldReason: HoldReason | null;
  heldUntil: number | null;
  /** True when this provisioner put the job into the window (and takes it out again if it never runs). */
  counted: boolean;
  /** Set by `release`: past the day's limit and the pause, for one place. */
  bypass: boolean;
  step: string | null;
  receivedAt: number;
  startedAt: number | null;
  /** Since when it waits for a newer copy after `stale_token`. */
  staleSince: number | null;
}

interface Answer {
  status: number;
  code: string;
}

interface Report {
  id: string;
  body: Record<string, unknown>;
  kind: 'accepted' | 'step' | 'held' | 'done';
  /** Called with the hub's answer once it is final (200, 400, 404 or 409). */
  onAnswer?: (answer: Answer) => void;
  /** No longer to be sent, since its job has ended; taken out once it is not on its way. */
  dropped?: boolean;
}

const kindOf = (body: Record<string, unknown>): Report['kind'] => (body.step === 'accepted' ? 'accepted' : 'step' in body ? 'step' : body.held === true ? 'held' : 'done');

/** A job whose report the hub refuses (5xx, 429) waits 5 seconds, twice as long after each refusal in a row, at most 5 minutes. */
const WAIT_FIRST_MS = 5_000;
const WAIT_MOST_MS = 5 * 60_000;

/** What `accepted` of a create names, the first 16 hexadecimal characters of the token's SHA-256. */
export function tokenHash(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex').slice(0, 16);
}

const INTERRUPTED = 'interrupted by a restart';

export interface ProvisionerOptions {
  settings: Settings;
  log: Logger;
  /** PATH, DOCKER_HOST and DOCKER_CONFIG for every program it starts. */
  base: BaseEnvironment;
  bash: string;
  now?: () => number;
  /** How often held jobs, deletions and the state are looked at. */
  tickMs?: number;
  /** How often the commands' folder is looked at. */
  commandPollMs?: number;
  /** Every 5 minutes. */
  inventoryMs?: number;
  stream?: { minDelayMs?: number; maxDelayMs?: number; idleTimeoutMs?: number };
  /** The most jobs that may wait or be held at once; one beyond is refused with `busy`. */
  maxQueued?: number;
  /** How often one job may run in all (a job given again runs again); one beyond is refused with `busy`. */
  maxRunsPerJob?: number;
  createTimeoutMs?: number;
  removeTimeoutMs?: number;
  /** Lines a hub can cause, at most this many a minute in all. */
  hubLinesPerMinute?: number;
}

const MAX_RUNNING = 2;
const REMOVALS_OFF = 'Refused: removals are switched off on this provisioner (PROVISION_REMOVE).';
const CUT_OFF = 'Refused for now: an earlier run of this job was cut off by a restart, and what it took is still being looked at; its end is told first.';
/** Start and stop as removals are, for their own switch. */
const SLEEP_OFF = 'Refused: sleeping is switched off on this provisioner (PROVISION_SLEEP).';
const HOUR_MS = 60 * 60_000;
/** No stop of a container that started less than this long ago. */
export const YOUNG_MS = 2 * 60_000;
/** At most this many stops carried out for one workspace in an hour. */
export const STOPS_PER_HOUR = 6;
/**
 * Every start or stop given a place counts, carried out or not: at most this many of each kind for
 * one workspace in an hour, and this many in all, so that a hub cannot make the provisioner ask Docker,
 * or write lines that are never limited, without bound.
 */
export const SLEEP_PLACES_PER_HOUR = 12;
const SLEEP_PLACES_PER_HOUR_IN_ALL = 600;
/** A workspace's container without a stop time of its own gets this long to end (scripts/add-workspace gives its own 30 seconds). */
const STOP_SECONDS = 30;
/** And at most this long, within the 60 seconds every call to Docker has. */
const STOP_SECONDS_MOST = 45;
const MESSAGE_LIMIT = 500;

const workspaceNames = (handle: string) => ({
  container: `board-ws-${handle}`,
  network: `board-ws-${handle}`,
  prep: `board-prep-${handle}`,
  volumes: [`board-ws-${handle}-repo`, `board-ws-${handle}-home`, `board-ws-${handle}-db`, `board-ws-${handle}-files`],
});

const WORKSPACE_NAME = /^board-ws-([a-z0-9][a-z0-9_-]{0,39})$/;

/**
 * The workspace containers on the machine, made by hand or not: named `board-ws-<handle>` and
 * carrying `board.workspace=<handle>`. The container that prepares the volumes,
 * `board-prep-<handle>`, is none. A create of a handle whose name a container without the label has
 * is refused as exists_unmanaged.
 */
function workspaceContainers(containers: readonly ContainerInfo[]): Array<ContainerInfo & { handle: string }> {
  const out: Array<ContainerInfo & { handle: string }> = [];
  for (const c of containers) {
    const m = WORKSPACE_NAME.exec(c.name);
    if (!m || c.labels[WORKSPACE_LABEL] !== m[1]) continue;
    out.push({ ...c, handle: m[1]! });
  }
  return out;
}

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(bytes % 1024 ** 3 === 0 ? 0 : 1)} GiB`;

export class Provisioner {
  readonly settings: Settings;
  private readonly log: Logger;
  /** For the lines a hub can cause without limit. */
  private readonly hubLog: LimitedLog;
  private readonly now: () => number;
  private readonly store: StateStore;
  state: State;
  private readonly docker: Docker;
  private readonly hub: HubClient;
  readonly stream: JobStream;
  private readonly scriptOpts: ScriptOptions;
  private readonly active = new Map<string, Active>();
  private readonly outbox: Report[] = [];
  private flushing: Promise<void> | null = null;
  private sending: Report | null = null;
  private flushAgain = false;
  /** A job whose report the hub did not take (5xx, 429) waits until then, the others not. */
  private readonly waitUntil = new Map<string, number>();
  /** How often in a row the hub refused a job's report, for how long it waits. */
  private readonly refusals = new Map<string, number>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly timers: Array<ReturnType<typeof setInterval>> = [];
  private readonly deleting = new Set<string>();
  private readonly runs = new Set<Promise<void>>();
  private stopping = false;
  /** Once stopped: a script that outlived the stop changes nothing any more (in the container, it is gone with it). */
  private dead = false;
  private ticking = false;
  private clockRound: Promise<void> | null = null;
  /** The deletion of volumes under way, by handle, which `keep` waits for. */
  private readonly underWay = new Map<string, Promise<void>>();
  /** Removals killed during their script, whose taking is still to be looked at. */
  private readonly afterKill: AcceptedJob[] = [];
  private lastFreshStart = 0;
  private serving = false;
  private pumping = false;
  /** False while the state cannot be written: no job is given a place then, so that nothing runs without its record. */
  private recordWorks = true;
  private saveError = '';

  private readonly opts: ProvisionerOptions;

  constructor(opts: ProvisionerOptions) {
    this.opts = opts;
    this.settings = opts.settings;
    this.log = opts.log;
    this.now = opts.now ?? Date.now;
    this.hubLog = new LimitedLog(opts.log, this.now, opts.hubLinesPerMinute ?? HUB_LINES_PER_MINUTE);
    this.store = new StateStore(opts.settings.stateDir);
    // Throws StateError for a state it cannot read as its own: the start stops there.
    this.state = this.store.load();
    const env = baseEnvironment(opts.base);
    this.docker = new Docker({ program: opts.settings.docker, env });
    this.hub = new HubClient({ socket: opts.settings.socket, tokenFile: opts.settings.tokenFile });
    this.scriptOpts = { settings: opts.settings, base: opts.base, bash: opts.bash, createTimeoutMs: opts.createTimeoutMs, removeTimeoutMs: opts.removeTimeoutMs };
    this.stream = new JobStream({
      client: this.hub,
      // Its comings and goings are the hub's to cause, as often as it likes.
      log: this.hubLog,
      onItem: (item) => this.onItem(item),
      onOpen: () => this.onOpen(),
      onClose: () => {},
      ...opts.stream,
    });
    // Held jobs outlive a restart; a held create waits for its token, which the hub writes again
    // with the job at the next connection.
    for (const h of this.state.held) {
      if (this.state.accepted.some((x) => x.id === h.id)) continue;
      this.active.set(h.id, { id: h.id, type: h.type, handle: h.handle, token: null, tokenSerial: 0, phase: 'held', heldReason: h.reason, heldUntil: null, counted: false, bypass: false, step: null, receivedAt: h.since, startedAt: null, staleSince: null });
    }
    // A state from a provisioner that stopped while paused stays paused.
  }

  start(): void {
    this.log.info('provisioner.started', {
      machine: this.settings.machine,
      image: this.settings.image,
      memory: this.settings.memory,
      cpus: this.settings.cpus,
      pids: this.settings.pids,
      allowance: this.settings.allowance,
      maxWorkspaces: this.settings.maxWorkspaces,
      memoryBudget: this.settings.memoryBudget,
      createsPerDay: this.settings.createsPerDay,
      removesPerDay: this.settings.removesPerDay,
      graceDays: this.settings.graceDays,
      sleep: this.settings.sleepEnabled,
      paused: this.state.paused,
      held: this.state.held.length,
      pendingDeletions: this.state.deletions.length,
    });
    // A provisioner built for tests says so loudly, with the bounds it keeps; an
    // ordinary one says that it did not honour the test settings it was given.
    if (this.settings.testBuild) {
      this.log.warn('provisioner.test-build', {
        message: 'THIS PROVISIONER WAS BUILT FOR TESTS (BOARD_TEST_BUILD): never run it on a server; its bounds on stopping a workspace may be weakened here',
        youngSeconds: this.settings.sleepYoungMs / 1000,
        stopsPerHour: this.settings.sleepStopsPerHour,
      });
    }
    if (this.settings.testSettingsIgnored.length > 0) {
      this.log.warn('provisioner.test-settings-ignored', {
        names: this.settings.testSettingsIgnored.join(','),
        reason: 'this provisioner was not built for tests: it keeps no stop within 2 minutes of a start and at most 6 stops an hour',
      });
    }
    // The end of a start or a stop is told for an hour; one whose hour went by,
    // also while the provisioner was stopped, is not told again.
    const now = this.now();
    for (const x of this.state.accepted.filter((e) => endExpired(e, now))) this.giveUpEnd(x);
    // What the hub had accepted and not heard the end of is told at the next connection,
    // once: a job that did not end as interrupted, one that ended with its outcome. Neither runs again
    // until the hub writes it anew.
    for (const x of [...this.state.accepted]) {
      // A removal killed during its script is told once what it took has been looked at.
      if (!x.outcome && x.type === 'remove' && x.removing) {
        this.afterKill.push(x);
        continue;
      }
      const outcome = x.outcome ?? { ok: false, code: 'docker_error', message: INTERRUPTED, image: this.settings.image };
      this.log.warn(x.outcome ? 'job.end-untold' : 'job.interrupted', { id: x.id, type: x.type, handle: x.handle, code: outcome.code ?? undefined });
      this.reportEnd(x, outcome);
    }
    // With removals off, a removal the state holds from an earlier run is ended, never run.
    if (!this.settings.removeEnabled) {
      for (const a of [...this.active.values()].filter((x) => x.type === 'remove')) {
        this.finish(a, { ok: false, code: 'invalid_job', message: `${REMOVALS_OFF} It was held from before.`, image: this.settings.image });
      }
    }
    // The same for a start or a stop it holds while sleeping is off.
    if (!this.settings.sleepEnabled) {
      for (const a of [...this.active.values()].filter((x) => isSleepJob(x.type))) {
        this.finish(a, { ok: false, code: 'invalid_job', message: `${SLEEP_OFF} It was held from before.`, image: this.settings.image });
      }
    }
    this.stream.start();
    this.timers.push(setInterval(() => void this.tick(), this.opts.tickMs ?? 15_000));
    this.timers.push(setInterval(() => void this.serve(), this.opts.commandPollMs ?? 500));
    this.timers.push(setInterval(() => void this.sendInventory(), this.opts.inventoryMs ?? 5 * 60_000));
    void this.tick();
  }

  /** Stops taking jobs, lets the running ones end (up to `graceMs`), sends what it can, keeps its state. */
  async stop(graceMs = 100_000): Promise<void> {
    this.stopping = true;
    for (const t of this.timers) clearInterval(t);
    this.timers.length = 0;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    // Running jobs and a round of the clock that is under way: a deletion it began is
    // finished and recorded before the state is written for the last time.
    const running = Promise.all([...this.runs, this.clockRound ?? Promise.resolve()]);
    await Promise.race([running, new Promise((r) => setTimeout(r, graceMs))]);
    // The last chance to tell the hub: while it stops, a pass tries every job's reports once, also
    // one that waits, and one more pass follows a pass that was under way.
    await Promise.race([this.flush(), new Promise((r) => setTimeout(r, 5_000))]);
    await this.stream.stop();
    this.save();
    this.dead = true;
    this.log.info('provisioner.stopped');
  }

  /**
   * Writes the state; false when it could not. While it cannot, no job is given a place and no
   * volume is deleted, so that nothing runs without its record (a full disk, say); the clock tries
   * again. Said once when it starts failing, and once when it works again; then what waits goes on,
   * whichever save was the first to work.
   */
  private save(): boolean {
    if (this.dead) return true;
    const now = this.now();
    // An end of a start or a stop told for an hour is given up with its entry.
    for (const x of this.state.accepted.filter((e) => endExpired(e, now))) this.giveUpEnd(x);
    prune(this.state, now);
    this.state.held = [...this.active.values()]
      .filter((a) => a.phase === 'held')
      .map((a): HeldJob => ({ id: a.id, type: a.type, handle: a.handle, since: a.receivedAt, reason: a.heldReason ?? 'window' }));
    try {
      this.store.save(this.state);
    } catch (error) {
      this.saveError = errorText(error);
      if (this.recordWorks) this.log.error('state.save-failed', { error: this.saveError, message: 'it gives no job a place and deletes no volume until its state can be written again' });
      this.recordWorks = false;
      return false;
    }
    if (!this.recordWorks) {
      this.recordWorks = true;
      this.log.info('state.saved-again', { message: 'its state can be written again; jobs go on' });
      // After what called this save has done its part.
      queueMicrotask(() => this.pump());
    }
    return true;
  }

  /**
   * The end of a start or a stop that the hub has not taken within an hour of its
   * outcome is not told any more. Its entry goes (prune takes it out of the state, and with it its id),
   * and so do its reports: one waiting for its next try is taken out, one on its way is marked, so that
   * its answer, whatever it is, changes nothing (flushPass) and it is never tried again.
   */
  private giveUpEnd(x: AcceptedJob): void {
    this.state.accepted = this.state.accepted.filter((e) => e !== x);
    for (let i = this.outbox.length - 1; i >= 0; i--) {
      const item = this.outbox[i]!;
      if (item.id !== x.id) continue;
      item.dropped = true;
      if (item !== this.sending) this.outbox.splice(i, 1);
    }
    this.waitUntil.delete(x.id);
    this.refusals.delete(x.id);
    this.hubLog.warn('job.end-given-up', { id: x.id, type: x.type, handle: x.handle, reason: 'the hub did not take its end within an hour; its inventory says what runs' });
  }

  // ----------------------------------------------------------------------------- the stream

  private onOpen(): void {
    void this.flush();
    void this.sendInventory();
    // The hub writes its held jobs again now, each with a new token; one it no longer has answers
    // 404 or 409 to this and is forgotten.
    for (const a of this.active.values()) if (a.phase === 'held') this.postHeld(a);
  }

  private onItem(item: SseItem): void {
    if (this.stopping) return;
    if (item.kind === 'comment') return;
    if (item.kind === 'dropped') return this.hubLog.warn('hub.event-dropped', { reason: item.reason });
    if (item.event.event !== 'job') return this.hubLog.warn('hub.event-ignored', { event: item.event.event.slice(0, 40) });
    let value: unknown;
    try {
      value = JSON.parse(item.event.data);
    } catch {
      return this.hubLog.warn('job.invalid', { reason: 'the job is not JSON' });
    }
    this.deliver(value);
  }

  /** One job as the hub wrote it. Public for the tests. */
  deliver(value: unknown): void {
    if (this.stopping) return;
    const check = checkJob(value, this.settings.sleepEnabled);
    if (!check.ok) {
      if (!check.id) return this.hubLog.warn('job.invalid', { reason: check.reason });
      if (this.active.has(check.id)) return this.hubLog.warn('job.conflicting', { id: check.id, reason: `a job of this id is going; this copy is ignored: ${check.reason}` });
      this.hubLog.warn('job.invalid', { id: check.id, reason: check.reason });
      // A refusal comes without accepting.
      this.report(check.id, this.doneBody({ ok: false, code: 'invalid_job', message: `Refused: ${check.reason}.`, image: this.settings.image }));
      return;
    }
    const job = check.job;
    const known = this.active.get(job.id);
    if (known) return this.copy(known, job);
    // A job whose removal was cut off by a kill is not taken again before the look at what
    // that removal took has told its end.
    if (this.afterKill.some((x) => x.id === job.id)) return this.refuseAtDoor(job, 'busy', CUT_OFF);
    // An id is one job for good. One that comes again with another type or handle is
    // refused, whether it ran (a create or a remove kept for as long as the state lasts, a start or a
    // stop for an hour), counts in the window, or waits for the hub to take its
    // end, however old: its entry there is that job's alone.
    const now = this.now();
    const ranLately = this.state.sleep.ran.filter((r) => r.at > now - SLEEP_KEPT_MS);
    const differs = (r: { id: string; type: JobType; handle: string }) => r.id === job.id && (r.type !== job.type || r.handle !== job.handle);
    const other = this.state.ran.find(differs) ?? this.state.window.find(differs) ?? ranLately.find(differs) ?? this.state.accepted.find(differs);
    if (other) return this.refuseAtDoor(job, 'invalid_job', `Refused: the id ${job.id} was the ${other.type} of ${other.handle}; an id is one job for good.`);
    if (job.type === 'remove' && !this.settings.removeEnabled) return this.refuseAtDoor(job, 'invalid_job', REMOVALS_OFF);
    // Start and stop only with the switch on, refused before they count anywhere;
    // and each runs once while it is kept (the hub writes none again once it was accepted). One whose
    // hour is over gets a place again, counted as any; running a start or a stop twice finds the
    // container running or stopped already.
    if (isSleepJob(job.type)) {
      if (!this.settings.sleepEnabled) return this.refuseAtDoor(job, 'invalid_job', SLEEP_OFF);
      if (ranLately.some((r) => r.id === job.id) || this.state.accepted.some((x) => x.id === job.id)) return this.refuseAtDoor(job, 'busy', `Refused: this ${job.type} ran already; an id runs once.`);
    }
    const entry = windowEntry(this.state.window, job, now);
    const again = this.state.ran.some((r) => r.id === job.id);
    this.hubLog.info('job.received', { id: job.id, type: job.type, handle: job.handle, again: again ? true : undefined });
    const maxRuns = this.opts.maxRunsPerJob ?? 3;
    if (entry && entry.runs >= maxRuns) {
      return this.refuseAtDoor(job, 'busy', `Refused: this job ran ${entry.runs} times in the last 24 hours already; the hub keeps sending it.`);
    }
    const queued = [...this.active.values()].filter((a) => a.phase !== 'running').length;
    if (queued >= (this.opts.maxQueued ?? 64)) return this.refuseAtDoor(job, 'busy', `Refused: ${queued} jobs wait or are held already.`);
    const a: Active = { id: job.id, type: job.type, handle: job.handle, token: job.token ?? null, tokenSerial: job.token ? 1 : 0, phase: 'pending', heldReason: null, heldUntil: null, counted: false, bypass: false, step: null, receivedAt: now, startedAt: null, staleSince: null };
    this.active.set(a.id, a);
    this.gate(a);
  }

  /**
   * A newer copy of a job it has: until the hub has accepted it, and while it is held, the
   * copy replaces the one it has, its token included. The hub writes no accepted job again; a copy
   * of one that runs is ignored, so that the token of a script never changes under it.
   */
  private copy(a: Active, job: Job): void {
    if (a.type !== job.type || a.handle !== job.handle) {
      return this.refuseAtDoor(job, 'invalid_job', `Refused: the id ${job.id} is the ${a.type} of ${a.handle}; an id is one job for good.`);
    }
    if (a.phase === 'running') {
      return this.hubLog.warn('job.copy-ignored', { id: a.id, reason: 'the hub accepted this job already and writes it no more; this copy is ignored' });
    }
    if (job.token) {
      a.token = job.token;
      a.tokenSerial++;
    }
    this.hubLog.info('job.received', { id: a.id, type: a.type, handle: a.handle, again: true, phase: a.phase });
    // A held job is decided again (and, still held, told so again: the hub wrote it anew); one
    // whose `accepted` is on its way is accepted with the newer token, in the place it has; one that
    // waits for a place, or for a newer copy, waits for a place with this one, and passes the limit's
    // check and the pause again when it gets one.
    if (a.phase === 'held') return this.gate(a, true);
    if (a.phase === 'accepting') return this.accept(a);
    a.phase = 'pending';
    a.staleSince = null;
    this.save();
    this.pump();
  }

  private recent(id: string): RecentJob | undefined {
    return this.state.recent.find((r) => r.id === id);
  }

  private refuseAtDoor(job: Job, code: FailCode, message: string): void {
    this.hubLog.warn('job.done', { id: job.id, type: job.type, handle: job.handle, ok: false, code, message });
    this.report(job.id, this.doneBody({ ok: false, code, message, image: this.settings.image }));
  }

  /** Takes the job's own entry out of the window again: one it put there and that never ran. */
  private uncount(a: Active): void {
    if (!a.counted) return;
    this.state.window = this.state.window.filter((e) => !(e.id === a.id && e.type === a.type && e.handle === a.handle && e.runs === 0));
    a.counted = false;
  }

  // ------------------------------------------------------ places, the day's window and acceptance

  /**
   * Before the job is accepted: through the day's window, or held. A pause holds what has
   * not been accepted yet. `release` passes both.
   */
  private gate(a: Active, retell = false): void {
    // A start or a stop counts toward no day's limit; the pause holds it as any job. Not
    // written here: nothing of one that waits for a place is on disk (one held before is told held
    // again after a restart, as the hub has it), and pump writes its place before the hub hears of it.
    if (isSleepJob(a.type)) {
      if (!a.bypass && this.state.paused) return this.hold(a, 'pause', null, retell);
      a.phase = 'pending';
      a.heldReason = null;
      a.heldUntil = null;
      this.pump();
      return;
    }
    const now = this.now();
    const limit = a.type === 'create' ? this.settings.createsPerDay : this.settings.removesPerDay;
    // In the window only as this very job, by id, type and handle together.
    const entry = windowEntry(this.state.window, a, now);
    if (!a.bypass) {
      if (this.state.paused) return this.hold(a, 'pause', null, retell);
      if (!entry && !windowHasRoom(this.state.window, a.type, limit, now)) return this.hold(a, 'window', windowOpensAt(this.state.window, a.type, limit, now), retell);
    }
    if (!entry) {
      this.state.window.push({ id: a.id, type: a.type as DayJobType, handle: a.handle, at: now, runs: 0 });
      a.counted = true;
    }
    // Accepted only once it has one of the two places.
    a.phase = 'pending';
    a.heldReason = null;
    a.heldUntil = null;
    this.save();
    this.pump();
  }

  private hold(a: Active, reason: HoldReason, until: number | null, retell = false): void {
    const changed = a.phase !== 'held' || a.heldReason !== reason || a.heldUntil !== until;
    a.phase = 'held';
    a.heldReason = reason;
    a.heldUntil = until;
    if (changed) this.hubLog.info('job.held', { id: a.id, type: a.type, handle: a.handle, reason, until: iso(until) ?? 'released by the administrator' });
    if (changed || retell) this.postHeld(a);
    this.save();
  }

  private postHeld(a: Active): void {
    this.report(a.id, { held: true, until: iso(a.heldUntil) }, (answer) => {
      if (this.active.get(a.id) !== a || a.phase !== 'held') return;
      if (answer.status === 404 || (answer.status === 409 && answer.code === 'job_ended')) this.forget(a.id, 'the hub has ended it or does not know it');
      // The hub says it accepted a job held here: never run, since a held job did not pass the day's
      // limit or the pause, and running it would pass both (and the two places). It is ended instead.
      else if (answer.status === 409 && answer.code === 'already_accepted') {
        this.uncount(a);
        this.finish(a, { ok: false, code: 'busy', message: 'Refused: the hub took this job for accepted while it was held here, so it was not run. Queue it anew.', image: this.settings.image });
      }
    });
  }

  /**
   * `accepted`, for a create with the token it holds, once the job has its place; the
   * script starts only after the hub's 200.
   */
  private accept(a: Active): void {
    a.heldReason = null;
    a.heldUntil = null;
    if (a.type === 'create' && !a.token) {
      // A create held across a restart: its token comes with the hub's next copy.
      a.phase = 'stale';
      a.staleSince = this.now();
      this.save();
      return;
    }
    a.phase = 'accepting';
    a.staleSince = null;
    const serial = a.tokenSerial;
    const body: Record<string, unknown> = a.type === 'create' ? { step: 'accepted', token: tokenHash(a.token!) } : { step: 'accepted' };
    this.report(a.id, body, (answer) => this.onAccepted(a, serial, answer));
    // Not written again here: pump wrote the job's count right before (for a start or a stop, its
    // place), and a newer copy of a job whose acceptance is on its way changes nothing that is on
    // disk (a token never is).
  }

  private onAccepted(a: Active, serial: number, answer: Answer): void {
    // An answer to an older copy's `accepted`, or for a job that went meanwhile, decides nothing.
    if (this.active.get(a.id) !== a || a.tokenSerial !== serial || a.phase !== 'accepting') return;
    if (answer.status === 200) return this.acceptedByHub(a);
    if (answer.status === 409 && answer.code === 'stale_token') {
      // It gives its place up while it waits for the newer copy, and a release with it:
      // when the copy comes, it is an ordinary job again.
      a.phase = 'stale';
      a.staleSince = this.now();
      a.bypass = false;
      this.hubLog.warn('job.stale-token', { id: a.id, type: a.type, handle: a.handle, message: 'the hub has a newer copy of this job; it starts with that one' });
      this.save();
      this.pump();
      return;
    }
    this.forget(a.id, `the hub refused its acceptance (${answer.status} ${answer.code})`);
    this.pump();
  }

  private acceptedByHub(a: Active): void {
    if (a.type === 'create' && !a.token) {
      // Accepted with a token this provisioner no longer holds: the hub is told, and tries again.
      return this.finish(a, { ok: false, code: 'docker_error', message: INTERRUPTED, image: this.settings.image });
    }
    a.step = 'accepted';
    if (!this.state.accepted.some((x) => x.id === a.id)) this.state.accepted.push({ id: a.id, type: a.type, handle: a.handle, since: this.now(), outcome: null });
    this.log.info('job.accepted', { id: a.id, type: a.type, handle: a.handle });
    // While it stops, nothing starts; the job ends as interrupted, told now if
    // the hub still hears it, else at the next start.
    if (this.stopping) return this.finish(a, { ok: false, code: 'docker_error', message: INTERRUPTED, image: this.settings.image });
    // The day's window once more, at the start; a job the hub has accepted cannot be held.
    if (!this.windowAtStart(a)) {
      const limit = a.type === 'create' ? this.settings.createsPerDay : this.settings.removesPerDay;
      return this.finish(a, {
        ok: false,
        code: 'busy',
        message: `Not started: the hub took its acceptance only after its count for the day had run out, and the day's limit of ${limit} ${a.type === 'create' ? 'creates' : 'removals'} in 24 hours has no room now. Queue it anew.`,
        image: this.settings.image,
      });
    }
    // Its place was kept for it while its `accepted` was on its way.
    this.begin(a);
  }

  /**
   * At the hub's 200, before the script. An entry that still counts gets this moment as its
   * time; one that has aged out is entered anew when the window has room; a released job passes.
   * False when there is no room: the job does not start.
   */
  private windowAtStart(a: Active): boolean {
    // No day's window for a start or a stop.
    if (isSleepJob(a.type)) return true;
    const now = this.now();
    const entry = windowEntry(this.state.window, a, now);
    if (entry) {
      entry.at = now;
      return true;
    }
    const limit = a.type === 'create' ? this.settings.createsPerDay : this.settings.removesPerDay;
    if (!a.bypass && !windowHasRoom(this.state.window, a.type as DayJobType, limit, now)) return false;
    this.state.window.push({ id: a.id, type: a.type as DayJobType, handle: a.handle, at: now, runs: 0 });
    a.counted = true;
    return true;
  }

  /**
   * Gives the places that are free to the jobs that wait for one, oldest first: at most two at
   * once, one per handle, and at most one of them a create: the other place is for a removal, or
   * stays free. A job with a place is accepted then, and runs once the hub said yes. Nothing while
   * the state cannot be written.
   */
  private pump(): void {
    if (this.stopping || this.pumping || !this.recordWorks) return;
    this.pumping = true;
    try {
      // Decided one at a time, from what holds now: giving a place may hold or end a job.
      for (;;) {
        const placed = [...this.active.values()].filter((a) => a.phase === 'accepting' || a.phase === 'running');
        if (placed.length >= MAX_RUNNING) return;
        const busy = new Set([...placed.map((a) => a.handle), ...this.deleting]);
        // A create and a start each count against the memory budget, so at most one of them runs at
        // a time; the other place is for a removal or a stop, or stays free.
        const takesMemory = (a: Active) => a.type === 'create' || a.type === 'start';
        const creating = placed.some(takesMemory);
        const next = [...this.active.values()]
          .filter((a) => a.phase === 'pending' && !busy.has(a.handle) && !(a.type === 'create' && !a.token) && !(takesMemory(a) && creating))
          .sort((x, y) => x.receivedAt - y.receivedAt)[0];
        if (!next) return;
        if (!this.mayHavePlace(next)) {
          // Held or ended; its save may have failed.
          if (!this.recordWorks) return;
          continue;
        }
        // Its count is written before the hub hears of it (for a start or a stop, its place), so that
        // a kill after the hub's yes forgets none.
        if (!this.save()) return;
        this.accept(next);
      }
    } finally {
      this.pumping = false;
    }
  }

  /**
   * Right before a job is given a place: a removal only while removals are on; no place while
   * paused; and an entry in the day's window that counts now, else the limit's check again as for a
   * new job. The entry's time becomes this moment, so that no more jobs of a type than the limit
   * start within any 24 hours. A job that may not is held, or ended; `release` passes the limit and
   * the pause, not the switch.
   */
  private mayHavePlace(a: Active): boolean {
    if (isSleepJob(a.type)) return this.sleepMayHavePlace(a);
    if (a.type === 'remove' && !this.settings.removeEnabled) {
      this.uncount(a);
      this.finish(a, { ok: false, code: 'invalid_job', message: REMOVALS_OFF, image: this.settings.image });
      return false;
    }
    const now = this.now();
    const entry = windowEntry(this.state.window, a, now);
    if (!a.bypass) {
      if (this.state.paused) {
        this.uncount(a);
        this.hold(a, 'pause', null);
        return false;
      }
      const limit = a.type === 'create' ? this.settings.createsPerDay : this.settings.removesPerDay;
      if (!entry && !windowHasRoom(this.state.window, a.type as DayJobType, limit, now)) {
        this.hold(a, 'window', windowOpensAt(this.state.window, a.type as DayJobType, limit, now));
        return false;
      }
    }
    if (entry) entry.at = now;
    else {
      this.state.window.push({ id: a.id, type: a.type as DayJobType, handle: a.handle, at: now, runs: 0 });
      a.counted = true;
    }
    return true;
  }

  /**
   * Right before a start or a stop is given a place: only with the switch on (also for one held
   * while it was on), not while paused, and within the places of an hour, which count from here
   * whether it is carried out or not. Kept in the state, so that a restart forgets none.
   */
  private sleepMayHavePlace(a: Active): boolean {
    const refuse = (code: FailCode, message: string): false => {
      this.finish(a, { ok: false, code, message, image: this.settings.image });
      return false;
    };
    if (!this.settings.sleepEnabled) return refuse('invalid_job', SLEEP_OFF);
    if (!a.bypass && this.state.paused) {
      this.hold(a, 'pause', null);
      return false;
    }
    const now = this.now();
    const places = this.state.sleep.places.filter((p) => p.at > now - HOUR_MS);
    const mine = places.filter((p) => p.handle === a.handle && p.type === a.type).length;
    if (mine >= SLEEP_PLACES_PER_HOUR) return refuse('busy', `Refused: ${mine} ${a.type} jobs of this workspace in the last hour already.`);
    if (places.length >= SLEEP_PLACES_PER_HOUR_IN_ALL) return refuse('busy', `Refused: ${places.length} start and stop jobs in the last hour already.`);
    this.state.sleep.places.push({ id: a.id, type: a.type as SleepJobType, handle: a.handle, at: now });
    return true;
  }

  private begin(a: Active): void {
    const now = this.now();
    a.phase = 'running';
    a.startedAt = now;
    // How often it ran, with its entry in the window; and that it ran, for good. A start or a stop
    // is kept apart, so that it pushes out nothing of `ran` or of status's list.
    const entry = windowEntry(this.state.window, a, now);
    if (entry) entry.runs++;
    if (isSleepJob(a.type)) {
      if (!this.state.sleep.ran.some((r) => r.id === a.id)) this.state.sleep.ran.push({ id: a.id, type: a.type, handle: a.handle, at: now });
    } else {
      if (!this.state.ran.some((r) => r.id === a.id)) this.state.ran.push({ id: a.id, type: a.type as DayJobType, handle: a.handle, at: now });
      const recent = this.recent(a.id);
      if (recent) {
        recent.runs++;
        recent.endedAt = null;
      } else this.state.recent.push({ id: a.id, type: a.type as DayJobType, handle: a.handle, runs: 1, firstSeen: now, endedAt: null, ok: null, code: null });
    }
    // Nothing runs without its record: its entry among the accepted jobs, so that a kill from here
    // on is told as an interrupted end, and its id with the count of its run.
    if (!this.save()) {
      return this.finish(a, { ok: false, code: 'docker_error', message: `Not run: the provisioner cannot write its state (${this.saveError}).`, image: this.settings.image });
    }
    this.log.info('job.started', { id: a.id, type: a.type, handle: a.handle, run: entry?.runs });
    const run = this.execute(a)
      .catch((error): Outcome => ({ ok: false, code: 'docker_error', message: `Docker could not be asked: ${errorText(error)}`, image: this.settings.image }))
      .then((outcome) => this.finish(a, outcome));
    this.runs.add(run);
    void run.finally(() => this.runs.delete(run));
  }

  private finish(a: Active, outcome: Outcome): void {
    if (this.dead) return;
    this.active.delete(a.id);
    this.dropReports(a.id);
    const recent = this.recent(a.id);
    if (recent) {
      recent.endedAt = this.now();
      recent.ok = outcome.ok;
      recent.code = outcome.code;
    }
    // A job that never ran ends on the hub's account; one that ran, within the day's limits.
    (a.startedAt === null ? this.hubLog : this.log)[outcome.ok ? 'info' : 'warn']('job.done', { id: a.id, type: a.type, handle: a.handle, ok: outcome.ok, code: outcome.code, message: outcome.message });
    const entry = this.state.accepted.find((x) => x.id === a.id);
    if (entry) {
      // A start's or a stop's with its time: its end is told for an hour from then.
      entry.outcome = { ok: outcome.ok, code: outcome.code, message: redact(outcome.message).slice(0, MESSAGE_LIMIT), image: outcome.image.slice(0, 300), ...(isSleepJob(a.type) ? { at: this.now() } : {}) };
      this.reportEnd(entry, outcome);
    } else {
      this.report(a.id, this.doneBody(outcome));
    }
    // Its outcome, so that a restart before the hub has taken it tells the same end.
    this.save();
    this.pump();
    // What runs changed; the hub hears it now rather than in 5 minutes.
    if (isSleepJob(a.type) && a.startedAt !== null) void this.sendInventory();
  }

  /** The end of an accepted job; once the hub has taken it (or refused it for good), nothing more is told of it. */
  private reportEnd(entry: AcceptedJob, outcome: { ok: boolean; code: string | null; message: string; image: string }): void {
    this.report(entry.id, this.doneBody(outcome as Outcome), (answer) => {
      this.state.accepted = this.state.accepted.filter((x) => x !== entry);
      // Of a start or a stop, which come often, this goes to disk with the next save (the clock's
      // round, every 15 seconds, or the next job's): told again after a kill before then, the end is
      // answered job_ended and changes nothing.
      if (!isSleepJob(entry.type)) this.save();
      // The hub took the job for not accepted (its ten minutes, say): it writes it again only at a
      // new connection, so it gets one.
      if (answer.status === 409 && answer.code === 'not_accepted') this.freshStart(`the end of ${entry.id} was answered not_accepted`);
    });
  }

  /** A new connection, at most every 5 minutes, so that the hub writes again what waits for one. */
  private freshStart(reason: string): void {
    const now = this.now();
    if (!this.stream.connected || now - this.lastFreshStart < 5 * 60_000) return;
    this.lastFreshStart = now;
    this.log.info('hub.reconnect', { reason });
    this.stream.reconnect();
  }

  private doneBody(o: Outcome): Record<string, unknown> {
    return { done: true, ok: o.ok, code: o.code, message: redact(o.message).slice(0, MESSAGE_LIMIT), image: o.image };
  }

  // ----------------------------------------------------------------------------- the work

  private managedLabels(handle: string, labels: Record<string, string>): boolean {
    return labels[PROVISIONED_LABEL] === this.settings.machine && !this.state.released.includes(handle);
  }

  private async execute(a: Active): Promise<Outcome> {
    switch (a.type) {
      case 'create':
        return this.create(a);
      case 'remove':
        return this.remove(a);
      case 'start':
        return this.startWorkspace(a);
      case 'stop':
        return this.stopWorkspace(a);
    }
  }

  /**
   * Whether this provisioner starts and stops the workspace of that container: one it
   * made (its label, not released, not forbidden by forbid-sleep), or one the administrator said may
   * sleep (allow-sleep). Adopting is about removal and gives no such right.
   */
  private maySleep(c: ContainerInfo & { handle: string }): boolean {
    if (this.state.sleep.forbidden.includes(c.handle)) return false;
    return this.managedLabels(c.handle, c.labels) || this.state.sleep.allowed.includes(c.handle);
  }

  /** The workspace container of a start or a stop, and whether it may; a reason when not. */
  private async sleepTarget(a: Active): Promise<{ container: ContainerInfo & { handle: string }; all: ContainerInfo[] } | Outcome> {
    const s = this.settings;
    const fail = (code: FailCode, message: string): Outcome => ({ ok: false, code, message, image: s.image });
    // The switch, once more right before anything is touched.
    if (!s.sleepEnabled) return fail('invalid_job', SLEEP_OFF);
    const all = await this.docker.containers();
    const container = workspaceContainers(all).find((c) => c.handle === a.handle);
    if (!container) return fail('not_managed', `There is no workspace container ${workspaceNames(a.handle).container}.`);
    if (!this.maySleep(container)) {
      const why = this.state.sleep.forbidden.includes(a.handle) ? 'the administrator forbade it to sleep (board-provisioner forbid-sleep)' : `it carries no label ${PROVISIONED_LABEL}=${s.machine} and the administrator has not said it may sleep (board-provisioner allow-sleep)`;
      return fail('not_managed', `${container.name} is not started or stopped by this provisioner: ${why}.`);
    }
    return { container, all };
  }

  /** The record for `status`; written with the job's end (finish), which follows at once. */
  private recordSleep(a: Active, ok: boolean, note: string | null): void {
    this.state.sleep.record.push({ at: this.now(), type: a.type as SleepJobType, handle: a.handle, job: a.id, ok, note });
  }

  /**
   * `docker start` of the workspace's container, as it is. Refused with
   * `memory_budget` when the memory limits of the containers that run, with this one, pass
   * PROVISION_MEMORY_BUDGET (the hub then makes room first). The hub waits for the runner.
   */
  private async startWorkspace(a: Active): Promise<Outcome> {
    const s = this.settings;
    const target = await this.sleepTarget(a);
    if ('ok' in target) {
      this.recordSleep(a, false, target.code);
      return target;
    }
    const { container: c, all } = target;
    const fail = (code: FailCode, message: string): Outcome => {
      this.recordSleep(a, false, code);
      return { ok: false, code, message, image: c.image || s.image };
    };
    if (c.running) {
      this.recordSleep(a, true, 'already');
      return { ok: true, code: null, message: `${c.name} runs already.`, image: c.image || s.image };
    }
    const running = workspaceContainers(all).filter((x) => x.running && x.name !== c.name);
    const committed = running.reduce((sum, x) => sum + (x.memory > 0 ? x.memory : s.memoryBytes), 0);
    const mine = c.memory > 0 ? c.memory : s.memoryBytes;
    if (committed + mine > s.memoryBudgetBytes) {
      return fail('memory_budget', `The memory limits of the ${running.length} workspace containers that run (${gib(committed)}) and this one (${gib(mine)}) exceed PROVISION_MEMORY_BUDGET (${s.memoryBudget}).`);
    }
    const hub = all.find((x) => x.name === s.hubContainer);
    if (!hub?.running) return fail('hub_missing', `The hub's container ${s.hubContainer} is not running.`);
    try {
      await this.docker.startContainer(c.id);
    } catch (error) {
      return fail('start_failed', `docker start of ${c.name} failed: ${errorText(error)}`);
    }
    const after = await this.docker.container(c.name).catch(() => null);
    if (!after || after.id !== c.id || !after.running) return fail('start_failed', `${c.name} is not running after docker start.`);
    this.log.info('workspace.started', { handle: a.handle, job: a.id });
    this.recordSleep(a, true, null);
    return { ok: true, code: null, message: `Started ${c.name}.`, image: after.image || s.image };
  }

  /**
   * `docker stop` with the time the workspace's database needs to shut down
   * cleanly (its own stop time, else 30 seconds); the container and everything else stay. Refused for
   * a container that started less than 2 minutes ago, and beyond 6 stops an hour: a hub that is not
   * the owner's any more could otherwise cut every run. The stop is counted before Docker is asked.
   */
  private async stopWorkspace(a: Active): Promise<Outcome> {
    const s = this.settings;
    const target = await this.sleepTarget(a);
    if ('ok' in target) {
      this.recordSleep(a, false, target.code);
      return target;
    }
    const { container: c } = target;
    const fail = (code: FailCode, message: string): Outcome => {
      this.recordSleep(a, false, code);
      return { ok: false, code, message, image: c.image || s.image };
    };
    if (!c.running) {
      this.recordSleep(a, true, 'already');
      return { ok: true, code: null, message: `${c.name} is stopped already.`, image: c.image || s.image };
    }
    const now = this.now();
    if (c.startedAt === null || now - c.startedAt < s.sleepYoungMs) {
      return fail('busy', `Refused: ${c.name} started less than ${s.sleepYoungMs / 60_000} minutes ago.`);
    }
    const stops = this.state.sleep.stops.filter((x) => x.handle === a.handle && x.at > now - HOUR_MS).length;
    if (stops >= s.sleepStopsPerHour) return fail('busy', `Refused: ${c.name} was stopped ${stops} times in the last hour already.`);
    // Counted on disk before Docker is asked, so that a kill during the stop does not forget it.
    this.state.sleep.stops.push({ handle: a.handle, at: now });
    if (!this.save()) return fail('docker_error', `Not run: the provisioner cannot write its state (${this.saveError}).`);
    const seconds = Math.min(c.stopTimeout ?? STOP_SECONDS, STOP_SECONDS_MOST);
    let clean: boolean;
    try {
      ({ clean } = await this.docker.stopContainer(c.id, seconds));
    } catch (error) {
      return fail('docker_error', `docker stop of ${c.name} failed: ${errorText(error)}`);
    }
    this.log.info('workspace.stopped', { handle: a.handle, job: a.id, clean });
    this.recordSleep(a, true, clean ? null : 'unclean');
    return {
      ok: true,
      code: null,
      message: clean ? `Stopped ${c.name}; its database shut down cleanly.` : `Stopped ${c.name}, which did not end within ${seconds} seconds and was killed; its database recovers at its next start.`,
      image: c.image || s.image,
    };
  }

  private async create(a: Active): Promise<Outcome> {
    const s = this.settings;
    const names = workspaceNames(a.handle);
    const fail = (code: FailCode, message: string): Outcome => ({ ok: false, code, message, image: s.image });
    const containers = await this.docker.containers();
    const [networks, volumes] = await Promise.all([this.docker.networks([names.network]), this.docker.volumes(names.volumes)]);
    // exists_unmanaged: a container, network or volume of that name exists without its label.
    const foreign: string[] = [];
    const own = containers.find((c) => c.name === names.container);
    if (own && !this.managedLabels(a.handle, own.labels)) foreign.push(`the container ${own.name}`);
    for (const n of networks) if (!this.managedLabels(a.handle, n.labels)) foreign.push(`the network ${n.name}`);
    for (const v of volumes) if (!this.managedLabels(a.handle, v.labels)) foreign.push(`the volume ${v.name}`);
    const prep = containers.find((c) => c.name === names.prep);
    if (prep && prep.labels[WORKSPACE_LABEL] !== a.handle) foreign.push(`the container ${prep.name}`);
    if (foreign.length > 0) {
      const adopted = this.adoptionOf(a.handle) ? ' It was adopted, which lets a remove job remove it; a create job never makes it again.' : '';
      return fail('exists_unmanaged', `${foreign.join(', ')} exists without the label ${PROVISIONED_LABEL}=${s.machine}: made by hand or by another provisioner, so it is left alone.${adopted}`);
    }
    // full and memory_budget count every workspace container on the machine, made by hand too;
    // the job's own (one this provisioner made, given again) is not counted twice. No other create
    // runs meanwhile, so what is counted here is all there is.
    const others = workspaceContainers(containers).filter((c) => c.name !== names.container);
    const byHand = others.filter((c) => !this.managedLabels(c.handle, c.labels)).length;
    if (others.length + 1 > s.maxWorkspaces) {
      return fail('full', `The machine holds ${others.length} workspace containers (${byHand} made by hand), and PROVISION_MAX_WORKSPACES is ${s.maxWorkspaces}.`);
    }
    // With sleeping on, the budget counts the containers that run, and a create
    // counts as a start does; with it off, every workspace container.
    const running = others.filter((c) => c.running || !s.sleepEnabled);
    const committed = running.reduce((sum, c) => sum + (c.memory > 0 ? c.memory : s.memoryBytes), 0);
    if (committed + s.memoryBytes > s.memoryBudgetBytes) {
      return fail('memory_budget', `The memory limits of the ${running.length} workspace containers that run (${gib(committed)}) and this one (${s.memory}) exceed PROVISION_MEMORY_BUDGET (${s.memoryBudget}).`);
    }
    if (!(await this.docker.imageId(s.image))) return fail('image_missing', `The image ${s.image} is not on this machine; the provisioner never pulls one. Build it with docker build -f docker/workspace.Dockerfile -t ${s.image} .`);
    // scripts/start-provisioner looked at it at this start; Docker may have lost it since.
    const named = namedRuntime(s);
    if (named && !(await this.docker.hasRuntime(named))) {
      return fail('docker_error', `The runtime ${named} (PROVISION_RUNTIME) is not configured in Docker (docker info lists the runtimes it has).`);
    }
    const hub = containers.find((c) => c.name === s.hubContainer);
    if (!hub?.running) return fail('hub_missing', `The hub's container ${s.hubContainer} is not running.`);
    this.keepVolumes(a.handle, 'a workspace of this handle is made again, with these volumes');
    const token = a.token;
    if (!token) return fail('busy', 'The job has no token yet.');
    const { result, lastStep } = await runCreate(this.scriptOpts, a.handle, token, (step: Step) => {
      a.step = step;
      this.log.info('job.step', { id: a.id, type: a.type, handle: a.handle, step });
      this.report(a.id, { step });
    });
    if (result.code === 0 && !result.timedOut) {
      const started = await this.docker.container(names.container).catch(() => null);
      // A runtime that is not Docker's default is named; one the provisioner did
      // not name itself was kept from the container it replaced.
      const runtime = started?.runtime && started.runtime !== DEFAULT_RUNTIME ? `, runtime ${started.runtime}${started.runtime === named ? '' : ', kept from the container it replaced'}` : '';
      return { ok: true, code: null, message: `Made the workspace: ${names.container} started, with its network and four volumes${runtime}.`, image: started?.image || s.image };
    }
    const tail = scriptTail(result);
    const why = result.timedOut ? 'did not end in time' : result.error ? `could not be started (${result.error})` : `ended with exit code ${result.code ?? result.signal}`;
    if (result.code === EXIT_EXISTS_UNMANAGED) return fail('exists_unmanaged', `scripts/add-workspace found an object without the label ${PROVISIONED_LABEL}=${s.machine} and left everything alone: ${tail}`);
    const code: FailCode = lastStep === 'start' ? 'start_failed' : lastStep === 'prepare' ? 'prepare_failed' : 'docker_error';
    return fail(code, `scripts/add-workspace ${why}${lastStep ? ` at the step ${lastStep}` : ''}: ${tail}`);
  }

  private async remove(a: Active): Promise<Outcome> {
    const s = this.settings;
    const names = workspaceNames(a.handle);
    const fail = (code: FailCode, message: string): Outcome => ({ ok: false, code, message, image: s.image });
    // The switch, once more right before anything is touched.
    if (!s.removeEnabled) return fail('invalid_job', REMOVALS_OFF);
    // The labels are looked at on the objects themselves, now, right before the script.
    const containers = await this.docker.containers();
    const [networks, volumes] = await Promise.all([this.docker.networks([names.network]), this.docker.volumes(names.volumes)]);
    const container = containers.find((c) => c.name === names.container);
    const network = networks[0];
    // An adoption is of its container, by its id, looked at here once more.
    let adoption = this.adoptionOf(a.handle);
    if (adoption && container?.id !== adoption.container) {
      this.endAdoption(a.handle, container ? 'its container was replaced by another container' : 'its container is gone');
      adoption = null;
    }
    const adopted = adoption !== null;
    const mayRemove = (labels: Record<string, string>) => this.managedLabels(a.handle, labels) || adopted;
    const refused: string[] = [];
    if (container && !mayRemove(container.labels)) refused.push(`the container ${container.name}`);
    if (network && !mayRemove(network.labels)) refused.push(`the network ${network.name}`);
    if (refused.length > 0) {
      return fail('not_managed', `${refused.join(' and ')} carries no label ${PROVISIONED_LABEL}=${s.machine} and was not adopted: a workspace made by hand is never removed.`);
    }
    let image = container?.image || s.image;
    let message: string;
    let gone: string[] = [];
    if (container || network) {
      // What carries the label is looked at again by the script itself, as it acts (--managed); an
      // adopted workspace carries none, and the script acts on its container by its id alone.
      const labelled = [container?.labels, network?.labels].every((labels) => labels === undefined || this.managedLabels(a.handle, labels));
      // What is there, by Docker's ids, is written before the script, so that a kill during
      // it does not lose what it took; without a written state the script does not run.
      const entry = this.state.accepted.find((x) => x.id === a.id);
      if (entry) entry.removing = { at: this.now(), container: container ? { name: container.name, id: container.id } : null, network: network ? { name: network.name, id: network.id } : null };
      if (!this.save()) {
        if (entry) delete entry.removing;
        return fail('docker_error', `Not run: the provisioner cannot write its state (${this.saveError}).`);
      }
      const { result } = await runRemove(this.scriptOpts, a.handle, labelled, adoption?.container ?? null);
      const ok = result.code === 0 && !result.timedOut;
      // What went is looked at and recorded whatever the script's end.
      const went = await this.whatWent(container, network);
      const there = [...(container ? [`container ${container.name}`] : []), ...(network ? [`network ${network.name}`] : [])];
      gone = went ?? (ok ? there : []);
      if (gone.length > 0) this.state.taken.push({ at: this.now(), kind: 'removal', handle: a.handle, job: a.id, names: gone });
      if (entry) delete entry.removing;
      if (!ok) {
        this.save();
        const said = went === null ? ' Whether it removed anything could not be looked at: Docker did not answer.' : gone.length > 0 ? ` Before that it removed ${gone.join(' and ')}.` : ' It removed nothing.';
        if (result.code === EXIT_EXISTS_UNMANAGED) {
          const what = adopted ? 'another container under the adopted one\'s name' : `an object without the label ${PROVISIONED_LABEL}=${s.machine}`;
          return fail('not_managed', `scripts/remove-workspace found ${what} and left everything alone: ${scriptTail(result)}${said}`);
        }
        return fail('docker_error', `scripts/remove-workspace ${result.timedOut ? 'did not end in time' : `ended with exit code ${result.code ?? result.signal}`}: ${scriptTail(result)}${said}`);
      }
      message = `Removed the container and the network of ${names.container}.`;
    } else {
      image = s.image;
      message = `No container or network of ${names.container} was there to remove.`;
      // A removal that ended well is recorded, also when nothing was there.
      this.state.taken.push({ at: this.now(), kind: 'removal', handle: a.handle, job: a.id, names: [] });
    }
    // Volumes are put down for deletion only by a removal that ended well.
    message += ` ${this.recordDeletion(a, volumes, adopted)}`;
    if (adopted) this.endAdoption(a.handle, 'its workspace was removed');
    this.save();
    return { ok: true, code: null, message, image };
  }

  /**
   * Which of the container and the network that were there before are gone now, by
   * Docker's ids, so that one made again under the name is not taken for them; null when Docker
   * cannot be asked.
   */
  private async whatWent(container: { name: string; id: string } | null | undefined, network: { name: string; id: string } | null | undefined): Promise<string[] | null> {
    try {
      const after = await this.docker.containers();
      const networks = network ? await this.docker.networks([network.name]) : [];
      const gone: string[] = [];
      if (container && !after.some((c) => c.id === container.id)) gone.push(`container ${container.name}`);
      if (network && !networks.some((n) => n.id === network.id)) gone.push(`network ${network.name}`);
      return gone;
    } catch (error) {
      this.log.warn('workspace.not-looked-at', { reason: `after a removal, Docker could not be asked what went: ${errorText(error)}` });
      return null;
    }
  }

  private adoptionOf(handle: string): Adoption | null {
    return this.state.adopted.find((x) => x.handle === handle) ?? null;
  }

  /** Adopted is that one container. */
  private isAdopted(c: ContainerInfo & { handle: string }): boolean {
    return this.adoptionOf(c.handle)?.container === c.id;
  }

  private endAdoption(handle: string, reason: string): void {
    if (!this.adoptionOf(handle)) return;
    this.state.adopted = this.state.adopted.filter((x) => x.handle !== handle);
    this.log.info('workspace.adoption-ended', { handle, reason });
    this.save();
  }


  /** The four volumes are kept and deleted PROVISION_GRACE_DAYS later, exactly those, and only while they still carry the label. */
  private recordDeletion(a: Active, volumes: readonly VolumeInfo[], adopted: boolean): string {
    const recorded: RecordedVolume[] = [];
    const left: string[] = [];
    for (const v of volumes) {
      if (this.managedLabels(a.handle, v.labels)) recorded.push({ name: v.name, createdAt: v.createdAt, label: PROVISIONED_LABEL, value: this.settings.machine });
      else if (adopted && v.labels[WORKSPACE_LABEL] === a.handle) recorded.push({ name: v.name, createdAt: v.createdAt, label: WORKSPACE_LABEL, value: a.handle });
      else left.push(v.name);
    }
    const leftText = left.length > 0 ? ` Left alone, without the label: ${left.join(', ')}.` : '';
    if (recorded.length === 0) return `No volumes to delete.${leftText}`;
    const existing = this.state.deletions.find((d) => d.handle === a.handle);
    if (existing) {
      // A remove given again keeps the first deadline, and adds a volume it did not have.
      for (const r of recorded) if (!existing.volumes.some((v) => v.name === r.name)) existing.volumes.push(r);
      this.save();
      return `The volumes are deleted on ${iso(existing.deleteAt)}.${leftText}`;
    }
    const now = this.now();
    const deletion: PendingDeletion = { handle: a.handle, volumes: recorded, removedAt: now, deleteAt: now + Math.round(this.settings.graceDays * DAY_MS), job: a.id };
    this.state.deletions.push(deletion);
    this.save();
    this.log.info('volumes.pending', { handle: a.handle, volumes: recorded.map((r) => r.name).join(','), deleteAt: iso(deletion.deleteAt) });
    return `Kept ${recorded.map((r) => r.name).join(', ')}; they are deleted on ${iso(deletion.deleteAt)} (board-provisioner keep ${a.handle} keeps them).${leftText}`;
  }

  /**
   * For `keep` and `release-ownership`: takes the pending deletion of a handle's volumes
   * back, also one under way, which stops before its next volume. Waits for the volume Docker may be
   * deleting at that moment, and names what had gone already: what this deletion recorded, and a
   * volume it had marked that is gone, which a kill can have left unrecorded.
   */
  private async takeBack(handle: string, reason: string): Promise<{ kept: boolean; gone: string[]; unsure: boolean; unfinished: boolean }> {
    const d = this.state.deletions.find((x) => x.handle === handle);
    if (!this.keepVolumes(handle, reason)) return { kept: false, gone: [], unsure: false, unfinished: false };
    // At most 10 seconds, within the 15 a command's client waits: the listing is taken back already.
    const underWay = this.underWay.get(handle);
    const unfinished = underWay ? (await Promise.race([underWay.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), 10_000))])) : false;
    if (!d) return { kept: true, gone: [], unsure: false, unfinished };
    const recorded = () => this.state.taken.filter((t) => t.kind === 'deletion' && t.handle === handle && t.job === d.job).flatMap((t) => t.names);
    const marked = d.volumes.filter((v) => v.deletingSince !== undefined && !recorded().includes(v.name));
    let unsure = false;
    if (marked.length > 0) {
      try {
        const now = await this.docker.volumes(marked.map((v) => v.name));
        const gone = marked.filter((r) => {
          const v = now.find((x) => x.name === r.name);
          return !v || v.createdAt !== r.createdAt;
        });
        if (gone.length > 0) {
          this.state.taken.push({ at: Math.min(...gone.map((r) => r.deletingSince!)), kind: 'deletion', handle, job: d.job, names: gone.map((r) => r.name) });
          this.save();
        }
      } catch (error) {
        unsure = true;
        this.log.warn('volumes.not-looked-at', { handle, reason: errorText(error) });
      }
    }
    return { kept: true, gone: recorded(), unsure, unfinished };
  }

  /** What `keep` and `release-ownership` say of the volumes that had gone already. */
  private goneSaid(handle: string, back: { gone: string[]; unsure: boolean; unfinished: boolean }): string {
    const left = workspaceNames(handle).volumes.filter((v) => !back.gone.includes(v));
    const said: string[] = [];
    if (back.gone.length > 0) said.push(`${back.gone.join(', ')} had been deleted already.`);
    if (back.unfinished) said.push('Docker had not finished deleting a volume at that moment; whether it went, status shows (its record).');
    if (back.unsure) said.push('Whether a volume marked for deletion had gone could not be looked at: Docker did not answer.');
    if (left.length > 0) said.push(`Remove the others by hand when they are not needed: docker volume rm ${left.join(' ')}`);
    return said.map((x) => ` ${x}`).join('');
  }

  /** Cancels a pending deletion, with the reason in the log. */
  private keepVolumes(handle: string, reason: string): boolean {
    const before = this.state.deletions.length;
    this.state.deletions = this.state.deletions.filter((d) => d.handle !== handle);
    if (this.state.deletions.length === before) return false;
    this.log.info('volumes.kept', { handle, reason });
    this.save();
    return true;
  }

  /**
   * Deletes the volumes whose grace is over. Public for the tests. Not while removals are off (rule
   * 16): those wait, and go on when they are on again; nor while the state cannot be written.
   */
  async sweepDeletions(): Promise<void> {
    if (!this.settings.removeEnabled || !this.recordWorks) return;
    const now = this.now();
    for (const d of [...this.state.deletions]) {
      // The one under way is finished; once the stop has begun, no other begins.
      if (this.stopping) break;
      if (d.deleteAt > now) continue;
      if ([...this.active.values()].some((a) => a.handle === d.handle) || this.deleting.has(d.handle)) continue;
      this.deleting.add(d.handle);
      const run = this.deleteVolumes(d);
      this.underWay.set(d.handle, run.then(() => undefined, () => undefined));
      try {
        await run;
      } catch (error) {
        this.log.warn('volumes.delete-failed', { handle: d.handle, error: errorText(error), retryAt: iso(now + 60 * 60_000) });
        d.deleteAt = now + 60 * 60_000;
        this.save();
      } finally {
        this.deleting.delete(d.handle);
        this.underWay.delete(d.handle);
        this.pump();
      }
    }
  }

  private async deleteVolumes(d: PendingDeletion): Promise<void> {
    const names = workspaceNames(d.handle);
    // Never while a workspace of that handle exists again.
    if ((await this.docker.containers()).some((c) => c.name === names.container)) {
      this.keepVolumes(d.handle, 'a workspace of this handle exists again');
      return;
    }
    const current = await this.docker.volumes(d.volumes.map((v) => v.name));
    const failed: RecordedVolume[] = [];
    const waiting: RecordedVolume[] = [];
    const deleted: string[] = [];
    const before: RecordedVolume[] = [];
    for (const r of d.volumes) {
      // `keep` or `release-ownership` took the deletion back meanwhile: no further volume.
      if (!this.state.deletions.includes(d)) break;
      // Exactly the volumes recorded for that handle, and only while they still carry the label.
      if (!names.volumes.includes(r.name)) continue;
      const v = current.find((c) => c.name === r.name);
      if (!v) {
        // Marked, and gone: Docker deleted it right before the provisioner was stopped
        // without writing its state (a kill, the power).
        if (r.deletingSince !== undefined) {
          before.push(r);
          this.log.info('volumes.deleted', { handle: d.handle, volume: r.name, note: 'before the provisioner was stopped; recorded now' });
        } else this.log.info('volumes.gone', { handle: d.handle, volume: r.name });
        continue;
      }
      if (v.createdAt !== r.createdAt) {
        // Marked: the recorded one was deleted before a kill, and this one was made again under its
        // name since (Docker's creation time tells them apart; a volume has no other id).
        if (r.deletingSince !== undefined) {
          before.push(r);
          this.log.info('volumes.deleted', { handle: d.handle, volume: r.name, note: 'before the provisioner was stopped; recorded now; the volume of that name now is another one, left alone' });
        } else this.log.warn('volumes.kept', { handle: d.handle, volume: r.name, reason: 'a volume of this name was made again after the workspace was removed' });
        continue;
      }
      if (v.labels[r.label] !== r.value) {
        this.log.warn('volumes.kept', { handle: d.handle, volume: r.name, reason: `it no longer carries ${r.label}=${r.value}` });
        continue;
      }
      // Marked in the state on disk before Docker is asked, so that a deletion is never
      // lost from the record; without a written state, not deleted now.
      r.deletingSince = this.now();
      if (this.dead || !this.save()) {
        delete r.deletingSince;
        waiting.push(r);
        continue;
      }
      // The mark is written and `docker volume rm` starts in the same turn: no command comes between
      // them. A `keep` that comes while Docker deletes it lets it go and stops what is after it.
      try {
        await this.docker.removeVolume(r.name);
        deleted.push(r.name);
        this.log.info('volumes.deleted', { handle: d.handle, volume: r.name });
      } catch (error) {
        delete r.deletingSince;
        this.log.warn('volumes.delete-failed', { handle: d.handle, volume: r.name, error: errorText(error) });
        failed.push(r);
      }
    }
    const listed = this.state.deletions.includes(d);
    this.state.deletions = this.state.deletions.filter((x) => x !== d);
    // What could not be deleted: tried again in an hour; what was not tried (no state written): when
    // due. Nothing of a deletion that was taken back.
    const left = [...failed, ...waiting];
    if (listed && left.length > 0) this.state.deletions.push({ ...d, volumes: left, deleteAt: failed.length > 0 ? this.now() + 60 * 60_000 : d.deleteAt });
    if (before.length > 0) this.state.taken.push({ at: Math.min(...before.map((r) => r.deletingSince!)), kind: 'deletion', handle: d.handle, job: d.job, names: before.map((r) => r.name) });
    if (deleted.length > 0) this.state.taken.push({ at: this.now(), kind: 'deletion', handle: d.handle, job: d.job, names: deleted });
    this.save();
  }


  // ----------------------------------------------------------------------------- the clock

  /** Held jobs whose window opened, deletions that are due, and the state's housekeeping. Public for the tests. */
  async tick(): Promise<void> {
    if (this.ticking || this.stopping) return;
    this.ticking = true;
    // The stop waits for a round that is under way.
    const round = this.round();
    this.clockRound = round;
    try {
      await round;
    } finally {
      this.ticking = false;
      this.clockRound = null;
    }
  }

  /** One round of the clock; its parts do not depend on one another. */
  private async round(): Promise<void> {
    try {
      const held = [...this.active.values()].filter((a) => a.phase === 'held' && a.heldReason === 'window').sort((x, y) => x.receivedAt - y.receivedAt);
      // Decided again: accepted when the window has room, else held with the time it opens.
      for (const a of held) this.gate(a);
      // A job sent and not accepted for 2 minutes goes back to queued, and the hub
      // writes it again only at a new connection. One that waits that long for its newer copy gets one.
      const now = this.now();
      if ([...this.active.values()].some((a) => a.phase === 'stale' && a.staleSince !== null && now - a.staleSince > 150_000)) {
        this.freshStart('a job waits for a newer copy, which the hub writes at a new connection');
      }
      // The parts of the round do not depend on one another; a Docker that cannot be asked
      // stops neither the save, the log's minute nor the places.
      try {
        await this.lookAfterKills();
      } catch (error) {
        this.log.warn('workspace.not-looked-at', { reason: `what an interrupted removal took could not be looked at: ${errorText(error)}` });
      }
      try {
        await this.sweepDeletions();
      } catch (error) {
        this.log.warn('volumes.not-looked-at', { reason: errorText(error) });
      }
      try {
        await this.checkAdoptions();
      } catch (error) {
        this.log.warn('workspace.not-looked-at', { reason: `the adoptions could not be checked: ${errorText(error)}` });
      }
    } catch (error) {
      this.log.error('provisioner.tick-failed', { error: errorText(error) });
    }
    try {
      this.hubLog.roll(this.now());
      // A state that could not be written is tried again; what waits goes on.
      this.save();
      this.pump();
    } catch (error) {
      this.log.error('provisioner.tick-failed', { error: errorText(error) });
    }
  }

  /**
   * For a removal killed during its script, which of what it had marked is gone, by Docker's
   * ids; recorded at the mark's time, and told to the hub with its end, as interrupted. When
   * Docker cannot be asked, the next round of the clock tries again, and the end waits for it. A
   * container or network that is gone is taken for removed by the job; it may have been removed by
   * hand meanwhile, which the record cannot tell.
   */
  private async lookAfterKills(): Promise<void> {
    for (const x of [...this.afterKill]) {
      const mark = x.removing!;
      const gone = await this.whatWent(mark.container, mark.network);
      // An entry whose mark is gone meanwhile is no longer this look's to tell.
      if (x.removing !== mark || !this.state.accepted.includes(x)) {
        this.afterKill.splice(this.afterKill.indexOf(x), 1);
        continue;
      }
      if (gone === null) continue;
      this.afterKill.splice(this.afterKill.indexOf(x), 1);
      if (gone.length > 0) this.state.taken.push({ at: mark.at, kind: 'removal', handle: x.handle, job: x.id, names: gone });
      delete x.removing;
      this.save();
      const said = gone.length > 0 ? `; before that it had removed ${gone.join(' and ')}` : '; it had removed nothing';
      this.log.warn('job.interrupted', { id: x.id, type: x.type, handle: x.handle, code: 'docker_error', removed: gone.join(',') || undefined });
      // Kept as its outcome, so that a restart before the hub has heard it tells the same.
      x.outcome = { ok: false, code: 'docker_error', message: `${INTERRUPTED}${said}.`, image: this.settings.image };
      this.save();
      this.reportEnd(x, x.outcome);
    }
  }

  /**
   * An adoption is of one container. It ends once no container of its name has that id,
   * gone or replaced, by this provisioner or by hand: a workspace made later under that handle is not
   * adopted by it. Looked at at the start (the first round of the clock) and at every round.
   */
  private async checkAdoptions(): Promise<void> {
    if (this.state.adopted.length === 0) return;
    const containers = await this.docker.containers();
    for (const x of [...this.state.adopted]) {
      const c = containers.find((y) => y.name === workspaceNames(x.handle).container);
      if (!c) this.endAdoption(x.handle, 'its container is gone');
      else if (c.id !== x.container) this.endAdoption(x.handle, 'its container was replaced by another container');
    }
  }

  // ----------------------------------------------------------------------------- reports

  private report(id: string, body: Record<string, unknown>, onAnswer?: (answer: Answer) => void): void {
    if (this.dead) return;
    this.outbox.push({ id, body, kind: kindOf(body), onAnswer });
    // Bounded: a hub that never takes reports cannot fill the memory.
    if (this.outbox.length > 5000) this.outbox.splice(0, this.outbox.length - 5000);
    void this.flush();
  }

  /**
   * A job that has ended does not tell the hub any more that it was accepted or held; such
   * a report waiting for the hub is taken out, so that its end goes next. One on its way is taken
   * out when the hub has answered it.
   */
  private dropReports(id: string): void {
    for (let i = this.outbox.length - 1; i >= 0; i--) {
      const item = this.outbox[i]!;
      if (item.id !== id || (item.kind !== 'accepted' && item.kind !== 'held')) continue;
      item.dropped = true;
      if (item !== this.sending) this.outbox.splice(i, 1);
    }
    // What made the job wait is gone with them: its end goes out at once.
    this.waitUntil.delete(id);
  }

  /**
   * Sends the waiting reports while the hub is connected: each job's in their order, the jobs one
   * beside the other, so that a report the hub does not take (5xx, 429) holds up its own job's later
   * ones and no other job's. A job whose report failed waits, longer each time, and goes
   * after the others; a pass goes on with the jobs it has not tried, whatever the number of refusals
   * before them, and tries each job once. One that has ended drops a report other than its
   * end that failed. A failed connection, 401 or 403 holds up all. Public for the tests.
   */
  flush(): Promise<void> {
    if (this.flushing) {
      // Asked while a pass runs: once more after it, for what came too late for it.
      this.flushAgain = true;
      return this.flushing;
    }
    this.flushing = (async () => {
      try {
        do {
          this.flushAgain = false;
          await this.flushPass();
        } while (this.flushAgain && this.stream.connected && !this.dead);
      } finally {
        this.flushing = null;
      }
    })();
    return this.flushing;
  }

  private async flushPass(): Promise<void> {
    // Each job is tried at most once a pass; while it stops, also one that waits (the last chance).
    const refusedNow = new Set<string>();
    const ready = (id: string) => !refusedNow.has(id) && (this.stopping || (this.waitUntil.get(id) ?? 0) <= Date.now());
    while (this.stream.connected && !this.dead) {
      const item = this.outbox.find((x) => ready(x.id));
      if (!item) break;
      let answer: Answer;
      this.sending = item;
      try {
        answer = await this.hub.postEvent(item.id, item.body);
      } catch (error) {
        this.hubLog.warn('report.failed', { id: item.id, error: errorText(error) });
        // One taken out while it was on its way is not sent again.
        if (item.dropped) this.take(item);
        this.retryFlush();
        return;
      } finally {
        this.sending = null;
      }
      if (answer.status === 0 || answer.status === 401 || answer.status === 403) {
        this.hubLog.warn('report.failed', { id: item.id, status: answer.status, code: answer.code });
        if (item.dropped) this.take(item);
        this.retryFlush();
        return;
      }
      if (answer.status >= 500 || answer.status === 429) {
        if (item.dropped || (item.kind !== 'done' && !this.active.has(item.id))) {
          // Of a job that has ended, only its end must reach the hub.
          this.take(item);
          this.hubLog.warn('report.dropped', { id: item.id, kind: item.kind, step: typeof item.body.step === 'string' ? item.body.step : undefined, status: answer.status, reason: 'its job has ended; the hub did not take it' });
          continue;
        }
        this.hubLog.warn('report.failed', { id: item.id, status: answer.status, code: answer.code });
        // It waits, which also keeps this pass from trying it again; longer after each refusal.
        refusedNow.add(item.id);
        const n = (this.refusals.get(item.id) ?? 0) + 1;
        this.refusals.set(item.id, n);
        this.waitUntil.set(item.id, Date.now() + Math.min(WAIT_FIRST_MS * 2 ** (n - 1), WAIT_MOST_MS));
        // Its reports go after the others', in their order, so that every job has its turn.
        const own = this.outbox.filter((x) => x.id === item.id);
        for (const x of own) this.take(x);
        this.outbox.push(...own);
        continue;
      }
      this.take(item);
      this.waitUntil.delete(item.id);
      this.refusals.delete(item.id);
      if (item.dropped) continue;
      if (answer.status !== 200) this.hubLog.warn('report.refused', { id: item.id, status: answer.status, code: answer.code });
      if (item.onAnswer) item.onAnswer(answer);
      // The hub no longer has the job, or it ended there: one that is not running here is forgotten.
      else if (answer.status === 404 || (answer.status === 409 && answer.code === 'job_ended')) this.forget(item.id, 'the hub has ended it or does not know it');
    }
    for (const id of [...this.waitUntil.keys()]) {
      if (this.outbox.some((x) => x.id === id)) continue;
      this.waitUntil.delete(id);
      this.refusals.delete(id);
    }
    if (this.outbox.length > 0) this.retryFlush();
  }

  private take(item: Report): void {
    const at = this.outbox.indexOf(item);
    if (at >= 0) this.outbox.splice(at, 1);
  }

  private retryFlush(): void {
    if (this.flushTimer || this.stopping) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, 5_000);
  }

  private forget(id: string, reason: string): void {
    const a = this.active.get(id);
    if (!a || a.phase === 'running') return;
    this.active.delete(id);
    this.dropReports(id);
    this.uncount(a);
    this.state.accepted = this.state.accepted.filter((x) => x.id !== id);
    this.hubLog.info('job.forgotten', { id, type: a.type, handle: a.handle, reason });
    this.save();
  }

  // ----------------------------------------------------------------------------- inventory

  /** The body of `PUT /api/provisioner/inventory`. Public for the tests. */
  async inventory(): Promise<Record<string, unknown>> {
    const s = this.settings;
    const containers = workspaceContainers(await this.docker.containers());
    const workspaces: Array<Record<string, unknown>> = containers.map((c) => ({
      handle: c.handle,
      running: c.running,
      managed: this.managedLabels(c.handle, c.labels) || this.isAdopted(c),
      memory: c.memory,
      deleteAt: iso(this.state.deletions.find((d) => d.handle === c.handle)?.deleteAt ?? null),
      // Whether it starts and stops this workspace now; said only with sleeping on, so that
      // with it off the inventory is what it was.
      ...(s.sleepEnabled ? { sleep: this.maySleep(c) } : {}),
    }));
    for (const d of this.state.deletions) {
      if (containers.some((c) => c.handle === d.handle)) continue;
      workspaces.push({ handle: d.handle, running: false, managed: true, memory: 0, deleteAt: iso(d.deleteAt), ...(s.sleepEnabled ? { sleep: false } : {}) });
    }
    return {
      machine: s.machine,
      workspaces,
      capacity: {
        maxWorkspaces: s.maxWorkspaces,
        workspaces: containers.length,
        memoryBudget: s.memoryBudgetBytes,
        // What the budget counts, with sleeping on the containers that run.
        memoryCommitted: containers.filter((c) => c.running || !s.sleepEnabled).reduce((sum, c) => sum + (c.memory > 0 ? c.memory : s.memoryBytes), 0),
      },
    };
  }

  private async sendInventory(): Promise<void> {
    if (!this.stream.connected || this.stopping) return;
    try {
      const body = await this.inventory();
      const answer = await this.hub.putInventory(body);
      if (answer.status === 200) this.hubLog.info('inventory.sent', { workspaces: (body.workspaces as unknown[]).length });
      else this.hubLog.warn('inventory.refused', { status: answer.status, code: answer.code });
    } catch (error) {
      this.hubLog.warn('inventory.failed', { error: errorText(error) });
    }
  }

  // ----------------------------------------------------------------------------- commands

  private async serve(): Promise<void> {
    if (this.serving) return;
    this.serving = true;
    try {
      await serveCommands(this.settings.stateDir, (r) => this.command(r), this.now());
    } catch (error) {
      this.log.error('command.failed', { error: errorText(error) });
    } finally {
      this.serving = false;
    }
  }

  /** One of the administrator's commands. Public for the tests. */
  async command(r: CommandRequest): Promise<CommandAnswer> {
    this.log.info('command', { command: r.command, arg: r.arg ?? undefined });
    const ok = (...lines: string[]): CommandAnswer => ({ ok: true, lines });
    const no = (...lines: string[]): CommandAnswer => ({ ok: false, lines });
    const arg = r.arg ?? '';
    switch (r.command) {
      case 'status':
        return ok(...(await this.status()));
      case 'pause': {
        if (this.state.paused) return ok('Paused already.');
        this.state.paused = true;
        // Every job without a place is held by the pause, also one that waits for a newer
        // copy (which is decided again when it comes) and one held by the day's limit. A released
        // one is not: `release` passes the pause.
        for (const a of [...this.active.values()].filter((x) => !x.bypass && (x.phase === 'pending' || x.phase === 'stale' || x.phase === 'held'))) {
          this.uncount(a);
          this.hold(a, 'pause', null);
        }
        this.save();
        return ok('Paused: no job is given a place from now on, and every job that waits is held, also one that waits for the hub to write it again. A job whose acceptance is on its way to the hub has its place already and runs if the hub takes it, as do the jobs that run. board-provisioner resume goes on.');
      }
      case 'resume': {
        if (!this.state.paused) return ok('Not paused.');
        this.state.paused = false;
        this.save();
        const held = [...this.active.values()].filter((a) => a.phase === 'held' && a.heldReason === 'pause').sort((x, y) => x.receivedAt - y.receivedAt);
        for (const a of held) this.gate(a);
        return ok(`Resumed; ${held.length} job(s) held by the pause go on, within the day's limits.`);
      }
      case 'release': {
        const a = this.active.get(arg);
        if (!a) return no(`No job ${arg} waits or is held here.`);
        if (a.phase !== 'held') return no(`${arg} is not held (it ${a.phase === 'running' ? 'runs' : a.phase === 'pending' ? 'waits for a free place' : 'waits for the hub'}).`);
        // `release` passes the day's limit and the pause, never the switch.
        if (a.type === 'remove' && !this.settings.removeEnabled) return no(`${REMOVALS_OFF} A removal cannot be released while they are off.`);
        if (isSleepJob(a.type) && !this.settings.sleepEnabled) return no(`${SLEEP_OFF} A ${a.type} cannot be released while it is off.`);
        a.bypass = true;
        this.log.info('job.released', { id: a.id, type: a.type, handle: a.handle });
        this.gate(a);
        const waits = a.type === 'create' && !a.token ? ' It starts once the hub has written it again with a token, at the next connection.' : '';
        return ok(`Released ${a.type} ${a.handle} (${a.id}); it runs once the hub has accepted it and a slot is free.${waits}`);
      }
      case 'cancel': {
        const a = this.active.get(arg);
        if (!a && this.afterKill.some((x) => x.id === arg)) return no(`${arg} cannot be cancelled: its run was cut off by a restart, and its end goes to the hub once what it took has been looked at.`);
        if (!a) return no(`No job ${arg} waits or is held here.`);
        if (a.phase === 'running') return no(`${arg} runs now and cannot be cancelled; it ends by itself.`);
        this.uncount(a);
        this.finish(a, { ok: false, code: 'busy', message: 'Cancelled on the server by the administrator (board-provisioner cancel).', image: this.settings.image });
        return ok(`Cancelled ${a.type} ${a.handle} (${a.id}); the hub is told it failed.`);
      }
      case 'keep': {
        const back = await this.takeBack(arg, 'the administrator keeps them (board-provisioner keep)');
        return back.kept ? ok(`Kept the volumes of ${arg}: they are no longer deleted.${this.goneSaid(arg, back)}`) : no(`No deletion of volumes of ${arg} is pending.`);
      }
      case 'adopt': {
        const names = workspaceNames(arg);
        const c = await this.docker.container(names.container);
        if (this.state.released.includes(arg) && c && c.labels[PROVISIONED_LABEL] === this.settings.machine) {
          this.state.released = this.state.released.filter((h) => h !== arg);
          this.save();
          return ok(`${arg}'s workspace, made by this provisioner, is managed again.`);
        }
        if (!c) return no(`There is no container ${names.container}: only an existing workspace can be adopted.`);
        if (this.managedLabels(arg, c.labels)) return ok(`${arg}'s workspace was made by this provisioner and is managed already.`);
        const current = this.adoptionOf(arg);
        if (current?.container === c.id) return ok(`${arg}'s workspace is adopted already (its container ${c.id.slice(0, 12)}).`);
        // Of this container; an adoption of an earlier one under the name is replaced.
        this.state.adopted = this.state.adopted.filter((x) => x.handle !== arg);
        this.state.adopted.push({ handle: arg, container: c.id });
        this.save();
        return ok(`Adopted ${arg}'s workspace, its container ${c.id.slice(0, 12)}: a remove job may now remove that container and the network ${names.network} and, after the grace period, the volumes that carry ${WORKSPACE_LABEL}=${arg}. A create job never replaces it. The adoption ends once that container is gone or replaced (adopt again after scripts/add-workspace --recreate); board-provisioner release-ownership ${arg} ends it now.`);
      }
      case 'allow-sleep': {
        // A workspace made by hand may sleep; one this provisioner made again, after forbid-sleep.
        const c = await this.docker.container(workspaceNames(arg).container);
        if (!c) return no(`There is no container ${workspaceNames(arg).container}: only an existing workspace can be allowed to sleep.`);
        this.state.sleep.forbidden = this.state.sleep.forbidden.filter((h) => h !== arg);
        if (!this.managedLabels(arg, c.labels) && !this.state.sleep.allowed.includes(arg)) this.state.sleep.allowed.push(arg);
        this.save();
        void this.sendInventory();
        const off = this.settings.sleepEnabled ? '' : ' Sleeping is off on this provisioner (PROVISION_SLEEP), so nothing is started or stopped until it is on.';
        return ok(`${arg}'s workspace may sleep: the hub may have this provisioner stop it while nobody needs it and start it again.${off} board-provisioner forbid-sleep ${arg} undoes this.`);
      }
      case 'forbid-sleep': {
        this.state.sleep.allowed = this.state.sleep.allowed.filter((h) => h !== arg);
        if (!this.state.sleep.forbidden.includes(arg)) this.state.sleep.forbidden.push(arg);
        this.save();
        void this.sendInventory();
        const c = await this.docker.container(workspaceNames(arg).container).catch(() => null);
        const stopped = c && !c.running ? ` Its container is stopped now; start it by hand (docker start ${c.name}) or with board-provisioner allow-sleep ${arg} and a wake from the hub.` : '';
        return ok(`${arg}'s workspace may not sleep: this provisioner neither stops nor starts it.${stopped}`);
      }
      case 'release-ownership': {
        const back = await this.takeBack(arg, 'the administrator released the workspace from the provisioner');
        const kept = back.kept;
        const tail = kept ? ` Its pending deletion of volumes is cancelled.${back.gone.length > 0 ? ` ${back.gone.join(', ')} had been deleted already.` : ''}${back.unfinished ? ' Docker had not finished deleting a volume at that moment; whether it went, status shows.' : ''}${back.unsure ? ' Whether a volume marked for deletion had gone could not be looked at.' : ''}` : '';
        if (this.adoptionOf(arg)) {
          this.state.adopted = this.state.adopted.filter((x) => x.handle !== arg);
          this.save();
          return ok(`${arg}'s workspace is no longer adopted: a remove job is refused for it.${tail}`);
        }
        const c = await this.docker.container(workspaceNames(arg).container);
        if (c && this.managedLabels(arg, c.labels)) {
          this.state.released.push(arg);
          this.save();
          return ok(`${arg}'s workspace, made by this provisioner, now counts as made by hand: a remove job is refused for it and a create job never replaces it. board-provisioner adopt ${arg} undoes this.${tail}`);
        }
        return kept ? ok(`${arg}'s workspace was not managed.${tail}`) : no(`${arg}'s workspace is not managed by this provisioner.`);
      }
      default:
        return no(COMMAND_USAGE);
    }
  }

  async status(): Promise<string[]> {
    const s = this.settings;
    const now = this.now();
    const lines: string[] = [];
    const since = this.stream.connectedSince;
    // A provisioner built for tests says so first.
    if (s.testBuild) lines.push(`THIS PROVISIONER WAS BUILT FOR TESTS (BOARD_TEST_BUILD): never run it on a server. Its bounds on stops here: no stop within ${s.sleepYoungMs / 1000} seconds of a start, at most ${s.sleepStopsPerHour} stops an hour.`);
    lines.push(`Machine ${s.machine}: ${this.stream.connected ? `connected to the hub since ${iso(since)}` : 'not connected to the hub'}${this.state.paused ? '; PAUSED (board-provisioner resume)' : ''}.`);
    if (!this.recordWorks) lines.push(`It cannot write its state (${this.saveError}): it gives no job a place and deletes no volume until it can. Free space for the volume board-provisioner-state.`);
    if (!s.removeEnabled) lines.push('Removals are off (PROVISION_REMOVE): no workspace is removed and no volume deleted.');
    lines.push(
      s.sleepEnabled
        ? `Sleeping is on (PROVISION_SLEEP): start and stop jobs for the workspaces it made and those allowed to sleep; at most ${s.sleepStopsPerHour} stops of a workspace an hour, none of a container that started less than ${s.sleepYoungMs / 60_000} minutes ago.`
        : 'Sleeping is off (PROVISION_SLEEP): no workspace is started or stopped.',
    );
    const jobs = [...this.active.values()].sort((x, y) => x.receivedAt - y.receivedAt);
    // What each job waits for, the pause included.
    const then = this.state.paused ? '; then held by the pause' : '';
    const line = (a: Active) => {
      const what = `${a.id} ${a.type} ${a.handle}`;
      if (a.phase === 'running') return `  running  ${what}, step ${a.step ?? 'accepted'}, since ${iso(a.startedAt)}`;
      if (a.phase === 'held') return `  held     ${what}, ${a.heldReason === 'pause' ? 'by the pause' : `until ${iso(a.heldUntil) ?? 'released'} (the day's limit)`}${a.type === 'create' && !a.token ? ', waiting for its token from the hub' : ''}`;
      if (a.phase === 'accepting') return `  waiting  ${what}, for the hub to take its acceptance (it has a place)`;
      if (a.phase === 'stale') {
        const why = a.type === 'create' && !a.token ? 'with its token (from before a restart)' : a.type === 'create' ? 'with a newer token' : '(the hub said it has a newer copy)';
        return `  waiting  ${what}, for the hub to write it again ${why}; the day's limit is looked at again when it comes${then}`;
      }
      if (!this.recordWorks) return `  waiting  ${what}, for its state to be written again`;
      const creating = a.type === 'create' ? jobs.find((x) => x.type === 'create' && (x.phase === 'accepting' || x.phase === 'running')) : undefined;
      const place = creating ? `for a free place, after the create ${creating.id} (one create at a time)` : 'for a free place';
      return `  waiting  ${what}, ${place}${a.type === 'create' && !a.token ? ' and its token from the hub' : ''}${a.bypass ? ' (released)' : ''}`;
    };
    lines.push(jobs.length > 0 ? 'Jobs:' : 'Jobs: none.');
    for (const a of jobs) lines.push(line(a));
    const counted = (type: JobType) => this.state.window.filter((e) => e.type === type && e.at > now - DAY_MS).length;
    lines.push(`In the last 24 hours: ${counted('create')} of ${s.createsPerDay} creates, ${counted('remove')} of ${s.removesPerDay} removals counted toward the day's limits (a job counts from when it got its place, or from its arrival while it waits).`);
    try {
      const containers = workspaceContainers(await this.docker.containers());
      const committed = containers.reduce((sum, c) => sum + (c.memory > 0 ? c.memory : s.memoryBytes), 0);
      lines.push(`Workspaces: ${containers.length} of ${s.maxWorkspaces}; memory limits ${gib(committed)} of ${s.memoryBudget}.`);
      for (const c of containers) {
        const kind = this.managedLabels(c.handle, c.labels) ? 'managed' : this.isAdopted(c) ? 'made by hand, adopted' : 'made by hand';
        // Whether it may sleep, and its stops of the last hour.
        const stops = this.state.sleep.stops.filter((x) => x.handle === c.handle && x.at > now - HOUR_MS).length;
        const sleeps = this.maySleep(c) ? `, may sleep${stops > 0 ? ` (${stops} of ${s.sleepStopsPerHour} stops in the last hour)` : ''}` : '';
        // A runtime other than Docker's default, by its name.
        const runtime = c.runtime && c.runtime !== 'runc' ? `, runtime ${c.runtime}` : '';
        lines.push(`  ${c.handle.padEnd(20)} ${(c.running ? 'running' : 'stopped').padEnd(8)} ${kind}${sleeps}${runtime}`);
      }
    } catch (error) {
      lines.push(`Workspaces: Docker could not be asked (${errorText(error)}).`);
    }
    for (const d of this.state.deletions) {
      const when = s.removeEnabled ? `are deleted on ${iso(d.deleteAt)}` : `wait to be deleted (due ${iso(d.deleteAt)}), not while removals are off (PROVISION_REMOVE)`;
      lines.push(`Volumes of ${d.handle} ${when}: ${d.volumes.map((v) => v.name).join(', ')} (board-provisioner keep ${d.handle} keeps them).`);
    }
    if (this.state.adopted.length > 0) lines.push(`Adopted: ${this.state.adopted.map((x) => `${x.handle} (container ${x.container.slice(0, 12)})`).join(', ')}.`);
    if (this.state.released.length > 0) lines.push(`Released from this provisioner: ${this.state.released.join(', ')}.`);
    if (this.state.sleep.allowed.length > 0) lines.push(`Allowed to sleep (made by hand): ${this.state.sleep.allowed.join(', ')}.`);
    if (this.state.sleep.forbidden.length > 0) lines.push(`Forbidden to sleep: ${this.state.sleep.forbidden.join(', ')}.`);
    lines.push(...sleepLines(this.state));
    const recent = this.state.recent.filter((r) => r.endedAt !== null).slice(-10);
    if (recent.length > 0) {
      lines.push('Last jobs:');
      for (const r of recent) lines.push(`  ${iso(r.endedAt)} ${r.id} ${r.type} ${r.handle}: ${r.ok ? 'ok' : `failed, ${r.code}`}`);
    }
    lines.push(...takenLines(this.state));
    return lines;
  }
}

/** The last starts and stops, from the state's record (its last 200, whatever their age). */
function sleepLines(state: State): string[] {
  const last = state.sleep.record.slice(-10);
  if (last.length === 0) return [];
  return [
    `Last starts and stops (of the ${state.sleep.record.length} kept):`,
    ...last.map((r) => `  ${iso(r.at)} ${r.job} ${r.type} ${r.handle}: ${r.ok ? (r.note === 'already' ? `ok, it was ${r.type === 'start' ? 'running' : 'stopped'} already` : r.note === 'unclean' ? 'ok, killed after its stop time' : 'ok') : `failed, ${r.note ?? 'unknown'}`}`),
  ];
}

/** The removals and deletions the state keeps, oldest first. */
function takenLines(state: State): string[] {
  if (state.taken.length === 0) return [];
  const lines = [`Taken away (the last ${state.taken.length} of at most ${TAKEN_KEPT} removals and deletions):`];
  for (const t of state.taken) {
    const what = t.kind === 'removal' ? `removed ${t.handle} by ${t.job}: ${t.names.length > 0 ? t.names.join(', ') : 'nothing was there'}` : `deleted the volumes of ${t.handle} (removed by ${t.job}): ${t.names.join(', ')}`;
    lines.push(`  ${iso(t.at)} ${what}`);
  }
  return lines;
}

/** The text of `status` from the stored state alone, for when the provisioner does not answer. */
export function storedStatus(state: State, now: number): string[] {
  const lines = [`The provisioner does not answer; this is its stored state.${state.paused ? ' It was paused.' : ''}`];
  for (const h of state.held) lines.push(`  held     ${h.id} ${h.type} ${h.handle} since ${iso(h.since)}`);
  for (const d of state.deletions) lines.push(`  volumes of ${d.handle} deleted on ${iso(d.deleteAt)}${d.deleteAt <= now ? ' (due)' : ''}: ${d.volumes.map((v) => v.name).join(', ')}`);
  if (state.adopted.length > 0) lines.push(`Adopted: ${state.adopted.map((x) => `${x.handle} (container ${x.container.slice(0, 12) || 'unknown'})`).join(', ')}.`);
  if (state.released.length > 0) lines.push(`Released: ${state.released.join(', ')}.`);
  if (state.sleep.allowed.length > 0) lines.push(`Allowed to sleep: ${state.sleep.allowed.join(', ')}.`);
  if (state.sleep.forbidden.length > 0) lines.push(`Forbidden to sleep: ${state.sleep.forbidden.join(', ')}.`);
  lines.push(...sleepLines(state));
  lines.push(...takenLines(state));
  return lines;
}
