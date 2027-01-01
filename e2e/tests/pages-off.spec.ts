// Without pages on the instance (PAGES=off, the default), the page offers nothing about pages: no
// "On my page", no page settings, no page to arrange, and every /<handle> is "no page here". What
// does not need pages works as it does with them.

import { expect, test } from '../support/browser.ts';
import { FakeRunner } from '../support/fake-runner.ts';
import { startServerHub } from '../support/hub.ts';
import { skipFirstVisit, boardFiles, PASSWORD } from '../support/server.ts';
import { chooseInMenu, openSetting, settingsEntry, tileMenuEntry } from '../support/menu.ts';

test('with pages off, nothing offers a page, and every page address has none', async ({ browser }) => {
  const { hub, stop } = await startServerHub({ PAGES: 'off' });
  const context = await browser.newContext({ baseURL: hub.url });
  let runner: FakeRunner | null = null;
  try {
    const code = hub.admin('invite').split('/').at(-1);
    const accept = await fetch(`${hub.url}/api/invites/${code}/accept`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: hub.url },
      body: JSON.stringify({ handle: 'nora', name: 'Nora Example', password: PASSWORD }),
    });
    expect(accept.status).toBe(201);
    // An account without a first visit ahead: its board at once.
    skipFirstVisit(hub, 'nora');
    runner = new FakeRunner(hub.url, hub.admin('workspace-token', 'nora'));
    await runner.commit('Initial board', boardFiles(1));
    await runner.connect();
    expect((await context.request.post('/api/session', { data: { login: 'nora', password: PASSWORD } })).status()).toBe(200);
    const page = await context.newPage();
    await page.goto('/');

    // The share dialog has people and the public link, and no page.
    const echo = page.locator('[data-zone="pinned"][data-widget="echo"]');
    await (await tileMenuEntry(echo, 'Share')).click();
    const dialog = page.getByRole('dialog', { name: 'Share “Echo”' });
    await expect(dialog.getByRole('checkbox', { name: 'Everyone on this server' })).toBeVisible();
    await expect(dialog.getByText('Your page')).toHaveCount(0);
    await expect(dialog.getByRole('checkbox', { name: /On my page/ })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();

    // The settings have page accounts, and no page.
    await expect(await settingsEntry(page, 'Page accounts')).toBeVisible();
    await expect(await settingsEntry(page, /page$/i)).toHaveCount(0);
    await openSetting(page, 'Look');
    await expect(page.locator('nav.settings-nav').getByRole('link', { name: 'Your page' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Close', exact: true }).click();

    // Arranging is for the board only.
    await chooseInMenu(page, 'Arrange');
    await expect(page.getByRole('region', { name: 'Arranging the board' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Page' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Done' }).click();

    // Her own handle, and one that does not exist, have no page, alike.
    const stranger = await browser.newContext({ baseURL: hub.url });
    const visitor = await stranger.newPage();
    await visitor.goto('/nora');
    await expect(visitor.getByRole('heading', { name: 'There’s no page at this address' })).toBeVisible();
    expect((await visitor.request.get('/api/pages/nora')).status()).toBe(404);
    await stranger.close();
  } finally {
    await runner?.disconnect();
    await context.close();
    await stop();
  }
});
