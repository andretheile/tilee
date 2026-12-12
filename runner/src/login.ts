// Guided sign-in. The CLI's own sign-in runs in a pseudo-terminal without a
// browser; the runner reads the link (and a device-code sign-in's user code, where it has one) from what it prints,
// and for a CLI that waits for a pasted code, it hands out a one-time key, decrypts the code the page
// sends, types it into the terminal and forgets it.
//
// What the runner never does: log, store or pass on anything the CLI prints other than the link and
// the user code; start anything but the adapter's fixed sign-in command; show a link to a host that
// is not on the adapter's list.

import { answer, byDuration, plain, RUNNER_SAID, say, sentences, type RunnerCode, type Sentence } from './said.ts';
import type { Adapter, AgentName } from './agents/types.ts';
import { AGENT_USER, type Spawner } from './exec.ts';
import type { LoginStep, TriggerResult } from './hub.ts';
import type { Logger } from './log.ts';
import { CodeRequests, MAX_CODE_ATTEMPTS, checkCode, type EncryptedCode } from './login-crypto.ts';
import { Pty, findUrls, screenText } from './pty.ts';

export interface LoginTimings {
  /** A sign-in ends by itself after 10 minutes. */
  limitMs: number;
  /** No sign-in link this long after start: the CLI is not doing what the adapter expects. */
  linkWaitMs: number;
  /** After the CLI said the sign-in worked, how long it may take to exit. */
  exitWaitMs: number;
  graceMs: number;
}

export const DEFAULT_LOGIN_TIMINGS: LoginTimings = { limitMs: 10 * 60_000, linkWaitMs: 90_000, exitWaitMs: 15_000, graceMs: 2000 };

const SCREEN_KEEP = 256 * 1024;
const USER_CODE_MAX = 20;

/** An adapter's hint for a sign-in that did not finish, as a sentence with its code. */
function hintOf(adapter: Adapter): Sentence {
  const hint = adapter.signIn?.failureHint;
  if (!hint) return plain('');
  const code = `login.hint.${adapter.name}`;
  // The adapters take their hint from the table (codex.ts, copilot.ts), so the code says the same.
  return Object.hasOwn(RUNNER_SAID, code) ? say(code as RunnerCode) : plain(hint);
}

/** What a sign-in that cannot go on here says besides: sign in from a terminal, as the CLI's user. */
export function inTerminal(agent: AgentName): Sentence {
  return say('login.in_terminal', { user: AGENT_USER[agent] });
}

/** Why a sign-in ended, for the log (fixed words, never content). */
type EndReason = 'signed-in' | 'cli-failed' | 'not-confirmed' | 'cancelled' | 'time-limit' | 'no-link' | 'host-not-allowed' | 'code-unreadable' | 'code-refused' | 'busy' | 'terminal-failed' | 'runner-stopping';

interface LoginSessionOptions {
  id: string;
  adapter: Adapter;
  env: NodeJS.ProcessEnv;
  cwd: string;
  /** The sign-in runs as the CLI's own user. */
  spawn?: Spawner;
  /** Delivers a step to the hub, in order. */
  send: (step: LoginStep) => void;
  /** Confirms the login after the CLI exits: true, false, or null when it cannot tell. */
  verify: () => Promise<boolean | null>;
  log: Logger;
  timings?: Partial<LoginTimings>;
}

type Phase = 'starting' | 'waiting-link' | 'link-shown' | 'need-code' | 'code-sent' | 'waiting-exit' | 'ended';

export class LoginSession {
  readonly id: string;
  readonly adapter: Adapter;
  /** Resolves with the outcome once `done` was sent. */
  readonly ended: Promise<{ ok: boolean; reason: EndReason }>;
  private readonly opts: LoginSessionOptions;
  private readonly timings: LoginTimings;
  private phase: Phase = 'starting';
  private pty: Pty | null = null;
  private screen = '';
  private readonly codes = new CodeRequests();
  private continued = false;
  /** The CLI's fixed questions that were answered, by their place in the spec's list. */
  private readonly answered = new Set<number>();
  /** Where on the screen the last answer was typed: a question counts only when it appears after it. */
  private answeredAt = 0;
  private readonly timers: Array<ReturnType<typeof setTimeout>> = [];
  private resolveEnded!: (v: { ok: boolean; reason: EndReason }) => void;

