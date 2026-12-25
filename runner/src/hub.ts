// The hub's workspace API, seen from the runner.

import type { Said } from './said.ts';
import type { Handover } from './handover.ts';
import type { AgentState, ErrorKind } from './agents/types.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import { WIDGET_NAME } from './limits.ts';
import { abilitiesHeader, type Ability } from '@tilee/rules/abilities';
import { lookOf } from '@tilee/rules/board-rules';
import type { HistoryBody } from './widget-history.ts';
import type { PublicJwk } from './login-crypto.ts';
import type { Snapshot } from './snapshot.ts';
import { SseParser, type SseEvent } from './sse.ts';
import { retryDelay, sleep } from './timing.ts';
import type { Trigger, TriggerResult } from './trigger-kinds.ts';

export type { Trigger, TriggerResult } from './trigger-kinds.ts';

/** The hub answered with an error status. */
export class HubError extends Error {
  readonly status: number;
  readonly code: string;
  /** How long the hub said to wait (its Retry-After), where it said so. */
  readonly retryAfterMs: number | undefined;
  /** What the hub said, without the request's method and path. */
  readonly said: string;
  constructor(method: string, route: string, status: number, code: string, message: string, retryAfterMs?: number) {
    super(`${method} ${route} answered ${status}${code ? ` ${code}` : ''}${message ? `: ${message}` : ''}`);
    this.status = status;
    this.code = code;
    this.said = message;
    this.retryAfterMs = retryAfterMs;
  }
  /** Worth retrying later: the hub is busy or broken, or does not accept the token right now. */
  get retryable(): boolean {
    return this.status >= 500 || this.status === 429 || this.status === 408 || this.status === 401;
  }
}

/** The hub could not be reached at all. */
export class HubUnreachable extends Error {}

/**
 * An error answer as a HubError: the hub's `{ "error": { code, message } }`, else the start of its text,
 * and how long the hub said to wait (Retry-After in seconds; a date is not read). It reads the answer's body.
 */
async function hubError(method: string, route: string, res: Response): Promise<HubError> {
  const text = await res.text().catch(() => '');
  const seconds = Number(res.headers.get('retry-after'));
  let err: { code?: string; message?: string } | undefined;
  try {
    err = (JSON.parse(text) as { error?: { code?: string; message?: string } }).error;
  } catch {
    err = undefined;
  }
  return new HubError(method, route, res.status, err?.code ?? '', err?.message ?? text.slice(0, 200), Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined);
}

export interface RefreshState {
  /** null: the script has not run yet. */
  ok: boolean | null;
  lastRun: string | null;
  lastSuccess: string | null;
  nextRun: string | null;
  message: string;
  /** The code of `message` when it is the runner's own sentence, not the script's output. */
  messageSaid?: Said;
  /** The end of what the last run printed, of a script whose tile shows it; left out otherwise. */
  output?: string;
  /** Declared secrets that were not set for the last run; left out when none. */
  missingSecrets?: string[];
  /** When the script last ended its refresh window (`bin/board window end`); left out when never, or without a window. */
  windowEnded?: string;
  /** How many runs in a row failed, the last among them, and when the first of them started; left out when the last did not fail. */
  failing?: { times: number; since: string };
  /** The script runs again, or is about to, because the person entered a secret it declares; left out otherwise. */
  retrying?: boolean;
}

/** What the hub keeps of the scripts' last runs, and the account's time zone, in which their windows are, and its language. */
export interface RefreshSeed {
  widgets: Record<string, RefreshState>;
  timeZone: string | null;
  language: string | null;
}

/** The account's time zone and language, as the hub answers a report of the scripts' runs. */
export interface AccountWords {
  timeZone: string | null;
  language: string | null;
}

/** The account's language in a hub's answer about the refresh status (`en`, `de`), or null. */
export function languageOf(body: unknown): string | null {
  const language = body && typeof body === 'object' ? (body as { language?: unknown }).language : undefined;
  return typeof language === 'string' && /^[a-z]{2}(?:-[A-Za-z0-9]{1,8})?$/.test(language) ? language : null;
}

