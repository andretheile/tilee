// An app's request for access while the person is on their way to it. It waits in this browser's session storage: a
// sign-in through another service, which lands on `/`, comes back here once (resumeAuthorization, BoardApp.tsx), and a
// confirmation through a sign-in, which comes back to the page without its query, finds it again. BoardApp.tsx keeps the
// request and brings it back only where the server lets apps in (`apps` of the sign-in options).

import { replaceSearch } from '../../parts/hooks.ts';

/** The page's address; BoardApp.tsx routes it. */
export const AUTHORIZE_ROUTE = /^\/oauth\/authorize\/?$/;

/** Where the page keeps an app's request across a sign-in or a confirmation through another service. */
const PENDING_KEY = 'board-authorization';

/** A sign-in that lands on `/` comes back to the request within this time, once. */
const RESUME_MS = 10 * 60_000;

/** A confirmation through a sign-in comes back within its own 15 minutes (password-again.tsx). */
const KEEP_MS = 15 * 60_000;

interface Pending {
  query: string;
  at: number;
  /** It led the person back here from `/` once already. */
  resumed: boolean;
}

function readPending(): Pending | null {
  try {
    const raw = window.sessionStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const kept = JSON.parse(raw) as Partial<Pending>;
    if (typeof kept.query !== 'string' || !kept.query || typeof kept.at !== 'number') return null;
    return { query: kept.query, at: kept.at, resumed: kept.resumed === true };
  } catch {
    return null;
  }
}

function writePending(pending: Pending): void {
  try {
    window.sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  } catch {
    // Storage may be blocked: a sign-in through another service then does not come back here.
  }
}

/** The request is answered or put aside: nothing waits any more. */
export function forgetAuthorization(): void {
  try {
    window.sessionStorage.removeItem(PENDING_KEY);
  } catch {
    // Nothing was kept then.
  }
}

/** Keeps the request this page was opened with; the same request again keeps its time. */
export function keepAuthorization(query: string): void {
  const kept = readPending();
  if (kept?.query === query) return;
  writePending({ query, at: Date.now(), resumed: false });
}

/** The address of a request that waits, younger than ten minutes and not resumed before; null when none waits. */
export function waitingAuthorization(): string | null {
  const kept = readPending();
  return kept && !kept.resumed && Date.now() - kept.at <= RESUME_MS ? `/oauth/authorize?${kept.query}` : null;
}

/** At `/`, right after a sign-in: the address of the request that waits, which it marks as resumed; null when none waits. */
export function resumeAuthorization(): string | null {
  const address = waitingAuthorization();
  const kept = readPending();
  if (address && kept) writePending({ ...kept, resumed: true });
  return address;
}

/** The request of this page: its own query, else the one that waits (a confirmation comes back without it). */
export function requestQuery(): string {
  const own = window.location.search.replace(/^\?/, '');
  if (own) {
    keepAuthorization(own);
    return own;
  }
  const kept = readPending();
  if (!kept || Date.now() - kept.at > KEEP_MS) return '';
  replaceSearch(`?${kept.query}`);
  return kept.query;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The hub's `back` as an address the page goes to, or null: https, or http to this computer; at the
 * host the page showed, where it showed one.
 */
export function backAddress(back: string, host: string | null): string | null {
  let url: URL;
  try {
    url = new URL(back);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) return null;
  if (host !== null) {
    let shown: string;
    try {
      shown = new URL(`https://${host}`).hostname;
    } catch {
      return null;
    }
    if (shown !== url.hostname) return null;
  }
  return url.href;
}
