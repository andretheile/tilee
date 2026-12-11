// The provisioner's state in /var/lib/board-provisioner: the day's counts, held jobs, pending
// deletions of volumes with their grace, adopted workspaces, every job that ever ran, the jobs the
// hub has accepted from it that it has not reported the end of, and the last 200 removals and
// deletions of volumes. It survives a restart.
//
// Nothing a hub sends can push anything out of it. Every list grows only with jobs that ran
// (which the day's limits bound), with the administrator's commands, or with jobs held (at most 64 at
// once), and shrinks only by age, by the administrator, or when what it records has ended.
// It never holds a token: a held create gets a new one when the hub writes the job again, which it
// does at every connection for a held job. Written atomically (a new file, synced, renamed, and the
// folder synced), and read strictly: a file that is not what this program writes stops the start
// instead of being taken for an empty state, which would forget the day's counts.

import fs from 'node:fs';
import path from 'node:path';
import { HANDLE_PATTERN, JOB_ID_PATTERN, type DayJobType, type JobType, type SleepJobType } from './checks.ts';

export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A job that passed the day's limit: it counts for 24 hours from `at`, as the job of that id, type
 * and handle together, and `runs` says how often it has run since.
 */
export interface WindowEntry {
  id: string;
  type: DayJobType;
  handle: string;
  at: number;
  runs: number;
}

/** A job that ran, by its id, kept for as long as the state lasts, so that its id can never be another job's. */
export interface RanJob {
  id: string;
  type: DayJobType;
  handle: string;
  at: number;
}

export type HoldReason = 'window' | 'pause';

export interface HeldJob {
  id: string;
  type: JobType;
  handle: string;
  since: number;
  reason: HoldReason;
}

export interface RecordedVolume {
  name: string;
  /** As Docker reported it when the workspace was removed: a volume made again under that name is another one. */
  createdAt: string;
  /** The label it had to carry then and must still carry: `board.provisioned=<machine>`, or `board.workspace=<handle>` for an adopted workspace. */
  label: string;
  value: string;
  /**
   * Written before `docker volume rm` is called for it, so that a volume Docker deleted
   * right before the provisioner was killed is recorded as deleted at the next start.
   */
  deletingSince?: number;
}

export interface PendingDeletion {
  handle: string;
  volumes: RecordedVolume[];
  removedAt: number;
  deleteAt: number;
  job: string;
}

export interface Outcome {
  ok: boolean;
  code: string | null;
  message: string;
  image: string;
  /**
   * When a start or a stop ended, from which its end is told to the hub for an hour (endExpired).
   * Every start's and stop's outcome carries it, and only theirs.
   */
  at?: number;
}

/**
 * A job the hub accepted (its `accepted` answered 200) until the hub has taken its end. One that
 * has no outcome when the provisioner starts was interrupted by a restart; one that has, ended
 * without the hub hearing of it.
 */
export interface AcceptedJob {
  id: string;
  type: JobType;
  handle: string;
  since: number;
  outcome: Outcome | null;
  /**
   * Written before a removal's script starts, with what is there, by Docker's ids; after a kill
   * during the script, the next start looks at which of them are gone and records them.
   */
  removing?: RemovalMark;
}

export interface RemovalMark {
  at: number;
  container: { name: string; id: string } | null;
  network: { name: string; id: string } | null;
}

/** The jobs that ran lately, for `status` alone. Only a job that ran is added, so no other can push one out. */
export interface RecentJob {
  id: string;
  type: DayJobType;
  handle: string;
  runs: number;
  firstSeen: number;
  endedAt: number | null;
  ok: boolean | null;
  code: string | null;
}

/** An adopted workspace is one container, by its id. */
export interface Adoption {
  handle: string;
  container: string;
}

/** Docker's id of a container: 64 hexadecimal characters. */
export const CONTAINER_ID_PATTERN = /^[0-9a-f]{64}$/;

/** A removal or a deletion of volumes, kept in the state whatever the log keeps. */
export interface TakenAway {
  at: number;
  kind: 'removal' | 'deletion';
  handle: string;
  /** The remove job's id; for a deletion, the job whose removal it follows. */
  job: string;
  /** What went: `container <name>` and `network <name>` for a removal, the volumes' names for a deletion. */
  names: string[];
}

