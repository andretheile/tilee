// One request to the hub, and the error it answers with. Every part of the page asks this way: the
// signed-in person's (server/ask.ts), and those for visitors, which load without that. What an error says
// to a person is in error-sentence.ts.

import { saidOf, type Said } from '../shared/index.ts';
import { t } from '../i18n/index.ts';
import { hubFetch, hubGet, UnreachableError, whenBack } from './reach.ts';

/** A value a widget passes to its query: checked against the declared kind before anything is sent. */
export type QueryParam = string | number | boolean | null;

interface QueryColumn {
  name: string;
  type: string;
}

/**
 * What `board.query` resolves with. `asOf` is when the database answered; `stale` is true when the
 * workspace could not be reached and this is the last answer the hub kept.
 * For everyone but the owner, where the owner's workspace sleeps,
 * `asOf` is given to the quarter of an hour (rounded down) and `stale` is left out, so that the answer
 * does not tell whether it was stored; a widget reads a missing `stale` as false.
 */
export interface QueryAnswer {
  columns: QueryColumn[];
  rows: unknown[][];
  more: boolean;
  asOf: string;
  stale?: boolean;
}

/**
 * An error from the hub, with its code (`bad_credentials`, `workspace_offline`, ...). `own` marks one
 * the page made with its own sentence as the message, which errorSentence shows as it is.
 */
export class HubError extends Error {
  readonly code: string;
  readonly status: number;
  readonly own: boolean;
  /** The code of `message`, where the hub's message is a sentence for a person (such as `agent_unavailable`). */
  readonly said: Said | null;
  /** The answer's other fields, beside `error` (a wrong code's `triesLeft`). */
  readonly details: Record<string, unknown>;

  constructor(message: string, code: string, status: number, own = false, details: Record<string, unknown> = {}, said: Said | null = null) {
    super(message);
    this.code = code;
    this.status = status;
    this.own = own;
    this.details = details;
    this.said = said;
  }
}

/** The workspace did not do what it was asked, and said why: what a trigger's outcome brought, not an answer of the hub. */
export class RefusedError extends Error {
  /** The code of the workspace's reason. */
  readonly said: Said | null;

  constructor(message: string, said: Said | null = null) {
    super(message);
    this.said = said;
  }
}

/** The error of an answer that is none of the wanted ones: the hub's own, or what its status says (a proxy's page). */
export async function errorFrom(res: Response): Promise<HubError> {
  try {
    const body = (await res.json()) as { error?: { message?: string; code?: string; messageSaid?: unknown } & Record<string, unknown> };
    if (body.error?.message) {
      // The error's own fields beside its code and message (the place of a wrong home address) are details too.
      const { error, ...others } = body;
      const { message, code, messageSaid, ...own } = error;
      return new HubError(message!, code ?? 'error', res.status, false, { ...own, ...others }, saidOf(messageSaid));
    }
  } catch {
    // Not JSON.
  }
  return new HubError(t('The server answered with {status}', { status: String(res.status) }), 'error', res.status, true);
}

/**
 * fetch with a JSON body; throws HubError for an error answer of the hub, and UnreachableError when
 * the hub did not answer (reach.ts). A read waits for the hub quietly. A write that is safe to send
 * twice (PUT, PATCH, DELETE: they set a state) is sent again once the hub is back, unless `again`
 * is false; a POST is not, because it could have arrived: its caller decides. Bytes go as they are.
 */
export async function send<T>(method: string, url: string, body?: unknown, again = method !== 'POST'): Promise<T> {
  const init: RequestInit = {
    method,
    headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': ArrayBuffer.isView(body) ? 'application/octet-stream' : 'application/json' }) },
    body: body === undefined ? undefined : ArrayBuffer.isView(body) ? (body as BodyInit) : JSON.stringify(body),
  };
  let res: Response;
  let repeated = false;
  for (;;) {
    try {
      res = method === 'GET' ? await hubGet(url, init) : await hubFetch(url, init);
      break;
    } catch (error) {
      if (!(error instanceof UnreachableError) || !again) throw error;
      await whenBack();
      repeated = true;
    }
  }
  // A deletion that arrived the first time finds nothing the second time: it is done.
  if (repeated && method === 'DELETE' && res.status === 404) return {} as T;
  if (!res.ok) throw await errorFrom(res);
  return (await res.json()) as T;
}

/** Asks a widget's query at `url`; the hub's answer, or a HubError with its code. */
export async function askQuery(url: string, params: QueryParam[]): Promise<QueryAnswer> {
  let res: Response;
  try {
    res = await hubFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ params }) });
  } catch {
    throw new HubError(t('Can’t reach the server.'), 'unreachable', 0, true);
  }
  if (!res.ok) throw await errorFrom(res);
  return (await res.json()) as QueryAnswer;
}
