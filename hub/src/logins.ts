// Guided sign-ins. The CLI's own sign-in runs in the user's workspace; the hub
// starts it, passes the steps the runner reports on to the user's shell, and relays the one
// short-lived code the page encrypts for the runner.
//
// What the hub keeps of a sign-in lives in memory only, and only for as long as it runs: who started
// it, for which agent, and the latest step (a link, a user code, the runner's one-time public key).
// The encrypted code is never part of it: the request that carries it is checked for size and shape,
// written once to the runner's trigger stream, and dropped. The log says that a sign-in started and
// how it ended, and nothing of its content.
//
// A sign-in link is checked twice: the runner shows a link only when
// its host is on the vendor's list, and the hub checks again against its own copy of those lists,
// SIGN_IN_HOSTS below. A link to any other host is never passed on: the sign-in ends with a message
// that says why, and the runner is told to stop the CLI. Where the host serves more than the
// sign-in, the link must also have the sign-in's path (SIGN_IN_LINK_RULES). Antigravity signs in at
// Google's sign-in, the same host for every Google application: its
// link must also have Antigravity's own page as its return address. GitHub Copilot CLI's link is
// exactly https://github.com/login/device. Grok Build's sign-in goes through cursor.com, whose own
// pages are no link of it: its link has the path /api/auth/login and returns to Cursor's page that
// hands the login to the program.

import type { Records } from './account-records.ts';
import { reported, say, wire, type Sentence } from './said.ts';
import { randomBytes } from 'node:crypto';
import { RateLimiter } from './limiter.ts';
import { AGENT_LABELS, type AgentName, type EncryptedCode, type LoginEvent, type LoginInfo, type LoginStep } from './shared/types.ts';
import type { TriggerHub, TriggerRecord } from './triggers.ts';

/** A sign-in ends by itself after 10 minutes; the runner reports that. */
export const LOGIN_LIMIT_MS = 10 * 60_000;
/** If the runner never reports the end, the hub ends the sign-in this long after the limit. */
const LOGIN_GRACE_MS = 30_000;
const LOGIN_STARTS = 5;
const LOGIN_START_WINDOW_MS = 10 * 60_000;
export const LOGIN_ID_PATTERN = /^lg_[A-Za-z0-9_-]{8,64}$/;
/**
 * The hosts each vendor signs in on: the hub's copy of the `signIn.hosts` lists in the runner's
 * adapters (runner/src/agents/claude.ts, codex.ts, grok.ts, antigravity.ts, copilot.ts; OpenCode has no
 * guided sign-in, so no host). e2e/api/chat/sign-in-links.test.ts asks with links of each. A link must be https,
 * on exactly one of these hosts, without a port, a user name or a password.
 */
export const SIGN_IN_HOSTS: Readonly<Record<AgentName, readonly string[]>> = {
  claude: ['claude.com', 'claude.ai', 'platform.claude.com'],
  codex: ['auth.openai.com'],
  grok: ['cursor.com'],
  antigravity: ['accounts.google.com'],
  copilot: ['github.com'],
  opencode: [],
};

/**
 * More than the host, where the host is not the vendor's alone: the paths a link may have; with
 * `redirectUri`, exactly once that address to return to; with `bare`, no query and no fragment.
 * Google's sign-in serves every Google application, so Antigravity's link must have the path of
 * Google's sign-in and Antigravity's own page as the address it returns to.
 * github.com serves all of GitHub, and the device sign-in is exactly /login/device; the
 * code is shown on the board, so nothing travels in the link.
 * cursor.com serves all of Cursor; Grok Build's sign-in through it is /api/auth/login, and it
 * returns to Cursor's own page that hands the login to the program (`redirectStart`: exactly one
 * address to return to, which starts so; a path on cursor.com, never another site).
 */
const SIGN_IN_LINK_RULES: Readonly<Partial<Record<AgentName, { paths: readonly string[]; redirectUri?: string; redirectStart?: string; bare?: true }>>> = {
  antigravity: { paths: ['/o/oauth2/auth', '/o/oauth2/v2/auth'], redirectUri: 'https://antigravity.google/oauth-callback' },
  copilot: { paths: ['/login/device'], bare: true },
  grok: { paths: ['/api/auth/login'], redirectStart: '/loginDeepControl?' },
};

