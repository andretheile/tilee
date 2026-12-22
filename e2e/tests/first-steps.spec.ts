// The First steps card on a person's own board: what a person who registered on a server that makes
// workspaces on request and takes them on people's own computers (WORKSPACE_MODE=hybrid) sees on an
// empty board, how the card follows the workspace from the request to ready, the AI and the first
// message, what the chat and the agents panel say before there is a workspace, Hide and the account
// menu's entry, German, a phone, an account with everything done, one past the first steps whose AI
// is signed out, and a page account acted for. The workspace's step also on a server without a place
// left, after a request that ended without a workspace, with a token of one's own before and after its
// workspace connects, and on a server that takes only people's own computers. The first step's two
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
import { DEFAULT_THEME } from '../../hub/src/shared/theme.ts';
import { StandInProvisioner } from '../../hub/test/stand-in-provisioner.ts';
import { firstLookKey, firstStepsKey, firstTilesKey } from '../../shell/src/first-steps.ts';
import { FakeRunner } from '../support/fake-runner.ts';
import { codeOf, newBrowserContext, nthMail, startMailHub, type MailHub } from '../support/mail.ts';
import { apiCall, boardFiles, createAccount, expect, PASSWORD, signIn, test as base, uniqueHandle } from '../support/server.ts';
import { chooseInMenu, menuEntry, openSetting } from '../support/menu.ts';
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
const stored = (page: Page, handle: string) => page.evaluate((key) => window.localStorage.getItem(key), firstStepsKey(handle));

