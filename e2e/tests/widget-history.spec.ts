// A widget's own history in the browser: "History" in a tile's menu with that
// widget's versions, the current one marked, and a restore that asks first and says when a version
// expects its data in another form; in the board's history, which widgets each commit changed, and
// "Removed tiles" with "Bring back". Once in German, once at phone width, and with the keyboard
// alone. A fake runner (support/fake-runner.ts) plays the workspace, as the real runner reports.

import type { Page } from '@playwright/test';
import { de } from '../../shell/src/i18n/de.ts';
import type { Files } from '../support/fake-runner.ts';
import { boardFiles, expect, frame, pinned, test } from '../support/server.ts';

const catalog: Record<string, string> = de;
/** The German of a sentence of the page, with its values. */
function G(key: string, values: Record<string, string> = {}): string {
  const german = catalog[key];
  if (german === undefined) throw new Error(`no German for ${JSON.stringify(key)}`);
  return german.replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? `{${name}}`);
}

const hour = 3600_000;
const ago = (hours: number) => new Date(Date.now() - hours * hour).toISOString();

/** boardFiles, with the version widget's data version. */
function files(version: number, dataVersion: number, overrides: Files = {}): Files {
  const base = boardFiles(version);
  return { ...base, 'widgets/version/widget.json': JSON.stringify({ version: 1, title: 'Version', size: { w: 4, h: 2 }, dataVersion }), ...overrides };
}

/** Three versions of the version widget, and a commit of the echo widget alone between them. */
async function history(runner: import('../support/fake-runner.ts').FakeRunner) {
  runner.commits = [];
  const first = await runner.commit('Initial board', files(1, 1), ago(72), 'Board setup');
  const echo = await runner.commit('Change the echo widget', files(1, 1, { 'widgets/echo/index.html': '<!doctype html><p id="value">changed</p>' }), ago(48));
  const second = await runner.commit('Show version 2', { ...echo.files, ...files(2, 2), 'widgets/echo/index.html': echo.files['widgets/echo/index.html']! }, ago(2));
  const third = await runner.commit('Show version 3', { ...second.files, 'widgets/version/index.html': files(3, 2)['widgets/version/index.html']! });
  return { first, echo, second, third };
}

