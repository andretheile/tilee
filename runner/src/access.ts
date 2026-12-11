// How long an agent is available, the runner's side. The hub tells the runner
// until when each agent may stay signed in and whether it is paused (the triggers access-set, pause
// and resume, and GET /api/workspace/agent-access after every connect). The runner keeps that in
// ~/.board/agent-access.json and acts on its own clock, also while the hub cannot be reached: when
// the time is up it stops the agent's runs, runs the CLI's own sign-out, checks that the login is
// gone, forgets the agent's chat sessions and reports the agents again. A pause only stops runs.
//
// What can go wrong, and what this file does about it:
// - The wall clock can jump (set by hand, a suspended host, NTP). An end counts as passed when the
//   wall clock says so or when as much time has passed on the monotonic clock as was left when the
//   runner learned of it, whichever comes first; a pause ends only when both say so. While an end is
//   ahead, both are looked at at least every 30 seconds, so a jump is noticed within that.
// - The record may not exist. That is the first start of every workspace, so it never leads to a
//   sign-out: every agent is unknown and its runs are refused until the hub answers, however long
//   that takes. It is never read as "always" either. Signing out here would buy nothing: the record
//   lives in the same home volume as the logins, and whoever can delete it can as easily write
//   "always" into it (the agents' own Unix users are what keep agents away from it).
// - The record may exist and not be readable: not JSON, half-written (it is written atomically, so
//   that means something else wrote it), a folder, or one entry that makes no sense. It did hold
//   something, so it is moved aside, the agents it no longer tells about are unknown and their runs
//   refused, and if the hub has not answered 2 minutes after start, their time counts as up and
//   they are signed out.
// - A sign-out can fail: the CLI exits with an error, hangs (it is stopped after 30 s), is missing,
//   or does not exist (Antigravity). Afterwards the CLI's own status decides whether the login is
//   gone; when it is not, the agents report says so in plain words, runs stay refused, and the
//   sign-out is tried again every 10 minutes.
// - The wire carries the user's choice ("staySignedIn") next to the end. "always" with no end is no
//   limit; hours with an end is a sign-in that ends then; hours without an end means that nothing is
//   counted right now. Both sides start the time when they see a sign-in, so that it runs also when
//   the other cannot be reached: the runner starts it when its own check finds the agent signed in
//   while nothing is counted (never for an agent whose CLI cannot say, Antigravity), and the hub's
//   end replaces the runner's when it arrives. After its own sign-out the runner clears the end and
//   keeps the choice, so that no stale end waits for the next sign-in; runs stay refused as "time
//   up" until a new period starts. The one state without a choice is the runner's own: a record
//   that could not be read and a hub that did not answer in time make the time up with the choice
//   unknown, and that end stays after the sign-out, so that runs stay refused until the hub answers.
// - A sign-in can finish just before an end, and the hub's new end can come a moment after it. An
//   end that passes within 30 seconds of a sign-in the runner has just seen finish waits up to 5
//   minutes for it; without a new end by then, it applies.
// The runner never reads, copies or logs a login: it runs the CLI's own commands and logs exit codes.

import { answer, failure, say, type Said, type Sentence } from './said.ts';
import fs from 'node:fs';
import path from 'node:path';
import { truncate } from './agents/common.ts';
import type { Adapter, AgentName, AgentState, ErrorKind, LoginState, RunCommand } from './agents/types.ts';
import { AGENT_NAMES, isAgentName } from './agents/types.ts';
import { DETAIL_MAX } from './agents-report.ts';
import { AGENT_USER } from './exec.ts';
import type { TriggerResult } from './hub.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import { backoffDelay, sleep } from './timing.ts';

