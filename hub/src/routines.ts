// Routines: prompts that the assistant runs on a schedule, kept in hub.sqlite
// per user. The hub does the scheduling: every tick it starts the routines that are due, as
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
// `maxEventRuns` a day and 10 minutes apart, within the account's daily limit; `routine_events`
// keeps what that needs, so that it holds across restarts. Every run it starts is kept among the
// routine's last five with what asked for it (`recent_runs`), for the routines panel.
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
// Every method takes the user first, and the caller has it from the session or a token; a routine
// id from a request only narrows a lookup that is already keyed by that user. The clock is an
// option, so tests move time instead of waiting.

import { reported, say, type Sentence } from './said.ts';
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AccountStore } from './accounts.ts';
import type { AgentAccessStore } from './agent-access.ts';
import type { AgentStore } from './agents.ts';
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

interface RoutineRow {
  id: string;
  user_id: string;
  title: string;
  prompt: string;
  schedule: string;
  enabled: number;
  quiet: number;
  next_run: string | null;
  last_run: string | null;
  created_at: string;
  widget: string | null;
  writes: string;
  wants_writes: string;
  orphaned: number;
  approved: number;
  proposed_run: string | null;
  allowed: string | null;
  internet: string | null;
  on_event: number;
  wants_on_event: number;
  max_event_runs: number;
  recent_runs: string;
  waiting_since: string | null;
  tell: string;
  wants_tell: string;
  arranges: number;
  tidies: number;
}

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

/** A routine's list of channels as stored: known names, each once, in CHANNEL_NAMES' order. */
export function channelsOf(raw: string | readonly string[] | null | undefined): ChannelName[] {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  return Array.isArray(list) ? CHANNEL_NAMES.filter((name) => list.includes(name)) : [];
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

/** The run that a widget asked for, as #start keeps it. */
interface Asked {
  by: 'refresh' | 'job';
  widget: string;
  key: string | null;
  note: string | null;
}

/** A routine's last runs as stored (`recent_runs`), each checked when it is read; a damaged list is empty. */
function recentOf(raw: string | null): RoutineRunEntry[] {
  try {
    const value = JSON.parse(raw ?? '[]') as unknown;
    if (!Array.isArray(value)) return [];
    const out: RoutineRunEntry[] = [];
    for (const item of value as Partial<RoutineRunEntry>[]) {
      if (!item || typeof item.at !== 'string' || typeof item.run !== 'string' || !ROUTINE_ASKERS.includes(item.by as RoutineAsker)) continue;
      out.push({ at: item.at, run: item.run, by: item.by as RoutineAsker, ok: typeof item.ok === 'boolean' ? item.ok : null, note: typeof item.note === 'string' ? item.note : null });
    }
    return out.slice(0, RECENT_RUNS_KEPT);
  } catch {
    return [];
  }
}

const ROUTINE_ASKERS: readonly RoutineAsker[] = ['schedule', 'user', 'refresh', 'job'];

/** What the user allowed of a routine, kept while a change by a token waits. */
function allowedOf(raw: string | null): RoutineAllowed | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<RoutineAllowed> | null;
    if (!value || typeof value.title !== 'string' || typeof value.prompt !== 'string') return null;
    return {
      title: value.title,
      prompt: value.prompt,
      schedule: parseSchedule(JSON.stringify(value.schedule ?? null)) ?? null,
      quiet: value.quiet === true,
      widget: typeof value.widget === 'string' ? value.widget : null,
      // Null: no level of its own, so the user's level for routines.
      internet: isInternetLevel(value.internet) ? value.internet : null,
    };
  } catch {
    return null;
  }
}

/** The fields of a routine that the user allows, as stored in `allowed`. */
function allowedJson(routine: { title: string; prompt: string; schedule: RoutineSchedule; quiet: boolean; widget: string | null; internet: InternetLevel | null }): string {
  return JSON.stringify({ title: routine.title, prompt: routine.prompt, schedule: routine.schedule, quiet: routine.quiet, widget: routine.widget, internet: routine.internet });
}

