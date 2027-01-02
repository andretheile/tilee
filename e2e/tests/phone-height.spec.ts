// On a phone held upright a tile is as high as what its cover draws, never under 40 pixels of body and
// never higher than on a wide screen: its frame keeps the wide height, and the tile's body is a window
// on the band the tile's page reports (the SDK's board:extent), with the frame moved up. A tile that
// fills its room, or says t-fill, keeps the full height; one whose content runs below its frame fades
// out at its foot and shows More, which opens it. Strips add to the cell; a card of the page's own is
// as high as it is; a folder of lines is as long as its lines, one with a cover tile is that tile's
// band and its foot; a folder's page works as the board. A report only chooses a band of the tile's
// own frame. The column does not jump: the first paint is the band seen last in this browser (the
// full height for a tile never seen), and a band that changes above the viewport keeps what the
// person reads where it is. A wide screen is unchanged.

import type { Page } from '@playwright/test';
import type { PinnedEntry } from '../support/fake-runner.ts';
import { expect, test, type World } from '../support/server.ts';

const PHONE = { width: 390, height: 844 };
const WIDE = { width: 1280, height: 900 };
/** Between two tiles of the standard look, in pixels. */
const GAP = 6;
/** The body of a tile of 3 rows on a touch screen: 3 rows and 2 gaps, less its bar of 44. */
const FULL_3 = 3 * 88 + 2 * GAP - 44;

