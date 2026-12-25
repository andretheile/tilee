// The port at which programs of whoever runs a server watch it: its numbers, and what happened on it.

import fs from 'node:fs/promises';
import path from 'node:path';
import { freePort, tempDir } from './folders.ts';
import { waitFor } from './wait.ts';
import type { World } from './world.ts';

/** Each of the two is read with a token of its own. */
export const TOKEN = { numbers: 'm'.repeat(40), events: 'e'.repeat(40) };

/** Something that happened, as the server tells it. */
export type Happened = { kind: string; account?: string | null } & Record<string, unknown>;

/** A file that holds this token, as the operator writes it. */
export async function tokenFile(token: string): Promise<string> {
  const file = path.join(await tempDir('tilee-monitoring-'), 'token');
  await fs.writeFile(file, `${token}\n`, { mode: 0o600 });
  return file;
}

export class Monitoring {
  /** The settings that switch it on. */
  readonly env: Record<string, string>;
  /** Up to where the events are read. */
  #last = '0';
  /** The handle behind each account that the events named, also once it is deleted. */
  readonly #handles = new Map<string, string>();

  private constructor(env: Record<string, string>) {
    this.env = env;
  }

  static async on(more: Record<string, string> = {}): Promise<Monitoring> {
    return new Monitoring({
      METRICS_PORT: String(await freePort()),
      METRICS_TOKEN_FILE: await tokenFile(TOKEN.numbers),
      EVENTS_TOKEN_FILE: await tokenFile(TOKEN.events),
      ...more,
    });
  }

  async get(where: string, { token, method = 'GET', authorization = token && `Bearer ${token}` }: { token?: string | null; method?: string; authorization?: string | null } = {}) {
    const answer = await fetch(`http://${this.env.METRICS_HOST ?? '127.0.0.1'}:${this.env.METRICS_PORT}${where}`, { method, headers: authorization ? { authorization } : {} });
    return { status: answer.status, headers: answer.headers, text: await answer.text() };
  }

  async numbers(): Promise<string> {
    return (await this.get('/metrics', { token: TOKEN.numbers })).text;
  }

  async events(after: string): Promise<{ events: (Happened & { id: string; at: string })[]; next: string; missed: boolean }> {
    return JSON.parse((await this.get(`/events?after=${after}`, { token: TOKEN.events })).text);
  }

  /**
   * What happened on `world` since the last look, once there are `count` of them: the oldest first,
   * without number and time, and each account by its handle. What is counted is one of them, however
   * often the server wrote it down meanwhile: here it does that every second.
   */
  async happened(world: World, count: number): Promise<Happened[]> {
    await world.settled();
    const { events, next } = await waitFor(async () => {
      const read = await this.events(this.#last);
      return read.events.length >= count ? read : undefined;
    });
    this.#last = next;
    const named = await Promise.all(
      events.map(async ({ id: _id, at: _at, ...event }): Promise<Happened> => {
        const { account } = event;
        if (!account) return event;
        if (!this.#handles.has(account)) {
          const { code, out } = await world.tryAdmin('event-account', account);
          if (code === 0) this.#handles.set(account, out[0]!);
        }
        return { ...event, account: this.#handles.get(account) ?? account };
      }),
    );
    const together = new Map<string, Happened>();
    for (const [i, { count: times, ...event }] of named.entries()) {
      if (typeof times !== 'number') together.set(String(i), event);
      else {
        const what = JSON.stringify(event);
        together.set(what, { ...event, count: Number(together.get(what)?.count ?? 0) + times });
      }
    }
    return [...together.values()];
  }
}
