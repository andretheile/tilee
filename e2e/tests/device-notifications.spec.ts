// Notifications on this device (the channel `device`), the page's side: Settings, Notifications, shows
// the block with what passes the push service before anything is allowed; "Allow on this
// device" asks the browser only from the press, and the device stands in the list marked as this one;
// Remove takes it away. The bell shows the number of what waits, which the page also sets on the icon.
// German in German; with DEVICE_NOTIFICATIONS off the block is not there.
//
// The browser's push is stood in by an init script: Notification.requestPermission, the worker's
// registration and pushManager.subscribe give made-up answers, with a key pair made here and the
// address of a known push service, so that the hub takes it. Nothing here makes the hub send, and no
// real push service is ever contacted. The hub's side is e2e/api/channels/devices.test.ts.

import { createECDH, randomBytes } from 'node:crypto';
import type { BrowserContext, Page } from '@playwright/test';
import type { AgentState } from '../support/fake-runner.ts';
import { G } from '../support/german.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { accountMenu, openSetting, readHint } from '../support/menu.ts';
import { apiCall, createAccount, expect, PASSWORD, signIn, test, uniqueHandle } from '../support/server.ts';

const DAY = 24 * 60 * 60 * 1000;
const CLAUDE: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

/** The browser's push, stood in: what it was asked is kept on `window.__push`. */
async function standInPush(context: BrowserContext): Promise<void> {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const subscription = {
    endpoint: `https://web.push.apple.com/made-up-${randomBytes(8).toString('hex')}`,
    keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
  };
  await context.addInitScript((made) => {
    const record = { asked: 0, registered: 0, subscribed: 0, unsubscribed: 0, badges: [] as (number | null)[] };
    (window as unknown as { __push: typeof record }).__push = record;
    // What a browser keeps across a reload: the permission and the subscription.
    let permission = (window.localStorage.getItem('__permission') ?? 'default') as NotificationPermission;
    let current: unknown = null;
    Object.defineProperty(Notification, 'permission', { get: () => permission, configurable: true });
    Notification.requestPermission = async () => {
      record.asked += 1;
      permission = 'granted';
      window.localStorage.setItem('__permission', permission);
      return permission;
    };
    const subscriptionOf = () => ({ endpoint: made.endpoint, toJSON: () => made, unsubscribe: async () => ((record.unsubscribed += 1), (current = null), window.localStorage.removeItem('__subscribed'), true) });
    const registration = {
      pushManager: {
        getSubscription: async () => current ?? (window.localStorage.getItem('__subscribed') ? subscriptionOf() : null),
        subscribe: async () => {
          record.subscribed += 1;
          current = subscriptionOf();
          window.localStorage.setItem('__subscribed', '1');
          return current;
        },
      },
    };
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        register: async () => ((record.registered += 1), registration),
        ready: Promise.resolve(registration),
        getRegistration: async () => (record.registered > 0 || window.localStorage.getItem('__subscribed') ? registration : undefined),
      },
    });
    Object.defineProperty(navigator, 'setAppBadge', { configurable: true, value: async (n?: number) => void record.badges.push(n ?? null) });
    Object.defineProperty(navigator, 'clearAppBadge', { configurable: true, value: async () => void record.badges.push(0) });
  }, subscription);
}

const record = (page: Page) => page.evaluate(() => (window as unknown as { __push: { asked: number; registered: number; subscribed: number; unsubscribed: number; badges: (number | null)[] } }).__push);
const block = (page: Page) => page.locator('dialog.settings-dialog').getByTestId('device-channel');