async function openWidgetHistory(page: Page, title: string, more = `More for ${title}`, item = 'History') {
  await page.locator(pinned(title.toLowerCase())).getByRole('button', { name: more }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

test('a tile\'s History lists that widget\'s versions, and restores one after asking: only its folder changes', async ({ world }) => {
  const { runner, page } = await world.user('wh', { answerDelayMs: 700 });
  const { first, second, third } = await history(runner);
  await page.goto('/');
  await expect(frame(page, 'version').locator('#version')).toHaveText('version 3');
  await runner.connect();
  await expect(page.locator('.ws-offline')).toHaveCount(0);

  await openWidgetHistory(page, 'Version');
  const dialog = page.getByRole('dialog', { name: 'History of “Version”' });
  await expect(dialog).toBeVisible();
  // The commits that changed widgets/version/, not the one of the echo widget alone.
  await expect(dialog.locator('.commit-message')).toHaveText(['Show version 3', 'Show version 2', 'Initial board']);
  await expect(dialog.locator('.commit-meta time')).toHaveText(['just now', '2 hours ago', '3 days ago']);
  await expect(dialog.locator('[data-current] .commit-message')).toHaveText('Show version 3');
  await expect(dialog.locator('[data-current] .badge')).toHaveText('Current');
  await expect(dialog.locator(`[data-sha="${third.sha}"]`).getByRole('button', { name: /^Restore/ })).toHaveCount(0);

  // Version 2 has the data version of now: no sentence about the data.
  const v2 = dialog.locator(`[data-sha="${second.sha}"]`);
  await v2.hover();
  await v2.getByRole('button', { name: /^Restore the version from/ }).click();
  await expect(v2.getByText('Restore “Version” to this version? The current version stays in the history.')).toBeVisible();
  await expect(v2.getByTestId('data-version-note')).toHaveCount(0);
  await v2.getByRole('button', { name: 'Cancel' }).click();

  // The first version expects its data in an older form, and says so before restoring.
  const oldest = dialog.locator(`[data-sha="${first.sha}"]`);
  await oldest.hover();
  await oldest.getByRole('button', { name: /^Restore the version from/ }).click();
  await expect(oldest.getByTestId('data-version-note')).toHaveText(
    'This version expects its data in an older form (version 1, now 2). It may not show your current data correctly.',
  );
  await oldest.getByRole('button', { name: 'Restore this version' }).click();
  await expect(oldest.getByText('Restoring…')).toBeVisible();

  // One new version on top, the widget back at version 1, and nothing else changed: the board's
  // title is version 3's, and the echo widget keeps its change.
  await expect(dialog.locator('[data-current] .commit-message')).toHaveText(new RegExp(`^Restore Version from \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d UTC \\(${first.sha.slice(0, 7)}\\)$`));
  await expect(dialog.locator('.commit')).toHaveCount(4);
  await expect(dialog.getByText(/^Restored the version from/)).toBeVisible();
  expect(runner.received.filter((t) => t.type === 'restore')).toEqual([{ id: expect.any(String), type: 'restore', sha: first.sha, widget: 'version' }]);
  const head = runner.head!.files;
  expect(head['widgets/version/index.html']).toBe(first.files['widgets/version/index.html']);
  expect(head['widgets/version/widget.json']).toBe(first.files['widgets/version/widget.json']);
  expect(head['widgets/echo/index.html']).toBe(third.files['widgets/echo/index.html']);
  expect(head['board.json']).toBe(third.files['board.json']);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(frame(page, 'version').locator('#version')).toHaveText('version 1');
  await expect(page.locator('.board-title')).toHaveText('Snapshot board 2');

  // The restore can be undone like any version: the one before it is there to restore.
  await openWidgetHistory(page, 'Version');
  await expect(dialog.locator(`[data-sha="${third.sha}"]`).getByRole('button', { name: /^Restore the version from/ })).toBeAttached();
});

test('the board\'s history shows which widgets each commit changed, and brings a removed widget back', async ({ world }) => {
  const { runner, page } = await world.user('wb', { answerDelayMs: 700 });
  const { first, echo } = await history(runner);
  const before = runner.head!.files;
  const board = JSON.parse(before['board.json']!) as { pinned: { widget: string }[] };
  const without = Object.fromEntries(Object.entries(before).filter(([p]) => !p.startsWith('widgets/linker/')));
  without['board.json'] = JSON.stringify({ ...board, pinned: board.pinned.filter((t) => t.widget !== 'linker') });
  const removal = await runner.commit('Remove the linker', without);
  await page.goto('/');
  await expect(page.locator(pinned('linker'))).toHaveCount(0);

  await page.getByRole('button', { name: 'History' }).click();
  const panel = page.getByRole('complementary', { name: 'History' });
  await expect(panel.locator('.commit-message')).toHaveText(['Remove the linker', 'Show version 3', 'Show version 2', 'Change the echo widget', 'Initial board']);
  await expect(panel.locator(`[data-sha="${echo.sha}"] [data-testid="commit-widgets"]`)).toHaveText('Changed: Echo');
  await expect(panel.locator(`[data-sha="${removal.sha}"] [data-testid="commit-widgets"]`)).toHaveText('Changed: Linker');
  await expect(panel.locator(`[data-sha="${first.sha}"] [data-testid="commit-widgets"]`)).toHaveText('Changed: Echo, Linker, Version, Weather');

  // Removed widgets: offline it cannot come back yet.
  await expect(panel.getByRole('heading', { name: 'Removed tiles' })).toBeVisible();
  const row = panel.locator('.removed-widget[data-widget="linker"]');
  await expect(row.locator('.removed-widget-title')).toHaveText('Linker');
  await expect(row).toContainText('Removed just now · Remove the linker');
  await expect(row.getByRole('button', { name: 'Bring back “Linker”' })).toBeDisabled();
  await runner.connect();
  await expect(row.getByRole('button', { name: 'Bring back “Linker”' })).toBeEnabled();
  await row.getByRole('button', { name: 'Bring back “Linker”' }).click();
  await expect(row.getByText('Bringing back…')).toBeVisible();

  // Its folder from the last commit that had it, its tile in the first free spot; the list loads again.
  await expect(panel.getByText('“Linker” is back on your board.')).toBeVisible();
  await expect(panel.locator('.removed-widget')).toHaveCount(0);
  await expect(panel.locator('[data-current] .commit-message')).toHaveText(/^Restore Linker from .* \([0-9a-f]{7}\)$/);
  await expect(panel.locator('[data-current] [data-testid="commit-widgets"]')).toHaveText('Changed: Linker');
  expect(runner.received.filter((t) => t.type === 'restore')).toEqual([{ id: expect.any(String), type: 'restore', sha: removal.sha, widget: 'linker' }]);
  await expect(page.locator(pinned('linker'))).toBeVisible();
  const placed = (JSON.parse(runner.head!.files['board.json']!) as { pinned: { widget: string }[] }).pinned.at(-1);
  expect(placed).toEqual({ widget: 'linker', x: 0, y: 2, w: 4, h: 2 });
});

test('a failed restore says why, as the board\'s restore does', async ({ world }) => {
  const { runner, page } = await world.user('wf', {
    onWidgetRestore: async () => ({ ok: false, message: 'a change arrived meanwhile; nothing was restored' }),
  });
  const { first } = await history(runner);
  await runner.connect();
  await page.goto('/');
  await openWidgetHistory(page, 'Version');
  const dialog = page.getByRole('dialog', { name: 'History of “Version”' });
  const oldest = dialog.locator(`[data-sha="${first.sha}"]`);
  await oldest.hover();
  await oldest.getByRole('button', { name: /^Restore the version from/ }).click();
  await oldest.getByRole('button', { name: 'Restore this version' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(/^Could not restore the version from .+: a change arrived meanwhile; nothing was restored$/);
  await expect(dialog.locator('.commit')).toHaveCount(3);
});

test('with the keyboard alone: the menu, the list, asking, cancelling and restoring', async ({ world }) => {
  const { runner, page } = await world.user('wk', { answerDelayMs: 300 });
  const { first, second } = await history(runner);
  await runner.connect();
  await page.goto('/');
  await expect(frame(page, 'version').locator('#version')).toHaveText('version 3');

  await page.locator(pinned('version')).getByRole('button', { name: 'More for Version' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'History' })).toBeFocused();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'History of “Version”' });
  await expect(dialog).toBeVisible();

  // Tab reaches each version's Restore button, which shows when it has the focus.
  const restoreSecond = dialog.locator(`[data-sha="${second.sha}"] .commit-restore`);
  for (let i = 0; i < 6 && !(await restoreSecond.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(restoreSecond).toBeFocused();
  await expect(restoreSecond).toHaveCSS('opacity', '1');
  await page.keyboard.press('Enter');
  // The question takes the focus; Cancel gives it back to the version's button.
  await expect(dialog.locator(`[data-sha="${second.sha}"]`).getByRole('button', { name: 'Restore this version' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.locator(`[data-sha="${second.sha}"]`).getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(restoreSecond).toBeFocused();

  const restoreFirst = dialog.locator(`[data-sha="${first.sha}"] .commit-restore`);
  await page.keyboard.press('Tab');
  await expect(restoreFirst).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(dialog.locator('[data-current] .commit-message')).toHaveText(/^Restore Version from /);
  // Escape closes the dialog, and the focus goes back to the tile's menu button.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(pinned('version')).getByRole('button', { name: 'More for Version' })).toBeFocused();
  await expect(frame(page, 'version').locator('#version')).toHaveText('version 1');
});

test('in German: the tile\'s History, the question with the data version, and Removed widgets', async ({ world }) => {
  const { runner, page } = await world.user('wg');
  const { first } = await history(runner);
  const before = runner.head!.files;
  const without = Object.fromEntries(Object.entries(before).filter(([p]) => !p.startsWith('widgets/weather/')));
  await runner.commit('Remove the weather', without);
  await runner.connect();
  const origin = new URL(runner.hubUrl).origin;
  expect((await page.request.fetch('/api/me', { method: 'PUT', headers: { origin }, data: { language: 'de' } })).status()).toBe(200);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');

  await openWidgetHistory(page, 'Version', 'Mehr zu Version', G('History'));
  const dialog = page.getByRole('dialog', { name: G('History of “{title}”', { title: 'Version' }) });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-current] .badge')).toHaveText(G('Current#version'));
  await expect(dialog.locator('.commit-meta time').last()).toHaveText('vor 3 Tagen');
  const oldest = dialog.locator(`[data-sha="${first.sha}"]`);
  await oldest.hover();
  await oldest.getByRole('button', { name: /^Die Version vom .+ wiederherstellen$/ }).click();
  await expect(oldest.getByText(G('Restore “{title}” to this version? The current version stays in the history.', { title: 'Version' }))).toBeVisible();
  await expect(oldest.getByTestId('data-version-note')).toHaveText(
    G('This version expects its data in an older form (version {version}, now {now}). It may not show your current data correctly.', { version: '1', now: '2' }),
  );
  await oldest.getByRole('button', { name: G('Restore this version') }).click();
  await expect(dialog.getByText(/^Die Version vom .+ ist wiederhergestellt\.$/)).toBeVisible();
  await dialog.getByRole('button', { name: G('Done') }).click();

  await page.getByRole('button', { name: G('History') }).click();
  const panel = page.locator('#history-panel');
  await expect(panel.getByRole('heading', { name: G('Removed tiles') })).toBeVisible();
  await expect(panel.locator('.removed-widget[data-widget="weather"]')).toContainText(`${G('Removed {when}', { when: 'gerade eben' })}`);
  await expect(panel.locator('[data-current] [data-testid="commit-widgets"]')).toHaveText(G('Changed: {list}', { list: 'Version' }));
  await panel.getByRole('button', { name: G('Bring back “{title}”', { title: 'Weather' }) }).click();
  await expect(panel.getByText(G('“{title}” is back on your board.', { title: 'Weather' }))).toBeVisible();
});

test('at phone width the History is a sheet on the screen, nothing scrolls sideways, and its buttons take a finger', async ({ world }) => {
  const { runner, page } = await world.user('wp', { viewport: { width: 360, height: 640 }, touch: true });
  const { first } = await history(runner);
  await runner.connect();
  await page.goto('/');
  await expect(frame(page, 'version').locator('#version')).toHaveText('version 3');
  await page.locator(pinned('version')).getByRole('button', { name: 'More for Version' }).tap();
  await page.getByRole('menuitem', { name: 'History' }).tap();
  const dialog = page.getByRole('dialog', { name: 'History of “Version”' });
  await expect(dialog).toBeVisible();
  // Once its opening has ended: a dialog opens from scale(0.99) (styles.css, dialog-in), so a box
  // read in its last moments is a fraction smaller than the box itself (a button of 40 pixels was
  // read as 39.997). Then it is a sheet at the foot of the screen, as wide as the screen.
  await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime ?? Infinity)).map((a) => a.finished)));
  await expect.poll(async () => { const b = (await dialog.boundingBox())!; return Math.round(b.y + b.height); }).toBe(640);
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(360.5);
  const restore = dialog.locator(`[data-sha="${first.sha}"] .commit-restore`);
  // No hover on a touch screen: the button is there to see.
  await expect(restore).toHaveCSS('opacity', '1');
  const r = (await restore.boundingBox())!;
  expect(r.height).toBeGreaterThanOrEqual(40);
  expect(r.x + r.width).toBeLessThanOrEqual(360.5);
  await restore.tap();
  await expect(dialog.getByTestId('data-version-note')).toBeVisible();
  for (const button of await dialog.locator('.commit-confirm button').all()) {
    const b = (await button.boundingBox())!;
    expect(b.height).toBeGreaterThanOrEqual(44);
    expect(b.x + b.width).toBeLessThanOrEqual(360.5);
  }
  expect(await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth)).toBeLessThanOrEqual(0);
  await dialog.getByRole('button', { name: 'Restore this version' }).tap();
  await expect(dialog.locator('[data-current] .commit-message')).toHaveText(/^Restore Version from /);
});
