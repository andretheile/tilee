// A stand-in for the service that turns texts into vectors, on a port of this machine: GET /healthz and
// POST /v1/embed, as embed/server.py answers them with EMBED_BACKEND=hash. A test can take it down, make it
// slow or give it another model, and reads what it was sent.

import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

const DIMENSIONS = 768;

export class SearchService {
  readonly #server: http.Server;
  /** The model that it says it runs. */
  model = 'hash';
  /** `down`: nobody answers; `loading`: it answers that it is not ready yet. */
  state: 'ready' | 'loading' | 'down' = 'ready';
  /** It refuses a text with this word, as one that is too long. */
  refuses: string | null = null;
  /** How long it takes for each request. */
  delayMs = 0;
  /** It takes texts of tiles and answers for none as long as this is so. */
  holdsDocuments = false;
  /** What it was asked to turn into vectors, in this order. */
  readonly requests: { task: 'query' | 'document'; texts: string[] }[] = [];
  /** The most requests that it had to work on at once. */
  maxAtOnce = 0;
  #atOnce = 0;

  private constructor() {
    this.#server = http.createServer((request, response) => {
      if (this.state === 'down') request.socket.destroy();
      else void this.#answer(request, response);
    });
  }

  static async start(): Promise<SearchService> {
    const service = new SearchService();
    await new Promise<void>((resolve) => service.#server.listen(0, '127.0.0.1', resolve));
    return service;
  }

  /** Its address, as the server's EMBED_URL has it. */
  get address(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  /** The texts of documents that begin so; the server puts a tile's title first. */
  documents(title: string): string[] {
    return this.requests.filter(({ task }) => task === 'document').flatMap(({ texts }) => texts.filter((text) => text.startsWith(`title: ${title} |`)));
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  async #answer(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const says = (status: number, body: unknown) => void response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (this.state === 'loading') return says(503, { ok: false, error: { code: 'loading' } });
    if (request.url === '/healthz') return says(200, { ok: true, model: this.model, dim: DIMENSIONS });
    if (request.url !== '/v1/embed' || request.method !== 'POST') return says(404, { error: { code: 'not_found' } });
    const body = JSON.parse(Buffer.concat(await request.toArray()).toString()) as { task: 'query' | 'document'; texts: string[] };
    this.requests.push(body);
    if (this.refuses !== null && body.texts.some((text) => text.includes(this.refuses!))) return says(413, { error: { code: 'too_large' } });
    this.maxAtOnce = Math.max(this.maxAtOnce, ++this.#atOnce);
    await sleep(this.delayMs, undefined, { ref: false });
    while (this.holdsDocuments && body.task === 'document') await sleep(5, undefined, { ref: false });
    this.#atOnce--;
    says(200, { model: this.model, dim: DIMENSIONS, vectors: body.texts.map(vectorOf), truncated: body.texts.map(() => false) });
  }
}

/** The words of a text, hashed into so many numbers: texts with the same words are alike, and nothing else is. */
function vectorOf(text: string): number[] {
  const vector = new Array<number>(DIMENSIONS).fill(0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []) {
    const hash = createHash('sha256').update(word, 'utf8').digest().readBigUInt64LE(0);
    vector[Number(hash % BigInt(DIMENSIONS))]! += (hash >> 63n) & 1n ? 1 : -1;
  }
  const length = Math.hypot(...vector);
  return length === 0 ? [1, ...vector.slice(1)] : vector.map((x) => x / length);
}
