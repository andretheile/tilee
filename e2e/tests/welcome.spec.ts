// The first visit, end to end: accepting an invitation lands on /welcome; the
// workspace's strip; the choice of the AI; a guided sign-in as a page that was started before the
// workspace was there and starts by itself; the First steps on the board, and behind them the chat
// with the greeting and its suggestions, which gets the agent ready; skipping; closing the tab half way and coming back; an account from
// before that never sees /welcome; and the page on a phone, with the keyboard only, and in the dark.

import type { Page } from '@playwright/test';
import { DEFAULT_THEME } from '../../shell/src/shared/theme.ts';
import { firstStepsKey } from '../../shell/src/first-steps.ts';
import type { FakeRunner } from '../support/fake-runner.ts';
import { boardFiles, createAccount, expect, PASSWORD, test, uniqueHandle } from '../support/server.ts';
import { fitsWidth } from '../support/page.ts';

/** A deferred step for a fake runner's script, released by the test. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

/** The First steps card shows on the board, as for a new person; the tests' browsers have it put away (server.ts). */
const withFirstSteps = (page: Page, handle: string) => page.evaluate((key) => window.localStorage.setItem(key, 'shown'), firstStepsKey(handle));

const GREETING = "Codex is connected and builds your board here. Tell it what you'd like to see, in your own words.";
const SUGGESTIONS = ['Show the weather where I live', 'A list of things to do this week', 'Make the colours warmer'];

