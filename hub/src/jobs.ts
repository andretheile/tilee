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

import { oneLine } from '@tilee/rules/text';
import { say, type Sentence } from './said.ts';
import { randomUUID } from 'node:crypto';
import type { AccountRecords, Kind, Records } from './account-records.ts';
import { repeat, type Repeated } from './repeat.ts';
import type { TriggerHub } from './triggers.ts';
import { jobLimitMs } from './validate.ts';
import { jobDigest as digestOf } from '@tilee/rules/job-digest';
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

/** A run, as it is kept. */
export interface JobRecord extends JobRun {
  limitMs: number;
}

/** When a run that said nothing more counts as failed. */
const endsBy = (run: JobRecord): string => new Date(Date.parse(run.startedAt) + run.limitMs + JOB_GRACE_MS).toISOString();

export const JOB: Kind<JobRecord> = { name: 'job', id: (run) => run.id, due: (run) => (run.state === 'running' ? endsBy(run) : null) };

/** A builder's request, as it is kept: its job's title is the draft's own. */
interface JobRequestRecord extends Omit<JobRequest, 'title'> {
  /** Of the definition the person is shown. */
  digest: string;
}

export const JOB_REQUEST: Kind<JobRequestRecord> = { name: 'job-request', id: (request) => request.id };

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

/** The digest of a job's definition, as the runner makes it too (rules/job-digest.ts). Null for a limit that is none. */
export function jobDigest(definition: JobDefinition): string | null {
  const limitMs = jobLimitMs(definition.limit);
  return limitMs === null ? null : digestOf({ ...definition, limitMs });
}

interface JobHubOptions {
  records: AccountRecords;
  triggers: TriggerHub;
  publish(user: string): void;
  /** What the notices panel lists changed: a run started or ended, was put away, a request came or ended; never a run's progress. */
  notices?(user: string): void;
  now?: () => number;
  sweepMs?: number;
}

/** A job's last word as the runner reported it, cut to fit, with its code only when it came whole. */
function reportedJob(message: string | undefined, said: Said | null | undefined): Sentence | null {
  const text = cut(message, MESSAGE_MAX);
  if (text === null) return null;
  return { text, said: said && text === message ? said : null };
}

const cut = (text: string | undefined, max: number): string | null => {
  if (text === undefined) return null;
  const clean = oneLine(text, max);
  return clean || null;
};

const shown = ({ limitMs: _, ...run }: JobRecord): JobRun => run;

export class JobHub {
  readonly #options: JobHubOptions;
  readonly #now: () => number;
  readonly #rounds: Repeated;
  /** When each account's running job last reported progress, for the limit of once a second. */
  readonly #lastProgress = new Map<string, { run: string; at: number }>();
  /** The jobs each user's draft declared at the last upload, with their digests (definitionsSeen). */
  readonly #seenDefinitions = new Map<string, string>();

  constructor(options: JobHubOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#rounds = repeat({ name: 'jobs.sweep', everyMs: options.sweepMs ?? JOB_SWEEP_MS, work: () => this.sweep() });
  }

  /** What memory holds of a deleted account's jobs. */
  forget(user: string): void {
    this.#seenDefinitions.delete(user);
    this.#lastProgress.delete(user);
  }

  /** The hub's time, by which an answer's `today` is taken. */
  nowMs(): number {
    return this.#now();
  }

