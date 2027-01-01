// A tile collapsed to its bar, on a wide screen and on a phone held upright: the arrow in its bar
// collapses and expands it, and the person's choice is kept with the board (`collapsed` on its entry of
// board.json), so it survives a reload and shows in another browser of the same account. A tile whose
// page says it has nothing to show (is-empty on its body) is collapsed by itself, costs no write, and
// opens by itself when data comes; the person's "open" stays while it is empty. On the wide grid every
// entry's top is where the entries above it end: a bar is followed one gap below by what stood under
// it, also beside an open tile, and a tile under a bar and an open tile stays below the open one; it
// comes back on expand, and the places in board.json never change; while arranging every tile shows
// its full size in full rows. In a folder's page too; never a folder on the board. In German too. The
// bar of a tile collapsed by itself says "Nothing yet" after its title; one the person collapsed while
// it has something shows only its title and arrow.

import path from 'node:path';
import type { Page } from '@playwright/test';
import type { FakeRunner, PinnedEntry } from '../support/fake-runner.ts';
import { expect, test, type World } from '../support/server.ts';
import { chooseInMenu } from '../support/menu.ts';
import { api, sideways } from '../support/page.ts';

const SHOTS = process.env.SHOTS_DIR;
const WIDE = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };

const STYLE = '<style>html,body{margin:0}body{padding:10px 14px;font:14px/1.4 var(--board-font);color:var(--board-fg)}</style>';
/** A list that says it is empty where it draws its empty state, as the starters do. */
const NOTES_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body><ul id="list"></ul><p id="none">Nothing yet</p>
<script>
  board.onData(function (data) {
    var items = (data && data.items) || [];
    document.getElementById('list').textContent = items.join(', ');
    document.getElementById('none').hidden = items.length > 0;
    document.body.classList.toggle('is-empty', items.length === 0);
  });
</script></body></html>`;
const PLAIN_HTML = (text: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body><p>${text}</p></body></html>`;

/** Notes (empty, 4 by 3) with Side beside it, Below under it and Corner at the right. */
const PINNED: PinnedEntry[] = [
  { widget: 'notes', x: 0, y: 0, w: 4, h: 3 },
  { widget: 'side', x: 4, y: 0, w: 4, h: 2 },
  { widget: 'below', x: 0, y: 3, w: 4, h: 2 },
  { widget: 'corner', x: 8, y: 0, w: 4, h: 2 },
];

function files(pinned: PinnedEntry[] = PINNED): Record<string, string> {
  const manifest = (title: string, size: object) => JSON.stringify({ version: 1, title, size });
  return {
    'board.json': JSON.stringify({ version: 1, title: 'Collapsing', pinned }),
    'theme.json': JSON.stringify({ version: 1, mode: 'light' }),
    'widgets/notes/index.html': NOTES_HTML,
    'widgets/notes/widget.json': manifest('Notes', { w: 4, h: 3 }),
    'widgets/side/index.html': PLAIN_HTML('Side'),
    'widgets/side/widget.json': manifest('Side', { w: 4, h: 2 }),
    'widgets/below/index.html': PLAIN_HTML('Below'),
    'widgets/below/widget.json': manifest('Below', { w: 4, h: 2 }),
    'widgets/corner/index.html': PLAIN_HTML('Corner'),
    'widgets/corner/widget.json': manifest('Corner', { w: 4, h: 2 }),
  };
}

function pinnedOf(runner: FakeRunner): PinnedEntry[] {
  return (JSON.parse(runner.draft['board.json'] ?? '{}') as { pinned: PinnedEntry[] }).pinned;
}

/** Where a tile's cell is drawn on the wide grid, in pixels from the grid's top left, rounded. */
async function drawnAt(page: Page, widget: string) {
  return page.locator(`.cell:has(> article[data-widget="${widget}"])`).evaluate((cell) => {
    const grid = cell.parentElement!.getBoundingClientRect();
    const box = cell.getBoundingClientRect();
    return { left: Math.round(box.left - grid.left), top: Math.round(box.top - grid.top), width: Math.round(box.width), height: Math.round(box.height) };
  });
}

