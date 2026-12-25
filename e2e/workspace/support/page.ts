// The person at their page: what they ask of their workspace there, and what they hear of it.

import type { World } from '../../api/support/world.ts';
import type { EventStream } from '../../api/support/wire.ts';

/** What became of something that the workspace was asked for, as the page is told. */
export interface Outcome {
  id: string;
  type: string;
  ok: boolean;
  message: string;
  [more: string]: unknown;
}

export class Page {
  readonly #world: World;
  readonly #handle: string;
  readonly #events: EventStream;

  private constructor(world: World, handle: string, events: EventStream) {
    this.#world = world;
    this.#handle = handle;
    this.#events = events;
  }

  static async open(world: World, handle: string): Promise<Page> {
    return new Page(world, handle, await world.shell(handle));
  }

  async get<T = any>(path: string): Promise<T> {
    return (await this.#world.api<T>('GET', path, { as: this.#handle })).body;
  }

  /** Waits until the page is told this of an event of the server's stream. */
  async hears<T = any>(event: string, that: (data: T) => boolean, within = 15_000): Promise<T> {
    return (await this.#events.waitFor((told) => told.event === event && that(told.data as T), within)).data as T;
  }

  /** Everything that it was told of an event so far. */
  heard<T = any>(event: string): T[] {
    return this.#events.events.filter((told) => told.event === event).map((told) => told.data as T);
  }

  /** Asks for something that the workspace does, and waits until it has. */
  async asks(method: string, path: string, body?: unknown): Promise<Outcome> {
    const asked = await this.#world.api<{ trigger: string }>(method, path, { as: this.#handle, body });
    if (asked.status !== 202) throw new Error(`${method} ${path}: ${asked.status} ${asked.text}`);
    const told = await this.#events.waitFor(({ event, data }) => event === 'trigger' && (data as Outcome).id === asked.body.trigger);
    return told.data as Outcome;
  }
}
