// A page's event stream (GET /api/events) as the browser's EventSource holds it: with the page's
// session cookie, each event handed to the listeners of the page's Hub (eval/lib/hub.mjs), and, with
// `reopen`, opened again after it ended, after the wait the hub's last `retry:` line asked for (2
// seconds at the start of a stream, a minute for a stream the hub replaced), as the browser does
// after a restart of the hub or a lost connection.

import { HubError } from '../lib/hub.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** What EventSource waits before it opens a stream again when the hub said nothing. */
const DEFAULT_RETRY_MS = 3000;

export class EventStream {
  /**
   * @param {import('../lib/hub.mjs').Hub} hub
   * @param {{ reopen?: boolean, onReopen?: () => void }} options `onReopen` is called each time it opened again, as the page then asks again for what it shows
   */
  constructor(hub, { reopen = false, onReopen = null } = {}) {
    this.hub = hub;
    this.reopen = reopen;
    this.onReopen = onReopen;
    this.controller = null;
    this.closed = false;
    this.isOpen = false;
    /** How often it opened, and ended from the hub's side or the connection's. */
    this.opens = 0;
    this.ends = 0;
    /** When it last opened (performance.now()). */
    this.openedAt = null;
    this.retryMs = DEFAULT_RETRY_MS;
    this.loop = null;
  }

  #headers() {
    const headers = { ...this.hub.extraHeaders, accept: 'text/event-stream' };
    if (this.hub.cookies.size > 0) headers.cookie = [...this.hub.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    return headers;
  }

  /** Opens the stream once; resolves once the hub answered it, throws when it refused it. */
  async #openOnce() {
    const controller = new AbortController();
    this.controller = controller;
    const res = await fetch(`${this.hub.origin}/api/events`, { headers: this.#headers(), signal: controller.signal });
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => {});
      throw new HubError(res.status, 'events', 'the event stream did not open');
    }
    this.isOpen = true;
    this.opens += 1;
    this.openedAt = performance.now();
    return res.body;
  }

  /** Opens it; resolves once the first stream is open (throws when the hub refused it). With `reopen`, it is held open from then on. */
  async open() {
    this.closed = false;
    const body = await this.#openOnce();
    this.loop = this.#hold(body);
  }

  async #hold(body) {
    for (;;) {
      try {
        await this.#read(body);
      } catch {
        // Ended from either side.
      }
      this.isOpen = false;
      if (this.closed) return;
      this.ends += 1;
      if (!this.reopen) return;
      for (;;) {
        await sleep(this.retryMs);
        if (this.closed) return;
        try {
          body = await this.#openOnce();
          this.onReopen?.();
          break;
        } catch {
          // The hub is not there yet, or refused it: the browser tries again after the same wait.
        }
      }
    }
  }

  async #read(body) {
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of body) {
      buffer += decoder.decode(chunk, { stream: true });
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        let event = 'message';
        const data = [];
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
          else if (line.startsWith('retry:')) {
            const ms = Number(line.slice(6).trim());
            if (Number.isFinite(ms) && ms >= 0) this.retryMs = ms;
          }
        }
        if (data.length === 0) continue;
        let parsed;
        try {
          parsed = JSON.parse(data.join('\n'));
        } catch {
          continue;
        }
        for (const listener of [...this.hub.listeners]) listener(event, parsed);
      }
    }
  }

  close() {
    this.closed = true;
    this.isOpen = false;
    this.controller?.abort();
  }
}