/** The height of the grid, as drawn. */
async function gridHeight(page: Page): Promise<number> {
  return Math.round((await page.locator('.zone-pinned .grid').boundingBox())!.height);
}

/** Between two tiles of the standard look, in pixels. */
const GAP = 6;

/** The top of row `y` and the height of `h` rows of the wide grid, in pixels (88 px a row). */
const row = (y: number) => y * (88 + GAP);
const rows = (h: number) => h * 88 + (h - 1) * GAP;

/** The free height between a tile and the tile below it, as drawn. */
async function between(page: Page, upper: string, lower: string): Promise<number> {
  const a = (await tileOf(page, upper).boundingBox())!;
  const b = (await tileOf(page, lower).boundingBox())!;
  return b.y - (a.y + a.height);
}

const tileOf = (page: Page, widget: string) => page.locator(`.zone-pinned article[data-widget="${widget}"]`);
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function open(world: World, prefix: string, options: { viewport: { width: number; height: number }; touch?: boolean; pinned?: PinnedEntry[] }) {
  const user = await world.user(prefix, { viewport: options.viewport, touch: options.touch, files: () => files(options.pinned) });
  await user.runner.connect();
  await user.page.goto('/');
  await expect(tileOf(user.page, 'side')).toBeVisible();
  return user;
}

