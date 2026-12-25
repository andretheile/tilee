// Small helpers shared by the API route files.

import type { Sentence } from './said.ts';
import type { Context, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { z } from 'zod';
import type { ChangedResponse } from './shared/types.ts';

/** A text as it stands in a document the hub writes into, between tags and in an attribute alike. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Errors are `{ "error": { "code", "message" } }`. */
export function apiError(c: Context, status: ContentfulStatusCode, code: string, message: string): Response {
  return c.json({ error: { code, message } }, status);
}

/**
 * For an answer without a body: the web front sends the file at `path` as its body, with its length
 * (crates/front/src/handed.rs), so that nothing of a file passes the hub's main loop. When the file is
 * gone, the caller gets a 404 `file_gone`. For a file anybody may load, `caller` is whom its sends are
 * counted for: over the front's bounds the answer is 503.
 */
export const handed = (path: string, caller?: string): Record<string, string> => ({
  'tilee-file': encodeURI(path),
  ...(caller === undefined ? {} : { 'tilee-file-for': caller }),
});

/**
 * A route's limit on its body: a larger one is answered 413 with `code` and `message`, which say
 * what the route's own limit is (in bytes unless the route says otherwise).
 */
export function bodyMax(maxSize: number, message = `the body may have at most ${maxSize} bytes`, code = 'payload_too_large'): MiddlewareHandler {
  return bodyLimit({ maxSize, onError: (c) => apiError(c, 413, code, message) });
}

/** 409 `workspace_offline`: what needs the workspace finds it not connected (a route may say more of what waits for it). */
export function workspaceOffline(c: Context, message = 'the workspace is not connected; start it and try again'): Response {
  return apiError(c, 409, 'workspace_offline', message);
}

/**
 * An error whose message is a sentence for a person that says more than its code:
 * `agent_unavailable` says which, paused or out of time. The message stays the English
 * text, and `messageSaid` its code beside it.
 */
export function sayingError(c: Context, status: ContentfulStatusCode, code: string, message: Sentence): Response {
  return c.json({ error: { code, message: message.text, ...(message.said ? { messageSaid: message.said } : {}) } }, status);
}

/**
 * Reads and validates a JSON body. Returns the parsed value, or the error response to send:
 * 400 `invalid_json`, or 400 with `code` and the first schema message.
 */
export async function readBody<T>(c: Context, schema: z.ZodType<T>, code = 'invalid_body'): Promise<T | Response> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return apiError(c, 400, 'invalid_json', 'the body must be JSON');
  }
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue?.path.length ? `${issue.path.map(String).join('.')}: ` : '';
  return apiError(c, 400, code, `${where}${issue?.message ?? 'invalid body'}`);
}

/** A widget's data is at most 1 MB of JSON. */
export const MAX_DATA_BYTES = 1024 * 1024;

/**
 * How long the hub waits for a whole request, its body included:
 * 30 seconds for every request with a body of JSON, as defence in depth for the check of a right at
 * the moment of the write. After that it answers 408 and closes the connection (hub.ts).
 */
export const BODY_TIMEOUT_MS = 30_000;

/**
 * The paths that take a file, and how long their body may take: enough for their size limit on a
 * slow phone connection (about 30 KB a second): 5 MB for a background picture, 25 MB for a file
 * attached to a chat message.
 */
const UPLOAD_PATHS: readonly { method: string; path: string | RegExp; timeoutMs: number }[] = [
  { method: 'PUT', path: '/api/assets/background', timeoutMs: 3 * 60_000 },
  { method: 'POST', path: '/api/chat/uploads', timeoutMs: 15 * 60_000 },
  // A given file's body has 60 seconds in the handler (GIVE_BODY_MS),
  // which answers 408 `too_slow`; this is a little longer, so that it is the handler that answers.
  { method: 'POST', path: '/api/workspace/files', timeoutMs: 90_000 },
  // The runner's files for a download, up to 32 MB. The handler gives the body 5
  // minutes (EXPORT_BODY_MS) and answers 408 `too_slow`; this is a little longer, so that it is the
  // handler that answers.
  { method: 'PUT', path: /^\/api\/workspace\/export\/[^/]+$/, timeoutMs: 6 * 60_000 },
  // A source's widget (up to 8 MB of JSON), its data (1 MB) and site (up to
  // 16 MB of files). Each body has its own time in the handler (publish.ts,
  // PublishHub.bodyMs: 60 seconds, 5 minutes for a site), which answers 408 `too_slow`; these are a
  // little longer, so that it is the handler that answers.
  { method: 'PUT', path: /^\/api\/publish\/widgets\/[^/]+(?:\/data)?$/, timeoutMs: 90_000 },
  { method: 'PUT', path: /^\/api\/publish\/sites\/[^/]+$/, timeoutMs: 6 * 60_000 },
];
/** The longest of them: what Node's server allows any request, the others being cut sooner (hub.ts, bodyDeadline). */
export const UPLOAD_TIMEOUT_MS = Math.max(...UPLOAD_PATHS.map((upload) => upload.timeoutMs));

/** How long the body of a request that takes a file may take, or null for a request that takes none. */
export function uploadTimeout(method: string | undefined, url: string | undefined): number | null {
  const path = (url ?? '').split('?')[0];
  return UPLOAD_PATHS.find((upload) => upload.method === method && (typeof upload.path === 'string' ? upload.path === path : upload.path.test(path ?? '')))?.timeoutMs ?? null;
}

/**
 * The body as text, or null when it is larger than `max` bytes; read only as far as the limit, so
 * that a large body costs no more than the limit.
 */
export async function readCapped(request: Request, max: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > max) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * `?base=` of a data write: the `updatedAt` it was based on; empty (or
 * `null`) for "nothing was stored"; undefined when the write replaces whatever is there.
 */
export function baseParam(c: Context): string | null | undefined | Response {
  const base = c.req.query('base');
  if (base === undefined) return undefined;
  if (base === '' || base === 'null') return null;
  if (base.length > 40 || !/^\d{4}-\d\d-\d\dT/.test(base) || !Number.isFinite(Date.parse(base))) {
    return apiError(c, 400, 'invalid_base', 'base is the updatedAt the change was based on, or empty for "nothing stored yet"');
  }
  return base;
}

/** 409 `changed`: the data the write was not based on, for the writer to try again on. */
export function changedAnswer(c: Context, body: Omit<ChangedResponse, 'error'>): Response {
  const answer: ChangedResponse = { error: { code: 'changed', message: 'someone else changed the data meanwhile; apply your change to this data and try again' }, ...body };
  return c.json(answer, 409);
}
