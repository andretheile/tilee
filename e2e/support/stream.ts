// The live connection of a page, broken off by the test as a lost network would and brought back.

import { expect, type BrowserContext } from '@playwright/test';

interface Droppable {
  dropEvents(): void;
}

/** For every page `context` opens from now on. */
export async function breakableStreams(context: BrowserContext): Promise<{ cut(): Promise<void>; mend(): Promise<void> }> {
  await context.addInitScript(() => {
    const Native = window.EventSource;
    const streams: EventSource[] = [];
    (window as unknown as Droppable).dropEvents = () => {
      for (const stream of streams.splice(0)) {
        stream.close();
        stream.dispatchEvent(new Event('error'));
      }
    };
    window.EventSource = class extends Native {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        streams.push(this);
      }
    };
  });
  let cut = false;
  await context.route('**/api/events', (route) => (cut ? route.abort('internetdisconnected') : route.continue()));
  return {
    async cut() {
      cut = true;
      for (const page of context.pages()) {
        await page.evaluate(() => (window as unknown as Droppable).dropEvents());
        await expect(page.locator('.conn')).not.toHaveAttribute('data-connection', 'live');
      }
    },
    async mend() {
      cut = false;
      for (const page of context.pages()) await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live', { timeout: 15_000 });
    },
  };
}
