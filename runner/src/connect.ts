// Connecting a service: a widget's connect script, started only when the user
// presses "Connect" on the page (the `connect-start` trigger), never on a schedule and never in a run.
//
// The flow is the guided sign-in's (login.ts) with a script in place of a CLI: the script
// speaks lines of JSON on standard output,
//
//   { "step": "link", "url", "note" }        open this https address (the page shows its host)
//   { "step": "need-code", "label" }         the script waits for one pasted line on standard input
//   { "step": "done", "ok", "message" }      it is over
//
// and the runner passes each on as a step. The pasted value travels encrypted for a one-time key, as
// the sign-in code does (CodeRequests), and is written to the script as one line. The script gets
// its declared secrets and BOARD_SECRETS_OUT; what it wrote there is applied only when it said
// `done` with ok true and exited with 0 (unlike a refresh script's or a job's, which counts after any
// run: a connection that failed changed nothing, and the sign-in stored before stays whole). Ten
// minutes in all, then it is stopped; cancel stops it too.
//
// A link only has to be https: there is no list of hosts, because the script belongs to the user's
// own widget. Everything else a script says (note, label, message, its error output) is redacted
// before it leaves the runner; the link itself is passed as it is, since a flow may need a declared
// value in it (an OAuth client id), and the log names only its host.

import { answer, byDuration, plain, say, type Sentence } from './said.ts';
import { plainSpawn, type ExecChild, type Spawner } from './exec.ts';
import type { ConnectStep, TriggerResult } from './hub.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import { CodeError, CodeRequests, MAX_CODE_ATTEMPTS, type EncryptedCode } from './login-crypto.ts';
import type { ConnectSpec } from './manifest.ts';
import { withoutTokens } from './process.ts';
import type { ScriptSecrets } from './scheduler.ts';
import type { SecretRun } from './secrets.ts';

export interface ConnectTimings {
  /** A connection ends by itself after 10 minutes. */
  limitMs: number;
  /** Between SIGTERM and SIGKILL. */
  graceMs: number;
}

export const DEFAULT_CONNECT_TIMINGS: ConnectTimings = { limitMs: 10 * 60_000, graceMs: 2000 };

const LINE_MAX = 16 * 1024;
const URL_MAX = 4096;
const NOTE_MAX = 300;
const LABEL_MAX = 120;
const MESSAGE_MAX = 500;
const STDERR_KEEP = 4096;
/** The longest pasted line the runner writes to a script (an OAuth code, or the address it came back to). */
const MAX_PASTE_LENGTH = 2000;

type EndReason = 'connected' | 'script-failed' | 'cancelled' | 'time-limit' | 'not-https' | 'code-unreadable' | 'could-not-start' | 'runner-stopping';

/** One pasted line: no control characters, so it can never end the line early or carry a key. */
function checkPasted(text: string): string {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > MAX_PASTE_LENGTH || /[\x00-\x1f\x7f]/.test(trimmed)) throw new CodeError('the pasted text has characters a code never has');
  return trimmed;
}

/** A text field of a step: a string, cut to `max`, redacted; null when absent. */
function textField(value: unknown, max: number, redact: (t: string) => string): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return redact(value.trim()).slice(0, max);
}

interface ConnectSessionOptions {
  id: string;
  spec: ConnectSpec;
  /** The environment of refresh scripts, without secrets and without any token (a project's settings first in it). */
  env: NodeJS.ProcessEnv;
  /** A project's place, over the secrets: the platform's values win (project-values.ts, layered). */
  place?: Record<string, string>;
  /** The script runs as `script`. */
  spawn?: Spawner;
  /** The script's own process id, which leads its session, once it runs. */
  onStarted?: (pid: number) => void;
  /** The widget's secrets; without it the script gets no secrets. */
  secrets: ScriptSecrets | null;
  /**
   * The folder of its BOARD_SECRETS_OUT when it is not the store's own (a connect script of a widget
   * that names a project: that user's folder; null: a private folder of the runner's).
   */
  secretsOutDir?: string | null;
  /**
   * The turn of `script` it shares with the refresh scripts (ScriptSlot,
   * asked as urgent), given back when the script has ended. Without it the script starts at once.
   */
  turn?: () => Promise<() => Promise<void>>;
  /** Delivers a step to the hub, in order. */
  send: (step: ConnectStep) => void;
  log: Logger;
  timings?: Partial<ConnectTimings>;
}

type Phase = 'starting' | 'running' | 'need-code' | 'ended';

