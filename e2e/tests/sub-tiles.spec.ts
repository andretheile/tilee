// Main tiles and sub-tiles, and "Collapse all", in the browser against the
// server-mode hub: a bundle made in arrange mode, opened as a topic, shown as tabs, collapsed and
// taken apart again, on a wide screen and a phone; a frame that belongs to one tile; the board's order
// when collapsed; each tile folded and opened by itself, all at once, kept per browser and account.

import type { Page } from '@playwright/test';
import type { FakeRunner } from '../support/fake-runner.ts';
import { boardFiles, expect, test } from '../support/server.ts';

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

/** How far the page reaches past the right edge of the screen. */
const sideways = (page: Page) =>
  page.evaluate((width) => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth, window.innerWidth) - width, page.viewportSize()!.width);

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

test("collapse all: no frame stays loaded, the tiles keep the board's order, and the setting is this browser's", async ({ world }) => {
  const { page, runner } = await world.user('fold', {
    files: () => ({
      'board.json': JSON.stringify({
        version: 1,
        title: 'Fold',
        pinned: [
          { widget: 'zeta', x: 0, y: 0, w: 4, h: 2 },
          { widget: 'mid', x: 4, y: 0, w: 4, h: 2 },
          { widget: 'alpha', x: 8, y: 0, w: 4, h: 2 },
          { widget: 'beta', x: 0, y: 2, w: 4, h: 2 },
        ],
      }),
      'theme.json': JSON.stringify({ version: 1 }),
      'widgets/zeta/index.html': PLAIN('zeta'),
      'widgets/zeta/widget.json': manifest('Zeta'),
      'widgets/mid/index.html': PLAIN('mid'),
      'widgets/mid/widget.json': manifest('Mid'),
      'widgets/alpha/index.html': PLAIN('alpha'),
      'widgets/alpha/widget.json': manifest('Alpha'),
      'widgets/beta/index.html': PLAIN('beta'),
      'widgets/beta/widget.json': manifest('Beta'),
    }),
  });
  await runner.connect();
  await page.goto('/');
  await expect(page.locator('.grid iframe')).toHaveCount(4);
  await page.getByRole('button', { name: 'Collapse all' }).click();
  await expect(page.locator('.grid iframe')).toHaveCount(0);
  const box = async (w: string) => (await cellOf(page, w).boundingBox())!;
  const [zeta, mid, alpha, beta] = [await box('zeta'), await box('mid'), await box('alpha'), await box('beta')];
  // On the board: Zeta, Mid, Alpha in the first row, Beta below.
  expect(zeta.x).toBeLessThan(mid.x);
  expect(mid.x).toBeLessThan(alpha.x);
  expect(beta.y).toBeGreaterThan(zeta.y);

  // One tile opened: its frame alone.
  await page.getByRole('button', { name: 'Expand Mid' }).click();
  await expect(page.locator('.grid iframe')).toHaveCount(1);
  await expect(cellOf(page, 'mid').locator('iframe')).toHaveCount(1);

  // Kept in this browser, tile by tile: after a reload Mid is open and the others folded.
  await page.reload();
  await expect(page.locator('.grid iframe')).toHaveCount(1);
  await expect(cellOf(page, 'mid').locator('iframe')).toHaveCount(1);
  await page.getByRole('button', { name: 'Collapse all' }).click();
  await expect(page.locator('.grid iframe')).toHaveCount(0);
  await page.getByRole('button', { name: 'Expand all' }).click();
  await expect(page.locator('.grid iframe')).toHaveCount(4);
});

/** Six tiles of one size, three to a row: "Tile 1" to "Tile 6". */
function sixTiles(): Record<string, string> {
  const files: Record<string, string> = {};
  const pinned = [];
  for (let i = 1; i <= 6; i++) {
    pinned.push({ widget: `t${i}`, x: ((i - 1) % 3) * 4, y: Math.floor((i - 1) / 3) * 3, w: 4, h: 3 });
    files[`widgets/t${i}/index.html`] = PLAIN(`tile ${i}`);
    files[`widgets/t${i}/widget.json`] = JSON.stringify({ version: 1, title: `Tile ${i}`, size: { w: 4, h: 3 } });
  }
  files['board.json'] = JSON.stringify({ version: 1, title: 'Six', pinned });
  files['theme.json'] = JSON.stringify({ version: 1 });
  return files;
}