/** The runner's clock. Tests move it by hand. */
export interface Clock {
  /** Wall-clock time, in ms since the epoch. It can jump. */
  now(): number;
  /** A clock that only moves forward, in ms, for elapsed time. It may stand still while the host sleeps. */
  monotonic(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  monotonic: () => performance.now(),
  setTimeout: (fn, ms) => {
    const timer = setTimeout(fn, Math.min(ms, 2 ** 31 - 1));
    timer.unref?.();
    return timer;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface AccessTimings {
  /** While an end is ahead, the clocks are looked at at least this often. */
  checkMs: number;
  /** The CLI's sign-out is stopped after this long. */
  signOutTimeoutMs: number;
  /** A sign-out that left the login in place is tried again after this long. */
  signOutRetryMs: number;
  /** With the record missing or unreadable: how long after start the hub may take to answer. */
  unknownGraceMs: number;
  /** An end this close after a sign-in the runner saw finish waits for the hub's new time. */
  newLoginWindowMs: number;
  /** How long such an end waits for it at most. */
  newPeriodGraceMs: number;
  /** An agent-run of an agent whose record is unknown waits this long for the hub's answer. */
  runWaitMs: number;
}

export const DEFAULT_ACCESS_TIMINGS: AccessTimings = {
  checkMs: 30_000,
  signOutTimeoutMs: 30_000,
  signOutRetryMs: 10 * 60_000,
  unknownGraceMs: 2 * 60_000,
  newLoginWindowMs: 30_000,
  newPeriodGraceMs: 5 * 60_000,
  runWaitMs: 10_000,
};

/** "Stay signed in": always, or for this many hours. */
type StaySignedIn = 'always' | 1 | 4 | 12 | 24;
const STAY_SIGNED_IN: readonly StaySignedIn[] = ['always', 1, 4, 12, 24];
const HOUR_MS = 3_600_000;

/** What the hub says about one agent (`GET /api/workspace/agent-access`). */
interface AccessRecord {
  staySignedIn: StaySignedIn;
  signedInUntil: string | null;
  paused: boolean;
  pausedUntil: string | null;
}

/** A time the runner was told, with both clocks at the moment it learned it. */
interface Deadline {
  at: number;
  wall: number;
  mono: number;
}

/** Why an agent is unknown: there was no record (never a sign-out), or it could not be read. */
type UnknownWhy = 'no-record' | 'unreadable';

interface AgentAccessState {
  /** false: the record had nothing readable about it and the hub has not answered yet. */
  known: boolean;
  /** With known false: why. Only `unreadable` is signed out when the hub does not answer in time. */
  unknownWhy: UnknownWhy;
  /** The user's choice; null while the hub has not told it (only after the time of an unreadable record ran out). */
  stay: StaySignedIn | null;
  /** null: no limit, or (with hours) nothing is counted right now. */
  signedInUntil: Deadline | null;
  /** The runner started this end itself, for a sign-in its check saw, before the hub's arrived. */
  endByRunner: boolean;
  paused: boolean;
  /** null with paused: until resumed. */
  pausedUntil: Deadline | null;
  /**
   * The end for which the runner removed the login, confirmed. With a choice of hours, the end itself
   * is cleared then, and this keeps runs refused as "time up" until a new period starts.
   */
  signedOutFor: number | null;
  /** Monotonic time of that confirmation. */
  signedOutAt: number | null;
  /** Monotonic time a sign-in was seen to finish just before the end; the hub sends its new time. */
  newLoginAt: number | null;
  /** For the agents report: why the login is still there. */
  problem: string | null;
  /** The code of `problem`, when it has one. */
  problemSaid: Said | null;
  problemAt: number | null;
  /** Monotonic time the next try of a failed sign-out is due; Infinity when a retry cannot help. */
  retryAt: number | null;
}

interface StoredAgent {
  /** The runner did not know the agent's end when it wrote the record, and why. */
  unknown?: UnknownWhy;
  /** null: the hub has not told the choice (see AgentAccessState.stay). Written with every known agent. */
  staySignedIn?: StaySignedIn | null;
  signedInUntil?: string | null;
  endByRunner?: boolean;
  paused?: boolean;
  pausedUntil?: string | null;
  signedOutFor?: string | null;
}

interface StoredFile {
  version: 1;
  agents: Partial<Record<AgentName, StoredAgent>>;
}

type StopRuns = (agent: AgentName, error: { kind: ErrorKind; message: string }, dropSession: boolean) => Promise<unknown>;

interface AgentAccessOptions {
  /** ~/.board/agent-access.json */
  file: string;
  adapters: Readonly<Record<AgentName, Adapter>>;
  /** Runs a CLI's own command, without the workspace token. */
  cli: RunCommand;
  /** `GET /api/workspace/agent-access`. */
  fetchAccess: () => Promise<unknown>;
  log: Logger;
  clock: Clock;
  timings: AccessTimings;
  /** Backoff of a fetch that failed. */
  retryMinMs: number;
  retryMaxMs: number;
  /** Stops every run of the agent; resolves once its processes have exited. */
  stopRuns: StopRuns;
  /** Forgets the agent's sessions of every chat conversation. */
  forgetSessions: (agent: AgentName) => void;
  /** Checks the CLIs again and reports them, as after any sign-out, or once the hub's answer made an agent known. */
  report: (reason: string) => void;
  /** The agents report has to go to the hub again (what it says changed, or the time started). */
  markReport: () => void;
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** A UTC time or null; undefined when it is neither. */
function parseTime(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'string' || !ISO_TIME.test(value)) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

const iso = (ms: number) => new Date(ms).toISOString();

/** A choice of "Stay signed in"; undefined when it is something else, also when it is missing. */
function parseStay(value: unknown): StaySignedIn | undefined {
  return (STAY_SIGNED_IN as readonly unknown[]).includes(value) ? (value as StaySignedIn) : undefined;
}

type SignOutOutcome =
  | { kind: 'gone'; presumed: boolean; code: number | null }
  | { kind: 'withdrawn' }
  | { kind: 'no-command' }
  | { kind: 'missing' }
  | { kind: 'failed'; how: string; signedIn: boolean | null };

export class AgentAccess {
  private readonly opts: AgentAccessOptions;
  private readonly state = {} as Record<AgentName, AgentAccessState>;
  /** Counts the triggers per agent, so that a fetch answered after a trigger does not undo it. */
  private readonly seq = Object.fromEntries(AGENT_NAMES.map((a) => [a, 0])) as Record<AgentName, number>;
  private readonly busy = new Map<AgentName, Promise<unknown>>();
  private readonly timingOut = new Set<AgentName>();
  private timer: unknown = null;
  private unknownTimer: unknown = null;
  private fetching: Promise<void> | null = null;
  private generation = 0;
  private stopped = false;
  /** Ends the waits between fetches on shutdown. */
  private readonly stopper = new AbortController();

  constructor(opts: AgentAccessOptions) {
    this.opts = opts;
    for (const agent of AGENT_NAMES) this.state[agent] = this.blank(false, 'no-record');
  }

  private blank(known: boolean, unknownWhy: UnknownWhy = 'unreadable'): AgentAccessState {
    return { known, unknownWhy, stay: null, signedInUntil: null, endByRunner: false, paused: false, pausedUntil: null, signedOutFor: null, signedOutAt: null, newLoginAt: null, problem: null, problemSaid: null, problemAt: null, retryAt: null };
  }

  private now(): number {
    return this.opts.clock.now();
  }

  private mono(): number {
    return this.opts.clock.monotonic();
  }

  private deadline(at: number): Deadline {
    return { at, wall: this.now(), mono: this.mono() };
  }

  /** ms until the end by either clock: the earlier (for a sign-in) or the later (for a pause). */
  private left(d: Deadline, which: 'earlier' | 'later'): number {
    const byWall = d.at - this.now();
    const byMono = d.mono + (d.at - d.wall) - this.mono();
    return which === 'earlier' ? Math.min(byWall, byMono) : Math.max(byWall, byMono);
  }

  private label(agent: AgentName): string {
    return this.opts.adapters[agent].label;
  }

  // ---------------------------------------------------------------- the record

  /** Reads ~/.board/agent-access.json. Never throws; whatever it cannot read counts as unknown. */
  load(): void {
    const { file, log } = this.opts;
    let text: string;
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'NOTFILE' });
      if ((stat.mode & 0o077) !== 0) {
        fs.chmodSync(file, 0o600);
        log.warn('access.mode-fixed', { file, mode: '0600' });
      }
      text = fs.readFileSync(file, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        // The first start (also the first after the upgrade): neither "always" nor a sign-out.
        log.warn('access.no-record', { file, runs: 'refused until the hub answers', signOut: 'none' });
        return;
      }
      this.allUnknown('unreadable');
      log.error('access.unreadable', { file, error: code ?? errorText(error), until: 'the hub answers, or 2 minutes, then every agent is signed out' });
      return;
    }
    let parsed: StoredFile;
    try {
      parsed = JSON.parse(text) as StoredFile;
      if (!parsed || typeof parsed !== 'object' || parsed.version !== 1 || !parsed.agents || typeof parsed.agents !== 'object' || Array.isArray(parsed.agents)) throw new Error('not an access record');
    } catch {
      const aside = `${file}.unreadable-${Date.now()}`;
      try {
        fs.renameSync(file, aside);
      } catch {
        /* the next save replaces it */
      }
      this.allUnknown('unreadable');
      log.error('access.unreadable', { file, movedTo: aside, reason: 'not valid JSON in the expected shape', until: 'the hub answers, or 2 minutes, then every agent is signed out' });
      return;
    }
    const loaded: string[] = [];
    for (const agent of AGENT_NAMES) {
      const entry = parsed.agents[agent];
      const s = this.fromStored(entry);
      if (s) {
        this.state[agent] = s;
        loaded.push(agent);
        continue;
      }
      // Written as unknown because there was no record: still nothing that a sign-out could protect.
      // Anything else (an entry that makes no sense, or none: the runner always writes all four)
      // means the record held something that is lost.
      this.state[agent] = this.blank(false, entry?.unknown === 'no-record' ? 'no-record' : 'unreadable');
      if (!entry?.unknown) log.warn('access.entry-unreadable', { agent, reason: entry === undefined ? 'missing from the record' : 'not readable', until: 'the hub answers, or 2 minutes, then it is signed out' });
    }
    log.info('access.loaded', { agents: loaded.join(',') || 'none', unknown: AGENT_NAMES.filter((a) => !this.state[a].known).join(',') || undefined });
  }

  private allUnknown(why: UnknownWhy): void {
    for (const agent of AGENT_NAMES) this.state[agent] = this.blank(false, why);
  }

  private fromStored(entry: StoredAgent | undefined): AgentAccessState | null {
    if (!entry || typeof entry !== 'object' || entry.unknown) return null;
    const until = parseTime(entry.signedInUntil ?? null);
    const pausedUntil = parseTime(entry.pausedUntil ?? null);
    const signedOutFor = parseTime(entry.signedOutFor ?? null);
    const stay = entry.staySignedIn === null ? null : parseStay(entry.staySignedIn);
    if (until === undefined || pausedUntil === undefined || signedOutFor === undefined || stay === undefined || typeof entry.paused !== 'boolean') return null;
    const s = this.blank(true);
    s.stay = stay;
    s.signedInUntil = until === null ? null : this.deadline(until);
    s.endByRunner = until !== null && entry.endByRunner === true;
    s.paused = entry.paused;
    s.pausedUntil = pausedUntil === null ? null : this.deadline(pausedUntil);
    s.signedOutFor = signedOutFor;
    // Confirmed before this process started, so every check from now on comes after it.
    s.signedOutAt = signedOutFor === null ? null : -Infinity;
    return s;
  }

  /** Written atomically (a temporary file, synced, renamed), mode 600. A failure is logged; memory still holds it. */
  private save(): void {
    const { file, log } = this.opts;
    const agents: StoredFile['agents'] = {};
    for (const agent of AGENT_NAMES) {
      const s = this.state[agent];
      agents[agent] = s.known
        ? {
            staySignedIn: s.stay, signedInUntil: s.signedInUntil ? iso(s.signedInUntil.at) : null, endByRunner: s.endByRunner,
            paused: s.paused, pausedUntil: s.pausedUntil ? iso(s.pausedUntil.at) : null, signedOutFor: s.signedOutFor === null ? null : iso(s.signedOutFor),
          }
        : { unknown: s.unknownWhy };
    }
    const text = `${JSON.stringify({ version: 1, agents } satisfies StoredFile, null, 2)}\n`;
    const dir = path.dirname(file);
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.rmSync(tmp, { force: true });
      const fd = fs.openSync(tmp, 'wx', 0o600);
      try {
        fs.writeSync(fd, text);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, file);
      try {
        const dirFd = fs.openSync(dir, 'r');
        try {
          fs.fsyncSync(dirFd);
        } finally {
          fs.closeSync(dirFd);
        }
      } catch {
        /* not every file system syncs a folder */
      }
    } catch (error) {
      fs.rmSync(tmp, { force: true });
      log.error('access.save-failed', { file, error: (error as NodeJS.ErrnoException).code ?? errorText(error) });
    }
  }