test('on a wide screen: an empty tile starts collapsed and opens when data comes; the person collapses and expands it, kept with the board on every browser; what stands below moves up and back, and board.json keeps its places', async ({ world }) => {
  const { page, runner, handle } = await open(world, 'tcwide', { viewport: WIDE });

  // Empty: collapsed by itself to its bar, and Below moves up by what that freed. No write.
  await expect(tileOf(page, 'notes')).toHaveAttribute('data-collapsed', '');
  await expect(button(page, 'Expand Notes')).toHaveAttribute('aria-expanded', 'false');
  await expect(tileOf(page, 'notes').locator('.tile-body')).toBeHidden();
  await expect(tileOf(page, 'notes').locator('.tile-quiet-note')).toHaveText('Nothing yet');
  const bar = Math.round((await tileOf(page, 'notes').boundingBox())!.height);
  expect(bar).toBeLessThan(50);
  // Below follows one gap under the bar, beside the open Side; its columns and size stay.
  const own = await drawnAt(page, 'below');
  await expect.poll(async () => (await drawnAt(page, 'below')).top).toBe(bar + GAP);
  expect(await drawnAt(page, 'below')).toEqual({ ...own, top: bar + GAP, height: rows(2) });
  // The tiles beside it keep their place and size.
  expect(await drawnAt(page, 'side')).toMatchObject({ top: 0, height: rows(2) });
  expect(await drawnAt(page, 'corner')).toMatchObject({ top: 0, height: rows(2) });
  expect(pinnedOf(runner)).toEqual(PINNED);
  expect(runner.received.filter((trigger) => trigger.type === 'board-edit')).toEqual([]);

  // Data comes: it opens by itself, and Below goes back.
  await runner.putData('notes', { items: ['milk'] });
  await expect(tileOf(page, 'notes')).not.toHaveAttribute('data-collapsed');
  await expect(button(page, 'Collapse Notes')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.frameLocator('[data-widget="notes"] iframe').locator('#list')).toHaveText('milk');
  await expect.poll(() => drawnAt(page, 'below')).toEqual({ ...own, top: row(3) });

  await expect(tileOf(page, 'notes').locator('.tile-quiet-note')).toHaveCount(0);

  // The person collapses it: kept with the board, also while it has something; its place stays, and
  // its bar has only its title and arrow.
  await button(page, 'Collapse Notes').click();
  await expect(tileOf(page, 'notes')).toHaveAttribute('data-collapsed', '');
  await expect(tileOf(page, 'notes').locator('.tile-quiet-note')).toHaveCount(0);
  await expect.poll(async () => (await drawnAt(page, 'below')).top).toBe(bar + GAP);
  await expect.poll(() => pinnedOf(runner)[0]).toEqual({ widget: 'notes', x: 0, y: 0, w: 4, h: 3, collapsed: true });
  expect(pinnedOf(runner).slice(1)).toEqual(PINNED.slice(1));
  await page.reload();
  await expect(tileOf(page, 'side')).toBeVisible();
  await expect(tileOf(page, 'notes')).toHaveAttribute('data-collapsed', '');
  await expect(button(page, 'Expand Notes')).toBeVisible();

  // Another browser of the same account sees it collapsed too.
  const other = await world.page(handle, WIDE);
  await other.goto('/');
  await expect(tileOf(other, 'side')).toBeVisible();
  await expect(tileOf(other, 'notes')).toHaveAttribute('data-collapsed', '');
  await expect.poll(async () => (await drawnAt(other, 'below')).top).toBe(bar + GAP);

  // Arranging shows every tile at its full size, at its place, without the arrow; Done collapses it again.
  await chooseInMenu(page, 'Arrange');
  await expect(page.locator('.zone-pinned [data-collapsed]')).toHaveCount(0);
  await expect(button(page, 'Expand Notes')).toHaveCount(0);
  await expect.poll(async () => (await drawnAt(page, 'below')).top).toBe(row(3));
  await button(page, 'Done').click();
  await expect(tileOf(page, 'notes')).toHaveAttribute('data-collapsed', '');

  // Opened again while it has something, it is what it is by itself: the field goes, and it follows its
  // page again, collapsed by itself when it is empty.
  await button(page, 'Expand Notes').click();
  await expect(tileOf(page, 'notes')).not.toHaveAttribute('data-collapsed');
  await expect.poll(() => pinnedOf(runner)[0]).toEqual({ widget: 'notes', x: 0, y: 0, w: 4, h: 3 });
  await runner.putData('notes', { items: [] });
  await expect(page.frameLocator('[data-widget="notes"] iframe').locator('body.is-empty')).toHaveCount(1);
  await expect(tileOf(page, 'notes')).toHaveAttribute('data-collapsed', '');
  await expect(tileOf(page, 'notes').locator('.tile-quiet-note')).toHaveText('Nothing yet');

  // The person opens it while it is empty, and it stays open so.
  await button(page, 'Expand Notes').click();
  await expect(tileOf(page, 'notes')).not.toHaveAttribute('data-collapsed');
  await expect.poll(() => pinnedOf(runner)[0]).toEqual({ widget: 'notes', x: 0, y: 0, w: 4, h: 3, collapsed: false });
  await page.waitForTimeout(300);
  await expect(tileOf(page, 'notes')).not.toHaveAttribute('data-collapsed');
  expect(await drawnAt(page, 'below')).toEqual({ ...own, top: row(3) });
  await page.reload();
  await expect(tileOf(page, 'side')).toBeVisible();
  await expect(page.frameLocator('[data-widget="notes"] iframe').locator('body.is-empty')).toHaveCount(1);
  await expect(tileOf(page, 'notes')).not.toHaveAttribute('data-collapsed');
  await expect(other.locator('.zone-pinned article[data-widget="notes"]')).not.toHaveAttribute('data-collapsed');
  // Every place on the grid as it was.
  expect(pinnedOf(runner).map(({ widget, x, y, w, h }) => ({ widget, x, y, w, h }))).toEqual(PINNED);
});

