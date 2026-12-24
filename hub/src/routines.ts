// Routines: prompts that the assistant runs on a schedule, kept among the account's records
// (account-records.ts). The hub does the scheduling: every tick it starts the routines that are due, as
// assistant runs with origin `routine` (chat.ts). A routine that is due while the workspace is
// offline, while another routine run of the user is still going, after the daily limit, or without
// an agent that can answer, or while that agent is paused or its time is up,
// is skipped, not queued, and `lastRun` says why.
//
// Daily times are wall-clock times in the user's time zone (timezones.ts), UTC until the user sets
// one; a daily routine has one or more of them, each a run of its own. `every` schedules count real minutes from when the routine was created or last changed.
// Missed runs (the hub was down) are not made up for: the next run is the next one in the future.
//
// A routine that a workspace token or a run token makes, or whose prompt or schedule one changes,
// is a proposal: `approved` is false, and it does not run, neither on
// its schedule nor when someone asks to run it now, until the user allows it with a session. Who
// may set what is decided in routines-api.ts; this store only keeps the flag and never starts a
// routine without it.
//
// A routine of a widget may also be started by that widget's refresh script or job (askedByWidget),
// when the user let it (`onEvent`), once per key in 30 days, at most
// `maxEventRuns` a day and 10 minutes apart, within the account's daily limit; a record of each such run
// (AskedRun) keeps what that needs, so that it holds across restarts. Every run it starts is kept among the
// routine's last five with what asked for it (`recentRuns`), for the routines panel.
//
// At most one routine of a person arranges the board (`arranges`, set only with a session in
// routines-api.ts): marking one takes the mark off the others. Its runs are told how to arrange
// (chat.ts, routinePrompt); when it loses the mark, is switched off or is removed, the day's order it
// sent goes at once (`arrangeEnded`, arranged.ts).
//
// In the same way at most one goes through the person's assistants' notes (`tidies`): its runs are told
// how, and may change none of them (chat.ts; the runner's notes-look.ts). It belongs to the board's
// chat, whose runs may read every set of notes: a routine that keeps a tile current is none.
//
// Every method takes the account's own records first, and the caller has the account from the session or a
// token; a routine id from a request is only looked for among those. The clock is an option, so tests move
// time instead of waiting.

import { reported, say, type Sentence } from './said.ts';
import { randomBytes } from 'node:crypto';
import type { AccountRecords, Kind, Records } from './account-records.ts';
import type { AccountStore } from './accounts.ts';
import type { AgentAccessHub } from './agent-access.ts';
import { chosenAgent, readyAgent } from './agents.ts';
import type { ChatHub, EndedRun } from './chat.ts';
import { repeat, type Repeated } from './repeat.ts';
import {
  AGENT_LABELS,
  CHANNEL_NAMES,
  EVENT_DAILY_SHARE,
  EVENT_GAP_MINUTES,
  EVENT_KEY_DAYS,
  EVENT_RUNS_DEFAULT,
  RECENT_RUNS_KEPT,
  ROUTINE_DAY_MAX,
  ROUTINE_WAIT_MINUTES,
  saidOf,
  WEEKDAYS,
  type AgentName,
  type ChannelName,
  type ChatRun,
  type Routine,
  type RoutineAsker,
  type RoutineEventLimit,
  type RoutineLastRun,
  type RoutineRunEntry,
  isInternetLevel,
  type InternetLevel,
  type RoutineAllowed,
  type RoutineSchedule,
  type RoutineSkip,
  type RoutinesResponse,
  type Weekday,
} from './shared/types.ts';
import { localDate, TIME_PATTERN } from '@tilee/rules/wall-clock';
import { nextDaily, nextMonthly } from './timezones.ts';
import type { TriggerHub } from './triggers.ts';

export const ROUTINES_MAX = 20;
export const ROUTINE_TITLE_MAX = 60;
export const ROUTINE_PROMPT_MAX = 4000;
/** Routine runs per user and day (in the user's time zone). */
export const DAILY_LIMIT = 48;
export const EVERY_MIN_MINUTES = 15;
export const EVERY_MAX_MINUTES = 7 * 24 * 60;
/** How often the hub looks for routines that are due. */
const ROUTINE_TICK_MS = 20_000;
const DAY_MS = 24 * 60 * 60_000;
const DEFAULT_TIMEZONE = 'UTC';
const ROUTINE_ID_PATTERN = /^r_[A-Za-z0-9_-]{4,40}$/;

/** The days of a schedule in the order people read them, Monday first. */
const WEEK_ORDER: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const SKIP_MESSAGES: Record<RoutineSkip, () => Sentence> = {
  offline: () => say('routine.skipped.offline'),
  busy: () => say('routine.skipped.busy'),
  limit: () => say('routine.skipped.limit', { n: DAILY_LIMIT }),
  no_agent: () => say('routine.skipped.no_agent'),
  // Says which: paused, or the time was up (agent-access.ts).
  unavailable: () => say('routine.skipped.unavailable'),
  // Says which agent (tookOverText).
  took_over: () => say('routine.skipped.took_over'),
};