  // ---------------------------------------------------------------- start, stop, the hub

  /** Acts on what the record says (an end that passed while the workspace was off), without the hub. */
  start(): void {
    // Only a record that could not be read has a deadline for the hub's answer.
    if (AGENT_NAMES.some((a) => !this.state[a].known && this.state[a].unknownWhy === 'unreadable')) {
      this.unknownTimer = this.opts.clock.setTimeout(() => this.unknownTimeUp(), this.opts.timings.unknownGraceMs);
    }
    this.evaluate();
  }

  /** Stops the timers and waits for a sign-out that is going: it finishes, also on shutdown. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.generation += 1;
    this.stopper.abort();
    if (this.timer !== null) this.opts.clock.clearTimeout(this.timer);
    if (this.unknownTimer !== null) this.opts.clock.clearTimeout(this.unknownTimer);
    this.timer = null;
    this.unknownTimer = null;
    await Promise.all([...this.busy.values()].map((p) => p.catch(() => {})));
  }

  /** The trigger stream is (again) connected: what changed while the runner was away comes now. */
  connected(): void {
    if (this.stopped) return;
    const generation = ++this.generation;
    const run = this.fetchLoop(generation);
    this.fetching = run;
    void run.finally(() => {
      if (this.fetching === run) this.fetching = null;
    });
  }