test('on a wide screen: a bar is followed one gap below, also beside an open tile; a tile under a bar and an open tile stays below the open one; the grid is as high as its lowest tile; while arranging every row is full; no frame reloads', async ({ world }) => {
  // Notes (empty), Side and Corner on top, Side and Corner collapsed; Below under Notes, Under under Side and Corner.
  const pinned: PinnedEntry[] = [
    { widget: 'notes', x: 0, y: 0, w: 4, h: 3 },
    { widget: 'side', x: 4, y: 0, w: 4, h: 2, collapsed: true },
    { widget: 'below', x: 0, y: 3, w: 4, h: 2 },
    { widget: 'corner', x: 8, y: 0, w: 4, h: 2, collapsed: true },
    { widget: 'under', x: 4, y: 2, w: 8, h: 2 },
  ];
  const user = await world.user('tcrows', {
    viewport: WIDE,
    files: () => ({
      ...files(pinned),
      'widgets/under/index.html': PLAIN_HTML('Under'),
      'widgets/under/widget.json': JSON.stringify({ version: 1, title: 'Under', size: { w: 8, h: 2 } }),
    }),
  });
  const { page, runner } = user;
  await runner.connect();
  await page.goto('/');
  await expect(tileOf(page, 'under')).toBeVisible();
  await expect(tileOf(page, 'notes')).toHaveAttribute('data-collapsed', '');
  await expect(page.frameLocator('[data-widget="notes"] iframe').locator('body.is-empty')).toHaveCount(1);
  // A mark in every frame, which a frame that loads again loses.
  const frames = await page.locator('.zone-pinned iframe').elementHandles();
  expect(frames).toHaveLength(5);
  for (const frame of frames) await (await frame.contentFrame())!.evaluate(() => ((window as unknown as { kept: boolean }).kept = true));
  const kept = async () => Promise.all(frames.map(async (frame) => (await frame.contentFrame())!.evaluate(() => (window as unknown as { kept?: boolean }).kept === true)));

  // Three bars on top: what stood under each follows one gap below it.
  const bar = Math.round((await tileOf(page, 'notes').boundingBox())!.height);
  expect(bar).toBeLessThan(50);
  for (const [upper, lower] of [['notes', 'below'], ['side', 'under'], ['corner', 'under']]) await expect.poll(() => between(page, upper!, lower!)).toBeCloseTo(GAP, 0);
  expect((await drawnAt(page, 'notes')).height).toBe(bar);
  expect(await drawnAt(page, 'below')).toMatchObject({ top: bar + GAP, height: rows(2) });
  expect(await drawnAt(page, 'under')).toMatchObject({ top: bar + GAP, height: rows(2) });
  expect(await gridHeight(page)).toBe(bar + GAP + rows(2));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'stack-1-bars-1280.png'), animations: 'disabled' });

  // Corner opens: Under stands under the bar of Side and the open Corner, so it stays below Corner; Below
  // stays one gap under the bar of Notes beside the open Corner; the grid ends with Under.
  await button(page, 'Expand Corner').click();
  await expect(tileOf(page, 'corner')).not.toHaveAttribute('data-collapsed');
  await expect.poll(async () => (await drawnAt(page, 'under')).top).toBe(rows(2) + GAP);
  expect(await between(page, 'corner', 'under')).toBeCloseTo(GAP, 0);
  expect(await between(page, 'side', 'under')).toBeCloseTo(rows(2) - bar + GAP, 0);
  expect(await between(page, 'notes', 'below')).toBeCloseTo(GAP, 0);
  expect(await drawnAt(page, 'corner')).toMatchObject({ top: 0, height: rows(2) });
  expect(await gridHeight(page)).toBe(rows(2) + GAP + rows(2));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'stack-2-beside-open-1280.png'), animations: 'disabled' });

  // Notes opens too: Below goes back to its row; the bar of Side still lets nothing up past Corner.
  await button(page, 'Expand Notes').click();
  await expect.poll(async () => (await drawnAt(page, 'below')).top).toBe(row(3));
  expect((await drawnAt(page, 'under')).top).toBe(row(2));
  // Collapsed again: the bars again.
  await button(page, 'Collapse Corner').click();
  await button(page, 'Collapse Notes').click();
  await expect.poll(() => between(page, 'notes', 'below')).toBeCloseTo(GAP, 0);
  await expect.poll(() => between(page, 'corner', 'under')).toBeCloseTo(GAP, 0);

  // Arranging: every tile at its full size, in full rows.
  await chooseInMenu(page, 'Arrange');
  await expect(page.locator('.zone-pinned [data-collapsed]')).toHaveCount(0);
  await expect.poll(async () => (await drawnAt(page, 'notes')).height).toBe(rows(3));
  expect(await drawnAt(page, 'side')).toMatchObject({ top: 0, height: rows(2) });
  expect(await drawnAt(page, 'below')).toMatchObject({ top: row(3), height: rows(2) });
  expect(await drawnAt(page, 'under')).toMatchObject({ top: row(2), height: rows(2) });
  await button(page, 'Done').click();
  await expect.poll(() => between(page, 'notes', 'below')).toBeCloseTo(GAP, 0);

  // Every frame is the one it was, and board.json keeps its places (Notes and Corner as the person left them).
  expect(await kept()).toEqual([true, true, true, true, true]);
  expect(pinnedOf(runner).map(({ widget, x, y, w, h }) => ({ widget, x, y, w, h }))).toEqual(pinned.map(({ widget, x, y, w, h }) => ({ widget, x, y, w, h })));
});