/**
 * After a takeover (the chosen agent was signed out and the only other one signed in took over the
 * chat), routines do not run with the agent that took over until the user has chosen it by hand.
 * The user decides which agent reads other people's text; a sign-out or a time limit that ends does
 * not move that by itself.
 */
function tookOverText(agent: AgentName): Sentence {
  return say('routine.took_over', { agent: AGENT_LABELS[agent] });
}

/** A routine's last run with the sentence of why it was skipped or failed, and its code. */
function withMessage(lastRun: RoutineLastRun, message: Sentence): RoutineLastRun {
  return { ...lastRun, message: message.text, ...(message.said ? { messageSaid: message.said } : {}) };
}

/** A routine as it is kept. */
export interface RoutineRecord {
  id: string;
  title: string;
  prompt: string;
  schedule: RoutineSchedule;
  enabled: boolean;
  quiet: boolean;
  /** Its next time while it is switched on; a proposal has one too, which shows once the user allows it. */
  nextRun: string | null;
  lastRun: RoutineLastRun | null;
  createdAt: string;
  widget: string | null;
  writes: string[];
  wantsWrites: string[];
  orphaned: boolean;
  approved: boolean;
  proposedRun: string | null;
  /** What the user allowed last, kept while a change by a token waits. */
  allowed: RoutineAllowed | null;
  internet: InternetLevel | null;
  onEvent: boolean;
  wantsOnEvent: boolean;
  maxEventRuns: number;
  recentRuns: RoutineRunEntry[];
  /** When it came due, while it waits for its turn; only one that is switched on and allowed waits. */
  waitingSince: string | null;
  tell: ChannelName[];
  wantsTell: ChannelName[];
  arranges: boolean;
  tidies: boolean;
}

export const ROUTINE: Kind<RoutineRecord> = {
  name: 'routine',
  id: (routine) => routine.id,
  // One that waits for its turn is due since it began to wait.
  due: (routine) => (routine.enabled && routine.approved ? (routine.waitingSince ?? routine.nextRun) : null),
};

/** A run that a widget asked for, kept as long as its key counts. */
export interface AskedRun {
  run: string;
  routine: string;
  at: string;
  /** The user's day it counts for. */
  day: string;
  by: 'refresh' | 'job';
  key: string | null;
  endedAt: string | null;
}

export const ASKED_RUN: Kind<AskedRun> = { name: 'asked-run', id: (asked) => asked.run };

/** How many runs of routines the account had on the last day that had one. */
interface RoutineDay {
  day: string;
  runs: number;
}

export const ROUTINE_DAY: Kind<RoutineDay> = { name: 'routine-day', id: () => '' };

export interface RoutineFields {
  title: string;
  prompt: string;
  schedule: RoutineSchedule;
  enabled: boolean;
  quiet: boolean;
  widget: string | null;
  writes: string[];
  wantsWrites: string[];
  /** The user allowed it: only then does it run. */
  approved: boolean;
  /** The run during which a token made it or last changed what it does; null for the user's own. */
  proposedRun: string | null;
  /** Its own level of internet; null for the user's level for routines. */
  internet: InternetLevel | null;
  /** Its widget may ask for a run (set by the user), and a builder's question for it; both false when left out. */
  onEvent?: boolean;
  wantsOnEvent?: boolean;
  /** The user's limit of runs a day that its widget asks for; EVENT_RUNS_DEFAULT when left out. */
  maxEventRuns?: number;
  /** The channels its result is told on (set by the user), and a builder's question for more; none when left out. */
  tell?: ChannelName[];
  wantsTell?: ChannelName[];
  /** It arranges the board (set by the user, at most one routine); false when left out. */
  arranges?: boolean;
  /** It goes through the assistants' notes (set by the user, at most one routine, of no tile); false when left out. */
  tidies?: boolean;
}

/** Known names of channels, each once, in CHANNEL_NAMES' order. */
export function channelsOf(names: readonly string[] | undefined): ChannelName[] {
  return CHANNEL_NAMES.filter((name) => names?.includes(name));
}

/** What a widget's refresh script or job asks for, as the runner placed it. */
interface EventAsk {
  widget: string;
  by: 'refresh' | 'job';
  /** Trimmed, 1 to EVENT_KEY_MAX characters, nothing NOTE_UNSHOWN; null without one. */
  key: string | null;
  /** Cleaned (cleanEventNote), at most EVENT_NOTE_MAX characters; null without one. */
  note: string | null;
}

