// One file of a gallery, fetched by the hub: the one way the hub reads a file
// from an address that someone other than the hub chose (an administrator's GALLERIES, and the paths
// an index names under it; a tile's library, a path a tile's page names at one of the two code
// hosts, tile-libraries.ts; an app's description, oauth-clients.ts). Never a browser, never a workspace.
//
// What holds for every request to such an address is in net-request.ts. A file is asked for with GET at
// an address without credentials, and none are sent: no cookie, no authorization, no referrer; a plain
// client name. Any status but 200 is a failure, a redirect as well, and so is a body that is
// encoded (the hub asks for none, so that nothing is unpacked here). The gallery's round has a deadline of
// its own (`signal`).
// It reads bytes only; what they hold is checked in a worker (galleries.ts, gallery-idea.ts).

import { FetchFailure, requestBounded, type Net } from './net-request.ts';

export { FetchFailure };

interface FetchOptions extends Net {
  /** The longest the request may take, from its start to its last byte. */
  timeoutMs: number;
  /** The most bytes the body may have. */
  maxBytes: number;
  /** The gallery's deadline, or the hub closing. */
  signal?: AbortSignal;
  /** The client name it sends: the gallery's unless said (a tile's libraries have their own). */
  client?: string;
  /** What it asks for: a gallery's JSON and text unless said. */
  accept?: string;
  /** How a failure of the request's time and the round's end are said: a gallery's unless said. */
  what?: string;
}

/** The client name the hub gives a gallery: nothing of the hub, its address or its people. */
const GALLERY_CLIENT = 'Tilee-gallery/1';

/** Whether an address is one the hub would fetch from at all: https, a host, no credentials, query or fragment. */
export function galleryAddressProblem(url: URL): string | null {
  if (url.protocol !== 'https:') return 'it must be an https address';
  if (url.username || url.password) return 'it may not carry a name or a password';
  if (url.search || url.hash) return 'it may not have a query or a fragment';
  if (!url.hostname) return 'it needs a host';
  return null;
}

/**
 * GETs `url` and resolves with its body, or rejects with a FetchFailure; never anything else. The
 * address must pass galleryAddressProblem; its host the policy.
 */
export async function fetchBounded(url: URL, options: FetchOptions): Promise<Uint8Array> {
  const problem = galleryAddressProblem(url);
  if (problem) throw new FetchFailure('address', `${url.origin}: ${problem}`);
  const { client = GALLERY_CLIENT, accept = 'application/json, text/plain;q=0.9, */*;q=0.1', what, ...bounds } = options;
  const answer = await requestBounded(url, { method: 'GET', headers: { 'user-agent': client, accept } }, {
    ...bounds,
    aborted: `${what ?? 'the gallery'} took longer than its round may`,
    wanted: (status, headers) => {
      if (status >= 300 && status < 400) throw new FetchFailure('redirect', `${url.hostname} answered ${status}, a redirect; ${what === undefined ? "a gallery's files are" : 'a file is'} where its address says`, status);
      if (status !== 200) throw new FetchFailure('status', `${url.hostname} answered ${status}`, status);
      const encoding = String(headers['content-encoding'] ?? 'identity').trim().toLowerCase();
      if (encoding !== 'identity' && encoding !== '') throw new FetchFailure('encoding', `${url.hostname} sent the file encoded (${encoding.slice(0, 20)})`);
    },
  });
  return answer.body;
}