test('on a phone: an empty tile is its bar in the column and the tiles below move up; the arrow takes a finger; collapse and expand survive a reload', async ({ world }) => {
  const { page, runner } = await open(world, 'tcphone', { viewport: PHONE, touch: true });
  const cell = (widget: string) => page.locator(`.cell:has(> article[data-widget="${widget}"])`);

  await expect(tileOf(page, 'notes')).toHaveAttribute('data-collapsed', '');
  const arrow = (await button(page, 'Expand Notes').boundingBox())!;
  expect(arrow.width).toBeGreaterThanOrEqual(44);
  expect(arrow.height).toBeGreaterThanOrEqual(44);
  // As high as its bar, and the next in the column right below it.
  const collapsed = (await cell('notes').boundingBox())!;
  expect(collapsed.height).toBeLessThan(52);
  const next = (await cell('side').boundingBox())!;
  expect(next.y - (collapsed.y + collapsed.height)).toBeLessThan(24);
  expect(await sideways(page)).toBeLessThanOrEqual(0);

  // Expanded: its bar and what its page draws (phone-height.spec.ts says how high), and kept.
  await button(page, 'Expand Notes').click();
  await expect(tileOf(page, 'notes')).not.toHaveAttribute('data-collapsed');
  await expect.poll(async () => (await cell('notes').boundingBox())!.height).toBeGreaterThan(collapsed.height + 30);
  await expect.poll(() => pinnedOf(runner)[0]).toEqual({ widget: 'notes', x: 0, y: 0, w: 4, h: 3, collapsed: false });
  await page.reload();
  await expect(tileOf(page, 'side')).toBeVisible();
  await expect(tileOf(page, 'notes')).not.toHaveAttribute('data-collapsed');

  // Collapsed again while empty: what it is by itself, so the field goes; data comes and it opens by itself.
  await button(page, 'Collapse Notes').click();
  await expect(tileOf(page, 'notes')).toHaveAttribute('data-collapsed', '');
  await expect.poll(() => pinnedOf(runner)[0]).toEqual({ widget: 'notes', x: 0, y: 0, w: 4, h: 3 });
  await runner.putData('notes', { items: ['milk'] });
  await expect(tileOf(page, 'notes')).not.toHaveAttribute('data-collapsed');

  // Collapsed by the person, with data in it: kept too.
  await button(page, 'Collapse Notes').click();
  await expect.poll(() => pinnedOf(runner)[0]).toEqual({ widget: 'notes', x: 0, y: 0, w: 4, h: 3, collapsed: true });
  await page.reload();
  await expect(tileOf(page, 'side')).toBeVisible();
  await expect(tileOf(page, 'notes')).toHaveAttribute('data-collapsed', '');
  expect((await cell('notes').boundingBox())!.height).toBeLessThan(52);
});

