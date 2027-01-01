// The First steps card on a person's own board: what a person who registered on a server that makes
// workspaces on request and takes them on people's own computers (WORKSPACE_MODE=hybrid) sees on an
// empty board: two steps, the tiles and the look, and then one offer, to connect their own AI, which
// asks for the workspace, waits for it and signs in with one press, and ends at the builder's chat.
// What the chat and the settings say before there is an AI, "Not now", Hide and the account menu's
// entry, German, a phone, an account with everything done, one past the first steps whose AI is signed
// out, and a page account acted for. The offer also on a server without a place left, after a request
// that ended without a workspace, on a board that waits for a workspace of one's own, with the way
// back, and on a server that takes only people's own computers. An invited person who goes on without an
// AI chooses tiles while the workspace is still being made, and is offered none when it cannot be. The first step's two
// questions: the tiles suggested from the answers and added with one press, Skip and the ways back to
// it, German on a phone, and a board with a workspace, which is also suggested Weather. The second
// step's looks: tried on the board, kept only when taken, skipped, asked once and only in the browser
// that began the board, with a workspace and by keyboard, and small on a phone. On a desk the
// tiles the answers come to so far stand beside the questions as examples; and Today, which has nothing
// to say on a board without a tile, comes with the first one.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import { DEFAULT_THEME } from '../../shell/src/shared/theme.ts';
import { StandInProvisioner } from '../api/support/stand-in-provisioner.ts';
import { firstLookKey, firstStepsKey, firstTilesKey } from '../../shell/src/entry/first-visit/marks.ts';
import { FakeRunner } from '../support/fake-runner.ts';
import { startServerHub } from '../support/hub.ts';
import { codeOf, newBrowserContext, nthMail, startMailHub, type MailHub } from '../support/mail.ts';
import { apiCall, boardFiles, createAccount, expect, PASSWORD, signIn, test as base, uniqueHandle } from '../support/server.ts';
import { chooseInMenu, menuEntry, openSetting } from '../support/menu.ts';
import { fitsWidth } from '../support/page.ts';
import { G } from '../support/german.ts';

interface Hybrid {
  mail: MailHub;
  stand: StandInProvisioner;
}

const test = base.extend<object, { hybrid: Hybrid }>({
  hybrid: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-first-steps-'));
      const socket = path.join(folder, 'hub.sock');
      const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'hybrid', PROVISIONER_SOCKET: socket, MAX_WORKSPACES: '8' } });
      const stand = new StandInProvisioner(socket, mail.server.admin('provisioner-token'));
      expect(await stand.connect()).toBe(200);
      await use({ mail, stand });
      await stand.disconnect();
      await mail.stop();
      fs.rmSync(folder, { recursive: true, force: true });
    },
    { scope: 'worker' },
  ],
});

