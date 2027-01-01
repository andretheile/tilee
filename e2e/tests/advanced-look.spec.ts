// "Advanced looks" in the Look settings: the parts of a look (edges, shadows, titles, buttons, the page's fill, full
// screen), drawn on the board and in its tiles; and CSS of the person's own, which is theirs alone, which they try before
// they keep it, and which has no say where the page asks them for something.

import type { Locator, Page } from '@playwright/test';
import { BUTTONS, EDGES, FULL_SCREENS, PAGES, SHADOWS, TITLES, type Way } from '../../shell/src/look/part-choices.ts';
import { themeBase } from '../../shell/src/shared/theme.ts';
import { ownLook } from '../looks/board.ts';
import type { Trigger } from '../support/fake-runner.ts';
import { openSetting, tapArea } from '../support/menu.ts';
import { apiCall, boardFiles, claudeReady, expect, frame, test } from '../support/server.ts';

const files = (worn: object = {}, more: Record<string, string> = {}) => ({ ...boardFiles(1), ...more, 'theme.json': JSON.stringify({ ...themeBase('day'), mode: 'light', ...worn }) });
const themeOf = (runner: { draft: Record<string, string> }) => JSON.parse(runner.draft['theme.json'] ?? '{}') as Record<string, unknown>;

const style = (of: Locator, name: string) => of.evaluate((element, key) => getComputedStyle(element).getPropertyValue(key), name);
const tile = (page: Page) => page.locator('.cell > .tile').first();

async function openAdvanced(page: Page): Promise<Locator> {
  const dialog = await openSetting(page, 'Look');
  const fold = dialog.locator('details.look-advanced');
  await expect(fold).not.toHaveAttribute('open');
  await fold.locator('> summary').click();
  return fold;
}

const choose = (fold: Locator, what: string, way: string) => fold.getByRole('radiogroup', { name: what, exact: true }).getByText(way, { exact: true }).click();

test('the parts of a look are changed under "Advanced looks", which is closed at first, and go back together', async ({ world }) => {
  const { page, runner } = await world.user('parts', { files: () => files(), viewport: { width: 1440, height: 900 } });
  await runner.connect();
  await page.goto('/');
  const before = { corner: await style(tile(page), 'box-shadow'), button: await style(frame(page, 'echo').locator('html'), '--t-pill') };
  const fold = await openAdvanced(page);
  const undo = fold.getByRole('button', { name: 'Undo what you set here' });
  await expect(undo).toBeDisabled();

  await choose(fold, 'Edge of a tile', 'Strong');
  await expect(fold.getByLabel('Colour', { exact: true })).toHaveCount(1);
  await fold.getByLabel('Colour', { exact: true }).fill('#aa0000');
  await choose(fold, 'Shadow of a tile', 'Hard');
  await choose(fold, 'Title of a tile', 'A gradient');
  await choose(fold, 'Where the title stands', 'In the middle');
  await choose(fold, 'Buttons', 'Raised');
  await choose(fold, 'Page', 'Checks');
  await choose(fold, 'A tile in full screen', 'With edge and corners');
  await expect.poll(() => themeOf(runner).background).toEqual({ kind: 'none' });
  await expect.poll(() => themeOf(runner).parts).toMatchObject({
    tile: { edge: [{ width: 3, colour: '#aa0000' }], shadow: [{ x: 5, y: 5, colour: '#000000', strength: 100 }] },
    title: { fill: { gradient: ['accent', 'accent+30'], angle: 90 }, align: 'center' },
    button: { corners: 3 },
    page: { fill: { pixels: ['01', '10'] } },
    full: { corners: 16, margin: 12, edge: true },
  });
  await expect.poll(() => style(tile(page), 'box-shadow')).toContain('rgb(170, 0, 0) 0px 0px 0px 3px inset');
  await expect.poll(() => style(frame(page, 'echo').locator('html'), '--t-pill')).toBe('3px');
  await expect(page.locator('.board-backdrop')).toHaveCount(1);

  // The same after the page is loaded anew, and the settings show what is chosen.
  await page.reload();
  await expect.poll(() => style(tile(page), 'box-shadow')).toContain('rgb(170, 0, 0) 0px 0px 0px 3px inset');
  const again = await openAdvanced(page);
  await expect(again.getByRole('radiogroup', { name: 'Edge of a tile' }).getByRole('radio', { name: 'Strong' })).toBeChecked();
  await expect(again.getByLabel('Colour', { exact: true }).first()).toHaveValue('#aa0000');
  await again.getByRole('button', { name: 'Undo what you set here' }).click();
  await expect.poll(() => themeOf(runner)).not.toHaveProperty('parts');
  await expect.poll(() => style(tile(page), 'box-shadow')).toBe(before.corner);
  await expect.poll(() => style(frame(page, 'echo').locator('html'), '--t-pill')).toBe(before.button);
});