  constructor(opts: LoginSessionOptions) {
    this.opts = opts;
    this.id = opts.id;
    this.adapter = opts.adapter;
    this.timings = { ...DEFAULT_LOGIN_TIMINGS, ...opts.timings };
    this.ended = new Promise((resolve) => {
      this.resolveEnded = resolve;
    });
  }

  get active(): boolean {
    return this.phase !== 'ended';
  }

  start(): void {
    const { adapter, log } = this.opts;
    log.info('login.start', { login: this.id, agent: adapter.name });
    const spec = adapter.signIn;
    if (!spec) {
      void this.finish(false, 'not-confirmed', sentences(say('login.not_confirmed', { agent: adapter.label }), inTerminal(adapter.name)));
      return;
    }
    const env: NodeJS.ProcessEnv = { ...this.opts.env, TERM: 'xterm-256color', COLUMNS: '1000', LINES: '50', NO_OPEN_BROWSER: '1', ...adapter.env, ...spec.env };
    delete env.DISPLAY;
    delete env.WAYLAND_DISPLAY;
    delete env.BOARD_TOKEN;
    this.phase = 'waiting-link';
    this.pty = new Pty(spec.command, spec.args, { env, cwd: this.opts.cwd, graceMs: this.timings.graceMs, spawn: this.opts.spawn });
    this.pty.onData((chunk) => this.onOutput(chunk));
    void this.pty.done.then((exit) => this.onExit(exit.code, exit.error));
    this.timers.push(
      setTimeout(() => {
        const limit = byDuration(this.timings.limitMs);
        void this.stopWith(false, 'time-limit', say(limit.unit === 'minutes' ? 'login.time_limit_minutes' : 'login.time_limit_seconds', { n: limit.n }));
      }, this.timings.limitMs),
      setTimeout(() => {
        if (this.phase === 'waiting-link') void this.stopWith(false, 'no-link', sentences(say('login.no_link', { agent: adapter.label }), inTerminal(adapter.name)));
      }, this.timings.linkWaitMs),
    );
  }

  /** `login-code`: decrypts the code with this step's key, types it into the CLI and forgets it. */
  submitCode(encrypted: EncryptedCode): TriggerResult {
    if (this.phase !== 'need-code' || !this.codes.waiting) return answer(false, say('login.not_waiting'));
    const outcome = this.codes.take(this.id, encrypted, checkCode);
    if (!outcome.ok) {
      if (outcome.exhausted) {
        void this.stopWith(false, 'code-unreadable', say('login.code_exhausted', { reason: outcome.reason, n: MAX_CODE_ATTEMPTS }));
        return answer(false, outcome.reason);
      }
      this.askForCode(); // a new key for the next attempt; each key decrypts at most one code
      return answer(false, say('login.code_again', { reason: outcome.reason }));
    }
    let code = outcome.code;
    this.screen = ''; // the prompt that asked for the code is answered
    this.answeredAt = 0;
    this.phase = 'code-sent';
    // The code as typed text, then Enter on its own: a terminal UI reads one chunk with both as a
    // paste and would not submit it.
    this.pty?.write(code);
    code = '';
    this.timers.push(setTimeout(() => this.pty?.write('\r'), 300));
    return { ok: true, message: '' };
  }

  cancel(): Promise<void> {
    return this.stopWith(false, 'cancelled', say('login.stopped_cancelled'));
  }

  /** The runner is shutting down. */
  shutdown(): Promise<void> {
    return this.stopWith(false, 'runner-stopping', say('login.restarting'));
  }

