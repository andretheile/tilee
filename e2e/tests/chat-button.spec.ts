// The chat's button says in words how a request goes while the chat is closed; a request that failed
// can be sent again, also to another AI; the cursor is in the field once the chat has loaded, and what is
// typed there with an input method goes only when its person sends it.

import type { Page } from '@playwright/test';
import type { AgentState, FakeRunner } from '../support/fake-runner.ts';
import { tileMenuEntry } from '../support/menu.ts';
import { openChat } from '../support/page.ts';
import { claudeReady, expect, test } from '../support/server.ts';

const signedIn: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

const answer = (r: FakeRunner, run: string, text: string) => r.runEvents(run, [{ type: 'end', ok: true, text, error: null, commit: null }]);
const fail = (r: FakeRunner, run: string) => r.runEvents(run, [{ type: 'end', ok: false, text: '', error: { kind: 'crash', message: 'It stopped halfway.' }, commit: null }]);

const chatButton = (page: Page) => page.getByRole('navigation', { name: 'Board controls' }).getByRole('button', { name: /^Chat/ });
const field = (page: Page) => page.getByLabel('Message to the assistant');

async function ask(page: Page, text: string) {
  await field(page).fill(text);
  await field(page).press('Enter');
}

for (const size of [
  { width: 1440, height: 900, touch: false },
  { width: 390, height: 844, touch: true },
]) {
  test(`at ${size.width}: closed, the chat's button says "Working…", then "Answer ready" or "Did not work", to a screen reader too, until the chat opens`, async ({ world }) => {
    const waiting: (() => void)[] = [];
    let ok = true;
    const { page } = await claudeReady(world, `cbwords${size.width}`, {
      viewport: { width: size.width, height: size.height },
      touch: size.touch,
      onRun: async (run, r) => {
        await new Promise<void>((resolve) => waiting.push(resolve));
        await (ok ? answer(r, run.run, 'It is Tuesday.') : fail(r, run.run));
      },
    });
    const close = () => page.getByRole('button', { name: size.touch ? 'Back to the board' : 'Close the chat' }).click();
    const button = chatButton(page);
    await expect(button).toHaveAccessibleName('Chat');
    const panel = await openChat(page);
    await ask(page, 'Which day is it?');
    await close();
    await expect(button).toHaveText(/Working…/);
    await expect(button).toHaveAccessibleName('Chat: Working…');
    await expect.poll(() => waiting.length).toBe(1);
    waiting.shift()!();
    await expect(button).toHaveText(/Answer ready/);
    await expect(button).toHaveAccessibleName('Chat: Answer ready');
    await expect(page.getByRole('status').filter({ hasText: 'Chat: Answer ready' })).toBeAttached();
    await button.click();
    await expect(panel).toContainText('It is Tuesday.');
    await close();
    await expect(button).toHaveAccessibleName('Chat');

    ok = false;
    await button.click();
    await ask(page, 'And tomorrow?');
    await close();
    await expect.poll(() => waiting.length).toBe(1);
    waiting.shift()!();
    await expect(button).toHaveText(/Did not work/);
    await expect(button).toHaveAccessibleName('Chat: Did not work');
    const box = (await button.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(size.width);
  });
}

test('a failed request goes again with one press, and to another AI that is signed in; answered, the offers are gone', async ({ world }) => {
  const asked: { agent: string; text: string }[] = [];
  const { page, runner } = await claudeReady(world, 'cbagain', {
    onRun: async (run, r) => {
      asked.push({ agent: String((run as { agent?: string }).agent), text: String((run as { message?: string }).message) });
      await (asked.length < 3 ? fail(r, run.run) : answer(r, run.run, 'Done now.'));
    },
  });
  const panel = await openChat(page);
  await ask(page, 'Put milk on the list');
  const again = panel.getByRole('button', { name: 'Send again' });
  await expect(again).toHaveCount(1);
  // Only one AI is signed in.
  await expect(panel.getByRole('button', { name: 'Use another AI' })).toHaveCount(0);
  await again.click();
  await expect(panel.locator('.chat-msg[data-role="user"]')).toHaveCount(2);
  // The newer failure alone offers it.
  await expect(again).toHaveCount(1);
  await expect(field(page)).toBeFocused();

  await runner.reportAgents({ claude: signedIn, codex: signedIn });
  await panel.getByRole('button', { name: 'Use another AI' }).click();
  await expect(panel).toContainText('Done now.');
  await expect(again).toHaveCount(0);
  expect(asked).toHaveLength(3);
  expect(new Set(asked.map((a) => a.text)).size).toBe(1);
  expect(asked.map((a) => a.agent)).toEqual(['claude', 'claude', 'codex']);
});

test('the first time the chat opens on a desk, the cursor is in its field once it has loaded; not when the person went elsewhere meanwhile', async ({ world }) => {
  const { page } = await claudeReady(world, 'cbcursor');
  let release = () => {};
  await page.route('**/api/agents', async (route) => {
    await new Promise<void>((resolve) => (release = resolve));
    await route.continue();
  });
  await page.reload();
  await chatButton(page).click();
  await expect(field(page)).toBeVisible();
  await page.waitForTimeout(300);
  release();
  await expect(field(page)).toBeFocused();

  // The board without the chat: a reload would show it open.
  await page.goto('/');
  await chatButton(page).click();
  await expect(field(page)).toBeVisible();
  const elsewhere = page.getByRole('button', { name: 'Account: Ada Example' });
  await elsewhere.focus();
  await page.keyboard.press('Shift+Tab');
  release();
  await expect(field(page)).toBeEnabled();
  await page.waitForTimeout(300);
  await expect(field(page)).not.toBeFocused();
});

test('the first time the chat opens from a tile\'s menu, the cursor is in its field too, and closed, the focus is back at the tile', async ({ world }) => {
  const { page } = await claudeReady(world, 'cbmenu');
  await page.goto('/');
  const echo = page.locator('.tile[data-widget="echo"]');
  await (await tileMenuEntry(echo, 'Chat about Echo')).click();
  await expect(page.getByRole('textbox', { name: 'Message in the chat of Echo' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(echo.getByRole('button', { name: 'More for Echo' })).toBeFocused();
});

test('the Enter that takes a Japanese word does not send the message yet, and the next one does', async ({ world }) => {
  const asked: string[] = [];
  const { page } = await claudeReady(world, 'cbwordtaken', {
    onRun: async (run, r) => {
      asked.push(run.prompt ?? '');
      await answer(r, run.run, 'It rains.');
    },
  });
  const panel = await openChat(page);
  await field(page).fill('天気');
  // Most browsers say that a word is being written; Safari has ended it by then, and gives the key its old number.
  for (const says of [{ isComposing: true }, { keyCode: 229 }]) await field(page).dispatchEvent('keydown', { key: 'Enter', ...says });
  await expect(field(page)).toHaveValue('天気');
  await field(page).pressSequentially('は?');
  await field(page).press('Enter');
  await expect(panel.getByText('It rains.')).toBeVisible();
  expect(asked).toHaveLength(1);
  expect(asked[0]).toContain('天気は?');
});
