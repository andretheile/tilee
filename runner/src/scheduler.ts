// Runs refresh scripts on their schedules: first run right after a script
// appears, then at its interval; never two runs of one widget at once; at most 2 handed on at a time,
// which the runner's launcher runs one after another (the one turn of `script`,
// app.ts); 60 seconds per run. It uses the global timers and Date.now(), so tests drive it with fake
// time.
// A script gets exactly the secrets its widget declares, and what it writes to BOARD_SECRETS_OUT is
// applied after every run that started, whatever its outcome; its error output is redacted before it
// becomes the status message. A script that declares that it writes the file space ("files": true)
// is not started while the workspace is over its allowance; its status says why.
// A script with a refresh window (rules/refresh-window.ts) runs at the window's interval during its
// hours in the account's time zone, which the hub tells, until the script ends the window for the
// day (endWindow, `bin/board window end`); when it ended is reported with its status and seeded back.
// A script that fails run after run is reported with how many times in a row and since when, which is
// seeded back too, so that a restart of the runner does not count anew.
// Each script gets that zone as BOARD_TIME_ZONE, and the account's language as BOARD_LANGUAGE.
// When the person enters a secret, the scripts that declare it run at once (secretEntered), in the same
// queue and within the same limits as the scheduled ones; `retrying` says so in their status meanwhile.
// A script of a widget whose project lacks a required setting is not started either (the refusal
// says so, `waits`): that is no failure of the script, and its status keeps no outcome of a run.

import { plain, say, type Said, type Sentence } from './said.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import type { RefreshState } from './hub.ts';
import { isProblem, type RefreshEntry, type RefreshSpec } from './manifest.ts';
import { SCRIPT_OUTPUT_MAX } from '@tilee/rules/tile-script';
import { nextRefresh, windowOn, windowOpen } from '@tilee/rules/refresh-window';
import type { Launch, ScriptExit, ScriptHandle } from './process.ts';
import type { SecretRun } from './secrets.ts';

/** What the scheduler needs of the secrets store (secrets.ts). */
export interface ScriptSecrets {
  beginRun(declared: readonly string[], what: Record<string, string>, outDir?: string | null): Promise<SecretRun>;
  /** Every stored value replaced by its name. */
  redact(text: string): string;
}

/** A result of one of the runner's sentences. */
function fromSentence(ok: boolean, sentence: { text: string; said: Said | null }): RunResult {
  return { ok, message: sentence.text, ...(sentence.said ? { messageSaid: sentence.said } : {}) };
}

interface RunResult {
  ok: boolean;
  message: string;
  /** The code of `message` where it is the runner's sentence, not the script's output. */
  messageSaid?: Said;
}

interface Record_ {
  /** Null for a record taken from the hub's stored status at the start (seed): its command is not known, and taken for the current one. */
  command: string | null;
  lastRun: number | null;
  lastSuccess: number | null;
  /** Null: it was not started because it waits for the person (a required setting of its project). */
  ok: boolean | null;
  message: string;
  messageSaid: Said | null;
  /** The end of what it printed, for a tile that shows it; empty for every other. */
  output: string;
  /** Declared secrets that were not set for that run. */
  missing: string[];
  /** How many runs in a row failed, that one among them, and when the first started; null when that one did not fail or did not start. */
  failing: { times: number; since: number } | null;
}

interface Entry {
  entry: RefreshEntry;
  nextRun: number | null;
  queued: boolean;
  running: ScriptHandle | null;
  waiters: Array<(result: RunResult) => void>;
  /** A secret it declares changed since the run that is going began. */
  outdated: boolean;
  /** Those who asked for a run since then: the next run answers them. */
  nextWaiters: Array<(result: RunResult) => void>;
}

