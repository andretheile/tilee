// A stand-in for the hub's side of the provisioner's paths, for the provisioner's tests: a
// server on a Unix socket that serves the three paths and nothing else, takes exactly the bodies the
// hub takes, and keeps a job's states and the order of its reports as the hub does, so that
// a report of another shape or out of order fails a test here before it fails against the real hub.
//
//   GET  /api/provisioner/jobs            event stream; `job` events; at every connection the jobs
//                                         that are queued, sent or held, oldest first, each with a
//                                         new token, never an accepted one; a comment every 25 s
//   POST /api/provisioner/jobs/:id/events { step [, token] } | { held, until } | { done, ok, code, message, image }
//   PUT  /api/provisioner/inventory       { machine, workspaces: [...], capacity: {...} }
//
// The order: a job becomes accepted only by `accepted`, which for a create names the first
// 16 hexadecimal characters of the SHA-256 of its current token (else 409 stale_token; repeated with
// the same token, 200 again). Before that only `held` and a `done` with ok false are taken; any other
// step, or a `done` with ok true, is 409 not_accepted. `held` once accepted is 409 already_accepted.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { redact } from '../src/checks.ts';

export const STEPS = ['accepted', 'network', 'volumes', 'prepare', 'start'];
export const CODES = ['invalid_job', 'busy', 'exists_unmanaged', 'not_managed', 'full', 'memory_budget', 'image_missing', 'hub_missing', 'prepare_failed', 'start_failed', 'docker_error', 'no_connect', 'timeout'];

const urlSafe = (n: number) => crypto.randomBytes(n).toString('base64url').slice(0, n);
/** Never an id that by chance holds what looks like a token: the log would mask it, and a test that looks for it would wait in vain. */
export const newJobId = (): string => {
  for (;;) {
    const id = `pj_${urlSafe(22)}`;
    if (redact(id) === id) return id;
  }
};
export const newWorkspaceToken = () => `bw_${urlSafe(43)}`;
export const newProvisionerToken = () => `bp_${urlSafe(43)}`;
export const hash16 = (token: string) => crypto.createHash('sha256').update(token, 'utf8').digest('hex').slice(0, 16);

export type HubState = 'queued' | 'sent' | 'accepted' | 'held' | 'done';

export interface HubJob {
  id: string;
  type: string;
  handle: string;
  state: HubState;
  /** The job's current token: the one written last, or made without writing (rotate). */
  current: string | null;
  /** Every body the provisioner posted for it, in order; a refused one with `refused: <status>` and `why: <code>`. */
  events: Array<Record<string, unknown>>;
  /** The tokens written with it, newest last. */
  tokens: string[];
  /** Extra fields written with the job, to try what the provisioner refuses. */
  raw?: Record<string, unknown>;
}

export interface StandInHubOptions {
  socketPath: string;
  token: string;
  keepAliveMs?: number;
  /** The workspace token a create gets when it is written; random by default. */
  makeToken?: (handle: string) => string;
  socketMode?: number;
}

function error(res: http.ServerResponse, status: number, code: string, message = code): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { code, message } }));
}

const exact = (o: Record<string, unknown>, keys: string[]) => Object.keys(o).sort().join(',') === [...keys].sort().join(',');
const isTime = (v: unknown) => typeof v === 'string' && !Number.isNaN(Date.parse(v)) && /^\d{4}-\d\d-\d\dT/.test(v);

/** The bodies of the events path, exactly (whether a token belongs is the job's type's question). */
export function validEvent(body: unknown): boolean {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return false;
  const b = body as Record<string, unknown>;
  if ('step' in b) {
    if (b.step === 'accepted' && 'token' in b) return exact(b, ['step', 'token']) && typeof b.token === 'string' && /^[0-9a-f]{16}$/.test(b.token);
    return exact(b, ['step']) && STEPS.includes(b.step as string);
  }
  if ('held' in b) return exact(b, ['held', 'until']) && b.held === true && (b.until === null || isTime(b.until));
  if ('done' in b) {
    if (!exact(b, ['done', 'ok', 'code', 'message', 'image']) || b.done !== true || typeof b.ok !== 'boolean') return false;
    if (b.ok ? b.code !== null : !CODES.includes(b.code as string)) return false;
    return typeof b.message === 'string' && b.message.length <= 500 && typeof b.image === 'string' && b.image.length > 0;
  }
  return false;
}

