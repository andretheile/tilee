// Jobs: what a widget declares beside its refresh for work that is long, such as a first import or
// a sync that pages through years. Only the user starts one (on the page, or by
// confirming a builder's request there); the hub then sends `job-start`, and `job-stop` to stop it.
//
// - One job at a time per workspace; refresh scripts keep running meanwhile, because a job runs as a
//   user of its own, `job`, through that user's exec service, with the same reach as a
//   script and the file space, and gets exactly the secrets the job declares, whose
//   updates through BOARD_SECRETS_OUT count when it has ended, also when it failed, ran out of time
//   or was stopped; not when it never started.
// - It reports with lines of JSON on its standard output: { "progress": 0..1, "note" }, and at the
//   end { "done": true, "message" }. The runner passes on progress at most once a second and the end
//   once: POST /api/workspace/jobs/:id/events with { progress, note }, then { done: true, ok,
//   message } (ok: it exited with 0 within its limit) or { stopped: true, message }. A start the
//   runner refuses is reported the same way, as { done: true, ok: false, message }; `job-start` and
//   `job-stop` get no trigger result of their own (the hub's rule).
// - A job that a restart of the runner cut off is reported as ended at the next start: the runner
//   keeps the jobs it started in a file of its own until their end is delivered.
// - Its limit is the one it declares (at most 12 hours, 1 hour when it names none). A job that is
//   stopped or failed can be started again; what it wrote stays.
// - When it has ended, every process of `job` is ended by that user's service,
//   and every session of `job` in the database; the next job starts only after that.
// - It is told the workspace's use before it starts (BOARD_USAGE), and it is not started
//   while the workspace is over its allowance.
// - A job may ask the person one thing (`ask`, job-ask.ts). `job-start` then carries the answer as
//   `input`, which is checked here against the question widget.json has now; a start without it,
//   with a wrong one, or with one for a job that asks nothing is refused. The job gets it as
//   BOARD_JOB_INPUT, in its environment only; a job that asks nothing has no such variable.

import { answer, plain, say, type Said, type Sentence } from './said.ts';
import type { TriggerResult } from './hub.ts';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { writeFileAtomic } from './atomic.ts';
import type { Spawner, ExecChild } from './exec.ts';
import { plainSpawn } from './exec.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import { askDays, askDigestPart, ASK_TODAY_SLACK_DAYS, checkAnswer, utcDay, type JobAskRefusal } from '@tilee/rules/job-ask';
import type { JobSpec } from './manifest.ts';
import { Outbox } from './outbox.ts';
import { withoutTokens } from './process.ts';
import { HUB_ID } from './limits.ts';
import { layered } from './project-values.ts';
import type { ScriptSecrets } from './scheduler.ts';
import type { SecretRun } from './secrets.ts';

/** A note is left out when the job gave none (the hub takes a note as text only). */
/** `messageSaid`: the code of the runner's own sentence; a job's own words have none. */
export type JobEvent =
  | { progress: number; note?: string }
  | { done: true; ok: boolean; message: string; messageSaid?: Said; code?: 'job_changed' }
  | { stopped: true; message: string; messageSaid?: Said };

/**
 * What the page showed of a job, as the hub digests it: SHA-256, in
 * lower-case hex, of the JSON text {"command":…,"limit":<minutes>,"secrets":[…]} with the command
 * as the manifest has it (trimmed), the limit in whole minutes (60 when it names none) and the
 * names of its secrets without repeats, sorted. A job of a widget that names a project has the
 * project between: {"command":…,"limit":…,"project":…,
 * "secrets":[…]}, so that a job the person started cannot run as another project's user. A job
 * that asks the person something has its question first, as askDigestPart writes it:
 * {"ask":{…},"command":…}, so that an answer is never given to another question.
 */
