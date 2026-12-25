// What a value that must not leak is looked for in: all that the page sends and receives, and the hub's files.

import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';

/** Every file under `dir`. */
export function allFiles(dir: string): string[] {
  const all = fs.readdirSync(dir, { withFileTypes: true, recursive: true });
  // Beside them is the socket at which a running server is asked.
  return all.filter((entry) => entry.isFile()).map(({ parentPath, name }) => path.join(parentPath, name));
}

/** Records what the page sends and receives: request bodies, answers, and every event of its stream. */
export async function recordTraffic(page: Page) {
  const requests: { method: string; url: string; body: string }[] = [];
  const responses: string[] = [];
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __events: string[] }).__events = seen;
    const Original = window.EventSource;
    window.EventSource = class extends Original {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        const add = this.addEventListener.bind(this);
        this.addEventListener = ((type: string, listener: (event: MessageEvent) => void, options?: boolean | AddEventListenerOptions) =>
          add(type, (event: Event) => {
            seen.push(`${type}:${(event as MessageEvent).data}`);
            listener(event as MessageEvent);
          }, options)) as typeof this.addEventListener;
      }
    } as typeof EventSource;
  });
  page.on('request', (request) => requests.push({ method: request.method(), url: request.url(), body: request.postData() ?? '' }));
  page.on('response', (response) => {
    if (/text\/event-stream/.test(response.headers()['content-type'] ?? '')) return;
    void response.text().then((text) => responses.push(text), () => {});
  });
  return { requests, responses, events: () => page.evaluate(() => (window as unknown as { __events: string[] }).__events) };
}
