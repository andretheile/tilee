// What the hub tells the page while it is busy reading: the page must not stay on an older state
// and still say "live". A board is read first and the event stream is opened afterwards, and the
// answer of a board request that began before an event replaces the whole board. Each test here
// holds one answer, or the stream, in the browser (`page.route`), changes something at the hub
// meanwhile, and lets go: the change must be on the page then, with no reload and no later event.

import type { Page, Route } from '@playwright/test';
import { apiCall, boardFiles, expect, frame, pinned, test, type World } from '../support/server.ts';

const failed = (message = 'The service answered 503.') => ({ weather: { ok: false, lastRun: new Date().toISOString(), lastSuccess: null, nextRun: null, message } });
const strip = (page: Page) => page.locator(pinned('weather')).locator('.tile-refresh-error');
const live = (page: Page) => expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');

/** A gate: calls to `wait()` return once `open()` was called. */
function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, wait: () => opened };
}

/**
 * Ends the holding of answers at the end of a test: a follow-up request may still be on its way then,
 * and answering it after the page is closed would fail the test.
 */
const letGo = (page: Page) => page.unrouteAll({ behavior: 'ignoreErrors' });

/** A signed-in person whose runner is connected, with the page not yet opened. */
async function person(world: World, prefix: string) {
  const user = await world.user(prefix, { files: () => boardFiles(1) });
  await user.runner.connect();
  return user;
}

test('a refresh status that arrives while the board is being read stays on the page', async ({ world }) => {
  const { runner, page } = await person(world, 'gap-board');
  await page.goto('/');
  await live(page);

  // The hub answers the next board requests at once; the page gets the answers when the test says.
  const release = gate();
  let answered = 0;
  await page.route(/\/api\/board(\?|$)/, async (route: Route) => {
    const response = await route.fetch();
    answered += 1;
    await release.wait();
    await route.fulfill({ response });
  });
  // The draft changes: the hub says `board`, and the page reads the board, with the new title.
  await runner.edit({ ...boardFiles(2) });
  await expect.poll(() => answered).toBeGreaterThan(0);
  // A refresh status, told by the stream while that answer is still on its way.
  await runner.uploadRefreshStatus(failed());
  await expect(strip(page)).toHaveCount(1);
  release.open();

  // The answer was made before the status. The page has its title, and still the status.
  await expect(page).toHaveTitle(/Snapshot board 2/);
  await expect(strip(page)).toHaveCount(1);
  await letGo(page);
});

test('a refresh status between the first board and the first open of the stream stays on the page', async ({ world }) => {
  const { runner, page } = await person(world, 'gap-stream');
  // The stream is asked for once the board is on the page; it is held there.
  const asked = gate();
  const release = gate();
  await page.route(/\/api\/events(\?|$)/, async (route: Route) => {
    asked.open();
    await release.wait();
    await route.continue();
  });
  await page.goto('/');
  await asked.wait();
  await expect(page.locator(pinned('weather'))).toBeVisible();
  await expect(strip(page)).toHaveCount(0);
  // Nobody hears this: no stream of this page is open yet.
  await runner.uploadRefreshStatus(failed());
  release.open();

  await live(page);
  await expect(strip(page)).toHaveCount(1);
});

test("a tile's data written between its read and the first open of the stream is shown", async ({ world }) => {
  const { runner, page } = await person(world, 'gap-data');
  await runner.putData('echo', { text: 'old' });
  const asked = gate();
  const release = gate();
  await page.route(/\/api\/events(\?|$)/, async (route: Route) => {
    asked.open();
    await release.wait();
    await route.continue();
  });
  await page.goto('/');
  await asked.wait();
  await expect(frame(page, 'echo').locator('#value')).toContainText('old');
  await runner.putData('echo', { text: 'new' });
  release.open();

  await live(page);
  await expect(frame(page, 'echo').locator('#value')).toContainText('new');
});

test('a share made between its read and the first open of the stream is shown', async ({ world, server }) => {
  const { page } = await person(world, 'gap-share');
  const friend = await world.user('gap-friend', { files: () => boardFiles(1) });
  const asked = gate();
  const release = gate();
  await page.route(/\/api\/events(\?|$)/, async (route: Route) => {
    asked.open();
    await release.wait();
    await route.continue();
  });
  // Nothing is shared when the page reads whom its tiles are shared with.
  const read = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/shares');
  await page.goto('/');
  await asked.wait();
  expect(await (await read).json()).toEqual({ widgets: {} });
  await expect(page.locator(pinned('echo'))).toBeVisible();
  expect(await apiCall(page, server, 'PUT', `/api/shares/echo/people/${friend.handle}`, { access: 'view' })).toBe(200);
  release.open();

  await live(page);
  await expect(page.locator(`${pinned('echo')} .share-badge`)).toHaveCount(1);
});

test("a tile's data that is being read when the stream opens is read again", async ({ world }) => {
  const { runner, page } = await person(world, 'gap-reading');
  await runner.putData('echo', { text: 'old' });
  const asked = gate();
  const released = gate();
  const answered = gate();
  const answer = gate();
  await page.route(/\/api\/events(\?|$)/, async (route: Route) => {
    asked.open();
    await released.wait();
    await route.continue();
  });
  // The hub reads the data at once, and the page gets what it read only when the test says.
  let reads = 0;
  await page.route(/\/api\/data\/echo$/, async (route: Route) => {
    reads += 1;
    const response = await route.fetch();
    if (reads === 1) {
      answered.open();
      await answer.wait();
    }
    await route.fulfill({ response });
  });
  await page.goto('/');
  await asked.wait();
  await answered.wait();
  await runner.putData('echo', { text: 'new' });
  released.open();
  await live(page);
  answer.open();

  await expect(frame(page, 'echo').locator('#value')).toContainText('new');
  await letGo(page);
});

