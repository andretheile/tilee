// Jobs: long scripts a widget declares, which the user starts on the tile or
// in answer to the builder's request, never on a schedule and never an assistant run. One job runs at
// a time per workspace. The runner reports progress and the end; the hub keeps the job that is
// going and the last few of each kind, and publishes a `jobs` event on every change.
//
// What only the user does: start a job, stop one, put an ended one's result away, and start one the
// builder asked for. A workspace token and a run token never get here (jobs-api.ts and auth.ts); a
// builder's run token may only ask, which starts nothing.
//
// A job whose end the runner never reports (the workspace went away with it) counts as failed once
// its own limit and a grace time have passed since it started.
//
// "Start" starts only what the user was shown. The `job-start` trigger
// carries the digest of the job's definition (jobDigest), which the runner compares with the
// manifest it reads, refusing with the code `job_changed` when they differ. A builder's request keeps
// the definition and the digest it was made with; it ends after 24 hours, and at once when the job's
// definition changes.
//
// A job may ask the person one thing (`ask`, rules/job-ask.ts). Its question is part of its
// definition and digest; the answer goes with the start to the runner as `input`, and the run keeps
// it, so that the tile shows what was chosen. A builder's request may propose an answer, which the
// request keeps; the person can change it before they start.

import { say, storedSaid, type Sentence } from './said.ts';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { TriggerHub } from './triggers.ts';
import { isPlainObject, jobLimitMs } from './validate.ts';
import { askDigestPart } from '@tilee/rules/job-ask';
import type { JobDefinition, JobRequest, JobRun, JobState, Said, WidgetJob } from './shared/types.ts';

/** After its limit, a job that said nothing more counts as failed after this much longer. */
export const JOB_GRACE_MS = 5 * 60 * 1000;
/** How often the hub looks for such jobs. */
const JOB_SWEEP_MS = 60 * 1000;
/** Of each widget's job, this many ended runs are kept. */
const JOB_RUNS_KEPT = 5;
/** Progress may come at most once a second (the block between hub and runner); a little slack for the network. */
const PROGRESS_MIN_INTERVAL_MS = 900;
/** A builder's run may ask for this many jobs; a user keeps this many requests. */
const REQUESTS_PER_RUN = 5;
const REQUESTS_KEPT = 50;
/** A builder's request that the user has not answered ends after this long. */
export const REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
const NOTE_MAX = 200;
const MESSAGE_MAX = 500;

interface Row {
  id: string;
  user_id: string;
  widget: string;
  job: string;
  state: string;
  progress: number | null;
  note: string | null;
  message: string | null;
  message_said: string | null;
  started_at: string;
  ended_at: string | null;
  last_event_at: string | null;
  stop_requested: number;
  limit_ms: number;
  code: string | null;
  input: string | null;
  put_away_at: string | null;
}

interface RequestRow {
  id: string;
  run_id: string;
  widget: string;
  job: string;
  state: string;
  created_at: string;
  digest: string | null;
  definition: string | null;
  input: string | null;
}

const REQUEST_COLUMNS = 'id, run_id, widget, job, state, created_at, digest, definition, input';

export type JobEvent =
  | { progress?: number; note?: string }
  | { done: true; ok: boolean; message?: string; messageSaid?: Said | null; code?: 'job_changed' }
  | { stopped: true; message?: string; messageSaid?: Said | null };

/**
 * What a job's "Start" shows, from its manifest as the validator left it: the command without the white space around it, the names of its secrets, its limit, and its question.
 */
export function jobDefinition(spec: WidgetJob, project?: string): JobDefinition {
  return { command: spec.command, secrets: [...(spec.secrets ?? [])], limit: spec.limit, ...(project ? { project } : {}), ...(spec.ask ? { ask: spec.ask } : {}) };
}

/**
 * The digest of a job's definition: the SHA-256, as lower-case hex, of
 * the JSON text {"command":…,"limit":<minutes>,"secrets":[…sorted…]}, with the limit in whole
 * minutes (60 when the job names none) and the secrets' names sorted. A project's job has
 * "project" before "secrets", and a job that asks has its question first, as askDigestPart writes
 * it: {"ask":{…},"command":…}. Null for a limit that is none.
 */
