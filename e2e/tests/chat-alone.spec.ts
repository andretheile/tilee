// A server that is the plain chat alone (BOARDS=off): no page of it speaks of boards. People sign in to the chat, and its
// settings are what is left of the board's. When the server gets boards later, everybody has one from the first time they
// open it, and the chat stays as it was.

import { test as base, expect, type Page } from '@playwright/test';
import { ModelStandIn } from '../api/support/model-stand-in.ts';
import { G } from '../support/german.ts';
import { startRestartableHub, type RestartableHub } from '../support/hub.ts';
import { fitsWidth } from '../support/page.ts';
import { createAccount, PASSWORD, signIn } from '../support/server.ts';

const PHONE = { width: 390, height: 844 };
/** In English and in German. The product's own name is none of it. */
const OF_A_BOARD = /board|tiles?\b|gallery|workspace|kachel|galerie|arbeitsbereich/i;

/** A hub without boards that chief runs, with a model for everybody unless `withAi` is false. */
const test = base.extend<{ withAi: boolean; model: ModelStandIn; hub: RestartableHub }>({
  withAi: [true, { option: true }],
  // eslint-disable-next-line no-empty-pattern
  model: async ({}, use) => {
    const model = await ModelStandIn.start();
    Object.assign(model, { answers: (question: string) => `You said: ${question}`, title: 'A little talk' });
    await use(model);
    await model.close();
  },
  hub: async ({ model, withAi }, use) => {
    const hub = await startRestartableHub({ BOARDS: 'off', ADMINS: 'chief', ...(withAi ? model.env : {}) });
    await createAccount(hub, 'chief', 'Chief Admin', { firstVisit: true });
    await use(hub);
    await hub.stop();
  },
  baseURL: async ({ hub }, use) => use(hub.url),
});

const field = (page: Page) => page.getByRole('textbox', { name: 'Message' });
const entries = (page: Page) => page.locator('dialog.settings-dialog nav.settings-nav');

async function asks(page: Page, question: string): Promise<void> {
  await field(page).fill(question);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.locator('.talk-line[data-role="answer"]').last()).toContainText(`You said: ${question}`);
}

test('whoever is invited makes an account, and is in the chat', async ({ page, hub }, testInfo) => {
  const link = hub.admin('invite').trim();
  await page.setViewportSize(PHONE);
  await page.goto(link);
  await page.getByRole('textbox', { name: /^Your name/ }).fill('Nora Example');
  await page.getByRole('textbox', { name: /^Your handle/ }).fill('nora');
  await page.getByRole('textbox', { name: /^Password/ }).fill(PASSWORD);
  await expect(page.locator('body')).not.toContainText(OF_A_BOARD);
  await fitsWidth(page);
  await page.screenshot({ path: testInfo.outputPath('invited.png') });
  await page.getByRole('button', { name: 'Create my account' }).click();
  await expect(page).toHaveURL(`${hub.url}/chat`);
  await expect(page.getByRole('heading', { name: 'Hello Nora, what is it about?' })).toBeVisible();
  await expect(page.locator('body')).not.toContainText(OF_A_BOARD);
  await page.screenshot({ path: testInfo.outputPath('chat.png') });

  // The settings of somebody who runs nothing: their account, and how they sign in.
  await page.goto('/settings/account');
  const settings = page.locator('dialog.settings-dialog');
  await settings.getByRole('button', { name: 'Delete account' }).click();
  await expect(settings.getByText('Your conversations')).toBeVisible();
  await expect(settings).not.toContainText(OF_A_BOARD);
  await fitsWidth(page);

  // Every address of a board leads here too.
  for (const path of ['/', '/welcome', '/folder/abc', '/gallery']) {
    await page.goto(path);
    await expect(page).toHaveURL(`${hub.url}/chat`);
  }
});

test('the sign-in page is that of the chat, and the settings have nothing of a board', async ({ page, hub }, testInfo) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.locator('body')).not.toContainText(OF_A_BOARD);
  await page.screenshot({ path: testInfo.outputPath('sign-in.png') });
  await page.getByLabel('Handle', { exact: true }).fill('chief');
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(`${hub.url}/chat`);
  await asks(page, 'Which paint fits an old door?');
  const conversation = page.url();

  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(entries(page)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('settings.png') });
  await expect(entries(page).getByRole('link')).toHaveText(['Your account', 'Signing in', 'Server AI', 'Accounts', 'New accounts']);
  for (const name of ['Signing in', 'Server AI', 'Accounts', 'New accounts', 'Your account']) {
    await entries(page).getByRole('link', { name, exact: true }).click();
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    await expect(page.locator('dialog.settings-dialog')).not.toContainText(OF_A_BOARD);
  }
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page).toHaveURL(conversation);
  await expect(page.getByText('Which paint fits an old door?').first()).toBeVisible();
});

test.describe('without an AI', () => {
  test.use({ withAi: false });

  test('whoever runs the server is led to where one is chosen, and the others are told that there is none', async ({ page, hub, context, browser }, testInfo) => {
    await signIn(context, hub, 'chief');
    await page.goto('/chat');
    await expect(page.getByRole('heading', { name: 'Which AI answers here?' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('no-ai.png') });
    await page.getByRole('link', { name: 'Add a model' }).click();
    await expect(page).toHaveURL(`${hub.url}/settings/server-ai`);
    await expect(page.locator('dialog.settings-dialog')).toContainText('Server AI');
    await page.screenshot({ path: testInfo.outputPath('server-ai.png') });

    await createAccount(hub, 'otto', 'Otto Example', { firstVisit: true });
    const other = await browser.newContext({ baseURL: hub.url });
    await signIn(other, hub, 'otto');
    const ottos = await other.newPage();
    await ottos.goto('/chat');
    await expect(ottos.getByRole('heading', { name: 'There is no AI for you here' })).toBeVisible();
    await expect(ottos.getByRole('link', { name: 'Add a model' })).toHaveCount(0);
    await other.close();
  });
});

test('once the server has boards, everybody gets theirs as they open it, and the chat is as it was', async ({ page, hub, context }, testInfo) => {
  await createAccount(hub, 'nora', 'Nora Example', { firstVisit: true });
  await signIn(context, hub, 'nora');
  await page.goto('/chat');
  await asks(page, 'How long does a cake bake?');

  await hub.kill();
  await hub.restart({ BOARDS: '' });
  await page.goto('/chat');
  await expect(page.getByRole('link', { name: 'A little talk' })).toBeVisible();
  await page.getByRole('link', { name: 'To the board' }).click();
  // The first visit of a new account, which was put off: it asks for the AI of the board.
  await expect(page).toHaveURL(`${hub.url}/welcome`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('welcome.png') });
});

test('it speaks German', async ({ browser, hub }, testInfo) => {
  const context = await browser.newContext({ baseURL: hub.url, locale: 'de-DE', viewport: PHONE });
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.getByText(G('A chat with AI, for the people on this server.'))).toBeVisible();
  await expect(page.locator('body')).not.toContainText(OF_A_BOARD);
  await signIn(context, hub, 'chief');
  await page.goto('/settings');
  await expect(entries(page)).toBeVisible();
  await expect(page.locator('body')).not.toContainText(OF_A_BOARD);
  await fitsWidth(page);
  await page.screenshot({ path: testInfo.outputPath('settings-de.png') });
  await context.close();
});
