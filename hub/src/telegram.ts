// Telegram's Bot API, as the hub uses it: one bot for the server, its
// token in a file, and only requests that go out from the hub to api.telegram.org. No webhook is ever
// set and no address of the hub is given to Telegram: what people write to the bot is fetched with
// long polling (`getUpdates`).
//
// The token is part of every request's path (`/bot<token>/<method>`, `/file/bot<token>/<path>`), so
// nothing here ever lets a URL, a request or a caught error out: every failure becomes a
// TelegramError whose message is its kind and status and nothing else, and Telegram's own
// description is kept only with the token taken out of it. The token is read from its file at every
// request (a new token needs no restart) and is never in a log line, an error, the environment, the
// database or the page.
//
// `TelegramLink` is the loop around the API: it polls, with timeouts and a backoff when Telegram is
// away or refuses, never faster than once a second when nothing comes, and it sends what waits in the
// database's outbox. It runs in one process only (the hub holds the duty
// `telegram` for it), and what it takes from Telegram is decided by the caller in the same
// transaction that moves the offset on, with a check that the offset is still the one it read, so
// that even a process whose lease ended unnoticed cannot take an update a second time.

import fs from 'node:fs';
import { lineFeeds, readMarkdown } from './markdown-text.ts';

/** A bot token as Telegram gives it: the bot's number, a colon and its secret. */
const TELEGRAM_TOKEN_PATTERN = /^\d{5,15}:[A-Za-z0-9_-]{30,80}$/;

/** The only address a server talks to; TELEGRAM_API_URL exists for the tests' stand-in on this machine. */
export const TELEGRAM_API = 'https://api.telegram.org';

/** Reads the bot's token: the file's text without one line end; it must look like a token. The error never holds the file's text. */
export function readTelegramToken(file: string): string {
  const text = fs.readFileSync(file, 'utf8').replace(/\r?\n$/, '');
  if (!TELEGRAM_TOKEN_PATTERN.test(text)) throw new Error('the file holds no bot token (a number, a colon and 30 or more letters, digits, "-" and "_")');
  return text;
}

type TelegramErrorKind = 'token' | 'network' | 'timeout' | 'aborted' | 'too_large' | 'invalid' | 'refused';

/** What went wrong with a request, without its URL: a kind, Telegram's status and its retry_after. */
export class TelegramError extends Error {
  readonly kind: TelegramErrorKind;
  /** Telegram's error_code (or the HTTP status), when it answered. */
  readonly status: number | null;
  /** Seconds to wait, from a 429's `parameters.retry_after`. */
  readonly retryAfter: number | null;
  /** Node's error code of a network failure (ECONNREFUSED), or Telegram's description without the token, at most 200 characters. */
  readonly detail: string;
  /** Whether the request may have reached Telegram (a send that may have arrived is not sent again). */
  readonly mayHaveArrived: boolean;
  /**
   * Of an answer that was too large: its first bytes (at most HEAD_BYTES), Telegram's own text, so that
   * the update it began with can be named and passed over. Never logged.
   */
  readonly head: Buffer | null;

  constructor(kind: TelegramErrorKind, options: { status?: number | null; retryAfter?: number | null; detail?: string; mayHaveArrived?: boolean; head?: Buffer } = {}) {
    super(`telegram ${kind}${options.status ? ` ${options.status}` : ''}`);
    this.name = 'TelegramError';
    this.kind = kind;
    this.status = options.status ?? null;
    this.retryAfter = options.retryAfter ?? null;
    this.detail = options.detail ?? '';
    this.mayHaveArrived = options.mayHaveArrived ?? false;
    this.head = options.head ?? null;
    // Not enumerable: what Telegram sent is nobody's business in an inspection of the error.
    Object.defineProperty(this, 'head', { enumerable: false });
  }

  /** One short piece for a log line: the kind, the status and the detail. */
  get short(): string {
    return [this.kind, this.status ?? '', this.detail].filter((part) => part !== '').join(' ');
  }
}