  private async fetchLoop(generation: number): Promise<void> {
    const { log } = this.opts;
    for (let attempt = 0; !this.stopped && generation === this.generation; attempt++) {
      const before = { ...this.seq };
      try {
        const body = await this.opts.fetchAccess();
        if (this.stopped || generation !== this.generation) return;
        this.applyFromHub(body, before);
        return;
      } catch (error) {
        const delay = backoffDelay(attempt, this.opts.retryMinMs, this.opts.retryMaxMs);
        log.warn('access.fetch-failed', { error: errorText(error), retryInMs: delay });
        await sleep(delay, this.stopper.signal);
      }
    }
  }

  private applyFromHub(body: unknown, before: Record<AgentName, number>): void {
    const { log } = this.opts;
    const agents = (body as { agents?: unknown } | null)?.agents;
    if (!agents || typeof agents !== 'object' || Array.isArray(agents)) {
      log.warn('access.fetch-invalid', { reason: 'the answer has no "agents"' });
      return;
    }
    const given = agents as Record<string, unknown>;
    const unknownBefore = AGENT_NAMES.filter((a) => !this.state[a].known);
    for (const agent of AGENT_NAMES) {
      // A trigger that came while the request was on its way is newer than this answer.
      if (this.seq[agent] !== before[agent]) continue;
      // The hub answers for every agent: one it leaves out stays as it was, like one it gives wrongly.
      const record = validRecord(given[agent]);
      if (!record) {
        log.warn('access.fetch-invalid', { agent, reason: 'not { staySignedIn, signedInUntil, paused, pausedUntil }' });
        continue;
      }
      this.setLimit(agent, record.staySignedIn, record.signedInUntil === null ? null : Date.parse(record.signedInUntil));
      this.setPause(agent, record.paused, record.pausedUntil === null ? null : Date.parse(record.pausedUntil));
    }
    log.info('access.fetched', Object.fromEntries(AGENT_NAMES.map((a) => [a, this.describe(a)])));
    this.save();
    this.settled();
    this.evaluate();
    // A CLI is asked for its account's models only while its runs may start: the check that saw it
    // unknown did not ask, the next one may.
    if (unknownBefore.some((a) => this.state[a].known)) this.opts.report('access-known');
  }

  /** No agent is unknown for an unreadable record any more: the wait at start is over. */
  private settled(): void {
    if (AGENT_NAMES.some((a) => !this.state[a].known && this.state[a].unknownWhy === 'unreadable') || this.unknownTimer === null) return;
    this.opts.clock.clearTimeout(this.unknownTimer);
    this.unknownTimer = null;
  }

  /** For the log: "always", "until-2026-11-25T18:00:00.000Z", with ",paused" or ",paused-until-..." after it. */
  private describe(agent: AgentName): string {
    const s = this.state[agent];
    if (!s.known) return 'unknown';
    const limit = s.signedInUntil ? `until-${iso(s.signedInUntil.at)}` : typeof s.stay === 'number' ? `${s.stay}h-not-counting` : 'always';
    return s.paused ? `${limit},paused${s.pausedUntil ? `-until-${iso(s.pausedUntil.at)}` : ''}` : limit;
  }

