// Looks of the gallery and one's own, in a browser: a hub that follows a gallery made up here, whose App
// talks to the stand-in of the gallery's host, and stand-in workspaces. Trying a look of the gallery on
// this page, keeping it, a newer version of it with a question before it replaces what the person changed;
// sharing a look of one's own with the people here and then with everyone, as its person and as the
// administrator see it; and all of it in German on a phone. With SHOTS_DIR set, pictures, light and dark.

import fs from 'node:fs';
import path from 'node:path';
import type { Browser, Locator, Page } from '@playwright/test';
import { DEFAULT_THEME, themeBase } from '../../shell/src/shared/theme.ts';
import { standInAccount, type GitHubStandIn } from '../api/support/github-stand-in.ts';
import { ownLook } from '../looks/board.ts';
import { FakeRunner } from '../support/fake-runner.ts';
import { startGalleryHub, test as base } from '../support/gallery.ts';
import { G } from '../support/german.ts';
import type { ServerHub } from '../support/hub.ts';
import { openSetting, tapArea } from '../support/menu.ts';
import { apiCall, boardFiles, createAccount, expect, signIn } from '../support/server.ts';

const SHOTS = process.env.SHOTS_DIR ?? '';

const test = base.extend<object, { host: GitHubStandIn }>({
  host: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const { host, galleryAccount } = await standInAccount();
      await use(Object.assign(host, { env: { GALLERY_APP_ID: galleryAccount.appId, GALLERY_APP_KEY_FILE: galleryAccount.keyFile, GALLERY_API_URL: host.url } }));
      await host.close();
    },
    { scope: 'worker' },
  ],
  gallery: [
    async ({ host }, use) => {
      const gallery = await startGalleryHub({ APP_NAME: 'Tilee', ADMINS: 'chief', ...(host as GitHubStandIn & { env: Record<string, string> }).env });
      await createAccount(gallery.hub, 'chief', 'Chief Admin');
      await use(gallery);
      await gallery.stop();
    },
    { scope: 'worker' },
  ],
});

const WORDS = {
  harbour: { en: { title: 'Harbour', description: 'Cool water and a warm sail.' }, de: { title: 'Hafen', description: 'Kühles Wasser und ein warmes Segel.' } },
  kiosk: { en: { title: 'Kiosk', description: 'Loud colours, as on a stand by the road.' } },
};
const BG = { harbour: '#cfe6e6', deeper: '#b9dada', cookbook: '#f3e9d7' };

/** A look's file as a gallery has it, made of one of the try-outs, with this colour for the page. */
function published(name: keyof typeof WORDS, version: number, bg?: string): string {
  const { version: _, title: __, de: ___, ...look } = JSON.parse(ownLook(name).files[`looks/${name}.json`]!) as Record<string, Record<string, string>>;
  if (bg) look.light = { ...look.light, bg };
  return `${JSON.stringify({ version, licence: 'Apache-2.0', credit: 'Mira Example', ...WORDS[name], look }, null, 2)}\n`;
}

