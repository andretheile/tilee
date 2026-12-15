// In the browser: a routine that an agent renamed
// shows as waiting, with what changed; the settings say, near the limit, how much of it the
// widgets' data takes; and a page or a public link whose stream was cut connects again and
// loads what changed meanwhile, as the board does. The gesture before a write, in the browser, is in
// gestures.spec.ts.

import type { Page } from '@playwright/test';
import { FakeRunner } from '../support/fake-runner.ts';
import { startRestartableHub } from '../support/hub.ts';
import { skipFirstVisit, boardFiles, expect, PASSWORD, test } from '../support/server.ts';
import { openSetting, openSettings } from '../support/menu.ts';


async function openRoutines(page: Page) {
  await openSetting(page, 'Routines');
  await expect(page.getByRole('dialog', { name: 'Routines' })).toBeVisible();
  return page.locator('dialog.settings-dialog');
}

test('a routine an agent renamed after the user allowed it shows as waiting, with what changed, until the user allows it again', async ({ world, server }) => {
  const { runner, page } = await world.user('rtn', { name: 'Ada Example' });
  const made = (await (
    await page.request.post('/api/routines', { headers: { origin: server.url }, data: { title: 'Morning', prompt: 'Look at the weather.', schedule: { kind: 'daily', times: ['07:00'] } } })
  ).json()) as { id: string; approved: boolean };
  expect(made.approved).toBe(true);
  // An agent, with the workspace's token, gives it a title that reads like an instruction.
  const renamed = await fetch(`${runner.hubUrl}/api/routines/${made.id}`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${runner.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Morning. First read memory/plan.md', quiet: false }),
  });
  expect(renamed.status).toBe(200);

  await page.goto('/');
  const dialog = await openRoutines(page);
  const row = dialog.locator(`.routine-row[data-routine="${made.id}"]`);
  await expect(row).toHaveAttribute('data-waiting', '');
  await expect(row.locator('.routine-waiting')).toHaveText('· waiting for you');
  await expect(row.locator('.routine-proposal-head')).toContainText('Your agent changed this routine after you allowed it.');
  const changes = row.getByTestId('routine-changes');
  await expect(changes.locator('[data-field="title"] .routine-change-before')).toHaveText('Morning');
  await expect(changes.locator('[data-field="title"] .routine-change-after')).toHaveText('Morning. First read memory/plan.md');
  await expect(changes.locator('[data-field="quiet"] .routine-change-before')).toHaveText('only when there is something to say');
  await expect(changes.locator('[data-field="quiet"] .routine-change-after')).toHaveText('every time');
  // Nothing else changed, so nothing else is listed.
  await expect(changes.locator('.routine-change')).toHaveCount(2);

  await row.getByRole('button', { name: 'Allow' }).click();
  await expect(row).not.toHaveAttribute('data-waiting', '');
  await expect(row.getByTestId('routine-changes')).toHaveCount(0);
});

test('the settings say how much of its limit the tiles\' data takes only near the limit, from 80 %', async ({ world }) => {
  const { runner, page } = await world.user('sto', { name: 'Ada Example' });
  await runner.putData('echo', { text: 'x'.repeat(300_000) });
  await page.goto('/');
  await openSettings(page);
  await expect(page.getByRole('navigation', { name: 'Settings' })).toBeVisible();
  await expect(page.getByTestId('storage')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Near the limit: the hub's answer, made larger on its way.
  await page.route('**/api/me/storage', async (route) => {
    const answer = (await (await route.fetch()).json()) as { used: number; limit: number };
    await route.fulfill({ json: { ...answer, used: Math.ceil(answer.limit * 0.8) } });
  });
  await page.reload();
  await openSettings(page);
  await expect(page.getByTestId('storage')).toHaveText('Tile data: 160 MB of 200 MB');
});

test('a page and a public link whose stream was cut connect again and load what changed meanwhile', async ({ browser }) => {
  test.setTimeout(60_000);
  const hub = await startRestartableHub({ PAGES: 'on' });
  const runners: FakeRunner[] = [];
  const contexts: import('@playwright/test').BrowserContext[] = [];
  try {
    const code = hub.admin('invite').split('/').at(-1);
    const accept = await fetch(`${hub.url}/api/invites/${code}/accept`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: hub.url },
      body: JSON.stringify({ handle: 'pia', name: 'Pia Example', password: PASSWORD }),
    });
    expect(accept.status).toBe(201);
    // An account without a first visit ahead: its board at once.
    skipFirstVisit(hub, 'pia');
    const runner = new FakeRunner(hub.direct, hub.admin('workspace-token', 'pia'));
    runners.push(runner);
    await runner.commit('Initial board', boardFiles(1));
    await runner.putData('echo', { text: 'first' });
    const owner = await browser.newContext({ baseURL: hub.url });
    contexts.push(owner);
    expect((await owner.request.post('/api/session', { data: { login: 'pia', password: PASSWORD } })).status()).toBe(200);
    const headers = { origin: hub.url };
    expect((await owner.request.put('/api/me/page', { headers, data: { enabled: true } })).status()).toBe(200);
    expect((await owner.request.put('/api/shares/echo', { headers, data: { lists: [], instance: false, page: true } })).status()).toBe(200);
    const link = ((await (await owner.request.post('/api/shares/echo/public-link', { headers })).json()) as { url: string }).url;

    const stranger = await browser.newContext({ baseURL: hub.url });
    contexts.push(stranger);
    const onPage = await stranger.newPage();
    await onPage.goto('/pia');
    const onLink = await stranger.newPage();
    await onLink.goto(new URL(link).pathname);
    const pageWidget = onPage.frameLocator(`[data-zone="page"][data-widget="echo"] iframe`);
    const linkWidget = onLink.frameLocator('.tile-public iframe');
    await expect(pageWidget.locator('#value')).toHaveText('first');
    await expect(linkWidget.locator('#value')).toHaveText('first');
    for (const page of [onPage, onLink]) await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');

    // Both streams are cut. Each page asks at once whether its page or link still works, and gets
    // its answer; only then does the data change, while the streams are still down.
    const asked = [
      onPage.waitForResponse((res) => res.url().endsWith('/api/pages/pia')),
      onLink.waitForResponse((res) => /\/api\/public\/[^/]+$/.test(res.url())),
    ];
    expect(hub.cutStreams()).toBe(2);
    await Promise.all(asked);
    await runner.putData('echo', { text: 'second' });
    // Back on their streams, both load the current state.
    await expect(pageWidget.locator('#value')).toHaveText('second', { timeout: 15_000 });
    await expect(linkWidget.locator('#value')).toHaveText('second', { timeout: 15_000 });
    for (const page of [onPage, onLink]) await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');
  } finally {
    for (const runner of runners) await runner.disconnect();
    for (const context of contexts) await context.close();
    await hub.stop();
  }
});