/**
 * Workspaces that sleep. Which ones may, by handle, until the administrator says otherwise
 * (`allowed`: made by hand and allowed by allow-sleep, also after its container was replaced;
 * `forbidden`: forbidden by forbid-sleep). Of the starts and stops, for the hour that the bounds on
 * starts and stops look back over and no longer (SLEEP_KEPT_MS): the stops carried out and every
 * start and stop given a place, which those bounds count across a restart, and the starts and stops
 * that ran, whose ids are refused as another job and not run again for that hour (apart from `ran`,
 * the list of creates and removes, which they would otherwise push out). And the record for
 * `status`: its last 200, whatever their age, bounded by that count.
 */
export interface SleepRecords {
  allowed: string[];
  forbidden: string[];
  stops: { handle: string; at: number }[];
  places: { id: string; type: SleepJobType; handle: string; at: number }[];
  ran: { id: string; type: SleepJobType; handle: string; at: number }[];
  record: SleepRecord[];
}

/** One start or stop that ran, for `status`. */
interface SleepRecord {
  at: number;
  type: SleepJobType;
  handle: string;
  job: string;
  ok: boolean;
  /** Its code when it failed, `already` when there was nothing to do, `unclean` for a stop that ran out of time. */
  note: string | null;
}

export const emptySleep = (): SleepRecords => ({ allowed: [], forbidden: [], stops: [], places: [], ran: [], record: [] });

export interface State {
  version: 5;
  paused: boolean;
  window: WindowEntry[];
  held: HeldJob[];
  deletions: PendingDeletion[];
  adopted: Adoption[];
  /** Workspaces this provisioner made (they carry its label) that the administrator released from its care. */
  released: string[];
  recent: RecentJob[];
  accepted: AcceptedJob[];
  ran: RanJob[];
  taken: TakenAway[];
  sleep: SleepRecords;
}

export function emptyState(): State {
  return { version: 5, paused: false, window: [], held: [], deletions: [], adopted: [], released: [], recent: [], accepted: [], ran: [], taken: [], sleep: emptySleep() };
}

export class StateError extends Error {}

