// A stand-in for the open model that a server has, on a port of this machine: POST /v1/chat/completions, as llama.cpp and
// its kind answer it, word by word. A test says what it answers, and reads what it was asked. It is OpenRouter as well, below
// /api/v1, with one model to pay for.

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';

export interface ModelAsked {
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[];
  [more: string]: unknown;
}

/** The key that it takes as OpenRouter. */
export const KEY = 'sk-or-v1-made-up';

const PAID = [
  ['acme/large-5', 'Acme: Large 5', '0.000002', '0.00001'],
  ['acme/small-5', 'Acme: Small 5', '0.0000004', '0.0000021'],
  ['example/otter-2', 'Example: Otter 2', '0.0000007', '0.000002'],
].map(([id, name, prompt, completion]) => ({
  id,
  name,
  context_length: 200_000,
  architecture: { output_modalities: ['text'] },
  pricing: { prompt, completion },
  top_provider: {},
  supported_parameters: ['tools'],
}));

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
  /** What an answer of the paid one costs, in dollars. */
  cost = 0.25;

  private constructor() {
    this.#server = http.createServer((request, response) => void this.#answer(request, response).catch(() => response.destroy()));
  }

  async #answer(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const body = Buffer.concat((await request.toArray()) as Buffer[]).toString();
    const isPaid = request.url!.startsWith('/api/v1/');
    if (isPaid && request.method === 'GET') {
      const isKey = request.url === '/api/v1/key';
      const isKnown = request.headers.authorization === `Bearer ${KEY}`;
      response.writeHead(isKey && !isKnown ? 401 : 200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: isKey ? {} : PAID }));
      return;
    }
    if (this.isAway || request.method !== 'POST' || !/^(\/api)?\/v1\/chat\/completions$/.test(request.url!)) {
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
    if (isPaid) response.write(`data: ${JSON.stringify({ choices: [], usage: { cost: this.cost } })}\n\n`);
    response.end('data: [DONE]\n\n');
  }

  static async start(): Promise<ModelStandIn> {
    const model = new ModelStandIn();
    await new Promise<void>((resolve) => model.#server.listen(0, '127.0.0.1', resolve));
    return model;
  }

  get #url(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  /** What a server needs in its environment to have this one. */
  get env(): { MODEL_URL: string; MODEL_NAME: string } {
    return { MODEL_URL: this.#url, MODEL_NAME: 'org/glimmer:30b' };
  }

  /** What it needs to take this for OpenRouter. */
  get paidEnv(): { OPENROUTER_URL: string } {
    return { OPENROUTER_URL: this.#url };
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }
}