export function jobDigest(spec: Pick<JobSpec, 'command' | 'limitMs' | 'secrets' | 'project' | 'ask'>): string {
  const limit = Math.round(spec.limitMs / 60_000);
  const secrets = [...new Set(spec.secrets)].sort();
  const text = JSON.stringify({
    ...(spec.ask ? { ask: askDigestPart(spec.ask) } : {}),
    command: spec.command,
    limit,
    ...(spec.project ? { project: spec.project } : {}),
    secrets,
  });
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Why the answer that came with a start is not taken, as the tile shows it; null when it is. */
function answerRefusal(spec: Pick<JobSpec, 'ask'>, input: unknown, now = Date.now()): Sentence | null {
  const why: JobAskRefusal | null = checkAnswer(spec.ask, input, utcDay(now), ASK_TODAY_SLACK_DAYS);
  if (!why) return null;
  const ask = spec.ask;
  const label = ask?.label ?? '';
  const given = typeof input === 'string' ? input.slice(0, 64) : '';
  switch (why) {
    case 'not_asked':
      return say('job.input_not_asked');
    case 'missing':
      return say('job.input_missing', { label });
    case 'not_a_choice':
    case 'not_a_day':
      return say('job.input_wrong', { label, input: given });
    default: {
      const days = ask?.type === 'date' ? askDays(ask, utcDay(now), ASK_TODAY_SLACK_DAYS) : { min: null, max: null };
      return why === 'too_early' ? say('job.input_too_early', { label, input: given, min: days.min ?? '' }) : say('job.input_too_late', { label, input: given, max: days.max ?? '' });
    }
  }
}

export interface JobTimings {
  /** Least time between two progress events (at most once a second). */
  progressMs: number;
  /** Between SIGTERM and SIGKILL when a job is stopped. */
  graceMs: number;
  retryMinMs: number;
  retryMaxMs: number;
}

const DEFAULT_JOB_TIMINGS: JobTimings = { progressMs: 1000, graceMs: 10_000, retryMinMs: 1000, retryMaxMs: 30_000 };

const LINE_MAX = 16 * 1024;
const NOTE_MAX = 200;
const MESSAGE_MAX = 500;
const STDERR_KEEP = 4096;

/**
 * Where a job of a widget that names a project runs: as the project's user, with its environment,
 * in its turn. `secretsOutDir` is the folder of that user's BOARD_SECRETS_OUT files (null or left
 * out: a private folder of the runner's, where the job runs as the runner itself).
 */
export interface ProjectPlace {
  spawn: Spawner;
  /** The project's place, the last layer of the environment: the platform's values win over all. */
  env: Record<string, string>;
  /** The project's settings, the first layer (project-values.ts): under the platform's and the secrets. */
  settings?: Record<string, string>;
  secretsOutDir?: string | null;
  release: () => Promise<void>;
}

interface JobsOptions {
  /** Reads a job's declaration fresh from the widget's files. */
  read: (widget: string, job: string) => Promise<JobSpec | { error: string }>;
  /** The job runs as `job`. */
  spawn?: Spawner;
  /** The environment of scripts (no token, no secret); the job's own secrets are added. */
  env: (spec?: JobSpec) => NodeJS.ProcessEnv;
  secrets: (ScriptSecrets & { beginRun(declared: readonly string[], what: Record<string, string>, outDir?: string | null): Promise<SecretRun> }) | null;
  /** In a container: where BOARD_SECRETS_OUT is made for a job (/run/board/job-out). */
  secretsOutDir?: string;
  /** Why a job is not started now (over the allowance), or null. */
  refusal: () => string | Sentence | null;
  /** Ensures the workspace's database exists before a job declaring `database: true` starts. */
  ensureDatabase?: () => Promise<{ ok: boolean; error?: string }>;
  /** Every process and database session of `job` is ended. */
  settle: () => Promise<unknown>;
  /**
   * A job of a widget that names a project runs as the project's user,
   * with the project's environment, in the project's turn (null: not a project's job; `refused`: the
   * project is not there or busy). `release` gives the turn back, ending every process of that user.
   */
  project?: (spec: JobSpec) => null | { refused: string | Sentence } | ProjectPlace;
  /** The job's own process id, which leads its session, once it runs, and when it has ended. */
  onStarted?: (pid: number, widget: string) => void;
  onEnded?: (pid: number | null, widget: string) => void;
  post: (id: string, event: JobEvent) => Promise<unknown>;
  /** Where the jobs that were started are kept until their end is delivered (the runner's state). */
  stateFile?: string;
  log: Logger;
  timings?: Partial<JobTimings>;
}

interface Running {
  id: string;
  spec: JobSpec;
  child: ExecChild | null;
  pid: number | null;
  stopRequested: boolean;
  timedOut: boolean;
  said: { message: string | null } | null;
  stderr: string;
  outbox: Outbox<JobEvent>;
  ended: Promise<void>;
  limit: ReturnType<typeof setTimeout> | null;
  force: ReturnType<typeof setTimeout> | null;
  secrets: SecretRun | null;
  project: ProjectPlace | null;
  /** The person's answer to the job's question, which it gets as BOARD_JOB_INPUT; null when it asks nothing. */
  input: string | null;
}

/** One progress line of a job, checked, or null for any other line. */
export function progressLine(line: string): { progress?: number; note?: string | null; done?: true; message?: string | null } | null {
  if (!line.trim() || line.length > LINE_MAX) return null;
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    return null;
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return null;
  const m = msg as Record<string, unknown>;
  if (m.done === true) return { done: true, message: typeof m.message === 'string' ? m.message : null };
  if (typeof m.progress === 'number' && Number.isFinite(m.progress)) {
    return { progress: Math.min(1, Math.max(0, m.progress)), note: typeof m.note === 'string' ? m.note : null };
  }
  return null;
}

export class Jobs {
  private readonly opts: JobsOptions;
  private readonly timings: JobTimings;
  private current: Running | null = null;
  /** The job that ended last, so that a repeated stop is answered. */
  private readonly endedIds: string[] = [];
  private tail: Promise<unknown> = Promise.resolve();
  private stopped = false;
  /**
   * Why no job starts any more: a settle failed, and what is left of `job` could read the next
   * job's environment and secrets. The workspace restarts (Exec.endAll takes the service for gone).
   */
  private unsettled: string | null = null;

  constructor(opts: JobsOptions) {
    this.opts = opts;
    this.timings = { ...DEFAULT_JOB_TIMINGS, ...opts.timings };
  }

  get running(): { id: string; widget: string; job: string } | null {
    return this.current ? { id: this.current.id, widget: this.current.spec.widget, job: this.current.spec.job } : null;
  }

  /**
   * The deliveries of job `id`. `secrets` finds the run's SecretRun once it has one: a progress note
   * is redacted again at send against what the job has written to BOARD_SECRETS_OUT by then, so at
   * most one read per delivery, whatever the job prints. When the file cannot be read (finish
   * removed it), against the values known.
   */
  private outbox(id: string, secrets?: () => SecretRun | null): Outbox<JobEvent> {
    return new Outbox<JobEvent>({
      send: async ([event]) => {
        const run = secrets?.() ?? null;
        if (run && 'progress' in event! && event.note) {
          await run.collect().catch(() => {});
          event = { ...event, note: run.redact(event.note).slice(0, NOTE_MAX) };
        }
        return this.opts.post(id, event!);
      },
      batch: true,
      minIntervalMs: this.timings.progressMs,
      // Only the newest progress goes; the end goes alone, after it.
      merge: (items) => {
        const end = items.find((e) => !('progress' in e));
        if (end) return [end];
        return [items[items.length - 1]!];
      },
      retryMinMs: this.timings.retryMinMs,
      retryMaxMs: this.timings.retryMaxMs,
      giveUpMs: 10 * 60_000,
      log: this.opts.log,
      what: 'job.event',
      fields: { job: id },
    });
  }

  /** `job-start`: the trigger is answered at once; the job reports through its events. */
  async start(trigger: { id: string } & Record<string, unknown>): Promise<TriggerResult> {
    const id = trigger.id;
    const widget = typeof trigger.widget === 'string' ? trigger.widget : '';
    const job = typeof trigger.job === 'string' ? trigger.job : '';
    const refuse = (message: string | Sentence, reason: string, code?: 'job_changed') => {
      this.opts.log.info('job.refused', { job: id, widget: widget.slice(0, 40), name: job.slice(0, 40), reason });
      // The page learns it from the job's end as well as from the trigger's answer, with the code of its sentence.
      const said = answer(false, typeof message === 'string' ? plain(message) : message);
      const box = this.outbox(id);
      box.push({ done: true, ...said, ...(code ? { code } : {}) });
      return said;
    };
    if (!HUB_ID.test(id)) return { ok: false, message: 'job-start needs a valid "id"' };
    if (typeof trigger.digest !== 'string') return { ok: false, message: 'job-start needs the "digest" of what the page showed' };
    if (this.stopped || this.unsettled) return refuse(say('job.restarting'), this.unsettled ? 'unsettled' : 'stopping');
    if (this.current) return refuse(say('job.running_other', { widget: this.current.spec.widget, title: this.current.spec.title }), 'job_running');
    const spec = await this.opts.read(widget, job);
    // What is wrong with the widget's job is said for its developer, as it is.
    if ('error' in spec) return refuse(spec.error, 'unknown');
    // Only what the page showed starts.
    if (trigger.digest.toLowerCase() !== jobDigest(spec)) return refuse(say('job.changed'), 'job_changed', 'job_changed');
    // The answer to its question, checked against the question widget.json has now.
    const wrong = answerRefusal(spec, trigger.input);
    if (wrong) return refuse(wrong, 'input');
    if (this.current) return refuse(say('job.running'), 'job_running');
    const over = this.opts.refusal();
    if (over) return refuse(over, 'over_allowance');
    const project = this.opts.project?.(spec) ?? null;
    if (project && 'refused' in project) return refuse(project.refused, 'project');
    const running: Running = {
      id, spec, child: null, pid: null, stopRequested: false, timedOut: false, said: null, stderr: '', outbox: this.outbox(id, () => running.secrets),
      ended: Promise.resolve(), limit: null, force: null, secrets: null, project,
      input: spec.ask && typeof trigger.input === 'string' ? trigger.input : null,
    };
    this.current = running;
    this.remember(id, true);
    // The one before must be settled before this one starts.
    running.ended = this.tail.then(() => this.run(running));
    this.tail = running.ended
      .then(() => this.opts.settle())
      .catch((error: unknown) => {
        this.unsettled = `not every process of the job before could be ended (${errorText(error)}); the workspace restarts`;
        this.opts.log.error('job.not-settled', { job: id, error: errorText(error) });
      });
    // A project's job gives its turn back after its program, apart from the
    // line of jobs: the next job of another widget never waits for the end of the project's processes.
    if (running.project) void running.ended.then(() => running.project?.release(), () => running.project?.release());
    return { ok: true, message: '' };
  }

  private redact(r: Running, text: string): string {
    return r.secrets ? r.secrets.redact(text) : this.opts.secrets ? this.opts.secrets.redact(text) : text;
  }

  private async run(r: Running): Promise<void> {
    const spec = r.spec;
    const log = this.opts.log;
    const started = Date.now();
    log.info('job.start', { job: r.id, widget: spec.widget, name: spec.job, limitMinutes: Math.round(spec.limitMs / 60_000), secrets: spec.secrets.length || undefined });
    let exit: { code: number | null; signal: NodeJS.Signals | null; error?: string };
    // Whether its program was launched: a job stopped or refused before has written nothing.
    let launched = false;
    try {
      // A job that waited behind one whose settle failed does not start.
      if (this.unsettled) throw new Error(this.unsettled);
      // A project's job writes its BOARD_SECRETS_OUT in the folder of the project's user.
      const outDir = r.project ? r.project.secretsOutDir ?? null : this.opts.secretsOutDir;
      if (spec.secrets.length && this.opts.secrets) r.secrets = await this.opts.secrets.beginRun(spec.secrets, { job: r.id, widget: spec.widget }, outDir);
      if (!r.stopRequested && spec.database && this.opts.ensureDatabase) {
        const ready = await this.opts.ensureDatabase();
        if (!ready.ok) exit = { code: null, signal: null, error: ready.error || 'the workspace database could not be started' };
        else if (r.stopRequested) exit = { code: null, signal: 'SIGTERM' };
        else {
          launched = true;
          exit = await this.launch(r);
        }
      } else if (r.stopRequested) {
        exit = { code: null, signal: 'SIGTERM' };
      } else {
        launched = true;
        exit = await this.launch(r);
      }
    } catch (error) {
      exit = { code: null, signal: null, error: errorText(error) };
    }
    if (r.limit) clearTimeout(r.limit);
    if (r.force) clearTimeout(r.force);
    const ok = !r.stopRequested && !r.timedOut && !exit.error && exit.code === 0;
    // What the job wrote to BOARD_SECRETS_OUT counts whenever its program ran, whatever its outcome.
    const updated = r.secrets ? await r.secrets.finish(launched && !exit.error).catch(() => []) : [];
    let event: JobEvent;
    if (r.stopRequested) {
      const stopped = say('job.stopped');
      event = { stopped: true, message: stopped.text, ...(stopped.said ? { messageSaid: stopped.said } : {}) };
    }
    else if (ok) event = { done: true, ok: true, message: this.redact(r, r.said?.message ?? '').slice(0, MESSAGE_MAX) };
    else {
      const how = r.timedOut ? `stopped after its limit of ${formatLimit(spec.limitMs)}`
        : exit.error ? `could not start: ${exit.error}`
        : exit.signal ? `ended by ${exit.signal}`
        : `exited with code ${exit.code}`;
      const tail = this.redact(r, r.stderr).trim().split('\n').slice(-3).join(' ').slice(-300);
      const said = r.said?.message ? this.redact(r, r.said.message) : '';
      if (said) {
        // The job's own last word, as it is, with how it ended: no code.
        event = { done: true, ok: false, message: `${said} (${how})`.slice(0, MESSAGE_MAX) };
      } else {
        // The runner's sentence, with its code when it went whole.
        const own = jobEnd(r.timedOut ? { limitMs: spec.limitMs } : exit, tail);
        const message = own.text.slice(0, MESSAGE_MAX);
        event = { done: true, ok: false, message, ...(own.said && own.text === message ? { messageSaid: own.said } : {}) };
      }
    }
    r.outbox.push(event);
    log.info('job.end', { job: r.id, widget: spec.widget, name: spec.job, ok, stopped: r.stopRequested || undefined, timedOut: r.timedOut || undefined, ms: Date.now() - started, secretsUpdated: updated.join(',') || undefined });
    this.opts.onEnded?.(r.pid, spec.widget);
    this.endedIds.push(r.id);
    if (this.endedIds.length > 50) this.endedIds.shift();
    if (this.current === r) this.current = null;
    await r.outbox.idle();
    this.remember(r.id, false);
  }

  /** The jobs started and not yet reported as ended, in the runner's own state file. */
  private started(): Array<{ id: string; at: string }> {
    if (!this.opts.stateFile) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.opts.stateFile, 'utf8')) as { started?: unknown };
      return Array.isArray(parsed.started) ? parsed.started.filter((j): j is { id: string; at: string } => !!j && typeof j.id === 'string' && HUB_ID.test(j.id)).slice(0, 50) : [];
    } catch {
      return [];
    }
  }

  private remember(id: string, started: boolean): void {
    const file = this.opts.stateFile;
    if (!file) return;
    const list = this.started().filter((j) => j.id !== id);
    if (started) list.push({ id, at: new Date().toISOString() });
    try {
      writeFileAtomic(file, `${JSON.stringify({ started: list })}\n`, { dirMode: 0o700 });
    } catch (error) {
      this.opts.log.warn('job.state-not-kept', { file, error: errorText(error) });
    }
  }

  /**
   * At the start: a job that the last run of the runner started and whose end was never delivered
   * (the container stopped or restarted meanwhile) is reported as ended now.
   */
  recover(): void {
    for (const { id } of this.started()) {
      this.opts.log.warn('job.cut-off', { job: id, reason: 'the runner restarted while it ran' });
      const box = this.outbox(id);
      box.push({ done: true, ...answer(false, say('job.restarted')) });
      void box.idle().then(() => this.remember(id, false));
    }
  }

  private launch(r: Running): Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: string }> {
    const spec = r.spec;
    return new Promise((resolve) => {
      // In three layers: the project's settings, then the platform's and the secrets, then the project's place.
      const env = withoutTokens(layered(r.project?.settings ?? {}, { ...this.opts.env(spec), ...(r.secrets?.env ?? {}), BOARD_JOB: r.id }, r.project?.env ?? {}));
      // The person's answer, only for a job that asks; never through a shell or a command line.
      delete env.BOARD_JOB_INPUT;
      if (r.input !== null) env.BOARD_JOB_INPUT = r.input;
      let child: ExecChild;
      try {
        child = (r.project?.spawn ?? this.opts.spawn ?? plainSpawn)(spec.script, spec.args, { cwd: spec.cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (error) {
        resolve({ code: null, signal: null, error: errorText(error) });
        return;
      }
      r.child = child;
      void child.started.then((pid) => {
        if (pid === null) return;
        r.pid = pid;
        this.opts.onStarted?.(pid, spec.widget);
      });
      r.limit = setTimeout(() => {
        r.timedOut = true;
        this.signal(r, 'SIGTERM');
        r.force = setTimeout(() => this.signal(r, 'SIGKILL'), this.timings.graceMs);
      }, spec.limitMs);
      let buffer = '';
      child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
        buffer += chunk;
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          this.onLine(r, buffer.slice(0, newline));
          buffer = buffer.slice(newline + 1);
        }
        if (buffer.length > LINE_MAX) buffer = '';
      });
      child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
        r.stderr = (r.stderr + chunk).slice(-STDERR_KEEP);
      });
      child.on('error', (error: NodeJS.ErrnoException) => {
        const reason =
          error.code === 'EACCES' ? 'the job is not executable (chmod +x)'
          : error.code === 'ENOENT' ? 'the job or its interpreter (#! line) was not found'
          : error.code === 'ENOEXEC' ? 'the job has no #! line'
          : error.message;
        resolve({ code: null, signal: null, error: reason });
      });
      child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
        if (child.pid) signalGroup(child.pid, 'SIGKILL');
        setTimeout(() => {
          if (buffer.trim()) this.onLine(r, buffer);
          resolve({ code, signal });
        }, 100);
      });
    });
  }

  private onLine(r: Running, line: string): void {
    const m = progressLine(line);
    if (!m) return;
    if (m.done) {
      r.said = { message: m.message ?? null };
      return;
    }
    // Redacted again when it is sent (outbox), against what the job has written by then.
    if (m.progress !== undefined) r.outbox.push({ progress: m.progress, ...(m.note ? { note: this.redact(r, m.note).slice(0, NOTE_MAX) } : {}) });
  }

  private signal(r: Running, sig: NodeJS.Signals): void {
    const pid = r.child?.pid;
    if (pid) signalGroup(pid, sig);
  }

  /** `job-stop`: the job is asked to stop, and forced after a grace period. */
  async stop(id: unknown): Promise<{ ok: boolean; message: string }> {
    const r = this.current;
    if (r && r.id === id) {
      r.stopRequested = true;
      this.opts.log.info('job.stopping', { job: r.id, widget: r.spec.widget });
      this.signal(r, 'SIGTERM');
      r.force ??= setTimeout(() => this.signal(r, 'SIGKILL'), this.timings.graceMs);
      return { ok: true, message: '' };
    }
    if (typeof id === 'string' && this.endedIds.includes(id)) return { ok: true, message: 'the job had already ended' };
    return { ok: false, message: 'no such job is running in this workspace' };
  }

  /** The runner is shutting down: a running job ends as failed, and says why. */
  async shutdown(): Promise<void> {
    this.stopped = true;
    const r = this.current;
    if (!r) return;
    this.signal(r, 'SIGTERM');
    r.force ??= setTimeout(() => this.signal(r, 'SIGKILL'), Math.min(this.timings.graceMs, 5000));
    r.stderr = `${r.stderr}\nThe workspace restarted while the job ran; start it again.`;
    await r.ended;
  }
}

/** Why a job ended, as the runner says it when the job said nothing itself. */
function jobEnd(how: { limitMs: number } | { error?: string; signal: NodeJS.Signals | null; code: number | null }, tail: string): Sentence {
  const output: Record<string, string> = tail ? { output: tail } : {};
  if ('limitMs' in how) {
    const hours = how.limitMs % 3_600_000 === 0;
    const n = hours ? how.limitMs / 3_600_000 : Math.round(how.limitMs / 60_000);
    return say(hours ? (tail ? 'job.limit_hours_output' : 'job.limit_hours') : tail ? 'job.limit_minutes_output' : 'job.limit_minutes', { n, ...output });
  }
  if (how.error) return say(tail ? 'job.could_not_start_output' : 'job.could_not_start', { error: how.error, ...output });
  if (how.signal) return say(tail ? 'job.signal_output' : 'job.signal', { signal: how.signal, ...output });
  return say(tail ? 'job.exit_output' : 'job.exit', { code: String(how.code), ...output });
}

function formatLimit(ms: number): string {
  return ms % 3_600_000 === 0 ? `${ms / 3_600_000} h` : `${Math.round(ms / 60_000)} min`;
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // ESRCH: gone already.
  }
}