test('a registered person: the card on the empty board, a workspace asked for and made, the AI, and the first message', async ({ browser, hybrid }) => {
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
    await expect(card(page).getByText('Step 1 of 5')).toBeVisible();
    await expect(steps(page)).toHaveCount(1);
    await expect(step(page).getByRole('heading')).toHaveText('Choose your first tiles');
    await expect(step(page)).toHaveAttribute('data-next', '');
    await expect(step(page).getByText('Next step')).toBeHidden();
    await expect(step(page).getByRole('radiogroup', { name: 'Who uses your board?' })).toBeVisible();
    await expect(step(page).getByRole('button', { name: 'Show suggestions' })).toBeVisible();
    await expect(card(page).getByRole('link', { name: 'How it works' })).toHaveAttribute('href', '/help');
    await expect(card(page)).not.toContainText('Get your workspace');

    // Nothing says that a workspace is offline: there is none.
    await expect(page.getByTestId('notices-button')).not.toHaveAttribute('data-dot', 'problem');
    await expect(page.getByRole('button', { name: 'No workspace yet' })).toBeVisible();

    // The chat says what is true, and leads to the workspace's step.
    await page.getByRole('button', { name: 'Chat', exact: true }).click();
    const chat = page.getByRole('complementary', { name: 'Chat' });
    await expect(chat.getByTestId('chat-no-workspace')).toHaveText(/You don't have a workspace yet\. The chat starts once you have one and your AI is connected\./);
    await expect(chat).not.toContainText('offline');
    await expect(chat).not.toContainText('Ask the builder');
    await expect(chat.getByText('What the assistant does')).toBeVisible();
    await chat.getByRole('tab', { name: 'Builder' }).click();
    await expect(chat.getByText('What the builder does')).toBeVisible();
    const input = chat.getByRole('textbox', { name: 'Message to the builder' });
    await expect(input).toBeDisabled();
    await expect(input).toHaveAttribute('placeholder', 'No workspace yet');
    await chat.getByRole('button', { name: 'First steps' }).click();
    await expect(chat).toHaveCount(0);
    await expect(card(page).getByRole('heading', { name: 'Get your workspace' })).toBeFocused();
    await expect(card(page).getByText('Step 3 of 5')).toBeVisible();
    const workspace = step(page);
    await expect(workspace).toHaveAttribute('data-state', 'open');
    await expect(workspace).toContainText('Example makes one for you on its server.');
    await expect(workspace.getByRole('button', { name: 'Or use your own computer' })).toBeVisible();

    // So does the agents panel.
    await openSetting(page, 'Your AI');
    const agents = page.getByRole('dialog', { name: 'Your AI' });
    await expect(agents.getByTestId('agents-no-workspace')).toContainText("You don't have a workspace yet. Your AI signs in there, so a workspace comes first.");
    await expect(agents).not.toContainText('offline');
    await expect(agents).not.toContainText('has not reported its agents');
    await agents.getByRole('button', { name: 'Done' }).click();

    // The first step, the other way: a ready-made tile from the gallery, which a board on the hub takes by itself.
    await page.goto('/gallery');
    const countdown = page.locator('article.gallery-card[data-entry="st_countdown"]');
    await countdown.getByRole('button', { name: 'Add to my board' }).click();
    await expect(countdown.locator('.gallery-added')).toBeVisible();
    await page.goto('/');
    await expect(card(page).getByText('Step 2 of 5')).toBeVisible();
    await expect(step(page).getByRole('heading')).toHaveText('Choose your look');
    await step(page).getByRole('button', { name: 'Skip' }).click();
    await expect(card(page).getByText('Step 3 of 5')).toBeVisible();
    await expect(workspace.getByRole('heading')).toHaveText('Get your workspace');
    await expect(workspace).toHaveAttribute('data-next', '');

    // Asked for: being made, with the words of /welcome, said by the card alone; the tile stays on the
    // board, and nothing is offline meanwhile.
    await workspace.getByRole('button', { name: 'Get a workspace on this server' }).click();
    const job = await stand.waitForJob((j) => j.handle === handle && j.type === 'create');
    await expect(workspace).toHaveAttribute('data-state', 'going');
    await expect(workspace).toContainText('In progress');
    await expect(workspace.getByTestId('workspace-strip')).toContainText('Setting up your workspace');
    const making = page.getByRole('button', { name: 'Setting up your workspace' });
    await expect(making).toHaveCount(0);
    await expect(page.getByTestId('workspace-wait')).toHaveCount(0);
    await expect(page.locator('.grid .tile')).toHaveCount(1);
    await expect(page.getByTestId('notices-button')).not.toHaveAttribute('data-dot', 'problem');
    // With the card hidden, the head says so; pressed, it leads to the workspace's step.
    await card(page).getByRole('button', { name: 'Hide' }).click();
    await expect(making).toBeVisible();
    await expect(making).toHaveAttribute('title', /usually takes less than a minute/);
    await making.click();
    await expect(card(page).getByRole('heading', { name: 'Get your workspace' })).toBeFocused();
    await expect(making).toHaveCount(0);
    await stand.steps(job.id);
    expect((await stand.done(job.id, true)).status).toBe(200);
    const runner = new FakeRunner(mail.server.url, job.token!);
    runners.push(runner);
    await runner.connect();

    // Ready: the head has nothing to say; the AI is the next step now.
    await expect(card(page).getByText('Step 4 of 5')).toBeVisible();
    await expect(page.locator('.topbar .ws-offline')).toHaveCount(0);
    const ai = step(page);
    await expect(ai.getByRole('heading')).toHaveText('Connect your AI');
    await expect(ai).toHaveAttribute('data-state', 'open');
    await expect(ai).toHaveAttribute('data-next', '');
    await expect(ai).toContainText('Example works with an AI subscription you already have.');
    await ai.getByRole('button', { name: 'Choose your AI' }).click();
    await expect(page.getByRole('dialog', { name: 'Your AI' }).getByTestId('agents-no-workspace')).toHaveCount(0);
    await page.getByRole('dialog', { name: 'Your AI' }).getByRole('button', { name: 'Done' }).click();

    // The workspace reports an agent signed in: the AI's step is done, and the builder's is next.
    await runner.setAgent('claude', { signedIn: true, method: 'subscription' });
    await expect(card(page).getByText('Step 5 of 5')).toBeVisible();
    const ask = step(page);
    await expect(ask.getByRole('heading')).toHaveText('Ask for your first tile');
    await expect(ask).toHaveAttribute('data-next', '');
    // An example fills the builder's input; nothing is sent.
    await ask.getByRole('group', { name: 'Examples' }).getByRole('button', { name: 'Make the colours warmer' }).click();
    const builderInput = page.getByRole('complementary', { name: 'Chat' }).getByRole('textbox', { name: 'Message to the builder' });
    await expect(builderInput).toHaveValue('Make the colours warmer');
    await page.waitForTimeout(300);
    expect(runner.received.filter((trigger) => trigger.type === 'agent-run')).toEqual([]);
    await expect(ask).toHaveAttribute('data-state', 'open');

    // Sent: every step is done, and the browser keeps that for the next load.
    await page.getByRole('complementary', { name: 'Chat' }).getByRole('button', { name: 'Send' }).click();
    await expect(card(page)).toContainText('Everything is set up. Add another tile any time with +.');
    await expect(steps(page)).toHaveCount(0);
    await expect(card(page).getByText(/Step \d of 5/)).toHaveCount(0);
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
    await expect(empty).toContainText('For tiles of your own you need a workspace: First steps shows how to get one.');
    await page.reload();
    await expect(empty).toContainText('or take one from the gallery.');
    await page.waitForTimeout(300);
    await expect(card(page)).toHaveCount(0);
    expect(await stored(page, handle)).toBe('hidden');
    // What the browser keeps names nobody.
    expect(await page.evaluate(() => JSON.stringify(Object.entries(window.localStorage)))).not.toContain(handle);

    // The empty board's sentence leads to the workspace's step.
    await empty.getByRole('button', { name: 'First steps' }).click();
    await expect(card(page)).toBeVisible();
    await expect(card(page).getByRole('heading', { name: 'Get your workspace' })).toBeFocused();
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
    await expect(german.getByText(G('Step {n} of {total}', { n: 1, total: 5 }))).toBeVisible();
    await expect(german.getByRole('heading', { name: G('Choose your first tiles') })).toBeVisible();
    await expect(german.getByRole('button', { name: G('Show suggestions') })).toBeVisible();
    await expect(german.getByRole('link', { name: G('How it works') })).toBeVisible();
    await expect(page.getByRole('button', { name: G('No workspace yet') })).toBeVisible();
    await german.getByRole('button', { name: G('Hide') }).click();
    await expect(page.locator('.empty')).toContainText(G('Nothing here yet.'));
    await expect(page.locator('.empty').getByRole('button', { name: G('First steps') })).toBeVisible();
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
    expect(await suggestedTitles(page)).toEqual(['Chores', 'Shared to-dos', 'Shopping list', 'To-do']);
    const boxes = step(page).getByRole('checkbox');
    await expect(boxes.nth(0)).toBeChecked();
    await expect(boxes.nth(2)).toBeChecked();
    await expect(boxes.nth(3)).not.toBeChecked();
    await expect(step(page)).toContainText('Each starts empty, ready for your own entries.');
    // Unticking says so on the button; ticking again too.
    await boxes.nth(1).uncheck();
    await expect(step(page).getByRole('button', { name: 'Add 2 tiles to my board' })).toBeVisible();
    await boxes.nth(1).check();

    // Changing the answers keeps them.
    await step(page).getByRole('button', { name: 'Change answers' }).click();
    await expect(step(page).getByRole('radio', { name: 'A flatshare' })).toBeChecked();
    await step(page).getByRole('button', { name: 'Show suggestions' }).click();

    await step(page).getByRole('button', { name: 'Add 3 tiles to my board' }).click();
    const added = card(page).getByTestId('first-steps-brought');
    await expect(added).toHaveText('Added: Chores, Shared to-dos and Shopping list. Press a tile to make your first entry.');
    await expect(page.locator('.grid .tile')).toHaveCount(3);
    await expect(card(page).getByText('Step 2 of 5')).toBeVisible();
    await expect(step(page).getByRole('heading')).toHaveText('Choose your look');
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
    await expect.poll(names).toEqual(['Chores', 'Shared to-dos', 'Shopping list', 'To-do']);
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

    await step(page).getByRole('button', { name: 'Add 3 tiles to my board' }).click();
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
    await expect(card(page).getByText('Step 2 of 5')).toBeVisible();
    await expect(step(page).getByRole('heading')).toHaveText('Choose your look');
    expect(await page.evaluate((key) => window.localStorage.getItem(key), firstTilesKey(handle))).toBe('skipped');
    // Below the card, the empty board's way back, without its sentence about the workspace: the card says that.
    const empty = page.locator('.empty');
    await expect(empty.getByRole('button', { name: 'Suggest tiles' })).toBeVisible();
    await expect(empty).toContainText('or take one from the gallery.');
    await expect(empty).not.toContainText('For tiles of your own');
    await page.reload();
    await expect(card(page).getByText('Step 2 of 5')).toBeVisible();

    // Suggest tiles: the questions again, the heading focused; the empty board's text goes meanwhile.
    await empty.getByRole('button', { name: 'Suggest tiles' }).click();
    await expect(card(page).getByRole('heading', { name: 'First steps', exact: true })).toBeFocused();
    await expect(step(page).getByRole('heading')).toHaveText('Choose your first tiles');
    await expect(empty).toHaveCount(0);
    await answer(page, 'Just me', 'Money');
    await step(page).getByRole('button', { name: 'Show suggestions' }).click();
    await expect(step(page).getByText('Suggested for you')).toBeVisible();
    expect(await suggestedTitles(page)).toEqual(['Budget', 'Contracts', 'Meter readings', 'Warranties']);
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
    await expect(looks(page).first()).toHaveAccessibleName(/^Calm: /);
    await expect(looks(page).first()).toBeChecked();
    await expect(step(page).getByRole('radio', { name: /^Paper/ })).toHaveCount(0);
    await expect(step(page)).toContainText('You can change this any time in Settings, Look, and adjust each look there.');

    // Tried: the page has it at once, the server nothing of it. One right after the other, also back to the first.
    await step(page).getByRole('radio', { name: /^Terminal/ }).click();
    await expect.poll(() => lookShown(page)).toBe('terminal');
    await expect(step(page).getByRole('radio', { name: /^Terminal/ })).toBeChecked();
    await step(page).getByRole('radio', { name: /^Glazed tiles/ }).click();
    await step(page).getByRole('radio', { name: /^Calm/ }).click();
    await expect(looks(page).first()).toBeChecked();
    await expect.poll(() => lookShown(page)).toBe('day');
    await step(page).getByRole('radio', { name: /^Glazed tiles/ }).click();
    await expect.poll(() => lookShown(page)).toBe('glaze');
    expect(await lookKept(page)).toBe('day');

    // Hidden, and loaded anew: the board as it was, and the question still there.
    await card(page).getByRole('button', { name: 'Hide' }).click();
    await expect.poll(() => lookShown(page)).toBe('day');
    await chooseInMenu(page, 'First steps');
    await expect(step(page).getByRole('heading')).toHaveText('Choose your look');
    await step(page).getByRole('radio', { name: /^Terminal/ }).click();
    await expect.poll(() => lookShown(page)).toBe('terminal');
    await page.reload();
    await expect(step(page).getByRole('heading')).toHaveText('Choose your look');
    expect(await lookShown(page)).toBe('day');

    // Taken: kept, said, and the card goes on.
    await step(page).getByRole('radio', { name: /^Terminal/ }).click();
    await step(page).getByRole('button', { name: 'Use this look' }).click();
    await expect(card(page).getByTestId('first-steps-brought')).toHaveText('Your board has the look Terminal now.');
    await expect(card(page).getByRole('heading', { name: 'First steps', exact: true })).toBeFocused();
    await expect(card(page).getByText('Step 3 of 5')).toBeVisible();
    await expect.poll(() => lookKept(page)).toBe('terminal');
    await page.reload();
    await expect(step(page).getByRole('heading')).toHaveText('Get your workspace');
    expect(await lookShown(page)).toBe('terminal');
    expect(await page.evaluate((key) => window.localStorage.getItem(key), firstLookKey(handle))).toBe('answered');

    // Another browser, where the empty board begins with its tiles again: a chosen look is not asked about.
    await signIn(second, mail.server, handle);
    const other = await second.newPage();
    await other.goto('/');
    await step(other).getByRole('button', { name: 'Skip' }).click();
    await expect(step(other).getByRole('heading')).toHaveText('Get your workspace');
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
    await step(page).getByRole('button', { name: 'Add 3 tiles to my board' }).click();
    await expect(step(page).getByRole('heading')).toHaveText('Choose your look');

    // A browser that has not seen the board begin does not ask.
    await signIn(second, mail.server, handle);
    const other = await second.newPage();
    await other.goto('/');
    await expect(step(other).getByRole('heading')).toHaveText('Get your workspace');

    await step(page).getByRole('radio', { name: /^Tear-off calendar/ }).click();
    await expect.poll(() => lookShown(page)).toBe('leaf');
    await step(page).getByRole('button', { name: 'Skip' }).click();
    await expect(step(page).getByRole('heading')).toHaveText('Get your workspace');
    await expect.poll(() => lookShown(page)).toBe('day');
    await page.reload();
    await expect(step(page).getByRole('heading')).toHaveText('Get your workspace');
    expect(await lookKept(page)).toBe('day');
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
    expect(await apiCall(page, server, 'POST', '/api/chat/messages', { conversation: 'builder', text: 'A list of things to do this week' })).toBe(202);
    await expect.poll(() => stored(page, handle)).toBe('done');
    await expect(step(page).getByRole('heading')).toHaveText('Choose your look');

    await looks(page).first().focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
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
    const cards = german.getByRole('radio');
    // The one long word of the names stands whole, in the widest letters too.
    const long = german.locator('.style-name', { hasText: G('Tear-off calendar') });
    await page.setViewportSize({ width: 360, height: 844 });
    await cards.nth(4).tap();
    await expect(page.locator('html')).toHaveAttribute('data-style', 'terminal');
    await expect.poll(async () => (await long.boundingBox())!.height).toBeLessThan(20);

    await cards.nth(2).tap();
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
    await expect(first.getByRole('button', { name: G('Add 1 tile to my board|Add {n} tiles to my board', { n: 3 }) })).toBeVisible();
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
    expect(await suggestedTitles(page)).toEqual(['Shopping list', 'To-do', 'Weather']);
    await step(page).getByRole('button', { name: 'Add 3 tiles to my board' }).click();
    await expect(card(page).getByTestId('first-steps-brought')).toHaveText('Added: Shopping list, To-do and Weather. Press a tile to make your first entry.');
    expect(runner.received.filter((trigger) => trigger.type === 'library-take').map((take) => take.entry)).toEqual(['st_shopping', 'st_todo', 'st_weather']);
    await expect(page.locator('.grid .tile')).toHaveCount(3);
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
    expect(await apiCall(page, server, 'POST', '/api/chat/messages', { conversation: 'builder', text: 'A list of things to do this week' })).toBe(202);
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

test('past the first steps, with the AI signed out: no card by itself; the menu shows the AI step open with its button', async ({ browser, server, world }) => {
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
    expect(await apiCall(page, server, 'POST', '/api/chat/messages', { conversation: 'builder', text: 'A list of things to do this week' })).toBe(202);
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
    await expect(card(page).getByText('Step 4 of 5')).toBeVisible();
    const ai = step(page);
    await expect(ai.getByRole('heading')).toHaveText('Connect your AI');
    await expect(ai).toHaveAttribute('data-state', 'open');
    await expect(ai).toHaveAttribute('data-next', '');
    await expect(ai.getByRole('button', { name: 'Choose your AI' })).toBeVisible();
    await expect(card(page)).not.toContainText('Everything is set up.');
  } finally {
    await context.close();
  }
});

test('the workspace step after a request that ended without a workspace: it says so, and asks again', async ({ browser, hybrid }) => {
  const { mail, stand } = hybrid;
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  try {
    const handle = uniqueHandle('gil');
    await register(context, mail, handle);
    const page = await context.newPage();
    await page.goto('/');
    // The head's "No workspace yet" leads to the workspace's step.
    await page.getByRole('button', { name: 'No workspace yet' }).click();
    const workspace = step(page);
    await workspace.getByRole('button', { name: 'Get a workspace on this server' }).click();
    const job = await stand.waitForJob((j) => j.handle === handle && j.type === 'create');
    await expect(workspace).toHaveAttribute('data-state', 'going');
    await stand.step(job.id, 'accepted');
    expect((await stand.done(job.id, false, 'image_missing', 'the image is not on this machine', null)).status).toBe(200);

    await expect(workspace).toContainText("The workspace you asked for couldn't be made.");
    await expect(workspace).toContainText('You can ask for one again.');
    await expect(workspace).toHaveAttribute('data-state', 'open');
    await expect(workspace).not.toContainText('not on this machine');
    await workspace.getByRole('button', { name: 'Get a workspace on this server' }).click();
    await stand.waitForJob((j) => j.handle === handle && j.type === 'create' && j.id !== job.id);
    await expect(workspace).toHaveAttribute('data-state', 'going');
  } finally {
    await context.close();
  }
});

test('the workspace step with a token of one\'s own: it waits for the workspace, then is ready on the person\'s own computer', async ({ browser, hybrid }) => {
  const { mail } = hybrid;
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  let runner: FakeRunner | null = null;
  try {
    const handle = uniqueHandle('hal');
    await register(context, mail, handle);
    const url = mail.server.url;
    const made = await context.request.post(`${url}/api/me/workspace/token`, { data: { password: PASSWORD }, headers: { origin: url } });
    expect(made.status()).toBe(201);
    const token = ((await made.json()) as { token: string }).token;
    const page = await context.newPage();
    await page.goto('/');
    // On its way: the card shows it before the tile's step.
    const workspace = step(page);
    await expect(workspace.getByRole('heading')).toHaveText('Get your workspace');
    await expect(workspace).toHaveAttribute('data-state', 'going');
    await expect(workspace).toContainText('In progress');
    await expect(workspace).toContainText('Your board waits for the workspace on your own computer to connect.');
    await expect(workspace.getByRole('button', { name: 'Open the workspace settings' })).toBeVisible();

    // Connected: the tile's step is next.
    runner = new FakeRunner(url, token);
    await runner.connect();
    await expect(step(page).getByRole('heading')).toHaveText('Choose your first tiles');
    await expect(card(page).getByText('Step 1 of 5')).toBeVisible();

  } finally {
    await runner?.disconnect();
    await context.close();
  }
});

test('the workspace step on a server without a place left: it says so, and leads to one\'s own computer', async ({ browser }) => {
  await ownHub(
    (socket) => ({ WORKSPACE_MODE: 'hybrid', PROVISIONER_SOCKET: socket, MAX_WORKSPACES: '0' }),
    async (mail) => {
      const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
      try {
        await register(context, mail, uniqueHandle('ida'));
        const page = await context.newPage();
        await page.goto('/');
        await page.getByRole('button', { name: 'No workspace yet' }).click();
        const workspace = step(page);
        await expect(workspace).toContainText('Example has no place left for a new workspace right now. You can run one on your own computer instead.');
        await expect(workspace.getByRole('button', { name: 'Get a workspace on this server' })).toHaveCount(0);
        await workspace.getByRole('button', { name: 'Use your own computer' }).click();
        await expect(page.getByRole('dialog').locator('nav.settings-nav').getByRole('link', { name: 'Workspace', exact: true })).toHaveAttribute('aria-current', 'page');
      } finally {
        await context.close();
      }
    },
  );
});

test('the workspace step on a server that takes only people\'s own computers: the way is the workspace settings', async ({ browser }) => {
  await ownHub(
    () => ({ WORKSPACE_MODE: 'byo' }),
    async (mail) => {
      const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
      try {
        await register(context, mail, uniqueHandle('jo'));
        const page = await context.newPage();
        await page.goto('/');
        await page.getByRole('button', { name: 'No workspace yet' }).click();
        const workspace = step(page);
        await expect(workspace).toContainText('On Example, it runs on your own computer, which needs Docker there. Settings, Workspace shows each step.');
        await expect(workspace.getByRole('button', { name: 'Get a workspace on this server' })).toHaveCount(0);
        await workspace.getByRole('button', { name: 'Open the workspace settings' }).click();
        await expect(page.getByRole('dialog').locator('nav.settings-nav').getByRole('link', { name: 'Workspace', exact: true })).toHaveAttribute('aria-current', 'page');
      } finally {
        await context.close();
      }
    },
  );
});
