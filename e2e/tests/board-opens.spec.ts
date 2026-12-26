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
  await page.getByLabel('Handle').fill(next);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.locator(pinned('echo'))).toBeVisible();
  await expect(page).toHaveTitle(/Snapshot board 2/);
});