const isType = (v: unknown): v is DayJobType => v === 'create' || v === 'remove';
const isAnyType = (v: unknown): v is JobType => isType(v) || isSleepType(v);
const isSleepType = (v: unknown): v is SleepJobType => v === 'start' || v === 'stop';
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isHandle = (v: unknown): v is string => typeof v === 'string' && HANDLE_PATTERN.test(v);
const isId = (v: unknown): v is string => typeof v === 'string' && JOB_ID_PATTERN.test(v);
const isText = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length <= max;
const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Reads a state as this program writes it, or throws with what is wrong. */
export function parseState(text: string): State {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new StateError('it is not JSON');
  }
  if (!obj(raw)) throw new StateError('it is not a state of this program');
  if (raw.version !== 5) throw new StateError(raw.version === undefined ? 'it names no version' : `it is a state of version ${JSON.stringify(raw.version).slice(0, 40)}, and this provisioner reads version 5 alone`);
  const list = (key: string): unknown[] => {
    const v = raw[key];
    if (!Array.isArray(v)) throw new StateError(`${key} is not a list`);
    return v;
  };
  const bad = (key: string) => new StateError(`an entry of ${key} is not as this program writes it`);
  if (typeof raw.paused !== 'boolean') throw new StateError('paused is not true or false');
  const window = list('window').map((e) => {
    if (!obj(e) || !isId(e.id) || !isType(e.type) || !isHandle(e.handle) || !isTime(e.at) || !(Number.isInteger(e.runs) && (e.runs as number) >= 0)) throw bad('window');
    return { id: e.id, type: e.type, handle: e.handle, at: e.at, runs: e.runs as number };
  });
  const ran = list('ran').map((e) => {
    if (!obj(e) || !isId(e.id) || !isType(e.type) || !isHandle(e.handle) || !isTime(e.at)) throw bad('ran');
    return { id: e.id, type: e.type, handle: e.handle, at: e.at };
  });
  const held = list('held').map((e) => {
    if (!obj(e) || !isId(e.id) || !isAnyType(e.type) || !isHandle(e.handle) || !isTime(e.since) || (e.reason !== 'window' && e.reason !== 'pause')) throw bad('held');
    return { id: e.id, type: e.type, handle: e.handle, since: e.since, reason: e.reason as HoldReason };
  });
  const deletions = list('deletions').map((e) => {
    if (!obj(e) || !isHandle(e.handle) || !isTime(e.removedAt) || !isTime(e.deleteAt) || !isId(e.job) || !Array.isArray(e.volumes)) throw bad('deletions');
    const volumes = e.volumes.map((v) => {
      if (!obj(v) || !isText(v.name) || !isText(v.createdAt) || !isText(v.label) || !isText(v.value) || !(v.deletingSince === undefined || isTime(v.deletingSince))) throw bad('deletions');
      return { name: v.name, createdAt: v.createdAt, label: v.label, value: v.value, ...(v.deletingSince === undefined ? {} : { deletingSince: v.deletingSince as number }) };
    });
    return { handle: e.handle, volumes, removedAt: e.removedAt, deleteAt: e.deleteAt, job: e.job };
  });
  const handles = (key: string) =>
    list(key).map((h) => {
      if (!isHandle(h)) throw bad(key);
      return h;
    });
  const recent = list('recent').map((e) => {
    if (!obj(e) || !isId(e.id) || !isType(e.type) || !isHandle(e.handle) || !isTime(e.firstSeen) || typeof e.runs !== 'number') throw bad('recent');
    if (!(e.endedAt === null || isTime(e.endedAt)) || !(e.ok === null || typeof e.ok === 'boolean') || !(e.code === null || isText(e.code, 40))) throw bad('recent');
    return { id: e.id, type: e.type, handle: e.handle, runs: e.runs, firstSeen: e.firstSeen, endedAt: e.endedAt as number | null, ok: e.ok as boolean | null, code: e.code as string | null };
  });
  const accepted = list('accepted').map((e) => {
    if (!obj(e) || !isId(e.id) || !isAnyType(e.type) || !isHandle(e.handle) || !isTime(e.since)) throw bad('accepted');
    let outcome: Outcome | null = null;
    if (e.outcome !== null) {
      const o = e.outcome;
      if (!obj(o) || typeof o.ok !== 'boolean' || !(o.code === null || isText(o.code, 40)) || !isText(o.message, 500) || !isText(o.image, 300) || !(o.at === undefined || isTime(o.at))) throw bad('accepted');
      if (isSleepType(e.type) && o.at === undefined) throw bad('accepted');
      outcome = { ok: o.ok, code: o.code as string | null, message: o.message, image: o.image, ...(o.at === undefined ? {} : { at: o.at as number }) };
    }
    let removing: RemovalMark | undefined;
    if (e.removing !== undefined) {
      const m = e.removing;
      const named = (x: unknown): x is { name: string; id: string } => obj(x) && isText(x.name) && typeof x.id === 'string' && /^[0-9a-f]{64}$/.test(x.id);
      if (!obj(m) || !isTime(m.at) || !(m.container === null || named(m.container)) || !(m.network === null || named(m.network))) throw bad('accepted');
      removing = { at: m.at, container: m.container === null ? null : { name: m.container.name, id: m.container.id }, network: m.network === null ? null : { name: m.network.name, id: m.network.id } };
    }
    return { id: e.id, type: e.type, handle: e.handle, since: e.since, outcome, ...(removing ? { removing } : {}) };
  });
  const taken = list('taken').map((e) => {
    if (!obj(e) || !isTime(e.at) || (e.kind !== 'removal' && e.kind !== 'deletion') || !isHandle(e.handle) || !isId(e.job) || !Array.isArray(e.names) || e.names.length > 8 || !e.names.every((n) => isText(n))) throw bad('taken');
    return { at: e.at, kind: e.kind as TakenAway['kind'], handle: e.handle, job: e.job, names: e.names as string[] };
  });
  const sleep = parseSleep(raw.sleep);
  const adopted: Adoption[] = list('adopted').map((e) => {
    if (!obj(e) || !isHandle(e.handle) || typeof e.container !== 'string' || !CONTAINER_ID_PATTERN.test(e.container)) throw bad('adopted');
    return { handle: e.handle, container: e.container };
  });
  return { version: 5, paused: raw.paused, window, held, deletions, adopted, released: handles('released'), recent, accepted, ran, taken, sleep };
}