/** Telegram's text with the token, and anything shaped like one, taken out; one line of at most 200 characters. */
export function cleanDetail(text: unknown, token: string | null): string {
  if (typeof text !== 'string') return '';
  let clean = token ? text.split(token).join('[token]') : text;
  clean = clean.replace(/\d{5,15}:[A-Za-z0-9_-]{20,}/g, '[token]').replace(/bot[^\s/]*\//gi, 'bot[token]/');
  // eslint-disable-next-line no-control-regex
  clean = clean.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();
  return [...clean].slice(0, 200).join('');
}

/** Network errors after which the request surely did not reach Telegram. */
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNABORTED']);

function networkCode(error: unknown): string {
  // fetch's error is a TypeError whose cause is Node's; only its code, never its message, which may hold the address.
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  const code = cause && typeof cause.code === 'string' ? cause.code : (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{2,40}$/.test(code) ? code : 'error';
}

/** What a too large answer keeps of its beginning. */
const HEAD_BYTES = 64 * 1024;

/**
 * Reads a body of at most `max` bytes; a larger one is cut off as soon as that is known (also when it
 * declares a larger length), and its error keeps its first HEAD_BYTES.
 */
async function readLimited(res: Response, max: number): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length') ?? NaN);
  const reader = res.body?.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  let over = Number.isFinite(declared) && declared > max;
  while (reader) {
    // Too large: only as much more as the head needs is read.
    if (over && size >= HEAD_BYTES) break;
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    chunks.push(Buffer.from(value));
    if (size > max) over = true;
  }
  if (over) {
    await reader?.cancel().catch(() => {});
    throw new TelegramError('too_large', { status: res.status, mayHaveArrived: true, head: Buffer.concat(chunks).subarray(0, HEAD_BYTES) });
  }
  return Buffer.concat(chunks);
}

interface CallOptions {
  timeoutMs: number;
  /** The largest answer taken; larger ones are refused as `too_large`. 1 MB unless set. */
  maxBytes?: number;
  signal?: AbortSignal;
}

export class TelegramApi {
  readonly #tokenFile: string;
  readonly #base: string;
  readonly #fetch: typeof fetch;

  constructor(options: { tokenFile: string; apiUrl: string; fetch?: typeof fetch }) {
    this.#tokenFile = options.tokenFile;
    this.#base = options.apiUrl.replace(/\/+$/, '');
    this.#fetch = options.fetch ?? fetch;
  }

  #token(): string {
    try {
      return readTelegramToken(this.#tokenFile);
    } catch (error) {
      throw new TelegramError('token', { detail: networkCode(error) === 'error' ? 'no bot token in the file' : networkCode(error) });
    }
  }

  /** A request to the bot's API; its `result`, or a TelegramError. */
  async call<T>(method: string, params: Record<string, unknown>, options: CallOptions): Promise<T> {
    const token = this.#token();
    const body = await this.#request(`/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) }, options, options.maxBytes ?? 1024 * 1024);
    let parsed: { ok?: unknown; result?: unknown; error_code?: unknown; description?: unknown; parameters?: { retry_after?: unknown } };
    try {
      parsed = JSON.parse(body.bytes.toString('utf8')) as typeof parsed;
    } catch {
      throw new TelegramError('invalid', { status: body.status, mayHaveArrived: true });
    }
    if (parsed === null || typeof parsed !== 'object') throw new TelegramError('invalid', { status: body.status, mayHaveArrived: true });
    if (parsed.ok === true && body.status >= 200 && body.status < 300) return parsed.result as T;
    const status = typeof parsed.error_code === 'number' && Number.isInteger(parsed.error_code) ? parsed.error_code : body.status;
    const retry = parsed.parameters?.retry_after;
    throw new TelegramError('refused', {
      status,
      retryAfter: typeof retry === 'number' && Number.isFinite(retry) && retry > 0 ? Math.min(retry, 24 * 60 * 60) : null,
      detail: cleanDetail(parsed.description, token),
      // Telegram answered that it did not do it; a 5xx may come from in front of it after all.
      mayHaveArrived: status >= 500,
    });
  }

  /** Uploads a picture (`sendPhoto`) or file (`sendDocument`) to a Telegram chat, into a topic of it with `threadId`. */
  async sendFile<T>(
    method: 'sendPhoto' | 'sendDocument',
    field: 'photo' | 'document',
    chatId: string,
    filename: string,
    mimeType: string,
    bytes: Buffer,
    caption: string | null,
    options: CallOptions & { threadId?: number | null },
  ): Promise<T> {
    const token = this.#token();
    const form = new FormData();
    form.set('chat_id', chatId);
    if (isThread(options.threadId)) form.set('message_thread_id', String(options.threadId));
    if (caption) form.set('caption', caption);
    form.set(field, new Blob([new Uint8Array(bytes)], { type: mimeType }), filename);
    const body = await this.#request(`/bot${token}/${method}`, { method: 'POST', body: form }, options, options.maxBytes ?? 1024 * 1024);
    let parsed: { ok?: unknown; result?: unknown; error_code?: unknown; description?: unknown; parameters?: { retry_after?: unknown } };
    try {
      parsed = JSON.parse(body.bytes.toString('utf8')) as typeof parsed;
    } catch {
      throw new TelegramError('invalid', { status: body.status, mayHaveArrived: true });
    }
    if (parsed === null || typeof parsed !== 'object') throw new TelegramError('invalid', { status: body.status, mayHaveArrived: true });
    if (parsed.ok === true && body.status >= 200 && body.status < 300) return parsed.result as T;
    const status = typeof parsed.error_code === 'number' && Number.isInteger(parsed.error_code) ? parsed.error_code : body.status;
    const retry = parsed.parameters?.retry_after;
    throw new TelegramError('refused', {
      status,
      retryAfter: typeof retry === 'number' && Number.isFinite(retry) && retry > 0 ? Math.min(retry, 24 * 60 * 60) : null,
      detail: cleanDetail(parsed.description, token),
      mayHaveArrived: status >= 500,
    });
  }

  /** A file of the bot's (`getFile`'s `file_path`), of at most `maxBytes`: cut off as soon as it is larger, whatever it declared. */
  async download(filePath: string, options: CallOptions & { maxBytes: number }): Promise<Buffer> {
    if (!/^[A-Za-z0-9_./-]{1,256}$/.test(filePath) || filePath.includes('..')) throw new TelegramError('invalid', { detail: 'file path' });
    const token = this.#token();
    const body = await this.#request(`/file/bot${token}/${filePath}`, { method: 'GET' }, options, options.maxBytes);
    if (body.status !== 200) throw new TelegramError('refused', { status: body.status });
    return body.bytes;
  }

  async #request(path: string, init: RequestInit, options: CallOptions, maxBytes: number): Promise<{ status: number; bytes: Buffer }> {
    const timeout = AbortSignal.timeout(options.timeoutMs);
    const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
    let res: Response;
    try {
      // Never a redirect: the token is in the path, and nothing but Telegram's own answer is taken.
      res = await this.#fetch(`${this.#base}${path}`, { ...init, signal, redirect: 'error' });
    } catch (error) {
      if (options.signal?.aborted) throw new TelegramError('aborted', { mayHaveArrived: true });
      if (timeout.aborted) throw new TelegramError('timeout', { mayHaveArrived: true });
      const code = networkCode(error);
      throw new TelegramError('network', { detail: code, mayHaveArrived: !NOT_SENT.has(code) });
    }
    try {
      return { status: res.status, bytes: await readLimited(res, maxBytes) };
    } catch (error) {
      if (error instanceof TelegramError) throw error;
      if (options.signal?.aborted) throw new TelegramError('aborted', { mayHaveArrived: true });
      if (timeout.aborted) throw new TelegramError('timeout', { mayHaveArrived: true });
      throw new TelegramError('network', { detail: networkCode(error), mayHaveArrived: true });
    }
  }
}