  private onOutput(chunk: string): void {
    if (this.phase === 'ended') return;
    const added = screenText(chunk);
    const before = this.screen.length;
    this.screen = (this.screen + added).slice(-SCREEN_KEEP);
    this.answeredAt = Math.max(0, this.answeredAt - (before + added.length - this.screen.length));
    const spec = this.opts.adapter.signIn!;
    // A fixed question of the CLI's own gets the spec's fixed answer, once.
    for (const [i, answer] of (spec.answers ?? []).entries()) {
      if (this.answered.has(i) || !answer.when.test(this.screen.slice(this.answeredAt))) continue;
      this.answered.add(i);
      this.answeredAt = this.screen.length;
      this.opts.log.info('login.answered', { login: this.id, agent: this.opts.adapter.name, question: i });
      this.pty?.write(answer.input);
    }
    if (this.phase === 'waiting-link') {
      // A URL at the very end of the screen may still be arriving.
      for (const raw of findUrls(this.screen.replace(/\S+$/, ''))) {
        let url: URL;
        try {
          url = new URL(raw);
        } catch {
          continue;
        }
        if (!spec.isLink(url)) continue;
        if (url.protocol !== 'https:' || url.username || url.password || url.port || !spec.hosts.includes(url.hostname.toLowerCase())) {
          void this.stopWith(false, 'host-not-allowed', sentences(say('login.host_not_allowed', { agent: this.opts.adapter.label }), inTerminal(this.opts.adapter.name)));
          return;
        }
        // A device-code sign-in with a code waits for its line; one without (no `userCode`) sends the link at once.
        let userCode: string | null = null;
        if (spec.kind === 'device-code' && spec.userCode) {
          userCode = spec.userCode(this.screen);
          if (!userCode || userCode.length > USER_CODE_MAX) return; // wait for the code line
        }
        this.opts.send({ step: 'link', url: url.href, userCode });
        this.phase = spec.kind === 'device-code' ? 'waiting-exit' : 'link-shown';
        break;
      }
      // The CLI asks for the code, but showed no link that may be shown (another path or return
      // address than its vendor's sign-in): nothing to wait for.
      if (this.phase === 'waiting-link' && spec.wantsCode?.(this.screen)) {
        void this.stopWith(false, 'no-link', sentences(say('login.no_shown_link', { agent: this.opts.adapter.label }), inTerminal(this.opts.adapter.name)));
        return;
      }
    }
    if (this.phase === 'link-shown' && spec.wantsCode?.(this.screen)) this.askForCode();
    // A code that was not taken ends the sign-in, and the runner ends the CLI.
    if (this.phase === 'code-sent' && !this.continued && spec.failed?.(this.screen)) {
      void this.stopWith(false, 'code-refused', say('login.code_refused', { agent: this.opts.adapter.label }));
      return;
    }
    if ((this.phase === 'code-sent' || this.phase === 'waiting-exit') && !this.continued && spec.succeeded?.(this.screen)) {
      this.continued = true;
      if (spec.continueInput) this.pty?.write(spec.continueInput);
      this.timers.push(setTimeout(() => void this.pty?.stop(), spec.endAfterSuccessMs ?? this.timings.exitWaitMs));
    }
  }

  private askForCode(): void {
    this.phase = 'need-code';
    this.opts.send({ step: 'need-code', publicKey: this.codes.next() });
  }

  private async onExit(code: number | null, terminalError?: string): Promise<void> {
    if (this.phase === 'ended') return;
    const { adapter } = this.opts;
    if (terminalError) {
      await this.finish(false, 'terminal-failed', sentences(say('login.terminal_failed', { error: terminalError }), inTerminal(adapter.name)));
      return;
    }
    const sawLink = this.phase !== 'waiting-link';
    let ok = code === 0 && sawLink;
    if (ok || this.continued) {
      // The CLI said it worked, or ended cleanly: the login state decides.
      const verified = await this.opts.verify().catch(() => null);
      ok = verified ?? ok;
    }
    if (ok) {
      await this.finish(true, 'signed-in', say('login.signed_in', { agent: adapter.label }));
      return;
    }
    if (this.continued) {
      // It said the sign-in worked, but the login state or the CLI itself does not agree.
      await this.finish(false, 'cli-failed', say('login.not_confirmed_after', { agent: adapter.label }));
      return;
    }
    const how = code === null ? say('login.cli_stopped', { agent: adapter.label }) : say('login.cli_exit', { agent: adapter.label, code: String(code) });
    await this.finish(false, 'cli-failed', sentences(how, hintOf(adapter)));
  }

  private async stopWith(ok: boolean, reason: EndReason, message: Sentence): Promise<void> {
    if (this.phase === 'ended') return;
    const pty = this.pty;
    await this.finish(ok, reason, message);
    await pty?.stop();
  }

  private async finish(ok: boolean, reason: EndReason, message: Sentence): Promise<void> {
    if (this.phase === 'ended') return;
    this.phase = 'ended';
    for (const t of this.timers) clearTimeout(t);
    this.codes.forget();
    this.screen = '';
    // Why it ended, with the code of its sentence.
    this.opts.send({ step: 'done', ...answer(ok, message) });
    this.opts.log.info('login.end', { login: this.id, agent: this.opts.adapter.name, ok, reason });
    this.resolveEnded({ ok, reason });
    if (this.pty?.running) await this.pty.stop();
    this.pty?.close();
  }
}