function parseSleep(raw: unknown): SleepRecords {
  if (!obj(raw)) throw new StateError('sleep is not as this program writes it');
  const bad = () => new StateError('an entry of sleep is not as this program writes it');
  const list = (key: string): unknown[] => {
    const v = raw[key];
    if (!Array.isArray(v)) throw new StateError(`sleep.${key} is not a list`);
    return v;
  };
  const handles = (key: string) =>
    list(key).map((h) => {
      if (!isHandle(h)) throw bad();
      return h;
    });
  const jobs = (key: string) =>
    list(key).map((e) => {
      if (!obj(e) || !isId(e.id) || !isSleepType(e.type) || !isHandle(e.handle) || !isTime(e.at)) throw bad();
      return { id: e.id, type: e.type, handle: e.handle, at: e.at };
    });
  return {
    allowed: handles('allowed'),
    forbidden: handles('forbidden'),
    stops: list('stops').map((e) => {
      if (!obj(e) || !isHandle(e.handle) || !isTime(e.at)) throw bad();
      return { handle: e.handle, at: e.at };
    }),
    places: jobs('places'),
    ran: jobs('ran'),
    record: list('record').map((e) => {
      if (!obj(e) || !isTime(e.at) || !isSleepType(e.type) || !isHandle(e.handle) || !isId(e.job) || typeof e.ok !== 'boolean' || !(e.note === null || isText(e.note, 40))) throw bad();
      return { at: e.at, type: e.type, handle: e.handle, job: e.job, ok: e.ok, note: e.note as string | null };
    }),
  };
}

const STATE_FILE = 'state.json';

export class StateStore {
  readonly file: string;
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
    this.file = path.join(dir, STATE_FILE);
  }

  /** The stored state; an empty one when there is none yet. Throws StateError for a file it cannot read as its own. */
  load(): State {
    let text: string;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyState();
      throw new StateError(`${this.file} cannot be read: ${(error as Error).message}`);
    }
    try {
      return parseState(text);
    } catch (error) {
      throw new StateError(`${this.file} cannot be used: ${(error as Error).message}. Move it away to start with an empty state; pending deletions, adoptions and the day's counts are then forgotten`);
    }
  }

  save(state: State): void {
    writeFileAtomically(this.file, `${JSON.stringify(state, null, 1)}\n`, { mode: 0o600, tmpName: `.${STATE_FILE}.${process.pid}.tmp` });
  }
}

/**
 * Writes a file so that a crash leaves the old one or the new one, whole: a temporary file in the
 * same folder, synced, renamed over the file, and the folder synced so that the rename is on the disk
 * too. `exclusive`: the temporary file must not exist yet.
 */