export function jobDigest(definition: JobDefinition): string | null {
  const ms = jobLimitMs(definition.limit);
  if (ms === null) return null;
  const limit = Math.round(ms / 60_000);
  const secrets = [...definition.secrets].sort();
  // A project's job names the project (its user, its hosts).
  const text = JSON.stringify({
    ...(definition.ask ? { ask: askDigestPart(definition.ask) } : {}),
    command: definition.command,
    limit,
    ...(definition.project ? { project: definition.project } : {}),
    secrets,
  });
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

interface JobHubOptions {
  db: DatabaseSync;
  triggers: TriggerHub;
  publish(user: string): void;
  /** What the notices panel lists changed: a run started or ended, was put away, a request came or ended; never a run's progress. */
  notices?(user: string): void;
  now?: () => number;
  sweepMs?: number;
  graceMs?: number;
}

/** A job's last word as the runner reported it, cut to fit, with its code only when it came whole. */
function reportedJob(message: string | undefined, said: Said | null | undefined): Sentence | null {
  const text = cut(message, MESSAGE_MAX);
  if (text === null) return null;
  return { text, said: said && text === message ? said : null };
}

const cut = (text: string | undefined, max: number): string | null => {
  if (text === undefined) return null;
  const clean = [...text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()].slice(0, max).join('');
  return clean || null;
};

function toRun(row: Row): JobRun {
  return {
    id: row.id,
    widget: row.widget,
    job: row.job,
    state: row.state as JobState,
    progress: row.progress,
    note: row.note,
    message: row.message,
    // The code of the runner's or the hub's sentence; a job's own words have none.
    ...(row.message && storedSaid(row.message_said) ? { messageSaid: storedSaid(row.message_said)! } : {}),
    startedAt: row.started_at,
    endedAt: row.ended_at,
    stopping: row.state === 'running' && row.stop_requested === 1,
    input: row.input,
    code: row.code === 'job_changed' ? 'job_changed' : null,
    putAway: row.put_away_at !== null,
  };
}

export class JobHub {
  readonly #db: DatabaseSync;
  readonly #options: JobHubOptions;
  readonly #now: () => number;
  readonly #graceMs: number;
  readonly #timer: NodeJS.Timeout | null;
  /** When each running job last reported progress, for the limit of once a second. */
  readonly #lastProgress = new Map<string, number>();
  /** The jobs each user's draft declared at the last upload, with their digests (definitionsSeen). */
  readonly #seenDefinitions = new Map<string, string>();

  /**
   * What memory holds of a deleted account's jobs (asked while its rows
   * are still there, and again after).
   */
  forget(user: string): void {
    this.#seenDefinitions.delete(user);
    for (const row of this.#db.prepare('SELECT id FROM jobs WHERE user_id = ?').all(user) as { id: string }[]) this.#lastProgress.delete(row.id);
  }

  constructor(options: JobHubOptions) {
    this.#db = options.db;
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#graceMs = options.graceMs ?? JOB_GRACE_MS;
    const every = options.sweepMs ?? JOB_SWEEP_MS;
    this.#timer = every > 0 ? setInterval(() => this.sweep(), every) : null;
    this.#timer?.unref();
  }

  /** The hub's time, by which an answer's `today` is taken. */
  nowMs(): number {
    return this.#now();
  }

  #iso(ms = this.#now()): string {
    return new Date(ms).toISOString();
  }

  #row(id: string): Row | undefined {
    return this.#db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as Row | undefined;
  }

  /** The job that is going in the user's workspace, if any. */
  running(user: string): JobRun | null {
    const row = this.#db.prepare("SELECT * FROM jobs WHERE user_id = ? AND state = 'running' ORDER BY started_at DESC LIMIT 1").get(user) as Row | undefined;
    return row ? toRun(row) : null;
  }

  /** The run of a widget's job that is going, or the last one. */
  last(user: string, widget: string, job: string): JobRun | null {
    const row = this.#db.prepare('SELECT * FROM jobs WHERE user_id = ? AND widget = ? AND job = ? ORDER BY started_at DESC, rowid DESC LIMIT 1').get(user, widget, job) as Row | undefined;
    return row ? toRun(row) : null;
  }

  /** One of the user's jobs, by id. */
  get(user: string, id: string): JobRun | null {
    const row = this.#row(id);
    return row && row.user_id === user ? toRun(row) : null;
  }

  /**
   * Starts a job; the caller has checked that the widget declares it and that the workspace may run
   * jobs, and that `input` answers its question (null for a job that asks nothing). One at a time
   * per workspace: the check and the record are one step.
   */
  start(user: string, widget: string, job: string, limitMs: number, digest: string, input: string | null = null): { ok: true; run: JobRun } | { ok: false; reason: 'job_running' | 'workspace_offline' } {
    if (this.running(user)) return { ok: false, reason: 'job_running' };
    if (!this.#options.triggers.isOnline(user)) return { ok: false, reason: 'workspace_offline' };
    const id = randomUUID();
    const now = this.#iso();
    this.#db
      .prepare("INSERT INTO jobs (id, user_id, widget, job, state, started_at, last_event_at, limit_ms, input) VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?)")
      .run(id, user, widget, job, now, now, limitMs, input);
    if (!this.#options.triggers.push(user, { type: 'job-start', id, widget, job, digest, ...(input !== null ? { input } : {}) })) {
      this.#db.prepare('DELETE FROM jobs WHERE id = ?').run(id);
      return { ok: false, reason: 'workspace_offline' };
    }
    this.#changed(user);
    return { ok: true, run: toRun(this.#row(id)!) };
  }

  /**
   * Asks the runner to stop a job. While the workspace is not connected there is nobody to ask: the
   * job then counts as stopped, and whatever it reports later is not taken.
   */
  stop(user: string, id: string): { ok: true; run: JobRun } | { ok: false; reason: 'unknown_job' | 'not_running' } {
    const row = this.#row(id);
    if (!row || row.user_id !== user) return { ok: false, reason: 'unknown_job' };
    if (row.state !== 'running') return { ok: false, reason: 'not_running' };
    if (this.#options.triggers.push(user, { type: 'job-stop', id })) {
      this.#db.prepare('UPDATE jobs SET stop_requested = 1 WHERE id = ?').run(id);
    } else {
      this.#end(row, 'stopped', say('jobs.stopped_offline'));
    }
    this.#changed(user);
    return { ok: true, run: toRun(this.#row(id)!) };
  }

  /**
   * Puts an ended run's result away on its tile, for every page of the account. A run put away
   * already stays as it is, and nobody hears of it again.
   */
  putAway(user: string, id: string): { ok: true; run: JobRun } | { ok: false; reason: 'unknown_job' | 'not_ended' } {
    const row = this.#row(id);
    if (!row || row.user_id !== user) return { ok: false, reason: 'unknown_job' };
    if (row.state === 'running') return { ok: false, reason: 'not_ended' };
    if (row.put_away_at === null) {
      this.#db.prepare('UPDATE jobs SET put_away_at = ? WHERE id = ? AND put_away_at IS NULL').run(this.#iso(), id);
      this.#changed(user);
    }
    return { ok: true, run: toRun(this.#row(id)!) };
  }

  /** What the runner reports of a job (POST /api/workspace/jobs/:id/events). */
  event(user: string, id: string, event: JobEvent): 'ok' | 'unknown' | 'ended' | 'too_fast' {
    const row = this.#row(id);
    if (!row || row.user_id !== user) return 'unknown';
    if (row.state !== 'running') return 'ended';
    const now = this.#now();
    if ('done' in event) {
      // The runner refused because the job was changed after it was shown.
      const code = !event.ok && event.code === 'job_changed' ? 'job_changed' : null;
      this.#end(row, event.ok ? 'done' : 'failed', reportedJob(event.message, event.messageSaid), event.ok ? 1 : row.progress, code);
    } else if ('stopped' in event) {
      this.#end(row, 'stopped', reportedJob(event.message, event.messageSaid) ?? say('jobs.stopped'));
    } else {
      const last = this.#lastProgress.get(id);
      if (last !== undefined && now - last < PROGRESS_MIN_INTERVAL_MS) return 'too_fast';
      this.#lastProgress.set(id, now);
      const note = event.note === undefined ? row.note : cut(event.note, NOTE_MAX);
      const progress = event.progress === undefined ? row.progress : event.progress;
      this.#db.prepare('UPDATE jobs SET progress = ?, note = ?, last_event_at = ? WHERE id = ?').run(progress, note, this.#iso(now), id);
      this.#options.publish(user);
      return 'ok';
    }
    this.#changed(user);
    return 'ok';
  }

  #end(row: Row, state: Exclude<JobState, 'running'>, message: Sentence | null, progress: number | null = row.progress, code: 'job_changed' | null = null): void {
    const now = this.#iso();
    this.#db
      .prepare('UPDATE jobs SET state = ?, message = ?, message_said = ?, progress = ?, ended_at = ?, last_event_at = ?, stop_requested = 0, code = ? WHERE id = ?')
      .run(state, message?.text ?? null, message?.said ? JSON.stringify(message.said) : null, progress, now, now, code, row.id);
    this.#lastProgress.delete(row.id);
    // Of each widget's job, the last few runs stay.
    this.#db
      .prepare(
        `DELETE FROM jobs WHERE id IN (
           SELECT id FROM jobs WHERE user_id = ? AND widget = ? AND job = ? AND state != 'running' ORDER BY started_at DESC, rowid DESC LIMIT -1 OFFSET ?)`,
      )
      .run(row.user_id, row.widget, row.job, JOB_RUNS_KEPT);
  }

  /** Jobs that outlived their limit and the grace time without reporting their end count as failed. */
  sweep(): void {
    const now = this.#now();
    const rows = this.#db.prepare("SELECT * FROM jobs WHERE state = 'running'").all() as unknown as Row[];
    const changed = new Set<string>();
    for (const row of rows) {
      if (Date.parse(row.started_at) + row.limit_ms + this.#graceMs > now) continue;
      const hours = row.limit_ms / 3_600_000;
      this.#end(row, 'failed', hours >= 1 && Number.isInteger(hours) ? say('jobs.no_end_hours', { n: hours }) : say('jobs.no_end_minutes', { n: Math.round(row.limit_ms / 60_000) }));
      changed.add(row.user_id);
    }
    for (const user of changed) this.#changed(user);
  }

  // --- a builder's requests --------------------------------------------------------------

  /**
   * A builder's run asks the user to start a job; nothing starts. The request keeps the definition the
   * user will be shown and its digest, and the answer the builder proposes (checked by the caller;
   * null for none). The same request twice is one, while the job is unchanged; a second one with
   * another answer gives the waiting request that answer.
   */
  request(
    user: string,
    run: string,
    widget: string,
    job: string,
    definition: JobDefinition,
    digest: string,
    input: string | null = null,
  ): { ok: true; request: JobRequest; created: boolean } | { ok: false; reason: 'too_many' } {
    const same = this.#db
      .prepare(`SELECT ${REQUEST_COLUMNS} FROM job_requests WHERE user_id = ? AND run_id = ? AND widget = ? AND job = ? AND state = 'waiting' AND digest = ?`)
      .get(user, run, widget, job, digest) as RequestRow | undefined;
    if (same) {
      if (same.input !== input) {
        this.#db.prepare('UPDATE job_requests SET input = ? WHERE id = ?').run(input, same.id);
        this.#options.publish(user);
      }
      return { ok: true, request: this.#toRequest({ ...same, input }, ''), created: false };
    }
    const count = (this.#db.prepare('SELECT COUNT(*) AS n FROM job_requests WHERE user_id = ? AND run_id = ?').get(user, run) as { n: number }).n;
    if (count >= REQUESTS_PER_RUN) return { ok: false, reason: 'too_many' };
    const id = randomUUID();
    const now = this.#iso();
    const json = JSON.stringify(definition);
    this.#db
      .prepare("INSERT INTO job_requests (id, user_id, run_id, widget, job, state, created_at, digest, definition, input) VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?)")
      .run(id, user, run, widget, job, now, digest, json, input);
    this.#db
      .prepare('DELETE FROM job_requests WHERE id IN (SELECT id FROM job_requests WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?)')
      .run(user, REQUESTS_KEPT);
    this.#changed(user);
    return { ok: true, request: this.#toRequest({ id, run_id: run, widget, job, state: 'waiting', created_at: now, digest, definition: json, input }, ''), created: true };
  }

  /**
   * Ends the requests that wait no longer: after 24 hours, and at once
   * when the job's definition is not the one the request was made with (`current` gives the digest
   * of the job as the draft declares it now, or null when it declares no such job). Publishes `jobs`
   * when one ended, and says so.
   */
  endStaleRequests(user: string, current: (widget: string, job: string) => string | null): boolean {
    const rows = this.#db.prepare(`SELECT ${REQUEST_COLUMNS} FROM job_requests WHERE user_id = ? AND state = 'waiting'`).all(user) as unknown as RequestRow[];
    let changed = false;
    for (const row of rows) {
      const state = Date.parse(row.created_at) + REQUEST_TTL_MS <= this.#now() ? 'expired' : current(row.widget, row.job) !== row.digest ? 'changed' : null;
      if (!state) continue;
      this.#db.prepare("UPDATE job_requests SET state = ? WHERE id = ? AND state = 'waiting'").run(state, row.id);
      changed = true;
    }
    if (changed) this.#changed(user);
    return changed;
  }

  /**
   * After a snapshot upload: the jobs the draft declares, by name and digest. When they are not the
   * ones seen last (for a user not seen since the hub started: when there are any), the page hears
   * `jobs`, so that the tile's list shows what each job runs now.
   */
  definitionsSeen(user: string, declared: ReadonlyMap<string, string | null>): void {
    const key = JSON.stringify([...declared].sort(([a], [b]) => a.localeCompare(b)));
    const before = this.#seenDefinitions.get(user);
    this.#seenDefinitions.set(user, key);
    if (before === undefined ? declared.size > 0 : before !== key) this.#options.publish(user);
  }

  /** The user's requests, newest last, each with its job's title as `titleOf` gives it. */
  requests(user: string, titleOf: (widget: string, job: string) => string): JobRequest[] {
    const rows = this.#db.prepare(`SELECT ${REQUEST_COLUMNS} FROM job_requests WHERE user_id = ? ORDER BY created_at, rowid`).all(user) as unknown as RequestRow[];
    return rows.map((row) => this.#toRequest(row, titleOf(row.widget, row.job)));
  }

  /** One request of the user, or null. */
  requestOf(user: string, id: string): (JobRequest & { digest: string }) | null {
    const row = this.#db.prepare(`SELECT ${REQUEST_COLUMNS} FROM job_requests WHERE user_id = ? AND id = ?`).get(user, id) as RequestRow | undefined;
    return row ? { ...this.#toRequest(row, ''), digest: row.digest! } : null;
  }

  /** The user answered a request: started (after the job started) or "Not now". */
  answer(user: string, id: string, state: 'started' | 'declined'): void {
    this.#db.prepare("UPDATE job_requests SET state = ? WHERE user_id = ? AND id = ? AND state = 'waiting'").run(state, user, id);
    this.#changed(user);
  }

  /**
   * A request as `request()` stored it: with its digest and its definition. One without either
   * is not read: the error names it, and the row stays as it is.
   */
  #toRequest(row: RequestRow, title: string): JobRequest {
    let definition: unknown = null;
    try {
      definition = row.definition === null ? null : JSON.parse(row.definition);
    } catch {
      definition = null;
    }
    if (!row.digest || !isPlainObject(definition) || typeof definition.command !== 'string' || !Array.isArray(definition.secrets) || typeof definition.limit !== 'string') {
      const found = `${row.digest ? 'a digest' : 'no digest'} and ${row.definition === null ? 'no definition' : isPlainObject(definition) ? `a definition with the fields ${JSON.stringify(Object.keys(definition))}` : 'a definition that is not a JSON object'}`;
      throw new Error(`job_requests ${row.id} (${row.widget}/${row.job}) has ${found}, not the digest and { command, secrets, limit } a request keeps; it was not changed`);
    }
    return { id: row.id, run: row.run_id, widget: row.widget, job: row.job, title, state: row.state as JobRequest['state'], createdAt: row.created_at, definition: definition as unknown as JobDefinition, input: row.input };
  }

  /** The `jobs` event, and that the notices may have changed. */
  #changed(user: string): void {
    this.#options.publish(user);
    this.#options.notices?.(user);
  }

  close(): void {
    if (this.#timer) clearInterval(this.#timer);
  }
}