/** The account's time zone in a hub's answer about the refresh status, or null. */
export function timeZoneOf(body: unknown): string | null {
  const zone = body && typeof body === 'object' ? (body as { timezone?: unknown }).timezone : undefined;
  return typeof zone === 'string' && zone.length <= 64 ? zone : null;
}

/** The body of `POST /api/workspace/logins/:login/steps` is one step of a guided sign-in. */
export type LoginStep =
  | { step: 'link'; url: string; userCode: string | null }
  | { step: 'need-code'; publicKey: PublicJwk }
  | { step: 'done'; ok: boolean; message: string; messageSaid?: Said };

/**
 * The body of `POST /api/workspace/connects/:connect/steps`: the steps of a guided sign-in,
 * with the script's `note` on a link and its `label` on a request for a code.
 */
export type ConnectStep =
  | { step: 'link'; url: string; note: string | null }
  | { step: 'need-code'; publicKey: PublicJwk; label: string | null }
  | { step: 'done'; ok: boolean; message: string; messageSaid?: Said };

/** `PUT /api/workspace/secrets`. Names and times only, never a value. */
interface SecretsReport {
  secrets: Array<{ name: string; updatedAt: string }>;
  publicKey: PublicJwk;
  /**
   * True when the runner runs with separate users, so that no
   * agent and no script can read the store; left out otherwise, and then the hub offers no secrets.
   */
  protected?: true;
}

/** One event of an agent run. */
export type RunEvent =
  /** An assistant or routine run's internet, before any text of it. */
  | { type: 'start'; internet: { asked: 'off' | 'search' | 'sites' | 'open'; given: 'off' | 'search' | 'sites' | 'open'; note?: string }; noteSaid?: Said }
  | { type: 'text'; text: string }
  | { type: 'activity'; label: string; labelSaid?: Said }
  | {
      type: 'end';
      ok: boolean;
      text: string;
      error: { kind: ErrorKind; message: string; messageSaid?: Said } | null;
      commit: string | null;
      /**
       * Builder runs only: the widgets whose folder (`widgets/<name>/`) and the prepared copies whose
       * folder (`offers/<name>/`) the run's commits changed and left in place; left out when none.
       */
      widgets?: string[];
      offers?: string[];
      /** Builder runs only: the tiles whose playbook (`playbooks/<name>.md`) the run's commits changed; left out when none. */
      playbooks?: string[];
      /** Builder runs only: the looks (`looks/<name>.json`) the run's commits changed; left out when none. */
      looks?: string[];
      /** Assistant runs only: the files the runner put back after the run; left out when none. */
      reverted?: string[];
      /** The folder the run's new files were moved to (`.board/stray-<run>[-n]`); left out when none was. */
      stray?: string;
      /** Which of `reverted` were new files moved to `stray` (the rest were tracked files put back). */
      moved?: string[];
      /** The model that answered, when the CLI reported it; left out otherwise. */
      model?: string;
      /**
       * The CLI rejected the thinking level of the trigger, so the run was carried out
       * once more without it (the CLI's own default); left out otherwise.
       */
      effortIgnored?: true;
      /**
       * The name the run was started with in place of the setting's model, whose name ended in
       * another thinking level than the setting's (Adapter.runModel); left out otherwise.
       */
      modelAs?: string;
    };

export type FetchLike = typeof fetch;

export class HubClient {
  readonly baseUrl: string;
  /** The workspace token. It never leaves the runner. */
  readonly token: string;
  private readonly fetchImpl: FetchLike;
  /** Whether the hub takes looks of the person's own: believed until it refuses one, and again with each connection, which may be to a newer hub. */
  takesLooks = true;

