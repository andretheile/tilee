// Connecting a service: a widget's connect script, which the user starts on
// the page. The flow is the guided sign-in's (logins.ts) with a script of the user's own widget in
// place of an agent's CLI: the hub starts it, passes the steps the runner reports on to the user's
// shell as `connect` events, relays the one pasted value the page encrypts for the runner, and ends
// it after 10 minutes if the runner does not.
//
// What the hub keeps of a connection lives in memory only, and only while it runs: who started it,
// for which widget, and the latest step (a link with the script's note, a label, the runner's
// one-time key). The encrypted value is never part of it. The log says that a connection started
// and how it ended, and nothing of its content.
//
// A link is checked here as well as in the runner: it must be https, with a host and with no user
// name or password in it. It has no list of hosts, because the script belongs to the user's own
// widget; the page says so (Connect.tsx). Any other link is never passed on: the connection ends
// with a message that says why, and the runner is told to stop the script.

import { reported, say, wire, type Sentence } from './said.ts';
import { randomBytes } from 'node:crypto';
import { RateLimiter } from './limiter.ts';
import type { ConnectEvent, ConnectInfo, ConnectStep, EncryptedCode } from './shared/types.ts';
import type { TriggerHub, TriggerRecord } from './triggers.ts';

/** A connection ends by itself after 10 minutes; the runner reports that. */
const CONNECT_LIMIT_MS = 10 * 60_000;
/** If the runner never reports the end, the hub ends the connection this long after the limit. */
const CONNECT_GRACE_MS = 30_000;
const CONNECT_STARTS = 5;
const CONNECT_START_WINDOW_MS = 10 * 60_000;
export const CONNECT_ID_PATTERN = /^cn_[A-Za-z0-9_-]{8,64}$/;
export const CONNECT_URL_MAX = 4096;

/** Whether `url` may be shown as a connect link: https, a host, no user name or password. */
export function allowedConnectLink(url: string): boolean {
  if (url.length > CONNECT_URL_MAX) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return parsed.protocol === 'https:' && !parsed.username && !parsed.password && Boolean(parsed.hostname);
}

/** How long an ended connection is remembered, so that a late step gets a clear answer, and a page that did not hear the end learns of it. */
const ENDED_KEEP_MS = 10 * 60_000;

interface Connection {
  id: string;
  user: string;
  widget: string;
  startedAt: string;
  step: ConnectStep | null;
  /** The runner asked for a value and has not been sent one for its current key. */
  waitingForCode: boolean;
  timer: NodeJS.Timeout;
}

interface Ended {
  user: string;
  until: number;
  /** What the page was told of its end; absent for one that never started. */
  event?: ConnectEvent;
}

interface ConnectHubOptions {
  triggers: TriggerHub;
  publish(user: string, event: ConnectEvent): void;
  limitMs?: number;
  graceMs?: number;
  log?: (line: string) => void;
  /** A connection started or ended (the hub writes what `hub admin busy` reads, busy.ts). */
  changed?(): void;
}

type ConnectStartResult = { ok: true; connect: string } | { ok: false; reason: 'offline' | 'in_progress' | 'limited' };
type ConnectCodeResult = { ok: true; trigger: string } | { ok: false; reason: 'unknown' | 'ended' | 'not_waiting' | 'offline' };
type ConnectStepResult = 'ok' | 'unknown' | 'ended' | 'link_not_allowed';
type ConnectCancelResult = { ok: true; trigger: string | null } | { ok: false; reason: 'unknown' | 'ended' };

export class ConnectHub {
  readonly #connections = new Map<string, Connection>();
  readonly #ended = new Map<string, Ended>();
  readonly #starts = new RateLimiter(CONNECT_STARTS, CONNECT_START_WINDOW_MS);
  readonly #options: ConnectHubOptions;
  readonly #limitMs: number;
  readonly #graceMs: number;
  readonly #log: (line: string) => void;

  constructor(options: ConnectHubOptions) {
    this.#options = options;
    this.#limitMs = options.limitMs ?? CONNECT_LIMIT_MS;
    this.#graceMs = options.graceMs ?? CONNECT_GRACE_MS;
    this.#log = options.log ?? ((line) => console.log(line));
  }

  /** The user's connection in progress, or null. */
  current(user: string): ConnectInfo | null {
    const connection = this.#find(user);
    return connection ? { id: connection.id, widget: connection.widget, startedAt: connection.startedAt, step: connection.step } : null;
  }

  /** How the user's last connection ended, while it is remembered: for a page that did not hear it. */
  ended(user: string): ConnectEvent | undefined {
    const now = Date.now();
    return [...this.#ended.values()].findLast((ended) => ended.user === user && ended.event && ended.until > now)?.event;
  }

  /** Every connection in progress, whose and of which widget. */
  inProgress(): Array<{ user: string; widget: string; startedAt: string }> {
    return [...this.#connections.values()].map((connection) => ({ user: connection.user, widget: connection.widget, startedAt: connection.startedAt }));
  }

  #get(user: string, id: string): Connection | null {
    const connection = CONNECT_ID_PATTERN.test(id) ? this.#connections.get(id) : undefined;
    return connection && connection.user === user ? connection : null;
  }

  #find(user: string): Connection | null {
    for (const connection of this.#connections.values()) if (connection.user === user) return connection;
    return null;
  }

  #endedFor(user: string, id: string): boolean {
    const ended = this.#ended.get(id);
    return Boolean(ended && ended.user === user && ended.until > Date.now());
  }

