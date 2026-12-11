// One file of a gallery, fetched by the hub: the one way the hub reads
// from an address that someone other than the hub chose (an administrator's GALLERIES, and the paths
// an index names under it; and a tile's library, a path a tile's page names at one of the two code
// hosts, tile-libraries.ts). Never a browser, never a workspace.
//
// - HTTPS only, with the system's authorities (a test may add its own, in code), no credentials in
//   the address, and none sent: no cookie, no authorization, no referrer; a plain client name.
// - The host is looked up once and every address it has must be allowed (net-guard.ts: public ones
//   only, in the hub's wiring); the connection goes to the address that was checked, while the name
//   stays the name the certificate must carry, so that a second lookup cannot answer otherwise.
// - No redirect is followed: any 3xx is a failure, as is any status but 200, and a body that is
//   encoded (the hub asks for none, so that nothing is unpacked here).
// - The bytes are counted as they arrive: one more than the bound ends the request, whatever
//   Content-Length said. The request has a time of its own, and the gallery's round a deadline of
//   its own (`signal`); either ends it.
// It reads bytes only; what they hold is checked in a worker (galleries.ts, gallery-idea.ts).

import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { resolveChecked, type AddressPolicy, type Lookup } from './net-guard.ts';

/** Why a fetch failed, as the administrator reads it (galleries.ts keeps the code). */
type FetchFailureCode = 'address' | 'not_public' | 'lookup' | 'connect' | 'tls' | 'timeout' | 'redirect' | 'status' | 'too_large' | 'encoding' | 'aborted';

export class FetchFailure extends Error {
  readonly code: FetchFailureCode;
  /** The status a host answered with, for `status` and `redirect`. */
  readonly status: number | undefined;
  constructor(code: FetchFailureCode, message: string, status?: number) {
    super(message);
    this.name = 'FetchFailure';
    this.code = code;
    this.status = status;
  }
}

interface FetchOptions {
  /** Which addresses may be connected to: PUBLIC_ONLY in the hub's wiring. */
  policy: AddressPolicy;
  lookup: Lookup;
  /** The longest the request may take, from its start to its last byte. */
  timeoutMs: number;
  /** The most bytes the body may have. */
  maxBytes: number;
  /** The gallery's deadline, or the hub closing. */
  signal?: AbortSignal;
  /** Authorities beside the system's (tests' stand-in only). */
  ca?: string | Buffer | readonly (string | Buffer)[];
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

const TLS_CODES = /^(?:CERT_|ERR_TLS_|ERR_SSL_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_|HOSTNAME_MISMATCH|ERR_CERT)/;

/**
 * GETs `url` and resolves with its body, or rejects with a FetchFailure; never anything else. The
 * address must pass galleryAddressProblem; its host the policy.
 */
export async function fetchBounded(url: URL, options: FetchOptions): Promise<Uint8Array> {
  const problem = galleryAddressProblem(url);
  if (problem) throw new FetchFailure('address', `${url.origin}: ${problem}`);
  const what = options.what ?? 'the gallery';
  if (options.signal?.aborted) throw new FetchFailure('aborted', `${what} took longer than its round may`);
  // One time for the whole of the request, the finding of the address included: the timer starts first, and the lookup races it and the round's deadline.
  const ended = new AbortController();
  const timer = setTimeout(() => ended.abort(new FetchFailure('timeout', `${url.hostname} did not answer within ${Math.round(options.timeoutMs / 1000)} seconds`)), options.timeoutMs);
  const onAbort = () => ended.abort(new FetchFailure('aborted', `${what} took longer than its round may`));
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const finish = () => {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  };
  const whenEnded = new Promise<never>((_, reject) => {
    if (ended.signal.aborted) reject(ended.signal.reason as FetchFailure);
    ended.signal.addEventListener('abort', () => reject(ended.signal.reason as FetchFailure), { once: true });
  });
  // The lookup itself may go on in the background; nothing waits for it once the time is up.
  whenEnded.catch(() => {});
  let resolved: Awaited<ReturnType<typeof resolveChecked>>;
  try {
    resolved = await Promise.race([resolveChecked(url.hostname, options.policy, options.lookup), whenEnded]);
  } catch (error) {
    finish();
    throw error;
  }
  if (!resolved.ok) {
    finish();
    throw resolved.reason === 'not_public'
      ? new FetchFailure('not_public', `${url.hostname} is not at a public address`)
      : new FetchFailure('lookup', `${url.hostname} could not be looked up`);
  }
  const { address, family } = resolved;
  // The address that was checked, whatever the name would answer now.
  const pinned: LookupFunction = (_host, opts, callback) => {
    if ((opts as { all?: boolean }).all) (callback as (err: null, addresses: { address: string; family: number }[]) => void)(null, [{ address, family }]);
    else (callback as (err: null, address: string, family: number) => void)(null, address, family);
  };
  return new Promise<Uint8Array>((resolve, reject) => {
    let settled = false;
    const fail = (failure: FetchFailure) => {
      if (settled) return;
      settled = true;
      finish();
      request.destroy();
      reject(failure);
    };
    const request = https.request({
      protocol: 'https:',
      hostname: url.hostname.replace(/^\[|\]$/g, ''),
      port: url.port || 443,
      path: url.pathname,
      method: 'GET',
      lookup: pinned,
      family,
      agent: false,
      ...(options.ca ? { ca: options.ca as (string | Buffer)[] } : {}),
      maxHeaderSize: 16 * 1024,
      headers: { 'user-agent': options.client ?? GALLERY_CLIENT, accept: options.accept ?? 'application/json, text/plain;q=0.9, */*;q=0.1', 'accept-encoding': 'identity' },
    });
    if (ended.signal.aborted) {
      fail(ended.signal.reason as FetchFailure);
      return;
    }
    ended.signal.addEventListener('abort', () => fail(ended.signal.reason as FetchFailure), { once: true });
    request.on('error', (error: NodeJS.ErrnoException) => {
      const code = String(error.code ?? '');
      fail(TLS_CODES.test(code) ? new FetchFailure('tls', `${url.hostname}: its certificate was not accepted (${code})`) : new FetchFailure('connect', `${url.hostname} could not be reached (${code || error.name})`));
    });
    request.on('response', (response) => {
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400) return fail(new FetchFailure('redirect', `${url.hostname} answered ${status}, a redirect; ${options.what === undefined ? "a gallery's files are" : 'a file is'} where its address says`, status));
      if (status !== 200) return fail(new FetchFailure('status', `${url.hostname} answered ${status}`, status));
      const encoding = String(response.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
      if (encoding !== 'identity' && encoding !== '') return fail(new FetchFailure('encoding', `${url.hostname} sent the file encoded (${encoding.slice(0, 20)})`));
      const declared = Number(response.headers['content-length']);
      if (Number.isFinite(declared) && declared > options.maxBytes) return fail(new FetchFailure('too_large', `${url.pathname.slice(-80)} is larger than ${options.maxBytes} bytes`));
      const chunks: Buffer[] = [];
      let total = 0;
      response.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > options.maxBytes) return fail(new FetchFailure('too_large', `${url.pathname.slice(-80)} is larger than ${options.maxBytes} bytes`));
        chunks.push(chunk);
      });
      response.on('error', () => fail(new FetchFailure('connect', `${url.hostname} broke off`)));
      response.on('aborted', () => fail(new FetchFailure('connect', `${url.hostname} broke off`)));
      response.on('end', () => {
        if (settled) return;
        settled = true;
        finish();
        resolve(new Uint8Array(Buffer.concat(chunks, total)));
      });
    });
    request.end();
  });
}