test('the server takes every way to draw a part that the settings offer', async ({ world, server }) => {
  const { page, runner } = await world.user('ways', { files: () => files() });
  await runner.connect();
  await page.goto('/');
  const all = <T,>(ways: readonly Way<T>[], parts: (made: T) => object) => ways.map((way) => [way.name, parts(way.make(way.colours, way.strength ?? 0))] as const);
  const offered = [
    ...all(EDGES, (edge) => ({ tile: { edge } })),
    ...all(SHADOWS, (shadow) => ({ tile: { shadow } })),
    ...all(TITLES, (fill) => ({ title: { fill } })),
    ...all(PAGES, (fill) => ({ page: { fill } })),
    ...all(BUTTONS, (made) => made),
    ...all(FULL_SCREENS, (full) => ({ full })),
  ];
  // What the server does not take it refuses at once, before it asks the workspace.
  for (const [name, parts] of offered) expect([200, 202], name).toContain(await apiCall(page, server, 'PUT', '/api/theme', { ...themeBase('day'), parts }));
  expect(await apiCall(page, server, 'PUT', '/api/theme', { ...themeBase('day'), parts: { tile: { edge: 'red' } } })).toBe(400);
});

test('a look that draws its parts is worn by the board, its windows and a tile in full screen', async ({ world }) => {
  const look = ownLook('desktop-1993');
  const { page, runner } = await world.user('oldpc', { files: () => files({ look: look.name, background: { kind: 'none' } }, look.files), viewport: { width: 1440, height: 900 } });
  await runner.connect();
  await page.goto('/');
  const bar = tile(page).locator('.tile-bar');
  await expect.poll(() => style(bar, 'background-color')).toBe('rgb(0, 0, 128)');
  expect(await style(bar.locator('.tile-title'), 'color')).toBe('rgb(255, 255, 255)');
  // The tile's menu stands left of its title, and the other buttons right of it, without a pointer over it.
  const [menu, title, full] = await Promise.all(['.tile-menu-button', '.tile-title', '.tile-full-open'].map((button) => bar.locator(button).boundingBox()));
  expect(menu!.x).toBeLessThan(title!.x);
  expect(full!.x).toBeGreaterThan(title!.x + title!.width - 1);
  await page.goto('/widget/echo?full');
  const sheet = page.locator('dialog.tile-sheet[data-full]');
  await expect(sheet).toBeVisible();
  expect(await style(sheet, 'padding-top')).toBe('5px');
  await expect.poll(async () => (await sheet.boundingBox())!.width).toBe(1440);
});

const CSS = { page: '@media (min-width: 1px) { .board-title { --quoted: "a;b"; letter-spacing: 7px } }', tiles: 'body { letter-spacing: 5px }' };