test('an empty tile whose refresh failed is not collapsed by itself and shows why; the person can still collapse it', async ({ world }) => {
  const user = await world.user('tcfail', {
    viewport: WIDE,
    files: () => ({ ...files(), 'widgets/notes/widget.json': JSON.stringify({ version: 1, title: 'Notes', size: { w: 4, h: 3 }, refresh: { command: './refresh.mjs', every: '15m' } }) }),
  });
  const { page, runner } = user;
  await runner.connect();
  await page.goto('/');
  await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');
  await runner.uploadRefreshStatus({ notes: { ok: false, lastRun: new Date().toISOString(), lastSuccess: null, nextRun: null, message: 'The service answered 503.' } });
  await expect(tileOf(page, 'notes').locator('.tile-refresh-error')).toHaveText('The last refresh failed.Details');
  await expect(page.frameLocator('[data-widget="notes"] iframe').locator('body.is-empty')).toHaveCount(1);
  await page.waitForTimeout(300);
  await expect(tileOf(page, 'notes')).not.toHaveAttribute('data-collapsed');
  expect((await drawnAt(page, 'below')).top).toBe(row(3));
  // Collapsed by the person: the strip goes with the page, the mark stays; the choice is written.
  await button(page, 'Collapse Notes').click();
  await expect(tileOf(page, 'notes')).toHaveAttribute('data-collapsed', '');
  await expect(tileOf(page, 'notes').locator('.tile-refresh-error')).toBeHidden();
  await expect(tileOf(page, 'notes').getByRole('img', { name: 'Something is wrong with Notes. Look in the notifications.' })).toBeVisible();
  await expect.poll(() => pinnedOf(runner)[0]).toEqual({ widget: 'notes', x: 0, y: 0, w: 4, h: 3, collapsed: true });
});

test('in a folder its tiles collapse as on the board; the folder on the board has no arrow', async ({ world }) => {
  const pinned: PinnedEntry[] = [
    { folder: 'home', groupTitle: 'Home', x: 0, y: 0, w: 4, h: 3, subTiles: [{ widget: 'notes', x: 0, y: 0, w: 4, h: 3 }, { widget: 'below', x: 0, y: 3, w: 4, h: 2 }] },
    { widget: 'side', x: 4, y: 0, w: 4, h: 2 },
    { widget: 'corner', x: 8, y: 0, w: 4, h: 2 },
  ];
  const { page, runner } = await open(world, 'tcfold', { viewport: WIDE, pinned });
  await expect(page.locator('.cell[data-folder="home"]')).toBeVisible();
  await expect(page.locator('.cell[data-folder="home"]').getByRole('button', { name: /^(Collapse|Expand) / })).toHaveCount(0);
  await page.locator('.cell[data-folder="home"]').getByRole('button', { name: 'Open Home', exact: true }).click();
  await expect(page).toHaveURL(/\/folder\/home$/);
  await expect(tileOf(page, 'notes')).toHaveAttribute('data-collapsed', '');
  // Below follows one gap under the bar.
  await expect.poll(() => between(page, 'notes', 'below')).toBeCloseTo(GAP, 0);
  await button(page, 'Expand Notes').click();
  await expect.poll(() => pinnedOf(runner)[0]).toMatchObject({ folder: 'home', subTiles: [{ widget: 'notes', x: 0, y: 0, w: 4, h: 3, collapsed: false }, { widget: 'below', x: 0, y: 3, w: 4, h: 2 }] });
  await expect.poll(async () => (await drawnAt(page, 'below')).top).toBe(row(3));
});