function names(raw: string | null): string[] {
  try {
    const value = JSON.parse(raw ?? '[]') as unknown;
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

const unique = (list: readonly string[]) => [...new Set(list)];

/** Why a routine cannot start now. */
type StartProblem = 'offline' | 'busy' | 'limit' | 'no_active_agent' | 'not_signed_in' | 'unavailable' | 'took_over';

type RunNowResult = { ok: true; run: ChatRun } | { ok: false; reason: 'not_found' | 'not_approved' | StartProblem; message?: string };

interface RoutineHubOptions {
  db: DatabaseSync;
  accounts: AccountStore;
  agents: AgentStore;
  /** Paused, or its time is up. */
  access?: AgentAccessStore;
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

function parseSchedule(raw: string): RoutineSchedule | null {
  try {
    const value = JSON.parse(raw) as RoutineSchedule;
    if (value.kind === 'every' && Number.isInteger(value.minutes)) return value;
    if (value.kind === 'monthly') {
      const { day, time } = value;
      return Number.isInteger(day) && day >= 1 && day <= ROUTINE_DAY_MAX && typeof time === 'string' && TIME_PATTERN.test(time) ? { kind: 'monthly', day, time } : null;
    }
    if (value.kind === 'daily' && Array.isArray(value.times)) {
      const times = value.times.filter((time) => typeof time === 'string' && TIME_PATTERN.test(time));
      if (times.length === 0) return null;
      const days = Array.isArray(value.days) ? value.days.filter((d): d is Weekday => (WEEKDAYS as readonly string[]).includes(d)) : undefined;
      return days ? { kind: 'daily', times, days } : { kind: 'daily', times };
    }
  } catch {
    // Damaged row; it shows as disabled until it is changed.
  }
  return null;
}

function parseLastRun(raw: string | null): RoutineLastRun | null {
  if (!raw) return null;
  try {
    const last = JSON.parse(raw) as RoutineLastRun;
    // Its code is checked again when it is read.
    if (last.messageSaid !== undefined) {
      const said = saidOf(last.messageSaid);
      if (said) last.messageSaid = said;
      else delete last.messageSaid;
    }
    return last;
  } catch {
    return null;
  }
}

export class RoutineHub {
  readonly #db: DatabaseSync;
  readonly #options: RoutineHubOptions;
  readonly #now: () => number;
  readonly #rounds: Repeated;
  /** Users whose waiting routines are being served now: a start ends no run, but it is not served twice at once. */
  readonly #serving = new Set<string>();
  /** While a run starts, the ends that come at once (`#start`); null otherwise. */
  #endedAtOnce: EndedRun[] | null = null;

  constructor(options: RoutineHubOptions) {
    this.#db = options.db;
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

  // --- reading -----------------------------------------------------------------------------

  #rows(user: string): RoutineRow[] {
    // In the order they were made.
    return this.#db.prepare('SELECT * FROM routines WHERE user_id = ? ORDER BY rowid').all(user) as unknown as RoutineRow[];
  }

  #row(user: string, id: string): RoutineRow | null {
    if (!ROUTINE_ID_PATTERN.test(id)) return null;
    return (this.#db.prepare('SELECT * FROM routines WHERE id = ? AND user_id = ?').get(id, user) as RoutineRow | undefined) ?? null;
  }

  #toRoutine(row: RoutineRow): Routine {
    const schedule = parseSchedule(row.schedule) ?? { kind: 'daily', times: ['07:00'] };
    return {
      id: row.id,
      title: row.title,
      prompt: row.prompt,
      schedule,
      enabled: row.enabled === 1,
      quiet: row.quiet === 1,
      // A proposal has no next run: it waits for the user.
      nextRun: row.enabled === 1 && row.approved === 1 ? row.next_run : null,
      lastRun: parseLastRun(row.last_run),
      widget: row.widget,
      writes: names(row.writes),
      wantsWrites: names(row.wants_writes),
      orphaned: row.orphaned === 1,
      approved: row.approved === 1,
      proposedRun: row.proposed_run,
      // While a change waits: what the user allowed before it, so that the page shows what changed.
      lastAllowed: row.approved === 1 ? null : allowedOf(row.allowed),
      internet: isInternetLevel(row.internet) ? row.internet : null,
      // Only a routine of a widget is ever started by one.
      onEvent: row.on_event === 1 && row.widget !== null,
      wantsOnEvent: row.wants_on_event === 1 && row.on_event !== 1 && row.widget !== null,
      maxEventRuns: Number.isInteger(row.max_event_runs) && row.max_event_runs >= 1 ? row.max_event_runs : EVENT_RUNS_DEFAULT,
      eventRunsToday: this.#eventRunsToday(row.user_id, row.id),
      recentRuns: recentOf(row.recent_runs),
      waitingSince: row.enabled === 1 && row.approved === 1 ? row.waiting_since : null,
      tell: channelsOf(row.tell),
      wantsTell: channelsOf(row.wants_tell).filter((name) => !channelsOf(row.tell).includes(name)),
      arranges: row.arranges === 1,
      tidies: row.tidies === 1,
    };
  }

  /** The runs a routine's widget asked for on the user's day. */
  #eventRunsToday(user: string, id: string): number {
    const today = localDate(this.#now(), this.timezone(user));
    return (this.#db.prepare('SELECT COUNT(*) AS n FROM routine_events WHERE user_id = ? AND routine_id = ? AND day = ?').get(user, id, today) as { n: number }).n;
  }

  /** The routines a run proposed or changed that still wait for the user. */
  proposedBy(user: string, run: string): Routine[] {
    return (this.#db.prepare('SELECT * FROM routines WHERE user_id = ? AND proposed_run = ? AND approved = 0 ORDER BY rowid').all(user, run) as unknown as RoutineRow[]).map(
      (row) => this.#toRoutine(row),
    );
  }

  /** The routine that keeps a widget current, if any. */
  forWidget(user: string, widget: string): Routine | null {
    const row = this.#db.prepare('SELECT * FROM routines WHERE user_id = ? AND widget = ?').get(user, widget) as RoutineRow | undefined;
    return row ? this.#toRoutine(row) : null;
  }

  /** Every widget of the user with a routine of its own. */
  byWidget(user: string): Map<string, Routine> {
    const out = new Map<string, Routine>();
    for (const row of this.#rows(user)) if (row.widget) out.set(row.widget, this.#toRoutine(row));
    return out;
  }

  /**
   * The draft no longer has these routines' widgets: each is switched off and marked orphaned, and
   * stays until the user deletes it. Its widget's leave to start it goes with
   * the widget, and so does a question for it: a new widget under the old name
   * is other code, which starts nothing until the user lets it. Returns whether anything changed.
   */
  orphan(user: string, widgetsInDraft: ReadonlySet<string>): boolean {
    let changed = false;
    for (const row of this.#rows(user)) {
      if (!row.widget || widgetsInDraft.has(row.widget) || row.orphaned === 1) continue;
      this.#db
        .prepare('UPDATE routines SET enabled = 0, next_run = NULL, orphaned = 1, on_event = 0, wants_on_event = 0, waiting_since = NULL WHERE id = ? AND user_id = ?')
        .run(row.id, user);
      this.#options.log?.(`routine ${row.id} of @${user}: its widget ${row.widget} left the draft; switched off`);
      if (row.arranges === 1) this.#options.arrangeEnded?.(user);
      changed = true;
    }
    if (changed) this.#options.publish(user);
    return changed;
  }

  /** `GET /api/routines` */
  list(user: string): RoutinesResponse {
    const timezone = this.timezone(user);
    return {
      routines: this.#rows(user).map((row) => this.#toRoutine(row)),
      runsToday: this.runsToday(user),
      dailyLimit: DAILY_LIMIT,
      timezone,
    };
  }

  get(user: string, id: string): Routine | null {
    const row = this.#row(user, id);
    return row ? this.#toRoutine(row) : null;
  }

  /** Routine runs the user started today, in their time zone. */
  runsToday(user: string): number {
    const row = this.#db.prepare('SELECT day, runs FROM routine_days WHERE user_id = ?').get(user) as { day: string; runs: number } | undefined;
    return row && row.day === localDate(this.#now(), this.timezone(user)) ? row.runs : 0;
  }

  // --- writing -----------------------------------------------------------------------------

  /**
   * When a routine runs next, after `after`: a daily one at the earliest of its times still to come.
   * An `every` schedule keeps its rhythm from `from`.
   */
  #next(schedule: RoutineSchedule, timezone: string, after: number, from = after): number {
    if (schedule.kind === 'daily') return Math.min(...schedule.times.map((time) => nextDaily(after, time, schedule.days, timezone)));
    if (schedule.kind === 'monthly') return nextMonthly(after, schedule.day, schedule.time, timezone);
    const step = schedule.minutes * 60_000;
    let next = from + step;
    if (next <= after) next += Math.ceil((after - next + 1) / step) * step;
    return next;
  }

  /** Creates a routine; null when the user has 20 already. */
  create(user: string, fields: RoutineFields): Routine | null {
    const count = (this.#db.prepare('SELECT COUNT(*) AS n FROM routines WHERE user_id = ?').get(user) as { n: number }).n;
    if (count >= ROUTINES_MAX) return null;
    const id = `r_${randomBytes(9).toString('base64url')}`;
    const schedule = normalizeSchedule(fields.schedule);
    const now = this.#now();
    const next = fields.enabled ? this.#iso(this.#next(schedule, this.timezone(user), now)) : null;
    // Only a routine of a widget is started by one; a question it holds is no answer.
    const onEvent = fields.onEvent === true && fields.widget !== null;
    const wantsOnEvent = fields.wantsOnEvent === true && !onEvent && fields.widget !== null;
    this.#db
      .prepare(
        `INSERT INTO routines (id, user_id, title, prompt, schedule, enabled, quiet, next_run, last_run, created_at, widget, writes, wants_writes, orphaned,
           approved, proposed_run, allowed, internet, on_event, wants_on_event, max_event_runs, tell, wants_tell, arranges, tidies)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        user,
        fields.title,
        fields.prompt,
        JSON.stringify(schedule),
        fields.enabled ? 1 : 0,
        fields.quiet ? 1 : 0,
        next,
        this.#iso(now),
        fields.widget,
        JSON.stringify(unique(fields.writes)),
        JSON.stringify(unique(fields.wantsWrites).filter((name) => !fields.writes.includes(name))),
        fields.approved ? 1 : 0,
        fields.approved ? null : fields.proposedRun,
        fields.approved ? allowedJson({ ...fields, schedule }) : null,
        fields.internet,
        onEvent ? 1 : 0,
        wantsOnEvent ? 1 : 0,
        fields.maxEventRuns ?? EVENT_RUNS_DEFAULT,
        JSON.stringify(channelsOf(fields.tell)),
        JSON.stringify(channelsOf(fields.wantsTell).filter((name) => !channelsOf(fields.tell).includes(name))),
        fields.arranges === true ? 1 : 0,
        fields.tidies === true && fields.widget === null ? 1 : 0,
      );
    if (fields.arranges === true) this.#onlyArranging(user, id);
    if (fields.tidies === true && fields.widget === null) this.#onlyTidying(user, id);
    this.#options.publish(user);
    return this.get(user, id);
  }

  /** `id` is the one routine of the user that arranges the board: the mark goes from every other, and with it the day's order of one that had it. */
  #onlyArranging(user: string, id: string): void {
    if (this.#db.prepare('UPDATE routines SET arranges = 0 WHERE user_id = ? AND id != ? AND arranges = 1').run(user, id).changes > 0) this.#options.arrangeEnded?.(user);
  }

  /** `id` is the one routine of the user that goes through the notes: the mark goes from every other. */
  #onlyTidying(user: string, id: string): void {
    this.#db.prepare('UPDATE routines SET tidies = 0 WHERE user_id = ? AND id != ? AND tidies = 1').run(user, id);
  }

  /**
   * Changes a routine; null when the user has no such routine. A new schedule, switching it on, or
   * allowing it counts the next run from now.
   */
  update(user: string, id: string, patch: Partial<RoutineFields>): Routine | null {
    const row = this.#row(user, id);
    if (!row) return null;
    const current = this.#toRoutine(row);
    const schedule = patch.schedule ? normalizeSchedule(patch.schedule) : current.schedule;
    const enabled = patch.enabled ?? current.enabled;
    const approved = patch.approved ?? current.approved;
    const rescheduled = patch.schedule !== undefined || (enabled && !current.enabled) || (approved && !current.approved) || row.next_run === null;
    let next = row.next_run;
    if (!enabled) next = null;
    else if (rescheduled) next = this.#iso(this.#next(schedule, this.timezone(user), this.#now()));
    const writes = unique(patch.writes ?? current.writes);
    // A name the user lets it write is no longer a question.
    const wantsWrites = unique(patch.wantsWrites ?? current.wantsWrites).filter((name) => !writes.includes(name));
    const widget = patch.widget === undefined ? current.widget : patch.widget;
    // A routine that got a widget again, or was switched on by its user, is no longer orphaned.
    const orphaned = current.orphaned && patch.widget === undefined && !(patch.enabled === true);
    const title = patch.title ?? current.title;
    const prompt = patch.prompt ?? current.prompt;
    const quiet = patch.quiet ?? current.quiet;
    const internet = patch.internet === undefined ? current.internet : patch.internet;
    // What is allowed now is what the user allowed last; a change that waits keeps the earlier one.
    const allowed = approved ? allowedJson({ title, prompt, schedule, quiet, widget, internet }) : row.allowed;
    // A routine without a widget is started by none, and asks for nothing of it;
    // switching it on answers the question.
    const onEvent = widget !== null && (patch.onEvent ?? current.onEvent);
    const wantsOnEvent = widget !== null && !onEvent && (patch.wantsOnEvent ?? current.wantsOnEvent);
    const maxEventRuns = patch.maxEventRuns ?? current.maxEventRuns;
    // A routine that is switched off, or waits for the user again, no longer waits for its turn.
    const waiting = enabled && approved ? row.waiting_since : null;
    // A channel it tells on is no longer a question.
    const tell = channelsOf(patch.tell ?? current.tell);
    const wantsTell = channelsOf(patch.wantsTell ?? current.wantsTell).filter((name) => !tell.includes(name));
    const arranges = patch.arranges ?? current.arranges;
    const tidies = (patch.tidies ?? current.tidies) && widget === null;
    this.#db
      .prepare(
        `UPDATE routines SET title = ?, prompt = ?, schedule = ?, enabled = ?, quiet = ?, next_run = ?, widget = ?, writes = ?,
           wants_writes = ?, orphaned = ?, approved = ?, proposed_run = ?, allowed = ?, internet = ?, on_event = ?, wants_on_event = ?,
           max_event_runs = ?, waiting_since = ?, tell = ?, wants_tell = ?, arranges = ?, tidies = ? WHERE id = ? AND user_id = ?`,
      )
      .run(
        title,
        prompt,
        JSON.stringify(schedule),
        enabled ? 1 : 0,
        quiet ? 1 : 0,
        next,
        widget,
        JSON.stringify(writes),
        JSON.stringify(wantsWrites),
        orphaned ? 1 : 0,
        approved ? 1 : 0,
        patch.proposedRun === undefined ? row.proposed_run : patch.proposedRun,
        allowed,
        internet,
        onEvent ? 1 : 0,
        wantsOnEvent ? 1 : 0,
        maxEventRuns,
        waiting,
        JSON.stringify(tell),
        JSON.stringify(wantsTell),
        arranges ? 1 : 0,
        tidies ? 1 : 0,
        id,
        user,
      );
    if (arranges && !current.arranges) this.#onlyArranging(user, id);
    if (tidies && !current.tidies) this.#onlyTidying(user, id);
    // It no longer arranges the board, or no longer runs: today's order it sent goes.
    if (current.arranges && !(arranges && enabled)) this.#options.arrangeEnded?.(user);
    this.#options.publish(user);
    return this.get(user, id);
  }

  delete(user: string, id: string): boolean {
    if (!ROUTINE_ID_PATTERN.test(id)) return false;
    const arranged = (this.#db.prepare('SELECT arranges FROM routines WHERE id = ? AND user_id = ?').get(id, user) as { arranges: number } | undefined)?.arranges === 1;
    const deleted = this.#db.prepare('DELETE FROM routines WHERE id = ? AND user_id = ?').run(id, user).changes > 0;
    if (deleted && arranged) this.#options.arrangeEnded?.(user);
    if (deleted) this.#options.publish(user);
    return deleted;
  }

  /** The user's time zone changed: daily and monthly routines run at their time in the new one. */
  timezoneChanged(user: string): void {
    const timezone = this.timezone(user);
    const now = this.#now();
    for (const row of this.#rows(user)) {
      const schedule = parseSchedule(row.schedule);
      if (row.enabled !== 1 || !schedule || schedule.kind === 'every') continue;
      this.#db.prepare('UPDATE routines SET next_run = ? WHERE id = ? AND user_id = ?').run(this.#iso(this.#next(schedule, timezone, now)), row.id, user);
    }
    this.#options.publish(user);
  }

  #setLastRun(user: string, id: string, lastRun: RoutineLastRun): void {
    this.#db.prepare('UPDATE routines SET last_run = ? WHERE id = ? AND user_id = ?').run(JSON.stringify(lastRun), id, user);
  }

  /** Why the user's routine cannot start now, or the agent that runs it. */
  #check(user: string): { ok: true; agent: AgentName } | { ok: false; reason: StartProblem; message?: string; skipped?: Sentence } {
    const woken = this.#options.sleeping?.(user) ?? false;
    if (!this.#options.triggers.isOnline(user) && !woken) return { ok: false, reason: 'offline' };
    if (this.#options.chat.routineActive(user)) return { ok: false, reason: 'busy' };
    if (this.runsToday(user) >= DAILY_LIMIT) return { ok: false, reason: 'limit' };
    const ready = this.#options.agents.ready(user);
    // Paused or out of time says why, also once the runner has signed it out for that.
    const unavailable = ready.agent ? this.#options.access?.unavailable(user, ready.agent) : null;
    if (unavailable && (ready.ok || ready.reason === 'not_signed_in')) return { ok: false, reason: 'unavailable', message: unavailable.message.text, skipped: unavailable.skipped };
    if (!ready.ok) return { ok: false, reason: ready.reason };
    if (this.#options.agents.chosenBy(user) === 'takeover') {
      const message = tookOverText(ready.agent);
      return { ok: false, reason: 'took_over', message: message.text, skipped: message };
    }
    return { ok: true, agent: ready.agent };
  }

  /**
   * Starts the routine's run and counts it for today; keeps it among its last runs with what asked
   * for it, and a run its widget asked for also in `routine_events`.
   */
  #start(user: string, row: RoutineRow, agent: AgentName, by: RoutineAsker, asked: Asked | null = null): ChatRun {
    const now = this.#now();
    const at = this.#iso(now);
    const today = localDate(now, this.timezone(user));
    this.#db
      .prepare(
        `INSERT INTO routine_days (user_id, day, runs) VALUES (?, ?, 1)
         ON CONFLICT (user_id) DO UPDATE SET runs = CASE WHEN day = excluded.day THEN runs + 1 ELSE 1 END, day = excluded.day`,
      )
      .run(user, today);
    // A run that cannot start ends at once, before its start is written down here: its end comes after that.
    const ended: EndedRun[] = [];
    this.#endedAtOnce = ended;
    let run: ChatRun;
    try {
      run = this.#options.chat.startRoutine(
        user,
        { id: row.id, title: row.title, prompt: row.prompt, quiet: row.quiet === 1, widget: row.widget, arranges: row.arranges === 1, tidies: row.tidies === 1, ...(asked ? { asked: { by: asked.by, widget: asked.widget, at, note: asked.note } } : {}) },
        agent,
      );
    } finally {
      this.#endedAtOnce = null;
    }
    this.#setLastRun(user, row.id, { at, ok: null, run: run.id });
    const recent: RoutineRunEntry[] = [{ at, run: run.id, by, ok: null, note: asked?.note ?? null }, ...recentOf(row.recent_runs)].slice(0, RECENT_RUNS_KEPT);
    // A start of any kind (its schedule, the person's run now, its widget's) is its turn: it
    // no longer waits, and its own run's end does not start it again.
    this.#db.prepare('UPDATE routines SET recent_runs = ?, waiting_since = NULL WHERE id = ? AND user_id = ?').run(JSON.stringify(recent), row.id, user);
    if (asked) {
      this.#db
        .prepare('INSERT INTO routine_events (user_id, routine_id, at, day, asked_by, event_key, run_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(user, row.id, at, today, asked.by, asked.key, run.id);
    }
    for (const one of ended) this.runEnded(user, one);
    return run;
  }

  /**
   * `POST /api/routines/:id/run`: runs it now, whether it is enabled or not. Its schedule stays. A
   * routine the user has not allowed never runs.
   */
  runNow(user: string, id: string): RunNowResult {
    const row = this.#row(user, id);
    if (!row) return { ok: false, reason: 'not_found' };
    if (row.approved !== 1) return { ok: false, reason: 'not_approved' };
    const check = this.#check(user);
    if (!check.ok) return check;
    const run = this.#start(user, row, check.agent, 'user');
    this.#options.publish(user);
    return { ok: true, run };
  }

  /**
   * A refresh script or a job of `ask.widget` asks for a run of that widget's
   * routine. The runner placed the asker (it names the widget whose script or job is running, never
   * one the script names), so this only decides whether the routine runs.
   *
   * Whether its widget may start it at all is decided from the routine's row alone, with no
   * other look at the database, and every case in which it may not (no routine, not allowed, waiting
   * for the user, off, without its widget) is the one answer `not_allowed`, so that a script learns
   * nothing of the routines it may not start, nor of the person's choices. Then a key it has seen in
   * 30 days starts nothing; it is busy while a routine run of the user is going or waits, or a
   * routine waits for its turn (what a script asks for goes behind what the person scheduled), with
   * a time to ask again; then the limits of asked-for runs, and the checks of every
   * routine run, which answer `not_now` without saying what is wrong. Nothing is queued. Every step
   * is synchronous, so that two requests at once cannot both pass a limit.
   */
  askedByWidget(user: string, ask: EventAsk): EventResult {
    const row = this.#db.prepare('SELECT * FROM routines WHERE user_id = ? AND widget = ?').get(user, ask.widget) as RoutineRow | undefined;
    if (!row || row.approved !== 1 || row.orphaned === 1 || row.enabled !== 1 || row.on_event !== 1) return { ok: false, reason: 'not_allowed' };
    const now = this.#now();
    // A key is kept as long as it counts, and no longer.
    this.#db.prepare('DELETE FROM routine_events WHERE user_id = ? AND at < ?').run(user, this.#iso(now - EVENT_KEY_DAYS * DAY_MS));
    if (ask.key !== null) {
      const seen = this.#db.prepare('SELECT at, run_id FROM routine_events WHERE user_id = ? AND routine_id = ? AND event_key = ?').get(user, row.id, ask.key) as
        | { at: string; run_id: string }
        | undefined;
      if (seen) return { ok: false, reason: 'done', at: seen.at, run: seen.run_id };
    }
    if (this.#options.chat.routineActive(user) || this.#waitingFor(user)) return { ok: false, reason: 'busy', opensAt: this.#iso(now + BUSY_RETRY_MS) };
    const routine = this.#toRoutine(row);
    const limit = this.#eventLimit(user, row, routine, now);
    if (limit) return { ok: false, reason: 'limit', ...limit };
    const check = this.#check(user);
    if (!check.ok) {
      if (check.reason === 'busy') return { ok: false, reason: 'busy', opensAt: this.#iso(now + BUSY_RETRY_MS) };
      if (check.reason === 'limit') return { ok: false, reason: 'limit', limit: 'daily_limit', opensAt: this.#iso(this.#nextDay(user, now)) };
      return { ok: false, reason: 'not_now', opensAt: this.#iso(now + NOT_NOW_RETRY_MS) };
    }
    const run = this.#start(user, row, check.agent, ask.by, { by: ask.by, widget: ask.widget, key: ask.key, note: ask.note });
    this.#options.publish(user);
    return { ok: true, run, routine: this.get(user, row.id) ?? routine };
  }

  /** Whether a run of this routine is going or waits in the chat's queue. */
  #ownRunGoing(user: string, id: string): boolean {
    return Boolean(this.#db.prepare("SELECT 1 FROM chat_runs WHERE user_id = ? AND routine_id = ? AND origin = 'routine' AND status IN ('queued', 'running')").get(user, id));
  }

  /** Whether a routine of the user waits for its turn. */
  #waitingFor(user: string): boolean {
    return Boolean(this.#db.prepare('SELECT 1 FROM routines WHERE user_id = ? AND waiting_since IS NOT NULL AND enabled = 1 AND approved = 1').get(user));
  }

  /**
   * Whether a routine's run that waited in the chat's queue may start now: its routine is
   * still allowed, and a run that its widget asked for also only while the routine is
   * on, still has its widget and still may be started by it.
   */
  mayStart(user: string, routineId: string, run: string): boolean {
    const row = this.#row(user, routineId);
    if (!row || row.approved !== 1) return false;
    const asked = this.#db.prepare('SELECT 1 FROM routine_events WHERE user_id = ? AND routine_id = ? AND run_id = ?').get(user, routineId, run);
    return !asked || (row.enabled === 1 && row.orphaned !== 1 && row.widget !== null && row.on_event === 1);
  }

  /** The next midnight in the user's time zone: when a day's limit opens again. */
  #nextDay(user: string, now: number): number {
    return nextDaily(now, '00:00', undefined, this.timezone(user));
  }

  /**
   * The limits for a run its widget asks for now: the account's daily limit of routine runs, the
   * half of it that runs asked for may take, the routine's own `maxEventRuns` a day, and the 10
   * minutes since the end of its last asked-for run (since its start while it
   * has not ended, which a run in the way answers as busy before this). Of those that hold it back,
   * the one that opens last, since nothing starts before it; null when none does.
   */
  #eventLimit(user: string, row: RoutineRow, routine: Routine, now: number): { limit: RoutineEventLimit; opensAt: string } | null {
    const held: { limit: RoutineEventLimit; opens: number }[] = [];
    const today = localDate(now, this.timezone(user));
    if (this.runsToday(user) >= DAILY_LIMIT) held.push({ limit: 'daily_limit', opens: this.#nextDay(user, now) });
    const asked = (this.#db.prepare('SELECT COUNT(*) AS n FROM routine_events WHERE user_id = ? AND day = ?').get(user, today) as { n: number }).n;
    if (asked >= EVENT_DAILY_SHARE) held.push({ limit: 'daily_event_limit', opens: this.#nextDay(user, now) });
    if (routine.eventRunsToday >= routine.maxEventRuns) held.push({ limit: 'max_event_runs', opens: this.#nextDay(user, now) });
    const last = this.#db.prepare('SELECT at, ended_at FROM routine_events WHERE user_id = ? AND routine_id = ? ORDER BY at DESC LIMIT 1').get(user, row.id) as
      | { at: string; ended_at: string | null }
      | undefined;
    const lastAt = last ? Date.parse(last.ended_at ?? last.at) : NaN;
    if (Number.isFinite(lastAt) && now < lastAt + EVENT_GAP_MINUTES * 60_000) held.push({ limit: 'event_gap', opens: lastAt + EVENT_GAP_MINUTES * 60_000 });
    if (held.length === 0) return null;
    // The latest; at a tie the first named, in the order above.
    const latest = held.reduce((a, b) => (b.opens > a.opens ? b : a));
    return { limit: latest.limit, opensAt: this.#iso(latest.opens) };
  }

  /**
   * Starts, or skips, every routine that is due, and those that wait for their turn. A routine that
   * comes due waits for its turn (`waiting_since`, the time the hub found it due) while another
   * routine's run is going or waiting, at most ROUTINE_WAIT_MINUTES, and is skipped as busy only
   * then; for every other reason it is skipped at once. Its next time is counted on as always the
   * moment it comes due, so waiting moves nothing of its schedule; one that comes due again while
   * it still waits waits on once, for one run. The waiting is kept in the database, so a restart of
   * the hub changes nothing of it.
   */
  tick(): void {
    const now = this.#now();
    const due = this.#db
      // Only routines the user allowed; a proposal waits, and keeps no turn.
      .prepare('SELECT * FROM routines WHERE enabled = 1 AND approved = 1 AND next_run IS NOT NULL AND next_run <= ? ORDER BY next_run, rowid')
      .all(this.#iso(now)) as unknown as RoutineRow[];
    const changed = new Set<string>();
    for (const row of due) {
      const user = row.user_id;
      try {
        const schedule = parseSchedule(row.schedule);
        const wasDue = Date.parse(row.next_run ?? '');
        // The next run first, so that nothing below can make the routine fire again and again.
        const next = schedule ? this.#iso(this.#next(schedule, this.timezone(user), now, wasDue)) : null;
        this.#db.prepare('UPDATE routines SET next_run = ?, waiting_since = COALESCE(waiting_since, ?) WHERE id = ? AND user_id = ?').run(next, schedule ? this.#iso(now) : null, row.id, user);
        changed.add(user);
      } catch (error) {
        this.#options.log?.(`routine ${row.id} of @${user}: ${(error as Error).message}`);
      }
    }
    for (const user of this.#serveAll(now)) changed.add(user);
    for (const user of changed) this.#options.publish(user);
  }

  /** Every user's routines that wait for their turn, oldest first; the users whose routines changed. */
  #serveAll(now: number): Set<string> {
    const users = this.#db.prepare('SELECT DISTINCT user_id FROM routines WHERE waiting_since IS NOT NULL').all() as { user_id: string }[];
    const changed = new Set<string>();
    for (const { user_id: user } of users) if (this.#serve(user, now)) changed.add(user);
    return changed;
  }

  /**
   * The user's routines that wait for their turn, in the order they came due. One that was
   * switched off or is no longer allowed meanwhile only stops waiting. One whose 30 minutes are over
   * is skipped as busy, whatever is in its way now; one whose own run is going is skipped as busy at
   * once (it waits for other routines' runs only). Otherwise one whose turn has come
   * starts; one that is still behind another routine's run waits on; one that cannot start for another
   * reason (the workspace, the day's limit, the agent) is skipped at once with that reason. Returns
   * whether anything changed.
   */
  #serve(user: string, now: number): boolean {
    if (this.#serving.has(user)) return false;
    this.#serving.add(user);
    try {
      const rows = this.#db
        .prepare('SELECT * FROM routines WHERE user_id = ? AND waiting_since IS NOT NULL ORDER BY waiting_since, rowid')
        .all(user) as unknown as RoutineRow[];
      let changed = false;
      for (const row of rows) {
        try {
          const stop = () => {
            this.#db.prepare('UPDATE routines SET waiting_since = NULL WHERE id = ? AND user_id = ?').run(row.id, user);
            changed = true;
          };
          if (row.enabled !== 1 || row.approved !== 1 || !parseSchedule(row.schedule)) {
            stop();
            continue;
          }
          const skip = (reason: RoutineSkip, sentence?: Sentence) => {
            stop();
            this.#setLastRun(user, row.id, withMessage({ at: this.#iso(now), ok: false, run: null, skipped: reason }, sentence ?? SKIP_MESSAGES[reason]()));
          };
          // Its 30 minutes are over: skipped, whatever is or is not in its way, also after a restart of
          // the hub that lasted longer.
          const since = Date.parse(row.waiting_since ?? '');
          if (!Number.isFinite(since) || now >= since + ROUTINE_WAIT_MINUTES * 60_000) {
            skip('busy');
            continue;
          }
          // It waits for other routines' runs only: one of its own that is going is skipped at once,
          // so that a routine whose runs take longer than its interval does not run back to back.
          if (this.#ownRunGoing(user, row.id)) {
            skip('busy');
            continue;
          }
          const check = this.#check(user);
          if (check.ok) {
            stop();
            this.#start(user, row, check.agent, 'schedule');
            continue;
          }
          if (check.reason === 'busy') continue;
          skip(check.reason === 'not_signed_in' || check.reason === 'no_active_agent' ? 'no_agent' : check.reason, check.skipped);
        } catch (error) {
          this.#options.log?.(`routine ${row.id} of @${user}: ${(error as Error).message}`);
        }
      }
      return changed;
    } finally {
      this.#serving.delete(user);
    }
  }

  /**
   * A run ended: the routine it belongs to records how, and a routine that waits for its turn gets it
   * now. A run its widget asked for keeps its end (the 10 minutes between asked-for runs count from
   * it); one that never started (its routine was switched off, lost its widget or its widget's leave
   * while it waited) gives back its key and its count, and is not among the last runs.
   */
  runEnded(user: string, run: EndedRun): void {
    if (!run.routine) return;
    if (this.#endedAtOnce) return void this.#endedAtOnce.push(run);
    const row = this.#row(user, run.routine.id);
    if (row) {
      this.#endAsked(user, row, run.id);
      this.#recordEnd(user, this.#row(user, row.id) ?? row, run);
    }
    // Also when its routine was deleted meanwhile: the run that was in another's way has ended.
    if (this.#serve(user, this.#now())) this.#options.publish(user);
  }

  /** For a run its widget asked for: its end, or, when it never started, its key and its count given back. */
  #endAsked(user: string, row: RoutineRow, run: string): void {
    const asked = this.#db.prepare('SELECT day FROM routine_events WHERE user_id = ? AND routine_id = ? AND run_id = ?').get(user, row.id, run) as { day: string } | undefined;
    if (!asked) return;
    const started = this.#db.prepare('SELECT started_at FROM chat_runs WHERE id = ? AND user_id = ?').get(run, user) as { started_at: string | null } | undefined;
    if (started?.started_at) {
      this.#db.prepare('UPDATE routine_events SET ended_at = ? WHERE user_id = ? AND routine_id = ? AND run_id = ?').run(this.#iso(), user, row.id, run);
      return;
    }
    this.#db.prepare('DELETE FROM routine_events WHERE user_id = ? AND routine_id = ? AND run_id = ?').run(user, row.id, run);
    this.#db.prepare('UPDATE routine_days SET runs = MAX(runs - 1, 0) WHERE user_id = ? AND day = ?').run(user, asked.day);
    const recent = recentOf(row.recent_runs).filter((entry) => entry.run !== run);
    this.#db.prepare('UPDATE routines SET recent_runs = ? WHERE id = ? AND user_id = ?').run(JSON.stringify(recent), row.id, user);
  }

  /** The end of a routine's run, among its last runs and as its last run. */
  #recordEnd(user: string, row: RoutineRow, run: EndedRun): void {
    const ok = run.status === 'done';
    // Among its last runs, also when a later one has started since.
    const recent = recentOf(row.recent_runs);
    if (recent.some((entry) => entry.run === run.id)) {
      const changed = recent.map((entry) => (entry.run === run.id ? { ...entry, ok } : entry));
      this.#db.prepare('UPDATE routines SET recent_runs = ? WHERE id = ? AND user_id = ?').run(JSON.stringify(changed), row.id, user);
    }
    const last = parseLastRun(row.last_run);
    if (last?.run !== run.id) {
      this.#options.publish(user);
      return;
    }
    let lastRun: RoutineLastRun = { at: last.at, ok, run: run.id };
    if (!ok) {
      const why = run.error?.message ? reported(run.error.message, run.error.messageSaid) : say(run.status === 'cancelled' ? 'chat.stopped' : 'chat.run_failed');
      lastRun = withMessage(lastRun, why);
    }
    // What it was given of the internet, for the panel, once the
    // workspace said.
    if (run.internet?.given) lastRun.internet = run.internet;
    this.#setLastRun(user, row.id, lastRun);
    this.#options.publish(user);
  }
}