test('the block says what passes the push service; Allow asks the browser only from the press, the device is marked as this one, and Remove takes it away', async ({ world, server }) => {
  const { page, runner } = await world.user('dev', { name: 'Ada Example' });
  await standInPush(page.context());
  await runner.connect();
  await page.goto('/settings/messages');
  const part = block(page);
  await expect(part).toHaveAttribute('data-state', 'none');
  await expect(part.getByRole('heading', { name: 'Notifications on this device' })).toBeVisible();
  expect(await readHint(part, 'Notifications on this device')).toContain('passes the push service of your phone’s or browser’s maker in encrypted form');
  // Nothing was asked of the browser, and no worker registered, before the press.
  expect(await record(page)).toMatchObject({ asked: 0, registered: 0, subscribed: 0 });
  // The worker is served from the board's own origin, without a fetch handler.
  const worker = await page.request.get(`${server.url}/sw.js`);
  expect(worker.status()).toBe(200);
  expect(worker.headers()['content-type']).toMatch(/javascript/);
  expect(await worker.text()).not.toMatch(/addEventListener\(\s*['"]fetch['"]/);

  await part.getByRole('button', { name: 'Turn on' }).click();
  await expect(part).toHaveAttribute('data-state', 'here');
  expect(await record(page)).toMatchObject({ asked: 1, registered: 1, subscribed: 1 });
  const device = part.getByTestId('device');
  await expect(device).toHaveCount(1);
  await expect(device).toHaveAttribute('data-here', 'true');
  await expect(device).toContainText(/Chrome \(/);
  await expect(device).toContainText('This device');
  await expect(part.getByRole('button', { name: 'Turn on' })).toHaveCount(0);
  // When something waits: on from the first device, and the person's to switch off and on.
  const waits = part.getByRole('switch', { name: 'When I need to answer something' });
  await expect(waits).toBeChecked();
  // A switch the hub answers: it turns once the hub said so.
  await waits.click();
  await expect(waits).not.toBeChecked();
  await expect.poll(async () => ((await (await page.request.get(`${server.url}/api/channels`)).json()) as { device: { waits: boolean } }).device.waits).toBe(false);
  await waits.click();
  await expect(waits).toBeChecked();
  // Questions from people have a switch of their own.
  const asks = part.getByRole('switch', { name: 'Questions from people I share tiles with' });
  await expect(asks).toBeChecked();
  await asks.click();
  await expect(asks).not.toBeChecked();
  await expect(waits).toBeChecked();
  await asks.click();
  await expect(asks).toBeChecked();
  // The page gets an id, a label and a date: never the address or the keys.
  const channels = await (await page.request.get(`${server.url}/api/channels`)).text();
  expect(channels).not.toContain('web.push.apple.com');
  // Still this device after a reload.
  await page.reload();
  await expect(block(page)).toHaveAttribute('data-state', 'here');

  await block(page).getByRole('button', { name: /^Remove / }).click();
  await expect(block(page)).toHaveAttribute('data-state', 'none');
  await expect(block(page).getByTestId('device')).toHaveCount(0);
  expect((await record(page)).unsubscribed).toBe(1);
  await expect(block(page).getByRole('button', { name: 'Turn on' })).toBeVisible();
});

test('signing out on a device takes it off the account and ends its subscription, so that the signed-out browser gets nothing more', async ({ world, server }) => {
  const { page, runner, handle } = await world.user('out', { name: 'Ada Example' });
  await standInPush(page.context());
  await runner.connect();
  await page.goto('/settings/messages');
  await block(page).getByRole('button', { name: 'Turn on' }).click();
  await expect(block(page)).toHaveAttribute('data-state', 'here');
  await page.goto('/');
  await (await accountMenu(page)).getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' }).first()).toBeVisible();
  expect((await record(page)).unsubscribed).toBe(1);
  expect((await record(page)).badges.at(-1)).toBe(0);
  expect(await page.evaluate((key) => window.localStorage.getItem(key), `tilee.device.${handle}`)).toBeNull();
  // The hub keeps no device of the account.
  const other = await world.page(handle);
  const channels = (await (await other.request.get(`${server.url}/api/channels`)).json()) as { device: { devices: unknown[] } };
  expect(channels.device.devices).toEqual([]);
});

test('a changed password ends the notifications on every other device, and the one it was changed on keeps them', async ({ world }) => {
  const { page, runner, handle } = await world.user('kept', { name: 'Ada Example' });
  await runner.connect();
  const other = await world.page(handle);
  for (const each of [page, other]) {
    await standInPush(each.context());
    await each.goto('/settings/messages');
    await block(each).getByRole('button', { name: 'Turn on' }).click();
    await expect(block(each)).toHaveAttribute('data-state', 'here');
  }
  await page.reload();
  await expect(block(page).getByTestId('device')).toHaveCount(2);

  const part = (await openSetting(page, 'Password')).getByRole('region', { name: 'Password', exact: true });
  await part.getByRole('button', { name: 'Change password' }).click();
  await part.getByLabel('Current password').fill(PASSWORD);
  await part.getByLabel('New password').fill('another horse battery staple');
  await part.getByRole('button', { name: 'Change password' }).click();
  await expect(part.getByRole('status')).toHaveText('Your new password is set. Everywhere else you are signed out.');

  await page.goto('/settings/messages');
  await expect(block(page)).toHaveAttribute('data-state', 'here');
  await expect(block(page).getByTestId('device')).toHaveCount(1);
  await expect(block(page).getByTestId('device')).toHaveAttribute('data-here', 'true');
});

test('the bell shows the number of what waits, and the page sets it on the icon', async ({ world }) => {
  const { page, runner } = await world.user('cnt', { name: 'Ada Example' });
  await standInPush(page.context());
  await runner.connect();
  await runner.reportAgents({ claude: CLAUDE });
  await page.goto('/');
  const bell = page.getByTestId('notices-button');
  await expect(bell).toHaveAccessibleName('Notifications');
  await expect(page.getByTestId('notices-count')).toHaveCount(0);
  await expect.poll(async () => (await record(page)).badges.at(-1)).toBe(0);
  // A sign-in of the agent that ends within three days waits for the person.
  await runner.setAgent('claude', { expiresAt: new Date(Date.now() + 2 * DAY).toISOString() });
  await expect(page.getByTestId('notices-count')).toHaveText('1', { timeout: 10_000 });
  await expect(bell).toHaveAccessibleName('Notifications: 1 thing needs your answer');
  await expect(page.getByTestId('notices-dot')).toHaveCount(0);
  await expect.poll(async () => (await record(page)).badges.at(-1)).toBe(1);
});

test('in German, in German', async ({ world, server }) => {
  const { page, runner } = await world.user('ger', { name: 'Ada Example' });
  await standInPush(page.context());
  await runner.connect();
  await runner.reportAgents({ claude: { ...CLAUDE, expiresAt: new Date(Date.now() + 2 * DAY).toISOString() } });
  // The account's language before any page of it loads: a page that finds an account without one saves
  // its own (the browser's English) once, without waiting, and that save could come after this one.
  expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  await page.goto('/settings/messages');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  const part = block(page);
  await expect(part.getByRole('heading', { name: G('Notifications on this device') })).toBeVisible();
  expect(await readHint(part, G('Notifications on this device'), G)).toContain('verschlüsselt über den Push-Dienst des Herstellers');
  await part.getByRole('button', { name: G('Turn on') }).click();
  await expect(part.getByTestId('device')).toContainText(G('This device'));
  const waits = part.getByRole('switch', { name: G('When I need to answer something') });
  await expect(waits).toBeChecked();
  await waits.click();
  await expect(waits).not.toBeChecked();
  await waits.click();
  await expect(waits).toBeChecked();
  await expect(page.getByTestId('notices-button')).toHaveAccessibleName(G('Notifications: {n} thing needs your answer|Notifications: {n} things need your answer', { n: 1 }));
});

test.describe('switched off', () => {
  let hub: ServerHub;
  let stop: () => Promise<void>;
  test.beforeAll(async () => {
    ({ hub, stop } = await startServerHub({ DEVICE_NOTIFICATIONS: 'off' }));
  });
  test.afterAll(async () => {
    await stop();
  });

  test('DEVICE_NOTIFICATIONS off: Settings has no such block, and the page never asks the browser', async ({ browser }) => {
    const handle = uniqueHandle('off');
    await createAccount(hub, handle, 'Ada Example');
    const context = await browser.newContext({ baseURL: hub.url });
    try {
      await standInPush(context);
      await signIn(context, hub, handle);
      const page = await context.newPage();
      await page.goto('/settings/messages');
      await expect(page.locator('dialog.settings-dialog').getByTestId('channels-settings')).toBeVisible();
      await expect(block(page)).toHaveCount(0);
      expect(await record(page)).toMatchObject({ asked: 0, registered: 0 });
    } finally {
      await context.close();
    }
  });
});