test('in German: the arrow says einklappen and ausklappen', async ({ world }) => {
  const { page, runner } = await open(world, 'tcde', { viewport: WIDE });
  const origin = new URL(page.url()).origin;
  // The first page saves the browser's language for the account; German after that.
  await expect.poll(async () => (await api(page, origin, 'GET', '/api/me')).body.language).not.toBeNull();
  expect((await api(page, origin, 'PUT', '/api/me', { language: 'de' })).status).toBe(200);
  await page.goto('/');
  await expect(tileOf(page, 'notes')).toHaveAttribute('data-collapsed', '');
  await expect(button(page, 'Notes ausklappen')).toHaveAttribute('title', 'Ausklappen');
  await button(page, 'Notes ausklappen').click();
  await expect(button(page, 'Notes einklappen')).toHaveAttribute('title', 'Einklappen');
  await expect.poll(() => pinnedOf(runner)[0]?.collapsed).toBe(false);
});

test('the bar of a tile collapsed by itself says Nothing yet right after its title, one the person collapsed with something in it does not; on a phone and in German', async ({ world }) => {
  // Notes is empty, so collapsed by itself; Side the person collapsed while it shows something.
  const pinned: PinnedEntry[] = [
    { widget: 'notes', x: 0, y: 0, w: 4, h: 3 },
    { widget: 'side', x: 4, y: 0, w: 4, h: 2, collapsed: true },
    { widget: 'below', x: 0, y: 3, w: 4, h: 2 },
    { widget: 'corner', x: 8, y: 0, w: 4, h: 2 },
  ];
  const { page } = await open(world, 'tcquiet', { viewport: PHONE, touch: true, pinned });
  await expect(tileOf(page, 'notes')).toHaveAttribute('data-collapsed', '');
  await expect(tileOf(page, 'side')).toHaveAttribute('data-collapsed', '');
  const note = tileOf(page, 'notes').locator('.tile-quiet-note');
  await expect(note).toHaveText('Nothing yet');
  await expect(tileOf(page, 'side').locator('.tile-quiet-note')).toHaveCount(0);
  // Right after the title, on the bar's line, muted.
  const title = (await tileOf(page, 'notes').locator('.tile-title').boundingBox())!;
  const said = (await note.boundingBox())!;
  expect(said.x - (title.x + title.width)).toBeLessThan(12);
  expect(Math.abs(said.y + said.height / 2 - (title.y + title.height / 2))).toBeLessThan(4);
  const [colour, muted, titleColour] = await note.evaluate((el) => {
    const probe = el.parentElement!.appendChild(document.createElement('span'));
    probe.style.color = 'var(--board-muted)';
    const said = [getComputedStyle(el).color, getComputedStyle(probe).color, getComputedStyle(el.parentElement!.querySelector('.tile-title')!).color];
    probe.remove();
    return said;
  });
  expect(colour).toBe(muted);
  expect(colour).not.toBe(titleColour);
  expect((await page.locator('.cell:has(> article[data-widget="notes"])').boundingBox())!.height).toBeLessThan(52);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'quiet-bars-en-390.png'), animations: 'disabled' });
  if (SHOTS) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(note).toBeVisible();
    await page.screenshot({ path: path.join(SHOTS, 'quiet-bars-en-1440.png'), animations: 'disabled' });
    await page.setViewportSize(PHONE);
  }

  const origin = new URL(page.url()).origin;
  await expect.poll(async () => (await api(page, origin, 'GET', '/api/me')).body.language).not.toBeNull();
  expect((await api(page, origin, 'PUT', '/api/me', { language: 'de' })).status).toBe(200);
  await page.goto('/');
  await expect(tileOf(page, 'notes').locator('.tile-quiet-note')).toHaveText('Noch nichts');
  await expect(tileOf(page, 'side')).toHaveAttribute('data-collapsed', '');
  await expect(tileOf(page, 'side').locator('.tile-quiet-note')).toHaveCount(0);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'quiet-bars-de-390.png'), animations: 'disabled' });
});