/** An account opened with a mail address on the hub, signed in in `context`. */
async function register(context: BrowserContext, mail: MailHub, handle: string): Promise<void> {
  const address = `${handle}@example.org`;
  const send = async (url: string, data: unknown) => {
    const res = await context.request.post(`${mail.server.url}${url}`, { data, headers: { origin: mail.server.url } });
    return { status: res.status(), body: await res.json().catch(() => null) };
  };
  expect((await send('/api/codes', { purpose: 'signup', address, language: 'en' })).status).toBe(202);
  const code = codeOf(await nthMail(mail.relay, address, 1));
  expect((await send('/api/codes/current/verify', { code })).status).toBe(200);
  for (let attempt = 0; ; attempt++) {
    const made = await send('/api/signup', { handle, name: 'Ada Example', password: PASSWORD, language: 'en' });
    if (made.status === 201) break;
    // At most two passwords are hashed at once: wait for a turn.
    if (made.status !== 429 || attempt > 20) throw new Error(`could not open ${handle}: ${made.status} ${JSON.stringify(made.body)}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

/** A hub of its own for one test, open to anyone, with `env`; `socket` is a path for a provisioner's socket. */
async function ownHub(env: (socket: string) => Record<string, string>, use: (mail: MailHub) => Promise<void>): Promise<void> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-first-steps-'));
  const mail = await startMailHub({ env: { REGISTRATION: 'open', ...env(path.join(folder, 'hub.sock')) } });
  try {
    await use(mail);
  } finally {
    await mail.stop();
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

const card = (page: Page) => page.getByRole('region', { name: 'First steps' });
const steps = (page: Page) => card(page).getByRole('list', { name: 'Steps' }).getByRole('listitem');
/** The one step the card shows. */
const step = (page: Page) => steps(page).first();
/** The offer to connect an AI, after the steps, and what stands in its place. */
const offer = (page: Page) => card(page).getByTestId('ai-offer');
const stored = (page: Page, handle: string) => page.evaluate((key) => window.localStorage.getItem(key), firstStepsKey(handle));

test('a registered person: two steps, then the offer: one AI picked, and the workspace, the sign-in and the chat come by themselves', async ({ browser, hybrid }) => {
  const { mail, stand } = hybrid;
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  const runners: FakeRunner[] = [];
  try {
    const handle = uniqueHandle('ada');
    await register(context, mail, handle);
    const page = await context.newPage();
    await page.goto('/');

    // The card stands in place of "Nothing here yet"; it shows the first step alone, and how far along that is.
    await expect(card(page)).toBeVisible();
    await expect(page.getByText('Nothing here yet.')).toHaveCount(0);
    await expect(page.getByText(/Tell the builder/)).toHaveCount(0);
    await expect(card(page).getByText('Step 1 of 2')).toBeVisible();
    await expect(steps(page)).toHaveCount(1);
    await expect(step(page).getByRole('heading')).toHaveText('Choose your first tiles');
    await expect(step(page)).toHaveAttribute('data-next', '');
    await expect(step(page).getByText('Next step')).toBeHidden();
    await expect(step(page).getByRole('radiogroup', { name: 'Who uses your board?' })).toBeVisible();
    await expect(step(page).getByRole('button', { name: 'Show suggestions' })).toBeVisible();
    await expect(card(page).getByRole('link', { name: 'How it works' })).toHaveAttribute('href', '/help');
    await expect(offer(page)).toHaveCount(0);

    // Nothing says that a workspace is offline: there is none.
    await expect(page.getByTestId('notices-button')).not.toHaveAttribute('data-dot', 'problem');
    await expect(page.getByRole('button', { name: 'No AI yet' })).toBeVisible();

    // The chat says what is true, and leads to the offer.
    await page.getByRole('button', { name: 'Chat', exact: true }).click();
    const chat = page.getByRole('complementary', { name: 'Chat' });
    await expect(chat.getByTestId('chat-no-workspace')).toContainText("The chat works with your own AI, and you haven't connected one yet.");
    await expect(chat).not.toContainText('offline');
    await expect(chat).not.toContainText('Ask the builder');
    await expect(chat.getByText('What the assistant does')).toBeVisible();
    await chat.getByRole('tab', { name: 'Builder' }).click();
    await expect(chat.getByText('What the builder does')).toBeVisible();
    const input = chat.getByRole('textbox', { name: 'Message to the builder' });
    await expect(input).toBeDisabled();
    await expect(input).toHaveAttribute('placeholder', 'No AI yet');
    await chat.getByRole('button', { name: 'Connect your AI' }).click();
    await expect(chat).toHaveCount(0);
    const heading = offer(page).getByRole('heading', { name: 'Connect your AI' });
    await expect(heading).toBeFocused();
    // Asked for before the steps were done: "Not now" leads back to them.
    await offer(page).getByRole('button', { name: 'Not now' }).click();
    await expect(card(page).getByText('Step 1 of 2')).toBeVisible();

    // So do the settings.
    await openSetting(page, 'Your AI');
    const agents = page.getByRole('dialog', { name: 'Your AI' });
    await expect(agents.getByTestId('agents-no-workspace')).toContainText("You haven't connected an AI yet.");
    await expect(agents).not.toContainText('offline');
    await expect(agents).not.toContainText('The AIs you can connect appear here in a moment.');
    await agents.getByRole('button', { name: 'Connect your AI' }).click();
    await expect(heading).toBeFocused();
    await offer(page).getByRole('button', { name: 'Not now' }).click();

    // The first step, the other way: a ready-made tile from the gallery, which a board on the hub takes by itself.
    await page.goto('/gallery');
    const countdown = page.locator('article.gallery-card[data-entry="st_countdown"]');
    await countdown.getByRole('button', { name: 'Add to my board' }).click();
    await expect(countdown.locator('.gallery-added')).toBeVisible();
    await page.goto('/');
    await expect(card(page).getByText('Step 2 of 2')).toBeVisible();
    await expect(step(page).getByRole('heading')).toHaveText('Choose your look');
    await step(page).getByRole('button', { name: 'Skip' }).click();

    // The card makes its one offer: an AI by its subscription's name.
    await expect(steps(page)).toHaveCount(0);
    await expect(heading).toBeVisible();
    const choices = offer(page).getByRole('radiogroup', { name: 'Connect your AI' });
    await expect(choices.locator('.choice-name')).toHaveText(['Claude', 'ChatGPT', 'GitHub Copilot', 'Google AI', 'Grok', 'OpenCode']);
    await expect(offer(page).getByRole('button', { name: 'Connect', exact: true })).toBeDisabled();

    // One press: the workspace is asked for, with the words of /welcome while it is made; the tile stays
    // on the board, and nothing is offline meanwhile.
    await choices.getByText('Claude', { exact: true }).click();
    await offer(page).getByRole('button', { name: 'Connect Claude' }).click();
    const job = await stand.waitForJob((j) => j.handle === handle && j.type === 'create');
    await expect(offer(page).getByTestId('workspace-strip')).toContainText('Setting up a place for your AI');
    await expect(offer(page)).toContainText('Then you sign in to Claude: the page for it opens here by itself.');
    await expect(heading).toBeFocused();
    await expect(choices).toHaveCount(0);
    await expect(page.locator('.topbar .ws-offline')).toHaveCount(0);
    await expect(page.getByTestId('workspace-wait')).toHaveCount(0);
    await expect(page.locator('.grid .tile')).toHaveCount(1);
    await expect(page.getByTestId('notices-button')).not.toHaveAttribute('data-dot', 'problem');

    // The workspace is there: the sign-in starts by itself, without the question how long it holds.
    await stand.steps(job.id);
    expect((await stand.done(job.id, true)).status).toBe(200);
    const runner = new FakeRunner(mail.server.url, job.token!, {
      async onLogin(login, r) {
        await r.loginStep(login.id, { step: 'link', url: 'https://claude.ai/oauth/authorize?code=true&state=made-up', userCode: null });
        await r.askForCode(login.id);
      },
    });
    runners.push(runner);
    await runner.connect();
    const signin = page.getByRole('dialog', { name: 'Connect Claude' });
    await expect(signin.getByTestId('signin-host')).toHaveText('claude.ai');
    await expect(signin.getByRole('radiogroup', { name: 'Stay signed in' })).toHaveCount(0);
    await signin.getByLabel(/^Code from/).fill('made-up-code#state');
    await signin.getByRole('button', { name: 'Continue' }).click();

    // Signed in: the window goes, and the chat is open on the builder with first requests to press.
    await expect(signin).toHaveCount(0);
    await expect(chat.getByRole('tab', { name: 'Builder' })).toHaveAttribute('aria-selected', 'true');
    await runner.setAgent('claude', { signedIn: true, method: 'subscription' });
    await expect(input).toBeEnabled();
    await expect(offer(page).getByRole('heading')).toHaveText('Your AI is connected');
    await expect(offer(page).getByRole('button', { name: 'Write to the builder' })).toBeVisible();
    const suggestions = chat.getByRole('group', { name: /Suggestions/ }).getByRole('button');
    await expect(suggestions).toHaveText(['A list of what’s in the freezer', 'Whose turn it is to bring cake', 'Make the colours warmer']);
    // One fills the input; nothing is sent.
    await suggestions.filter({ hasText: 'Make the colours warmer' }).click();
    await expect(input).toHaveValue('Make the colours warmer');
    await page.waitForTimeout(300);
    expect(runner.received.filter((trigger) => trigger.type === 'agent-run')).toEqual([]);

    // Sent: everything is done, and the browser keeps that for the next load.
    await chat.getByRole('button', { name: 'Send' }).click();
    await expect(card(page)).toContainText('Everything is set up. Add another tile any time with +.');
    await expect(steps(page)).toHaveCount(0);
    await expect(offer(page)).toHaveCount(0);
    await expect.poll(() => stored(page, handle)).toBe('done');
    await page.reload();
    await expect(page.locator('.board-title')).toBeVisible();
    await page.waitForTimeout(300);
    await expect(card(page)).toHaveCount(0);
  } finally {
    for (const runner of runners) await runner.disconnect();
    await context.close();
  }
});

test('Hide puts the card away, also after a reload; the board and the account menu bring it back; in German', async ({ browser, hybrid }) => {
  const { mail } = hybrid;
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  try {
    const handle = uniqueHandle('bea');
    await register(context, mail, handle);
    const page = await context.newPage();
    await page.goto('/');
    await expect(card(page)).toBeVisible();

    await card(page).getByRole('button', { name: 'Hide' }).click();
    await expect(card(page)).toHaveCount(0);
    await expect(page.locator('.account-button')).toBeFocused();
    const empty = page.locator('.empty');
    await expect(empty).toContainText('Nothing here yet.');
    await expect(empty.getByRole('button', { name: 'Suggest tiles' })).toBeVisible();
    await expect(empty).toContainText('or take one from the gallery.');
    await expect(empty).toContainText('For tiles made just for you, connect your AI.');
    await page.reload();
    await expect(empty).toContainText('or take one from the gallery.');
    await page.waitForTimeout(300);
    await expect(card(page)).toHaveCount(0);
    expect(await stored(page, handle)).toBe('hidden');
    // What the browser keeps names nobody.
    expect(await page.evaluate(() => JSON.stringify(Object.entries(window.localStorage)))).not.toContain(handle);

    // The empty board's sentence leads to the offer.
    await empty.getByRole('button', { name: 'connect your AI' }).click();
    await expect(card(page)).toBeVisible();
    await expect(offer(page).getByRole('heading', { name: 'Connect your AI' })).toBeFocused();
    expect(await stored(page, handle)).toBeNull();

    // The account menu's entry: the card again, its heading focused; a later load shows it by itself.
    await card(page).getByRole('button', { name: 'Hide' }).click();
    await page.getByRole('button', { name: 'Account: Ada Example' }).click();
    await chooseInMenu(page, 'First steps');
    await expect(card(page)).toBeVisible();
    await expect(card(page).getByRole('heading', { name: 'First steps', exact: true })).toBeFocused();
    await page.reload();
    await expect(card(page)).toBeVisible();

    // German.
    expect(await apiCall(page, mail.server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
    await page.reload();
    const german = page.getByRole('region', { name: G('First steps') });
    await expect(german).toBeVisible();
    await expect(german.getByText(G('Step {n} of {total}', { n: 1, total: 2 }))).toBeVisible();
    await expect(german.getByRole('heading', { name: G('Choose your first tiles') })).toBeVisible();
    await expect(german.getByRole('button', { name: G('Show suggestions') })).toBeVisible();
    await expect(german.getByRole('link', { name: G('How it works') })).toBeVisible();
    await expect(page.getByRole('button', { name: G('No AI yet') })).toBeVisible();
    await german.getByRole('button', { name: G('Hide') }).click();
    await expect(page.locator('.empty')).toContainText(G('Nothing here yet.'));
    await expect(page.locator('.empty').getByRole('button', { name: G('connect your AI') })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('on a phone the card shows its one step, nothing wider than the screen', async ({ browser, hybrid }) => {
  const { mail } = hybrid;
  const context = await newBrowserContext(browser, mail.server, { isMobile: true, hasTouch: true });
  try {
    const handle = uniqueHandle('cleo');
    await register(context, mail, handle);
    const page = await context.newPage();
    await page.goto('/');
    await expect(card(page)).toBeVisible();
    await expect(steps(page)).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    for (const target of await card(page).locator('button, a').all()) {
      const box = await target.boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true);
    }
    // The card and its step fit on the first screen.
    const box = (await card(page).boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    // What goes on looks like none of the answers: as wide as the step, and higher.
    const onward = step(page).getByRole('button', { name: 'Show suggestions' });
    const words = (await step(page).locator('.first-step-words').boundingBox())!;
    const goes = (await onward.boundingBox())!;
    expect(goes.width).toBeCloseTo(words.width, 0);
    for (const pill of await step(page).locator('.arrive-topic').all()) expect((await pill.boundingBox())!.height).toBeLessThan(goes.height);
    // On a small screen Chat's button, which lies there, is out of its way, and back once it is not over it.
    await page.setViewportSize({ width: 360, height: 560 });
    const dock = page.locator('.board-dock');
    await expect(dock).toHaveCSS('opacity', '0');
    const low = (await onward.boundingBox())!;
    const chat = (await dock.boundingBox())!;
    expect(low.y).toBeLessThan(chat.y + chat.height);
    expect(low.y + low.height).toBeGreaterThan(chat.y);
    await page.touchscreen.tap(chat.x + chat.width / 2, Math.min(low.y + low.height, chat.y + chat.height) - 4);
    await expect(step(page).getByText('Suggested for you')).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Chat' })).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 1400 });
    await expect(dock).toHaveCSS('opacity', '1');
  } finally {
    await context.close();
  }
});

/** Answers the first step's two questions on `page`'s card. */
async function answer(page: Page, who: string, ...topics: string[]): Promise<void> {
  // The radio itself is hidden behind its words, as in every segmented choice of the page.
  await step(page).locator('label', { hasText: who }).click();
  for (const topic of topics) await step(page).getByRole('button', { name: topic }).click();
}
const suggestedTitles = (page: Page) => step(page).locator('.arrive-list .arrive-title').allTextContents();

test('the first step: two answers, four tiles suggested, three ticked and added with one press; the card goes on', async ({ browser, hybrid }) => {
  const { mail } = hybrid;
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  try {
    const handle = uniqueHandle('kai');
    await register(context, mail, handle);
    const page = await context.newPage();
    await page.goto('/');
    await expect(step(page).getByRole('heading')).toHaveText('Choose your first tiles');

    // The answers: one of three, and any of four, which stay pressed.
    await answer(page, 'A flatshare', 'Everyday and shopping');
    await expect(step(page).getByRole('radio', { name: 'A flatshare' })).toBeChecked();
    await expect(step(page).getByRole('button', { name: 'Everyday and shopping' })).toHaveAttribute('aria-pressed', 'true');
    await expect(step(page).getByRole('button', { name: 'Money' })).toHaveAttribute('aria-pressed', 'false');
    await step(page).getByRole('button', { name: 'Show suggestions' }).click();

    // The suggestions, the first three ticked; Weather, with its script, is not among them on a board without a workspace.
    await expect(step(page).getByText('Suggested for you')).toBeVisible();
    expect(await suggestedTitles(page)).toEqual(['Notebook', 'Chores', 'Shared to-dos', 'Shopping list']);
    const boxes = step(page).getByRole('checkbox');
    await expect(boxes.nth(0)).toBeChecked();
    await expect(boxes.nth(2)).toBeChecked();
    await expect(boxes.nth(3)).not.toBeChecked();
    // Unticking says so on the button; ticking again too.
    await boxes.nth(1).uncheck();
    await expect(step(page).getByRole('button', { name: 'Add 2 tiles' })).toBeVisible();
    await boxes.nth(1).check();

    // Changing the answers keeps them.
    await step(page).getByRole('button', { name: 'Change answers' }).click();
    await expect(step(page).getByRole('radio', { name: 'A flatshare' })).toBeChecked();
    await step(page).getByRole('button', { name: 'Show suggestions' }).click();

    await step(page).getByRole('button', { name: 'Add 3 tiles' }).click();
    const added = card(page).getByTestId('first-steps-brought');
    await expect(added).toHaveText('Added 3 tiles. Press one to make your first entry.');
    await expect(page.locator('.grid .tile')).toHaveCount(3);
    await expect(card(page).getByText('Step 2 of 2')).toBeVisible();
    await expect(step(page).getByRole('heading')).toHaveText('Choose your look');
    // Said once: it is gone with the next step.
    await step(page).getByRole('button', { name: 'Skip' }).click();
    await expect(offer(page)).toBeVisible();
    await expect(added).toHaveCount(0);
    // Nothing of the answers is kept.
    expect(await page.evaluate(() => JSON.stringify(Object.entries(window.localStorage)))).not.toMatch(/flatshare|everyday/);
  } finally {
    await context.close();
  }
});

test('on a desk the tiles the answers come to stand beside the questions as examples; a phone asks for none; Today comes with the first tile', async ({ browser, hybrid }) => {
  const { mail } = hybrid;
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  const phone = await newBrowserContext(browser, mail.server, { isMobile: true, hasTouch: true });
  try {
    const handle = uniqueHandle('lou');
    await register(context, mail, handle);
    const page = await context.newPage();
    await page.goto('/');
    const examples = page.getByRole('group', { name: 'Examples with made-up data' });
    const names = () =>
      examples.locator('.arrive-example').evaluateAll((tiles) =>
        tiles
          .sort((a, b) => Number(getComputedStyle(a).order) - Number(getComputedStyle(b).order))
          .map((tile) => tile.querySelector('.arrive-example-name')?.textContent),
      );
    await expect(examples.locator('iframe')).toHaveCount(4);
    // Beside the questions, not under them.
    const [words, beside] = await Promise.all([step(page).locator('.first-step-words').boundingBox(), examples.boundingBox()]);
    expect(beside!.x).toBeGreaterThanOrEqual(words!.x + words!.width);
    expect(beside!.y).toBeLessThan(words!.y + 20);
    // They are to look at: nothing to press, and out of the keyboard's way.
    await expect(examples.getByRole('button')).toHaveCount(0);
    for (const frame of await examples.locator('iframe').all()) await expect(frame).toHaveAttribute('inert');
    // The board has no tile and nothing to say of the day yet.
    await expect(page.locator('section.today')).toHaveCount(0);

    // The answers change them, and the list that follows names the same four.
    await answer(page, 'A flatshare', 'Everyday and shopping');
    await expect.poll(names).toEqual(['Notebook', 'Chores', 'Shared to-dos', 'Shopping list']);
    await expect(examples.locator('.arrive-example', { hasText: 'Chores' }).frameLocator('iframe').getByText('Bathroom').filter({ visible: true }).first()).toBeVisible();
    await step(page).getByRole('button', { name: 'Show suggestions' }).click();
    await expect(step(page).getByText('Suggested for you')).toBeVisible();
    expect(await suggestedTitles(page)).toEqual(await names());

    // On a phone the questions stand alone, and the gallery is asked for with the suggestions only.
    await signIn(phone, mail.server, handle);
    const small = await phone.newPage();
    const asked: string[] = [];
    small.on('request', (request) => {
      if (new URL(request.url()).pathname.startsWith('/api/library')) asked.push(request.url());
    });
    await small.goto('/');
    await expect(step(small).getByRole('button', { name: 'Show suggestions' })).toBeVisible();
    await small.waitForTimeout(500);
    expect(asked).toEqual([]);
    await expect(small.getByTestId('arrive-examples')).toHaveCount(0);

    await step(page).getByRole('button', { name: 'Add 3 tiles' }).click();
    await expect(page.locator('.grid .tile')).toHaveCount(3);
    await expect(examples).toHaveCount(0);
    await expect(page.locator('section.today')).toBeVisible();
  } finally {
    await phone.close();
    await context.close();
  }
});

test('Skip: the card goes on, also after a reload; the empty board\'s Suggest tiles and the gallery\'s line bring the questions back', async ({ browser, hybrid }) => {
  const { mail } = hybrid;
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  try {
    const handle = uniqueHandle('lou');
    await register(context, mail, handle);
    const page = await context.newPage();
    await page.goto('/');
    await step(page).getByRole('button', { name: 'Skip' }).click();
    await expect(card(page).getByText('Step 2 of 2')).toBeVisible();
    await expect(step(page).getByRole('heading')).toHaveText('Choose your look');
    expect(await page.evaluate((key) => window.localStorage.getItem(key), firstTilesKey(handle))).toBe('skipped');
    // Below the card, the empty board's way back, without its sentence about the AI: the card says that.
    const empty = page.locator('.empty');
    await expect(empty.getByRole('button', { name: 'Suggest tiles' })).toBeVisible();
    await expect(empty).toContainText('or take one from the gallery.');
    await expect(empty).not.toContainText('For tiles made just for you');
    await page.reload();
    await expect(card(page).getByText('Step 2 of 2')).toBeVisible();

    // Suggest tiles: the questions again, the heading focused; the empty board's text goes meanwhile.
    await empty.getByRole('button', { name: 'Suggest tiles' }).click();
    await expect(card(page).getByRole('heading', { name: 'First steps', exact: true })).toBeFocused();
    await expect(step(page).getByRole('heading')).toHaveText('Choose your first tiles');
    await expect(empty).toHaveCount(0);
    await answer(page, 'Just me', 'Money');
    await step(page).getByRole('button', { name: 'Show suggestions' }).click();
    await expect(step(page).getByText('Suggested for you')).toBeVisible();
    expect(await suggestedTitles(page)).toEqual(['Notebook', 'Budget', 'Contracts', 'Meter readings']);
    // The suggestions have no Skip of their own: back to the answers, and Skip there.
    await step(page).getByRole('button', { name: 'Change answers' }).click();
    await step(page).getByRole('button', { name: 'Skip' }).click();
    await expect(step(page).getByRole('heading')).toHaveText('Choose your look');

    // The gallery's line.
    await page.goto('/gallery');
    await page.getByRole('button', { name: 'Not sure where to start? Answer two questions' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(step(page).getByRole('heading')).toHaveText('Choose your first tiles');
  } finally {
    await context.close();
  }
});

/** The look the page shows. */
const lookShown = (page: Page) => page.locator('html').getAttribute('data-style');
/** The style of the board's theme.json, as the server has it. */
const lookKept = async (page: Page) => ((await (await page.request.get('/api/board')).json()) as { theme: { style: string } }).theme.style;
const looks = (page: Page) => step(page).getByRole('radiogroup', { name: 'Look' }).getByRole('radio');

test('the second step: a look shows on the board at a press and is kept only with "Use this look"; who leaves finds the board as it was; another browser is not asked', async ({ browser, hybrid }) => {
  const { mail } = hybrid;
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  const second = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  try {
    const handle = uniqueHandle('nia');
    await register(context, mail, handle);
    const page = await context.newPage();
    await page.goto('/');
    await step(page).getByRole('button', { name: 'Skip' }).click();
    await expect(step(page).getByRole('heading')).toHaveText('Choose your look');
    await expect(step(page)).toHaveAttribute('data-next', '');
    // The looks of the settings, the board's own first and chosen; the styles from before them are in the settings only.
    await expect(looks(page).first()).toHaveAccessibleName(/^Coloured tiles: /);
    await expect(looks(page).first()).toBeChecked();
    await expect(step(page).getByRole('radio', { name: /^Paper/ })).toHaveCount(0);

    // Tried: the page has it at once, the server nothing of it. One right after the other, also back to the first.
    await step(page).getByRole('radio', { name: /^Terminal/ }).click();
    await expect.poll(() => lookShown(page)).toBe('terminal');
    await expect(step(page).getByRole('radio', { name: /^Terminal/ })).toBeChecked();
    await step(page).getByRole('radio', { name: /^Glazed tiles/ }).click();
    await step(page).getByRole('radio', { name: /^Coloured tiles/ }).click();
    await expect(looks(page).first()).toBeChecked();
    await expect.poll(() => lookShown(page)).toBe(DEFAULT_THEME.style);
    await step(page).getByRole('radio', { name: /^Glazed tiles/ }).click();
    await expect.poll(() => lookShown(page)).toBe('glaze');
    expect(await lookKept(page)).toBe(DEFAULT_THEME.style);

    // Hidden, and loaded anew: the board as it was, and the question still there.
    await card(page).getByRole('button', { name: 'Hide' }).click();
    await expect.poll(() => lookShown(page)).toBe(DEFAULT_THEME.style);
    await chooseInMenu(page, 'First steps');
    await expect(step(page).getByRole('heading')).toHaveText('Choose your look');
    await step(page).getByRole('radio', { name: /^Terminal/ }).click();
    await expect.poll(() => lookShown(page)).toBe('terminal');
    await page.reload();
    await expect(step(page).getByRole('heading')).toHaveText('Choose your look');
    expect(await lookShown(page)).toBe(DEFAULT_THEME.style);

    // Taken: kept, said, and the card goes on.
    await step(page).getByRole('radio', { name: /^Terminal/ }).click();
    await step(page).getByRole('button', { name: 'Use this look' }).click();
    await expect(card(page).getByTestId('first-steps-brought')).toHaveText('Your board has the look Terminal now.');
    await expect(card(page).getByRole('heading', { name: 'First steps', exact: true })).toBeFocused();
    await expect(offer(page)).toBeVisible();
    await expect.poll(() => lookKept(page)).toBe('terminal');
    await page.reload();
    await expect(offer(page)).toBeVisible();
    await expect(card(page).getByTestId('first-steps-brought')).toHaveCount(0);
    expect(await lookShown(page)).toBe('terminal');
    expect(await page.evaluate((key) => window.localStorage.getItem(key), firstLookKey(handle))).toBe('answered');

    // Another browser, where the empty board begins with its tiles again: a chosen look is not asked about.
    await signIn(second, mail.server, handle);
    const other = await second.newPage();
    await other.goto('/');
    await step(other).getByRole('button', { name: 'Skip' }).click();
    await expect(offer(other)).toBeVisible();
  } finally {
    await second.close();
    await context.close();
  }
});

test('the look skipped: the board keeps its own and nobody asks again, in this browser or another', async ({ browser, hybrid }) => {
  const { mail } = hybrid;
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  const second = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  try {
    const handle = uniqueHandle('ole');
    await register(context, mail, handle);
    const page = await context.newPage();
    await page.goto('/');
    await answer(page, 'Just me', 'Money');
    await step(page).getByRole('button', { name: 'Show suggestions' }).click();
    await step(page).getByRole('button', { name: 'Add 3 tiles' }).click();
    await expect(step(page).getByRole('heading')).toHaveText('Choose your look');

    // A browser that has not seen the board begin does not ask.
    await signIn(second, mail.server, handle);
    const other = await second.newPage();
    await other.goto('/');
    await expect(offer(other)).toBeVisible();

    await step(page).getByRole('radio', { name: /^Tear-off calendar/ }).click();
    await expect.poll(() => lookShown(page)).toBe('leaf');
    await step(page).getByRole('button', { name: 'Skip' }).click();
    await expect(offer(page)).toBeVisible();
    await expect.poll(() => lookShown(page)).toBe(DEFAULT_THEME.style);
    await page.reload();
    await expect(offer(page)).toBeVisible();
    expect(await lookKept(page)).toBe(DEFAULT_THEME.style);
  } finally {
    await second.close();
    await context.close();
  }
});

test('the look with a workspace and by keyboard; still open, it does not keep the account from being past the first steps', async ({ browser, server, world }) => {
  const handle = uniqueHandle('pia');
  await createAccount(server, handle, 'Pia Example');
  const runner = world.runner(handle);
  await runner.commit('Initial board', { 'board.json': JSON.stringify({ version: 1, now: [], pinned: [] }), 'theme.json': JSON.stringify(DEFAULT_THEME) });
  await runner.connect();
  await runner.setAgent('claude', { signedIn: true, method: 'subscription' });
  // A context of its own: the world's pages keep the card hidden.
  const context = await browser.newContext({ baseURL: server.url, viewport: { width: 1280, height: 900 } });
  try {
    await signIn(context, server, handle);
    const page = await context.newPage();
    await page.goto('/');
    await step(page).getByRole('button', { name: 'Skip' }).click();
    await expect(step(page).getByRole('heading')).toHaveText('Choose your look');
    expect(await apiCall(page, server, 'POST', '/api/chat/messages', { conversation: 'builder', text: 'Whose turn it is to bring cake' })).toBe(202);
    await expect.poll(() => stored(page, handle)).toBe('done');
    await expect(step(page).getByRole('heading')).toHaveText('Choose your look');

    await looks(page).first().focus();
    for (let card = 0; card < 3; card++) await page.keyboard.press('Tab');
    await expect(step(page).getByRole('radio', { name: /^Tear-off calendar/ })).toBeFocused();
    await page.keyboard.press('Space');
    await expect.poll(() => lookShown(page)).toBe('leaf');
    await expect(step(page).getByRole('radio', { name: /^Tear-off calendar/ })).toBeFocused();
    await step(page).getByRole('button', { name: 'Use this look' }).focus();
    await page.keyboard.press('Enter');
    await expect(card(page).getByTestId('first-steps-brought')).toHaveText('Your board has the look Tear-off calendar now.');
    await expect.poll(() => JSON.parse(runner.head!.files['theme.json']!).style).toBe('leaf');
    await expect(card(page)).toContainText('Everything is set up. Add another tile any time with +.');
  } finally {
    await context.close();
  }
});

test('the second step in German on small phones: the looks three in a row, as large as a finger, and the board below them in view', async ({ browser, hybrid }) => {
  const { mail } = hybrid;
  const context = await newBrowserContext(browser, mail.server, { isMobile: true, hasTouch: true });
  try {
    const handle = uniqueHandle('rob');
    await register(context, mail, handle);
    const page = await context.newPage();
    await page.goto('/');
    expect(await apiCall(page, mail.server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
    await page.reload();
    const german = page.getByTestId('first-steps');
    await german.getByRole('button', { name: G('Show suggestions') }).click();
    await german.locator('.first-step-actions .button-primary').click();
    await expect(german.getByRole('heading', { name: G('Choose your look') })).toBeVisible();
    // As long whatever the tiles are called: the step stands below it.
    await expect(german.getByTestId('first-steps-brought')).toHaveText(G('Added 1 tile. Press it to make your first entry.|Added {n} tiles. Press one to make your first entry.', { n: 3 }));
    const cards = german.getByRole('radio');
    // The one long word of the names stands whole, in the widest letters too.
    const long = german.locator('.style-name', { hasText: G('Tear-off calendar') });
    await page.setViewportSize({ width: 360, height: 844 });
    await cards.nth(5).tap();
    await expect(page.locator('html')).toHaveAttribute('data-style', 'terminal');
    await expect.poll(async () => (await long.boundingBox())!.height).toBeLessThan(20);

    await cards.nth(3).tap();
    await expect(page.locator('html')).toHaveAttribute('data-style', 'leaf');
    // The look's font comes a moment after the look, and `document.fonts` does not know it before; until
    // then the system's stands in, which may be wider than what is measured here.
    await expect.poll(() => page.evaluate(() => [...document.fonts].some((font) => font.family.replaceAll('"', '') === 'Libre Franklin Tilee' && font.status === 'loaded'))).toBe(true);
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${width}`).toBe(true);
      const boxes = await cards.evaluateAll((all) => all.map((one) => one.getBoundingClientRect().toJSON() as DOMRect));
      expect(boxes[1]!.top).toBe(boxes[0]!.top);
      expect(boxes[2]!.top).toBe(boxes[0]!.top);
      expect(boxes[3]!.top).toBeGreaterThan(boxes[0]!.top);
      for (const box of boxes) expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      expect((await long.boundingBox())!.height, `${width}`).toBeLessThan(20);
      // The card's title, its count and "Hide" share one row.
      expect((await german.locator('.first-steps-bar').boundingBox())!.height, `${width}`).toBeLessThan(50);
      // The day, in the look that is tried, shows below the card: a good part of it.
      expect((await page.locator('section.today').boundingBox())!.y, `${width}`).toBeLessThan(844 - 140);
    }
    // In every look it begins on the same screen, also where the bar takes more room, and in letters as
    // wide as a system's font has them.
    for (const font of [null, "'DejaVu Sans', Verdana"]) {
      if (font) await page.addStyleTag({ content: `:root { --board-font: ${font} !important; }` });
      for (const look of await cards.all()) {
        await look.tap();
        await expect(look).toBeChecked();
        for (const width of [390, 360]) {
          await page.setViewportSize({ width, height: 844 });
          const message = `${await page.locator('html').getAttribute('data-style')}, ${width}, ${font ?? 'its own font'}`;
          await expect.poll(async () => (await page.locator('section.today').boundingBox())!.y, { message }).toBeLessThan(844 - 50);
        }
      }
    }
  } finally {
    await context.close();
  }
});

