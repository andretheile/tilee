// Lite drawing for slow devices (shell/src/parts/lite.ts, lite.css), in the browser: `?lite=1` keeps it in
// this browser and `?lite=0` drops it; in lite a board with a background and translucent tiles has
// neither, nothing blurred and no soft shadow, in the shell and in a tile's own page; every mark
// stays (the chosen accent's ring, a field's focus line, the visitors' filled "Sign up"); the Look
// setting "Drawing" switches it, in English and German; and theme.json is never written by any of it.

import type { Locator, Page } from '@playwright/test';
import { newBrowserContext, startMailHub } from '../support/mail.ts';
import { openSetting, readHint } from '../support/menu.ts';
import { G } from '../support/german.ts';
import { boardFiles, expect, frame, pinned, test, type World } from '../support/server.ts';

/** A user whose board has the given look, open in the browser with its workspace connected. */
async function ready(world: World, prefix: string, theme: object) {
  const user = await world.user(prefix, { name: 'Ada Example', files: () => ({ ...boardFiles(1), 'theme.json': JSON.stringify({ version: 1, ...theme }) }) });
  await user.runner.connect();
  await user.page.emulateMedia({ colorScheme: 'light' });
  return user;
}

async function board(page: Page, address: string) {
  await page.goto(address);
  await expect(frame(page, 'echo').locator('#value')).toBeAttached();
}

const css = (locator: Locator, property: string) => locator.evaluate((element, name) => getComputedStyle(element).getPropertyValue(name).trim(), property);

/** The blur of each shadow in a computed box-shadow: "none" has none. */
function blurs(shadow: string): number[] {
  if (shadow === 'none') return [];
  const withoutColours = shadow.replace(/(rgba?|color)\([^)]*\)/g, '');
  return withoutColours.split(',').map((part) => Number.parseFloat(part.match(/-?[\d.]+px/g)?.[2] ?? '0'));
}

const boardEdits = (runner: { received: { type: string }[] }) => runner.received.filter((trigger) => trigger.type === 'board-edit');