export class ConnectSession {
  readonly id: string;
  readonly widget: string;
  /** Resolves with the outcome once `done` was sent. */
  readonly ended: Promise<{ ok: boolean; reason: EndReason; updated: string[] }>;
  private readonly opts: ConnectSessionOptions;
  private readonly timings: ConnectTimings;
  private readonly codes = new CodeRequests();
  private phase: Phase = 'starting';
  private child: ExecChild | null = null;
  private exited = false;
  private run: SecretRun | null = null;
  private label: string | null = null;
  private giveBack: (() => Promise<void>) | null = null;
  private said: { ok: boolean; message: string | null } | null = null;
  private stderr = '';
  private readonly timers: Array<ReturnType<typeof setTimeout>> = [];
  private resolveEnded!: (v: { ok: boolean; reason: EndReason; updated: string[] }) => void;

  constructor(opts: ConnectSessionOptions) {
    this.opts = opts;
    this.id = opts.id;
    this.widget = opts.spec.widget;
    this.timings = { ...DEFAULT_CONNECT_TIMINGS, ...opts.timings };
    this.ended = new Promise((resolve) => {
      this.resolveEnded = resolve;
    });
  }

  get active(): boolean {
    return this.phase !== 'ended';
  }

  private redact = (text: string): string => (this.run ? this.run.redact(text) : this.opts.secrets ? this.opts.secrets.redact(text) : text);

  start(): void {
    const { spec, log } = this.opts;
    log.info('connect.start', { connect: this.id, widget: spec.widget, secrets: spec.secrets.length || undefined });
    this.timers.push(
      setTimeout(() => {
        const limit = byDuration(this.timings.limitMs);
        void this.stopWith(false, 'time-limit', say(limit.unit === 'minutes' ? 'connect.time_limit_minutes' : 'connect.time_limit_seconds', { n: limit.n }));
      }, this.timings.limitMs),
    );
    void this.launch().catch((error: unknown) => {
      void this.release();
      void this.finish(false, 'could-not-start', say('connect.launch_failed', { error: errorText(error).slice(0, 200) }));
    });
  }

  /** Gives the turn of `script` back, once; every process of `script` is ended before the next script. */
  private async release(): Promise<void> {
    const giveBack = this.giveBack;
    this.giveBack = null;
    await giveBack?.();
  }