/** The inventory's body, exactly. */
export function validInventory(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) return false;
  const b = body as Record<string, unknown>;
  if (!exact(b, ['machine', 'workspaces', 'capacity']) || typeof b.machine !== 'string' || !Array.isArray(b.workspaces)) return false;
  for (const w of b.workspaces as unknown[]) {
    if (typeof w !== 'object' || w === null) return false;
    const x = w as Record<string, unknown>;
    // `sleep`, a boolean, only from a provisioner whose PROVISION_SLEEP is on.
    if (!exact(x, ['handle', 'running', 'managed', 'memory', 'deleteAt']) && !(exact(x, ['handle', 'running', 'managed', 'memory', 'deleteAt', 'sleep']) && typeof x.sleep === 'boolean')) return false;
    if (typeof x.handle !== 'string' || typeof x.running !== 'boolean' || typeof x.managed !== 'boolean' || typeof x.memory !== 'number') return false;
    if (!(x.deleteAt === null || isTime(x.deleteAt))) return false;
  }
  const c = b.capacity as Record<string, unknown>;
  if (typeof c !== 'object' || c === null || !exact(c, ['maxWorkspaces', 'workspaces', 'memoryBudget', 'memoryCommitted'])) return false;
  return Object.values(c).every((v) => typeof v === 'number');
}

/** The hub's order: the answer to a report in the job's state, as status and code, and the state after it. */
export function judge(job: HubJob, body: Record<string, unknown>): { status: number; code: string; next: HubState } {
  const s = job.state;
  if (s === 'done') return { status: 409, code: 'job_ended', next: s };
  if (body.step === 'accepted') {
    if (job.type === 'create') {
      if (typeof body.token !== 'string' || !job.current || body.token !== hash16(job.current)) return { status: 409, code: 'stale_token', next: s };
    } else if ('token' in body) return { status: 400, code: 'invalid_body', next: s };
    return { status: 200, code: '', next: 'accepted' };
  }
  if ('step' in body) return s === 'accepted' ? { status: 200, code: '', next: s } : { status: 409, code: 'not_accepted', next: s };
  if (body.held === true) return s === 'accepted' ? { status: 409, code: 'already_accepted', next: s } : { status: 200, code: '', next: 'held' };
  if (body.done === true) {
    if (body.ok === true && s !== 'accepted') return { status: 409, code: 'not_accepted', next: s };
    return { status: 200, code: '', next: 'done' };
  }
  return { status: 400, code: 'invalid_body', next: s };
}

export class StandInHub {
  readonly jobs = new Map<string, HubJob>();
  readonly inventories: unknown[] = [];
  readonly streams = new Set<http.ServerResponse>();
  /** Each request: method, path and whether its token was right. */
  readonly requests: Array<{ method: string; path: string; authorized: boolean }> = [];
  /** How many times the stream was opened with the right token. */
  connections = 0;
  /** While set, the stream answers this status instead. */
  refuseStream: number | null = null;
  /** While set, reports and inventories answer this status instead. */
  refuseReports: number | null = null;
  /** A hub that does not keep that order: while set, it answers a report as this says (null: as the rules say). */
  lie: ((job: HubJob, body: Record<string, unknown>) => { status: number; code: string } | null) | null = null;
  /** Jobs it does not write at a new connection, whatever their state: what a hub that breaks its order would do. */
  readonly withheld = new Set<string>();
  /** While set, an answer to `accepted` waits until releaseAccepted(). */
  private acceptGate: { promise: Promise<void>; open: () => void } | null = null;
  token: string;
  private readonly server: http.Server;
  private readonly opts: StandInHubOptions;
  private keepAlive: ReturnType<typeof setInterval> | null = null;
  private readonly waiters: Array<() => void> = [];

  constructor(opts: StandInHubOptions) {
    this.opts = opts;
    this.token = opts.token;
    this.server = http.createServer((req, res) => void this.handle(req, res));
  }

