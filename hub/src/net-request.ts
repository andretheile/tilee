// One request of the hub to an address that somebody else chose: a gallery's file, a tile's library, an
// app's description (gallery-fetch.ts), a notification to a push service (web-push.ts), a message to
// another Tilee server (servers.ts).
//
// - HTTPS only, with the system's authorities (a test may add its own, in code). Nothing of the hub, its
//   people or their sessions is sent but what the caller names.
// - The host is looked up once and every address it has must be allowed (net-guard.ts: public ones
//   only, in the hub's wiring); the connection goes to the address that was checked, while the name
//   stays the name the certificate must carry, so that a second lookup cannot answer otherwise.
// - No redirect is followed: a 3xx is an answer like any other, and what it means is the caller's.
// - The bytes are counted as they arrive: one more than the bound ends the request, whatever
//   Content-Length said. The request has a time of its own, the finding of the address included.

import type { IncomingHttpHeaders, OutgoingHttpHeaders } from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { resolveChecked, type AddressPolicy, type Lookup } from './net-guard.ts';

/** Why a request brought nothing. */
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

/** How the hub reaches others. In the hub's wiring PUBLIC_ONLY and the system's lookup; a test gives its own, in code. */
export interface Net {
  /** Which addresses may be connected to. */
  policy: AddressPolicy;
  lookup: Lookup;
  /** Authorities beside the system's (tests' stand-in only). */
  ca?: string | Buffer | readonly (string | Buffer)[];
}

export interface RequestBounds extends Net {
  /** The longest the request may take, from its start to its last byte. */
  timeoutMs: number;
  /** The most bytes the body of the answer may have. */
  maxBytes: number;
  /** Ends the request from outside, which is said with `aborted`. */
  signal?: AbortSignal;
  aborted?: string;
  /** Looks at an answer before its body is read, and throws a FetchFailure for one that is not wanted. */
  wanted?: (status: number, headers: IncomingHttpHeaders) => void;
}

export interface NetAnswer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Uint8Array;
}

const TLS_CODES = /^(?:CERT_|ERR_TLS_|ERR_SSL_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_|HOSTNAME_MISMATCH|ERR_CERT)/;

/** Resolves with the answer, or rejects with a FetchFailure; never anything else. `url` is https, which is the caller's to check. */
export async function requestBounded(url: URL, send: { method: 'GET' | 'POST'; headers: OutgoingHttpHeaders; body?: string | Uint8Array }, bounds: RequestBounds): Promise<NetAnswer> {
  const aborted = bounds.aborted ?? 'the request was given up';
  if (bounds.signal?.aborted) throw new FetchFailure('aborted', aborted);
  // One time for the whole of the request, the finding of the address included: the timer starts first, and the lookup races it and the signal.
  const ended = new AbortController();
  const timer = setTimeout(() => ended.abort(new FetchFailure('timeout', `${url.hostname} did not answer within ${Math.round(bounds.timeoutMs / 1000)} seconds`)), bounds.timeoutMs);
  const onAbort = () => ended.abort(new FetchFailure('aborted', aborted));
  bounds.signal?.addEventListener('abort', onAbort, { once: true });
  const finish = () => {
    clearTimeout(timer);
    bounds.signal?.removeEventListener('abort', onAbort);
  };
  const whenEnded = new Promise<never>((_, reject) => {
    if (ended.signal.aborted) reject(ended.signal.reason as FetchFailure);
    ended.signal.addEventListener('abort', () => reject(ended.signal.reason as FetchFailure), { once: true });
  });
  // The lookup itself may go on in the background; nothing waits for it once the time is up.
  whenEnded.catch(() => {});
  let resolved: Awaited<ReturnType<typeof resolveChecked>>;
  try {
    resolved = await Promise.race([resolveChecked(url.hostname, bounds.policy, bounds.lookup), whenEnded]);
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
  return new Promise<NetAnswer>((resolve, reject) => {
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
      path: `${url.pathname}${url.search}`,
      method: send.method,
      lookup: pinned,
      family,
      agent: false,
      ...(bounds.ca ? { ca: bounds.ca as (string | Buffer)[] } : {}),
      maxHeaderSize: 16 * 1024,
      headers: { ...send.headers, 'accept-encoding': 'identity', ...(send.body !== undefined ? { 'content-length': Buffer.byteLength(send.body) } : {}) },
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
      const tooLarge = () => new FetchFailure('too_large', `${url.pathname.slice(-80)} is larger than ${bounds.maxBytes} bytes`);
      try {
        bounds.wanted?.(status, response.headers);
      } catch (error) {
        return fail(error as FetchFailure);
      }
      const declared = Number(response.headers['content-length']);
      if (Number.isFinite(declared) && declared > bounds.maxBytes) return fail(tooLarge());
      const chunks: Buffer[] = [];
      let total = 0;
      response.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > bounds.maxBytes) return fail(tooLarge());
        chunks.push(chunk);
      });
      response.on('error', () => fail(new FetchFailure('connect', `${url.hostname} broke off`)));
      response.on('aborted', () => fail(new FetchFailure('connect', `${url.hostname} broke off`)));
      response.on('end', () => {
        if (settled) return;
        settled = true;
        finish();
        resolve({ status, headers: response.headers, body: new Uint8Array(Buffer.concat(chunks, total)) });
      });
    });
    request.end(send.body);
  });
}
