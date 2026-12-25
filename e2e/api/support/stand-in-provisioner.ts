// A stand-in for the provisioner, for the hub's tests and the end-to-end tests: it speaks the hub's
// Unix socket as the real one does, with its `bp_` token. It holds GET /api/provisioner/jobs and
// keeps every `job` event and comment line it reads, and sends the reports and the inventory the
// tests give it. It makes no workspace: a test plays the runner with the token a `create` carried.
//
// As the real one does: the newest copy of a job is the one it has (a newer one replaces an older,
// its token included); its `accepted` names that copy's token, and nothing else of a job is reported
// before the hub answered that with 200 (steps() stops otherwise); after a restart it reports a job
// it had accepted as interrupted.

import { createHash } from 'node:crypto';
import http from 'node:http';

export interface StandInJob {
  id: string;
  /** start and stop wake a sleeping workspace and put it to sleep. */
  type: 'create' | 'remove' | 'start' | 'stop';
  handle: string;
  token?: string;
  /** Every field the event carried, to check that there are no others. */
  raw: Record<string, unknown>;
}

export interface SocketAnswer {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  text: string;
}

export interface SocketRequest {
  /** Sent as `Authorization: Bearer <token>`. */
  token?: string;
  body?: unknown;
  /** A body as it is, not as JSON. */
  raw?: string | Buffer;
  headers?: Record<string, string>;
}

/** One request over the hub's socket. */
export function socketRequest(socketPath: string, method: string, path: string, init: SocketRequest = {}): Promise<SocketAnswer> {
  return new Promise((resolve, reject) => {
    const payload = init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body));
    const headers: Record<string, string> = { host: 'hub', ...init.headers };
    if (init.token !== undefined) headers.authorization = `Bearer ${init.token}`;
    if (payload !== undefined) {
      headers['content-type'] ??= 'application/json';
      headers['content-length'] = String(Buffer.byteLength(payload));
    }
    // A socket of its own for each request, closed after its answer.
    const request = http.request({ socketPath, method, path, headers, agent: false }, (response) => collect(response, resolve, reject));
    request.on('error', reject);
    if (payload !== undefined) request.write(payload);
    request.end();
  });
}

function collect(response: http.IncomingMessage, resolve: (answer: SocketAnswer) => void, reject: (error: Error) => void): void {
  const chunks: Buffer[] = [];
  response.on('data', (chunk: Buffer) => chunks.push(chunk));
  response.on('end', () => {
    const text = Buffer.concat(chunks).toString('utf8');
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // Not JSON: the text.
    }
    resolve({ status: response.statusCode ?? 0, body, text });
  });
  response.on('error', reject);
}

/**
 * A body of `bytes` bytes, sent bit by bit until the hub answers, as a client does that sees the
 * answer: with its length declared, or chunked without one. The hub's answer to a body over its
 * limit comes before the body is read, and the connection then closes.
 */
export function oversizedRequest(socketPath: string, method: string, path: string, token: string, bytes: number, chunked = false): Promise<SocketAnswer> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { host: 'hub', authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    if (!chunked) headers['content-length'] = String(bytes);
    let answered = false;
    // Kept alive: the hub then reads the rest of a body it refused by its declared length and the
    // answer arrives; with `Connection: close` it closes at once after answering, while this still writes.
    const agent = new http.Agent({ keepAlive: true });
    const done = (answer: SocketAnswer) => {
      agent.destroy();
      resolve(answer);
    };
    const request = http.request({ socketPath, method, path, headers, agent }, (response) => {
      answered = true;
      collect(response, done, reject);
    });
    // Writing into a connection the hub closed: after an answer, that error is not the answer; without
    // one (the hub stopped reading a chunked body at its limit), status 0 says the connection closed.
    request.on('error', () => setTimeout(() => (answered ? undefined : done({ status: 0, body: null, text: '' })), 200));
    let sent = 0;
    const piece = Buffer.alloc(16 * 1024, 'x');
    request.write('{"pad":"');
    sent += 8;
    const more = () => {
      if (answered || request.destroyed) return;
      if (sent + piece.length + 2 >= bytes) {
        request.end(`${'x'.repeat(Math.max(0, bytes - sent - 2))}"}`);
        return;
      }
      sent += piece.length;
      if (request.write(piece)) setImmediate(more);
      else request.once('drain', more);
    };
    more();
  });
}

function waitUntil<T>(check: () => T | undefined, timeoutMs: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const look = () => {
      const value = check();
      if (value !== undefined) return resolve(value);
      if (Date.now() > deadline) return reject(new Error(`timed out waiting for ${what}`));
      setTimeout(look, 20);
    };
    look();
  });
}

export class StandInProvisioner {
  readonly socketPath: string;
  token: string;
  /** Every job the hub wrote to this stream, in order. */
  readonly jobs: StandInJob[] = [];
  /** The comment lines it read (`: connected`, `: keepalive`). */
  readonly comments: string[] = [];
  /** Resolves when the stream ends, from either side. */
  ended: Promise<void> = Promise.resolve();
  #request: http.ClientRequest | null = null;
  #open = false;