  /**
   * The choice and end the hub gave. Only this makes an unknown agent known: a pause says nothing
   * about it. Hours without an end ("nothing is counted") never erase an end that has passed and is
   * not signed out yet, nor an end the runner started for a sign-in the hub has not learned of.
   */
  private setLimit(agent: AgentName, stay: StaySignedIn, until: number | null): void {
    const s = this.state[agent];
    const previous = s.known ? (s.signedInUntil?.at ?? null) : undefined;
    s.stay = stay;
    let next = until;
    if (until === null && typeof stay === 'number' && s.known && s.signedInUntil) {
      const passed = this.left(s.signedInUntil, 'earlier') <= 0;
      if ((passed && s.signedOutFor !== s.signedInUntil.at) || (!passed && s.endByRunner)) next = s.signedInUntil.at;
    }
    if (next !== previous) {
      // A new end is a new period: a failed sign-out of the old one is moot, or tried afresh. The
      // same end again keeps the moment it was first learned, the safer base for the monotonic clock.
      s.signedInUntil = next === null ? null : this.deadline(next);
      s.endByRunner = false;
      s.retryAt = null;
      if (s.problem !== null) {
        s.problem = null;
        s.problemSaid = null;
        s.problemAt = null;
        this.opts.markReport();
      }
    }
    // A new period (an end other than the one signed out for), or no limit: a time that was up no
    // longer refuses runs.
    if ((next !== null && next !== s.signedOutFor) || stay === 'always') s.signedOutFor = null;
    // A new time for a new login came, or "always": it no longer waits. The same end that has passed
    // does not count, since the hub may not have handled the sign-in yet.
    if (s.newLoginAt !== null && (s.signedInUntil === null || next !== previous || this.left(s.signedInUntil, 'earlier') > 0)) s.newLoginAt = null;
    s.known = true;
  }

  private setPause(agent: AgentName, paused: boolean, until: number | null): void {
    const s = this.state[agent];
    if (paused === s.paused && (until ?? null) === (s.pausedUntil?.at ?? null)) return;
    s.paused = paused;
    s.pausedUntil = paused && until !== null ? this.deadline(until) : null;
  }

  private unknownTimeUp(): void {
    this.unknownTimer = null;
    if (this.stopped) return;
    // Agents without a record stay unknown, however long the hub takes; never signed out for that.
    const unknown = AGENT_NAMES.filter((a) => !this.state[a].known && this.state[a].unknownWhy === 'unreadable');
    if (!unknown.length) return;
    // The record held something that is lost, and the hub has not answered: their time counts as up,
    // so that a limit that was lost cannot keep a login on the server.
    this.opts.log.error('access.unknown-time-up', { agents: unknown.join(','), reason: 'the record could not be read and the hub did not answer' });
    for (const agent of unknown) {
      this.state[agent] = this.blank(true);
      this.state[agent].signedInUntil = this.deadline(this.now());
    }
    this.save();
    this.evaluate();
  }

  // ---------------------------------------------------------------- triggers

  /** `access-set`, `pause`, `resume`. */
  async handleTrigger(trigger: Record<string, unknown>): Promise<TriggerResult> {
    const { log } = this.opts;
    const agent = trigger.agent;
    if (!isAgentName(agent)) return { ok: false, message: `unknown agent "${String(agent).slice(0, 40)}"` };
    const s = this.state[agent];
    const label = this.label(agent);
    switch (trigger.type) {
      case 'access-set': {
        if (!('signedInUntil' in trigger)) return { ok: false, message: 'access-set needs "signedInUntil" (a UTC time, or null for always)' };
        const until = parseTime(trigger.signedInUntil);
        if (until === undefined) return { ok: false, message: '"signedInUntil" must be a UTC time or null' };
        const stay = parseStay(trigger.staySignedIn);
        if (stay === undefined) return { ok: false, message: '"staySignedIn" must be "always", 1, 4, 12 or 24' };
        this.seq[agent] += 1;
        this.setLimit(agent, stay, until);
        this.save();
        this.settled();
        log.info('access.set', {
          agent, stay: String(stay), until: until === null ? (typeof stay === 'number' ? 'not-counting' : 'always') : iso(until),
          kept: until === null && this.state[agent].signedInUntil !== null ? iso(this.state[agent].signedInUntil!.at) : undefined,
          passed: until !== null && until <= this.now() ? true : undefined,
        });
        this.evaluate();
        return { ok: true, message: '' };
      }
      case 'pause': {
        const until = parseTime(trigger.until ?? null);
        if (until === undefined) return { ok: false, message: '"until" must be a UTC time or null' };
        this.seq[agent] += 1;
        this.setPause(agent, true, until);
        this.save();
        log.info('access.paused', { agent, until: until === null ? 'resumed' : iso(until) });
        // The hub sends no separate stop.
        await this.opts.stopRuns(agent, failure('unavailable', say('access.stopped_paused', { agent: label })), false);
        this.evaluate();
        return { ok: true, message: '' };
      }
      case 'resume': {
        this.seq[agent] += 1;
        this.setPause(agent, false, null);
        this.save();
        log.info('access.resumed', { agent, known: s.known ? undefined : false });
        this.evaluate();
        return { ok: true, message: '' };
      }
      default:
        return { ok: false, message: `unknown trigger type "${String(trigger.type)}"` };
    }
  }

  // ---------------------------------------------------------------- runs

  /** Waits a little for the hub's answer when the agent's record is unknown. */
  async whenKnown(agent: AgentName): Promise<void> {
    if (this.state[agent].known || !this.fetching) return;
    const done = new AbortController();
    await Promise.race([this.fetching, sleep(this.opts.timings.runWaitMs, done.signal)]);
    done.abort();
  }

  /** Why a run of the agent may not start now, in a sentence for the chat; null when it may. */
  refusal(agent: AgentName): string | null {
    return this.refusalSentence(agent)?.text ?? null;
  }

  /** `refusal` with the code of its sentence. */
  refusalSentence(agent: AgentName): Sentence | null {
    const s = this.state[agent];
    const label = this.label(agent);
    if (!s.known) return say(s.unknownWhy === 'no-record' ? 'access.not_known_yet' : 'access.not_known', { agent: label });
    // An end that has passed; or, with hours chosen, one the runner signed out for, until a new period.
    const ended = s.signedInUntil && this.left(s.signedInUntil, 'earlier') <= 0 ? s.signedInUntil.at : s.signedInUntil === null && typeof s.stay === 'number' ? s.signedOutFor : null;
    if (ended !== null) return say('access.ended', { agent: label, at: iso(ended) });
    if (this.pausedNow(s)) return s.pausedUntil ? say('access.paused_until', { agent: label, until: iso(s.pausedUntil.at) }) : say('access.paused_resume', { agent: label });
    return null;
  }

