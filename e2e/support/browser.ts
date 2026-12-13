// The browser of every end-to-end test, with one thing added: a navigation that Chromium broke off
// because the machine's network changed is made again.
//
// Chromium flushes its socket pools at every change of the machine's addresses: whatever waits for a
// connection then fails with net::ERR_NETWORK_CHANGED (TransportClientSocketPool and HttpStreamPool,
// OnIPAddressChanged; only a context bound to one network ignores it, and no switch turns it off).
// On the shared test machine other jobs create and remove Docker networks while the browser tests
// run, each a bridge with an address of its own, so a `goto` that was waiting for its connection at
// that moment failed although neither the hub nor the page had done anything wrong.
//
// So every page of every context made from the tests' `browser` (the `page` fixture's, a world's,
// a test's own `browser.newContext()`, popups) gets a `goto` that tries again, at most twice, on
// exactly that error and on no other. Every spec takes `test` from here, directly or through
// server.ts or hub.ts; a test that launches a browser of its own hands its contexts to
// watchNetworkChanges.

import { test as base, type BrowserContext, type Page } from '@playwright/test';
import { workerEnd } from './temp.ts';

const NETWORK_CHANGED = 'net::ERR_NETWORK_CHANGED';
const TRIES = 3;
// Chromium shows its error page for the broken navigation; a goto made while that page is still
// coming is "interrupted by another navigation to chrome-error://chromewebdata/". So a pause first.
const PAUSE_MS = 500;

const handled = new WeakSet<Page>();

/** Gives `page` a `goto` that tries again on NETWORK_CHANGED, and only on it. */
function againOnNetworkChange(page: Page): void {
  if (handled.has(page)) return;
  handled.add(page);
  const goto = page.goto.bind(page);
  page.goto = async (url, options) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await goto(url, options);
      } catch (error) {
        if (attempt >= TRIES || !(error instanceof Error) || !error.message.includes(NETWORK_CHANGED)) throw error;
        console.log(`goto ${url}: ${NETWORK_CHANGED} (an address of the machine came or went), try ${attempt + 1} of ${TRIES}`);
        await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
      }
    }
  };
}

/** Gives every page of `context`, now and later, that `goto`: for a context of a browser a test launched itself. */
export function watchNetworkChanges(context: BrowserContext): BrowserContext {
  for (const page of context.pages()) againOnNetworkChange(page);
  context.on('page', againOnNetworkChange);
  return context;
}

export const test = base.extend<object, { leftovers: void }>({
  // Set up first, so it ends last: the hubs and temporary folders that tests left (temp.ts) go.
  leftovers: [
    async ({}, use) => {
      await use();
      await workerEnd();
    },
    { scope: 'worker', auto: true },
  ],
  browser: [
    async ({ browser }, use) => {
      // Playwright's own `context` fixture and `browser.newPage()` make their contexts with this too.
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async (options) => watchNetworkChanges(await newContext(options));
      await use(browser);
    },
    { scope: 'worker' },
  ],
});

export { expect } from '@playwright/test';
