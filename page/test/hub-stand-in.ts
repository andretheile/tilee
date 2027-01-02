// A hub for the page's modules in a test: its stream speaks when the test says so, and what goes to it waits for the
// answer that the test gives.

import { vi } from 'vitest';
import { sendsBy, type StreamHolder } from '../src/server/index.ts';

/** The browser's stream, as the hub speaks through it here. */
export class Stream extends EventTarget {
  static readonly CLOSED = 2;
  static now: Stream;
  readyState = 1;
  onopen: () => void = () => {};
  onerror: () => void = () => {};
  constructor() {
    super();
    Stream.now = this;
  }
  close(): void {
    this.readyState = Stream.CLOSED;
  }
  says(name: string, data: unknown = {}): void {
    this.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(data) }));
  }
}
vi.stubGlobal('EventSource', Stream);

export const HOLDER: StreamHolder = { at: '/api/events', up: () => {}, down: () => {}, stillWanted: () => Promise.resolve(false) };

export interface Sent {
  method: string;
  url: string;
  body: unknown;
  again: boolean | undefined;
  answer: (value?: unknown) => Promise<void>;
  refuse: (error: Error) => Promise<void>;
}

/** Until everything that waits for an answer went on. */
export const settled = () => new Promise<void>((resolve) => setTimeout(resolve));

/** From here on, what goes to the hub, in its order. */
export function hubFromNow(): Sent[] {
  const sent: Sent[] = [];
  sendsBy(
    <T>(method: string, url: string, body?: unknown, again?: boolean) =>
      new Promise<T>((resolve, reject) => {
        sent.push({ method, url, body, again, answer: (value) => (resolve(value as T), settled()), refuse: (error) => (reject(error), settled()) });
      }),
  );
  return sent;
}