interface SchedulerOptions {
  launch: Launch;
  log: Logger;
  /** Called whenever the status of any widget changed; the runner uploads it. */
  onStatus: () => void;
  timeLimitMs?: number;
  maxConcurrent?: number;
  /** The widgets' secrets; without it a script gets no secrets. */
  secrets?: ScriptSecrets;
  /**
   * The folder of the script's BOARD_SECRETS_OUT when it is not the store's own (a script of a
   * widget that names a project: its user's folder); undefined for the store's own.
   */
  secretsOutDir?: (spec: RefreshSpec) => string | null | undefined;
  /**
   * Why this script is not started now, or null. `waits`: it waits for the person (a required setting
   * of its project), which is no failure; `why` is the log's word for it, never a value.
   */
  refusal?: (spec: RefreshSpec) => string | Sentence | Waiting | null;
  /** Ensures the workspace's database exists before a script declaring `database: true` starts. */
  ensureDatabase?: () => Promise<{ ok: boolean; error?: string }>;
}

/** A script that is not started because it waits for the person: no failure of it. */
export interface Waiting {
  waits: Sentence;
  why: string;
}

const MESSAGE_LIMIT = 500;

function tail(text: string, limit = MESSAGE_LIMIT): string {
  const trimmed = text.trim();
  return trimmed.length <= limit ? trimmed : trimmed.slice(-limit);
}

/** The count of failures the hub kept, as it answers it; null when it is none. */
function failingOf(raw: RefreshState['failing']): Record_['failing'] {
  const since = raw ? Date.parse(raw.since) : NaN;
  return raw && Number.isSafeInteger(raw.times) && raw.times > 0 && Number.isFinite(since) ? { times: raw.times, since } : null;
}

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

export class RefreshScheduler {
  private readonly opts: Required<Omit<SchedulerOptions, 'secrets' | 'secretsOutDir' | 'refusal' | 'ensureDatabase'>> & Pick<SchedulerOptions, 'secrets' | 'secretsOutDir' | 'refusal' | 'ensureDatabase'>;
  private readonly entries = new Map<string, Entry>();
  /** Outcome of the last run per widget, kept when a widget disappears for a moment during an edit. */
  private readonly records = new Map<string, Record_>();
  private readonly queue: string[] = [];
  private running = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private started = false;
  /** While the runner is ready to sleep, nothing new starts. */
  private paused = false;
  /** The account's time zone, in which the windows are (the hub's word; UTC until it has said). */
  private zone = 'UTC';
  /** The account's language (the hub's word; English until it has said, as for an account that never chose one). */
  private words = 'en';
  /** When each script last ended its window, kept when a widget disappears for a moment, as its record. */
  private readonly ended = new Map<string, number>();
  /**
   * The scripts that run again because the person entered a secret they declare: `due` until that run
   * starts, `running` until it ends. Kept when a widget disappears for a moment, as its record.
   */
  private readonly retries = new Map<string, 'due' | 'running'>();

  constructor(opts: SchedulerOptions) {
    this.opts = { ...opts, timeLimitMs: opts.timeLimitMs ?? 60_000, maxConcurrent: opts.maxConcurrent ?? 2 };
  }

  /** Number of scripts running right now. */
  get active(): number {
    return this.running;
  }

  start(): void {
    this.started = true;
    this.tick();
  }

  /**
   * Replaces the set of widgets with refresh scripts. `unreadable` names widgets whose manifest
   * could not be read right now; they keep their current settings.
   */
  sync(entries: Map<string, RefreshEntry>, unreadable: ReadonlySet<string> = new Set()): void {
    if (this.stopped) return;
    let changed = false;
    for (const [name, current] of [...this.entries]) {
      if (!entries.has(name) && !unreadable.has(name)) {
        this.entries.delete(name);
        this.unqueue(name, current);
        if (!current.running) this.release(current, `widget "${name}" no longer has a refresh script`);
        changed = true;
      }
    }
    const now = Date.now();
    for (const [name, entry] of entries) {
      const current = this.entries.get(name);
      if (current && sameEntry(current.entry, entry)) continue;
      changed = true;
      const next = isProblem(entry) ? null : this.firstRun(name, entry, now);
      if (current) {
        current.entry = entry;
        current.nextRun = current.running ? current.nextRun : next;
        if (isProblem(entry)) {
          this.unqueue(name, current);
          if (!current.running) this.release(current, entry.error);
        }
      } else {
        this.entries.set(name, { entry, nextRun: next, queued: false, running: null, waiters: [], outdated: false, nextWaiters: [] });
      }
    }
    if (changed) {
      this.opts.onStatus();
      this.tick();
    }
  }