/**
 * Why a widget's request started nothing. `not_allowed`: its widget's routine may not be started by
 * it, for whatever reason (none, not allowed, waiting for the user, off, without its widget): one
 * answer for all of them. `done`: the key started a run of this routine already. `busy`: a routine
 * run is going or waits, or a routine waits for its turn, with a time to ask again. `limit`: one of
 * the limits of asked-for runs (RoutineEventLimit), with when it opens again.
 * `not_now`: no routine can start now (the workspace or its agent), with a time to ask again.
 */
type EventResult =
  | { ok: true; run: ChatRun; routine: Routine }
  | { ok: false; reason: 'not_allowed' }
  | { ok: false; reason: 'done'; at: string; run: string }
  | { ok: false; reason: 'busy'; opensAt: string }
  | { ok: false; reason: 'limit'; limit: RoutineEventLimit; opensAt: string }
  | { ok: false; reason: 'not_now'; opensAt: string };

/** How long a script is told to wait before it asks again while a run is in its way, or no routine can start. */
const BUSY_RETRY_MS = 60_000;
const NOT_NOW_RETRY_MS = 5 * 60_000;

/** What of a routine the user allows. */
function allowedOf({ title, prompt, schedule, quiet, widget, internet }: RoutineAllowed): RoutineAllowed {
  return { title, prompt, schedule, quiet, widget, internet };
}

const unique = (list: readonly string[]) => [...new Set(list)];

/** Why a routine cannot start now. */
type StartProblem = 'offline' | 'busy' | 'limit' | 'no_active_agent' | 'not_signed_in' | 'unavailable' | 'took_over';

type RunNowResult = { ok: true; run: ChatRun } | { ok: false; reason: 'not_found' | 'not_approved' | StartProblem; message?: string };

interface RoutineHubOptions {
  records: AccountRecords;
  accounts: AccountStore;
  /** Paused, or its time is up. */
  access?: AgentAccessHub;
  chat: ChatHub;
  triggers: TriggerHub;
  /** A routine of the user changed or ran: the `routines` event. */
  publish(user: string): void;
  now?: () => number;
  /** 0 starts no timer; tests call tick() themselves. */
  tickMs?: number;
  log?: (line: string) => void;
  /**
   * Whether the workspace sleeps and is woken now (sleep.ts). A routine
   * due then is not skipped as offline: it starts as always, and its run waits for the runner. Asked
   * also while the runner is connected: a routine due while its workspace falls asleep takes
   * back a stop the provisioner has not accepted yet, as a message does.
   */
  sleeping?: (user: string) => boolean;
  /** The routine that arranged the board lost its mark, was switched off or removed: the day's order goes. */
  arrangeEnded?: (user: string) => void;
}

/** A schedule as stored and answered: times and days without repeats, times in order, days Monday first. */
export function normalizeSchedule(schedule: RoutineSchedule): RoutineSchedule {
  if (schedule.kind === 'every') return { kind: 'every', minutes: schedule.minutes };
  if (schedule.kind === 'monthly') return { kind: 'monthly', day: schedule.day, time: schedule.time };
  // HH:MM sorts as text.
  const times = [...new Set(schedule.times)].sort();
  if (!schedule.days) return { kind: 'daily', times };
  return { kind: 'daily', times, days: WEEK_ORDER.filter((day) => schedule.days?.includes(day)) };
}

export class RoutineHub {
  readonly #options: RoutineHubOptions;
  readonly #now: () => number;
  readonly #rounds: Repeated;

  constructor(options: RoutineHubOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#rounds = repeat({ name: 'routine.round', everyMs: options.tickMs ?? ROUTINE_TICK_MS, work: () => this.tick(), log: options.log });
  }

  close(): void {
    this.#rounds.close();
  }