const board = (...looks: string[]) => () => ({ ...boardFiles(1), ...Object.assign({}, ...looks.map((name) => ownLook(name).files)), 'theme.json': JSON.stringify({ ...DEFAULT_THEME, mode: 'light' }) });
const pageColour = (page: Page) => () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--board-bg').trim());
const card = (page: Page, title: string) => page.locator('article.look-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) });

async function shot(target: Page | Locator, name: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await target.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}

test('a look of the gallery is tried on this page alone and kept with one press; a newer version takes its place, after a question where the person changed theirs', async ({ world, gallery }) => {
  await gallery.publish({ looks: { 'harbour.json': published('harbour', 1), 'kiosk.json': published('kiosk', 1) } });
  const { page, runner } = await world.user('takelook', { files: board(), viewport: { width: 1440, height: 900 } });
  await runner.connect();
  await page.goto('/gallery?show=looks');
  const strip = page.locator('.trying-look');
  const plain = await pageColour(page)();
  const edits = () => runner.received.filter((t) => t.type === 'board-edit').length;
  await expect(page.locator('article.look-card h3')).toHaveText(['Harbour', 'Kiosk']);
  const harbour = card(page, 'Harbour');
  await expect(harbour).toContainText('Cool water and a warm sail.');
  await expect(harbour).toContainText('From the Tilee gallery');
  await expect(harbour).toContainText('by Mira Example');
  await expect(harbour.locator('.style-sample')).toHaveCount(2);
  await shot(page, 'looks-desk');

  // Tried one after another, and given back; nothing is sent.
  await harbour.getByRole('button', { name: 'Try it' }).click();
  await expect.poll(pageColour(page)).toBe(BG.harbour);
  await expect(strip).toContainText('You are trying “Harbour”.');
  await expect(harbour.getByRole('button', { name: 'Back' })).toBeFocused();
  await shot(page, 'looks-desk-trying');
  await card(page, 'Kiosk').getByRole('button', { name: 'Try it' }).click();
  await expect(strip).toContainText('You are trying “Kiosk”.');
  await expect(harbour.getByRole('button', { name: 'Try it' })).toBeVisible();
  await strip.getByRole('button', { name: 'Back' }).click();
  await expect.poll(pageColour(page)).toBe(plain);
  expect(edits()).toBe(0);

  // On the board too, where the line stays; kept there, it comes with the theme that names it.
  await harbour.getByRole('button', { name: 'Try it' }).click();
  await page.getByRole('link', { name: /^Back to the board/ }).click();
  await expect.poll(pageColour(page)).toBe(BG.harbour);
  await strip.getByRole('button', { name: 'Use this look' }).click();
  const came = await runner.waitForTrigger('board-edit', (t) => t.look?.name === 'harbour');
  expect(came.look!.wear).toEqual({ ...themeBase('day'), mode: 'light', look: 'harbour', background: { kind: 'none' } });
  expect(JSON.parse(came.look!.text!)).toMatchObject({ title: 'Harbour', de: { title: 'Hafen' }, from: { entry: expect.any(String), version: 1 } });
  await expect(strip).toHaveCount(0);
  await expect.poll(pageColour(page)).toBe(BG.harbour);
  await page.goto('/gallery?show=looks');
  await expect(harbour).toContainText('Your board has this look.');
  await expect(harbour.getByRole('button')).toHaveCount(0);

  // It stays as it is until the person takes the newer one, which the board wears at once.
  await gallery.publish({ looks: { 'harbour.json': published('harbour', 2, BG.deeper), 'kiosk.json': published('kiosk', 1) } });
  await expect(harbour).toContainText('Your look “Harbour” is version 1 of it.');
  await expect.poll(pageColour(page)).toBe(BG.harbour);
  await harbour.getByRole('button', { name: 'Take version 2' }).click();
  await expect.poll(pageColour(page)).toBe(BG.deeper);
  await expect(harbour).toContainText('Your board has this look.');

  // One that they changed is replaced only after a question.
  const theirs = JSON.parse(runner.draft['looks/harbour.json']!) as { light: Record<string, string> };
  theirs.light.bg = '#dff0f0';
  await runner.commit('Lighter', { ...runner.draft, 'looks/harbour.json': JSON.stringify(theirs) });
  await expect.poll(pageColour(page)).toBe('#dff0f0');
  await expect(harbour.getByRole('button', { name: 'Try it' })).toBeVisible();
  await gallery.publish({ looks: { 'harbour.json': published('harbour', 3), 'kiosk.json': published('kiosk', 1) } });
  await harbour.getByRole('button', { name: 'Take version 3' }).click();
  await expect(harbour).toContainText('You changed this look. Version 3 replaces yours, and your changes are lost.');
  await shot(harbour, 'look-card-question');
  await harbour.getByRole('button', { name: 'Keep mine' }).click();
  await expect.poll(pageColour(page)).toBe('#dff0f0');
  await harbour.getByRole('button', { name: 'Take version 3' }).click();
  await harbour.getByRole('button', { name: 'Replace it' }).click();
  await expect.poll(pageColour(page)).toBe(BG.harbour);
  expect(Object.keys(runner.draft).filter((file) => file.startsWith('looks/'))).toEqual(['looks/harbour.json']);

  // The search finds looks by their words, beside the tiles.
  await page.goto('/gallery?q=sail');
  await expect(page.locator('article.look-card h3')).toHaveText(['Harbour']);
});

/** The window that shares the look of this title, from the settings. */
async function shareWindow(page: Page, title: string): Promise<Locator> {
  await page.goto('/');
  const settings = await openSetting(page, 'Look');
  await settings.getByRole('button', { name: `Share the look “${title}”…` }).click();
  return page.getByTestId('share-look');
}

async function chief(browser: Browser, server: ServerHub): Promise<{ page: Page; close: () => Promise<void> }> {
  const runner = new FakeRunner(server.url, server.admin('workspace-token', 'chief'));
  await runner.connect();
  const context = await browser.newContext({ baseURL: server.url, viewport: { width: 1440, height: 900 } });
  await signIn(context, server, 'chief');
  return {
    page: await context.newPage(),
    close: async () => {
      await context.close();
      await runner.disconnect();
    },
  };
}

test('one\'s own look goes to the people here, and then to everyone: its words and two yeses are the person\'s, the pull request adds one file', async ({ world, server, gallery, host, browser }) => {
  await gallery.publish({ looks: { 'kiosk.json': published('kiosk', 1) } });
  const petra = await world.user('givelook', { name: 'Petra Person', files: board('cookbook'), viewport: { width: 1440, height: 900 } });
  await petra.runner.connect();
  const { page } = petra;
  let dialog = await shareWindow(page, 'Old cookbook');
  await expect(dialog.locator('.style-sample')).toHaveCount(2);
  const here = dialog.locator('.copy-stage[data-stage="server"]');
  const everyone = dialog.locator('.copy-stage[data-stage="everyone"]');
  await expect(everyone).toHaveAttribute('data-state', 'later');
  // Its title is there already, in both languages; what it is like is the person's to say.
  await expect(here.getByLabel('Title', { exact: true })).toHaveValue('Old cookbook');
  await expect(here.getByLabel('Title in German (optional)')).toHaveValue('Altes Kochbuch');
  const share = here.getByRole('button', { name: 'Share it here' });
  await here.getByTestId('server-consent').locator('input').check();
  await expect(share).toBeDisabled();
  await here.getByLabel('Description', { exact: true }).fill('Paper and ink, ask me at petra@example.org');
  await expect(share).toBeDisabled();
  await here.getByLabel('Description in German (optional)').fill('Papier und Tinte.');
  await share.click();
  await expect(here).toContainText('An email address is in what the look says of itself.');
  await here.getByLabel('Description', { exact: true }).fill('Paper and ink, a kitchen from long ago.');
  await expect(here).not.toContainText('An email address is in what the look says of itself.');
  await shot(page, 'share-look-desk');
  await share.click();
  await expect(here).toHaveAttribute('data-state', 'done');
  await expect(here).toContainText('Version 1. People here can take it.');

  // Somebody else finds it, takes it, and cannot give it on as it is.
  const otto = await world.user('getlook', { name: 'Otto Other', files: board(), viewport: { width: 1440, height: 900 } });
  await otto.runner.connect();
  await otto.page.goto('/gallery');
  const theirs = card(otto.page, 'Old cookbook');
  await expect(theirs).toContainText('by Petra Person');
  await theirs.getByRole('button', { name: 'Try it' }).click();
  await otto.page.locator('.trying-look').getByRole('button', { name: 'Use this look' }).click();
  await expect(theirs).toContainText('Your board has this look.');
  await expect.poll(pageColour(otto.page)).toBe(BG.cookbook);
  const passedOn = await shareWindow(otto.page, 'Old cookbook');
  await expect(passedOn).toContainText('This look is still as you took it.');
  await expect(passedOn.getByRole('checkbox')).toHaveCount(0);

  // For everyone: a name to be credited by, and a yes of its own.
  await everyone.getByLabel('Credit me as (optional)').fill('Petra');
  await everyone.getByTestId('everyone-consent').locator('input').check();
  await shot(dialog, 'share-look-everyone');
  await everyone.getByRole('button', { name: 'Propose it for everyone' }).click();
  await expect(everyone).toHaveAttribute('data-state', 'waits');
  await expect(everyone.getByRole('button', { name: 'Take it back' })).toBeVisible();
  expect(host.writes()).toEqual([]);

  const admin = await chief(browser, server);
  try {
    await admin.page.goto('/');
    const settings = await openSetting(admin.page, 'Proposed for everyone');
    const row = settings.locator('.proposal-row').filter({ hasText: petra.handle });
    await expect(row).toContainText(`A look by ${petra.handle}`);
    await row.getByRole('button', { name: 'Open' }).click();
    const opened = settings.getByTestId('proposal-opened');
    await expect(opened).toContainText(`looks/old-cookbook.json, version 1, proposed by ${petra.handle}`);
    const drawn = opened.getByTestId('proposed-look');
    await expect(drawn.locator('.style-sample')).toHaveCount(2);
    await expect(drawn).toContainText('Paper and ink, a kitchen from long ago.');
    await expect(drawn).toContainText('Papier und Tinte.');
    await expect(drawn).toContainText('Credited to Petra.');
    await expect(drawn).toContainText(/The lowest contrast of any text is \d+(?:\.\d)? to 1 in light and \d+(?:\.\d)? to 1 in dark\./);
    await expect(opened.locator('details.code-file summary code')).toHaveText(['looks/old-cookbook.json']);
    await shot(admin.page, 'proposed-look-desk');
    const before = Object.keys(host.files());
    await opened.getByRole('button', { name: 'Send to the gallery' }).click();
    await expect(opened.getByTestId('proposal-state')).toHaveAttribute('data-state', 'sent');
    await expect(everyone.getByRole('link', { name: 'Open the proposal at the gallery' })).toBeVisible();
    const pull = host.pulls.at(-1)!;
    expect(Object.keys(host.files(pull.head)).filter((file) => !before.includes(file))).toEqual(['looks/old-cookbook.json']);
    expect(`${pull.title}\n${pull.body}`).not.toMatch(/Petra|ink/);
    await opened.getByRole('button', { name: 'Merge' }).click();
    await expect(everyone).toHaveAttribute('data-state', 'done');
  } finally {
    await admin.close();
  }

  // Changed since, the people here still take the one that was shared, until the person shares it again.
  const changed = JSON.parse(petra.runner.draft['looks/cookbook.json']!) as { light: Record<string, string> };
  changed.light.bg = '#efe2c8';
  await petra.runner.commit('Darker paper', { ...petra.runner.draft, 'looks/cookbook.json': JSON.stringify(changed) });
  await expect(here).toContainText('You changed the look since. People here take version 1, as it was.');
  await expect(here.getByLabel('Description', { exact: true })).toHaveValue('Paper and ink, a kitchen from long ago.');
  await here.getByTestId('server-consent').locator('input').check();
  await here.getByRole('button', { name: 'Share the new version' }).click();
  await expect(here).toContainText('Version 2. People here can take it.');
  await otto.page.goto('/gallery');
  await expect(theirs).toContainText('Your look “Old cookbook” is version 1 of it.');

  // Its own card leads to the same window, and withdraws it; whoever took it keeps theirs.
  await here.getByRole('button', { name: 'Show its card' }).click();
  await expect(page).toHaveURL(/\/gallery/);
  const mine = card(page, 'Old cookbook');
  await expect(mine.getByTestId('proposal')).toHaveAttribute('data-state', 'merged');
  await mine.getByRole('button', { name: 'Share this look…' }).click();
  dialog = page.getByTestId('share-look');
  await expect(dialog.locator('.copy-stage[data-stage="everyone"]')).toHaveAttribute('data-state', 'open');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await mine.getByRole('button', { name: 'Withdraw' }).click();
  await mine.getByRole('group').getByRole('button', { name: 'Withdraw' }).click();
  await expect(mine).toHaveCount(0);
  await expect(theirs).toHaveCount(0);
  await expect.poll(pageColour(otto.page)).toBe(BG.cookbook);
});

test('in German on a phone: the looks, trying one, and the window that shares one fit, and every button is large enough', async ({ world, server, gallery }) => {
  await gallery.publish({ looks: { 'harbour.json': published('harbour', 1), 'kiosk.json': published('kiosk', 1) } });
  const { page, runner } = await world.user('phonelook', { files: board('cookbook'), viewport: { width: 390, height: 844 }, touch: true });
  await runner.connect();
  expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const large = async (button: Locator) => {
    const { width, height } = await tapArea(button);
    expect(Math.min(width, height), await button.textContent() ?? '').toBeGreaterThanOrEqual(44);
  };

  await page.goto('/gallery?show=looks');
  const harbour = card(page, 'Hafen');
  await expect(harbour).toContainText('Kühles Wasser und ein warmes Segel.');
  await expect(card(page, 'Kiosk')).toBeVisible();
  await fits();
  const tryIt = harbour.getByRole('button', { name: G('Try it') });
  await large(tryIt);
  await shot(page, 'looks-phone');
  await tryIt.tap();
  await expect.poll(pageColour(page)).toBe(BG.harbour);
  await expect(page.locator('.trying-look')).toContainText(G('You are trying “{title}”.', { title: 'Hafen' }));
  await fits();
  await shot(page, 'looks-phone-trying');
  await page.emulateMedia({ colorScheme: 'dark' });

  await page.goto('/settings/look');
  const share = page.getByRole('button', { name: G('Share the look “{title}”…', { title: 'Altes Kochbuch' }) });
  await large(share);
  await share.tap();
  const dialog = page.getByTestId('share-look');
  await expect(dialog.getByRole('heading', { name: G('Share “{title}”', { title: 'Altes Kochbuch' }) })).toBeVisible();
  await expect(dialog.getByTestId('server-consent')).toContainText('Ich teile diesen Look');
  await dialog.getByLabel(G('Description'), { exact: true }).fill('Paper and ink.');
  await dialog.getByTestId('server-consent').locator('input').check();
  // Its German title is there already: with it goes a German description.
  await expect(dialog).toContainText(G('In German it needs both, a title and a description, or neither.'));
  await expect(dialog.getByRole('button', { name: G('Share it here') })).toBeDisabled();
  await dialog.getByLabel(G('Description in German (optional)')).fill('Papier und Tinte.');
  await fits();
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await large(dialog.getByRole('button', { name: G('Share it here') }));
  await shot(page, 'share-look-phone');
  await dialog.getByRole('button', { name: G('Share it here') }).tap();
  await expect(dialog.locator('.copy-stage[data-stage="server"]')).toHaveAttribute('data-state', 'done');
  await shot(page, 'share-look-phone-done');
});