  /** Starts a widget's connect script: one at a time per user, 5 starts in 10 minutes. */
  start(user: string, widget: string): ConnectStartResult {
    const { triggers } = this.#options;
    if (!triggers.isOnline(user)) return { ok: false, reason: 'offline' };
    if (this.#find(user)) return { ok: false, reason: 'in_progress' };
    if (!this.#starts.take(user)) return { ok: false, reason: 'limited' };
    const id = `cn_${randomBytes(16).toString('base64url')}`;
    const timer = setTimeout(() => {
      // The runner stops a connect script after 10 minutes and says so; this only runs when it did not.
      this.#options.triggers.send(user, { type: 'connect-cancel', connect: id });
      this.#end(user, id, false, say('connect.timeout', { n: Math.max(1, Math.round(this.#limitMs / 60_000)) }), 'timed out');
    }, this.#limitMs + this.#graceMs);
    timer.unref();
    this.#connections.set(id, { id, user, widget, startedAt: new Date().toISOString(), step: null, waitingForCode: false, timer });
    this.#options.changed?.();
    if (!triggers.send(user, { type: 'connect-start', connect: id, widget })) {
      this.#drop(id);
      return { ok: false, reason: 'offline' };
    }
    this.#log(`connect ${id}: started by @${user} for ${widget}`);
    return { ok: true, connect: id };
  }

  /** A step from the runner. */
  step(user: string, id: string, step: ConnectStep): ConnectStepResult {
    const connection = this.#get(user, id);
    if (!connection) return this.#endedFor(user, id) ? 'ended' : 'unknown';
    if (step.step === 'done') {
      this.#end(user, id, step.ok, reported(step.message, step.messageSaid), step.ok ? 'connected' : 'not connected');
      return 'ok';
    }
    if (step.step === 'link' && !allowedConnectLink(step.url)) {
      // Never shown: the script stops, and the page hears why.
      this.#options.triggers.send(user, { type: 'connect-cancel', connect: id });
      this.#end(user, id, false, say('connect.link_not_https'), 'link not allowed');
      return 'link_not_allowed';
    }
    connection.step = step;
    if (step.step === 'need-code') connection.waitingForCode = true;
    this.#options.publish(user, { connect: id, widget: connection.widget, ...step });
    return 'ok';
  }

  /** Relays the encrypted value to the runner, once per value it asked for, and keeps nothing of it. */
  sendCode(user: string, id: string, code: EncryptedCode): ConnectCodeResult {
    const connection = this.#get(user, id);
    if (!connection) return { ok: false, reason: this.#endedFor(user, id) ? 'ended' : 'unknown' };
    if (!connection.waitingForCode) return { ok: false, reason: 'not_waiting' };
    const sent = this.#options.triggers.send(user, {
      type: 'connect-code',
      connect: id,
      ephemeralKey: code.ephemeralKey,
      iv: code.iv,
      ciphertext: code.ciphertext,
    });
    if (!sent) return { ok: false, reason: 'offline' };
    connection.waitingForCode = false;
    return { ok: true, trigger: sent.id };
  }

  /** Cancels the user's connection: the runner stops the script, and the page hears at once that it ended. */
  cancel(user: string, id: string): ConnectCancelResult {
    if (!this.#get(user, id)) return { ok: false, reason: this.#endedFor(user, id) ? 'ended' : 'unknown' };
    const sent = this.#options.triggers.send(user, { type: 'connect-cancel', connect: id });
    this.#end(user, id, false, say('connect.cancelled'), 'cancelled');
    return { ok: true, trigger: sent?.id ?? null };
  }

  /** The runner's answer to `connect-start`, which it gives at once; a refusal ends the connection. */
  startAnswered(user: string, record: TriggerRecord, ok: boolean, message: Sentence, timedOut: boolean): void {
    if (ok || !record.connect) return;
    const connection = this.#get(user, record.connect);
    if (!connection || (timedOut && connection.step !== null)) return;
    this.#end(user, record.connect, false, message.text ? message : say('connect.not_started'), timedOut ? 'no answer from the workspace' : 'refused by the workspace');
  }

  /** The runner went away: a connection cannot go on without it. */
  workspaceOffline(user: string): void {
    const connection = this.#find(user);
    if (connection) this.#end(user, connection.id, false, say('connect.offline'), 'workspace offline');
  }

  close(): void {
    for (const connection of this.#connections.values()) clearTimeout(connection.timer);
    this.#connections.clear();
    this.#ended.clear();
  }

  #end(user: string, id: string, ok: boolean, message: Sentence, how: string): void {
    const connection = this.#get(user, id);
    if (!connection) return;
    // Why it ended, with its code.
    const event: ConnectEvent = { connect: id, widget: connection.widget, step: 'done', ok, ...wire('message', message) };
    this.#drop(id, event);
    this.#log(`connect ${id}: ended, ${how}`);
    this.#options.publish(user, event);
  }

  #drop(id: string, event?: ConnectEvent): void {
    const connection = this.#connections.get(id);
    if (!connection) return;
    clearTimeout(connection.timer);
    this.#connections.delete(id);
    this.#options.changed?.();
    const now = Date.now();
    for (const [old, ended] of this.#ended) if (ended.until <= now) this.#ended.delete(old);
    this.#ended.set(id, { user: connection.user, until: now + ENDED_KEEP_MS, event });
  }
}
