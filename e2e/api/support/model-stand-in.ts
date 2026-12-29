// A stand-in for the open model that a server has, on a port of this machine: POST /v1/chat/completions, as llama.cpp and
// its kind answer it, word by word. A test says what it answers, and reads what it was asked.

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';

export interface ModelAsked {
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[];
  [more: string]: unknown;
}

export class ModelStandIn {
  readonly #server: http.Server;
  readonly asked: ModelAsked[] = [];
  /** What it says to a question, unless that asks for a title. */
  answers: (question: string) => string = (question) => `You said: ${question}`;
  title = 'A little talk';
  /** How long it takes for a word. */
  pauseMs = 0;
  /** It answers that it is not ready. */
  isAway = false;

  private constructor() {
    this.#server = http.createServer((request, response) => void this.#answer(request, response).catch(() => response.destroy()));
  }

  async #answer(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const body = Buffer.concat((await request.toArray()) as Buffer[]).toString();
    if (this.isAway || request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(this.isAway ? 503 : 404, { 'content-type': 'application/json' }).end('{}');
      return;
    }
    const asked = JSON.parse(body) as ModelAsked;
    this.asked.push(asked);
    const question = asked.messages.at(-1)!.content;
    const isForTitle = /^(Give this conversation a title|Gib diesem Gespräch einen Titel)/.test(question);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const says = (choice: object) => response.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);
    for (const word of (isForTitle ? this.title : this.answers(question)).split(/(?<=\s)/)) {
      if (response.destroyed) return;
      says({ delta: { content: word } });
      if (this.pauseMs > 0 && !isForTitle) await wait(this.pauseMs);
    }
    says({ delta: {}, finish_reason: 'stop' });
    response.end('data: [DONE]\n\n');
  }

  static async start(): Promise<ModelStandIn> {
    const model = new ModelStandIn();
    await new Promise<void>((resolve) => model.#server.listen(0, '127.0.0.1', resolve));
    return model;
  }

  /** What a server needs in its environment to have this one. */
  get env(): { MODEL_URL: string; MODEL_NAME: string } {
    return { MODEL_URL: `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`, MODEL_NAME: 'org/glimmer:30b' };
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }
}
