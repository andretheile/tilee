// The hub's paths on its Unix socket, as the provisioner uses them: it holds
// `GET /api/provisioner/jobs`, reports with `POST /api/provisioner/jobs/:id/events` and sends
// `PUT /api/provisioner/inventory`; and `POST /api/provisioner/admin` for this machine's scripts. It listens on nothing. The token is read from its file at every
// connection, so that a new one needs no restart, and goes nowhere but into the Authorization
// header.

import fs from 'node:fs';
import http from 'node:http';
import { JOB_ID_PATTERN, PROVISIONER_TOKEN_PATTERN } from './checks.ts';
import { errorText, type Logger } from './log.ts';
import { SseParser, type SseItem } from './sse.ts';

class HubError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** The provisioner's token from its file, checked for its form. Throws with a message that never holds the file's content. */
export function readToken(file: string): string {
  let text: string;
  try {
    // A token is 46 characters; a file much larger is not one.
    const fd = fs.openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(256);
      const n = fs.readSync(fd, buffer, 0, buffer.length, 0);
      text = buffer.subarray(0, n).toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    throw new Error(`the token file ${file} cannot be read (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
  }
  const token = text.trim();
  if (!PROVISIONER_TOKEN_PATTERN.test(token)) throw new Error(`the token file ${file} does not hold a provisioner token (bp_ and 43 url-safe characters)`);
  return token;
}

interface HubClientOptions {
  socket: string;
  tokenFile: string;
  /** Time limit of one report or inventory. */
  timeoutMs?: number;
}

/** The most bytes of a hub's answer read; an answer is `{ "ok": true }` or an error. */
const ANSWER_LIMIT = 64 * 1024;

export class HubClient {
  private readonly opts: HubClientOptions;

  constructor(opts: HubClientOptions) {
    this.opts = opts;
  }

  /** One request on the socket with a JSON body; resolves with the status and the parsed answer. */
  async send(method: 'POST' | 'PUT', route: string, body: unknown): Promise<{ status: number; code: string }> {
    const { status, text } = await this.request(method, route, body, this.opts.timeoutMs ?? 30_000);
    return { status, code: errorCode(text) };
  }

  /**
   * An admin command for a workspace of this machine, on behalf of the machine's scripts
   * (hub/src/machine-admin.ts): the hub's exit code and lines, or null when it gave no such answer. The
   * hub may take 90 seconds, to wake a workspace.
   */
  async admin(args: readonly string[]): Promise<{ code: number; out: string[]; err: string[] } | null> {
    const { status, text } = await this.request('POST', '/api/provisioner/admin', { args }, 100_000);
    return status === 200 ? adminAnswer(text) : null;
  }

  private request(method: 'POST' | 'PUT', route: string, body: unknown, timeout: number): Promise<{ status: number; text: string }> {
    const token = readToken(this.opts.tokenFile);
    const payload = Buffer.from(JSON.stringify(body));
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          socketPath: this.opts.socket,
          method,
          path: route,
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': payload.length, connection: 'close' },
          timeout,
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            if (text.length < ANSWER_LIMIT) text += chunk.slice(0, ANSWER_LIMIT - text.length);
          });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
          res.on('error', reject);
        },
      );
      req.on('timeout', () => req.destroy(new Error('the hub did not answer in time')));
      req.on('error', reject);
      req.end(payload);
    });
  }

  /** `POST /api/provisioner/jobs/:id/events`. The id is checked for its form before it goes into the path. */
  postEvent(id: string, body: Record<string, unknown>) {
    if (!JOB_ID_PATTERN.test(id)) throw new Error('not a job id');
    return this.send('POST', `/api/provisioner/jobs/${id}/events`, body);
  }

  putInventory(body: unknown) {
    return this.send('PUT', '/api/provisioner/inventory', body);
  }

  /** Opens `GET /api/provisioner/jobs`. Resolves with the response once its head has arrived. */
  openStream(signal: AbortSignal): Promise<http.IncomingMessage> {
    const token = readToken(this.opts.tokenFile);
    return new Promise((resolve, reject) => {
      const req = http.request({
        socketPath: this.opts.socket,
        method: 'GET',
        path: '/api/provisioner/jobs',
        headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' },
        signal,
      });
      req.on('response', resolve);
      req.on('error', reject);
      req.end();
    });
  }
}

function errorCode(text: string): string {
  try {
    const parsed = JSON.parse(text) as { error?: { code?: unknown } };
    return typeof parsed?.error?.code === 'string' ? parsed.error.code.slice(0, 60) : '';
  } catch {
    return '';
  }
}

/** The hub's answer to an admin command, checked as anything another program sends. */
function adminAnswer(text: string): { code: number; out: string[]; err: string[] } | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const { code, out, err } = (raw ?? {}) as Record<string, unknown>;
  const lines = (v: unknown): v is string[] => Array.isArray(v) && v.every((line) => typeof line === 'string');
  return Number.isInteger(code) && lines(out) && lines(err) ? { code: code as number, out, err } : null;
}

export function backoffDelay(attempt: number, minMs: number, maxMs: number): number {
  return Math.min(maxMs, minMs * 2 ** Math.min(attempt, 30));
}

interface JobStreamOptions {
  client: HubClient;
  log: Logger;
  /** Each item the parser completed: events, comments and what it dropped. */
  onItem: (item: SseItem) => void;
  /** Called once the hub answered 200, before any event. */
  onOpen: () => void;
  onClose: () => void;
  /** Backoff from 1 to 30 seconds. */
  minDelayMs?: number;
  maxDelayMs?: number;
  /** The hub sends a comment every 25 s; silence for this long means the connection is dead. */
  idleTimeoutMs?: number;
}

/** Holds the job stream open and connects again with backoff whenever it fails or ends. */
export class JobStream {
  private readonly stopper = new AbortController();
  private current: AbortController | null = null;
  private loop: Promise<void> | null = null;
  connected = false;
  connectedSince: number | null = null;
  private readonly opts: JobStreamOptions;

  constructor(opts: JobStreamOptions) {
    this.opts = opts;
  }

  start(): void {
    this.loop ??= this.run();
  }

  async stop(): Promise<void> {
    this.stopper.abort();
    this.current?.abort();
    await this.loop;
  }

  /** Ends the current connection; the loop connects again (after the usual delay). */
  reconnect(): void {
    this.current?.abort(new Error('connecting again'));
  }

  private async run(): Promise<void> {
    const { log } = this.opts;
    const min = this.opts.minDelayMs ?? 1000;
    const max = this.opts.maxDelayMs ?? 30_000;
    const idleMs = this.opts.idleTimeoutMs ?? 75_000;
    let attempt = 0;
    while (!this.stopper.signal.aborted) {
      const controller = new AbortController();
      this.current = controller;
      let idle: ReturnType<typeof setTimeout> | undefined;
      const resetIdle = () => {
        if (idle) clearTimeout(idle);
        idle = setTimeout(() => controller.abort(new Error('no keep-alive from the hub')), idleMs);
      };
      let reason = 'the hub closed the stream';
      let wasOpen = false;
      try {
        resetIdle();
        const res = await this.opts.client.openStream(controller.signal);
        if (res.statusCode !== 200) {
          let text = '';
          res.setEncoding('utf8');
          for await (const chunk of res) {
            text += chunk;
            if (text.length > 4096) break;
          }
          res.destroy();
          const code = errorCode(text);
          throw new HubError(res.statusCode ?? 0, code, res.statusCode === 401 ? 'the hub does not accept the provisioner\'s token' : `the hub answered ${res.statusCode}${code ? ` ${code}` : ''}`);
        }
        attempt = 0;
        wasOpen = true;
        this.connected = true;
        this.connectedSince = Date.now();
        log.info('hub.connected');
        this.opts.onOpen();
        const parser = new SseParser();
        res.setEncoding('utf8');
        await new Promise<void>((resolve, reject) => {
          res.on('data', (chunk: string) => {
            resetIdle();
            for (const item of parser.push(chunk)) {
              try {
                this.opts.onItem(item);
              } catch (error) {
                log.error('hub.event-failed', { error: errorText(error) });
              }
            }
          });
          res.on('end', resolve);
          res.on('close', resolve);
          res.on('error', reject);
          controller.signal.addEventListener('abort', () => {
            res.destroy();
            resolve();
          });
        });
        if (controller.signal.aborted) reason = errorText(controller.signal.reason);
      } catch (error) {
        reason = controller.signal.aborted ? errorText(controller.signal.reason) : errorText(error);
        if (error instanceof HubError && error.status === 401) log.error('hub.token-refused', { message: 'make a new token: scripts/start-provisioner --new-token' });
      } finally {
        if (idle) clearTimeout(idle);
        controller.abort();
        if (this.connected) {
          this.connected = false;
          this.connectedSince = null;
          this.opts.onClose();
        }
      }
      if (this.stopper.signal.aborted) break;
      const delay = backoffDelay(attempt++, min, max);
      log.warn(wasOpen ? 'hub.disconnected' : 'hub.connect-failed', { reason, retryInMs: delay });
      await sleep(delay, this.stopper.signal);
    }
    this.current = null;
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}