/** Whether `url` may be shown as the sign-in link of `agent`. */
export function allowedSignInLink(agent: AgentName, url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port || !SIGN_IN_HOSTS[agent].includes(parsed.hostname.toLowerCase())) return false;
  const rule = SIGN_IN_LINK_RULES[agent];
  if (!rule) return true;
  if (!rule.paths.includes(parsed.pathname)) return false;
  if (rule.bare && (parsed.search !== '' || parsed.hash !== '' || /[?#]/.test(url))) return false;
  if (rule.redirectUri === undefined && rule.redirectStart === undefined) return true;
  const back = parsed.searchParams.getAll('redirect_uri');
  if (back.length !== 1) return false;
  return rule.redirectUri !== undefined ? back[0] === rule.redirectUri : back[0]!.startsWith(rule.redirectStart!);
}

/** How long an ended sign-in is remembered, so that a late step gets a clear answer, and a page that did not hear the end learns of it. */
const ENDED_KEEP_MS = 10 * 60_000;

interface Login {
  id: string;
  user: string;
  agent: AgentName;
  startedAt: string;
  step: LoginStep | null;
  /** The last `link` step, kept after the steps that follow it (LoginInfo.link). */
  link: Extract<LoginStep, { step: 'link' }> | null;
  /** The runner asked for a code and has not been sent one for its current key. */
  waitingForCode: boolean;
  timer: NodeJS.Timeout;
}

interface Ended {
  user: string;
  until: number;
  /** What the page was told of its end; absent for one that never started. */
  event?: LoginEvent;
}

interface LoginHubOptions {
  triggers: TriggerHub;
  publish(user: string, event: LoginEvent): void;
  /** A sign-in finished well. */
  onSignedIn?(own: Records, agent: AgentName): void;
  limitMs?: number;
  /** How long after the limit the hub waits for the runner to report the end itself. */
  graceMs?: number;
  log?: (line: string) => void;
  /** A sign-in started or ended (the hub writes what `hub admin busy` reads, busy.ts). */
  changed?(): void;
}

type StartResult = { ok: true; login: string } | { ok: false; reason: 'offline' | 'in_progress' | 'limited' };
type CodeResult = { ok: true; trigger: string } | { ok: false; reason: 'unknown' | 'ended' | 'not_waiting' | 'offline' };
type StepResult = 'ok' | 'unknown' | 'ended' | 'host_not_allowed';
type CancelResult = { ok: true; trigger: string | null } | { ok: false; reason: 'unknown' | 'ended' };

export class LoginHub {
  readonly #logins = new Map<string, Login>();
  /** Sign-ins that ended lately, by id. */
  readonly #ended = new Map<string, Ended>();
  readonly #starts = new RateLimiter(LOGIN_STARTS, LOGIN_START_WINDOW_MS);
  readonly #options: LoginHubOptions;
  readonly #limitMs: number;
  readonly #graceMs: number;
  readonly #log: (line: string) => void;

  constructor(options: LoginHubOptions) {
    this.#options = options;
    this.#limitMs = options.limitMs ?? LOGIN_LIMIT_MS;
    this.#graceMs = options.graceMs ?? LOGIN_GRACE_MS;
    this.#log = options.log ?? ((line) => console.log(line));
  }

  /** The user's sign-in in progress, or null. */
  current(user: string): LoginInfo | null {
    const login = this.#find(user);
    return login ? { id: login.id, agent: login.agent, startedAt: login.startedAt, step: login.step, link: login.link } : null;
  }

  /** How the user's last sign-in ended, while it is remembered: for a page that did not hear it. */
  ended(user: string): LoginEvent | undefined {
    const now = Date.now();
    return [...this.#ended.values()].findLast((ended) => ended.user === user && ended.event && ended.until > now)?.event;
  }

  /** Every sign-in in progress, whose and of which agent. */
  inProgress(): Array<{ user: string; agent: AgentName; startedAt: string }> {
    return [...this.#logins.values()].map((login) => ({ user: login.user, agent: login.agent, startedAt: login.startedAt }));
  }

  /** The sign-in with this id, only when it belongs to `user`. */
  #get(user: string, id: string): Login | null {
    const login = LOGIN_ID_PATTERN.test(id) ? this.#logins.get(id) : undefined;
    return login && login.user === user ? login : null;
  }

  #find(user: string): Login | null {
    for (const login of this.#logins.values()) if (login.user === user) return login;
    return null;
  }

  /** Starts a sign-in: one at a time per user, 5 starts in 10 minutes. */
  start(user: string, agent: AgentName): StartResult {
    const { triggers } = this.#options;
    if (!triggers.isOnline(user)) return { ok: false, reason: 'offline' };
    if (this.#find(user)) return { ok: false, reason: 'in_progress' };
    if (!this.#starts.take(user)) return { ok: false, reason: 'limited' };
    const id = `lg_${randomBytes(16).toString('base64url')}`;
    const timer = setTimeout(() => {
      // The runner ends a sign-in after 10 minutes and says so; this only runs when it did not.
      this.#options.triggers.send(user, { type: 'login-cancel', login: id });
      this.#end(user, id, false, say('login.timeout', { n: Math.max(1, Math.round(this.#limitMs / 60_000)) }), 'timed out');
    }, this.#limitMs + this.#graceMs);
    timer.unref();
    this.#logins.set(id, { id, user, agent, startedAt: new Date().toISOString(), step: null, link: null, waitingForCode: false, timer });
    this.#options.changed?.();
    if (!triggers.send(user, { type: 'login-start', login: id, agent })) {
      this.#drop(id);
      return { ok: false, reason: 'offline' };
    }
    this.#log(`sign-in ${id}: started by @${user} for ${agent}`);
    return { ok: true, login: id };
  }

  /** Whether `id` is a sign-in of `user` that ended lately. */
  #endedFor(user: string, id: string): boolean {
    const ended = this.#ended.get(id);
    return Boolean(ended && ended.user === user && ended.until > Date.now());
  }

  /**
   * A step from the runner: `unknown` when the sign-in is not the user's, `ended` when it is over
   * (cancelled on the page, for example, while the runner was still stopping the CLI).
   */
  step(own: Records, id: string, step: LoginStep): StepResult {
    const user = own.account;
    const login = this.#get(user, id);
    if (!login) return this.#endedFor(user, id) ? 'ended' : 'unknown';
    if (step.step === 'done') {
      this.#end(user, id, step.ok, reported(step.message, step.messageSaid), step.ok ? 'signed in' : 'not signed in');
      if (step.ok) this.#options.onSignedIn?.(own, login.agent);
      return 'ok';
    }
    if (step.step === 'link' && !allowedSignInLink(login.agent, step.url)) {
      // Never shown: the CLI stops, and the page hears why.
      this.#options.triggers.send(user, { type: 'login-cancel', login: id });
      this.#end(user, id, false, say('login.link_not_allowed', { agent: AGENT_LABELS[login.agent] }), 'link host not allowed');
      return 'host_not_allowed';
    }
    login.step = step;
    if (step.step === 'link') login.link = step;
    // Every need-code carries a fresh key: after a bad code the runner asks again.
    if (step.step === 'need-code') login.waitingForCode = true;
    this.#options.publish(user, { login: id, agent: login.agent, ...step });
    return 'ok';
  }

  /**
   * Relays the encrypted code to the runner, once per code the runner asked for. Nothing of it is
   * kept: not here, not in the trigger record, not in a log line.
   */
  sendCode(user: string, id: string, code: EncryptedCode): CodeResult {
    const login = this.#get(user, id);
    if (!login) return { ok: false, reason: this.#endedFor(user, id) ? 'ended' : 'unknown' };
    if (!login.waitingForCode) return { ok: false, reason: 'not_waiting' };
    const sent = this.#options.triggers.send(user, {
      type: 'login-code',
      login: id,
      ephemeralKey: code.ephemeralKey,
      iv: code.iv,
      ciphertext: code.ciphertext,
    });
    if (!sent) return { ok: false, reason: 'offline' };
    login.waitingForCode = false;
    return { ok: true, trigger: sent.id };
  }

  /**
   * Cancels the user's sign-in: the runner stops the CLI, and the page hears at once that it
   * ended, so that a new one can start. The runner's own `done` afterwards is answered `ended`.
   */
  cancel(user: string, id: string): CancelResult {
    if (!this.#get(user, id)) return { ok: false, reason: this.#endedFor(user, id) ? 'ended' : 'unknown' };
    const sent = this.#options.triggers.send(user, { type: 'login-cancel', login: id });
    this.#end(user, id, false, say('login.cancelled'), 'cancelled');
    return { ok: true, trigger: sent?.id ?? null };
  }

  /**
   * The runner's answer to `login-start`, which it gives at once. A refusal ends the sign-in with
   * the runner's message; so does no answer at all when no step came either.
   */
  startAnswered(user: string, record: TriggerRecord, ok: boolean, message: Sentence, timedOut: boolean): void {
    if (ok || !record.login) return;
    const login = this.#get(user, record.login);
    if (!login || (timedOut && login.step !== null)) return;
    this.#end(user, record.login, false, message.text ? message : say('login.not_started'), timedOut ? 'no answer from the workspace' : 'refused by the workspace');
  }

  /** The runner went away: a sign-in cannot go on without it. */
  workspaceOffline(user: string): void {
    const login = this.#find(user);
    if (login) this.#end(user, login.id, false, say('login.offline'), 'workspace offline');
  }

  close(): void {
    for (const login of this.#logins.values()) clearTimeout(login.timer);
    this.#logins.clear();
    this.#ended.clear();
  }

  #end(user: string, id: string, ok: boolean, message: Sentence, how: string): void {
    const login = this.#get(user, id);
    if (!login) return;
    // Why it ended, with its code.
    const event: LoginEvent = { login: id, agent: login.agent, step: 'done', ok, ...wire('message', message) };
    this.#drop(id, event);
    this.#log(`sign-in ${id}: ended, ${how}`);
    this.#options.publish(user, event);
  }

  #drop(id: string, event?: LoginEvent): void {
    const login = this.#logins.get(id);
    if (!login) return;
    clearTimeout(login.timer);
    this.#logins.delete(id);
    this.#options.changed?.();
    const now = Date.now();
    for (const [old, ended] of this.#ended) if (ended.until <= now) this.#ended.delete(old);
    this.#ended.set(id, { user: login.user, until: now + ENDED_KEEP_MS, event });
  }
}
