// A stand-in for the embedding service, in the test's own process: the
// fetch the hub is given (HubOptions.embedFetch). It answers GET /healthz and POST /v1/embed as
// embed/server.py does with EMBED_BACKEND=hash: the words of a text hashed into 768 numbers (the
// first 8 bytes of SHA-256, as embed/backends.py), the same for a query and a document. A test can
// take it down, make it slow, change its model, and count what it was sent.

import { createHash } from 'node:crypto';

export interface StandIn {
  fetch: typeof fetch;
  /** The model it reports; `hash` like the service's hash backend. */
  model: string;
  /** No answer at all: the connection is refused. */
  down: boolean;
  /** 503 loading on every path. */
  loading: boolean;
  /** A text with this word is refused with 413, as one that is too long for the service. */
  refuses: string | null;
  /** How long an embed request takes before it is answered. */
  delayMs: number;
  /** Every embed request, as received: task and texts. */
  requests: { task: string; texts: string[] }[];
  /** The most requests it worked on at once. */
  maxAtOnce: number;
  /** Every health check, counted. */
  healthChecks: number;
}

export function hashVector(text: string): number[] {
  const vector = new Array<number>(768).fill(0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []) {
    const h = createHash('sha256').update(word, 'utf8').digest().readBigUInt64LE(0);
    vector[Number(h % 768n)]! += (h >> 63n) & 1n ? 1 : -1;
  }
  const norm = Math.sqrt(vector.reduce((s, x) => s + x * x, 0));
  if (norm === 0) {
    vector[0] = 1;
    return vector;
  }
  return vector.map((x) => x / norm);
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function standIn(): StandIn {
  let atOnce = 0;
  const self: StandIn = {
    model: 'hash',
    down: false,
    loading: false,
    refuses: null,
    delayMs: 0,
    requests: [],
    maxAtOnce: 0,
    healthChecks: 0,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      if (self.down) throw new TypeError('fetch failed');
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      if (url.pathname === '/healthz') {
        self.healthChecks += 1;
        return self.loading ? json(503, { ok: false, error: { code: 'loading' } }) : json(200, { ok: true, model: self.model, dim: 768 });
      }
      if (url.pathname !== '/v1/embed' || init?.method !== 'POST') return json(404, { error: { code: 'not_found' } });
      if (self.loading) return json(503, { error: { code: 'loading' } });
      const body = JSON.parse(String(init.body)) as { task: string; texts: string[] };
      self.requests.push(body);
      const { refuses } = self;
      if (refuses !== null && body.texts.some((text) => text.includes(refuses))) return json(413, { error: { code: 'too_large' } });
      atOnce += 1;
      self.maxAtOnce = Math.max(self.maxAtOnce, atOnce);
      try {
        if (self.delayMs > 0) {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, self.delayMs);
            init.signal?.addEventListener('abort', () => {
              clearTimeout(timer);
              reject(init.signal?.reason);
            });
          });
        }
      } finally {
        atOnce -= 1;
      }
      return json(200, { model: self.model, dim: 768, vectors: body.texts.map(hashVector), truncated: body.texts.map(() => false) });
    }) as typeof fetch,
  };
  return self;
}
