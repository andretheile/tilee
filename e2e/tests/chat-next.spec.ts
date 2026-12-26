// The next steps an agent suggests (bin/board suggest), as buttons under its answer, with the suite's
// stand-in agent, in the builder's chat and in the assistant's: two suggestions are two buttons; a
// press sends exactly that text as the person's message, and the buttons go; a typed message makes
// them go too; an older answer shows none; a reload keeps them under the newest answer. And the hint
// of a tile in the gallery that changed stands first in the same row. A routine's report has them too:
// a press answers it, the chat is told what was asked, and the routine's next run what was answered.
// With SHOTS_DIR set, pictures.

import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { AgentState, FakeRunner, Trigger } from '../support/fake-runner.ts';
import { chooseChat } from '../support/chat.ts';
import { expect, test } from '../support/server.ts';
import { api } from '../support/page.ts';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };
const SHOTS = process.env.SHOTS_DIR;

async function shot(page: Page, name: string, target?: Locator) {
  if (!SHOTS) return;
  await (target ?? page).screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}

const YES = 'Yes, add the chart';
const NO = 'No, keep it as it is';

/** The stand-in agent: a message about a tally gets a question and two suggestions; one about Echo changes it in the gallery; any other is answered. */
async function answer(run: Trigger & { run: string }, r: FakeRunner): Promise<void> {
  const prompt = run.prompt ?? '';
  const asks = prompt.includes('tally') || prompt.includes('Echo');
  if (asks) expect((await r.asAgent(run, 'POST', `/api/workspace/runs/${run.run}/next`, { texts: [YES, NO] })).body).toEqual({ shown: true });
  const said = prompt.includes(YES) ? `Done: ${YES}.` : prompt.includes('Echo') ? 'Echo shows the time now. Shall I add a chart too?' : asks ? 'Shall I add a chart?' : 'Done.';
  await r.runEvents(run.run, [{ type: 'end', ok: true, text: said, error: null, commit: null, ...(prompt.includes('Echo') ? { widgets: ['echo'] } : {}) }]);
}