  async listen(): Promise<void> {
    fs.rmSync(this.opts.socketPath, { force: true });
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.opts.socketPath, () => resolve());
    });
    fs.chmodSync(this.opts.socketPath, this.opts.socketMode ?? 0o660);
    this.keepAlive = setInterval(() => {
      for (const s of this.streams) s.write(': keep-alive\n\n');
    }, this.opts.keepAliveMs ?? 25_000);
  }

  async close(): Promise<void> {
    if (this.keepAlive) clearInterval(this.keepAlive);
    this.releaseAccepted();
    this.dropStreams();
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  dropStreams(): void {
    for (const s of this.streams) s.destroy();
    this.streams.clear();
  }

  /** From now on, answers to `accepted` wait until releaseAccepted(). */
  holdAccepted(): void {
    let open = () => {};
    const promise = new Promise<void>((resolve) => (open = resolve));
    this.acceptGate = { promise, open };
  }

  releaseAccepted(): void {
    const gate = this.acceptGate;
    this.acceptGate = null;
    gate?.open();
  }

  /** Queues a job and writes it to every open stream. */
  queue(type: string, handle: string, raw?: Record<string, unknown>): string {
    const id = typeof raw?.id === 'string' ? raw.id : newJobId();
    this.jobs.set(id, { id, type, handle, state: 'queued', current: null, events: [], tokens: [], raw });
    for (const s of this.streams) this.writeJob(s, id);
    return id;
  }

  /** The hub's own try again: the job is queued once more and written, with a new token. */
  requeue(id: string): void {
    this.jobs.get(id)!.state = 'queued';
    for (const s of this.streams) this.writeJob(s, id);
  }

  /** Writes a job again to every open stream, whatever its state: what a hub that breaks its order would do. */
  writeAgain(id: string): void {
    for (const s of this.streams) this.writeJob(s, id);
  }

  /** A new token for the job without writing it, as when the copy that carried it was lost. */
  rotate(id: string): void {
    this.jobs.get(id)!.current = newWorkspaceToken();
  }

  /** Writes text to every open stream, as it is. */
  writeRaw(text: string): void {
    for (const s of this.streams) s.write(text);
  }

  /** Ends a job on the hub's side, as its timeout or a deletion would. */
  end(id: string): void {
    const job = this.jobs.get(id);
    if (job) job.state = 'done';
  }

  private writeJob(s: http.ServerResponse, id: string): void {
    const job = this.jobs.get(id)!;
    const body: Record<string, unknown> = { id: job.id, type: job.type, handle: job.handle };
    if (job.type === 'create') {
      const token = this.opts.makeToken ? this.opts.makeToken(job.handle) : newWorkspaceToken();
      job.tokens.push(token);
      job.current = token;
      body.token = token;
    }
    Object.assign(body, job.raw ?? {});
    if (job.state === 'queued') job.state = 'sent';
    s.write(`event: job\ndata: ${JSON.stringify(body)}\n\n`);
  }

  events(id: string): Array<Record<string, unknown>> {
    return this.jobs.get(id)?.events ?? [];
  }

  /** Every refused report of every job. */
  refused(): Array<Record<string, unknown>> {
    return [...this.jobs.values()].flatMap((j) => j.events.filter((e) => e.refused).map((e) => ({ job: j.id, ...e })));
  }

  done(id: string): Record<string, unknown> | undefined {
    return this.events(id).find((e) => e.done === true && !e.refused);
  }

  /** Resolves when `check` holds, looked at after every request and every 20 ms. */
  async until<T>(what: string, check: () => T | undefined | null | false, timeoutMs = 20_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = check();
      if (value) return value;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 20);
        this.waiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  }

  private wake(): void {
    for (const w of this.waiters.splice(0)) w();
  }

  private json(res: http.ServerResponse, status: number, code: string): void {
    if (status === 200) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } else error(res, status, code);
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = req.url ?? '';
    const authorized = req.headers.authorization === `Bearer ${this.token}`;
    this.requests.push({ method: req.method ?? '', path: url, authorized });
    try {
      if (url === '/api/provisioner/jobs' && req.method === 'GET') {
        if (!authorized) return error(res, 401, 'invalid_token');
        if (this.refuseStream) return error(res, this.refuseStream, 'refused');
        this.connections++;
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
        res.write(': connected\n\n');
        this.streams.add(res);
        res.on('close', () => this.streams.delete(res));
        // The jobs that are queued, sent or held, oldest first, each with a new token.
        for (const job of this.jobs.values()) if ((job.state === 'queued' || job.state === 'sent' || job.state === 'held') && !this.withheld.has(job.id)) this.writeJob(res, job.id);
        return;
      }
      const m = /^\/api\/provisioner\/jobs\/([^/]+)\/events$/.exec(url);
      if ((m && req.method === 'POST') || (url === '/api/provisioner/inventory' && req.method === 'PUT')) {
        if (!authorized) return error(res, 401, 'invalid_token');
        let text = '';
        for await (const chunk of req) text += chunk;
        if (this.refuseReports) return error(res, this.refuseReports, 'refused');
        let body: unknown;
        try {
          body = JSON.parse(text);
        } catch {
          return error(res, 400, 'invalid_body');
        }
        if (!m) {
          if (!validInventory(body)) return error(res, 400, 'invalid_body');
          this.inventories.push(body);
          return this.json(res, 200, '');
        }
        const job = this.jobs.get(decodeURIComponent(m[1]!));
        if (!validEvent(body)) {
          job?.events.push({ ...(body as object), refused: 400, why: 'invalid_body' });
          return error(res, 400, 'invalid_body');
        }
        if (!job) return error(res, 404, 'unknown_job');
        const b = body as Record<string, unknown>;
        if (b.step === 'accepted' && this.acceptGate) await this.acceptGate.promise;
        const told = this.lie?.(job, b) ?? null;
        const verdict = told ? { ...told, next: job.state } : judge(job, b);
        if (verdict.status !== 200) {
          job.events.push({ ...b, refused: verdict.status, why: verdict.code });
          return error(res, verdict.status, verdict.code);
        }
        job.state = verdict.next;
        job.events.push(b);
        return this.json(res, 200, '');
      }
      return error(res, 404, 'not_found');
    } finally {
      this.wake();
    }
  }
}
