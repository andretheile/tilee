// Whether the hub answers right now. While the hub is replaced (an upgrade takes a few seconds), the
// reverse proxy in front of it answers for it: a 404, 502, 503 or 504 with a plain-text or HTML
// body, or no answer at all. None of that is an answer of the hub, and none of it is ever shown as
// the outcome of what the user did.
//
// The hub's own answers are JSON: a success, or `{ "error": { "code", "message" } }`. Anything
// else marks the hub as unreachable; the shell then asks `/api/health` with a growing pause until
// it answers, shows one banner meanwhile (ReachBanner), and lets everything that waits go again:
// reads retry quietly, writes that are safe to repeat are sent again, and a chat message is sent
// again with the key it had, so that the hub stores it once even if it arrived the first time.

import { t } from '../i18n/index.ts';

/** The hub did not answer: the server is restarting, or the network is gone. */
export class UnreachableError extends Error {
  constructor() {
    super(t('The server is restarting. Nothing was changed yet; it is tried again when it is back.'));
    this.name = 'UnreachableError';
  }
}

let down = false;
let probing = false;
const listeners = new Set<() => void>();
let waiters: (() => void)[] = [];

function notify(): void {
  for (const listener of [...listeners]) listener();
}

/** For useSyncExternalStore: true while the hub does not answer. */
export const hubDown = (): boolean => down;

export function subscribeReach(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const PROBE_FIRST_MS = 750;
const PROBE_MAX_MS = 8000;
/** How long `/api/health` may take. A phone in a dead spot often gets no error at all: nothing comes back. */
const PROBE_TIMEOUT_MS = 6000;
/** A write without an answer for this long has `/api/health` asked beside it, whether the hub is there at all. */
const WATCH_MS = 8000;

/**
 * A pause of at most `ms` and at least half of it, by chance. Every page of a server loses the hub
 * in the same moment; with equal pauses they would all ask in step, and all come in the second it is
 * back.
 */
const about = (ms: number): number => ms * (1 - Math.random() / 2);

/**
 * How long a page waits, once the hub answers, before it opens anew an event stream that the browser gave up: after each
 * one that did not come up either (`refused`) twice as long, up to a minute.
 */
export const reconnectPause = (refused = 0): number => about(Math.min(3000 * 2 ** refused, 60_000));

/** Asks the hub whether it is there: it answers itself, within a few seconds. */
async function answers(): Promise<boolean> {
  const late = new AbortController();
  const timer = window.setTimeout(() => late.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch('/api/health', { cache: 'no-store', headers: { Accept: 'application/json' }, signal: late.signal });
    return res.ok && isJson(res) && ((await res.json()) as { ok?: unknown }).ok === true;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

/** Marks the hub as unreachable and starts asking `/api/health` until it answers. */
function markDown(): void {
  if (!down) {
    down = true;
    notify();
  }
  if (probing) return;
  probing = true;
  let pause = PROBE_FIRST_MS;
  const probe = async (): Promise<void> => {
    if (await answers()) {
      probing = false;
      markUp();
      return;
    }
    pause = Math.min(pause * 1.6, PROBE_MAX_MS);
    window.setTimeout(() => void probe(), about(pause));
  };
  window.setTimeout(() => void probe(), about(PROBE_FIRST_MS));
}

function markUp(): void {
  if (down) {
    down = false;
    notify();
  }
  const ready = waiters;
  waiters = [];
  for (const resolve of ready) resolve();
}

/** Resolves once the hub answers again (at once when it does now). */
export function whenBack(): Promise<void> {
  if (!down) return Promise.resolve();
  return new Promise((resolve) => waiters.push(resolve));
}

function isJson(res: Response): boolean {
  return /^application\/json\b/i.test(res.headers.get('content-type') ?? '');
}

/**
 * fetch, telling the hub's own answers from everything else. A network failure, and an error status
 * without the hub's JSON error body, mark the hub as unreachable and throw UnreachableError; any
 * answer of the hub (also an error) is returned as it is. `sent`: the request, where it is on its way already.
 */
export async function hubFetch(input: string, init?: RequestInit, sent: Promise<Response> | null = null): Promise<Response> {
  let res: Response;
  try {
    res = await (sent ?? fetch(input, init));
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    markDown();
    throw new UnreachableError();
  }
  if (res.ok || isJson(res)) {
    if (down && res.ok) markUp();
    return res;
  }
  markDown();
  throw new UnreachableError();
}

let before: (address: string) => Promise<Response> | null = () => null;

/** Whoever asked the hub before this code was there says here what is on its way from an address, once each (early.ts). */
export function sentBefore(answer: typeof before): void {
  before = answer;
}

/** A read: it waits for the hub quietly, as long as it takes, and is asked again. */
export async function hubGet(input: string, init?: RequestInit): Promise<Response> {
  let sent = before(input);
  for (;;) {
    try {
      return await hubFetch(input, init, sent);
    } catch (error) {
      if (!(error instanceof UnreachableError)) throw error;
      sent = null;
      await whenBack();
    }
  }
}

/**
 * hubFetch for a write that may be sent again: while no answer comes, the hub is asked whether it is
 * there. One that is only slow is waited for; one that is not reachable ends the request as a network
 * failure does, so that the write waits for the hub instead of for an answer that never comes.
 */
export async function hubFetchWatched(input: string, init: RequestInit): Promise<Response> {
  const gone = new AbortController();
  let answered = false;
  const timer = window.setInterval(() => {
    void answers().then((there) => {
      if (!there && !answered) gone.abort();
    });
  }, WATCH_MS);
  try {
    return await hubFetch(input, { ...init, signal: gone.signal });
  } catch (error) {
    if (!gone.signal.aborted) throw error;
    markDown();
    throw new UnreachableError();
  } finally {
    answered = true;
    window.clearInterval(timer);
  }
}