  private pausedNow(s: AgentAccessState): boolean {
    return s.paused && (s.pausedUntil === null || this.left(s.pausedUntil, 'later') > 0);
  }

  // ---------------------------------------------------------------- the clock

  /** Signs out every agent whose time is up, ends pauses, and sets the timer for the next look. */
  private evaluate(): void {
    if (this.timer !== null) this.opts.clock.clearTimeout(this.timer);
    this.timer = null;
    if (this.stopped) return;
    const { log, timings } = this.opts;
    let next = Infinity;
    let changed = false;
    const mono = this.mono();
    for (const agent of AGENT_NAMES) {
      const s = this.state[agent];
      if (s.paused && s.pausedUntil) {
        const left = this.left(s.pausedUntil, 'later');
        if (left <= 0) {
          s.paused = false;
          s.pausedUntil = null;
          changed = true;
          log.info('access.pause-ended', { agent });
        } else next = Math.min(next, left);
      }
      const end = s.signedInUntil;
      if (!s.known || !end) continue;
      const left = this.left(end, 'earlier');
      if (left > 0) {
        next = Math.min(next, left);
        continue;
      }
      if (s.signedOutFor === end.at || this.timingOut.has(agent)) continue;
      if (s.newLoginAt !== null) {
        const wait = s.newLoginAt + timings.newPeriodGraceMs - mono;
        if (wait > 0) {
          next = Math.min(next, wait);
          continue;
        }
        s.newLoginAt = null;
        log.warn('access.no-new-time', { agent, until: iso(end.at), reason: 'a new login appeared, but the hub sent no new time for it' });
      }
      if (s.retryAt !== null) {
        const wait = s.retryAt - mono;
        if (wait > 0) {
          next = Math.min(next, wait);
          continue;
        }
      }
      this.timeUp(agent, end.at);
    }
    if (changed) this.save();
    if (next !== Infinity) this.timer = this.opts.clock.setTimeout(() => this.evaluate(), Math.max(0, Math.min(next, timings.checkMs)));
  }

  private timeUp(agent: AgentName, at: number): void {
    this.timingOut.add(agent);
    const label = this.label(agent);
    this.opts.log.warn('access.time-up', { agent, until: iso(at) });
    const stillUp = () => {
      const end = this.state[agent].signedInUntil;
      return this.state[agent].known && end !== null && this.left(end, 'earlier') <= 0;
    };
    const done = this.serial(agent, async () => {
      let outcome: SignOutOutcome;
      try {
        outcome = await this.signOut(agent, say('access.stopped_time', { agent: label }), stillUp);
      } catch (error) {
        // Counted as a failed sign-out, so that it waits for its retry instead of starting again at once.
        this.opts.log.error('access.sign-out-error', { agent, error: errorText(error) });
        outcome = { kind: 'failed', how: 'the runner could not run it', signedIn: null };
      }
      this.recordTimeUp(agent, at, outcome);
    });
    void done.catch(() => {}).finally(() => {
      this.timingOut.delete(agent);
      this.evaluate();
    });
  }

  private recordTimeUp(agent: AgentName, at: number, outcome: SignOutOutcome): void {
    const { log, timings } = this.opts;
    const s = this.state[agent];
    const label = this.label(agent);
    if (outcome.kind === 'withdrawn') {
      log.info('access.time-up-withdrawn', { agent, reason: 'a later end came while its runs were stopped' });
      return;
    }
    const hadProblem = s.problem;
    if (outcome.kind === 'gone') {
      s.signedOutFor = at;
      s.signedOutAt = this.mono();
      s.problem = null;
      s.problemSaid = null;
      s.problemAt = null;
      s.retryAt = null;
      this.clearEnd(agent);
      log.info('access.signed-out', { agent, until: iso(at), exit: outcome.code ?? undefined, confirmed: outcome.presumed ? 'by the exit code; its status cannot be read' : 'by its status' });
    } else {
      s.problem = this.problemText(agent, label, outcome);
      s.problemSaid = this.problemSaid(agent, label, outcome);
      s.problemAt = this.mono();
      const retry = outcome.kind === 'failed';
      s.retryAt = retry ? this.mono() + timings.signOutRetryMs : Infinity;
      log.error('access.sign-out-failed', {
        agent, until: iso(at), reason: outcome.kind === 'failed' ? outcome.how : outcome.kind, signedIn: outcome.kind === 'failed' ? String(outcome.signedIn) : undefined,
        retryInMs: retry ? timings.signOutRetryMs : undefined, runs: 'refused',
      });
    }
    this.save();
    if (s.problem !== hadProblem) this.opts.markReport();
  }

  /**
   * After a confirmed sign-out, with a choice the hub sent: the end goes, the choice stays, so that
   * no stale end waits for the next sign-in. Without a choice (the time of an unreadable record ran
   * out) the end stays: it is what refuses runs until the hub answers.
   */
  private clearEnd(agent: AgentName): void {
    const s = this.state[agent];
    if (s.stay === null || !s.signedInUntil) return;
    s.signedInUntil = null;
    s.endByRunner = false;
    s.newLoginAt = null;
  }

