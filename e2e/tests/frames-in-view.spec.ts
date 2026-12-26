// On a slow device and on a wall a tile's page runs only while its tile is in or near view
// (shell/src/tile/frames-in-view.ts): the pages further down are not there, come when their tile does, with
// the data as it is then, and go a while after it left; one a person was in stays. In lite the pages
// out of view take turns, so that Today has their lines; a wall has no Today and leaves them alone.
// Everywhere else every tile runs. A folder's address is a wall with that folder's tiles alone.
// Half hours pass on Playwright's clock.

import type { Page } from '@playwright/test';
import { apiCall, boardFiles, expect, frame, pinned, test, type World } from '../support/server.ts';

const TABLET = { width: 1024, height: 768 };
const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** A tile that shows its data's text, has a field of its own, and says the text as a line for Today. */
const SAYER = `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body>
<p id="text"></p><input id="field" aria-label="Field">
<script>
  board.onData(function (data) {
    var text = data && data.text ? data.text : '';
    document.getElementById('text').textContent = text;
    board.setNow(text ? [{ text: text, until: new Date(Date.now() + 36e6).toISOString() }] : []);
  });
</script></body></html>`;

/** Three rows of two tiles, two of which fill the window. */
const NAMES = ['one', 'two', 'three', 'four', 'five', 'six'];
const at = (widget: string, i: number) => ({ widget, x: (i % 2) * 6, y: Math.floor(i / 2) * 5, w: 6, h: 5 });
const files = (board: object[] = NAMES.map(at)) => ({
  ...boardFiles(1),
  ...Object.fromEntries(
    NAMES.flatMap((name) => [
      [`widgets/${name}/index.html`, SAYER],
      [`widgets/${name}/widget.json`, JSON.stringify({ version: 1, title: `Tile ${name}`, size: { w: 6, h: 5 } })],
    ]),
  ),
  'board.json': JSON.stringify({ version: 1, title: 'Kitchen', pinned: board }),
});

async function open(world: World, prefix: string, address: string, board?: object[]) {
  const user = await world.user(prefix, { viewport: TABLET, files: () => files(board) });
  await user.runner.connect();
  await user.page.clock.install();
  await user.page.goto(address);
  return user;
}

/** The tiles whose page is there now. */
const running = (page: Page) => page.locator('.grid iframe').evaluateAll((frames) => frames.map((one) => (one as HTMLElement).dataset.widgetFrame));
const scrollTo = (page: Page, end: 'top' | 'bottom') => page.evaluate((to) => window.scrollTo(0, to === 'top' ? 0 : document.documentElement.scrollHeight), end);

test('on a wall only the tiles in view run; one further down comes with its tile, as its data is then, and goes a while after', async ({ world, server }) => {
  const { page } = await open(world, 'inview', '/?wall=1');
  await expect(frame(page, 'one').locator('#field')).toBeVisible();
  await expect.poll(() => running(page)).toEqual(['one', 'two', 'three', 'four']);
  // No turns out of view: a wall has no Today, and nothing goes to a phone.
  expect(await apiCall(page, server, 'PUT', '/api/data/six', { text: 'Bins out' })).toBe(200);
  await page.clock.fastForward(31 * MINUTE);
  await page.waitForTimeout(500);
  expect(await running(page)).toEqual(['one', 'two', 'three', 'four']);

  await scrollTo(page, 'bottom');
  await expect(frame(page, 'six').locator('#text')).toHaveText('Bins out');
  // Up and down again within some seconds loads nothing twice.
  await expect.poll(async () => (await running(page)).length).toBe(6);
  await scrollTo(page, 'top');
  await page.waitForTimeout(300);
  expect(await running(page)).toHaveLength(6);
  await page.clock.fastForward(21 * SECOND);
  await expect.poll(() => running(page)).toEqual(['one', 'two', 'three', 'four']);
});

test('in lite the tiles out of view take turns, so Today has their lines, also after their data changed', async ({ world, server }) => {
  const { page } = await open(world, 'inlite', '/?lite=1');
  const today = page.locator('.today');
  /** Time passes, some seconds at once, until Today has the line. */
  const said = (line: string) =>
    expect(async () => {
      await page.clock.fastForward(4 * SECOND);
      await expect(today).toContainText(line, { timeout: 500 });
    }).toPass({ timeout: 20_000 });
  expect(await apiCall(page, server, 'PUT', '/api/data/six', { text: 'Bins out' })).toBe(200);
  await said('Bins out');
  // The turn over, its page is gone, and the line stays.
  await page.clock.fastForward(11 * SECOND);
  await expect.poll(() => running(page)).not.toContain('six');
  await expect(today).toContainText('Bins out');
  expect(await apiCall(page, server, 'PUT', '/api/data/six', { text: 'Bins back in' })).toBe(200);
  await said('Bins back in');
});

test('in lite what a person began in a tile is still there after its tile was out of view for long', async ({ world }) => {
  const { page } = await open(world, 'inkept', '/?lite=1');
  const field = frame(page, 'one').locator('#field');
  await field.click();
  await field.pressSequentially('Half a sen');
  await scrollTo(page, 'bottom');
  await expect.poll(() => running(page)).toContain('six');
  for (let i = 0; i < 4; i++) await page.clock.fastForward(25 * SECOND);
  await expect.poll(() => running(page)).not.toContain('two');
  await scrollTo(page, 'top');
  await expect(field).toHaveValue('Half a sen');
});

test('neither lite nor a wall: every tile of the board runs', async ({ world }) => {
  const { page } = await open(world, 'inall', '/');
  await expect.poll(() => running(page)).toHaveLength(6);
  await page.clock.fastForward(31 * MINUTE);
  await page.waitForTimeout(300);
  expect(await running(page)).toHaveLength(6);
});

test('a folder’s address with ?wall=1 is a wall with that folder’s tiles alone, also after a reload', async ({ world }) => {
  const [first, second, ...others] = NAMES;
  const folder = { folder: 'kitchen', groupTitle: 'Kitchen', x: 0, y: 10, w: 6, h: 5, subTiles: [at(first!, 0), at(second!, 1)] };
  const { page } = await open(world, 'infold', '/folder/kitchen?wall=1', [...others.map(at), folder]);
  await expect(page.locator('.board-page')).toHaveAttribute('data-wall', '');
  await expect(page.locator(pinned('one'))).toBeVisible();
  await expect.poll(() => running(page)).toEqual(['one', 'two']);
  await page.reload();
  await expect(page.locator('.board-page')).toHaveAttribute('data-wall', '');
  await expect.poll(() => running(page)).toEqual(['one', 'two']);
});