test('the first step in German on a phone: the questions and the suggestions, nothing wider than the screen', async ({ browser, hybrid }) => {
  const { mail } = hybrid;
  const context = await newBrowserContext(browser, mail.server, { isMobile: true, hasTouch: true });
  try {
    const handle = uniqueHandle('mia');
    await register(context, mail, handle);
    const page = await context.newPage();
    await page.goto('/');
    expect(await apiCall(page, mail.server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
    await page.reload();
    const german = page.getByRole('region', { name: G('First steps') });
    const first = german.getByRole('list', { name: G('Steps') }).getByRole('listitem').first();
    await expect(first.getByRole('heading')).toHaveText(G('Choose your first tiles'));
    await expect(first.getByRole('radiogroup', { name: G('Who uses your board?') })).toBeVisible();
    await first.getByText(G('Me and my family')).click();
    await first.getByRole('button', { name: G('Dates and deadlines') }).click();
    await first.getByRole('button', { name: G('Show suggestions') }).click();
    await expect(first.getByText(G('Suggested for you'))).toBeVisible();
    await expect(first.locator('.arrive-row')).not.toHaveCount(0);
    await expect(first.getByRole('button', { name: G('Add 1 tile|Add {n} tiles', { n: 3 }) })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    for (const target of await german.locator('button, a, label').all()) {
      const box = await target.boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true);
    }
  } finally {
    await context.close();
  }
});

test('a board with a workspace and no tile: the first step suggests Weather too, which the workspace takes', async ({ browser, server, world }) => {
  const handle = uniqueHandle('nia');
  await createAccount(server, handle, 'Nia Example');
  const runner = world.runner(handle);
  await runner.commit('Initial board', { 'board.json': JSON.stringify({ version: 1, title: 'Empty board', pinned: [] }) });
  await runner.connect();
  // A context of its own: the world's pages keep the card hidden.
  const context = await browser.newContext({ baseURL: server.url, viewport: { width: 1280, height: 900 } });
  try {
    await signIn(context, server, handle);
    const page = await context.newPage();
    await page.goto('/');
    await expect(step(page).getByRole('heading')).toHaveText('Choose your first tiles');
    await answer(page, 'Just me', 'Everyday and shopping');
    await step(page).getByRole('button', { name: 'Show suggestions' }).click();
    await expect(step(page).getByText('Suggested for you')).toBeVisible();
    expect(await suggestedTitles(page)).toEqual(['Notebook', 'Shopping list', 'To-do', 'Weather']);
    await step(page).getByRole('checkbox').nth(3).check();
    await step(page).getByRole('button', { name: 'Add 4 tiles' }).click();
    await expect(card(page).getByTestId('first-steps-brought')).toHaveText('Added 4 tiles. Press one to make your first entry.');
    expect(runner.received.filter((trigger) => trigger.type === 'library-take').map((take) => take.entry)).toEqual(['st_notebook', 'st_shopping', 'st_todo', 'st_weather']);
    await expect(page.locator('.grid .tile')).toHaveCount(4);
  } finally {
    await context.close();
  }
});

test('a page account acted for never shows the card, nor the menu entry', async ({ browser, hybrid }) => {
  const { mail } = hybrid;
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  try {
    const handle = uniqueHandle('dora');
    await register(context, mail, handle);
    const page = await context.newPage();
    await page.goto('/');
    await expect(card(page)).toBeVisible();
    const club = uniqueHandle('club');
    const headers = { origin: mail.server.url, 'content-type': 'application/json' };
    expect((await page.request.post('/api/page-accounts', { headers, data: { handle: club, name: 'Field Club' } })).status()).toBe(201);
    expect((await page.request.post('/api/session/act-as', { headers, data: { handle: club } })).status()).toBe(200);
    await page.goto('/');
    await expect(page.getByRole('button', { name: /Account: Field Club, a page account/ })).toBeVisible();
    await page.waitForTimeout(300);
    await expect(card(page)).toHaveCount(0);
    await page.getByRole('button', { name: /Account: Field Club, a page account/ }).click();
    await expect(await menuEntry(page, 'Back to your own board')).toBeVisible();
    await expect(await menuEntry(page, 'First steps')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('an account with every step done never sees the card by itself; the menu shows it, saying so', async ({ browser, server, world }) => {
  const handle = uniqueHandle('eve');
  await createAccount(server, handle, 'Eve Example');
  const runner = world.runner(handle);
  await runner.commit('Initial board', boardFiles(1));
  await runner.connect();
  await runner.setAgent('claude', { signedIn: true, method: 'subscription' });
  // A context of its own: the world's pages keep the card hidden.
  const context = await browser.newContext({ baseURL: server.url, viewport: { width: 1280, height: 900 } });
  try {
    await signIn(context, server, handle);
    const page = await context.newPage();
    expect(await apiCall(page, server, 'POST', '/api/chat/messages', { conversation: 'builder', text: 'Whose turn it is to bring cake' })).toBe(202);
    await page.goto('/');
    await expect(page.locator('.board-title')).toHaveText('Snapshot board 1');
    await expect.poll(() => stored(page, handle)).toBe('done');
    await expect(card(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'Account: Eve Example' }).click();
    await chooseInMenu(page, 'First steps');
    await expect(card(page)).toBeVisible();
    await expect(card(page)).toContainText('Everything is set up. Add another tile any time with +.');
    await expect(steps(page)).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('past the first steps, with the AI signed out: no card by itself; the menu shows the offer, whose press starts the sign-in', async ({ browser, server, world }) => {
  const handle = uniqueHandle('fay');
  await createAccount(server, handle, 'Fay Example');
  const runner = world.runner(handle);
  await runner.commit('Initial board', boardFiles(1));
  await runner.connect();
  await runner.setAgent('claude', { signedIn: true, method: 'subscription' });
  // A context of its own: the world's pages keep the card hidden.
  const context = await browser.newContext({ baseURL: server.url, viewport: { width: 1280, height: 900 } });
  try {
    await signIn(context, server, handle);
    const page = await context.newPage();
    expect(await apiCall(page, server, 'POST', '/api/chat/messages', { conversation: 'builder', text: 'Whose turn it is to bring cake' })).toBe(202);
    // The AI's sign-in ends afterwards.
    await runner.setAgent('claude', { signedIn: false, method: null, expiresAt: null });
    await page.goto('/');
    await expect(page.locator('.board-title')).toHaveText('Snapshot board 1');
    await expect.poll(() => stored(page, handle)).toBe('done');
    await expect(card(page)).toHaveCount(0);

    // The steps say what is the case now.
    await page.getByRole('button', { name: 'Account: Fay Example' }).click();
    await chooseInMenu(page, 'First steps');
    await expect(card(page)).toBeVisible();
    await expect(offer(page).getByRole('heading')).toHaveText('Connect your AI');
    // The workspace is there already: the press starts the sign-in.
    await expect(card(page)).not.toContainText('Everything is set up.');
    await offer(page).getByRole('radiogroup').getByText('Claude', { exact: true }).click();
    await offer(page).getByRole('button', { name: 'Connect Claude' }).click();
    await expect(page.getByRole('dialog', { name: 'Connect Claude' })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('the offer while the workspace is made: hidden, the head says so and nothing starts by itself; a window opens over nothing the person is at', async ({ browser, hybrid }) => {
  const { mail, stand } = hybrid;
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  const runners: FakeRunner[] = [];
  const make = async (handle: string): Promise<void> => {
    const job = await stand.waitForJob((j) => j.handle === handle && j.type === 'create');
    await stand.steps(job.id);
    expect((await stand.done(job.id, true)).status).toBe(200);
    const runner = new FakeRunner(mail.server.url, job.token!);
    runners.push(runner);
    await runner.connect();
  };
  try {
    const handle = uniqueHandle('uma');
    await register(context, mail, handle);
    const page = await context.newPage();
    await page.goto('/');
    await step(page).getByRole('button', { name: 'Show suggestions' }).click();
    await step(page).getByRole('button', { name: 'Add 3 tiles' }).click();
    await step(page).getByRole('button', { name: 'Skip' }).click();
    await offer(page).getByRole('radiogroup').getByText('ChatGPT', { exact: true }).click();
    await offer(page).getByRole('button', { name: 'Connect ChatGPT' }).click();
    const making = page.getByRole('button', { name: 'Setting up a place for your AI' });
    await expect(offer(page).getByTestId('workspace-strip')).toBeVisible();
    await expect(making).toHaveCount(0);
    await card(page).getByRole('button', { name: 'Hide' }).click();
    await expect(making).toHaveAttribute('title', /usually takes less than a minute/);

    // Brought back, the choice is to be made again; then the person is at something else when the workspace is there.
    await making.click();
    await offer(page).getByRole('radiogroup').getByText('ChatGPT', { exact: true }).click();
    await offer(page).getByRole('button', { name: 'Connect ChatGPT' }).click();
    await expect(offer(page)).toContainText('Then you sign in to ChatGPT');
    await openSetting(page, 'Language');
    await make(handle);
    await expect(offer(page)).toContainText('Everything is ready for your sign-in.');
    await expect(page.getByRole('dialog', { name: /^Sign in to/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await offer(page).getByRole('button', { name: 'Connect ChatGPT' }).click();
    await expect(page.getByRole('dialog', { name: 'Connect ChatGPT' })).toBeVisible();
  } finally {
    for (const runner of runners) await runner.disconnect();
    await context.close();
  }
});

test('a request that ended without a workspace: the offer says so, and the next press asks again', async ({ browser, hybrid }) => {
  const { mail, stand } = hybrid;
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  try {
    const handle = uniqueHandle('gil');
    await register(context, mail, handle);
    const page = await context.newPage();
    await page.goto('/');
    await page.getByRole('button', { name: 'No AI yet' }).click();
    const go = async () => {
      await offer(page).getByRole('radiogroup').getByText('Claude', { exact: true }).click();
      await offer(page).getByRole('button', { name: 'Connect Claude' }).click();
    };
    await go();
    const job = await stand.waitForJob((j) => j.handle === handle && j.type === 'create');
    await expect(offer(page).getByTestId('workspace-strip')).toBeVisible();
    await stand.step(job.id, 'accepted');
    expect((await stand.done(job.id, false, 'image_missing', 'the image is not on this machine', null)).status).toBe(200);

    await expect(offer(page)).toContainText('Setting it up didn’t work last time. You can try again.');
    await expect(offer(page)).not.toContainText('not on this machine');
    await go();
    await stand.waitForJob((j) => j.handle === handle && j.type === 'create' && j.id !== job.id);
    await expect(offer(page).getByTestId('workspace-strip')).toBeVisible();
  } finally {
    await context.close();
  }
});

test("a workspace on one's own computer: the page warns before the board locks, the card says what it waits for, and the board can be kept here", async ({ browser, hybrid }) => {
  const { mail } = hybrid;
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  let runner: FakeRunner | null = null;
  try {
    const handle = uniqueHandle('hal');
    await register(context, mail, handle);
    const page = await context.newPage();
    await page.goto('/');
    await page.getByRole('button', { name: 'No AI yet' }).click();
    await offer(page).getByRole('button', { name: 'Run it on your own computer' }).click();
    const settings = page.getByRole('dialog');
    await expect(settings.locator('nav.settings-nav').getByRole('link', { name: 'Your AI', exact: true })).toHaveAttribute('aria-current', 'page');
    // What it needs and where the files are, before anything is made; then the warning, with the password.
    await expect(settings.getByRole('link', { name: 'Download the files (ZIP)' })).toHaveAttribute('href', /^https:\/\/github\.com\/.+\.zip$/);
    await settings.getByRole('button', { name: 'Run it on your own computer' }).click();
    await expect(settings.getByTestId('workspace-locks')).toContainText('nothing on your board can change until your computer has connected');
    await settings.getByLabel('Current password').fill(PASSWORD);
    await settings.getByRole('button', { name: 'Run it on your own computer' }).click();

    // The three steps, each with what it needs.
    const made = settings.getByTestId('workspace-token');
    await expect(made.getByRole('listitem').getByRole('heading')).toHaveText(['Get the files', 'Save the key', 'Start it']);
    const token = await made.getByLabel('The key for your computer').inputValue();
    expect(token).toMatch(/^bw_/);
    await expect(made.getByLabel('Save command')).toHaveValue('umask 077; cat > workspace-token');
    await expect(made.getByLabel('Start command')).toHaveValue(/^BOARD_HUB_URL=.+ docker compose -f compose\.workspace\.yaml up -d --build$/);
    await expect(made.getByRole('link', { name: 'Every step in detail' })).toHaveAttribute('href', /docker\/README\.md#a-workspace-on-your-own-computer$/);
    await made.getByRole('button', { name: 'I have kept it' }).click();
    await settings.getByRole('button', { name: 'Close', exact: true }).click();

    // The board waits: the card says so before anything else, and offers no tile that could not be added.
    await expect(offer(page).getByRole('heading')).toHaveText('Your board waits for your computer');
    await expect(offer(page)).toContainText('Nothing on your board can change until your own computer has connected.');
    await expect(steps(page)).toHaveCount(0);
    await expect(offer(page).getByRole('button', { name: 'Open the settings' })).toBeVisible();
    // Elsewhere, a take says the same, not that a workspace is to be started that never was.
    await page.goto('/gallery');
    const todo = page.locator('article.gallery-card[data-entry="st_todo"]');
    await todo.getByRole('button', { name: 'Add to my board' }).click();
    await expect(todo).toContainText('Nothing on your board can change until your own computer connects. Start it there, or keep your board here in Settings, Your AI, Where your AI runs.');
    await page.goto('/');

    // Kept here: the settings ask for the password at once, and the board is the person's again.
    await offer(page).getByRole('button', { name: 'Keep my board here' }).click();
    await settings.getByLabel('Current password').fill(PASSWORD);
    await settings.getByRole('button', { name: 'Disconnect your computer' }).click();
    await expect(settings.getByText('Your board and its ready-made tiles work without an AI. To use one, choose where it runs.')).toBeVisible();
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(card(page).getByText('Step 1 of 2')).toBeVisible();
    await step(page).getByRole('button', { name: 'Show suggestions' }).click();
    await step(page).getByRole('button', { name: 'Add 3 tiles' }).click();
    await expect(page.locator('.grid .tile')).toHaveCount(3);

    // The other way out: a computer that connects.
    const url = mail.server.url;
    const again = await context.request.post(`${url}/api/me/workspace/token`, { data: { password: PASSWORD }, headers: { origin: url } });
    expect(again.status()).toBe(201);
    await page.reload();
    await expect(offer(page).getByRole('heading')).toHaveText('Your board waits for your computer');
    runner = new FakeRunner(url, ((await again.json()) as { token: string }).token);
    await runner.connect();
    await expect(offer(page).getByRole('heading', { name: 'Your board waits for your computer' })).toHaveCount(0);
  } finally {
    await runner?.disconnect();
    await context.close();
  }
});

test("a server without a place left: ready-made tiles work without one, and one's own computer is the small way", async ({ browser }) => {
  await ownHub(
    (socket) => ({ WORKSPACE_MODE: 'hybrid', PROVISIONER_SOCKET: socket, MAX_WORKSPACES: '0' }),
    async (mail) => {
      const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
      try {
        await register(context, mail, uniqueHandle('ida'));
        const page = await context.newPage();
        await page.goto('/');
        await page.getByRole('button', { name: 'No AI yet' }).click();
        await expect(offer(page)).toContainText('Example has no room for your own AI right now. You can still use ready-made tiles.');
        await expect(offer(page).getByRole('radiogroup')).toHaveCount(0);
        await expect(offer(page).getByRole('link', { name: 'Open the gallery' })).toHaveAttribute('href', '/gallery');
        await offer(page).getByRole('button', { name: 'Run it on your own computer' }).click();
        await expect(page.getByRole('dialog').locator('nav.settings-nav').getByRole('link', { name: 'Your AI', exact: true })).toHaveAttribute('aria-current', 'page');
        await expect(page.getByRole('dialog')).toContainText('Every place is taken right now.');
      } finally {
        await context.close();
      }
    },
  );
});

test('a server with an AI of its own: one press asks for its place, and the others are a quiet link', async ({ browser }, testInfo) => {
  let socket = '';
  await ownHub(
    (place) => {
      socket = place;
      return { WORKSPACE_MODE: 'hybrid', PROVISIONER_SOCKET: place, MAX_WORKSPACES: '8', MODEL_URL: 'http://127.0.0.1:9', MODEL_NAME: 'org/glimmer:30b' };
    },
    async (mail) => {
      const stand = new StandInProvisioner(socket, mail.server.admin('provisioner-token'));
      expect(await stand.connect()).toBe(200);
      const context = await newBrowserContext(browser, mail.server, { viewport: { width: 390, height: 844 } });
      try {
        await register(context, mail, uniqueHandle('uma'));
        const page = await context.newPage();
        await page.goto('/');
        await page.getByRole('button', { name: 'No AI yet' }).click();
        await expect(offer(page)).toContainText('Server AI is Glimmer 30B here. You don’t need a subscription or a sign-in.');
        await expect(offer(page)).toContainText('Glimmer 30B runs on the server owner’s computer. They could read this chat.');
        await expect(offer(page).getByRole('radio')).toHaveCount(0);
        await fitsWidth(page);
        await page.screenshot({ path: testInfo.outputPath('offer-server-ai.png'), fullPage: true });
        await offer(page).getByRole('button', { name: 'Choose another' }).click();
        await expect(offer(page).getByRole('radio')).toHaveCount(7);
        await expect(offer(page).getByRole('radio', { name: /^Server AI/ })).toBeChecked();
        await offer(page).getByRole('button', { name: 'Use Server AI' }).click();
        await expect(offer(page)).toContainText('Server AI needs no sign-in: you can write to it as soon as its place is ready.');
      } finally {
        await context.close();
        await stand.disconnect();
      }
    },
  );
});

test("a server that takes only people's own computers: the offer says what that needs, and leads to the steps", async ({ browser }) => {
  await ownHub(
    () => ({ WORKSPACE_MODE: 'byo' }),
    async (mail) => {
      const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
      try {
        const handle = uniqueHandle('jo');
        await register(context, mail, handle);
        const page = await context.newPage();
        await page.goto('/');
        await step(page).getByRole('button', { name: 'Skip' }).click();
        await step(page).getByRole('button', { name: 'Skip' }).click();
        await expect(offer(page)).toContainText('With Example, your AI runs on your own computer, and it needs Docker there. You can use ready-made tiles without it.');
        await offer(page).getByRole('button', { name: 'Show me the steps' }).click();
        const settings = page.getByRole('dialog');
        await expect(settings.locator('nav.settings-nav').getByRole('link', { name: 'Your AI', exact: true })).toHaveAttribute('aria-current', 'page');
        await settings.getByRole('button', { name: 'Close', exact: true }).click();
        // After the steps, "Not now" puts the card away, as Hide does.
        await offer(page).getByRole('button', { name: 'Not now' }).click();
        await expect(card(page)).toHaveCount(0);
        expect(await stored(page, handle)).toBe('hidden');
      } finally {
        await context.close();
      }
    },
  );
});

test('an invited person without an AI: tiles chosen while the workspace is still being made come by themselves; the chat stays closed', async ({ browser }) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-first-steps-'));
  const socket = path.join(folder, 'hub.sock');
  const { hub, stop } = await startServerHub({ APP_NAME: 'Example', MAX_WORKSPACES: '8', PROVISIONER_SOCKET: socket });
  const stand = new StandInProvisioner(socket, hub.admin('provisioner-token'));
  expect(await stand.connect()).toBe(200);
  const runners: FakeRunner[] = [];
  const invited = async (width: number, handle: string): Promise<{ context: BrowserContext; page: Page }> => {
    const context = await newBrowserContext(browser, hub, { viewport: { width, height: 900 } });
    await createAccount(hub, handle, 'Lea Example', { firstVisit: true });
    await signIn(context, hub, handle);
    const page = await context.newPage();
    await page.goto('/');
    await page.getByRole('button', { name: "I don't have any of these" }).click();
    await page.getByRole('button', { name: 'Go to my board' }).click();
    return { context, page };
  };
  try {
    for (const width of [1280, 390]) {
      const handle = uniqueHandle('lea');
      const { context, page } = await invited(width, handle);
      await expect(step(page).getByRole('heading')).toHaveText('Choose your first tiles');
      await expect(page.getByRole('complementary', { name: 'Chat' })).toHaveCount(0);
      await step(page).getByRole('button', { name: 'Show suggestions' }).click();
      await step(page).getByRole('button', { name: /^Add 3 tiles/ }).click();
      await expect(step(page)).toContainText('Your board is still being set up. Your tiles appear on it as soon as it is ready.');
      await expect(card(page).locator('.form-error')).toHaveCount(0);
      const job = await stand.waitForJob((j) => j.handle === handle && j.type === 'create');
      await stand.steps(job.id);
      expect((await stand.done(job.id, true)).status).toBe(200);
      const runner = new FakeRunner(hub.url, job.token!);
      runners.push(runner);
      await runner.commit('Initial board', { 'board.json': JSON.stringify({ version: 1, title: 'My board', pinned: [] }), 'theme.json': JSON.stringify(DEFAULT_THEME) });
      await runner.connect();
      await expect(page.locator('.grid .tile')).toHaveCount(3);
      await expect(card(page).getByTestId('first-steps-brought')).toHaveText('Added 3 tiles. Press one to make your first entry.');
      await expect(card(page).getByText('Step 2 of 2')).toBeVisible();
      await context.close();
    }

    // One whose workspace cannot be made: who sees to it, and no tile to choose.
    const handle = uniqueHandle('lea');
    const { context, page } = await invited(1280, handle);
    const job = await stand.waitForJob((j) => j.handle === handle && j.type === 'create');
    await stand.step(job.id, 'accepted');
    expect((await stand.done(job.id, false, 'image_missing', 'the image is not on this machine', null)).status).toBe(200);
    await expect(offer(page).getByRole('heading')).toHaveText("Your board isn't ready yet");
    await expect(offer(page)).toContainText("The person who runs Example has been told and will fix it. You don't need to do anything.");
    await expect(steps(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Suggest tiles' })).toHaveCount(0);
    await expect(page.getByTestId('workspace-wait')).toHaveCount(0);
    // The card put away, the board says it.
    await card(page).getByRole('button', { name: 'Hide' }).click();
    await expect(page.getByTestId('workspace-wait')).toContainText("Your board couldn't be set up. The person who runs Example has been told and will fix it.");
    await context.close();
  } finally {
    for (const runner of runners) await runner.disconnect();
    await stand.disconnect();
    await stop();
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