const isThread = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/**
 * One of the hub's own sentences as `sendMessage` takes it: the text as it is, no entity, no parse
 * mode, and no preview of a link in it; into the topic `threadId` of the chat when one is given.
 */
export function plainMessage(chatId: string, text: string, threadId: number | null = null): Record<string, unknown> {
  return { chat_id: chatId, ...(isThread(threadId) ? { message_thread_id: threadId } : {}), text, link_preview_options: { is_disabled: true } };
}

/**
 * A Markdown text of an assistant's as `sendMessage` takes it: the text a person reads and the
 * entities that format it (markdown-text.ts), never a parse mode, and no preview of a link in it.
 * Every line end is "\n", as Telegram keeps them, so that the entities are counted on the text it
 * keeps. A text in which nothing was read and without "\r" goes out as `plainMessage` does.
 * `heading`, a line of its own in front, is plain text and never read as Markdown (a tile chat's
 * title outside its topic); `threadId` the topic of the chat it goes into.
 */
export function markdownMessage(chatId: string, markdown: string, options: { threadId?: number | null; heading?: string | null } = {}): Record<string, unknown> {
  const read = readMarkdown(lineFeeds(markdown));
  const heading = options.heading ? `${options.heading.replace(/[\r\n]+/g, ' ')}\n` : '';
  const text = heading + read.text;
  const entities = heading ? read.entities.map((entity) => ({ ...entity, offset: entity.offset + heading.length })) : read.entities;
  return {
    chat_id: chatId,
    ...(isThread(options.threadId) ? { message_thread_id: options.threadId } : {}),
    text,
    ...(entities.length > 0 ? { entities } : {}),
    link_preview_options: { is_disabled: true },
  };
}

