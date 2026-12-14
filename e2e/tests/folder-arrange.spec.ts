// Main tiles and sub-tiles in the browser against the server-mode hub: a bundle made in arrange mode,
// opened as a topic, shown as tabs and taken apart again, on a wide screen and a phone; a frame that
// belongs to one tile.

import type { Page } from '@playwright/test';
import type { FakeRunner } from '../support/fake-runner.ts';
import { boardFiles, expect, test } from '../support/server.ts';
import { sideways } from '../support/page.ts';
import { chooseInMore } from '../support/menu.ts';

const STYLE = '<style>html,body{margin:0}body{padding:8px;font:14px/1.4 var(--board-font);color:var(--board-fg)}</style>';

// One document for two widgets: it shows its data and, on a click, stores it with "+" added, as a
// widget that keeps the data it was given writes it back.
const TWIN_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body>
<p>text: <span id="text">none</span></p>
<button id="add" type="button">Add</button>
<script>
  var current = null;
  board.onData(function (data) {
    current = data;
    document.getElementById('text').textContent = data && data.text != null ? String(data.text) : 'none';
  });
  document.getElementById('add').addEventListener('click', function () {
    board.setData({ text: (current && current.text ? current.text : '') + '+' });
  });
</script>
</body></html>`;

const PLAIN = (word: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body><p>${word}</p></body></html>`;
const manifest = (title: string) => JSON.stringify({ version: 1, title, size: { w: 4, h: 2 } });

async function storedText(page: Page, widget: string): Promise<unknown> {
  const res = await page.request.get(`/api/data/${widget}`);
  return ((await res.json()) as { data: { text?: string } | null }).data?.text;
}

type Tile = { widget: string; x: number; y: number; w: number; h: number; groupTitle?: string; subMode?: string; subTiles?: Tile[] };
const pinnedOf = (runner: FakeRunner): Tile[] => (JSON.parse(runner.draft['board.json'] ?? '{}') as { pinned: Tile[] }).pinned;
const cellOf = (page: Page, widget: string) => page.locator(`.grid > .cell:has(> article[data-widget="${widget}"])`);

test('tabs: two widgets with one document each have their own frame, address, data and writes', async ({ world }) => {
  const { page, runner } = await world.user('twins', {
    files: () => ({
      'board.json': JSON.stringify({
        version: 1,
        title: 'Twins',
        pinned: [{ widget: 'twin-a', x: 0, y: 0, w: 6, h: 3, subMode: 'tabs', subTiles: [{ widget: 'twin-b', x: 0, y: 0, w: 6, h: 3 }] }],
      }),
      'theme.json': JSON.stringify({ version: 1 }),
      'widgets/twin-a/index.html': TWIN_HTML,
      'widgets/twin-a/widget.json': manifest('Twin A'),
      'widgets/twin-b/index.html': TWIN_HTML,
      'widgets/twin-b/widget.json': manifest('Twin B'),
    }),
  });
  await runner.connect();
  await runner.putData('twin-a', { text: 'A' });
  await runner.putData('twin-b', { text: 'B' });
  await page.goto('/');
  const cell = page.locator('.cell[data-bundled="tabs"]');
  const frame = page.frameLocator('.cell[data-bundled="tabs"] iframe');
  await expect(frame.locator('#text')).toHaveText('A');
  // Only the chosen tab has a frame.
  await expect(cell.locator('iframe')).toHaveCount(1);
  const srcA = await cell.locator('iframe').getAttribute('src');

  await page.getByRole('tab', { name: 'Twin B' }).click();
  await expect(cell.locator('article')).toHaveAttribute('data-widget', 'twin-b');
  await expect(cell.locator('iframe')).toHaveCount(1);
  const srcB = await cell.locator('iframe').getAttribute('src');
  expect(srcB).toContain('/twin-b/');
  expect(srcB).not.toBe(srcA);
  await expect(frame.locator('#text')).toHaveText('B');

  // A click under tab "Twin B" writes twin-b's data, from twin-b's own.
  await frame.locator('#add').click();
  await expect.poll(() => storedText(page, 'twin-b')).toBe('B+');
  expect(await storedText(page, 'twin-a')).toBe('A');

  // Back on "Twin A": its own frame again, with its own data.
  await page.getByRole('tab', { name: 'Twin A' }).click();
  await expect(cell.locator('article')).toHaveAttribute('data-widget', 'twin-a');
  expect(await cell.locator('iframe').getAttribute('src')).toContain('/twin-a/');
  await expect(frame.locator('#text')).toHaveText('A');
});

