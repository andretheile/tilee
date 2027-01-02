// The colours of the tiles in the standard look: a mix of seven, each of which the person changes, and which of them a tile
// or a folder has. In Settings, Look for all of them; in a tile's menu for that one.

import type { Locator, Page } from '@playwright/test';
import { READY_MIXES } from '../../shell/src/look/mix.ts';
import { DEFAULT_THEME, resolveTheme, themeBase, tileTokens } from '../../shell/src/shared/theme.ts';
import type { ThemeFile, ThemePaints } from '../../shell/src/shared/theme-file.ts';
import { openSetting, tapArea, tileMenuEntry } from '../support/menu.ts';
import { apiCall, boardFiles, expect, frame, test } from '../support/server.ts';

const { bright, moss } = READY_MIXES;

const boardWith = (theme: ThemeFile) => () => ({
  ...boardFiles(1),
  'theme.json': JSON.stringify(theme),
  'board.json': JSON.stringify({ version: 1, title: 'Colours', pinned: [{ widget: 'echo', x: 0, y: 0, w: 4, h: 3 }, { widget: 'version', x: 4, y: 0, w: 4, h: 3 }] }),
});

const tile = (page: Page, name: string) => page.locator(`.cell > .tile[data-widget="${name}"]`);
/** The colour a tile stands in, and the one its own page paints with: the same. */
async function colourOf(page: Page, name: string): Promise<string> {
  const [around, inside] = await Promise.all([
    tile(page, name).evaluate((element) => getComputedStyle(element).getPropertyValue('--board-surface').trim()),
    frame(page, name).locator('html').evaluate((html) => getComputedStyle(html).getPropertyValue('--board-surface').trim()),
  ]);
  return around === inside ? around : `${around} around ${inside}`;
}
const shownWith = (paints: ThemePaints | undefined, name: string, dark = false) => tileTokens(resolveTheme({ ...DEFAULT_THEME, mode: 'auto', paints }, dark), name).surface;
const swatch = (of: Locator, number: number) => of.getByRole('radio', { name: `Colour ${number}` });

test('the mix, one of its colours and the colour of a tile are changed in the settings, show at once on the board and in the tiles, and are kept', async ({ world }) => {
  const { page, runner } = await world.user('colours', { files: boardWith({ ...DEFAULT_THEME, mode: 'light' }), viewport: { width: 1440, height: 900 } });
  await runner.connect();
  await page.goto('/');
  await expect.poll(() => colourOf(page, 'echo')).toBe(shownWith(undefined, 'echo'));
  const ground = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--board-bg').trim());
  const before = await ground();

  const colours = (await openSetting(page, 'Look')).getByTestId('tile-colours');
  const mixes = colours.getByRole('radiogroup', { name: 'Colour mix' }).getByRole('radio');
  await expect(mixes).toHaveText(['Dove blue', 'Moss', 'Old rose', 'Linen', 'Stone', 'Bright']);
  await expect(mixes.first()).toBeChecked();
  await mixes.filter({ hasText: 'Moss' }).click();
  await expect.poll(() => colourOf(page, 'echo')).toBe(shownWith({ mix: [...moss] }, 'echo'));
  // The page goes over to it with a view transition, which the browser begins a few frames later.
  await expect.poll(ground).not.toBe(before);
  expect((await runner.waitForTrigger('board-edit', (t) => t.theme?.paints !== undefined)).theme).toEqual({ ...DEFAULT_THEME, mode: 'light', paints: { mix: [...moss] } });

  // One colour of it: no ready-made mix any more.
  const own = moss.map((colour, i) => (i === 1 ? '#f4efe2' : colour));
  await colours.getByRole('group', { name: 'The seven colours' }).getByLabel('Colour 2').fill('#f4efe2');
  await expect(mixes.and(page.locator('[aria-checked="true"]'))).toHaveCount(0);

  // A tile takes one of the seven.
  await colours.getByText('The colour of each tile', { exact: true }).click();
  const echo = colours.getByRole('radiogroup', { name: 'Colour of “Echo”' });
  await swatch(echo, 2).click();
  await expect(swatch(echo, 2)).toBeChecked();
  const chosen = { mix: own, of: { echo: 2 } };
  await expect.poll(() => colourOf(page, 'echo')).toBe(shownWith(chosen, 'echo'));
  await expect.poll(() => JSON.parse(runner.draft['theme.json'] ?? '{}').paints).toEqual(chosen);

  // All of them others at once, and back to what each has by itself, in the same mix.
  await colours.getByRole('button', { name: 'Mix them anew' }).click();
  await expect.poll(() => Object.keys(JSON.parse(runner.draft['theme.json'] ?? '{}').paints?.of ?? {}).sort()).toEqual(['echo', 'version']);
  await colours.getByRole('button', { name: 'Original colours' }).click();
  await expect.poll(() => JSON.parse(runner.draft['theme.json'] ?? '{}').paints).toEqual({ mix: own });
  await page.reload();
  await expect.poll(() => colourOf(page, 'version')).toBe(shownWith({ mix: own }, 'version'));
});

test('a tile takes its colour from its menu, with the board in sight, also the keyboard’s way; a look whose tiles are all alike has no such entry', async ({ world, server }) => {
  const { page, runner } = await world.user('onecolour', { files: boardWith({ ...DEFAULT_THEME, paints: { mix: [...bright] } }), viewport: { width: 1280, height: 800 } });
  await runner.connect();
  await page.goto('/');
  await tile(page, 'version').hover();
  await (await tileMenuEntry(tile(page, 'version'), 'Colour…')).click();
  const dialog = page.getByTestId('tile-colour');
  await expect(dialog).toBeVisible();
  for (const number of [7, 4]) {
    await swatch(dialog, number).focus();
    await page.keyboard.press('Space');
    await expect(swatch(dialog, number)).toBeChecked();
    await expect.poll(() => colourOf(page, 'version')).toBe(shownWith({ mix: [...bright], of: { version: number } }, 'version'));
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => JSON.parse(runner.draft['theme.json'] ?? '{}').paints).toEqual({ mix: [...bright], of: { version: 4 } });

  // In another look the colours wait, and are the tiles' again after it.
  expect([200, 202]).toContain(await apiCall(page, server, 'PUT', '/api/theme', { ...themeBase('day'), mode: 'light' }));
  await expect(page.locator('html')).toHaveAttribute('data-style', 'day');
  await expect(await tileMenuEntry(tile(page, 'version'), 'Colour…')).toHaveCount(0);
});

test('on a phone, in German and in the dark every colour is as large as a finger, and nothing is wider than the screen', async ({ world, server }) => {
  const { page, runner } = await world.user('farben', { files: boardWith({ ...DEFAULT_THEME, mode: 'dark' }), viewport: { width: 360, height: 780 }, touch: true });
  await runner.connect();
  expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  await page.goto('/settings/look');
  const colours = page.getByTestId('tile-colours');
  await colours.getByText('Die Farbe jeder Kachel', { exact: true }).tap();
  const echo = colours.locator('.paint-swatches').first();
  for (const control of [colours.locator('.mix-card').first(), colours.locator('.mix-colour').nth(6), echo.getByRole('radio').nth(6)]) {
    const { width, height } = await tapArea(control);
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await echo.getByRole('radio').nth(6).tap();
  await expect.poll(() => Object.values(JSON.parse(runner.draft['theme.json'] ?? '{}').paints?.of ?? {})).toEqual([7]);
});