  constructor(baseUrl: string, token: string, fetchImpl: FetchLike = fetch) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.token = token;
    this.fetchImpl = fetchImpl;
  }

  /** The workspace token, what the answer may be, and the body's type where there is a body. */
  private headers(contentType?: string, accept = 'application/json'): Record<string, string> {
    const headers: Record<string, string> = { accept, authorization: `Bearer ${this.token}` };
    if (contentType) headers['content-type'] = contentType;
    return headers;
  }

  /** One request to the hub, its answer as it comes; when the hub cannot be reached, HubUnreachable. */
  private async send(method: string, route: string, init: { headers: Record<string, string>; body?: RequestInit['body']; signal: AbortSignal }): Promise<Response> {
    try {
      return await this.fetchImpl(this.baseUrl + route, { method, ...init });
    } catch (error) {
      const cause = (error as { cause?: { code?: string; message?: string } }).cause;
      throw new HubUnreachable(`${method} ${route}: ${cause?.code ?? cause?.message ?? errorText(error)}`);
    }
  }

  async request(method: string, route: string, body?: unknown, timeoutMs = 30_000, extraHeaders?: Record<string, string>): Promise<unknown> {
    const res = await this.send(method, route, {
      headers: { ...this.headers(body === undefined ? undefined : 'application/json'), ...extraHeaders },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw await hubError(method, route, res);
    const text = await res.text().catch(() => '');
    try {
      return text ? JSON.parse(text) : null;
    } catch {
      return null;
    }
  }

  /**
   * The hand-over this runner took at its start, named in its snapshot
   * uploads (`X-Board-Handover`) so that the hub lets them replace the board it held; null for none.
   */
  handover: string | null = null;

  /** What this runner knows, said when it connects (`X-Board-Knows`): the hub asks nothing else of one that does not say it. */
  readonly knows = new Set<Ability>(['scripts']);

  /**
   * The board the hub holds for this workspace to take over, or null when there is none
   * (`{ "handover": null }`). Throws for everything else (the hub away, an error status, an answer
   * that is not one), so that the caller asks again before it commits or uploads anything.
   */
  async fetchHandover(): Promise<Handover | null> {
    const answer = await this.request('GET', '/api/workspace/handover', undefined, 60_000);
    if (!answer || typeof answer !== 'object' || !('handover' in answer)) throw new Error('the hub answered GET /api/workspace/handover without "handover"');
    const handover = (answer as { handover: unknown }).handover;
    if (handover === null) return null;
    const { id, files, fromOthers } = (handover ?? {}) as { id?: unknown; files?: unknown; fromOthers?: unknown };
    if (typeof id !== 'string' || !/^[0-9a-f]{40}$/.test(id) || !files || typeof files !== 'object' || Array.isArray(files)) {
      throw new Error('the hub answered GET /api/workspace/handover with a hand-over that is not one');
    }
    const out: Record<string, string> = {};
    for (const [rel, content] of Object.entries(files as Record<string, unknown>)) {
      if (typeof content === 'string') Object.defineProperty(out, rel, { value: content, enumerable: true, writable: true, configurable: true });
    }
    // The tiles the hub names as someone else's, judged again here.
    const others = Array.isArray(fromOthers) ? fromOthers.filter((n): n is string => typeof n === 'string' && WIDGET_NAME.test(n)) : [];
    return { id, files: out, fromOthers: others };
  }

  /**
   * A request of bin/board, passed on with `token` (a run's, or the workspace token for
   * a script's own data). The hub's answer comes back as it is, refusals included.
   */
  async forward(method: string, route: string, body: Buffer | undefined, contentType: string | undefined, token: string, timeoutMs: number): Promise<{ status: number; contentType: string | null; body: Buffer }> {
    const headers: Record<string, string> = { accept: 'application/json', authorization: `Bearer ${token}` };
    if (body !== undefined) headers['content-type'] = contentType ?? 'application/json';
    const res = await this.send(method, route, { headers, body, signal: AbortSignal.timeout(timeoutMs) });
    const answer = Buffer.from(await res.arrayBuffer().catch(() => new ArrayBuffer(0)));
    return { status: res.status, contentType: res.headers.get('content-type'), body: answer };
  }

  /**
   * Uploads a file or widget picture handed over via `bin/board file give` to
   * `POST /api/workspace/files` using the workspace token.
   */
  async postGivenFile(
    bytes: Buffer,
    opts: { name: string; widget?: string; key?: string },
    timeoutMs = 120_000,
  ): Promise<{ status: number; contentType: string | null; body: Buffer }> {
    const route = '/api/workspace/files';
    const headers: Record<string, string> = { ...this.headers('application/octet-stream'), 'x-file-name': encodeURIComponent(opts.name) };
    if (opts.widget) headers['x-file-widget'] = opts.widget;
    if (opts.key) headers['x-file-key'] = opts.key;
    const res = await this.send('POST', route, { headers, body: new Uint8Array(bytes), signal: AbortSignal.timeout(timeoutMs) });
    const answer = Buffer.from(await res.arrayBuffer().catch(() => new ArrayBuffer(0)));
    return { status: res.status, contentType: res.headers.get('content-type'), body: answer };
  }

  /**
   * A file the user attached, `GET /api/workspace/uploads/:id`. The answer as it comes,
   * for its body to be read as a stream; an error status throws HubError, as for every request.
   */
  async fetchUpload(id: string, signal: AbortSignal): Promise<Response> {
    const route = `/api/workspace/uploads/${encodeURIComponent(id)}`;
    const res = await this.send('GET', route, { headers: this.headers(undefined, 'application/octet-stream'), signal });
    if (!res.ok) throw await hubError('GET', route, res);
    return res;
  }

  /**
   * What a source published, checked by the hub, `GET /api/workspace/publish/:id`;
   * read no further than `max` bytes, and no further than the length the hub announced.
   */
  async fetchPublish(id: string, max: number): Promise<Buffer> {
    const route = `/api/workspace/publish/${encodeURIComponent(id)}`;
    const answer = await this.send('GET', route, { headers: this.headers(undefined, 'application/octet-stream'), signal: AbortSignal.timeout(5 * 60_000) });
    if (!answer.ok) throw await hubError('GET', route, answer);
    const declared = Number(answer.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > max) throw new HubError('GET', route, 413, 'too_large', `more than ${max} bytes`);
    const reader = answer.body?.getReader();
    const chunks: Buffer[] = [];
    let size = 0;
    while (reader) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => {});
        throw new HubError('GET', route, 413, 'too_large', `more than ${max} bytes`);
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, size);
  }

  /**
   * Right before the commit, whether the publish still stands; true makes it
   * taken. False when the hub answers 410 (its source was ended, or its time ran out).
   */
  async publishTake(id: string): Promise<boolean> {
    try {
      await this.request('POST', `/api/workspace/publish/${encodeURIComponent(id)}/take`, {});
      return true;
    } catch (error) {
      if (error instanceof HubError && (error.status === 410 || error.status === 404)) return false;
      throw error;
    }
  }

  /** Whether the publish was taken, and its commit, or why not. */
  publishDone(id: string, result: { ok: boolean; code?: string; commit?: string; message?: string }): Promise<unknown> {
    return this.request('POST', `/api/workspace/publish/${encodeURIComponent(id)}/done`, result);
  }

  /** The file is in the file space; the hub deletes its copy. */
  deleteUpload(id: string): Promise<unknown> {
    return this.request('DELETE', `/api/workspace/uploads/${encodeURIComponent(id)}`);
  }

  /**
   * A view of the board. A hub that does not know what a look of the person's own is would refuse all
   * of it because of one: it gets the board without them, which shows the look they are made from.
   */
  async putSnapshot(kind: 'draft' | 'published', snapshot: Snapshot): Promise<unknown> {
    const put = (files: Snapshot['files']) => this.request('PUT', `/api/workspace/snapshot/${kind}`, { ...snapshot, files }, 60_000, this.handover ? { 'x-board-handover': this.handover } : undefined);
    const others = Object.fromEntries(Object.entries(snapshot.files).filter(([path]) => lookOf(path) === null));
    if (Object.keys(others).length === Object.keys(snapshot.files).length) return put(snapshot.files);
    if (this.takesLooks) {
      try {
        return await put(snapshot.files);
      } catch (error) {
        if (!(error instanceof HubError) || error.code !== 'invalid_path') throw error;
        this.takesLooks = false;
      }
    }
    return put(others);
  }

  /** The prepared offers the hub has, with the hash of each as uploaded. */
  async listOffers(): Promise<Map<string, string>> {
    const answer = (await this.request('GET', '/api/workspace/offers')) as { offers?: unknown } | null;
    const out = new Map<string, string>();
    for (const item of Array.isArray(answer?.offers) ? answer.offers : []) {
      const { widget, hash } = (item ?? {}) as { widget?: unknown; hash?: unknown };
      if (typeof widget === 'string' && typeof hash === 'string') out.set(widget, hash);
    }
    return out;
  }

  /** The prepared copy of `offers/<widget>/` in the latest commit. */
  putOffer(widget: string, body: { commit: string; files: Array<{ path: string; content: string }>; problems: unknown[]; hash: string }): Promise<unknown> {
    return this.request('PUT', `/api/workspace/offers/${encodeURIComponent(widget)}`, body, 60_000);
  }

  /** The folder is gone from the latest commit. */
  deleteOffer(widget: string): Promise<unknown> {
    return this.request('DELETE', `/api/workspace/offers/${encodeURIComponent(widget)}`);
  }

  /** The files of tiles that run at a connector the hub has: the digest of each, by tile. */
  async listTileRuns(): Promise<Map<string, string>> {
    const answer = (await this.request('GET', '/api/workspace/tile-runs')) as { tiles?: unknown } | null;
    const out = new Map<string, string>();
    const tiles = answer?.tiles;
    if (tiles && typeof tiles === 'object' && !Array.isArray(tiles)) {
      for (const [widget, digest] of Object.entries(tiles)) if (typeof digest === 'string') out.set(widget, digest);
    }
    return out;
  }

  /** The files of a tile that runs at a connector, at the latest commit; `content` is base64. */
  putTileRun(widget: string, body: { commit: string; files: Array<{ path: string; exec: boolean; content: string }> }): Promise<unknown> {
    return this.request('PUT', `/api/workspace/tile-runs/${encodeURIComponent(widget)}`, body, 60_000);
  }

  /** The tile no longer runs at a connector, or its files cannot go. */
  deleteTileRun(widget: string): Promise<unknown> {
    return this.request('DELETE', `/api/workspace/tile-runs/${encodeURIComponent(widget)}`);
  }

  /** What the hub has of the workspace's sites, by view: name and the hash of its upload. */
  listSites(): Promise<unknown> {
    return this.request('GET', '/api/workspace/sites');
  }

  /** The board's files for the person's download, as the answer to the trigger `id`. */
  async putExport(id: string, body: Buffer): Promise<void> {
    const route = `/api/workspace/export/${encodeURIComponent(id)}`;
    const res = await this.send('PUT', route, { headers: this.headers('application/octet-stream'), body, signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw await hubError('PUT', route, res);
    await res.text().catch(() => '');
  }

  /** A whole site, binary files as they are (the body's form is sites.ts's). */
  async putSite(view: 'draft' | 'published', name: string, body: Buffer): Promise<void> {
    const route = `/api/workspace/sites/${view}/${encodeURIComponent(name)}`;
    const res = await this.send('PUT', route, { headers: this.headers('application/octet-stream'), body, signal: AbortSignal.timeout(120_000) });
    // Beyond 30 an hour the hub says when it takes sites again.
    if (!res.ok) throw await hubError('PUT', route, res);
    await res.text().catch(() => '');
  }

  /** The site's folder is gone, or no longer a site. */
  deleteSite(view: 'draft' | 'published', name: string): Promise<unknown> {
    return this.request('DELETE', `/api/workspace/sites/${view}/${encodeURIComponent(name)}`);
  }

  /** The commits, and each widget's own history. */
  putHistory(body: HistoryBody): Promise<unknown> {
    return this.request('PUT', '/api/workspace/history', body, 60_000);
  }

  /** The report; the hub answers with the account's time zone and language, which may have changed since. */
  async putRefreshStatus(widgets: Record<string, RefreshState>): Promise<AccountWords> {
    const body = await this.request('PUT', '/api/workspace/refresh-status', { widgets });
    return { timeZone: timeZoneOf(body), language: languageOf(body) };
  }

  /** What the hub kept of the last report, to start the schedules from (scheduler.ts, seed). */
  async getRefreshStatus(): Promise<RefreshSeed> {
    const body = (await this.request('GET', '/api/workspace/refresh-status')) as { widgets?: unknown } | null;
    const widgets = body?.widgets;
    return { widgets: widgets && typeof widgets === 'object' && !Array.isArray(widgets) ? (widgets as Record<string, RefreshState>) : {}, timeZone: timeZoneOf(body), language: languageOf(body) };
  }

  postTriggerResult(id: string, result: TriggerResult): Promise<unknown> {
    return this.request('POST', `/api/workspace/triggers/${encodeURIComponent(id)}/result`, result);
  }

  /** What the runner finds about each agent CLI. */
  putAgents(agents: Record<string, AgentState>): Promise<unknown> {
    return this.request('PUT', '/api/workspace/agents', { agents });
  }

  /** Until when each agent may stay signed in, and whether it is paused. */
  getAgentAccess(): Promise<unknown> {
    return this.request('GET', '/api/workspace/agent-access');
  }

  /** One step of a guided sign-in, or of a connect script. */
  postStep(kind: 'logins' | 'connects', id: string, step: LoginStep | ConnectStep): Promise<unknown> {
    return this.request('POST', `/api/workspace/${kind}/${encodeURIComponent(id)}/steps`, step);
  }

  /** Which secrets exist, and the key the page encrypts new values for. */
  putSecrets(report: SecretsReport): Promise<unknown> {
    return this.request('PUT', '/api/workspace/secrets', report);
  }

  /** What mailbox the runner holds (mail.ts): the server's name, since when, whether refused; null for none. */
  putMailbox(report: { mailbox: { server: string; setAt: string; refused: boolean } | null }): Promise<unknown> {
    return this.request('PUT', '/api/workspace/mailbox', report);
  }

  /** The one report of a "Check" (check.ts). */
  postCheck(check: string, report: unknown): Promise<unknown> {
    return this.request('POST', `/api/workspace/checks/${encodeURIComponent(check)}`, report);
  }

  /**
   * Whether the check's probe address was asked for from outside, and
   * whether the address its redirect points to was: `{ "asked", "redirected" }`.
   */
  async getCheckProbe(check: string): Promise<{ asked: boolean; redirected: boolean }> {
    const answer = (await this.request('GET', `/api/workspace/checks/${encodeURIComponent(check)}/probe`)) as { asked?: unknown; redirected?: unknown } | null;
    if (!answer || typeof answer.asked !== 'boolean') throw new Error('the hub\'s answer about the probe has no "asked"');
    return { asked: answer.asked, redirected: answer.redirected === true };
  }

  /** The one answer to a `db-query` or `db-info` trigger. */
  postDbAnswer(id: string, answer: unknown): Promise<unknown> {
    return this.request('POST', `/api/workspace/db-answers/${encodeURIComponent(id)}`, answer);
  }

  /** What the file space and the database take, and the allowance. */
  putUsage(usage: { files: number; database: number; databasePresent?: boolean; limit: number; over: boolean }): Promise<unknown> {
    return this.request('PUT', '/api/workspace/usage', usage);
  }

  /** One event of a job: its progress, or its end. */
  postJobEvent(id: string, event: unknown): Promise<unknown> {
    return this.request('POST', `/api/workspace/jobs/${encodeURIComponent(id)}/events`, event);
  }

  /** The record of the workspace's projects, what the person agreed to. */
  async getProjects(): Promise<{ projects: unknown[] }> {
    const answer = (await this.request('GET', '/api/workspace/projects')) as { projects?: unknown } | null;
    return { projects: Array.isArray(answer?.projects) ? answer.projects : [] };
  }

  /** A request for the person, with what the runner fetched and checked. */
  postProjectRequest(request: unknown): Promise<unknown> {
    return this.request('POST', '/api/workspace/projects/requests', request);
  }

  /** How a request the person agreed to ended. */
  postProjectDone(id: string, result: { ok: boolean; message?: string }): Promise<unknown> {
    return this.request('POST', `/api/workspace/projects/requests/${encodeURIComponent(id)}/done`, result);
  }

  /** Each project's state in the workspace (fetched, built, failed and why). */
  putProjectState(projects: unknown[]): Promise<unknown> {
    return this.request('PUT', '/api/workspace/projects/state', { projects });
  }

  /** The next events of a run. */
  postRunEvents(run: string, events: RunEvent[]): Promise<unknown> {
    return this.request('POST', `/api/workspace/runs/${encodeURIComponent(run)}/events`, { events });
  }

  /** The trigger stream: the workspace's, or with `route` a connector's (/api/connector/triggers). */
  openTriggers(signal: AbortSignal, route = '/api/workspace/triggers'): Promise<Response> {
    this.takesLooks = true;
    return this.send('GET', route, { headers: { ...this.headers(undefined, 'text/event-stream'), 'x-board-knows': abilitiesHeader(this.knows) }, signal });
  }
}

/**
 * Reads a trigger of the stream and carries it out once: the same trigger twice (after a
 * reconnect) gets the same answer. A trigger is known by its type and its id: a job's `job-stop`
 * carries the job's id. `needsType`: one without a `type` is invalid too. Null for an event that is
 * not a trigger and for an invalid one, which is logged.
 */
export function takeTrigger(
  event: SseEvent,
  o: { seen: Map<string, Promise<TriggerResult>>; carryOut: (trigger: Trigger) => Promise<TriggerResult>; log: Logger; needsType: boolean },
): { trigger: Trigger; result: Promise<TriggerResult> } | null {
  if (event.event !== 'trigger') return null;
  let trigger: Trigger;
  try {
    trigger = JSON.parse(event.data) as Trigger;
  } catch {
    o.log.warn('trigger.invalid', { reason: 'data is not JSON' });
    return null;
  }
  if (!trigger || typeof trigger.id !== 'string' || !trigger.id || (o.needsType && typeof trigger.type !== 'string')) {
    o.log.warn('trigger.invalid', { reason: o.needsType ? 'no id or type' : 'no id' });
    return null;
  }
  const key = `${String(trigger.type)}:${trigger.id}`;
  let result = o.seen.get(key);
  if (!result) {
    result = o.carryOut(trigger);
    o.seen.set(key, result);
    if (o.seen.size > 200) o.seen.delete(o.seen.keys().next().value as string);
  }
  return { trigger, result };
}

/**
 * Posts an answer the hub waits for (`<what>`: its log lines are `<what>-rejected` and
 * `<what>-failed`): `tries` tries with `waitMs` between them, none after a refusal or once `stopped`.
 */
export async function postAnswer(post: () => Promise<unknown>, o: { what: string; fields: Record<string, unknown>; log: Logger; tries: number; waitMs: (attempt: number, failure: unknown) => number; stopped: () => boolean }): Promise<void> {
  for (let attempt = 0; attempt < o.tries && !o.stopped(); attempt++) {
    try {
      await post();
      return;
    } catch (error) {
      if (error instanceof HubError && !error.retryable) {
        o.log.warn(`${o.what}-rejected`, { ...o.fields, error: errorText(error) });
        return;
      }
      if (attempt === o.tries - 1) o.log.warn(`${o.what}-failed`, { ...o.fields, error: errorText(error) });
      else await new Promise((r) => setTimeout(r, o.waitMs(attempt, error)));
    }
  }
}

/**
 * Posts a trigger's result. The hub counts a trigger as failed after 60 s, so a few quick retries
 * are all that is useful: four tries, none after a refusal or once `stopped`.
 */
export function answerTrigger(post: () => Promise<unknown>, o: { id: string; log: Logger; retryMinMs: number; stopped: () => boolean }): Promise<void> {
  return postAnswer(post, { what: 'trigger.answer', fields: { id: o.id }, log: o.log, tries: 4, waitMs: (attempt, failure) => retryDelay(attempt, o.retryMinMs, 8000, failure), stopped: o.stopped });
}

interface TriggerStreamOptions {
  open: (signal: AbortSignal) => Promise<Response>;
  onOpen: () => void;
  onEvent: (event: SseEvent) => void;
  log: Logger;
  minDelayMs?: number;
  maxDelayMs?: number;
  /** The hub sends a comment every 25 s; silence for this long means the connection is dead. */
  idleTimeoutMs?: number;
}

/**
 * Holds `GET /api/workspace/triggers` open (the workspace counts as online meanwhile) and
 * reconnects with backoff from 1 to 30 seconds whenever it fails or ends.
 */
export class TriggerStream {
  private readonly opts: Required<TriggerStreamOptions>;
  private readonly stopper = new AbortController();
  private current: AbortController | null = null;
  private loop: Promise<void> | null = null;
  connected = false;
  /**
   * The hub's last answer to the stream was 401: it does not take this workspace now (its token was
   * ended, or its account suspended); false again once it connects.
   */
  refused = false;

  constructor(opts: TriggerStreamOptions) {
    this.opts = { ...opts, minDelayMs: opts.minDelayMs ?? 1000, maxDelayMs: opts.maxDelayMs ?? 30_000, idleTimeoutMs: opts.idleTimeoutMs ?? 60_000 };
  }

  start(): void {
    this.loop ??= this.run();
  }

  async stop(): Promise<void> {
    this.stopper.abort();
    this.current?.abort();
    await this.loop;
  }

  private async run(): Promise<void> {
    const { log } = this.opts;
    let attempt = 0;
    while (!this.stopper.signal.aborted) {
      const controller = new AbortController();
      this.current = controller;
      let idle: ReturnType<typeof setTimeout> | undefined;
      let outcome = { event: 'triggers.disconnected', reason: 'the hub closed the stream' };
      let failure: unknown;
      const resetIdle = () => {
        if (idle) clearTimeout(idle);
        idle = setTimeout(() => controller.abort(new Error('no keep-alive from the hub')), this.opts.idleTimeoutMs);
      };
      try {
        resetIdle();
        const res = await this.opts.open(controller.signal);
        if (!res.ok || !res.body) {
          const refused = await hubError('GET', '/api/workspace/triggers', res);
          throw res.status === 401 ? new HubError('GET', '/api/workspace/triggers', 401, refused.code, 'the hub does not accept BOARD_TOKEN') : refused;
        }
        attempt = 0;
        this.connected = true;
        this.refused = false;
        log.info('triggers.connected');
        this.opts.onOpen();
        const parser = new SseParser();
        const decoder = new TextDecoder();
        const reader = res.body.getReader();
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            resetIdle();
            for (const event of parser.push(decoder.decode(value, { stream: true }))) {
              try {
                this.opts.onEvent(event);
              } catch (error) {
                log.error('triggers.handler-failed', { error: errorText(error) });
              }
            }
          }
        } finally {
          reader.releaseLock();
        }
      } catch (error) {
        failure = error;
        if (error instanceof HubError && error.status === 401) this.refused = true;
        const reason = controller.signal.aborted ? errorText(controller.signal.reason) : errorText(error);
        outcome = { event: this.connected ? 'triggers.disconnected' : 'triggers.connect-failed', reason };
      } finally {
        if (idle) clearTimeout(idle);
        this.connected = false;
        controller.abort();
      }
      if (this.stopper.signal.aborted) break;
      const delay = retryDelay(attempt++, this.opts.minDelayMs, this.opts.maxDelayMs, failure);
      log.warn(outcome.event, { reason: outcome.reason, retryInMs: delay });
      await sleep(delay, this.stopper.signal);
    }
    this.current = null;
  }
}
