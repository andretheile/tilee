// Whoever opens a stream and does not read it, or reads it slowly. What they have not read waits at the server,
// so there is an end to it: they are let go. Who is only slow, such as a phone on a bad network, gets everything.

import net from 'node:net';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Agents } from '../support/agents.ts';
import { publish } from '../support/board.ts';
import { Sharing } from '../support/shares.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const LARGE = { text: 'x'.repeat(1_000_000) };
const LAST = { text: 'the last' };

let world: World;
let sharing: Sharing;
const readers: Reader[] = [];
beforeEach(async () => {
  world = await createWorld();
  sharing = new Sharing(world);
  await world.addUsers('alice');
  await publish(world, 'alice');
});
afterEach(async () => {
  for (const reader of readers.splice(0)) reader.gone();
  await closeWorlds();
});

/** A stream over a connection of its own, of which the test says when it is read. */
class Reader {
  heard = '';
  ended = false;
  readonly #socket: net.Socket;

  constructor(path: string, cookie?: string) {
    readers.push(this);
    const { host, port } = new URL(world.origin);
    this.#socket = net.connect(Number(port), '127.0.0.1');
    this.#socket.on('data', (bytes) => void (this.heard += bytes.toString('latin1')));
    this.#socket.on('error', () => {});
    this.#socket.on('close', () => void (this.ended = true));
    this.#socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\n${cookie ? `Cookie: ${cookie}\r\n` : ''}\r\n`);
  }
  /** It is open, and nobody reads it from now on. */
  async stops(): Promise<this> {
    await waitFor(() => this.heard.includes(': connected'));
    this.#socket.pause();
    return this;
  }
  /** It is read again, to its end. */
  goesOn(): void {
    this.#socket.resume();
  }
  /** From now on it is read a little at a time. */
  slows(): void {
    this.#socket.on('data', () => {
      this.#socket.pause();
      setTimeout(() => this.#socket.resume(), 2);
    });
  }
  gone(): void {
    this.#socket.destroy();
  }
}

const writes = async (tile: string, data: unknown) => expect((await world.api('PUT', `/api/data/${tile}`, { token: 'alice', body: data })).status).toBe(200);

it('who does not read is let go, on the board, on the page and at a link, and gets no more of what waited', { timeout: 30_000 }, async () => {
  await sharing.share('alice', { page: true }, 'notes');
  await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } });
  const paths = ['/api/events', '/api/pages/alice/events', `/api/public/${await sharing.link('alice', 'notes')}/events`];
  const unread = await Promise.all(paths.flatMap((path) => [1, 2, 3].map(() => new Reader(path, world.cookieOf('alice')).stops())));
  const page = await world.shell('alice');
  // More than all the buffers of a connection hold.
  for (let i = 0; i < 24; i++) await writes('notes', { ...LARGE, i });
  await writes('notes', LAST);
  // Who reads has it all.
  await page.waitFor(({ data }) => (data as { data?: { text?: string } }).data?.text === LAST.text);
  expect(page.events.filter(({ event }) => event === 'data')).toHaveLength(25);
  for (const reader of unread) reader.goesOn();
  await waitFor(() => unread.every((reader) => reader.ended), 15_000);
  expect(unread.map((reader) => reader.heard.includes(LAST.text))).toEqual(unread.map(() => false));
  // They made room for others.
  expect((await world.api('GET', '/api/check', { token: 'alice' })).body.viewers).toBe(1);
});

it('who reads slowly stays, through many small events and through two of the largest at once', { timeout: 30_000 }, async () => {
  const agents = await Agents.of(world, 'alice');
  const { run } = await agents.chat('alice');
  const slow = new Reader('/api/events', world.cookieOf('alice'));
  await waitFor(() => slow.heard.includes(': connected'));
  slow.slows();
  // An answer that is being written.
  for (let part = 0; part < 20; part++) {
    const events = Array.from({ length: 20 }, (_, i) => ({ type: 'text', text: `word${part * 20 + i} ${'p'.repeat(200)} ` }));
    expect((await world.api('POST', `/api/workspace/runs/${run}/events`, { token: 'alice', body: { events } })).status).toBe(200);
  }
  await waitFor(() => slow.heard.includes('word399 '), 10_000);
  await writes('notes', LARGE);
  await writes('todo', LARGE);
  await writes('notes', LAST);
  await waitFor(() => slow.heard.includes(LAST.text), 15_000);
  expect(slow.ended).toBe(false);
  expect(slow.heard.split(LARGE.text)).toHaveLength(3);
});