test('an invitation leads to /welcome; a sign-in started before the workspace was there ends well, and the board begins with the First steps; the chat greets with suggestions', async ({ browser, server, world }) => {
  const handle = uniqueHandle('wanda');
  const link = server.admin('invite');
  const context = await browser.newContext({ baseURL: server.url });
  try {
    const page = await context.newPage();
    await page.goto(link);
    await page.getByLabel('Your name').fill('Wanda Example');
    await page.getByRole('textbox', { name: /^Your handle/ }).fill(handle);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create my board' }).click();

    // /welcome, not the board: the workspace is being set up, and the AI is to be chosen.
    await expect(page).toHaveURL(`${server.url}/welcome`);
    const strip = page.getByTestId('workspace-strip');
    await expect(strip).toContainText('Setting up your workspace');
    await expect(strip).toContainText('The private place on the server where your AI builds your board. This usually takes less than a minute.');
    await expect(page.getByRole('heading', { name: 'Which AI do you use?' })).toBeVisible();
    await expect(page.getByText(/works with an AI subscription you already have\. Pick yours: you'll sign in on its own website, and .+ never sees your password\./)).toBeVisible();
    const choices = page.getByRole('radiogroup', { name: 'Which AI do you use?' });
    await expect(choices.locator('.choice-name')).toHaveText(['Claude', 'ChatGPT', 'GitHub Copilot', 'Google AI', 'Grok']);
    await expect(choices.getByText('from SpaceXSI · included in SuperGrok and X Premium Plus')).toBeVisible();
    await expect(choices.getByRole('radio', { name: /Grok Build/ })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();

    await choices.getByText('Codex').click();
    await page.getByRole('button', { name: 'Continue with ChatGPT' }).click();
    await expect(page.getByRole('heading', { name: 'Sign in to Codex' })).toBeVisible();
    await expect(page.getByRole('radiogroup', { name: 'Stay signed in' })).toBeVisible();
    await expect(page.getByText('Your login is stored in your workspace.', { exact: false })).toBeVisible();

    // The workspace's runner is not there yet: the sign-in waits for it, and starts by itself.
    await page.getByRole('button', { name: 'Start sign-in' }).click();
    await expect(page.getByRole('button', { name: 'Starting…' })).toBeDisabled();
    await expect(page.getByText('Your workspace is almost ready. The sign-in starts by itself in a moment.')).toBeVisible();
    const done = gate();
    const runner = world.runner(handle, {
      async onLogin(login, r) {
        await r.loginStep(login.id, { step: 'link', url: 'https://auth.openai.com/codex/device', userCode: 'WXYZ-1234' });
        await done.wait;
        // The sign-in ends well; the runner's own report that Codex is signed in comes later.
        await r.loginStep(login.id, { step: 'done', ok: true, message: 'Signed in to Codex.' });
      },
    });
    await runner.connect();
    await expect(page.getByLabel('Code to enter')).toHaveText('WXYZ-1234');
    await expect(page.getByTestId('signin-host')).toHaveText('auth.openai.com');
    expect(runner.received.filter((t) => t.type === 'login-start')).toHaveLength(1);
    done.open();
    await expect(page.getByRole('heading', { name: 'Codex is connected' })).toBeVisible();

    await expect(page.getByText('Your board is ready. Next, you choose your first tiles.')).toBeVisible();

    // The board begins with the First steps, and no chat opens by itself.
    await page.getByRole('button', { name: 'Go to my board' }).click();
    await expect(page).toHaveURL(`${server.url}/`);
    const chat = page.getByRole('complementary', { name: 'Chat' });
    await expect(page.getByTestId('first-steps').getByRole('heading', { name: 'Choose your first tiles' })).toBeVisible();
    await page.waitForTimeout(300);
    await expect(chat).toHaveCount(0);
    // Opened by the person, it is on the builder, with the greeting and three suggestions.
    await page.getByRole('button', { name: 'Chat', exact: true }).click();
    await expect(chat.getByRole('tab', { name: 'Builder' })).toHaveAttribute('aria-selected', 'true');
    await expect(chat.locator('[data-notice="welcome"]')).toContainText(GREETING);
    const suggestions = chat.getByRole('group', { name: /Suggestions/ }).getByRole('button');
    await expect(suggestions).toHaveText(SUGGESTIONS);
    // Until the runner reports Codex as signed in, the input takes nothing.
    const input = chat.getByRole('textbox', { name: 'Message to the builder' });
    await expect(input).toBeDisabled();
    await expect(input).toHaveAttribute('placeholder', 'Getting Codex ready…');
    await runner.setAgent('codex', { signedIn: true, method: 'subscription' });
    await expect(input).toBeEnabled();
    await expect(input).toHaveAttribute('placeholder', 'Ask the builder');
    // A suggestion goes into the input; nothing is sent by itself.
    await suggestions.filter({ hasText: 'Make the colours warmer' }).click();
    await expect(input).toHaveValue('Make the colours warmer');
    await page.waitForTimeout(300);
    expect(runner.received.filter((t) => t.type === 'agent-run')).toEqual([]);
    // The workspace is there: the board, not the wait.
    await expect(page.getByTestId('workspace-wait')).toHaveCount(0);
    await runner.commit('Initial board', boardFiles(1));
    await expect(page.locator('.board-title')).toHaveText('Snapshot board 1');
    expect((await (await page.request.get('/api/onboarding')).json()).state).toBe('done');
  } finally {
    await context.close();
  }
});

test('a sign-in that does not end well offers to try again, to choose another or to skip; skipping leads to the board', async ({ server, world }) => {
  const handle = uniqueHandle('sid');
  await createAccount(server, handle, 'Sid Example', { firstVisit: true });
  const runner = world.runner(handle, {
    async onLogin(login, r) {
      await r.loginStep(login.id, { step: 'done', ok: false, message: 'Your organisation does not allow Claude Code.' });
    },
  });
  await runner.connect();
  const page = await world.page(handle);
  await page.goto('/');
  await expect(page).toHaveURL(/\/welcome$/);
  await withFirstSteps(page, handle);
  await expect(page.getByTestId('workspace-strip')).toHaveText('Your workspace is ready');
  await page.getByRole('radiogroup', { name: 'Which AI do you use?' }).getByText('Claude Code').click();
  await page.getByRole('button', { name: 'Continue with Claude' }).click();
  await page.getByRole('button', { name: 'Start sign-in' }).click();
  await expect(page.getByText("The sign-in didn't finish")).toBeVisible();
  await expect(page.getByText('Your organisation does not allow Claude Code.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();

  // Another: back to the choice, and again the same.
  await page.getByRole('button', { name: 'Choose another' }).click();
  await expect(page.getByRole('heading', { name: 'Which AI do you use?' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue with Claude' }).click();
  await page.getByRole('button', { name: 'Start sign-in' }).click();
  await expect(page.getByText("The sign-in didn't finish")).toBeVisible();

  // Skip for now: the board, and its first steps; the chat, which has nobody to answer, is closed.
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('first-steps').getByRole('heading', { name: 'Choose your first tiles' })).toBeVisible();
  const chat = page.getByRole('complementary', { name: 'Chat' });
  await expect(chat).toHaveCount(0);
  // Opened by the person, it says why, without a greeting.
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await expect(chat.getByText("The chat works with your own AI, and you haven't connected one yet.")).toBeVisible();
  await expect(chat.getByRole('button', { name: 'Connect your AI' })).toBeVisible();
  await expect(chat.locator('[data-notice="welcome"]')).toHaveCount(0);
  const onboarding = await (await page.request.get('/api/onboarding')).json();
  expect(onboarding).toMatchObject({ state: 'done', skipped: true, agent: null });
  // Coming back: the board, never /welcome again.
  await page.goto('/welcome');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: 'Which AI do you use?' })).toHaveCount(0);
});

test('without a subscription: what is needed, and on to the board', async ({ server, world }) => {
  const handle = uniqueHandle('nia');
  await createAccount(server, handle, 'Nia Example', { firstVisit: true });
  const page = await world.page(handle);
  await page.goto('/');
  await withFirstSteps(page, handle);
  await page.getByRole('button', { name: "I don't have any of these" }).click();
  await expect(page.getByRole('heading', { name: "You'll need one of these to chat" })).toBeVisible();
  await expect(
    page.getByText(/doesn't come with an AI of its own\. It works with your own subscription to one of these: Claude Pro or Max, a paid ChatGPT plan, GitHub Copilot, Antigravity with your Google account, or SuperGrok or X Premium Plus\./),
  ).toBeVisible();
  await expect(page.getByText('Without one you can still use your board and see what other people share with you. You can connect an AI later, in Settings, Your AI.')).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('heading', { name: 'Which AI do you use?' })).toBeVisible();
  await page.getByRole('button', { name: "I don't have any of these" }).click();
  await page.getByRole('button', { name: 'Go to my board' }).click();
  await expect(page).toHaveURL(/\/$/);
  // The board, not a chat that nobody could answer. The workspace has never connected: the First steps
  // card says so, and put away, the board does.
  const steps = page.getByTestId('first-steps');
  await expect(steps).toContainText('Your workspace is being set up, which takes about a minute. You can choose already.');
  await expect(page.getByRole('complementary', { name: 'Chat' })).toHaveCount(0);
  await expect(page.getByTestId('workspace-wait')).toHaveCount(0);
  // Nothing is wrong meanwhile, and the chat does not say that anything is offline.
  await expect(page.getByTestId('notices-button')).not.toHaveAttribute('data-dot', 'problem');
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await expect(page.locator('.chat-state')).toHaveText('Your workspace is still being set up. Try again in a moment.');
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await steps.getByRole('button', { name: 'Hide' }).click();
  await expect(page.getByTestId('workspace-wait')).toHaveText('Your workspace is still being set up. Your board appears here in a moment.');
});

test('closing the tab half way and coming back: the choice is kept, and a sign-in that runs shows again', async ({ server, world }) => {
  const handle = uniqueHandle('cleo');
  await createAccount(server, handle, 'Cleo Example', { firstVisit: true });
  const runner: FakeRunner = world.runner(handle, {
    async onLogin(login, r) {
      await r.loginStep(login.id, { step: 'link', url: 'https://claude.ai/oauth/authorize?code=true&state=made-up', userCode: null });
      await r.askForCode(login.id);
    },
  });
  await runner.connect();
  const page = await world.page(handle);
  await page.goto('/');
  await page.getByRole('radiogroup', { name: 'Which AI do you use?' }).getByText('Claude Code').click();
  await page.getByRole('button', { name: 'Continue with Claude' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to Claude Code' })).toBeVisible();

  // The tab goes; another one comes back to the choice.
  const context = page.context();
  await page.close();
  const again = await context.newPage();
  await again.goto('/');
  await expect(again).toHaveURL(/\/welcome$/);
  await expect(again.getByRole('radio', { name: /Claude Code/ })).toBeChecked();
  await again.getByRole('button', { name: 'Continue with Claude' }).click();
  await again.getByRole('button', { name: 'Start sign-in' }).click();
  await expect(again.getByLabel('Code from claude.ai')).toBeEnabled();

  // Gone again while the sign-in waits for the code: it shows again, and goes on.
  await again.close();
  const third = await context.newPage();
  await third.goto('/');
  await expect(third).toHaveURL(/\/welcome$/);
  await expect(third.getByRole('heading', { name: 'Sign in to Claude Code' })).toBeVisible();
  // A page loaded while the workspace waits for the code knows only that last step: the field.
  await third.getByLabel(/^Code from/).fill('made-up-code#state');
  await third.getByRole('button', { name: 'Continue' }).click();
  await expect(third.getByRole('heading', { name: 'Claude Code is connected' })).toBeVisible();
  expect(runner.codes).toEqual(['made-up-code#state']);
  await third.getByRole('button', { name: 'Go to my board' }).click();
  await expect(third.getByRole('complementary', { name: 'Chat' }).locator('[data-notice="welcome"]')).toContainText('Claude Code is connected and builds your board here.');
});

test('after the sign-in the First steps come first, on a phone and on a wide screen, and lead to the chat; put away, a wide screen opens it by itself', async ({ browser, server, world }) => {
  const handle = uniqueHandle('pia');
  await createAccount(server, handle, 'Pia Example', { firstVisit: true });
  const runner = world.runner(handle, {
    async onLogin(login, r) {
      await r.loginStep(login.id, { step: 'done', ok: true, message: 'Signed in to Codex.' });
    },
  });
  await runner.connect();
  await runner.commit('Initial board', { 'board.json': JSON.stringify({ version: 1, title: 'My board', pinned: [] }), 'theme.json': JSON.stringify(DEFAULT_THEME) });
  const { signIn } = await import('../support/server.ts');
  const phone = await browser.newContext({ baseURL: server.url, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const wide = await browser.newContext({ baseURL: server.url, viewport: { width: 1280, height: 800 } });
  try {
    await signIn(phone, server, handle);
    const page = await phone.newPage();
    await page.goto('/');
    await page.getByRole('radiogroup', { name: 'Which AI do you use?' }).getByText('Codex').click();
    await page.getByRole('button', { name: 'Continue with ChatGPT' }).click();
    await page.getByRole('button', { name: 'Start sign-in' }).click();
    await expect(page.getByRole('heading', { name: 'Codex is connected' })).toBeVisible();
    await runner.setAgent('codex', { signedIn: true, method: 'subscription' });
    await page.getByRole('button', { name: 'Go to my board' }).click();

    // The first load on the phone: the first step, and no chat over it.
    const card = page.getByTestId('first-steps');
    const chat = page.getByRole('complementary', { name: 'Chat' });
    await expect(card.getByText('Step 1 of 2')).toBeVisible();
    await page.waitForTimeout(500);
    await expect(chat).toHaveCount(0);

    // At their end the steps lead to the builder, with the greeting and its suggestions.
    await card.getByRole('button', { name: 'Skip' }).click();
    await expect(card.getByText('Step 2 of 2')).toBeVisible();
    await card.getByRole('button', { name: 'Skip' }).click();
    await expect(card.getByRole('heading', { name: 'Your AI is connected' })).toBeVisible();
    await expect(chat).toHaveCount(0);
    await card.getByRole('button', { name: 'Write to the builder' }).click();
    await expect(chat.getByRole('tab', { name: 'Builder' })).toHaveAttribute('aria-selected', 'true');
    await expect(chat.locator('[data-notice="welcome"]')).toContainText(GREETING);
    await expect(chat.getByRole('group', { name: /Suggestions/ }).getByRole('button')).toHaveText(SUGGESTIONS);
    await fitsWidth(page);

    // Nothing was sent, so `first` is still true. The card put away, a phone still shows the tiles first.
    expect((await (await page.request.get('/api/onboarding')).json()).first).toBe(true);
    await page.getByRole('button', { name: 'Back to the board', exact: true }).click();
    await expect(chat).toHaveCount(0);
    await page.reload();
    await card.getByRole('button', { name: 'Hide' }).click();
    await page.reload();
    await expect(page.locator('.board-title')).toHaveText('My board');
    await page.waitForTimeout(500);
    await expect(card).toHaveCount(0);
    await expect(chat).toHaveCount(0);
    // Nothing in the browser's storage names who used it.
    expect(await page.evaluate(() => JSON.stringify(Object.entries(window.localStorage)))).not.toContain(handle);

    // A wide screen: the First steps first there too. Put away, the chat opens at the next load while `first` is true.
    await signIn(wide, server, handle);
    const desk = await wide.newPage();
    await desk.goto('/');
    await expect(desk.getByTestId('first-steps').getByText('Step 1 of 2')).toBeVisible();
    await desk.getByTestId('first-steps').getByRole('button', { name: 'Hide' }).click();
    await desk.waitForTimeout(500);
    await expect(desk.getByRole('complementary', { name: 'Chat' })).toHaveCount(0);
    await desk.reload();
    await expect(desk.getByRole('complementary', { name: 'Chat' }).locator('[data-notice="welcome"]')).toContainText(GREETING);
  } finally {
    await phone.close();
    await wide.close();
  }
});

test('an account without an onboarding record never sees /welcome, and its chat does not open by itself', async ({ world }) => {
  const { page } = await world.user('olda');
  await page.goto('/welcome');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('.board-title')).toHaveText('Snapshot board 1');
  await expect(page.getByRole('complementary', { name: 'Chat' })).toHaveCount(0);
  expect(await (await page.request.get('/api/me')).json()).toMatchObject({ onboarding: 'done', admin: false });
});

test('/welcome on a phone, on a dark system, and with the keyboard only', async ({ browser, server }) => {
  const handle = uniqueHandle('kai');
  await createAccount(server, handle, 'Kai Example', { firstVisit: true });
  const context = await browser.newContext({ baseURL: server.url, viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true, colorScheme: 'dark' });
  try {
    const { signIn } = await import('../support/server.ts');
    await signIn(context, server, handle);
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Which AI do you use?' })).toBeVisible();
    await fitsWidth(page);
    // A new account has chosen no look yet: /welcome shows the standard look, light also on a dark
    // system, its card light and its words dark.
    await expect(page.locator('html')).toHaveAttribute('data-style', 'day');
    await expect(page.locator('html')).toHaveAttribute('data-mode', 'light');
    const colours = await page.locator('.onb-card').evaluate((card) => {
      const lum = (c: string) => (c.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).reduce((sum, v) => sum + Number(v), 0);
      const style = getComputedStyle(card);
      return { background: lum(style.backgroundColor), text: lum(getComputedStyle(card.querySelector('.auth-title')!).color) };
    });
    expect(colours.background).toBeGreaterThan(700);
    expect(colours.text).toBeLessThan(100);
    for (const button of ['Continue', "I don't have any of these"]) {
      const box = await page.getByRole('button', { name: button }).boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= 360).toBe(true);
    }

    // The keyboard only: into the choice, down to Codex, on to the sign-in, and back.
    for (let i = 0; i < 12 && !(await page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.name === 'welcome-agent')); i++) await page.keyboard.press('Tab');
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('radio', { name: /Codex/ })).toBeChecked();
    for (let i = 0; i < 6 && !(await page.evaluate(() => document.activeElement?.textContent === 'Continue with ChatGPT')); i++) await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Sign in to Codex' })).toBeFocused();
    await fitsWidth(page);
    for (let i = 0; i < 12 && !(await page.evaluate(() => document.activeElement?.textContent === 'Back')); i++) await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Which AI do you use?' })).toBeFocused();
    await page.getByRole('button', { name: "I don't have any of these" }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: "You'll need one of these to chat" })).toBeFocused();
    await fitsWidth(page);
  } finally {
    await context.close();
  }
});