  private async launch(): Promise<void> {
    const { spec } = this.opts;
    // A refresh script that runs now finishes first (at most its 60 seconds); the time limit of the
    // connection counts the wait.
    if (this.opts.turn) {
      this.giveBack = await this.opts.turn();
      if (this.phase === 'ended') {
        await this.release();
        return;
      }
    }
    if (spec.secrets.length && this.opts.secrets) this.run = await this.opts.secrets.beginRun(spec.secrets, { connect: this.id, widget: spec.widget }, this.opts.secretsOutDir);
    if (this.phase === 'ended') {
      await this.run?.finish(false);
      await this.release();
      return;
    }
    const env = withoutTokens({ ...this.opts.env, ...(this.run?.env ?? {}), ...(this.opts.place ?? {}) });
    const child = (this.opts.spawn ?? plainSpawn)(spec.script, spec.args, { cwd: spec.cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    void child.started.then((pid) => {
      if (pid !== null) this.opts.onStarted?.(pid);
    });
    this.phase = 'running';
    child.stdin?.on('error', () => {});
    let buffer = '';
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        this.onLine(line);
      }
      if (buffer.length > LINE_MAX) buffer = ''; // a line this long is not a step
    });
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-STDERR_KEEP);
    });
    child.on('error', (error: NodeJS.ErrnoException) => {
      this.exited = true;
      void this.release();
      const message =
        error.code === 'EACCES' ? say('connect.not_executable')
        : error.code === 'ENOENT' ? say('connect.not_found')
        : error.code === 'ENOEXEC' ? say('connect.no_shebang')
        : say('connect.could_not_start');
      void this.finish(false, 'could-not-start', message);
    });
    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      this.exited = true;
      if (child.pid) signalGroup(child.pid, 'SIGKILL'); // what it left running goes with it
      // The last lines of its output may still be in the pipe.
      setTimeout(() => {
        if (buffer.trim()) this.onLine(buffer);
        buffer = '';
        void this.onExit(code, signal).finally(() => this.release());
      }, 100);
    });
  }

  private onLine(line: string): void {
    if (this.phase === 'ended' || !line.trim()) return;
    let msg: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      msg = parsed as Record<string, unknown>;
    } catch {
      return; // not a step: a script may print other things too
    }
    if (msg.step === 'link') {
      let url: URL | null = null;
      try {
        url = typeof msg.url === 'string' && msg.url.length <= URL_MAX ? new URL(msg.url) : null;
      } catch {
        url = null;
      }
      if (!url || url.protocol !== 'https:' || url.username || url.password) {
        void this.stopWith(false, 'not-https', say('connect.not_https'));
        return;
      }
      this.opts.log.info('connect.link', { connect: this.id, host: url.hostname });
      this.opts.send({ step: 'link', url: url.href, note: textField(msg.note, NOTE_MAX, this.redact) });
      return;
    }
    if (msg.step === 'need-code') {
      this.label = textField(msg.label, LABEL_MAX, this.redact);
      this.askForCode();
      return;
    }
    if (msg.step === 'done') {
      // Redacted at the end, when the values the script wrote are known too.
      this.said = { ok: msg.ok === true, message: typeof msg.message === 'string' && msg.message.trim() ? msg.message.trim() : null };
      this.codes.forget();
      this.child?.stdin?.end();
    }
  }

  private askForCode(): void {
    this.phase = 'need-code';
    this.opts.send({ step: 'need-code', publicKey: this.codes.next(), label: this.label });
  }

  /** `connect-code`: decrypts the pasted line with this step's key, writes it to the script, forgets it. */
  submitCode(encrypted: EncryptedCode): TriggerResult {
    if (this.phase !== 'need-code' || !this.codes.waiting) return answer(false, say('connect.not_waiting'));
    const outcome = this.codes.take(this.id, encrypted, checkPasted);
    if (!outcome.ok) {
      if (outcome.exhausted) {
        void this.stopWith(false, 'code-unreadable', say('connect.code_exhausted', { reason: outcome.reason, n: MAX_CODE_ATTEMPTS }));
        return answer(false, outcome.reason);
      }
      this.askForCode();
      return answer(false, say('connect.code_again', { reason: outcome.reason }));
    }
    this.phase = 'running';
    let code = outcome.code;
    if (!this.exited) this.child?.stdin?.write(`${code}\n`);
    code = '';
    return { ok: true, message: '' };
  }

  cancel(): Promise<void> {
    return this.stopWith(false, 'cancelled', say('connect.stopped_cancelled'));
  }

  /** The runner is shutting down. */
  shutdown(): Promise<void> {
    return this.stopWith(false, 'runner-stopping', say('connect.restarting'));
  }

  private async onExit(code: number | null, signal: NodeJS.Signals | null): Promise<void> {
    if (this.phase === 'ended') return;
    // What it wrote to BOARD_SECRETS_OUT is redacted from its words, also when that is not applied.
    await this.run?.collect();
    // A cancel or the time limit may have ended it meanwhile.
    if ((this.phase as Phase) === 'ended') return;
    if (this.said?.message) this.said = { ...this.said, message: this.redact(this.said.message).slice(0, MESSAGE_MAX) };
    const ok = this.said?.ok === true && code === 0;
    if (ok) {
      // The script's own words, as they are; else the runner's.
      await this.finish(true, 'connected', this.said?.message ? plain(this.said.message) : say('connect.connected'));
      return;
    }
    const how: Record<string, string> = signal ? { signal } : { code: String(code) };
    let message: Sentence;
    if (this.said && !this.said.ok) message = this.said.message ? plain(this.said.message) : say(signal ? 'connect.failed_signal' : 'connect.failed_exit', how);
    else if (this.said) message = say(signal ? 'connect.done_but_signal' : 'connect.done_but_exit', how);
    else {
      // Redacted before the tail is taken, so that the tail cannot begin inside a value.
      const tail = this.redact(this.stderr).trim().split('\n').slice(-3).join(' ').slice(-300);
      message = tail
        ? say(signal ? 'connect.ended_signal_output' : 'connect.ended_exit_output', { ...how, output: tail })
        : say(signal ? 'connect.ended_signal' : 'connect.ended_exit', how);
    }
    const cut = message.text.slice(0, MESSAGE_MAX);
    await this.finish(false, 'script-failed', cut === message.text ? message : plain(cut));
  }

  private async stopWith(ok: boolean, reason: EndReason, message: Sentence): Promise<void> {
    if (this.phase === 'ended') return;
    await this.finish(ok, reason, message);
    await this.kill();
  }

  private kill(): Promise<void> {
    const pid = this.child?.pid;
    if (pid === undefined || this.exited) return Promise.resolve();
    signalGroup(pid, 'SIGTERM');
    return new Promise((resolve) => {
      const force = setTimeout(() => signalGroup(pid, 'SIGKILL'), this.timings.graceMs);
      const check = setInterval(() => {
        if (!this.exited) return;
        clearInterval(check);
        clearTimeout(force);
        resolve();
      }, 25);
    });
  }

  private async finish(ok: boolean, reason: EndReason, message: Sentence): Promise<void> {
    if (this.phase === 'ended') return;
    this.phase = 'ended';
    for (const t of this.timers) clearTimeout(t);
    this.codes.forget();
    // Secrets the script wrote are applied before `done`, so a page that reloads its list sees them.
    const updated = (await this.run?.finish(ok).catch(() => [])) ?? [];
    // Why it ended, with the code of the runner's sentence.
    this.opts.send({ step: 'done', ...answer(ok, message) });
    this.opts.log.info('connect.end', { connect: this.id, widget: this.widget, ok, reason, secretsUpdated: updated.join(',') || undefined });
    this.resolveEnded({ ok, reason, updated });
  }
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // ESRCH: gone already.
  }
}
