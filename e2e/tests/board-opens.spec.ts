// What a page asks the hub for as it opens a board: where one showed last, its first script asks for the board
// while the page's own code is still on its way (shell/src/early.ts), and nothing is asked for twice that an
// answer has already.

import type { Page } from '@playwright/test';
import { boardFiles, createAccount, expect, PASSWORD, pinned, test, uniqueHandle, type World } from '../support/server.ts';

const BOARD = '/api/board?visit=1';

/** Every read of the hub that the page sends from now on. */
function reads(page: Page): string[] {
  const asked: string[] = [];
  page.on('request', (request) => {
    const { pathname, search } = new URL(request.url());
    if (request.method() === 'GET' && pathname.startsWith('/api/')) asked.push(pathname + search);
  });
  return asked;
}

/** Somebody with a board, which this browser has shown. */
async function shown(world: World) {
  const user = await world.user(uniqueHandle('opens-'), { files: () => boardFiles(1) });
  await user.page.goto('/');
  await expect(user.page.locator(pinned('echo'))).toBeVisible();
  return user;
}

test('a board that showed last is asked for before the code that draws it is there, once', async ({ world }) => {
  const { page } = await shown(world);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/assets\/SignedIn-/, async (route) => {
    await held;
    await route.continue();
  });
  const asked = reads(page);
  await page.reload({ waitUntil: 'commit' });
  await expect.poll(() => asked).toEqual(expect.arrayContaining([BOARD, '/api/onboarding']));
  release();
  await expect(page.locator(pinned('echo'))).toBeVisible();
  // The live stream has the page ask for more afterwards, and never again for these. They go out one after another.
  const once = [BOARD, '/api/onboarding', '/api/me', '/api/jobs', '/api/asks', '/api/agents', '/api/data/echo'];
  await expect.poll(() => asked).toEqual(expect.arrayContaining(once));
  for (const address of once) expect(asked.filter((one) => one === address), address).toHaveLength(1);
});

/**
 * Counts, from now on, how often a tile was drawn after its first drawing, in `window.drawnAgain`: React gives a drawn element
 * new props, and says when it is done by the hook that its developer tools have in every page.
 */
function countDrawings() {
  const last = new WeakMap<Element, unknown>();
  const page = window as unknown as { drawnAgain: number; __REACT_DEVTOOLS_GLOBAL_HOOK__: object };
  page.drawnAgain = 0;
  const onCommitFiberRoot = () => {
    for (const tile of document.querySelectorAll('[data-widget]')) {
      const props = Object.entries(tile).find(([key]) => key.startsWith('__reactProps$'))?.[1];
      if (last.has(tile) && last.get(tile) !== props) page.drawnAgain++;
      last.set(tile, props);
    }
  };
  page.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, inject: () => 1, onCommitFiberRoot, onCommitFiberUnmount: () => {}, onPostCommitFiberRoot: () => {} };
}

test('what comes after the board, about the person, the server and the other tiles, does not draw a tile again', async ({ world }) => {
  const { page } = await shown(world);
  await page.goto('about:blank');
  const answered: string[] = [];
  page.on('requestfinished', (request) => void answered.push(new URL(request.url()).pathname));
  await page.addInitScript(countDrawings);
  await page.goto('/');
  await expect(page.locator(pinned('echo'))).toBeVisible();
  for (const one of ['/api/me', '/api/signin/options', '/api/jobs', '/api/shares', '/api/agents', '/api/notices']) await expect.poll(() => answered, one).toContain(one);
  // The board comes twice: at once, and as the live stream begins.
  await expect.poll(() => answered.filter((one) => one === '/api/board')).toHaveLength(2);
  await page.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))));
  expect(await page.evaluate(() => (window as unknown as { drawnAgain: number }).drawnAgain)).toBe(0);
});

test('a wall begins no visit, also at the address that makes one of this browser', async ({ world }) => {
  const { page } = await shown(world);
  const asked = reads(page);
  for (const address of ['/?wall=1', '/']) {
    await page.goto(address);
    await expect(page.locator(pinned('echo'))).toBeVisible();
  }
  expect(asked).toContain('/api/board');
  expect(asked).not.toContain(BOARD);
});

test('a session that ended meanwhile: the sign-in page, and then the board of whoever signs in', async ({ world, server }) => {
  const { page } = await shown(world);
  const next = uniqueHandle('opens-next-');
  await createAccount(server, next);
  await world.runner(next).commit('Initial board', boardFiles(2));
  await page.context().clearCookies();
  await page.reload();
  await page.getByLabel('Username').fill(next);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.locator(pinned('echo'))).toBeVisible();
  await expect(page).toHaveTitle(/Snapshot board 2/);
});
