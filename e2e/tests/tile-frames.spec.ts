// How large a tile's frame is on a board, in every look: a builder sees its tile in frames of the same size
// (`bin/board see`), which the workspace works out for itself. Its own test holds it to the file that is compared here.
// After a change of a look's sizes, run this with WRITE_FRAMES=1, which writes that file, and then correct
// crates/runner/src/see/frames.rs.

import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { themeBase } from '../../shell/src/shared/theme.ts';
import { THEME_STYLES, type ThemeStyle } from '../../shell/src/shared/theme-file.ts';
import { ROOT } from '../support/hub.ts';
import { claudeReady, expect, test } from '../support/server.ts';

const FRAMES = path.join(ROOT, 'crates/runner/src/see/frames.json');
/** With a page that is longer than any frame. In a list the first two stand open. The third opens wide. */
const TILES = { first: [0, 0, 3, 3], second: [3, 0, 6, 2], wide: [0, 3, 12, 2], high: [0, 5, 4, 5] } as const;
const opensOf = (name: string) => (name === 'wide' ? { opens: 'wide' as const } : {});
const LONG = '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div style="height: 3000px; background: #ccc"></div></body></html>';
/** The looks in which the spacing is the person's own, with a bar or an edge of their own. */
const COMPACT: ThemeStyle[] = ['calm', 'atelier', 'day', 'contrast', 'leaf'];

type Size = [width: number, height: number];
type Measured = Record<string, { w: number; h: number; opens?: 'wide'; frames: Record<string, Size> }[]>;

const sizeOf = (page: Page, name: string): Promise<Size> =>
  page.locator(`iframe[title="${name}"]`).first().evaluate((frame) => {
    const { width, height } = frame.getBoundingClientRect();
    return [width, height].map((side) => Math.round(side * 10) / 10) as Size;
  });

test('a tile has the frames in which its builder sees it', async ({ world, server, browser }) => {
  test.setTimeout(150_000);
  const looks = [...THEME_STYLES.map((style) => [style, 'comfortable'] as const), ...COMPACT.map((style) => [style, 'compact'] as const)];
  const board = (style: ThemeStyle, density: 'comfortable' | 'compact') => ({
    'theme.json': JSON.stringify({ ...themeBase(style), density }),
    'board.json': JSON.stringify({ version: 1, title: 'Frames', pinned: Object.entries(TILES).map(([widget, [x, y, w, h]]) => ({ widget, x, y, w, h })) }),
    ...Object.fromEntries(Object.keys(TILES).flatMap((name) => [[`widgets/${name}/index.html`, LONG], [`widgets/${name}/widget.json`, JSON.stringify({ version: 1, title: name, ...opensOf(name) })]])),
  });
  const { page, runner } = await claudeReady(world, 'frames', { files: () => board('calm', 'comfortable') });
  const session = await page.context().storageState();
  const [computer, phone] = await Promise.all(
    ([[1280, 800, false], [360, 720, true]] as const).map(async ([width, height, touch]) => {
      const context = await browser.newContext({ baseURL: server.url, storageState: session, viewport: { width, height }, isMobile: touch, hasTouch: touch });
      return context.newPage();
    }),
  );

  const measured: Measured = {};
  for (const [style, density] of looks) {
    await runner.edit(board(style, density));
    const tiles = Object.entries(TILES).map(([name, [, , w, h]]) => ({ name, w, h, frames: {} as Record<string, Size> }));
    for (const [device, shown] of [['Computer', computer!], ['Phone', phone!]] as const) {
      await shown.goto('/');
      await expect(shown.locator('html')).toHaveAttribute('data-style', style);
      await expect(shown.locator('html')).toHaveAttribute('data-density', density);
      for (const { name, frames } of tiles) {
        const isLine = style === 'lines' && !['first', 'second'].includes(name);
        await shown.locator(`iframe[title="${name}"]`).first().waitFor({ state: 'attached' });
        frames[`${device}, ${isLine ? 'as a line' : 'on the board'}`] = await sizeOf(shown, name);
      }
      for (const { name, frames } of tiles.filter(({ name }) => name === 'first' || name === 'wide')) {
        await shown.goto(`/widget/${name}`);
        const opened = shown.locator('iframe[src*="view=open"]');
        await opened.waitFor();
        // The sheet comes up from below, at its size.
        frames[`${device}, opened`] = await opened.evaluate((frame) => [(frame as HTMLElement).offsetWidth, (frame as HTMLElement).offsetHeight]);
      }
    }
    measured[density === 'compact' ? `${style}, compact` : style] = tiles.map(({ name, w, h, frames }) => ({ w, h, ...opensOf(name), frames }));
  }
  if (process.env.WRITE_FRAMES) fs.writeFileSync(FRAMES, `{\n${Object.entries(measured).map(([look, tiles]) => `  ${JSON.stringify(look)}: [\n${tiles.map((tile) => `    ${JSON.stringify(tile)}`).join(',\n')}\n  ]`).join(',\n')}\n}\n`);
  expect(measured).toEqual(JSON.parse(fs.readFileSync(FRAMES, 'utf8')));
});