  #iso(ms = this.#now()): string {
    return new Date(ms).toISOString();
  }

  /** The time zone the user's schedules use. */
  timezone(user: string): string {
    return this.#options.accounts.timezone(user) ?? DEFAULT_TIMEZONE;
  }

  /** The user's day now. */
  #today(own: Records): string {
    return localDate(this.#now(), this.timezone(own.account));
  }

  // --- reading -----------------------------------------------------------------------------

  #shown(own: Records, { createdAt: _, allowed, ...routine }: RoutineRecord): Routine {
    const runs = routine.enabled && routine.approved;
    return {
      ...routine,
      // A proposal has no next run: it waits for the user.
      nextRun: runs ? routine.nextRun : null,
      // While a change waits: what the user allowed before it, so that the page shows what changed.
      lastAllowed: routine.approved ? null : allowed,
      eventRunsToday: this.#askedToday(own, routine.id),
    };
  }

  /** How many runs widgets asked for on the user's day, of one routine or of all. */
  #askedToday(own: Records, routine?: string): number {
    const today = this.#today(own);
    return own.all(ASKED_RUN).filter((asked) => asked.day === today && (routine === undefined || asked.routine === routine)).length;
  }

  /** The routines a run proposed or changed that still wait for the user. */
  proposedBy(own: Records, run: string): Routine[] {
    return own.all(ROUTINE).flatMap((routine) => (routine.proposedRun === run && !routine.approved ? [this.#shown(own, routine)] : []));
  }

  #ofWidget(own: Records, widget: string): RoutineRecord | undefined {
    return own.all(ROUTINE).find((routine) => routine.widget === widget);
  }

  /** The routine that keeps a widget current, if any. */
  forWidget(own: Records, widget: string): Routine | null {
    const routine = this.#ofWidget(own, widget);
    return routine ? this.#shown(own, routine) : null;
  }

  /** Every widget of the user with a routine of its own. */
  byWidget(own: Records): Map<string, Routine> {
    return new Map(own.all(ROUTINE).flatMap((routine) => (routine.widget ? [[routine.widget, this.#shown(own, routine)]] : [])));
  }

  /**
   * The draft no longer has these routines' widgets: each is switched off and marked orphaned, and
   * stays until the user deletes it. Its widget's leave to start it goes with
   * the widget, and so does a question for it: a new widget under the old name
   * is other code, which starts nothing until the user lets it. Returns whether anything changed.
   */
  orphan(own: Records, widgetsInDraft: ReadonlySet<string>): boolean {
    let changed = false;
    for (const routine of own.all(ROUTINE)) {
      if (!routine.widget || widgetsInDraft.has(routine.widget) || routine.orphaned) continue;
      own.put(ROUTINE, { ...routine, enabled: false, nextRun: null, orphaned: true, onEvent: false, wantsOnEvent: false, waitingSince: null });
      this.#options.log?.(`routine ${routine.id} of @${own.account}: its widget ${routine.widget} left the draft; switched off`);
      if (routine.arranges) this.#options.arrangeEnded?.(own.account);
      changed = true;
    }
    if (changed) this.#options.publish(own.account);
    return changed;
  }

  /** `GET /api/routines` */
  list(own: Records): RoutinesResponse {
    return {
      routines: own.all(ROUTINE).map((routine) => this.#shown(own, routine)),
      runsToday: this.runsToday(own),
      dailyLimit: DAILY_LIMIT,
      timezone: this.timezone(own.account),
    };
  }

  get(own: Records, id: string): Routine | null {
    const routine = own.get(ROUTINE, id);
    return routine ? this.#shown(own, routine) : null;
  }

  /** Routine runs the user started today, in their time zone. */
  runsToday(own: Records): number {
    const last = own.get(ROUTINE_DAY, '');
    return last?.day === this.#today(own) ? last.runs : 0;
  }

  // --- writing -----------------------------------------------------------------------------

  /**
   * When a routine runs next, after `after`: a daily one at the earliest of its times still to come.
   * An `every` schedule keeps its rhythm from `from`.
   */
  #next(schedule: RoutineSchedule, timezone: string, after: number, from = after): string {
    const next = () => {
      if (schedule.kind === 'daily') return Math.min(...schedule.times.map((time) => nextDaily(after, time, schedule.days, timezone)));
      if (schedule.kind === 'monthly') return nextMonthly(after, schedule.day, schedule.time, timezone);
      const step = schedule.minutes * 60_000;
      const first = from + step;
      return first > after ? first : first + Math.ceil((after - first + 1) / step) * step;
    };
    return this.#iso(next());
  }

  /** Creates a routine; null when the user has 20 already. */
  create(own: Records, fields: RoutineFields): Routine | null {
    if (own.all(ROUTINE).length >= ROUTINES_MAX) return null;
    const { title, prompt, enabled, quiet, widget, approved, internet } = fields;
    const schedule = normalizeSchedule(fields.schedule);
    const now = this.#now();
    const writes = unique(fields.writes);
    const tell = channelsOf(fields.tell);
    // Only a routine of a widget is started by one; a question it holds is no answer.
    const onEvent = fields.onEvent === true && widget !== null;
    const routine: RoutineRecord = {
      id: `r_${randomBytes(9).toString('base64url')}`,
      ...{ title, prompt, schedule, enabled, quiet, widget, writes, approved, internet, tell, onEvent },
      nextRun: enabled ? this.#next(schedule, this.timezone(own.account), now) : null,
      lastRun: null,
      createdAt: this.#iso(now),
      wantsWrites: unique(fields.wantsWrites).filter((name) => !writes.includes(name)),
      orphaned: false,
      proposedRun: approved ? null : fields.proposedRun,
      allowed: approved ? allowedOf({ ...fields, schedule }) : null,
      wantsOnEvent: fields.wantsOnEvent === true && !onEvent && widget !== null,
      maxEventRuns: fields.maxEventRuns ?? EVENT_RUNS_DEFAULT,
      recentRuns: [],
      waitingSince: null,
      wantsTell: channelsOf(fields.wantsTell).filter((name) => !tell.includes(name)),
      arranges: fields.arranges === true,
      tidies: fields.tidies === true && widget === null,
    };
    this.#keep(own, routine);
    this.#options.publish(own.account);
    return this.#shown(own, routine);
  }

  /** Keeps a new or a changed routine: a widget has one of its own, which two requests at once could both have found missing. */
  #keep(own: Records, routine: RoutineRecord): void {
    if (own.all(ROUTINE).some((other) => other.id !== routine.id && other.widget !== null && other.widget === routine.widget)) throw new Error('this widget has a routine of its own');
    own.put(ROUTINE, routine);
    this.#onlyOne(own, routine);
  }

  /**
   * One routine of the user arranges the board, and one goes through the notes: what `routine` does now, no
   * other one does, and the day's order of the one that arranged the board until now goes.
   */
  #onlyOne(own: Records, routine: RoutineRecord): void {
    for (const other of own.all(ROUTINE)) {
      if (other.id === routine.id) continue;
      const arranges = other.arranges && !routine.arranges;
      const tidies = other.tidies && !routine.tidies;
      if (arranges === other.arranges && tidies === other.tidies) continue;
      own.put(ROUTINE, { ...other, arranges, tidies });
      if (arranges !== other.arranges) this.#options.arrangeEnded?.(own.account);
    }
  }

  /**
   * Changes a routine; null when the user has no such routine. A new schedule, switching it on, or
   * allowing it counts the next run from now.
   */
  update(own: Records, id: string, patch: Partial<RoutineFields>): Routine | null {
    const current = own.get(ROUTINE, id);
    if (!current) return null;
    const { title, prompt, enabled, quiet, widget, approved, internet, maxEventRuns, arranges, proposedRun } = { ...current, ...patch };
    const schedule = patch.schedule ? normalizeSchedule(patch.schedule) : current.schedule;
    const rescheduled = patch.schedule !== undefined || (enabled && !current.enabled) || (approved && !current.approved) || current.nextRun === null;
    const writes = unique(patch.writes ?? current.writes);
    const tell = channelsOf(patch.tell ?? current.tell);
    const onEvent = widget !== null && (patch.onEvent ?? current.onEvent);
    const routine: RoutineRecord = {
      ...current,
      ...{ title, prompt, schedule, enabled, quiet, widget, writes, approved, internet, tell, onEvent, maxEventRuns, arranges, proposedRun },
      nextRun: !enabled ? null : rescheduled ? this.#next(schedule, this.timezone(own.account), this.#now()) : current.nextRun,
      // A name the user lets it write is no longer a question, nor is a channel it tells on.
      wantsWrites: unique(patch.wantsWrites ?? current.wantsWrites).filter((name) => !writes.includes(name)),
      wantsTell: channelsOf(patch.wantsTell ?? current.wantsTell).filter((name) => !tell.includes(name)),
      // A routine that got a widget again, or was switched on by its user, is no longer orphaned.
      orphaned: current.orphaned && patch.widget === undefined && patch.enabled !== true,
      // What is allowed now is what the user allowed last; a change that waits keeps the earlier one.
      allowed: approved ? allowedOf({ title, prompt, schedule, quiet, widget, internet }) : current.allowed,
      // A routine without a widget is started by none, and asks for nothing of it;
      // switching it on answers the question.
      wantsOnEvent: widget !== null && !onEvent && (patch.wantsOnEvent ?? current.wantsOnEvent),
      // A routine that is switched off, or waits for the user again, no longer waits for its turn.
      waitingSince: enabled && approved ? current.waitingSince : null,
      tidies: (patch.tidies ?? current.tidies) && widget === null,
    };
    this.#keep(own, routine);
    // It no longer arranges the board, or no longer runs: today's order it sent goes.
    if (current.arranges && !(arranges && enabled)) this.#options.arrangeEnded?.(own.account);
    this.#options.publish(own.account);
    return this.#shown(own, routine);
  }

  delete(own: Records, id: string): boolean {
    const routine = own.get(ROUTINE, id);
    if (!routine) return false;
    own.delete(ROUTINE, id);
    for (const { run, routine: its } of own.all(ASKED_RUN)) if (its === id) own.delete(ASKED_RUN, run);
    if (routine.arranges) this.#options.arrangeEnded?.(own.account);
    this.#options.publish(own.account);
    return true;
  }

  /** The user's time zone changed: daily and monthly routines run at their time in the new one. */
  timezoneChanged(own: Records): void {
    const timezone = this.timezone(own.account);
    const now = this.#now();
    for (const routine of own.all(ROUTINE)) {
      if (routine.enabled && routine.schedule.kind !== 'every') own.put(ROUTINE, { ...routine, nextRun: this.#next(routine.schedule, timezone, now) });
    }
    this.#options.publish(own.account);
  }

  /** Why the user's routine cannot start now, or the agent that runs it. */
  #check(own: Records): { ok: true; agent: AgentName } | { ok: false; reason: StartProblem; message?: string; skipped?: Sentence } {
    const user = own.account;
    const woken = this.#options.sleeping?.(user) ?? false;
    if (!this.#options.triggers.isOnline(user) && !woken) return { ok: false, reason: 'offline' };
    if (this.#options.chat.routineActive(user)) return { ok: false, reason: 'busy' };
    if (this.runsToday(own) >= DAILY_LIMIT) return { ok: false, reason: 'limit' };
    const ready = readyAgent(own);
    // Paused or out of time says why, also once the runner has signed it out for that.
    const unavailable = ready.agent ? this.#options.access?.unavailable(own, ready.agent) : null;
    if (unavailable && (ready.ok || ready.reason === 'not_signed_in')) return { ok: false, reason: 'unavailable', message: unavailable.message.text, skipped: unavailable.skipped };
    if (!ready.ok) return { ok: false, reason: ready.reason };
    if (chosenAgent(own)?.by === 'takeover') {
      const message = tookOverText(ready.agent);
      return { ok: false, reason: 'took_over', message: message.text, skipped: message };
    }
    return { ok: true, agent: ready.agent };
  }

  /**
   * Starts the routine's run and counts it for today; keeps it among its last runs with what asked
   * for it, and a run its widget asked for also as an AskedRun. All of that at once; the answer is
   * the run once it went or was found to wait.
   */
  #start(own: Records, routine: RoutineRecord, agent: AgentName, by: RoutineAsker, asked: EventAsk | null = null): Promise<ChatRun> {
    const at = this.#iso();
    const { id, title, prompt, quiet, widget, arranges, tidies } = routine;
    const { id: run, started } = this.#options.chat.startRoutine(
      own,
      { id, title, prompt, quiet, widget, arranges, tidies, ...(asked ? { asked: { by: asked.by, widget: asked.widget, at, note: asked.note } } : {}) },
      agent,
    );
    own.put(ROUTINE_DAY, { day: this.#today(own), runs: this.runsToday(own) + 1 });
    if (asked) own.put(ASKED_RUN, { run, routine: id, at, day: this.#today(own), by: asked.by, key: asked.key, endedAt: null });
    own.put(ROUTINE, {
      ...routine,
      lastRun: { at, ok: null, run },
      recentRuns: [{ at, run, by, ok: null, note: asked?.note ?? null }, ...routine.recentRuns].slice(0, RECENT_RUNS_KEPT),
      // A start of any kind (its schedule, the person's run now, its widget's) is its turn: it
      // no longer waits, and its own run's end does not start it again.
      waitingSince: null,
    });
    return started;
  }

  /**
   * `POST /api/routines/:id/run`: runs it now, whether it is enabled or not. Its schedule stays. A
   * routine the user has not allowed never runs.
   */
  async runNow(own: Records, id: string): Promise<RunNowResult> {
    const routine = own.get(ROUTINE, id);
    if (!routine) return { ok: false, reason: 'not_found' };
    if (!routine.approved) return { ok: false, reason: 'not_approved' };
    const check = this.#check(own);
    if (!check.ok) return check;
    const started = this.#start(own, routine, check.agent, 'user');
    this.#options.publish(own.account);
    return { ok: true, run: await started };
  }

  /**
   * A refresh script or a job of `ask.widget` asks for a run of that widget's
   * routine. The runner placed the asker (it names the widget whose script or job is running, never
   * one the script names), so this only decides whether the routine runs.
   *
   * Whether its widget may start it at all is decided from the routine alone, and every case in which it
   * may not (no routine, not allowed, waiting
   * for the user, off, without its widget) is the one answer `not_allowed`, so that a script learns
   * nothing of the routines it may not start, nor of the person's choices. Then a key it has seen in
   * 30 days starts nothing; it is busy while a routine run of the user is going or waits, or a
   * routine waits for its turn (what a script asks for goes behind what the person scheduled), with
   * a time to ask again; then the limits of asked-for runs, and the checks of every
   * routine run, which answer `not_now` without saying what is wrong. Nothing is queued. Every step
   * up to the start is synchronous, so that two requests at once cannot both pass a limit.
   */
  async askedByWidget(own: Records, ask: EventAsk): Promise<EventResult> {
    const routine = this.#ofWidget(own, ask.widget);
    if (!routine || !routine.approved || routine.orphaned || !routine.enabled || !routine.onEvent) return { ok: false, reason: 'not_allowed' };
    const now = this.#now();
    // A key is kept as long as it counts, and no longer.
    const counts = this.#iso(now - EVENT_KEY_DAYS * DAY_MS);
    for (const asked of own.all(ASKED_RUN)) if (asked.at < counts) own.delete(ASKED_RUN, asked.run);
    const seen = ask.key === null ? undefined : own.all(ASKED_RUN).find((asked) => asked.routine === routine.id && asked.key === ask.key);
    if (seen) return { ok: false, reason: 'done', at: seen.at, run: seen.run };
    const busy = { ok: false, reason: 'busy', opensAt: this.#iso(now + BUSY_RETRY_MS) } as const;
    if (this.#options.chat.routineActive(own.account) || own.all(ROUTINE).some((other) => other.waitingSince !== null)) return busy;
    const limit = this.#eventLimit(own, routine, now);
    if (limit) return { ok: false, reason: 'limit', ...limit };
    const check = this.#check(own);
    if (!check.ok) {
      if (check.reason === 'busy') return busy;
      if (check.reason === 'limit') return { ok: false, reason: 'limit', limit: 'daily_limit', opensAt: this.#iso(this.#nextDay(own, now)) };
      return { ok: false, reason: 'not_now', opensAt: this.#iso(now + NOT_NOW_RETRY_MS) };
    }
    const started = this.#start(own, routine, check.agent, ask.by, ask);
    this.#options.publish(own.account);
    return { ok: true, run: await started, routine: this.get(own, routine.id) ?? this.#shown(own, routine) };
  }

  /**
   * Whether a routine's run that waited in the chat's queue may start now: its routine is
   * still allowed, and a run that its widget asked for also only while the routine is
   * on, still has its widget and still may be started by it.
   */
  mayStart(own: Records, id: string, run: string): boolean {
    const routine = own.get(ROUTINE, id);
    if (!routine?.approved) return false;
    return !own.get(ASKED_RUN, run) || (routine.enabled && !routine.orphaned && routine.widget !== null && routine.onEvent);
  }

  /** The next midnight in the user's time zone: when a day's limit opens again. */
  #nextDay(own: Records, now: number): number {
    return nextDaily(now, '00:00', undefined, this.timezone(own.account));
  }

  /**
   * The limits for a run its widget asks for now: the account's daily limit of routine runs, the
   * half of it that runs asked for may take, the routine's own `maxEventRuns` a day, and the 10
   * minutes since the end of its last asked-for run (since its start while it
   * has not ended, which a run in the way answers as busy before this). Of those that hold it back,
   * the one that opens last, since nothing starts before it; null when none does.
   */
  #eventLimit(own: Records, routine: RoutineRecord, now: number): { limit: RoutineEventLimit; opensAt: string } | null {
    const held: { limit: RoutineEventLimit; opens: number }[] = [];
    if (this.runsToday(own) >= DAILY_LIMIT) held.push({ limit: 'daily_limit', opens: this.#nextDay(own, now) });
    if (this.#askedToday(own) >= EVENT_DAILY_SHARE) held.push({ limit: 'daily_event_limit', opens: this.#nextDay(own, now) });
    if (this.#askedToday(own, routine.id) >= routine.maxEventRuns) held.push({ limit: 'max_event_runs', opens: this.#nextDay(own, now) });
    const last = own.all(ASKED_RUN).findLast((asked) => asked.routine === routine.id);
    const opens = last ? Date.parse(last.endedAt ?? last.at) + EVENT_GAP_MINUTES * 60_000 : 0;
    if (now < opens) held.push({ limit: 'event_gap', opens });
    if (held.length === 0) return null;
    // The latest; at a tie the first named, in the order above.
    const latest = held.reduce((a, b) => (b.opens > a.opens ? b : a));
    return { limit: latest.limit, opensAt: this.#iso(latest.opens) };
  }

  /**
   * Starts, or skips, every routine that is due, and those that wait for their turn. A routine that
   * comes due waits for its turn (`waitingSince`, the time the hub found it due) while another
   * routine's run is going or waiting, at most ROUTINE_WAIT_MINUTES, and is skipped as busy only
   * then; for every other reason it is skipped at once. Its next time is counted on as always the
   * moment it comes due, so waiting moves nothing of its schedule; one that comes due again while
   * it still waits waits on once, for one run. The waiting is kept with the routine, so a restart of
   * the hub changes nothing of it.
   */
  async tick(): Promise<void> {
    const now = this.#now();
    const due = await this.#options.records.due(ROUTINE, now);
    for (const account of new Set(due.map((routine) => routine.account))) {
      try {
        const own = await this.#options.records.of(account);
        const came = this.#comeDue(own, now);
        if (this.#serve(own, now) || came) this.#options.publish(account);
      } catch (error) {
        this.#options.log?.(`routines of @${account}: ${(error as Error).message}`);
      }
    }
  }

  /** The user's routines whose time has come begin to wait for their turn. Returns whether there was one. */
  #comeDue(own: Records, now: number): boolean {
    const at = this.#iso(now);
    // Only routines the user allowed; a proposal waits, and keeps no turn.
    const due = own.all(ROUTINE).filter((routine) => routine.enabled && routine.approved && routine.nextRun !== null && routine.nextRun <= at);
    for (const routine of due) {
      own.put(ROUTINE, { ...routine, nextRun: this.#next(routine.schedule, this.timezone(own.account), now, Date.parse(routine.nextRun!)), waitingSince: routine.waitingSince ?? at });
    }
    return due.length > 0;
  }

  /**
   * The user's routines that wait for their turn, in the order they came due. One whose 30 minutes are over
   * is skipped as busy, whatever is in its way now; one whose own run is going is skipped as busy at
   * once (it waits for other routines' runs only). Otherwise one whose turn has come
   * starts; one that is still behind another routine's run waits on; one that cannot start for another
   * reason (the workspace, the day's limit, the agent) is skipped at once with that reason. Returns
   * whether anything changed.
   */
  #serve(own: Records, now: number): boolean {
    const waiting = own.all(ROUTINE).filter((routine) => routine.waitingSince !== null);
    waiting.sort((a, b) => a.waitingSince!.localeCompare(b.waitingSince!));
    let changed = false;
    for (const routine of waiting) {
      const skip = (reason: RoutineSkip, sentence = SKIP_MESSAGES[reason]()) => {
        own.put(ROUTINE, { ...routine, waitingSince: null, lastRun: withMessage({ at: this.#iso(now), ok: false, run: null, skipped: reason }, sentence) });
        changed = true;
      };
      // Its 30 minutes are over: skipped, whatever is or is not in its way, also after a restart of
      // the hub that lasted longer. And it waits for other routines' runs only: one of its own that is
      // going is skipped at once, so that a routine whose runs take longer than its interval does not
      // run back to back.
      if (now >= Date.parse(routine.waitingSince!) + ROUTINE_WAIT_MINUTES * 60_000 || this.#options.chat.routineActive(own.account, routine.id)) {
        skip('busy');
        continue;
      }
      const check = this.#check(own);
      if (check.ok) {
        void this.#start(own, routine, check.agent, 'schedule');
        changed = true;
      } else if (check.reason !== 'busy') {
        skip(check.reason === 'not_signed_in' || check.reason === 'no_active_agent' ? 'no_agent' : check.reason, check.skipped);
      }
    }
    return changed;
  }

  /**
   * A run ended: the routine it belongs to records how, and a routine that waits for its turn gets it
   * now. A run its widget asked for keeps its end (the 10 minutes between asked-for runs count from
   * it); one that never started (its routine was switched off, lost its widget or its widget's leave
   * while it waited) gives back its key and its count, and is not among the last runs.
   */
  runEnded(own: Records, run: EndedRun): void {
    if (!run.routine) return;
    this.#endAsked(own, run);
    const routine = own.get(ROUTINE, run.routine.id);
    if (routine) this.#recordEnd(own, routine, run);
    // Also when its routine was deleted meanwhile: the run that was in another's way has ended.
    if (this.#serve(own, this.#now())) this.#options.publish(own.account);
  }

  /** For a run its widget asked for: its end, or, when it never started, its key and its count given back. */
  #endAsked(own: Records, { id, startedAt }: EndedRun): void {
    const asked = own.get(ASKED_RUN, id);
    if (!asked) return;
    if (startedAt !== null) {
      own.put(ASKED_RUN, { ...asked, endedAt: this.#iso() });
      return;
    }
    own.delete(ASKED_RUN, id);
    const last = own.get(ROUTINE_DAY, '');
    if (last?.day === asked.day) own.put(ROUTINE_DAY, { ...last, runs: Math.max(last.runs - 1, 0) });
    const routine = own.get(ROUTINE, asked.routine);
    if (routine) own.put(ROUTINE, { ...routine, recentRuns: routine.recentRuns.filter((entry) => entry.run !== id) });
  }

  /** The end of a routine's run, among its last runs, also when a later one has started since, and as its last run. */
  #recordEnd(own: Records, routine: RoutineRecord, run: EndedRun): void {
    const ok = run.status === 'done';
    const recentRuns = routine.recentRuns.map((entry) => (entry.run === run.id ? { ...entry, ok } : entry));
    let { lastRun } = routine;
    if (lastRun?.run === run.id) {
      lastRun = { at: lastRun.at, ok, run: run.id };
      if (!ok) {
        const why = run.error?.message ? reported(run.error.message, run.error.messageSaid) : say(run.status === 'cancelled' ? 'chat.stopped' : 'chat.run_failed');
        lastRun = withMessage(lastRun, why);
      }
      // What it was given of the internet, for the panel, once the
      // workspace said.
      if (run.internet?.given) lastRun.internet = run.internet;
    }
    own.put(ROUTINE, { ...routine, recentRuns, lastRun });
    this.#options.publish(own.account);
  }
}
