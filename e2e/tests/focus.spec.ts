// The keyboard on the board: the page's own keys while the focus is inside a tile, the way of Tab
// through the tiles, and where the focus goes when what had it goes away (focus-keep.ts).

import type { Page } from '@playwright/test';
import { chooseInMenu, openSetting } from '../support/menu.ts';
import { apiCall, claudeReady, expect, pinned, test, type World } from '../support/server.ts';

const STYLE = '<style>html,body{margin:0}body{padding:8px;font:14px/1.4 var(--board-font);color:var(--board-fg)}</style>';
const html = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body>${body}</body></html>`;

/** Uses Escape for a panel, a field and a dialog of its own; and once by saying so only. */
const OWN_KEYS = html(`
<p class="t-cover"><button id="rest" type="button">Rest</button></p>
<div class="t-detail">
<input id="plain" aria-label="Plain"> <input id="clears" aria-label="Clears">
<button id="open" type="button">Open panel</button> <button id="ask" type="button">Ask</button> <button id="says" type="button">Says so</button>
<div id="panel" hidden><button id="inner" type="button">Inner</button></div>
<dialog id="dialog"><button type="button">Yes</button></dialog>
</div>
<script>
  var $ = function (id) { return document.getElementById(id); };
  $('open').addEventListener('click', function () { $('panel').hidden = false; $('inner').focus(); });
  $('ask').addEventListener('click', function () { $('dialog').showModal(); });
  $('clears').addEventListener('keydown', function (e) { if (e.key === 'Escape') $('clears').value = ''; });
  $('says').addEventListener('keydown', function (e) { if (e.key === 'Escape') e.preventDefault(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') $('panel').hidden = true; });
</script>`);

const SPOTS = [
  ['zebra', 0, 0],
  ['mango', 4, 0],
  ['keys', 0, 2],
  ['apple', 4, 2],
] as const;

function files(): Record<string, string> {
  const out: Record<string, string> = {
    'board.json': JSON.stringify({ version: 1, title: 'Focus', pinned: SPOTS.map(([widget, x, y]) => ({ widget, x, y, w: 4, h: 2 })) }),
    'theme.json': JSON.stringify({ version: 1 }),
  };
  for (const [name] of SPOTS) {
    out[`widgets/${name}/index.html`] = name === 'keys' ? OWN_KEYS : html(`<p>${name}</p>`);
    out[`widgets/${name}/widget.json`] = JSON.stringify({ version: 1, title: name[0]!.toUpperCase() + name.slice(1), size: { w: 4, h: 2 } });
  }
  return out;
}

async function board(world: World, prefix: string) {
  const user = await claudeReady(world, prefix, { files });
  await expect(user.page.frameLocator(`${pinned('keys')} iframe`).locator('#rest')).toBeVisible();
  return user;
}

const focusedName = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '');

test('Escape pressed inside an opened tile closes it, but not while the tile uses the key itself', async ({ world }) => {
  const { page } = await board(world, 'fkeys');
  await page.goto('/widget/keys');
  const sheet = page.locator('dialog.tile-sheet');
  const tile = page.frameLocator('.tile-sheet iframe');
  await expect(sheet).toBeVisible();
  const stays = async () => {
    await page.waitForTimeout(250);
    await expect(sheet).toBeVisible();
  };
  // A panel of the page's own; its handler sets `hidden` on every Escape, also when nothing is open.
  await tile.locator('#open').click();
  await expect(tile.locator('#inner')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(tile.locator('#panel')).toBeHidden();
  await stays();
  // A dialog of the page's own.
  await tile.locator('#ask').click();
  await page.keyboard.press('Escape');
  await expect(tile.locator('#dialog')).toBeHidden();
  await stays();
  // A field that clears itself on Escape, and a control that only says that the key is its own.
  await tile.locator('#clears').fill('text');
  await page.keyboard.press('Escape');
  await expect(tile.locator('#clears')).toHaveValue('');
  await stays();
  await tile.locator('#says').focus();
  await page.keyboard.press('Escape');
  await stays();
  // Nothing of the tile's own to close: the tile closes, and the focus is on its title.
  await tile.locator('#plain').click();
  await page.keyboard.type('typed');
  await stays();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(page.locator(pinned('keys')).getByRole('button', { name: 'Open Keys', exact: true })).toBeFocused();
});

test('as large as the window, Escape inside the tile gives the normal size back first; from a tile at rest it closes the chat', async ({ world }) => {
  const { page } = await board(world, 'fkeysfull');
  await page.goto('/widget/keys?full');
  const sheet = page.locator('dialog.tile-sheet');
  await expect(sheet).toHaveAttribute('data-full', '');
  await page.frameLocator('.tile-sheet iframe').locator('#plain').click();
  await page.keyboard.press('Escape');
  await expect(sheet).not.toHaveAttribute('data-full', '');
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);

  await page.locator('.board-bar').getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await expect(panel).toBeVisible();
  // Not within the second after typing (focus-guard.ts): nothing was typed.
  await page.frameLocator(`${pinned('keys')} iframe`).locator('#rest').click();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
});

test('Cmd+K inside a tile opens the chat on an Apple system, not from a field; the page takes no other key from a tile', async ({ world }) => {
  const { page } = await board(world, 'fkeyschat');
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' });
    Object.defineProperty(navigator, 'userAgentData', { get: () => undefined });
    (window as unknown as { seen: string[] }).seen = [];
    window.addEventListener('keydown', (event) => (window as unknown as { seen: string[] }).seen.push(event.key), true);
  });
  await page.goto('/widget/keys');
  const tile = page.frameLocator('.tile-sheet iframe');
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await tile.locator('#plain').click();
  await page.keyboard.press('Meta+k');
  await page.keyboard.type('secret');
  await page.waitForTimeout(250);
  await expect(panel).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([]);
  // A message with another key's name is dropped.
  await tile.locator('#open').evaluate(() => window.parent.postMessage({ type: 'board:key', key: 'Enter' }, '*'));
  await tile.locator('#says').click();
  await page.keyboard.press('Meta+k');
  await expect(panel).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual(['k']);
});

test('the first stop of Tab goes past the bar and the day to the first tile; it shows only while it has the focus', async ({ world }) => {
  const { page } = await board(world, 'fskip');
  const skip = page.getByRole('button', { name: 'Skip to the tiles' });
  const inSight = () => skip.evaluate((el) => getComputedStyle(el).clipPath === 'none');
  expect(await inSight()).toBe(false);
  await page.keyboard.press('Tab');
  await expect(skip).toBeFocused();
  expect(await inSight()).toBe(true);
  await page.keyboard.press('Enter');
  expect(await focusedName(page)).toBe('Open Zebra');
  expect(await inSight()).toBe(false);
  // Arranging, Tab goes to the tiles as it is.
  await chooseInMenu(page, 'Arrange');
  await expect(skip).toHaveCount(0);
});

test('Tab goes through the tiles by their place; a tile moved keeps its frame', async ({ world }) => {
  const { page } = await board(world, 'ftab');
  const order = () => page.locator('.zone-pinned .grid > .cell .tile').evaluateAll((all) => all.map((tile) => (tile as HTMLElement).dataset.widget));
  expect(await order()).toEqual(['zebra', 'mango', 'keys', 'apple']);
  const reached: string[] = [];
  await page.locator(pinned('zebra')).getByRole('button', { name: 'Open Zebra', exact: true }).focus();
  for (let i = 0; i < 40 && reached.length < 4; i++) {
    const name = await focusedName(page);
    const opens = /^Open (Zebra|Mango|Keys|Apple)$/.exec(name)?.[1];
    if (opens && !reached.includes(opens)) reached.push(opens);
    await page.keyboard.press('Tab');
  }
  expect(reached).toEqual(['Zebra', 'Mango', 'Keys', 'Apple']);

  // Moved: no frame loads again, so the order of the document waits for the next load.
  const frames = await page.locator('.zone-pinned iframe').elementHandles();
  for (const frame of frames) await (await frame.contentFrame())!.evaluate(() => ((window as unknown as { kept: boolean }).kept = true));
  await chooseInMenu(page, 'Arrange');
  await page.locator('.arrange-layer[data-widget="zebra"]').focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
  await page.getByRole('button', { name: 'Done' }).click();
  for (const frame of frames) expect(await (await frame.contentFrame())!.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
  await expect.poll(async () => (await order()).join()).toBe('zebra,mango,keys,apple');
  await expect
    .poll(async () => {
      await page.reload();
      await expect(page.locator(pinned('zebra'))).toBeVisible();
      return (await order())[0];
    })
    .not.toBe('zebra');
});

test('hiding lines of Today by the keyboard: the focus goes to the next line, then to the one before, then to Undo', async ({ world, server }) => {
  const { page } = await board(world, 'fhide');
  const until = new Date(Date.now() + 3_600_000).toISOString();
  expect(await apiCall(page, server, 'PUT', '/api/now', { entries: ['zebra', 'mango', 'apple'].map((widget) => ({ widget, reason: 'x', until })) })).toBe(200);
  const line = (title: string) => page.getByRole('button', { name: `Open ${title}: x` });
  const hide = async (title: string) => {
    await expect(line(title)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: `Hide ${title} from Today` })).toBeFocused();
    await page.keyboard.press('Enter');
  };
  await line('Mango').focus();
  await hide('Mango');
  await hide('Apple');
  await hide('Zebra');
  // The last one: what is left in Today is the way back.
  const undo = page.locator('section.today').getByRole('button', { name: 'Undo' });
  await expect(undo).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(line('Zebra')).toBeFocused();
});

test('a tile taken off and brought back by the keyboard, and the settings closed: the focus stays near', async ({ world }) => {
  const { page } = await board(world, 'fnear');
  const dots = (widget: string) => page.locator(`${pinned(widget)} .tile-menu-button`);
  await dots('mango').press('Enter');
  await page.locator('.tile-menu-popover [data-entry="take-off"]').press('Enter');
  // Off the board: on the way back, and from there on the tile again.
  const undo = page.getByTestId('taken-off-notice').getByRole('button', { name: 'Undo' });
  await expect(undo).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator(pinned('mango'))).toBeFocused();

  await openSetting(page, 'Look');
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog.settings-dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Account: Ada Example' })).toBeFocused();
});

test('a press on a free spot of the page is the person leaving: nothing takes the focus back', async ({ world, server }) => {
  const { page } = await board(world, 'fleave');
  const until = new Date(Date.now() + 3_600_000).toISOString();
  expect(await apiCall(page, server, 'PUT', '/api/now', { entries: [{ widget: 'zebra', reason: 'x', until }, { widget: 'mango', reason: 'y', until }] })).toBe(200);
  await page.getByRole('button', { name: 'Open Zebra: x' }).focus();
  await page.mouse.click(3, 400);
  expect(await apiCall(page, server, 'PUT', '/api/now', { entries: [{ widget: 'mango', reason: 'y', until }] })).toBe(200);
  await expect(page.locator('[data-now-line="zebra"]')).toHaveCount(0);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
});
