// What the page's code asks of a browser as it is loaded, for a test that runs without one: no address, nothing in the
// document, and a stream of live news that the test speaks on. Import it before the code.

import { vi } from 'vitest';

vi.stubGlobal('window', Object.assign(globalThis, { location: { search: '', pathname: '/' } }));
vi.stubGlobal('document', { documentElement: {}, querySelector: () => null, addEventListener: () => {}, removeEventListener: () => {}, visibilityState: 'visible' });

/** The browser's stream of live news: the newest one opened, and what is said on it. */
export class Stream {
  static readonly CLOSED = 2;
  static last: Stream;
  readyState = 1;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly #hear = new Map<string, ((event: unknown) => void)[]>();
  constructor() {
    Stream.last = this;
  }
  addEventListener(name: string, hear: (event: unknown) => void) {
    this.#hear.set(name, [...(this.#hear.get(name) ?? []), hear]);
  }
  say(name: string, data: object = {}) {
    for (const hear of this.#hear.get(name) ?? []) hear({ data: JSON.stringify(data) });
  }
  close() {}
}
vi.stubGlobal('EventSource', Stream);