const tileOf = (page: Page, n: number) => page.locator(`.grid article.tile[data-widget="t${n}"]`);
/** What this browser keeps of which tiles are folded: the entries under `tilee.collapsed:`. */
const keptOf = (page: Page) =>
  page.evaluate(() => Object.entries(window.localStorage).filter(([key]) => key.startsWith('tilee.collapsed:')).map(([key, value]) => ({ key, list: JSON.parse(value) as string[] })));

test('each tile folds and opens by itself, whatever the others are; Collapse all and Expand all set every tile; kept per browser and account, dropped for tiles that are gone, never sent to the hub', async ({ world }) => {
  const { page, runner, handle } = await world.user('fold-one', { files: () => sixTiles(), viewport: { width: 1280, height: 900 } });
  await runner.connect();
  await page.goto('/');
  const frames = page.locator('.grid iframe');
  await expect(frames).toHaveCount(6);

  // One folded while the others stay open: a real button, which says the tile and whether it is open.
  const fold2 = page.getByRole('button', { name: 'Collapse Tile 2', exact: true });
  await expect(fold2).toHaveAttribute('aria-expanded', 'true');
  await fold2.click();
  await expect(page.getByRole('button', { name: 'Expand Tile 2', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(tileOf(page, 2).locator('iframe')).toHaveCount(0);
  await expect(frames).toHaveCount(5);
  expect((await tileOf(page, 2).boundingBox())!.height).toBeLessThan(60);
  expect((await tileOf(page, 1).boundingBox())!.height).toBeGreaterThan(150);
  await expect(page.getByRole('button', { name: 'Collapse all' })).toHaveAttribute('aria-pressed', 'false');

  // Collapse all, then one opened while the others stay folded: it has its own height, its frame fills
  // it (on dev it stayed a bar with an empty space below), and a row of bars is a bar high.
  await page.getByRole('button', { name: 'Collapse all' }).click();
  await expect(frames).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Expand all' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Expand Tile 4', exact: true }).click();
  await expect(frames).toHaveCount(1);
  expect((await tileOf(page, 4).locator('iframe').boundingBox())!.height).toBeGreaterThan(150);
  expect((await tileOf(page, 4).boundingBox())!.y - (await tileOf(page, 1).boundingBox())!.y).toBeLessThan(80);

  // Kept across a reload, tile by tile, in this browser for this account; what it keeps names nobody:
  // a hash of the account for its key, hashes of the account with each tile's name for the list.
  await page.reload();
  await expect(frames).toHaveCount(1);
  await expect(tileOf(page, 4).locator('iframe')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Collapse all' })).toBeVisible();
  const kept = await keptOf(page);
  expect(kept).toHaveLength(1);
  expect(kept[0]!.list).toHaveLength(5);
  expect(kept[0]!.list.every((mark) => /^[0-9a-f]{14}$/.test(mark))).toBe(true);
  const stored = await page.evaluate(() => JSON.stringify(Object.entries(window.localStorage)));
  expect(stored).not.toContain(handle);

  // A tile that is gone from the board is dropped from what is kept.
  const files = sixTiles();
  const board = JSON.parse(files['board.json']!) as { pinned: { widget: string }[] };
  files['board.json'] = JSON.stringify({ ...board, pinned: board.pinned.filter((e) => e.widget !== 't6') });
  await runner.commit('Take Tile 6 off the board', files);
  await expect(page.locator('.grid article.tile')).toHaveCount(5);
  await expect.poll(async () => (await keptOf(page))[0]?.list.length).toBe(4);

  // Collapse all, then Expand all.
  await page.getByRole('button', { name: 'Collapse all' }).click();
  await expect(frames).toHaveCount(0);
  await page.getByRole('button', { name: 'Expand all' }).click();
  await expect(frames).toHaveCount(5);
  expect(await keptOf(page)).toEqual([]);

  // Arrange mode shows every tile unfolded, without the control; after it the fold is as it was.
  await page.getByRole('button', { name: 'Collapse Tile 3', exact: true }).click();
  await expect(frames).toHaveCount(4);
  await page.getByRole('button', { name: 'Arrange' }).click();
  await expect(frames).toHaveCount(5);
  await expect(page.locator('.tile-collapse-toggle')).toHaveCount(0);
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(frames).toHaveCount(4);

  // Never sent to the hub, never in board.json.
  expect(runner.received.filter((trigger) => trigger.type === 'board-edit')).toEqual([]);
  expect(runner.draft['board.json']).not.toContain('collapsed');
});

test('on a phone, in German: each tile folds by its own 44-pixel control, an opened one is as wide as the column, and no control is under the dock', async ({ world }) => {
  const { page, runner } = await world.user('fold-phone', { files: () => sixTiles(), viewport: { width: 390, height: 844 }, touch: true });
  await runner.connect();
  await page.goto('/');
  const origin = new URL(page.url()).origin;
  // The first page saves the browser's language for the account; German after that.
  await expect.poll(async () => ((await (await page.request.get(`${origin}/api/me`)).json()) as { language: string | null }).language).not.toBeNull();
  expect((await page.request.fetch(`${origin}/api/me`, { method: 'PUT', headers: { origin }, data: { language: 'de' } })).status()).toBe(200);
  await page.reload();
  const frames = page.locator('.grid iframe');
  await expect(frames).toHaveCount(6);
  const control = page.getByRole('button', { name: 'Tile 2 einklappen', exact: true });
  const box = (await control.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
  await control.tap();
  await expect(page.getByRole('button', { name: 'Tile 2 aufklappen', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(frames).toHaveCount(5);

  // All folded, one opened: in the column's full width, its frame filling its height.
  // On a phone "Collapse all" is in the bar's "More".
  await page.getByRole('button', { name: 'Mehr', exact: true }).tap();
  await page.getByRole('menuitem', { name: 'Alle einklappen' }).tap();
  await expect(frames).toHaveCount(0);
  await page.getByRole('button', { name: 'Tile 3 aufklappen', exact: true }).tap();
  await expect(frames).toHaveCount(1);
  const grid = (await page.locator('.grid').boundingBox())!;
  const three = (await tileOf(page, 3).boundingBox())!;
  expect(three.width).toBeGreaterThan(grid.width - 2);
  expect((await tileOf(page, 3).locator('iframe').boundingBox())!.height).toBeGreaterThan(150);
  for (const n of [1, 2, 4, 5, 6]) expect((await tileOf(page, n).boundingBox())!.width).toBeGreaterThan(grid.width - 2);

  // Scrolled to the end, every control is free: neither the dock nor anything else lies on it.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  for (const n of [1, 2, 3, 4, 5, 6]) {
    const button = tileOf(page, n).locator('.tile-collapse-toggle');
    await button.scrollIntoViewIfNeeded();
    const free = await button.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return at !== null && el.contains(at);
    });
    expect(free, `Tile ${n}`).toBe(true);
  }
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const last = (await tileOf(page, 6).locator('.tile-collapse-toggle').boundingBox())!;
  const dock = (await page.locator('.board-dock').boundingBox())!;
  expect(last.y + last.height).toBeLessThanOrEqual(dock.y);
});

test('a bundle made in arrange mode: opened as a topic, shown as tabs, collapsed, on a phone, and taken apart again', async ({ world }) => {
  const { page, runner } = await world.user('bundle');
  await runner.connect();
  await page.goto('/');
  await expect(page.locator('.tile[data-widget="version"] iframe')).toBeVisible();

  // Arrange mode: Version goes into Echo.
  await page.getByRole('button', { name: 'Arrange' }).click();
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

  // Collapsed: no frame anywhere; the main tile's title bar says how many tiles it holds.
  await page.getByRole('button', { name: 'Collapse all' }).click();
  await expect(page.locator('main iframe')).toHaveCount(0);
  await expect(cell.locator('.tile-bundle-badge')).toHaveText('+1');
  await page.getByRole('button', { name: 'Expand all' }).click();
  // The main tile by itself: its control says its topic, though the bar shows the chosen tab, and it
  // folds with its tabs while the other tiles stay open.
  await cell.getByRole('button', { name: 'Collapse Echo', exact: true }).click();
  await expect(cell.locator('iframe')).toHaveCount(0);
  await expect(cell.getByRole('tab')).toHaveCount(0);
  await expect(cell.locator('.tile-bundle-badge')).toHaveText('+1');
  await expect(page.locator('.tile[data-widget="weather"] iframe')).toBeVisible();
  await cell.getByRole('button', { name: 'Expand Echo', exact: true }).click();
  await expect(cell.getByRole('tab', { name: 'Version' })).toHaveAttribute('aria-selected', 'true');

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
  await page.getByRole('button', { name: 'Arrange' }).click();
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
  await page.getByRole('button', { name: 'Arrange' }).click();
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