test('tabs with the keyboard only: the arrow keys move between the tabs, Enter and Space choose one, and the focus stays on it', async ({ world }) => {
  const { page, runner } = await world.user('keys', {
    files: () => ({
      'board.json': JSON.stringify({
        version: 1,
        title: 'Keys',
        pinned: [{ widget: 'one', x: 0, y: 0, w: 6, h: 3, subMode: 'tabs', subTiles: [{ widget: 'two', x: 0, y: 0, w: 6, h: 3 }, { widget: 'three', x: 6, y: 0, w: 6, h: 3 }] }],
      }),
      'theme.json': JSON.stringify({ version: 1 }),
      'widgets/one/index.html': PLAIN('one'),
      'widgets/one/widget.json': manifest('One'),
      'widgets/two/index.html': PLAIN('two'),
      'widgets/two/widget.json': manifest('Two'),
      'widgets/three/index.html': PLAIN('three'),
      'widgets/three/widget.json': manifest('Three'),
    }),
  });
  await runner.connect();
  await page.goto('/');
  const frame = page.frameLocator('.cell[data-bundled="tabs"] iframe');
  await expect(frame.locator('p')).toHaveText('one');
  const tab = (name: string) => page.getByRole('tab', { name });
  // Into the strip with Tab: of the tabs, only the chosen one is in the page's tab order.
  for (let i = 0; i < 60 && !(await tab('One').evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(tab('One')).toBeFocused();
  // An arrow moves the focus, and chooses nothing.
  await page.keyboard.press('ArrowRight');
  await expect(tab('Two')).toBeFocused();
  await expect(tab('One')).toHaveAttribute('aria-selected', 'true');
  // Enter chooses: the tile is Two's, and the focus stays on its tab.
  await page.keyboard.press('Enter');
  await expect(frame.locator('p')).toHaveText('two');
  await expect(tab('Two')).toHaveAttribute('aria-selected', 'true');
  await expect(tab('Two')).toBeFocused();
  await expect(page.getByRole('tabpanel', { name: 'Two' }).locator('article')).toHaveAttribute('data-widget', 'two');
  // Space as well; Home, End, and the arrows go round.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Space');
  await expect(frame.locator('p')).toHaveText('three');
  await expect(tab('Three')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(tab('One')).toBeFocused();
  await page.keyboard.press('End');
  await expect(tab('Three')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(tab('One')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(tab('Three')).toBeFocused();
  await expect(tab('Three')).toHaveAttribute('aria-selected', 'true');
});

test('a bundle made in arrange mode: opened as a topic, shown as tabs, on a phone, and taken apart again', async ({ world }) => {
  const { page, runner } = await world.user('bundle');
  await runner.connect();
  await page.goto('/');
  await expect(page.locator('.tile[data-widget="version"] iframe')).toBeVisible();

  // Arrange mode: Version goes into Echo.
  await chooseInMore(page, 'Arrange');
  await page.getByRole('combobox', { name: 'Bundle Version into a main tile' }).selectOption('echo');
  await expect(page.locator('.arrange-bar p[aria-live]')).toHaveText('Version bundled into Echo.');
  const bundled = await runner.waitForTrigger('board-edit', (t) => Boolean(t.layout?.pinned.some((e) => e.subTiles)));
  expect(bundled.layout?.pinned.find((e) => e.widget === 'echo')).toEqual({ widget: 'echo', x: 0, y: 0, w: 4, h: 2, subMode: 'drill', subTiles: [{ widget: 'version', x: 0, y: 0, w: 4, h: 2 }] });
  await expect.poll(() => pinnedOf(runner).map((e) => e.widget)).toEqual(['echo', 'weather', 'linker']);
  await page.getByRole('button', { name: 'Done' }).click();

  // On the board: Echo with its topic's strip, Version no tile of its own.
  await expect(cellOf(page, 'version')).toHaveCount(0);
  const open = page.getByRole('button', { name: 'Open topic “Echo” with 1 sub-tile' });
  await expect(open).toBeVisible();

  // The topic opens as a board of its own: the main tile and the sub-tile, each with its own frame;
  // the rest of the board is not loaded meanwhile.
  await open.click();
  await expect(page.locator('.subboard-title')).toHaveText('Echo');
  await expect(page.locator('.subboard-subs .tile[data-widget="version"] iframe')).toBeVisible();
  await expect(page.locator('.subboard-main .tile[data-widget="echo"] iframe')).toBeVisible();
  await expect(page.locator('.tile[data-widget="weather"]')).toHaveCount(0);
  // Shown as tabs from here: the layout goes to the runner.
  const mode = page.getByRole('radiogroup', { name: 'Bundle display mode' });
  await mode.getByText('Tabs', { exact: true }).click();
  await expect(mode.getByRole('radio', { name: 'Tabs' })).toBeChecked();
  await runner.waitForTrigger('board-edit', (t) => Boolean(t.layout?.pinned.some((e) => e.subMode === 'tabs')));
  await page.keyboard.press('Escape');
  await expect(page.locator('.tile[data-widget="weather"] iframe')).toBeVisible();

  // Tabs: one frame in the cell, the chosen tab's.
  const cell = page.locator('.cell[data-bundled="tabs"]');
  await expect(cell.getByRole('tab', { name: 'Echo' })).toHaveAttribute('aria-selected', 'true');
  await cell.getByRole('tab', { name: 'Version' }).click();
  await expect(cell.locator('article')).toHaveAttribute('data-widget', 'version');
  await expect(cell.locator('iframe')).toHaveCount(1);
  expect(await cell.locator('iframe').getAttribute('src')).toContain('/version/');

  // A phone: the tab strip and the topic stay on the screen, nothing scrolls sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(cell.getByRole('tab', { name: 'Version' })).toBeVisible();
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await cell.getByRole('button', { name: 'Open topic “Echo”', exact: true }).click();
  await expect(page.locator('.subboard-title')).toHaveText('Echo');
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.locator('.subboard-back').click();
  await expect(cell.getByRole('tab', { name: 'Version' })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });

  // Taking the main tile off the board leaves its sub-tile on the board, as a tile of its own, and says so.
  await chooseInMore(page, 'Arrange');
  await page.locator('.arrange-layer[data-widget="echo"]').getByRole('button', { name: 'Take Echo off the board' }).click();
  await expect(page.locator('.arrange-bar p[aria-live]')).toHaveText('Echo is off the board. Its sub-tile is on the board now, as a tile of its own.');
  const apart = await runner.waitForTrigger('board-edit', (t) => Boolean(t.layout && !t.layout.pinned.some((e) => e.widget === 'echo')));
  expect(apart.layout?.pinned.map((e) => e.widget)).toEqual(['weather', 'linker', 'version']);
  expect(apart.layout?.pinned.every((e) => !e.subTiles)).toBe(true);
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(cellOf(page, 'version').locator('iframe')).toBeVisible();
});

test("arranging the page that follows a board with a main tile: tiles of their own, the sub-tile after its main tile, and the edit goes through", async ({ world, server }) => {
  const { page, runner } = await world.user('pagebundle', {
    files: () => {
      const files = boardFiles(1);
      const board = JSON.parse(files['board.json']!) as { title: string; pinned: Tile[] };
      // Echo holds Version; Weather and Linker stay where they are.
      board.pinned = [{ widget: 'echo', x: 0, y: 0, w: 4, h: 2, groupTitle: 'Topic', subMode: 'drill', subTiles: [{ widget: 'version', x: 0, y: 0, w: 4, h: 2 }] }, ...board.pinned.filter((e) => e.widget === 'weather' || e.widget === 'linker')];
      return { ...files, 'board.json': JSON.stringify(board) };
    },
  });
  await runner.connect();
  const put = async (path: string, data: unknown) => {
    const res = await page.request.fetch(`${server.url}${path}`, { method: 'PUT', headers: { origin: server.url, 'content-type': 'application/json' }, data: JSON.stringify(data) });
    expect(res.status()).toBe(200);
  };
  await put('/api/me/page', { enabled: true });
  for (const widget of ['echo', 'version']) await put(`/api/shares/${widget}`, { lists: [], instance: false, page: true });
  await page.goto('/?arrange=page');
  await expect(page.getByRole('region', { name: 'Arranging the page' })).toBeVisible();
  // The page's tiles: Echo, then Version right after it, each a tile of its own.
  await expect(page.locator('.arrange-layer')).toHaveCount(2);
  const version = page.locator('.arrange-layer[data-widget="version"]');
  await version.focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('button', { name: 'Done' }).click();
  const edit = await runner.waitForTrigger('board-edit', (t) => t.page !== undefined);
  expect(edit.page?.pinned).toEqual([
    { widget: 'echo', x: 0, y: 0, w: 4, h: 2 },
    { widget: 'version', x: 1, y: 2, w: 4, h: 2 },
  ]);
  await expect.poll(() => runner.head?.message).toBe('Rearrange the page');
  await expect(page.locator('.edit-notice')).toHaveCount(0);
});

test("close gaps in an open topic moves its sub-tiles up and keeps the topic's title and way of showing", async ({ world }) => {
  const { page, runner } = await world.user('gaptopic', {
    files: () => {
      const files = boardFiles(1);
      const board = JSON.parse(files['board.json']!) as { title: string; pinned: Tile[] };
      // Version, below a gap in the topic; Weather at its top.
      board.pinned = [
        { widget: 'echo', x: 0, y: 0, w: 4, h: 2, groupTitle: 'Topic', subMode: 'drill', subTiles: [{ widget: 'version', x: 0, y: 3, w: 4, h: 2 }, { widget: 'weather', x: 4, y: 0, w: 4, h: 2 }] },
        ...board.pinned.filter((e) => e.widget === 'linker'),
      ];
      return { ...files, 'board.json': JSON.stringify(board) };
    },
  });
  await runner.connect();
  await page.goto('/');
  await page.getByRole('button', { name: 'Open topic “Topic” with 2 sub-tiles' }).click();
  await expect(page.locator('.subboard-title')).toHaveText('Topic');
  await chooseInMore(page, 'Arrange');
  const close = page.locator('.arrange-head').getByRole('button', { name: 'Close gaps', exact: true });
  await close.click();
  await expect(page.locator('.arrange-bar p[aria-live]')).toHaveText('1 tile moved up.');
  await expect(close).toBeDisabled();
  const edit = await runner.waitForTrigger('board-edit', (t) => Boolean(t.layout?.pinned.some((e) => e.subTiles?.some((s) => s.widget === 'version' && s.y === 0))));
  expect(edit.layout?.pinned.find((e) => e.widget === 'echo')).toEqual({
    widget: 'echo',
    x: 0,
    y: 0,
    w: 4,
    h: 2,
    groupTitle: 'Topic',
    subMode: 'drill',
    subTiles: [
      { widget: 'version', x: 0, y: 0, w: 4, h: 2 },
      { widget: 'weather', x: 4, y: 0, w: 4, h: 2 },
    ],
  });
  expect(edit.layout?.pinned.find((e) => e.widget === 'linker')).toEqual({ widget: 'linker', x: 0, y: 2, w: 6, h: 2 });
});