export function writeFileAtomically(file: string, text: string, opts: { mode: number; tmpName: string; exclusive?: boolean }): void {
  const dir = path.dirname(file);
  const tmp = path.join(dir, opts.tmpName);
  const fd = fs.openSync(tmp, opts.exclusive ? 'wx' : 'w', opts.mode);
  try {
    fs.writeFileSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  syncFolder(dir);
}

function syncFolder(dir: string): void {
  const fd = fs.openSync(dir, 'r');
  try {
    fs.fsyncSync(fd);
  } catch (error) {
    // A file system that cannot sync a folder (EINVAL) has done what it can with the rename.
    if ((error as NodeJS.ErrnoException).code !== 'EINVAL') throw error;
  } finally {
    fs.closeSync(fd);
  }
}

// ------------------------------------------------------------------------- the window

/** The entries of the last 24 hours of one type. */
function inWindow(window: readonly WindowEntry[], type: DayJobType, now: number): WindowEntry[] {
  return window.filter((e) => e.type === type && e.at > now - DAY_MS && e.at <= now + DAY_MS);
}

/** True when one more job of `type` may pass now. */
export function windowHasRoom(window: readonly WindowEntry[], type: DayJobType, limit: number, now: number): boolean {
  return inWindow(window, type, now).length < limit;
}

/**
 * The earliest moment one more job of `type` may pass: when enough of the entries in the window
 * have become older than 24 hours. Null with a limit of 0, which only the administrator's release
 * gets past.
 */
export function windowOpensAt(window: readonly WindowEntry[], type: DayJobType, limit: number, now: number): number | null {
  if (limit <= 0) return null;
  const times = inWindow(window, type, now).map((e) => e.at).sort((a, b) => a - b);
  if (times.length < limit) return now;
  return times[times.length - limit]! + DAY_MS;
}

/** The most jobs that ran which are kept; at the day's limits of the defaults, more than 20 years of them. */
const RAN_KEPT = 100_000;

/** The removals and deletions kept. */
export const TAKEN_KEPT = 200;

/**
 * What the bounds on starts and stops count and the ids of the starts and stops that ran, which
 * grow with what is asked for, are kept for the hour that those bounds look back over and no
 * longer, so that the state stays small however long a server runs and however many are asked for:
 * at the bounds' most (600 given a place in an hour) its lists hold some 2,000 entries with the
 * record, about 270 KB as the state is written with handles of 40 characters, and about 520 KB with
 * the hour's 600 ends that a hub took none of (endExpired). Nothing pushes anything out of them but
 * age.
 */
export const SLEEP_KEPT_MS = 60 * 60 * 1000;
/** The record of starts and stops for `status`: its last 200 whatever their age (about 30 KB), so that the night's are there the next morning. */
const SLEEP_RECORD_KEPT = 200;

/**
 * The end of a start or a stop is told to the hub for an hour and no longer. An accepted start or
 * stop that has its outcome, an hour after that outcome, is given up: its end is not told again,
 * also not after a restart, and its id is forgotten with it. What the hub then knows of the
 * workspace comes from the inventory. Never one without an outcome (a job that runs, or one cut off
 * by a kill and not told yet), nor any entry of a create or a remove, whatever its age (the day's
 * limits hold them, and the report of an interrupted job and the look at a removal cut off by a
 * kill rest on them).
 */
export function endExpired(x: AcceptedJob, now: number): boolean {
  return isSleepType(x.type) && x.outcome?.at !== undefined && x.outcome.at <= now - SLEEP_KEPT_MS;
}

/**
 * Drops what can no longer matter, at every save: window entries older than a day, what the state
 * keeps of starts and stops older than an hour but the record, which keeps its last
 * SLEEP_RECORD_KEPT, the ends of starts and stops told for an hour (endExpired), and of the jobs
 * shown by `status` those beyond 300 (all of them jobs that ran). The creates and removes that ran
 * are kept, up to RAN_KEPT, and the last TAKEN_KEPT removals and deletions.
 */
export function prune(state: State, now: number): void {
  state.window = state.window.filter((e) => e.at > now - DAY_MS);
  const hour = now - SLEEP_KEPT_MS;
  state.sleep.stops = state.sleep.stops.filter((e) => e.at > hour);
  state.sleep.places = state.sleep.places.filter((e) => e.at > hour);
  state.sleep.ran = state.sleep.ran.filter((e) => e.at > hour);
  state.accepted = state.accepted.filter((x) => !endExpired(x, now));
  if (state.sleep.record.length > SLEEP_RECORD_KEPT) state.sleep.record = state.sleep.record.slice(-SLEEP_RECORD_KEPT);
  state.recent = state.recent.slice(-300);
  if (state.ran.length > RAN_KEPT) state.ran = state.ran.slice(-RAN_KEPT);
  if (state.taken.length > TAKEN_KEPT) state.taken = state.taken.slice(-TAKEN_KEPT);
}

/** The window's entry of exactly this job (id, type and handle), while it counts. */
export function windowEntry(window: readonly WindowEntry[], job: { id: string; type: JobType; handle: string }, now: number): WindowEntry | undefined {
  if (job.type === 'start' || job.type === 'stop') return undefined;
  return window.find((e) => e.id === job.id && e.type === job.type && e.handle === job.handle && e.at > now - DAY_MS);
}