test('a steady stream of events does not make a steady stream of board requests', async ({ world }) => {
  const { runner, page } = await person(world, 'gap-steady');
  await page.goto('/');
  await live(page);

  // Every board answer takes a while, as over a slow network, and the requests are counted.
  const starts: number[] = [];
  const begun = gate();
  await page.route(/\/api\/board(\?|$)/, async (route: Route) => {
    starts.push(Date.now());
    begun.open();
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 400));
    await route.fulfill({ response });
  });
  await runner.edit({ ...boardFiles(2) });
  // Not asked for again and again (expect.poll waits longer each time): the next event has to come while this answer is held.
  await begun.wait();
  // One tile written again every 300 ms for about four seconds, as by an agent at work: the hub tells
  // the page only the tile's new version, and each answer has such an event behind it.
  for (let i = 3; i < 15; i++) {
    await runner.edit({ ...boardFiles(2), 'widgets/version/index.html': boardFiles(i)['widgets/version/index.html']! });
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  await expect(page).toHaveTitle(/Snapshot board 2/);
  // An answer that was made before the last version does not bring back the one before it.
  await expect(frame(page, 'version').locator('body')).toContainText('14');
  expect(starts.length).toBeGreaterThan(1);

  // The first request came from the draft's event, the first follow-up went out at once, and each one
  // after it waited until a second had passed. Requests one behind the other would begin about 400 ms
  // apart, as long as an answer is held; the bound lies between, for a machine that is late to see one.
  const followUps = starts.slice(1);
  for (let i = 1; i < followUps.length; i++) expect(followUps[i]! - followUps[i - 1]!).toBeGreaterThanOrEqual(700);
  await letGo(page);
});

test('a burst of events asks for the board twice, and what came last is shown, also when the first answer is an error', async ({ world, server }) => {
  const { page } = await person(world, 'gap-burst');
  await page.goto('/');
  await live(page);
  // The page's own first requests are over.
  await page.waitForLoadState('networkidle');

  let asked = 0;
  const first = gate();
  await page.route(/\/api\/board(\?|$)/, async (route: Route) => {
    asked += 1;
    if (asked > 1) return route.continue();
    await first.wait();
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'try again' } }) });
  });
  // Each of these is a `now` event, all while the first request is on its way.
  const until = new Date(Date.now() + 3_600_000).toISOString();
  for (let i = 1; i <= 8; i++) expect(await apiCall(page, server, 'PUT', '/api/now', { entries: [{ widget: 'weather', reason: `Reason ${i}`, until }] })).toBe(200);
  await expect.poll(() => asked).toBe(1);
  await page.waitForTimeout(300);
  first.open();

  await expect(page.getByText('Reason 8')).toBeVisible();
  // Longer than the wait between two such requests: no third one follows.
  await page.waitForTimeout(1500);
  expect(asked).toBe(2);
  await letGo(page);
});

// The pages of visitors have a stream of their own, opened after their own first load.

test("a visitor's page shows data written between its read and the first open of the stream", async ({ world, server }) => {
  const { runner, page, handle } = await person(world, 'gap-page');
  await runner.putData('echo', { text: 'old' });
  const settings = { enabled: true, about: '' };
  expect(await apiCall(page, server, 'PUT', '/api/me/page', settings)).toBe(200);
  expect(await apiCall(page, server, 'PUT', '/api/shares/echo', { lists: [], instance: false, page: true })).toBe(200);

  const stranger = await world.anonymous();
  const asked = gate();
  const release = gate();
  await stranger.route(/\/api\/pages\/[^/]+\/events(\?|$)/, async (route: Route) => {
    asked.open();
    await release.wait();
    await route.continue();
  });
  await stranger.goto(`/${handle}`);
  await asked.wait();
  const echo = stranger.frameLocator('.tile-page[data-widget="echo"] iframe').locator('#value');
  await expect(echo).toHaveText('old');
  await runner.putData('echo', { text: 'new' });
  release.open();

  await live(stranger);
  await expect(echo).toHaveText('new');
});

test('a public link shows data written between its load and the first open of the stream', async ({ world, server }) => {
  const { runner, page } = await person(world, 'gap-link');
  await runner.putData('echo', { text: 'old' });
  const made = await page.request.post(`${server.url}/api/shares/echo/public-link`, { headers: { origin: server.url } });
  expect(made.status()).toBe(201);
  const link = (await made.json()) as { url: string };

  const stranger = await world.anonymous();
  const asked = gate();
  const release = gate();
  await stranger.route(/\/api\/public\/[^/]+\/events(\?|$)/, async (route: Route) => {
    asked.open();
    await release.wait();
    await route.continue();
  });
  await stranger.goto(link.url);
  await asked.wait();
  const echo = stranger.frameLocator('.tile-public iframe').locator('#value');
  await expect(echo).toHaveText('old');
  await runner.putData('echo', { text: 'new' });
  release.open();

  await live(stranger);
  await expect(echo).toHaveText('new');
});