  #iso(ms = this.#now()): string {
    return new Date(ms).toISOString();
  }

  /** The job that is going in the user's workspace, if any. */
  running(own: Records): JobRun | null {
    const run = own.all(JOB).findLast((r) => r.state === 'running');
    return run ? shown(run) : null;
  }

  /** The run of a widget's job that is going, or the last one. */
  last(own: Records, widget: string, job: string): JobRun | null {
    const run = own.all(JOB).findLast((r) => r.widget === widget && r.job === job);
    return run ? shown(run) : null;
  }

  /**
   * Starts a job; the caller has checked that the widget declares it and that the workspace may run
   * jobs, and that `input` answers its question (null for a job that asks nothing). One at a time
   * per workspace: the check and the record are one step.
   */
  start(own: Records, widget: string, job: string, limitMs: number, digest: string, input: string | null = null): { ok: true; run: JobRun } | { ok: false; reason: 'job_running' | 'workspace_offline' } {
    if (this.running(own)) return { ok: false, reason: 'job_running' };
    const run: JobRecord = {
      id: randomUUID(),
      widget,
      job,
      state: 'running',
      progress: null,
      note: null,
      message: null,
      startedAt: this.#iso(),
      endedAt: null,
      stopping: false,
      input,
      code: null,
      putAway: false,
      limitMs,
    };
    if (!this.#options.triggers.push(own.account, { type: 'job-start', id: run.id, widget, job, digest, ...(input !== null ? { input } : {}) })) return { ok: false, reason: 'workspace_offline' };
    own.put(JOB, run);
    this.#changed(own.account);
    return { ok: true, run: shown(run) };
  }

  /**
   * Asks the runner to stop a job. While the workspace is not connected there is nobody to ask: the
   * job then counts as stopped, and whatever it reports later is not taken.
   */
  stop(own: Records, id: string): { ok: true; run: JobRun } | { ok: false; reason: 'unknown_job' | 'not_running' } {
    const run = own.get(JOB, id);
    if (!run) return { ok: false, reason: 'unknown_job' };
    if (run.state !== 'running') return { ok: false, reason: 'not_running' };
    if (this.#options.triggers.push(own.account, { type: 'job-stop', id })) own.put(JOB, { ...run, stopping: true });
    else this.#end(own, run, 'stopped', say('jobs.stopped_offline'));
    this.#changed(own.account);
    return { ok: true, run: shown(own.get(JOB, id)!) };
  }

  /**
   * Puts an ended run's result away on its tile, for every page of the account. A run put away
   * already stays as it is, and nobody hears of it again.
   */
  putAway(own: Records, id: string): { ok: true; run: JobRun } | { ok: false; reason: 'unknown_job' | 'not_ended' } {
    const run = own.get(JOB, id);
    if (!run) return { ok: false, reason: 'unknown_job' };
    if (run.state === 'running') return { ok: false, reason: 'not_ended' };
    if (!run.putAway) {
      own.put(JOB, { ...run, putAway: true });
      this.#changed(own.account);
    }
    return { ok: true, run: shown(own.get(JOB, id)!) };
  }

  /** What the runner reports of a job (POST /api/workspace/jobs/:id/events). */
  event(own: Records, id: string, event: JobEvent): 'ok' | 'unknown' | 'ended' | 'too_fast' {
    const run = own.get(JOB, id);
    if (!run) return 'unknown';
    if (run.state !== 'running') return 'ended';
    if ('done' in event) {
      // The runner refused because the job was changed after it was shown.
      const code = !event.ok && event.code === 'job_changed' ? 'job_changed' : null;
      this.#end(own, { ...run, progress: event.ok ? 1 : run.progress, code }, event.ok ? 'done' : 'failed', reportedJob(event.message, event.messageSaid));
    } else if ('stopped' in event) {
      this.#end(own, run, 'stopped', reportedJob(event.message, event.messageSaid) ?? say('jobs.stopped'));
    } else {
      const now = this.#now();
      const last = this.#lastProgress.get(own.account);
      if (last?.run === id && now - last.at < PROGRESS_MIN_INTERVAL_MS) return 'too_fast';
      this.#lastProgress.set(own.account, { run: id, at: now });
      own.put(JOB, { ...run, note: event.note === undefined ? run.note : cut(event.note, NOTE_MAX), progress: event.progress ?? run.progress });
      this.#options.publish(own.account);
      return 'ok';
    }
    this.#changed(own.account);
    return 'ok';
  }

  #end(own: Records, run: JobRecord, state: Exclude<JobState, 'running'>, message: Sentence | null): void {
    // The code of the runner's or the hub's sentence; a job's own words have none.
    own.put(JOB, { ...run, state, message: message?.text ?? null, ...(message?.said ? { messageSaid: message.said } : {}), endedAt: this.#iso(), stopping: false });
    this.#lastProgress.delete(own.account);
    // Of each widget's job, the last few runs stay.
    for (const old of own.all(JOB).filter((r) => r.widget === run.widget && r.job === run.job && r.state !== 'running').slice(0, -JOB_RUNS_KEPT)) own.delete(JOB, old.id);
  }

  /** Jobs that outlived their limit and the grace time without reporting their end count as failed. */
  async sweep(): Promise<void> {
    for (const { account, id } of await this.#options.records.due(JOB, this.#now())) {
      const own = await this.#options.records.of(account);
      const run = own.get(JOB, id);
      if (run?.state !== 'running' || Date.parse(endsBy(run)) > this.#now()) continue;
      const hours = run.limitMs / 3_600_000;
      this.#end(own, run, 'failed', hours >= 1 && Number.isInteger(hours) ? say('jobs.no_end_hours', { n: hours }) : say('jobs.no_end_minutes', { n: Math.round(run.limitMs / 60_000) }));
      this.#changed(account);
    }
  }

  // --- a builder's requests --------------------------------------------------------------

  /**
   * A builder's run asks the user to start a job; nothing starts. The request keeps the definition the
   * user will be shown and its digest, and the answer the builder proposes (checked by the caller;
   * null for none). The same request twice is one, while the job is unchanged; a second one with
   * another answer gives the waiting request that answer.
   */
  request(
    own: Records,
    run: string,
    widget: string,
    job: string,
    definition: JobDefinition,
    digest: string,
    input: string | null = null,
  ): { ok: true; request: string; created: boolean } | { ok: false; reason: 'too_many' } {
    const requests = own.all(JOB_REQUEST).filter((r) => r.run === run);
    const same = requests.find((r) => r.widget === widget && r.job === job && r.state === 'waiting' && r.digest === digest);
    if (same) {
      if (same.input !== input) {
        own.put(JOB_REQUEST, { ...same, input });
        this.#options.publish(own.account);
      }
      return { ok: true, request: same.id, created: false };
    }
    if (requests.length >= REQUESTS_PER_RUN) return { ok: false, reason: 'too_many' };
    const id = randomUUID();
    own.put(JOB_REQUEST, { id, run, widget, job, state: 'waiting', createdAt: this.#iso(), digest, definition, input });
    for (const old of own.all(JOB_REQUEST).slice(0, -REQUESTS_KEPT)) own.delete(JOB_REQUEST, old.id);
    this.#changed(own.account);
    return { ok: true, request: id, created: true };
  }

  /**
   * Ends the requests that wait no longer: after 24 hours, and at once
   * when the job's definition is not the one the request was made with (`current` gives the digest
   * of the job as the draft declares it now, or null when it declares no such job). Publishes `jobs`
   * when one ended.
   */
  endStaleRequests(own: Records, current: (widget: string, job: string) => string | null): void {
    let changed = false;
    for (const request of own.all(JOB_REQUEST)) {
      if (request.state !== 'waiting') continue;
      const state = Date.parse(request.createdAt) + REQUEST_TTL_MS <= this.#now() ? 'expired' : current(request.widget, request.job) !== request.digest ? 'changed' : null;
      if (!state) continue;
      own.put(JOB_REQUEST, { ...request, state });
      changed = true;
    }
    if (changed) this.#changed(own.account);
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
  requests(own: Records, titleOf: (widget: string, job: string) => string): JobRequest[] {
    return own.all(JOB_REQUEST).map(({ digest: _, ...request }) => ({ ...request, title: titleOf(request.widget, request.job) }));
  }

  /** The user answered a request that waits: started (after the job started) or "Not now". */
  answer(own: Records, id: string, state: 'started' | 'declined'): void {
    const request = own.get(JOB_REQUEST, id);
    if (request?.state !== 'waiting') return;
    own.put(JOB_REQUEST, { ...request, state });
    this.#changed(own.account);
  }

  /** The `jobs` event, and that the notices may have changed. */
  #changed(user: string): void {
    this.#options.publish(user);
    this.#options.notices?.(user);
  }

  close(): void {
    this.#rounds.close();
  }
}
