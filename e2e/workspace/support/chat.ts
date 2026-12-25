// The chat of a person with the agents in their workspace: what they say in it at the page, and the runs that answer.

import type { ChatEvent, ChatMessage, ChatResponse, ChatRun, Conversation, PostMessageResponse } from '../../api/support/types.ts';
import { waitFor } from '../../api/support/wait.ts';
import type { World } from '../../api/support/world.ts';
import type { Page } from './page.ts';

/** The board's assistant and the builder have a chat each, and so may a tile (`assistant:<tile>`). */
type Which = Conversation;

export class Chat {
  readonly #world: World;
  readonly #handle: string;
  readonly #page: Page;

  constructor(world: World, handle: string, page: Page) {
    this.#world = world;
    this.#handle = handle;
    this.#page = page;
  }

  /** Says something there; the run that answers it. `more`: such as the files that go with it. */
  async says(text: string, conversation: Which = 'builder', more: Record<string, unknown> = {}): Promise<Run> {
    const { run } = await this.#asks<PostMessageResponse>('/api/chat/messages', { text, conversation, ...more });
    return this.run(run.id, conversation);
  }

  /** The next thing that is said there begins a new conversation. */
  async anew(conversation: Which = 'builder'): Promise<void> {
    await this.#asks('/api/chat/new', { conversation });
  }

  /** What is in the chat now. */
  async messages(conversation: Which = 'builder'): Promise<ChatMessage[]> {
    return (await this.#page.get<ChatResponse>(`/api/chat?conversation=${encodeURIComponent(conversation)}`)).messages;
  }

  /** A run that was started in another way, such as a routine's. */
  run(id: string, conversation: Which = 'assistant'): Run {
    return new Run(id, conversation, this.#page, () => this.#asks(`/api/chat/runs/${id}/cancel`));
  }

  async #asks<T>(path: string, body?: unknown): Promise<T> {
    const answer = await this.#world.api<T>('POST', path, { as: this.#handle, body });
    if (answer.status >= 300) throw new Error(`POST ${path}: ${answer.status} ${answer.text}`);
    return answer.body;
  }
}

/** What a page has of a run once it is over. */
export interface Over {
  run: ChatRun;
  /** What the chat has of it: an answer, a notice, or nothing. */
  told: ChatMessage[];
}

export class Run {
  readonly id: string;
  readonly #conversation: Which;
  readonly #page: Page;
  readonly stop: () => Promise<unknown>;

  constructor(id: string, conversation: Which, page: Page, stop: () => Promise<unknown>) {
    this.id = id;
    this.#conversation = conversation;
    this.#page = page;
    this.stop = stop;
  }

  /** Whatever the page was told while it went on. */
  get #heard() {
    return this.#page.heard<ChatEvent>('chat').flatMap((told) => ('event' in told && told.run === this.id ? [told.event] : []));
  }

  /** What it has said so far. */
  get words(): string {
    return this.#heard.map((event) => (event.type === 'text' ? event.text : '')).join('');
  }

  /** What it has done so far, as the page words it. */
  get did(): string[] {
    return this.#heard.flatMap((event) => (event.type === 'activity' ? [event.label] : []));
  }

  async says(words: string): Promise<void> {
    await waitFor(() => this.words.includes(words), 15_000).catch(() => {
      throw new Error(`the run says ${JSON.stringify(this.words)}, and not ${JSON.stringify(words)}`);
    });
  }

  async over(within = 30_000): Promise<Over> {
    const isOver = ({ status }: ChatRun) => status !== 'queued' && status !== 'running';
    const { run } = await this.#page.hears<{ run: ChatRun }>('chat', ({ run }) => typeof run === 'object' && run.id === this.id && isOver(run), within);
    const { messages } = await this.#page.get<ChatResponse>(`/api/chat?conversation=${encodeURIComponent(this.#conversation)}`);
    return { run, told: messages.filter((message) => message.run === this.id && message.role !== 'user') };
  }

  /** Its answer, once it is over and has ended well. */
  async answer(): Promise<ChatMessage> {
    const { run, told } = await this.over();
    const [answer] = told;
    if (run.status !== 'done' || told.length !== 1 || answer?.role !== 'agent') throw new Error(`the run did not answer: ${JSON.stringify({ run, told })}`);
    return answer;
  }
}