  /** When a widget that (re)appears should run: now if it never ran with this command or is to run again, else on its interval. */
  private firstRun(name: string, spec: RefreshSpec, now: number): number {
    if (this.retries.get(name) === 'due') return now;
    const record = this.records.get(name);
    if (!record || (record.command !== null && record.command !== spec.command) || record.lastRun === null) return now;
    return Math.max(now, this.after(name, spec, record.lastRun));
  }

  /** The run after one that started at `last`: its interval, or its window's (rules/refresh-window.ts). */
  private after(name: string, spec: RefreshSpec, last: number): number {
    return nextRefresh(last, spec.everyMs, spec.window, this.zone, this.ended.get(name) ?? null);
  }

  /** The schedules of the scripts that wait, anew: their windows or their ends changed. */
  private reschedule(): void {
    const now = Date.now();
    for (const [name, entry] of this.entries) {
      if (!isProblem(entry.entry) && entry.entry.window && !entry.running && !entry.queued) entry.nextRun = this.firstRun(name, entry.entry, now);
    }
    this.opts.onStatus();
    this.tick();
  }

  /**
   * The account's time zone as an IANA name, which every script of a widget gets as BOARD_TIME_ZONE
   * (the hub's word, learned at the start and with every report of the scripts' runs; UTC until it
   * has said, as the hub's own when the person never chose one).
   */
  get timeZone(): string {
    return this.zone;
  }