test('CSS of one\'s own is tried on the board, kept or given back, out while a window is open, and nobody else gets it', async ({ world, server }) => {
  const { page, runner, handle } = await world.user('owncss', { files: () => files(), viewport: { width: 1440, height: 900 } });
  await runner.connect();
  expect(await apiCall(page, server, 'PUT', '/api/me/page', { enabled: true })).toBe(200);
  await page.goto('/');
  const title = page.locator('.board-title');
  const spacing = () => style(title, 'letter-spacing');
  const inTile = () => style(frame(page, 'echo').locator('body'), 'letter-spacing');
  const usual = await spacing();
  const fold = await openAdvanced(page);
  const take = fold.getByRole('button', { name: 'Try it on the board' });
  await expect(take).toBeDisabled();
  await fold.getByLabel('For the board').fill(CSS.page);
  await fold.getByLabel('Inside your own tiles').fill(CSS.tiles);
  expect(await spacing()).toBe(usual);
  await take.click();

  const strip = page.locator('.trying-look');
  await expect(strip).toContainText('You are trying your own CSS.');
  await expect.poll(spacing).toBe('7px');
  await expect.poll(inTile).toBe('5px');
  expect(themeOf(runner)).not.toHaveProperty('css');
  // Back in the settings it is off the board, and still where it was written.
  await strip.getByRole('button', { name: 'Back', exact: true }).click();
  const back = page.locator('details.look-advanced');
  await expect(back.getByLabel('For the board')).toHaveValue(CSS.page);
  await expect.poll(spacing).toBe(usual);
  await back.getByRole('button', { name: 'Try it on the board' }).click();
  await strip.getByRole('button', { name: 'Use this look' }).click();
  await expect.poll(() => themeOf(runner).css).toEqual(CSS);
  await expect(strip).toHaveCount(0);

  // It is the board's from now on, without a word of it in what others see.
  await page.reload();
  await expect.poll(spacing).toBe('7px');
  await expect.poll(inTile).toBe('5px');
  const visitor = await world.anonymous();
  const sent = visitor.waitForResponse((response) => response.url().includes(`/api/pages/${handle}`));
  await visitor.goto(`/${handle}`);
  expect(await (await sent).text()).not.toContain('letter-spacing');

  // A window over the board is drawn without it; an opened tile is a part of the board.
  await page.goto('/widget/echo');
  await expect(page.locator('dialog.tile-sheet')).toBeVisible();
  await expect.poll(spacing).toBe('7px');
  await page.goto('/');
  const settings = await openAdvanced(page);
  await expect.poll(spacing).toBe(usual);
  await settings.getByRole('button', { name: 'Take it off' }).click();
  await expect.poll(() => themeOf(runner)).not.toHaveProperty('css');
});

test('CSS that hides the way to the settings goes by itself, and a line says so', async ({ world }) => {
  const { page, runner } = await world.user('hidden', { files: () => files({ css: { page: '.account { display: none } .board-title { letter-spacing: 7px }' } }), viewport: { width: 1440, height: 900 } });
  await runner.connect();
  await page.goto('/');
  const line = page.getByRole('status').filter({ hasText: 'Your own CSS hides the way to the settings' });
  await expect(line).toBeVisible();
  await expect(page.locator('.account > button')).toBeVisible();
  await line.getByRole('button', { name: 'Look at it' }).click();
  await expect(page.locator('details.look-advanced')).toBeAttached();
});

test('CSS of one\'s own is out while a card in the chat waits for a yes', async ({ world }) => {
  const onRun = async (run: Trigger & { run: string }, runner: Parameters<NonNullable<Parameters<typeof claudeReady>[2]>['onRun'] & object>[1]) => {
    await runner.asAgent(run, 'POST', `/api/workspace/runs/${run.run}/settings`, { set: { 'thinking.assistant': 'low' } });
    await runner.runEvents(run.run, [{ type: 'end', ok: true, text: 'I suggest this.', error: null, commit: null }]);
  };
  const { page } = await claudeReady(world, 'cssask', { files: () => files({ css: CSS }), viewport: { width: 1440, height: 900 }, onRun });
  await page.goto('/?chat=assistant');
  const spacing = () => style(page.locator('.board-title'), 'letter-spacing');
  await expect.poll(spacing).toBe('7px');
  const input = page.getByLabel('Message to the assistant');
  await input.fill('Think less');
  await input.press('Enter');
  const card = page.getByTestId('asked-settings');
  await expect(card.getByRole('button', { name: 'No', exact: true })).toBeVisible();
  await expect.poll(spacing).not.toBe('7px');
  await card.getByRole('button', { name: 'No', exact: true }).click();
  await expect.poll(spacing).toBe('7px');
});

test('on a phone everything under "Advanced looks" fits and can be pressed, in German too', async ({ world, server }) => {
  const { page, runner } = await world.user('advphone', { files: () => files({ parts: { tile: { edge: [{ width: 3, colour: 'fg' }] } } }), viewport: { width: 360, height: 780 }, touch: true });
  await runner.connect();
  expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  await page.goto('/settings/look');
  const fold = page.locator('details.look-advanced');
  await expect(fold.locator('> summary')).toHaveText('Looks für Fortgeschrittene');
  await fold.locator('> summary').tap();
  await expect(fold.getByRole('radio', { name: 'Kräftig' })).toBeChecked();
  for (const control of [fold.locator('.look-colour').first(), fold.getByRole('button', { name: 'Auf dem Board ausprobieren' })]) expect((await tapArea(control)).height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});
