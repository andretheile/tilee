// A stand-in for the service that turns speech into words, on a port of this machine: POST /v1/words, as
// docker/speech/server.py answers it. A test says what it understands, and reads what it was sent.

import http from 'node:http';
import type { AddressInfo } from 'node:net';

export class SpeechService {
  readonly #server: http.Server;
  /** What it understands next, one for each phrase; nothing when there is none left. */
  words: string[] = [];
  /** It answers that it is not ready. */
  isAway = false;
  /** How long each sound was that it got, in seconds. */
  readonly heard: number[] = [];

  private constructor() {
    this.#server = http.createServer((request, response) => {
      void request.toArray().then((parts) => {
        const says = (status: number, body: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
        if (this.isAway) return says(503, { error: { code: 'loading', message: 'the model is loading' } });
        if (request.method !== 'POST' || request.url !== '/v1/words') return says(404, { error: { code: 'not_found', message: '' } });
        this.heard.push(Buffer.concat(parts as Buffer[]).length / 2 / 16_000);
        return says(200, { model: 'stand-in', text: this.words.shift() ?? '' });
      });
    });
  }

  static async start(): Promise<SpeechService> {
    const service = new SpeechService();
    await new Promise<void>((resolve) => service.#server.listen(0, '127.0.0.1', resolve));
    return service;
  }

  /** Its address, as the server's SPEECH_URL has it. */
  get address(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }
}