test('next steps as buttons under the newest answer: a press sends that text, anything newer makes them go, a reload keeps them; in the builder’s chat and the assistant’s', async ({ world }) => {
  const user = await world.user('chat-next-', { name: 'Ada Example', viewport: { width: 1440, height: 1000 }, onRun: answer });
  const { runner, page } = user;
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  const origin = runner.hubUrl;
  expect((await api(page, origin, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
  await page.goto('/');
  const chat = page.getByRole('complementary', { name: 'Chat' });
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  const buttons = chat.getByTestId('next-step');

  for (const [tab, label] of [
    ['Builder', 'Message to the builder'],
    ['Assistant', 'Message to the assistant'],
  ] as const) {
    await page.getByRole('tab', { name: tab }).click();
    const input = page.getByRole('textbox', { name: label });
    const say = async (text: string) => {
      await input.fill(text);
      await input.press('Enter');
    };
    const answers = chat.locator('.chat-msg[data-role="agent"]');
    const mine = chat.locator('.chat-msg[data-role="user"]');

    // An answer with two suggestions: two buttons under it, its text as it is.
    await say('Make a tally');
    await expect(answers.last()).toContainText('Shall I add a chart?');
    await expect(buttons).toHaveText([YES, NO]);
    await shot(page, `next-${tab.toLowerCase()}`, chat);

    // A press sends exactly that text as the person's message; the buttons go, and the answer to it has none.
    await buttons.filter({ hasText: YES }).click();
    await expect(mine.last()).toHaveText(YES);
    await expect(answers.last()).toContainText(`Done: ${YES}.`);
    await expect(buttons).toHaveCount(0);

    // A typed message makes them go too; the older answer shows none.
    await say('Another tally');
    await expect(answers.last()).toContainText('Shall I add a chart?');
    await expect(buttons).toHaveCount(2);
    await say('Something else');
    await expect(mine.last()).toHaveText('Something else');
    await expect(answers.last()).toContainText('Done.');
    await expect(buttons).toHaveCount(0);

    // Under the newest answer only, also after a reload.
    await say('A third tally');
    await expect(answers.last()).toContainText('Shall I add a chart?');
    await expect(buttons).toHaveCount(2);
    await page.reload();
    await page.getByRole('tab', { name: tab }).click();
    await expect(chat.locator('.chat-msg[data-role="agent"]').last()).toContainText('Shall I add a chart?');
    await expect(buttons).toHaveText([YES, NO]);
    expect(await chat.locator('.chat-msg[data-role="agent"]').count()).toBeGreaterThan(2);
    await expect(chat.locator('.chat-next')).toHaveCount(1);
    await expect(chat.locator('.chat-next')).toHaveAttribute('data-run', /^run_/);
  }

  // Part of one row with the page's own step: the hint of a tile in the gallery that changed stands first.
  expect(await runner.prepareOffer('echo', { 'index.html': '<!doctype html><p id="v">echo</p>\n', 'widget.json': JSON.stringify({ version: 1, title: 'Echo', description: 'Shows what it is given', size: { w: 4, h: 2 } }), 'example.json': '{ "hello": "made up" }' })).toBe(200);
  const shown = await api(page, origin, 'GET', '/api/library/prepared/echo');
  expect((await api(page, origin, 'POST', '/api/library', { widget: 'echo', consent: '1', shown: shown.body.shown })).status).toBe(201);
  await page.getByRole('tab', { name: 'Builder' }).click();
  const input = page.getByRole('textbox', { name: 'Message to the builder' });
  await input.fill('Make Echo show the time');
  await input.press('Enter');
  const row = chat.locator('.chat-next');
  await expect(row.getByTestId('changed-hint')).toContainText('“Echo” is in the gallery as version 1 and has changed since.');
  await expect(row.locator('button')).toHaveText(['Make a new copy', YES, NO]);
  await shot(page, 'next-with-hint', chat);

  // At a phone's width, the row wraps within the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const button of await row.locator('button').all()) {
    const box = await button.boundingBox();
    expect(box && box.x + box.width).toBeLessThanOrEqual(390);
  }
  await shot(page, 'next-phone', chat);
});

test('a builder’s conversation that has grown long: its newest answer offers a new one, which one press begins', async ({ world }) => {
  const user = await world.user('chat-long-', {
    name: 'Ada Example',
    viewport: { width: 1440, height: 1000 },
    onRun: async (run, r) => {
      const contextTokens = run.newConversation ? 20_000 : 466_000;
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: `Done: ${run.prompt?.split('\n').at(-1)}.`, error: null, commit: null, contextTokens }]);
    },
  });
  const { runner, page } = user;
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  expect((await api(page, runner.hubUrl, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
  await page.goto('/');
  const chat = page.getByRole('complementary', { name: 'Chat' });
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await page.getByRole('tab', { name: 'Builder' }).click();
  const input = page.getByRole('textbox', { name: 'Message to the builder' });
  const say = async (text: string) => {
    await input.fill(text);
    await input.press('Enter');
    await expect(chat.locator('.chat-msg[data-role="agent"]').last()).toContainText(text);
  };
  const hint = chat.getByTestId('long-hint');

  await say('Larger letters');
  await say('A blue frame');
  await expect(hint).toHaveCount(1);
  await expect(hint).toContainText('This conversation has grown long');
  await shot(page, 'long', chat);
  if (SHOTS) {
    // On a phone, in German, light and dark.
    await page.setViewportSize({ width: 390, height: 844 });
    expect((await api(page, runner.hubUrl, 'PUT', '/api/me', { language: 'de' })).status).toBe(200);
    await page.reload();
    await expect(hint).toBeVisible();
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await shot(page, `long-phone-${colorScheme}-de`);
    }
    await page.emulateMedia({ colorScheme: 'light' });
    expect((await api(page, runner.hubUrl, 'PUT', '/api/me', { language: 'en' })).status).toBe(200);
    await page.reload();
  }

  // One press begins a new one: the offer goes, and the next answer has none.
  await hint.getByRole('button', { name: 'New conversation' }).click();
  await expect(chat.getByRole('separator')).toHaveText('New conversation');
  await expect(hint).toHaveCount(0);
  await expect(input).toBeFocused();
  await say('A clock');
  await expect(hint).toHaveCount(0);
});

test('a routine asks in its tile’s chat with buttons: a press answers it, the chat knows the question, and the next run of the routine the answer', async ({ world }) => {
  if (SHOTS) test.setTimeout(90_000);
  const prompts: string[] = [];
  const FINE = 'Knee is fine';
  const QUESTION = 'Easy run today, 5 km. How is your knee?';
  const user = await world.user('chat-asks-', {
    name: 'Ada Example',
    viewport: { width: 1440, height: 1000 },
    onRun: async (run, r) => {
      const prompt = run.prompt ?? '';
      prompts.push(prompt);
      const asks = prompt.startsWith('This is the routine') && prompts.length === 1;
      if (asks) expect((await r.asAgent(run, 'POST', `/api/workspace/runs/${run.run}/next`, { texts: [FINE, 'Still hurts'] })).body).toEqual({ shown: true });
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: asks ? QUESTION : prompt.endsWith(FINE) ? 'Good, then the long run on Sunday stays.' : 'Long run today, 14 km.', error: null, commit: null }]);
    },
  });
  const { runner, page } = user;
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  const origin = runner.hubUrl;
  expect((await api(page, origin, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
  expect((await api(page, origin, 'POST', '/api/chat/tiles', { widget: 'weather', title: 'Weather' })).status).toBe(201);
  const made = await api(page, origin, 'POST', '/api/routines', { title: 'Coach', prompt: 'Say what to train today.', schedule: { kind: 'daily', times: ['07:00'] }, widget: 'weather' });
  expect(made.status).toBe(201);
  const chat = page.getByRole('complementary', { name: 'Chat' });
  const openIt = async () => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Chat', exact: true }).click();
    await chooseChat(chat, 'Weather');
  };
  /** The chat as it is, on a desk in English and on a phone in German, light and dark. */
  const shots = async (name: string) => {
    if (!SHOTS) return;
    for (const [language, width, height] of [['en', 1440, 1000], ['de', 390, 844]] as const) {
      expect((await api(page, origin, 'PUT', '/api/me', { language })).status).toBe(200);
      await page.setViewportSize({ width, height });
      await page.goto('/');
      await page.getByRole('button', { name: 'Chat', exact: true }).click();
      await chooseChat(chat, 'Weather');
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme });
        await shot(page, `${name}-${width}-${colorScheme}-${language}`);
      }
      await page.emulateMedia({ colorScheme: 'light' });
    }
    expect((await api(page, origin, 'PUT', '/api/me', { language: 'en' })).status).toBe(200);
    await page.setViewportSize({ width: 1440, height: 1000 });
  };

  await openIt();
  await expect(chat.locator('.chat-empty-title')).toHaveText('Ask about Weather');
  await shots('empty');

  const run = () => api(page, origin, 'POST', `/api/routines/${made.body.id}/run`);
  await openIt();
  expect((await run()).status).toBeLessThan(300);
  const answers = chat.locator('.chat-msg[data-role="agent"]');
  const buttons = chat.getByTestId('next-step');
  await expect(answers.last()).toContainText(QUESTION);
  await expect(buttons).toHaveText([FINE, 'Still hurts']);
  await shots('asked');
  await openIt();
  await buttons.filter({ hasText: FINE }).click();
  await expect(chat.locator('.chat-msg[data-role="user"]').last()).toHaveText(FINE);
  await expect(answers.last()).toContainText('Good, then the long run on Sunday stays.');
  await expect(buttons).toHaveCount(0);
  expect(prompts[1]).toContain(`the routine "Coach" wrote: "${QUESTION}"`);
  expect(prompts[1]!.endsWith(`The user's message:\n${FINE}`)).toBe(true);
  expect((await run()).status).toBeLessThan(300);
  await expect(answers.last()).toContainText('Long run today, 14 km.');
  expect(prompts[2]).toContain(`you wrote: "${QUESTION}"`);
  expect(prompts[2]).toContain(`the user wrote: "${FINE}"`);
  await shots('answered');
});