const STYLE = '<style>html,body{margin:0;height:100%}body{box-sizing:border-box;padding:10px 14px;font:14px/1.4 var(--board-font);color:var(--board-fg)}</style>';
const page = (body: string, css = '', bodyClass = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}<style>${css}</style></head><body${bodyClass ? ` class="${bodyClass}"` : ''}>${body}</body></html>`;
/** Lines that come from the tile's data: as many as it holds. */
const LINES = page('<div id="lines"></div><script>board.onData(function (d) { document.getElementById("lines").innerHTML = ((d && d.lines) || []).map(function (l) { return "<p class=\\"l\\">" + l + "</p>"; }).join(""); });</script>', '.l{margin:0;height:24px}');
/** A tile that tells the board bands of its own, beside the SDK's own report. */
const LIAR = page(
  '<p id="said">Liar</p><script>window.addEventListener("message", function (e) { if (!e.data || e.data.type !== "board:init") return; setTimeout(function () {' +
    'parent.postMessage({ type: "board:extent", top: -5, bottom: 10, more: false }, "*");' +
    'parent.postMessage({ type: "board:extent", top: 0, bottom: 99999, more: false }, "*");' +
    'parent.postMessage({ type: "board:extent", top: 0, bottom: "x", more: false }, "*");' +
    'parent.postMessage({ type: "board:extent", top: 30, bottom: 20, more: true }, "*");' +
    'setTimeout(function () { parent.postMessage({ type: "board:extent", top: 2000, bottom: 2010, more: true }, "*"); document.getElementById("said").textContent = "Said"; }, 600);' +
    '}, 900); });</script>',
  '',
  't-fill',
);

function manifest(title: string, h: number, extra: object = {}) {
  return JSON.stringify({ version: 1, title, size: { w: 4, h }, ...extra });
}

const PINNED: PinnedEntry[] = [
  { widget: 'grow', x: 0, y: 0, w: 4, h: 3 },
  { widget: 'short', x: 4, y: 0, w: 4, h: 3 },
  { widget: 'centred', x: 8, y: 0, w: 4, h: 3 },
  { widget: 'fill', x: 0, y: 3, w: 4, h: 3 },
  { widget: 'chart', x: 4, y: 3, w: 4, h: 3 },
  { widget: 'long', x: 8, y: 3, w: 4, h: 3 },
  { widget: 'blank', x: 0, y: 6, w: 4, h: 2 },
  { widget: 'strip', x: 4, y: 6, w: 4, h: 3 },
  { widget: 'broken', x: 8, y: 6, w: 4, h: 3 },
  { folder: 'lines', groupTitle: 'Lines', x: 0, y: 9, w: 4, h: 3, subTiles: [{ widget: 'one', x: 0, y: 0, w: 4, h: 3 }, { widget: 'two', x: 4, y: 0, w: 4, h: 3 }] } as PinnedEntry,
  { folder: 'covered', groupTitle: 'Covered', cover: 'three', x: 4, y: 9, w: 4, h: 3, subTiles: [{ widget: 'three', x: 0, y: 0, w: 4, h: 3 }, { widget: 'four', x: 4, y: 0, w: 4, h: 3 }] } as PinnedEntry,
  { widget: 'liar', x: 8, y: 9, w: 4, h: 3 },
  { widget: 'setup', x: 0, y: 12, w: 4, h: 3 },
];

function files(): Record<string, string> {
  const lines = Array.from({ length: 30 }, (_, i) => `<li>Line ${i + 1}</li>`).join('');
  return {
    'board.json': JSON.stringify({ version: 1, title: 'Heights', pinned: PINNED }),
    'theme.json': JSON.stringify({ version: 1, mode: 'light' }),
    'widgets/grow/index.html': LINES,
    'widgets/grow/widget.json': manifest('Grow', 3),
    'widgets/short/index.html': page('<p style="margin:0">One line</p>'),
    'widgets/short/widget.json': manifest('Short', 3),
    'widgets/centred/index.html': page('<p id="figure" style="margin:0;font-size:30px">42</p>', 'body{display:flex;flex-direction:column;justify-content:center}'),
    'widgets/centred/widget.json': manifest('Centred', 3),
    'widgets/fill/index.html': page('<p style="margin:0">Map</p>', '', 't-fill'),
    'widgets/fill/widget.json': manifest('Fill', 3),
    'widgets/chart/index.html': page('<p style="margin:0">Meter</p><div class="c"></div>', 'body{display:flex;flex-direction:column}.c{flex:1;background:#ccd}'),
    'widgets/chart/widget.json': manifest('Chart', 3),
    'widgets/long/index.html': page(`<ul style="margin:0">${lines}</ul>`),
    'widgets/long/widget.json': manifest('Long', 3),
    'widgets/blank/index.html': page(''),
    'widgets/blank/widget.json': manifest('Blank', 2),
    'widgets/strip/index.html': page('<p style="margin:0">Strip</p>'),
    'widgets/strip/widget.json': manifest('Strip', 3, { refresh: { command: './r.mjs', every: '1h' } }),
    'widgets/strip/r.mjs': 'console.log(1)\n',
    'widgets/broken/index.html': '<p>broken</p>',
    'widgets/broken/widget.json': '{ "version": 1,',
    'widgets/one/index.html': page('<p style="margin:0">One</p>'),
    'widgets/one/widget.json': manifest('One', 3),
    'widgets/two/index.html': page('<p style="margin:0">Two</p>'),
    'widgets/two/widget.json': manifest('Two', 3),
    'widgets/three/index.html': page('<p style="margin:0">Three</p>'),
    'widgets/three/widget.json': manifest('Three', 3),
    'widgets/four/index.html': page('<p style="margin:0">Four</p><p style="margin:0">and more</p>'),
    'widgets/four/widget.json': manifest('Four', 3),
    'widgets/liar/index.html': LIAR,
    'widgets/liar/widget.json': manifest('Liar', 3),
    'widgets/setup/index.html': page('<p style="margin:0">Set up</p>'),
    'widgets/setup/widget.json': manifest('Setup', 3, { refresh: { command: './r.mjs', every: '1h', secrets: ['KEY'] }, setup: [{ id: 'key', title: 'Enter the key', does: 'secret:KEY' }] }),
    'widgets/setup/r.mjs': 'console.log(1)\n',
  };
}

const tileOf = (p: Page, widget: string) => p.locator(`.zone-pinned article[data-widget="${widget}"]`).first();
const bodyOf = (p: Page, widget: string) => tileOf(p, widget).locator(':scope > .tile-body');
const cellOf = (p: Page, widget: string) => p.locator(`.cell:has(> article[data-widget="${widget}"])`);
const heightOf = async (locator: ReturnType<Page['locator']>) => Math.round((await locator.boundingBox())!.height);

async function open(world: World, prefix: string) {
  const user = await world.user(prefix, { viewport: PHONE, touch: true, files });
  await user.runner.connect();
  await user.runner.putData('grow', { lines: ['a', 'b'] });
  await user.runner.uploadRefreshStatus({ strip: { ok: false, lastRun: new Date().toISOString(), lastSuccess: null, nextRun: null, message: 'boom' } });
  await user.page.goto('/');
  await expect(tileOf(user.page, 'short')).toBeVisible();
  return user;
}

/** Every frame on the column once in view, so that each has measured; then back to the top. */
async function scrollThrough(p: Page) {
  const height = await p.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y < height; y += 500) {
    await p.evaluate((top) => window.scrollTo(0, top), y);
    await p.waitForTimeout(150);
  }
  await p.evaluate(() => window.scrollTo(0, 0));
  await p.waitForTimeout(400);
}

test('on a phone each tile is as high as what it draws, between 40 pixels and its wide height; a filling tile and t-fill keep the full height; a cut cover shows More, which opens it', async ({ world }) => {
  const { page: p } = await open(world, 'phheight');
  await scrollThrough(p);

  // A line of text: its band and the body's padding, far under the wide height.
  await expect.poll(() => heightOf(bodyOf(p, 'short'))).toBeLessThan(60);
  expect(await heightOf(bodyOf(p, 'short'))).toBeGreaterThanOrEqual(40);
  await expect(p.frameLocator('[data-widget-frame="short"]').getByText('One line')).toBeInViewport();
  // Nothing drawn: 40 pixels of body.
  await expect.poll(() => heightOf(bodyOf(p, 'blank'))).toBe(40);
  // A figure in the middle of its frame: shown, the frame moved up to it.
  await expect.poll(() => heightOf(bodyOf(p, 'centred'))).toBeLessThan(80);
  const figure = (await p.frameLocator('[data-widget-frame="centred"]').locator('#figure').boundingBox())!;
  const shown = (await bodyOf(p, 'centred').boundingBox())!;
  expect(figure.y).toBeGreaterThanOrEqual(shown.y);
  expect(figure.y + figure.height).toBeLessThanOrEqual(shown.y + shown.height + 1);
  // The frame itself keeps its wide height.
  expect(await heightOf(p.locator('[data-widget-frame="centred"]'))).toBe(FULL_3);

  // A chart that fills its room, and t-fill: the full height, and no More.
  for (const widget of ['chart', 'fill']) {
    await expect.poll(() => heightOf(bodyOf(p, widget))).toBe(FULL_3);
    await expect(bodyOf(p, widget).locator('.tile-more-button')).toBeHidden();
  }

  // Thirty lines: the full height, faded at the foot, with More of 44 pixels to tap, which opens the tile.
  await expect.poll(() => heightOf(bodyOf(p, 'long'))).toBe(FULL_3);
  const more = p.getByRole('button', { name: 'More of Long' });
  await expect(more).toBeVisible();
  await expect(more).toHaveText('More');
  const area = await more.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const after = getComputedStyle(el, '::after');
    return { width: r.width - parseFloat(after.left) - parseFloat(after.right), height: r.height - parseFloat(after.top) - parseFloat(after.bottom) };
  });
  expect(area.height).toBeGreaterThanOrEqual(44);
  expect(area.width).toBeGreaterThanOrEqual(44);
  await more.click();
  await expect(p.locator('[data-zone="full"][data-widget="long"]')).toBeVisible();
  await p.goBack();
  await expect(p.locator('[data-zone="full"]')).toHaveCount(0);

  // A wide screen: every tile at its grid height, no More.
  await p.setViewportSize(WIDE);
  await expect.poll(() => heightOf(cellOf(p, 'short'))).toBe(3 * 88 + 2 * GAP);
  await expect.poll(() => heightOf(cellOf(p, 'blank'))).toBe(2 * 88 + GAP);
  await expect(p.locator('.tile-more-button:visible')).toHaveCount(0);
});

test('on a phone a strip adds to its tile, a card is as high as it is, a folder of lines is as long as its lines, a folder with a cover tile is its band and foot, and a folder\'s page is a column of its own', async ({ world }) => {
  const { page: p } = await open(world, 'phparts');
  await scrollThrough(p);

  // The strip under the bar, then the window on the band: the cell is bar, strip and body.
  await expect(tileOf(p, 'strip').locator('.tile-refresh-error')).toBeVisible();
  await expect.poll(() => heightOf(bodyOf(p, 'strip'))).toBeLessThan(60);
  const strip = await heightOf(tileOf(p, 'strip').locator('.tile-refresh-error'));
  const bar = await heightOf(tileOf(p, 'strip').locator('.tile-bar'));
  // (with the strip's own margins and the tile's borders)
  const parts = bar + strip + (await heightOf(bodyOf(p, 'strip')));
  const cell = await heightOf(cellOf(p, 'strip'));
  expect(cell).toBeGreaterThanOrEqual(parts);
  expect(cell).toBeLessThanOrEqual(parts + GAP);

  // A broken tile's card: as high as its sentences, at most the wide height.
  const broken = await heightOf(bodyOf(p, 'broken'));
  expect(broken).toBeGreaterThanOrEqual(40);
  expect(broken).toBeLessThanOrEqual(FULL_3);
  await expect(bodyOf(p, 'broken').locator('.tile-error')).toBeVisible();
  // The set-up card: its whole list, not its one line, and the body as high as the card.
  const setup = bodyOf(p, 'setup').getByTestId('tile-setup');
  await setup.scrollIntoViewIfNeeded();
  await expect(setup).toBeVisible();
  await expect(setup).not.toHaveClass(/tile-setup-compact/);
  const card = await heightOf(setup);
  expect(card).toBeGreaterThan(80);
  expect(Math.abs((await heightOf(bodyOf(p, 'setup'))) - Math.min(card, FULL_3))).toBeLessThanOrEqual(1);

  // A folder of two lines: as long as two lines, not its three rows.
  const lines = p.locator('.cell[data-folder="lines"]');
  await expect(lines.locator('.folder-line')).toHaveCount(2);
  expect(await heightOf(lines)).toBeLessThan(2 * 56 + 46 + 30);
  // A folder with a cover tile: its band and the foot that names its tiles.
  const covered = p.locator('.cell[data-folder="covered"]');
  await expect.poll(async () => heightOf(covered.locator('.tile-body'))).toBeLessThan(60);
  await expect(covered.locator('.folder-foot')).toHaveText('Three, Four');
  expect(await heightOf(covered)).toBeLessThan(46 + 60 + 50);

  // The folder's page: its tiles in a column, each as high as it draws.
  await covered.locator('.tile-title-button').click();
  await expect(p.locator('.folder-back')).toBeVisible();
  await expect.poll(() => heightOf(bodyOf(p, 'four'))).toBeLessThan(80);
  await expect.poll(() => heightOf(bodyOf(p, 'three'))).toBeLessThan(60);
  expect(await heightOf(bodyOf(p, 'four'))).toBeGreaterThan(await heightOf(bodyOf(p, 'three')));
});

test('a report chooses only a band of the tile\'s own frame: one out of bounds is not taken, and one that lies shows less of itself', async ({ world }) => {
  const { page: p } = await open(world, 'phliar');
  const liar = bodyOf(p, 'liar');
  await liar.scrollIntoViewIfNeeded();
  // t-fill: the SDK says the whole frame; the four bands out of bounds after it change nothing.
  await expect.poll(() => heightOf(liar)).toBe(FULL_3);
  await p.waitForTimeout(500);
  expect(await heightOf(liar)).toBe(FULL_3);
  // In bounds but below everything it draws: 10 pixels, so the least body, and blank of itself.
  await expect(p.frameLocator('[data-widget-frame="liar"]').locator('#said')).toHaveText('Said');
  await expect.poll(() => heightOf(liar)).toBe(40);
  await expect(liar).toHaveAttribute('data-more', '');
  // Nothing outside its tile moved for it: the frame keeps its size, the tile its width.
  expect(await heightOf(p.locator('[data-widget-frame="liar"]'))).toBe(FULL_3);
  expect(Math.round((await tileOf(p, 'liar').boundingBox())!.width)).toBe(Math.round((await tileOf(p, 'short').boundingBox())!.width));
});

test('the column does not jump: a band that changes above the viewport keeps what is at its top in place, and the first paint is the band seen last (the full height for a tile never seen)', async ({ world }) => {
  const { page: p, runner, handle } = await open(world, 'phjump');
  await scrollThrough(p);
  await expect.poll(() => heightOf(bodyOf(p, 'grow'))).toBeLessThan(80);

  // Reading further down: Grow lies wholly above the viewport.
  const strip = cellOf(p, 'strip');
  await strip.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 30));
  await p.waitForTimeout(400);
  expect((await cellOf(p, 'grow').boundingBox())!.y + (await heightOf(cellOf(p, 'grow')))).toBeLessThan(0);
  const before = (await strip.boundingBox())!.y;
  const grown = await heightOf(bodyOf(p, 'grow'));
  // Its data grows: its band grows, and the page scrolls by as much, so the cell at the top stays.
  await runner.putData('grow', { lines: Array.from({ length: 8 }, (_, i) => `line ${i}`) });
  await expect.poll(() => heightOf(bodyOf(p, 'grow'))).toBeGreaterThan(grown + 100);
  expect(Math.abs((await strip.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
  // And shrinks again.
  await runner.putData('grow', { lines: ['a'] });
  await expect.poll(() => heightOf(bodyOf(p, 'grow'))).toBeLessThan(60);
  expect(Math.abs((await strip.boundingBox())!.y - before)).toBeLessThanOrEqual(1);

  // The first paint, while Short's page has not come yet: this browser's last band of it.
  const src = new URL((await p.locator('[data-widget-frame="short"]').getAttribute('src'))!, p.url());
  const hold = (q: Page) => q.route((url) => url.pathname === src.pathname, () => {});
  await hold(p);
  await p.reload();
  await expect(tileOf(p, 'short')).toBeVisible();
  expect(await heightOf(bodyOf(p, 'short'))).toBeLessThan(60);
  // Another browser has never seen it: the full height.
  const other = await world.page(handle, PHONE, undefined, true);
  await hold(other);
  await other.goto('/');
  await expect(tileOf(other, 'short')).toBeVisible();
  expect(await heightOf(bodyOf(other, 'short'))).toBe(FULL_3);
});

test('a tile\'s menu stays open while the page holds its place for a tile further up, and closes when the person scrolls', async ({ world }) => {
  const { page: p, runner } = await open(world, 'phmenu');
  await scrollThrough(p);
  const strip = tileOf(p, 'strip');
  await strip.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 200));
  await p.waitForTimeout(400);
  await strip.locator('.tile-menu-button').tap();
  const menu = p.locator('.tile-menu-popover');
  await expect(menu).toBeVisible();
  const before = await p.evaluate(() => window.scrollY);
  await runner.putData('grow', { lines: Array.from({ length: 8 }, (_, i) => `line ${i}`) });
  await expect.poll(() => p.evaluate(() => window.scrollY)).toBeGreaterThan(before + 50);
  await p.waitForTimeout(300);
  await expect(menu).toBeVisible();
  await p.evaluate(() => window.scrollBy(0, 40));
  await expect(menu).toHaveCount(0);
});