/**
 * Telegram's refusal of a message to a topic that is not there (deleted in the chat, or the bot's
 * topics switched off). Checked before any other handling of a 400, so that it is never taken for
 * a refusal of the message's entities.
 */
export function isTopicGone(error: unknown): boolean {
  return error instanceof TelegramError && error.kind === 'refused' && error.status === 400 && /message thread not found|thread not found|topic_deleted|topic not found/i.test(error.detail);
}

/** Telegram's refusal of a message to a topic that is closed: it is there, and stays the tile chat's. */
export function isTopicClosed(error: unknown): boolean {
  return error instanceof TelegramError && error.kind === 'refused' && error.status === 400 && /topic_closed|topic is closed/i.test(error.detail);
}

/** The times of the loop (tests shorten them). */
export interface TelegramTimes {
  /** getUpdates' long poll, in seconds. */
  pollSeconds: number;
  /** Waits after one failure, two, … (the last for every one after). */
  backoffMs: readonly number[];
  /** After Telegram refused the token (401, 404): the token is wrong, so a long wait. */
  refusedMs: number;
  /** After 409: another getUpdates or a webhook holds the bot. */
  conflictMs: number;
  /** An answer without updates that came sooner than this is followed by a wait up to it: no busy loop. */
  emptyMinMs: number;
  /** The time of a request other than the long poll. */
  requestMs: number;
  /** How often the outbox is looked at while nothing told the loop of a new row (another process queued it). */
  outboxEveryMs: number;
  /** How often the bot is asked again (getMe) whether its topics are on: the operator may switch them later. */
  botEveryMs: number;
}

export const TELEGRAM_TIMES: TelegramTimes = {
  pollSeconds: 50,
  backoffMs: [1000, 2000, 5000, 15_000, 60_000],
  refusedMs: 5 * 60_000,
  conflictMs: 30_000,
  emptyMinMs: 1000,
  requestMs: 15_000,
  outboxEveryMs: 5000,
  botEveryMs: 10 * 60_000,
};

/** The largest answer of getUpdates taken: 100 updates of Telegram's largest messages fit many times. */
export const UPDATES_MAX_BYTES = 8 * 1024 * 1024;

/** How long to wait after a failure of the poll. */
export function waitAfter(error: unknown, failures: number, times: TelegramTimes): number {
  const backoff = times.backoffMs[Math.min(failures, times.backoffMs.length) - 1] ?? 1000;
  if (!(error instanceof TelegramError)) return backoff;
  if (error.kind === 'token') return times.refusedMs;
  if (error.kind === 'refused') {
    if (error.retryAfter) return Math.max(error.retryAfter * 1000, backoff);
    if (error.status === 401 || error.status === 403 || error.status === 404) return times.refusedMs;
    if (error.status === 409) return times.conflictMs;
  }
  return backoff;
}

/** A wait that ends early when `signal` aborts. */
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted || ms <= 0) return resolve();
    const timer = setTimeout(done, ms);
    timer.unref?.();
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}