  /** The problem's code: only for the outcomes said without a part of another sentence. */
  private problemSaid(agent: AgentName, label: string, outcome: SignOutOutcome): Said | null {
    if (outcome.kind === 'no-command') return say('access.no_sign_out_left', { agent: label, user: AGENT_USER[agent] }).said;
    if (outcome.kind === 'missing') return say('access.missing_left', { agent: label, user: AGENT_USER[agent] }).said;
    return null;
  }

  /** The problem in English; the agents panel shows it above its foot, which says how to open a terminal. */
  private problemText(agent: AgentName, label: string, outcome: SignOutOutcome): string {
    const user = AGENT_USER[agent];
    const text =
      outcome.kind === 'no-command' ? say('access.no_sign_out_left', { agent: label, user }).text
      : outcome.kind === 'missing' ? say('access.missing_left', { agent: label, user }).text
      // said-ignore: these two hold how the CLI's sign-out failed, a part of a sentence of the sign-out's own, so they stay English
      : outcome.kind === 'failed' && outcome.signedIn === true ? `Its time to stay signed in has ended, but it is still signed in after its sign-out (${outcome.how}). The runner tries again; or sign out in a terminal, as the user ${user}.`
      // said-ignore: as above
      : `Its time to stay signed in has ended, but its sign-out failed (${outcome.kind === 'failed' ? outcome.how : 'unknown'}), so the login may still be there. The runner tries again; or sign out in a terminal, as the user ${user}.`;
    return truncate(text, DETAIL_MAX);
  }

  // ---------------------------------------------------------------- signing out

  /** One sign-out of an agent at a time, whoever asks. */
  private serial<T>(agent: AgentName, fn: () => Promise<T>): Promise<T> {
    const previous = this.busy.get(agent) ?? Promise.resolve();
    const run = previous.catch(() => {}).then(fn);
    const tail = run.catch(() => {});
    this.busy.set(agent, tail);
    void tail.then(() => {
      if (this.busy.get(agent) === tail) this.busy.delete(agent);
    });
    return run;
  }

  /**
   * Stops the agent's runs, runs the CLI's own sign-out, forgets the agent's chat sessions, and
   * asks the CLI whether the login is gone. `stillWanted` is asked once the runs have stopped.
   */
  private async signOut(agent: AgentName, stopMessage: Sentence, stillWanted: () => boolean = () => true): Promise<SignOutOutcome> {
    const { cli, log, timings } = this.opts;
    const adapter = this.opts.adapters[agent];
    // A run that does not go away (its process ignores even SIGKILL) must not keep the login.
    const stopping = this.opts.stopRuns(agent, failure('unavailable', stopMessage), true).catch((error: unknown) => log.warn('access.stop-runs-failed', { agent, error: errorText(error) }));
    const giveUp = new AbortController();
    const stopped = await Promise.race([stopping.then(() => true), sleep(timings.signOutTimeoutMs, giveUp.signal).then(() => false)]);
    giveUp.abort();
    if (!stopped) log.warn('access.stop-runs-slow', { agent, waitedMs: timings.signOutTimeoutMs, then: 'signing out anyway' });
    if (!stillWanted()) return { kind: 'withdrawn' };
    this.forget(agent);
    if (!adapter.signOut) {
      this.opts.report('sign-out');
      return { kind: 'no-command' };
    }
    const result = await cli(adapter.signOut.command, adapter.signOut.args, { timeoutMs: timings.signOutTimeoutMs });
    // Sessions saved while the sign-out ran belong to the login that is gone.
    this.forget(agent);
    if (result.failure === 'missing') {
      this.opts.report('sign-out');
      return { kind: 'missing' };
    }
    const how = result.failure === 'timeout' ? `it did not finish within ${Math.round(timings.signOutTimeoutMs / 1000)} s` : result.code === 0 ? 'it exited with code 0' : `it exited with code ${result.code}`;
    let status: LoginState | null = null;
    try {
      status = await adapter.status(cli);
    } catch {
      status = null;
    }
    this.opts.report('sign-out');
    const signedIn = status?.signedIn ?? null;
    if (signedIn === false) return { kind: 'gone', presumed: false, code: result.code };
    // A CLI whose status cannot be read is believed when its own sign-out said it worked.
    if (signedIn === null && result.code === 0 && !result.failure) return { kind: 'gone', presumed: true, code: result.code };
    return { kind: 'failed', how, signedIn };
  }

  private forget(agent: AgentName): void {
    try {
      this.opts.forgetSessions(agent);
    } catch (error) {
      this.opts.log.warn('access.sessions-not-forgotten', { agent, error: errorText(error) });
    }
  }

  /** `logout`, also the page's "Sign out now": the same sign-out, asked for by the user. */
  async signOutRequested(agent: unknown): Promise<TriggerResult> {
    if (!isAgentName(agent)) return { ok: false, message: `unknown agent "${String(agent).slice(0, 40)}"` };
    const label = this.label(agent);
    const outcome = await this.serial(agent, () => this.signOut(agent, say('access.stopped_signed_out', { agent: label })));
    this.opts.log.info('access.sign-out', { agent, reason: 'asked', outcome: outcome.kind });
    const s = this.state[agent];
    if (outcome.kind === 'gone') {
      // A login that a time-up sign-out could not remove is gone now; an end that had passed counts
      // as signed out for. Either way the end goes with the login (the hub says the same).
      const hadProblem = s.problem !== null;
      s.problem = null;
      s.problemSaid = null;
      s.problemAt = null;
      s.retryAt = null;
      s.signedOutAt = this.mono();
      if (s.signedInUntil && this.left(s.signedInUntil, 'earlier') <= 0) s.signedOutFor = s.signedInUntil.at;
      this.clearEnd(agent);
      if (s.known) this.save();
      if (hadProblem) this.opts.markReport();
    }
    switch (outcome.kind) {
      case 'gone':
        return outcome.code === 0 || outcome.code === null ? { ok: true, message: '' } : answer(true, say('logout.exit_but_out', { agent: label, code: String(outcome.code) }));
      case 'no-command':
        return answer(false, say('logout.no_command', { agent: label, user: AGENT_USER[agent] }));
      case 'missing':
        return answer(false, say('logout.missing', { agent: label }));
      case 'failed':
        return { ok: false, message: `${label}'s sign-out ${outcome.how.replace(/^it /, '')}, and ${outcome.signedIn === true ? 'it is still signed in' : 'whether it is signed out could not be checked'}. Sign out in a terminal, as the user ${AGENT_USER[agent]}.` };
      default:
        return { ok: true, message: '' };
    }
  }