  /** The account's time zone, as the hub says it; a change moves the windows. */
  setTimeZone(timeZone: string | null): void {
    if (!timeZone || timeZone === this.zone) return;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone });
    } catch {
      return;
    }
    this.zone = timeZone;
    this.reschedule();
  }

  /** The account's language, which every script of a widget gets as BOARD_LANGUAGE (`en`, `de`). */
  get language(): string {
    return this.words;
  }

  /** The account's language, as the hub says it. */
  setLanguage(language: string | null): void {
    if (language) this.words = language;
  }

  /**
   * `bin/board window end` from a widget's refresh script: what it waited for came, so its window is
   * over for today and its own interval holds until tomorrow's. Only while the window is open.
   */
  endWindow(name: string): { ok: true; already: boolean; until: string } | { ok: false; code: 'no_window' | 'not_open'; message: string } {
    const entry = this.entries.get(name);
    if (!entry || isProblem(entry.entry) || !entry.entry.window) return { ok: false, code: 'no_window', message: `widget "${name}" has no refresh window ("refresh.window" in its widget.json)` };
    const window = entry.entry.window;
    const now = Date.now();
    const { start, end } = windowOn(now, window, this.zone);
    const until = new Date(end).toISOString();
    const ended = this.ended.get(name) ?? null;
    if (ended !== null && ended >= start && now < end) return { ok: true, already: true, until };
    if (!windowOpen(now, window, this.zone, ended)) {
      return { ok: false, code: 'not_open', message: `the window of widget "${name}" is not open now: it is from ${window.from} to ${window.until} (${this.zone})` };
    }
    this.ended.set(name, now);
    this.opts.log.info('refresh.window-ended', { widget: name });
    this.reschedule();
    return { ok: true, already: false, until };
  }

  /**
   * The last runs the hub kept from before this start, so that a
   * script runs at the start only when its time has passed (a workspace that slept starts again often).
   * Fills in only what this runner has not run itself; a script that has not run yet is scheduled anew.
   */
  seed(statuses: Readonly<Record<string, RefreshState>>): void {
    const now = Date.now();
    let changed = false;
    for (const [name, s] of Object.entries(statuses)) {
      const ended = s.windowEnded ? Date.parse(s.windowEnded) : NaN;
      if (!this.ended.has(name) && Number.isFinite(ended)) this.ended.set(name, ended);
      if (this.records.has(name)) continue;
      // The runner stopped before the run a new secret asked for.
      if (s.retrying) this.retries.set(name, 'due');
      const lastRun = s.lastRun ? Date.parse(s.lastRun) : NaN;
      if (!Number.isFinite(lastRun)) continue;
      const lastSuccess = s.lastSuccess ? Date.parse(s.lastSuccess) : NaN;
      this.records.set(name, {
        command: null,
        lastRun,
        lastSuccess: Number.isFinite(lastSuccess) ? lastSuccess : null,
        ok: s.ok === true,
        message: typeof s.message === 'string' ? s.message : '',
        messageSaid: s.messageSaid ?? null,
        output: typeof s.output === 'string' ? s.output : '',
        missing: s.missingSecrets ?? [],
        failing: failingOf(s.failing),
      });
      const entry = this.entries.get(name);
      if (entry && !entry.running && !entry.queued && !isProblem(entry.entry)) entry.nextRun = this.firstRun(name, entry.entry, now);
      changed = true;
    }
    if (changed) {
      this.opts.onStatus();
      this.tick();
    }
  }

  /**
   * Why the runner may not sleep now as far as refresh scripts go: one
   * runs, waits for its turn, or is due; or they have not started yet. Null when none of these.
   */
  busy(): string | null {
    if (this.running > 0) return 'a refresh script runs';
    if (this.queue.length > 0) return 'a refresh script waits for its turn';
    if (!this.started) return 'the refresh scripts have not started yet';
    const now = Date.now();
    for (const entry of this.entries.values()) if (!isProblem(entry.entry) && entry.nextRun !== null && entry.nextRun <= now) return 'a refresh script is due';
    return null;
  }

  /** Ready to sleep, nothing new starts; a run on request (runNow) still does. */
  pause(): void {
    this.paused = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** Not stopped after all: the schedules go on, what is due first. */
  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.tick();
  }

  private unqueue(name: string, entry: Entry): void {
    entry.queued = false;
    const i = this.queue.indexOf(name);
    if (i >= 0) this.queue.splice(i, 1);
  }

  /** Answers everyone waiting for a run that will not happen. */
  private release(entry: Entry, message: string): void {
    for (const resolve of [...entry.waiters.splice(0), ...entry.nextWaiters.splice(0)]) resolve({ ok: false, message });
  }

  /**
   * Runs a widget's script now (a `refresh` trigger). Joins a run that is already going, unless a
   * secret it declares changed since that one began: then it runs once more after it.
   */
  runNow(name: string): Promise<RunResult> {
    const entry = this.entries.get(name);
    if (this.stopped) return Promise.resolve({ ok: false, message: 'the runner is shutting down' });
    if (!entry) return Promise.resolve({ ok: false, message: `widget "${name}" has no refresh script` });
    if (isProblem(entry.entry)) return Promise.resolve({ ok: false, message: entry.entry.error });
    const result = new Promise<RunResult>((resolve) => (entry.running && entry.outdated ? entry.nextWaiters : entry.waiters).push(resolve));
    if (!entry.running) {
      if (entry.queued) this.unqueue(name, entry);
      entry.queued = true;
      this.queue.unshift(name); // ahead of scheduled runs: someone is waiting for it
      this.pump();
    }
    return result;
  }

  /** The person changed the widget's script: it runs now. A run that is going has the old one, so the new one runs after it. */
  scriptChanged(name: string): void {
    const entry = this.entries.get(name);
    if (!entry) return;
    if (entry.running) entry.outdated = true;
    void this.runNow(name);
  }

  /** The values of these secrets changed, whoever stored them: a run that is going may have the ones from before. */
  secretsChanged(names: readonly string[]): void {
    for (const entry of this.entries.values()) {
      if (entry.running && !isProblem(entry.entry) && entry.entry.secrets.some((s) => names.includes(s))) entry.outdated = true;
    }
  }

  /**
   * The person entered the secret `name`: every script that declares it is due now. One that is
   * running got the values from before, and runs once more when it has ended.
   */
  secretEntered(name: string): void {
    if (this.stopped) return;
    const now = Date.now();
    let changed = false;
    for (const [widget, entry] of this.entries) {
      if (isProblem(entry.entry) || !entry.entry.secrets.includes(name)) continue;
      this.retries.set(widget, 'due');
      if (!entry.running) entry.nextRun = now;
      changed = true;
    }
    if (!changed) return;
    this.opts.onStatus();
    this.tick();
  }

  status(): Record<string, RefreshState> {
    const out: Record<string, RefreshState> = {};
    for (const [name, entry] of this.entries) {
      const record = this.records.get(name);
      const same = record && (record.command === null || record.command === entry.entry.command);
      if (isProblem(entry.entry)) {
        out[name] = {
          ok: false,
          lastRun: same ? iso(record.lastRun) : null,
          lastSuccess: same ? iso(record.lastSuccess) : null,
          nextRun: null,
          message: tail(entry.entry.error),
        };
        continue;
      }
      // A script that has not run yet (with this command) is reported with ok and lastRun null.
      const ended = entry.entry.window ? this.ended.get(name) : undefined;
      out[name] = {
        ok: same ? record.ok : null,
        lastRun: same ? iso(record.lastRun) : null,
        lastSuccess: same ? iso(record.lastSuccess) : null,
        nextRun: iso(entry.nextRun),
        message: same ? record.message : '',
        ...(same && record.messageSaid ? { messageSaid: record.messageSaid } : {}),
        ...(same && record.output ? { output: record.output } : {}),
        ...(same && record.missing.length ? { missingSecrets: record.missing } : {}),
        ...(ended !== undefined ? { windowEnded: new Date(ended).toISOString() } : {}),
        ...(same && record.failing ? { failing: { times: record.failing.times, since: new Date(record.failing.since).toISOString() } } : {}),
        ...(this.retries.has(name) ? { retrying: true } : {}),
      };
    }
    return out;
  }

  /** Stops scheduling, stops running scripts and waits for them to end. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.queue.length = 0;
    const running: Promise<unknown>[] = [];
    for (const entry of this.entries.values()) {
      if (entry.running) {
        running.push(entry.running.done);
        entry.running.kill();
      } else {
        this.release(entry, 'the runner is shutting down');
      }
    }
    await Promise.all(running);
  }

  private tick(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.stopped || !this.started || this.paused) return;
    const now = Date.now();
    let earliest = Infinity;
    for (const [name, entry] of this.entries) {
      if (entry.running || entry.queued || entry.nextRun === null) continue;
      if (entry.nextRun <= now) {
        entry.queued = true;
        this.queue.push(name);
      } else {
        earliest = Math.min(earliest, entry.nextRun);
      }
    }
    this.pump();
    if (earliest !== Infinity) {
      // Timers are limited to about 24.8 days; a long interval just wakes up early and re-arms.
      this.timer = setTimeout(() => this.tick(), Math.min(earliest - now, 2 ** 31 - 1));
    }
  }

  private pump(): void {
    while (!this.stopped && !this.paused && this.running < this.opts.maxConcurrent && this.queue.length > 0) {
      const name = this.queue.shift() as string;
      const entry = this.entries.get(name);
      if (!entry || entry.running || isProblem(entry.entry)) {
        if (entry) entry.queued = false;
        continue;
      }
      entry.queued = false;
      this.launch(name, entry, entry.entry);
    }
  }

  private launch(name: string, entry: Entry, spec: RefreshSpec): void {
    const { log, timeLimitMs } = this.opts;
    const store = this.opts.secrets;
    const startedAt = Date.now();
    this.running += 1;
    entry.outdated = false;
    if (this.retries.has(name)) this.retries.set(name, 'running');
    let timedOut = false;
    let stopRequested = false;
    let child: ScriptHandle | null = null;
    log.info('refresh.start', { widget: name, command: spec.command, secrets: spec.secrets.length || undefined });

    // The script's secrets first, then the script.
    const started = (async (): Promise<{ exit: ScriptExit; secrets: SecretRun | null; refused?: Sentence; waiting?: Waiting }> => {
      const said = this.opts.refusal?.(spec);
      const waiting = said && typeof said === 'object' && 'waits' in said ? said : undefined;
      const refused: Sentence | null | undefined = waiting ? waiting.waits : typeof said === 'string' ? plain(said) : (said as Sentence | null | undefined);
      if (refused) return { exit: { code: null, signal: null, stderr: '', error: refused.text }, secrets: null, refused, ...(waiting ? { waiting } : {}) };
      let secrets: SecretRun | null = null;
      if (spec.secrets.length && store) {
        try {
          secrets = await store.beginRun(spec.secrets, { widget: name }, this.opts.secretsOutDir?.(spec));
        } catch (error) {
          return { exit: { code: null, signal: null, stderr: '', error: `its secrets could not be prepared (${(error as NodeJS.ErrnoException).code ?? errorText(error)})` }, secrets: null };
        }
      }
      if (spec.database && this.opts.ensureDatabase) {
        const ready = await this.opts.ensureDatabase();
        if (!ready.ok) {
          await secrets?.finish(false);
          return { exit: { code: null, signal: null, stderr: '', error: ready.error || 'the workspace database could not be started' }, secrets: null };
        }
      }
      if (stopRequested) {
        await secrets?.finish(false);
        return { exit: { code: null, signal: 'SIGTERM', stderr: '' }, secrets: null };
      }
      child = this.opts.launch(spec, { ...secrets?.env, BOARD_TIME_ZONE: this.zone, BOARD_LANGUAGE: this.words });
      return { exit: await child.done, secrets };
    })();
    const limit = setTimeout(() => {
      timedOut = true;
      handle.kill();
    }, timeLimitMs);

    const settled = started.then(async ({ exit, secrets, refused, waiting }) => {
      clearTimeout(limit);
      const finishedAt = Date.now();
      const ok = !timedOut && !exit.error && exit.code === 0;
      // What the script wrote to BOARD_SECRETS_OUT counts after every run that started, also one that
      // failed or was stopped: a sign-in the service renewed meanwhile is kept. A script that could not
      // be launched (exit.error) wrote nothing.
      const updated = secrets ? await secrets.finish(!exit.error) : [];
      const missing = secrets ? secrets.missing : store ? [] : [...spec.secrets];
      const redact = (text: string) => (secrets ? secrets.redact(text) : store ? store.redact(text) : text);
      let message = '';
      // The runner's own sentence has its code; the script's output has none.
      let messageSaid: Said | null = null;
      if (refused) {
        const said = say('refresh.not_started', { reason: refused });
        message = tail(said.text);
        messageSaid = message === said.text ? said.said : null;
        if (waiting) log.info('refresh.not-started', { widget: name, reason: waiting.why });
        else log.warn('refresh.not-started', { widget: name, reason: 'over the allowance' });
      } else if (!ok) {
        const reason =
          timedOut ? say('refresh.time_limit', { n: Math.round(timeLimitMs / 1000) })
          : exit.error ? say('refresh.could_not_start', { error: exit.error })
          : exit.signal ? say('refresh.signal', { signal: exit.signal })
          : say('refresh.exit', { code: String(exit.code) });
        // Redacted before the tail is taken, so that the tail cannot begin inside a value.
        const stderr = tail(redact(exit.stderr), MESSAGE_LIMIT);
        message = stderr ? (timedOut ? tail(`${stderr}\n(${reason.text})`) : stderr) : reason.text;
        if (!stderr) messageSaid = reason.said;
      }
      const last = this.records.get(name);
      const previous = last && (last.command === spec.command || last.command === null) ? last : null;
      const record: Record_ = {
        command: spec.command,
        lastRun: startedAt,
        lastSuccess: ok ? startedAt : (previous?.lastSuccess ?? null),
        // A script that waits for the person did not run: no outcome, so no failure of it.
        ok: waiting ? null : ok,
        message,
        messageSaid,
        // One that did not start printed nothing: the tile goes on showing what the last run printed.
        output: refused || exit.error ? (previous?.output ?? '') : tail(redact(exit.stdout ?? ''), SCRIPT_OUTPUT_MAX),
        missing,
        // A script that was not started did not fail, whatever kept it.
        failing: ok || refused ? null : { times: (previous?.failing?.times ?? 0) + 1, since: previous?.failing?.since ?? startedAt },
      };
      this.records.set(name, record);
      this.running -= 1;
      entry.running = null;
      if (this.retries.get(name) === 'running') this.retries.delete(name);
      // The schedule follows the start time; a run that overran its slot waits a full interval.
      const current = entry.entry;
      if (!isProblem(current)) {
        const next = this.after(name, current, startedAt);
        entry.nextRun = next > finishedAt ? next : this.after(name, current, finishedAt);
        if (current.command !== spec.command) entry.nextRun = finishedAt; // settings changed while it ran
        if (this.retries.get(name) === 'due') entry.nextRun = finishedAt; // a secret was entered while it ran
      }
      const fields = { widget: name, ok, ms: finishedAt - startedAt, nextRun: iso(entry.nextRun) ?? undefined, missingSecrets: missing.join(',') || undefined };
      if (ok) log.info('refresh.done', fields);
      else if (!waiting) log.warn('refresh.failed', { ...fields, reason: message.split('\n').pop()?.slice(0, 200) });
      if (updated.length) log.info('refresh.secrets-updated', { widget: name, names: updated.join(',') });
      const answer: RunResult = ok && missing.length
        ? fromSentence(ok, say(missing.length === 1 ? 'refresh.missing_one' : 'refresh.missing_many', { names: missing.join(', ') }))
        : { ok, message, ...(messageSaid ? { messageSaid } : {}) };
      const waiters = entry.waiters.splice(0);
      for (const resolve of waiters) resolve(answer);
      if (entry.nextWaiters.length) {
        if (this.stopped) this.release(entry, 'the runner is shutting down');
        else if (this.entries.get(name) !== entry || isProblem(entry.entry)) this.release(entry, `widget "${name}" no longer has a refresh script`);
        else {
          entry.waiters.push(...entry.nextWaiters.splice(0));
          entry.queued = true;
          this.queue.unshift(name);
        }
      }
      if (this.stopped) return exit;
      this.opts.onStatus();
      this.tick();
      return exit;
    });
    const handle: ScriptHandle = {
      done: settled,
      kill: () => {
        stopRequested = true;
        child?.kill();
      },
    };
    entry.running = handle;
  }
}

function sameEntry(a: RefreshEntry, b: RefreshEntry): boolean {
  if (isProblem(a) || isProblem(b)) {
    return isProblem(a) && isProblem(b) && a.command === b.command && a.error === b.error;
  }
  const window = (w: RefreshSpec['window']) => (w ? `${w.from}-${w.until}/${w.every}` : '');
  return a.command === b.command && a.everyMs === b.everyMs && a.script === b.script && a.secrets.join(',') === b.secrets.join(',') && a.files === b.files && a.database === b.database && window(a.window) === window(b.window);
}