  constructor(socketPath: string, token: string) {
    this.socketPath = socketPath;
    this.token = token;
  }

  get open(): boolean {
    return this.#open;
  }

  /** Holds the job stream; resolves with the status of its answer (200 once it is open). */
  connect(): Promise<number> {
    return new Promise((resolve, reject) => {
      let settle: () => void = () => {};
      this.ended = new Promise((done) => (settle = done));
      const request = http.request({ socketPath: this.socketPath, method: 'GET', path: '/api/provisioner/jobs', headers: { host: 'hub', authorization: `Bearer ${this.token}` }, agent: false }, (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          response.on('end', () => settle());
          resolve(response.statusCode ?? 0);
          return;
        }
        this.#open = true;
        let buffer = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          buffer += chunk;
          let index: number;
          while ((index = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, index);
            buffer = buffer.slice(index + 2);
            let event = 'message';
            let data = '';
            for (const line of block.split('\n')) {
              if (line.startsWith(':')) this.comments.push(line.slice(1).trim());
              else if (line.startsWith('event: ')) event = line.slice(7);
              else if (line.startsWith('data: ')) data += line.slice(6);
            }
            if (event === 'job' && data) {
              const raw = JSON.parse(data) as Record<string, unknown>;
              this.jobs.push({ id: String(raw.id), type: raw.type as StandInJob['type'], handle: String(raw.handle), token: raw.token as string | undefined, raw });
            }
          }
        });
        const end = () => {
          this.#open = false;
          settle();
        };
        response.on('end', end);
        response.on('close', end);
        response.on('error', end);
        resolve(200);
      });
      request.on('error', (error) => {
        this.#open = false;
        settle();
        reject(error);
      });
      request.end();
      this.#request = request;
    });
  }

  /** The first job (from `from` on) that matches. */
  waitForJob(predicate: (job: StandInJob) => boolean = () => true, timeoutMs = 4000, from = 0): Promise<StandInJob> {
    return waitUntil(() => this.jobs.slice(from).find(predicate), timeoutMs, 'a job');
  }

  request(method: string, path: string, init: SocketRequest = {}): Promise<SocketAnswer> {
    return socketRequest(this.socketPath, method, path, { token: this.token, ...init });
  }

  report(id: string, body: unknown): Promise<SocketAnswer> {
    return this.request('POST', `/api/provisioner/jobs/${id}/events`, { body });
  }

  /** The newest copy of a job this stream got, or undefined. */
  copy(id: string): StandInJob | undefined {
    return this.jobs.filter((job) => job.id === id).at(-1);
  }

  /** What `accepted` names: the first 16 hexadecimal characters of the SHA-256 of the token, or nothing. */
  static tokenRef(token: string | undefined): string | undefined {
    return token === undefined ? undefined : createHash('sha256').update(token, 'utf8').digest('hex').slice(0, 16);
  }

  /** A step; `accepted` names the token of the newest copy of a create it has. */
  step(id: string, step: 'accepted' | 'network' | 'volumes' | 'prepare' | 'start'): Promise<SocketAnswer> {
    const token = step === 'accepted' ? StandInProvisioner.tokenRef(this.copy(id)?.token) : undefined;
    return this.report(id, token === undefined ? { step } : { step, token });
  }

  /** A job it had accepted and not ended when it was stopped. */
  interrupted(id: string): Promise<SocketAnswer> {
    return this.done(id, false, 'docker_error', 'interrupted by a restart', null);
  }

  /** Every step of a create, as the provisioner's script prints them. */
  async steps(id: string): Promise<void> {
    for (const step of ['accepted', 'network', 'volumes', 'prepare', 'start'] as const) {
      const answer = await this.step(id, step);
      if (answer.status !== 200) throw new Error(`step ${step}: ${answer.status} ${answer.text}`);
    }
  }

  held(id: string, until: string | null): Promise<SocketAnswer> {
    return this.report(id, { held: true, until });
  }

  done(id: string, ok: boolean, code: string | null = null, message = ok ? 'started' : 'it went wrong', image: string | null = 'board-workspace:latest'): Promise<SocketAnswer> {
    return this.report(id, { done: true, ok, code, message, image });
  }

  inventory(body: unknown): Promise<SocketAnswer> {
    return this.request('PUT', '/api/provisioner/inventory', { body });
  }

  disconnect(): Promise<void> {
    this.#request?.destroy();
    this.#request = null;
    return this.ended;
  }
}

/** An inventory as the provisioner sends it. */
export function inventoryOf(machine: string, handles: string[] = []): Record<string, unknown> {
  return {
    machine,
    workspaces: handles.map((handle) => ({ handle, running: true, managed: true, memory: 1610612736, deleteAt: null })),
    capacity: { maxWorkspaces: 8, workspaces: handles.length, memoryBudget: '12g', memoryCommitted: handles.length * 1610612736 },
  };
}