  // ---------------------------------------------------------------- what the runner sees

  /**
   * A guided sign-in of the agent worked. The hub starts the time again with it and sends the new
   * end; an end that passes within moments of it waits for that end (at most the grace) instead of
   * removing the login that was just made.
   */
  noteNewLogin(agent: AgentName): void {
    const s = this.state[agent];
    if (this.stopped || !s.known || !s.signedInUntil || s.newLoginAt !== null) return;
    if (this.left(s.signedInUntil, 'earlier') > this.opts.timings.newLoginWindowMs) return;
    if (s.signedOutFor === s.signedInUntil.at) return;
    s.newLoginAt = this.mono();
    s.retryAt = null;
    this.opts.log.info('access.new-login', { agent, until: iso(s.signedInUntil.at), waitsMs: this.opts.timings.newPeriodGraceMs, for: 'the hub to send its new time' });
    this.evaluate();
  }

  /**
   * A check of the CLIs that was asked for at `askedAt` (monotonic), after the last sign-out the
   * runner confirmed. An agent signed in while nothing is counted for it: its time starts now, on
   * the runner's side, and the hub hears of it with the report. A stuck login that is gone now.
   */
  noteReport(report: Record<AgentName, AgentState>, askedAt: number): void {
    if (this.stopped) return;
    for (const agent of AGENT_NAMES) {
      const s = this.state[agent];
      const state = report[agent];
      if (!state || !s.known || this.timingOut.has(agent)) continue;
      const fresh = s.signedOutAt === null || askedAt >= s.signedOutAt;
      if (typeof s.stay === 'number' && s.signedInUntil === null && state.signedIn === true && fresh) {
        // Only a CLI that says so starts the time here: for Antigravity (null) only the hub does.
        const at = this.now() + s.stay * HOUR_MS;
        s.signedInUntil = this.deadline(at);
        s.endByRunner = true;
        s.signedOutFor = null;
        s.newLoginAt = null;
        this.opts.log.info('access.time-started', { agent, until: iso(at), hours: s.stay, by: 'runner' });
        this.save();
        this.opts.markReport();
        this.evaluate();
      } else if (s.problem && state.installed && state.signedIn === false && s.problemAt !== null && askedAt >= s.problemAt) {
        // Removed by someone in a terminal: nothing is left to sign out.
        s.problem = null;
        s.problemSaid = null;
        s.problemAt = null;
        s.retryAt = null;
        if (s.signedInUntil) s.signedOutFor = s.signedInUntil.at;
        s.signedOutAt = this.mono();
        this.clearEnd(agent);
        this.opts.log.info('access.login-gone', { agent, how: 'the CLI reports it signed out' });
        this.save();
        this.opts.markReport();
      }
    }
  }

  /** The agents report with the reason in `detail` where a login that should be gone is not. */
  overlay(report: Record<AgentName, AgentState>): Record<AgentName, AgentState> {
    const out = { ...report };
    for (const agent of AGENT_NAMES) {
      const { problem, problemSaid } = this.state[agent];
      if (!problem || !out[agent]) continue;
      const { detailSaid: _theirs, ...state } = out[agent];
      out[agent] = { ...state, detail: problem, ...(problemSaid ? { detailSaid: problemSaid } : {}) };
    }
    return out;
  }

  /** For tests and the log: what the runner holds for an agent. */
  view(agent: AgentName): { known: boolean; unknownWhy: UnknownWhy | null; staySignedIn: StaySignedIn | null; signedInUntil: string | null; endByRunner: boolean; paused: boolean; pausedUntil: string | null; signedOutFor: string | null; problem: string | null; waitingForNewTime: boolean } {
    const s = this.state[agent];
    return {
      known: s.known, unknownWhy: s.known ? null : s.unknownWhy, staySignedIn: s.stay, signedInUntil: s.signedInUntil ? iso(s.signedInUntil.at) : null, endByRunner: s.endByRunner, paused: this.pausedNow(s), pausedUntil: s.pausedUntil ? iso(s.pausedUntil.at) : null,
      signedOutFor: s.signedOutFor === null ? null : iso(s.signedOutFor), problem: s.problem, waitingForNewTime: s.newLoginAt !== null,
    };
  }
}

function validRecord(value: unknown): AccessRecord | null {
  const r = value as Record<string, unknown> | null;
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  const until = parseTime(r.signedInUntil ?? null);
  const pausedUntil = parseTime(r.pausedUntil ?? null);
  const stay = parseStay(r.staySignedIn);
  if (until === undefined || pausedUntil === undefined || stay === undefined || typeof r.paused !== 'boolean') return null;
  return { staySignedIn: stay, signedInUntil: until === null ? null : iso(until), paused: r.paused, pausedUntil: pausedUntil === null ? null : iso(pausedUntil) };
}
