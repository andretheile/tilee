// Another account's widget is put to use with a press on its tile first ("Press to use"); the tests
// do it as a person does.

import { expect, type Locator } from '@playwright/test';

/**
 * Until the tile keeps its place and its size for a moment: a page that has just opened gives each tile the height of what
 * is in it as that comes, and a press in between lands on what has moved there.
 */
async function standsStill(tile: Locator): Promise<void> {
  let before: unknown;
  await expect
    .poll(
      async () => {
        const [was, now] = [before, JSON.stringify(await tile.boundingBox())];
        before = now;
        return now === was;
      },
      { intervals: [250] },
    )
    .toBe(true);
}

/**
 * Another account's widget on `tile`: the press on its tile that puts it to use, unless it is in use
 * already. It ends within seconds when the tile has no such layer (a widget of one's own, a tile not
 * shown), not at the test's timeout.
 */
export async function putToUse(tile: Locator): Promise<void> {
  const cover = tile.locator('.frame-cover').first();
  if ((await cover.getAttribute('aria-pressed', { timeout: 15_000 })) === 'true') return;
  await tile.hover({ timeout: 15_000 });
  await standsStill(tile);
  await cover.click({ timeout: 15_000 });
  await expect(cover).toHaveAttribute('aria-pressed', 'true');
}