test('?lite=1 keeps lite in this browser: no background, solid tiles without blur or soft shadow, also in a tile; ?lite=0 drops it; theme.json stays', async ({ world }) => {
  const { page, runner } = await ready(world, 'lite', { style: 'calm', background: { kind: 'gradient', preset: 'mist' }, tileOpacity: 0.6 });
  const root = page.locator('html');
  const tile = page.locator(`${pinned('echo')}.tile`);
  const tilePage = frame(page, 'echo').locator('html');

  // Without lite the board has its background and translucent, blurred tiles.
  await board(page, '/');
  await expect(page.locator('.board-backdrop')).toBeAttached();
  await expect(root).toHaveAttribute('data-translucent', '');
  expect(await css(tile, 'backdrop-filter')).not.toBe('none');

  await board(page, '/?lite=1');
  await expect(root).toHaveAttribute('data-lite', '');
  // It stays for a load without the parameter.
  await board(page, '/');
  await expect(root).toHaveAttribute('data-lite', '');
  await expect(page.locator('.board-backdrop')).toHaveCount(0);
  await expect(root).not.toHaveAttribute('data-translucent');
  await expect(root).not.toHaveAttribute('data-backdrop');
  expect(await css(tile, 'backdrop-filter')).toBe('none');
  expect(blurs(await css(tile, 'box-shadow')).every((blur) => blur === 0)).toBe(true);
  // The tile's own page: no shadow, no glow, its surface solid and the shell's.
  await expect.poll(() => css(tilePage, '--board-shadow')).toBe('0 0 0 0 transparent');
  expect(await css(tilePage, '--board-glow')).toBe('none');
  const surface = await css(root, '--board-surface');
  expect(surface).toMatch(/^#[0-9a-f]{6}$/);
  expect(await css(tilePage, '--board-surface')).toBe(surface);
  // At rest the tile's page stands still (tile-base.spec.ts); opened, it moves as it says.
  await expect(tilePage).toHaveAttribute('data-still', '');
  await page.goto('/widget/echo');
  const opened = page.frameLocator('iframe[src*="view=open"]').locator('html');
  await expect(opened).toHaveAttribute('data-view', 'open');
  await expect(opened).not.toHaveAttribute('data-still');
  await board(page, '/');
  // The bar at rest stays without a background of its own.
  expect(await css(page.locator('.board-bar'), 'background-color')).toBe('rgba(0, 0, 0, 0)');

  await board(page, '/?lite=0');
  await expect(root).not.toHaveAttribute('data-lite');
  await board(page, '/');
  await expect(root).not.toHaveAttribute('data-lite');
  await expect(page.locator('.board-backdrop')).toBeAttached();
  await expect(root).toHaveAttribute('data-translucent', '');
  await expect(tilePage).not.toHaveAttribute('data-still');

  // None of it was the board's: the workspace was never asked to write its look.
  expect(boardEdits(runner)).toEqual([]);
});

test('in lite the marks stay: the bar at rest is the page, the chosen accent has its ring, a focused field its line', async ({ world }) => {
  const { page } = await ready(world, 'litm', { style: 'paper' });
  await board(page, '/?lite=1');
  await expect(page.locator('html')).toHaveAttribute('data-style', 'paper');
  expect(await css(page.locator('.board-bar'), 'background-color')).toBe('rgba(0, 0, 0, 0)');

  const dialog = await openSetting(page, 'Look');
  const chosen = dialog.locator('.accent-swatch[aria-checked="true"]');
  await expect(chosen).toHaveCount(1);
  expect(await css(chosen, 'box-shadow')).toMatch(/0px 0px 0px 2px$/);
  const line = await dialog.evaluate((element) => {
    const input = document.createElement('input');
    input.className = 'input';
    element.append(input);
    input.focus();
    const shadow = getComputedStyle(input).boxShadow;
    input.remove();
    return shadow;
  });
  expect(line).toMatch(/0px 0px 0px [1-3]px/);
});

test('"Drawing" in the Look settings switches lite on and off, loading the page again, and shows which; German in German', async ({ world }) => {
  const { page, runner } = await ready(world, 'lits', { style: 'calm' });
  await board(page, '/');
  let dialog = await openSetting(page, 'Look');
  let drawing = dialog.getByRole('radiogroup', { name: 'Drawing' });
  await expect(drawing.getByRole('radio', { name: 'Full' })).toBeChecked();
  expect(await readHint(dialog, 'Drawing')).toBe('Lite leaves out the background, blur, shadows and animations, and loads a tile only when it comes into view. It is for slow devices. This browser remembers it.');

  await drawing.getByText('Lite', { exact: true }).click();
  await page.waitForURL(/[?&]lite=1/);
  await expect(page.locator('html')).toHaveAttribute('data-lite', '');
  dialog = page.locator('dialog.settings-dialog');
  await expect(dialog).toBeVisible();
  drawing = dialog.getByRole('radiogroup', { name: 'Drawing' });
  await expect(drawing.getByRole('radio', { name: 'Lite' })).toBeChecked();

  // In German.
  await openSetting(page, 'Language');
  await dialog.getByTestId('language-choice').getByText('Deutsch').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await openSetting(page, G('Look'));
  drawing = dialog.getByRole('radiogroup', { name: G('Drawing') });
  await expect(drawing.getByRole('radio', { name: G('Lite') })).toBeChecked();
  expect(await readHint(dialog, G('Drawing'), G)).toBe(G('Lite leaves out the background, blur, shadows and animations, and loads a tile only when it comes into view. It is for slow devices. This browser remembers it.'));
  await drawing.getByText(G('Full'), { exact: true }).click();
  await page.waitForURL(/[?&]lite=0/);
  await expect(page.locator('dialog.settings-dialog').getByRole('radiogroup', { name: G('Drawing') }).getByRole('radio', { name: G('Full') })).toBeChecked();
  await expect(page.locator('html')).not.toHaveAttribute('data-lite');

  expect(boardEdits(runner)).toEqual([]);
});

test('in lite the visitors\' gallery keeps the filled "Sign up"', async ({ browser }) => {
  const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto('/gallery?lite=1');
    await expect(page.locator('html')).toHaveAttribute('data-lite', '');
    const signUp = page.getByRole('link', { name: 'Sign up', exact: true });
    await expect(signUp).toBeVisible();
    const accent = await page.evaluate(() => {
      const probe = document.createElement('i');
      probe.style.color = 'var(--board-accent)';
      document.body.append(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    });
    expect(await css(signUp, 'background-color')).toBe(accent);
  } finally {
    await context.close();
    await mail.stop();
  }
});
