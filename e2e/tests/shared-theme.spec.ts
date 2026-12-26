// What a widget of another account gets of the look of the person who sees it: their light or dark,
// their style and their text size, and of everything else the style's own, in its document from the
// hub and in what the page tells it, so that the accent, radius, font or colour plate the person
// chose cannot tell its owner who looks. The person's own widgets get their whole look.

import type { Page } from '@playwright/test';
import { resolveTheme, themeBase } from '../../shell/src/shared/theme.ts';
import type { ThemeFile } from '../../shell/src/shared/theme-file.ts';
import { apiCall, boardFiles, expect, frame, test } from '../support/server.ts';

/** A CSS variable as a widget's own document sees it. */
async function variable(page: Page, widget: string, name: string): Promise<string> {
  return frame(page, widget)
    .locator('html')
    .evaluate((html, variable) => getComputedStyle(html).getPropertyValue(variable).trim(), name);
}

test('another account\'s widget shows the person\'s light or dark, style and text size, and the style\'s own accent and radius; their own widget shows theirs', async ({ world, server }) => {
  const alice = await world.user('own', { name: 'Ada Example' });
  const look: ThemeFile = { ...themeBase('soft'), mode: 'light', fontSize: 'large', accent: '#12ab34', radius: 3, font: 'mono' };
  const bob = await world.user('see', {
    name: 'Bob Example',
    files: () => {
      const files = boardFiles(1);
      const board = JSON.parse(files['board.json']!) as { pinned: unknown[] };
      board.pinned.push({ widget: `@${alice.handle}/echo`, x: 0, y: 4, w: 4, h: 2 });
      return { ...files, 'board.json': JSON.stringify(board), 'theme.json': JSON.stringify(look) };
    },
  });
  const list = (await (await alice.page.request.post('/api/lists', { headers: { origin: server.url }, data: { name: 'Family' } })).json()) as { id: string };
  expect(await apiCall(alice.page, server, 'PUT', `/api/lists/${list.id}/members/${bob.handle}`)).toBe(200);
  expect(await apiCall(alice.page, server, 'PUT', '/api/shares/echo', { lists: [{ id: list.id, access: 'view' }], instance: false })).toBe(200);

  await bob.page.goto('/');
  const ref = `@${alice.handle}/echo`;
  await expect(frame(bob.page, ref).locator('body')).toBeAttached();
  const his = resolveTheme(look, false);
  const given = resolveTheme({ ...themeBase('soft'), mode: 'light', fontSize: 'large' }, false);
  expect(given.accent).not.toBe(his.accent);
  // His own widget: his accent and radius.
  await expect.poll(() => variable(bob.page, 'echo', '--board-accent')).toBe(his.accent);
  expect(await variable(bob.page, 'echo', '--board-radius')).toBe('3px');
  // Alice's: soft's own, in his light and his text size.
  await expect.poll(() => variable(bob.page, ref, '--board-accent')).toBe(given.accent);
  expect(await variable(bob.page, ref, '--board-radius')).toBe(`${given.radius}px`);
  expect(await variable(bob.page, ref, '--board-bg')).toBe(given.bg);
  expect(await frame(bob.page, ref).locator('html').evaluate(() => (window as unknown as { board: { theme: { style: string; fontSize: string; mode: string } } }).board.theme)).toMatchObject({
    style: 'soft',
    fontSize: 'large',
    mode: 'light',
  });
});
