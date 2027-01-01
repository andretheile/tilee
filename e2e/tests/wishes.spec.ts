// "Wish for a change", in the browser: from the menu of a tile that somebody else shares, to its owner, who has their
// builder make it with one press. Until the owner gives the new version to everybody, the others have the one before; or
// the owner takes it back.

import type { Locator, Page } from '@playwright/test';
import type { FakeRunner, Trigger } from '../support/fake-runner.ts';
import { G } from '../support/german.ts';
import { openNotices, tileMenuEntry } from '../support/menu.ts';
import { apiCall, boardFiles, claudeReady, expect, pinned, test, type World } from '../support/server.ts';

const WISH = 'Show who has the key';

const page = (text: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><p id="says">${text}</p></body></html>`;

/** Ada's board: the usual one with `keys` on it, whose page says this. */
function files(says: string): Record<string, string> {
  const all = boardFiles(1);
  const board = JSON.parse(all['board.json']!) as { pinned: object[] };
  board.pinned.push({ widget: 'keys', x: 0, y: 4, w: 5, h: 5 });
  return {
    ...all,
    'board.json': JSON.stringify(board),
    'widgets/keys/index.html': page(says),
    'widgets/keys/widget.json': JSON.stringify({ version: 1, title: 'Keys', de: { title: 'Schlüssel' }, size: { w: 5, h: 5 } }),
  };
}

type Built = { runner: FakeRunner; prompts: string[]; ends: () => Promise<void> };

/** Ada's keys, which Theo may look at. Her builder makes a second version of the tile of whatever it is told, once the test says so. */
async function team(world: World, prefix: string, build = true) {
  const built: Built = { runner: undefined!, prompts: [], ends: async () => {} };
  let go = () => {};
  const said = new Promise<void>((done) => (go = done));
  const onRun = async (run: Trigger & { run: string }, runner: FakeRunner) => {
    built.prompts.push(run.prompt ?? '');
    if (build) {
      await said;
      await runner.commit('Say who has the key', files('Theo has the key'));
    }
    await runner.runEvents(run.run, [{ type: 'end', ok: true, text: 'Done.', error: null, commit: null }]);
  };
  const ada = await claudeReady(world, `${prefix}ada`, { files: () => files('The keys'), onRun });
  const ref = `@${ada.handle}/keys`;
  const board = { version: 1, title: 'Board', pinned: [{ widget: ref, x: 0, y: 0, w: 5, h: 5 }] };
  const theo = await world.user(`${prefix}theo`, { name: 'Theo Example', files: () => ({ ...boardFiles(1), 'board.json': JSON.stringify(board) }) });
  const server = { url: new URL(ada.page.url()).origin } as Parameters<typeof apiCall>[1];
  expect(await apiCall(ada.page, server, 'PUT', `/api/shares/keys/people/${theo.handle}`, { access: 'view' })).toBe(200);
  await theo.page.goto('/');
  return { ada, theo, ref, server, prompts: built.prompts, go };
}

const says = (page: Page, tile: string) => page.locator(pinned(tile)).frameLocator('iframe').locator('#says');
const waiting = (page: Page) => page.locator(pinned('keys')).getByTestId('tile-wish');
const withheld = (page: Page) => page.locator(pinned('keys')).getByTestId('tile-withheld');

/** Opens the window from the tile's menu. */
async function openWindow(page: Page, tile: string, entry = 'Wish for a change…'): Promise<Locator> {
  const window = page.getByTestId('wish-window');
  // A page that still arranges its tiles scrolls, and that closes a menu: then it is opened once more.
  await expect(async () => {
    await (await tileMenuEntry(page.locator(pinned(tile)), entry)).click({ timeout: 2_000 });
    await expect(window).toBeVisible({ timeout: 2_000 });
  }).toPass();
  return window;
}

async function wishes(page: Page, tile: string, text = WISH): Promise<Locator> {
  const window = await openWindow(page, tile);
  await window.getByLabel('What should be different?').fill(text);
  await window.getByTestId('wish-send').click();
  await expect(window.locator(`[data-state="open"]`, { hasText: text })).toBeVisible();
  return window;
}

test('somebody wishes, the owner has it built with one press, looks at it, and gives it to everybody', async ({ world }) => {
  const { ada, theo, ref, prompts, go } = await team(world, 'wi1');
  const window = await openWindow(theo.page, ref);
  await expect(window).toContainText('Ada Example decides whether to build it.');
  await expect(window.getByLabel('What should be different?')).toBeFocused();
  await expect(window.getByTestId('wish-send')).toBeDisabled();
  await window.getByLabel('What should be different?').fill('See https://example.com');
  await window.getByTestId('wish-send').click();
  await expect(window.getByRole('alert')).toHaveText('Web and e-mail addresses, @names and /commands aren’t allowed in a request.');
  await window.getByLabel('What should be different?').fill(WISH);
  await expect(window.getByRole('alert')).toHaveCount(0);
  await window.getByTestId('wish-send').click();
  await expect(window.getByRole('status')).toHaveText('Ada Example has your request. You’ll hear when it’s done.');
  await expect(window.getByLabel('What should be different?')).toHaveValue('');
  await expect(window.locator('[data-state="open"]')).toContainText('Ada Example hasn’t answered yet.');

  // It stands at Ada's tile at once. Nothing is built before she presses.
  const wish = waiting(ada.page);
  await expect(wish).toContainText('Theo Example wishes');
  await expect(wish).toContainText(WISH);
  expect(prompts).toEqual([]);
  await wish.getByRole('button', { name: 'Have it built' }).click();
  await expect(withheld(ada.page)).toContainText('Your builder has the request');
  await expect(window.locator('[data-state="taken"]')).toContainText('Ada Example is having it built.');
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain(`Theo Example has it too, and would like: “${WISH}”`);

  // The builder is done: Ada sees the new version, and Theo the one before.
  go();
  await expect(says(ada.page, 'keys')).toHaveText('Theo has the key');
  await expect(withheld(ada.page)).toContainText('Only you have the new version');
  await theo.page.reload();
  await expect(says(theo.page, ref)).toHaveText('The keys');
  const bell = await openNotices(ada.page);
  await expect(bell.locator('.notice', { hasText: 'Give the others the new version of Keys?' })).toBeVisible();
  await ada.page.keyboard.press('Escape');

  // With her yes everybody has it, and Theo hears so.
  await withheld(ada.page).getByRole('button', { name: 'Give it to everyone' }).click();
  await expect(withheld(ada.page)).toHaveCount(0);
  await expect(says(theo.page, ref)).toHaveText('Theo has the key');
  const told = (await openNotices(theo.page)).locator('.notice', { hasText: `Your request is now in Keys: ${WISH}` });
  await expect(told).toBeVisible();
});

test('the owner takes the new version back, and the wish waits again', async ({ world }) => {
  const { ada, theo, ref, go } = await team(world, 'wi2');
  await wishes(theo.page, ref);
  // From the bell, too.
  const notice = (await openNotices(ada.page)).locator('.notice', { hasText: `Theo Example has a request: ${WISH}` });
  await notice.getByRole('button', { name: 'Have it built' }).click();
  await expect(notice).toHaveCount(0);
  await ada.page.keyboard.press('Escape');
  // The builder is still at work.
  await withheld(ada.page).getByRole('button', { name: 'Let it wait again' }).click();
  await expect(withheld(ada.page).getByRole('alert')).toHaveText('The builder is still working. Try again after that.');
  go();
  await expect(says(ada.page, 'keys')).toHaveText('Theo has the key');
  await expect(async () => {
    await withheld(ada.page).getByRole('button', { name: 'Take it back' }).click({ timeout: 1_000 });
    await expect(withheld(ada.page)).toHaveCount(0, { timeout: 3_000 });
  }).toPass();
  await expect(says(ada.page, 'keys')).toHaveText('The keys');
  await expect(waiting(ada.page)).toContainText(WISH);

  // Not now: Theo sees that in his window, and Ada finds it among all wishes.
  await waiting(ada.page).getByRole('button', { name: 'Not now' }).click();
  await expect(waiting(ada.page)).toHaveCount(0);
  await expect(theo.page.getByTestId('wish-window').locator('[data-state="declined"]')).toContainText('Ada Example says: not now.');
  // What changes in the tile is there for everybody at once again.
  await ada.runner.commit('Another word', files('The new keys'));
  await expect(says(theo.page, ref)).toHaveText('The new keys');
});

test('without a builder the owner says that it is in the tile, or that they want no more', async ({ world }) => {
  const { ada, theo, ref, server } = await team(world, 'wi3');
  await ada.page.route('**/api/me', async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ response: answer, json: { ...((await answer.json()) as object), noBuilder: true } });
  });
  await ada.page.reload();
  await wishes(theo.page, ref);
  await waiting(ada.page).getByRole('button', { name: 'It’s in the tile' }).click();
  await expect(waiting(ada.page)).toHaveCount(0);
  await expect(theo.page.getByTestId('wish-window').locator('[data-state="in"]')).toContainText('It’s done.');

  expect(await apiCall(theo.page, server, 'POST', '/api/wishes', { owner: ada.handle, widget: 'keys', text: 'Another colour' })).toBe(201);
  await waiting(ada.page).getByRole('button', { name: 'All requests…' }).click();
  const all = ada.page.getByTestId('wishes-dialog');
  await expect(all.locator('.ask-item')).toHaveCount(2);
  await all.getByRole('button', { name: 'No more from Theo Example…' }).click();
  await all.getByRole('button', { name: /press again$/ }).click();
  await expect(all.locator('.ask-item')).toHaveCount(1);
  expect(await apiCall(theo.page, server, 'POST', '/api/wishes', { owner: ada.handle, widget: 'keys', text: 'Another colour' })).toBe(409);
});

test('in German, on a phone', async ({ world }) => {
  const { ada, theo, ref, server } = await team(world, 'wi4');
  for (const one of [ada, theo]) expect(await apiCall(one.page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  await ada.page.setViewportSize({ width: 390, height: 844 });
  await theo.page.setViewportSize({ width: 390, height: 844 });
  await ada.page.reload();
  await theo.page.reload();
  const window = await openWindow(theo.page, ref, G('Wish for a change…'));
  await window.getByLabel(G('What should be different?')).fill('Zeig, wer den Schlüssel hat');
  await window.getByTestId('wish-send').click();
  await expect(window.locator('[data-state="open"]')).toBeVisible();
  await expect(waiting(ada.page)).toContainText('Theo Example wünscht sich');
  await waiting(ada.page).getByRole('button', { name: G('Have it built') }).click();
  await expect(withheld(ada.page)).toContainText(G('Your builder has the request'));
  for (const one of [ada, theo]) expect(await one.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
