// The marks at the chat's edge, end to end: one per message of the person and none for an answer, a
// hollow one for a routine's report, the question on pointing and on focus, a press that jumps to the
// message, the current mark following the scroll, gaps at a new conversation and a new day, no rail
// while the log does not overflow or has fewer than three marks; on a phone the "Questions" button
// and its list; "jump to the newest"; the keyboard; German. The conversations are made up: the
// page's own requests for them are answered here.

import type { Page } from '@playwright/test';
import type { ChatMessage, ChatResponse, Conversation, TileChat } from '../api/support/types.ts';
import { chooseChat } from '../support/chat.ts';
import type { AgentState } from '../support/fake-runner.ts';
import { G } from '../support/german.ts';
import { expect, test, type World } from '../support/server.ts';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

const LONG = Array.from({ length: 6 }, (_, i) => `Paragraph ${i + 1} of the answer, long enough to take a few lines of the chat so that the log has to scroll.`).join('\n\n');

/** Made-up conversations: each message `minutes` before `now`. */
function conversations(now: Date) {
  let n = 0;
  const at = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  const user = (conversation: Conversation, text: string, minutes: number): ChatMessage => {
    n += 1;
    return { id: `m${n}`, conversation, role: 'user', text, at: at(minutes), run: `r${n}` };
  };
  const answer = (conversation: Conversation, text: string, minutes: number): ChatMessage => ({ id: `a${n}`, conversation, role: 'agent', text, at: at(minutes), run: `r${n}` });
  const exchange = (conversation: Conversation, question: string, minutes: number, text = LONG) => [user(conversation, question, minutes), answer(conversation, text, minutes - 0.5)];
  const board: ChatMessage[] = [
    ...exchange('assistant', 'What is on my list today?', 50 * 60),
    ...exchange('assistant', 'Move the dentist to Friday afternoon, please', 50 * 60 - 5),
    ...exchange('assistant', 'Plan a walk for the weekend with the weather in mind', 26 * 60),
    ...exchange('assistant', 'ok', 26 * 60 - 3, 'Done.'),
    { id: 'divider', conversation: 'assistant', role: 'notice', notice: 'conversation', text: 'New conversation', at: at(10), run: null },
    ...exchange('assistant', 'Which of my tiles have not refreshed since yesterday?', 9),
    { id: 'report', conversation: 'assistant', role: 'agent', text: LONG, at: at(7), run: 'routine-run', routine: { id: 'rt1', title: 'Morning summary' } },
    ...exchange('assistant', 'Summarise the morning summary in three lines\nand more on a second line', 5),
    ...exchange('assistant', 'What should I cook tonight with what is in the fridge?', 2),
  ];
  const weather: ChatMessage[] = [
    ...exchange('assistant:weather', 'Will it rain in Berlin on Saturday?', 30),
    ...exchange('assistant:weather', 'Show the wind in km/h instead of m/s', 20),
    ...exchange('assistant:weather', 'Add tomorrow morning to the forecast', 10),
    ...exchange('assistant:weather', 'Why is the forecast for Sunday so uncertain?', 3),
  ];
  // Overflows, with two questions only.
  const echo: ChatMessage[] = [...exchange('assistant:echo', 'Say the last thing back to me', 20), ...exchange('assistant:echo', 'And the one before that please', 10)];
  // Three questions, short answers: no overflow.
  const builder: ChatMessage[] = [
    ...exchange('builder', 'Add a tile with the weather', 30, 'Added.'),
    ...exchange('builder', 'Make it a bit wider', 20, 'Done.'),
    ...exchange('builder', 'Move it to the top', 10, 'Moved.'),
  ];
  return { assistant: board, 'assistant:weather': weather, 'assistant:echo': echo, builder } as Record<string, ChatMessage[]>;
}

const TILE_CHATS: TileChat[] = [
  { conversation: 'assistant:weather', widget: 'weather', title: 'Weather', telegramLink: null },
  { conversation: 'assistant:echo', widget: 'echo', title: 'Echo', telegramLink: null },
];

/** A signed-in page whose chats are the made-up ones, with an agent ready. */
async function chatPage(world: World, origin: string, options: { viewport: { width: number; height: number }; touch?: boolean; german?: boolean }): Promise<Page> {
  const { page, runner } = await world.user('topics', { name: 'Ada Example', viewport: options.viewport, touch: options.touch });
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  // At noon on the page's clock: at any other hour "9 minutes ago" may be yesterday.
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  await page.clock.setFixedTime(noon);
  const chats = conversations(noon);
  await page.route(
    (url) => url.pathname === '/api/chat',
    async (route) => {
      const conversation = new URL(route.request().url()).searchParams.get('conversation') as Conversation;
      const body: ChatResponse = { conversation, messages: chats[conversation] ?? [], run: null, queued: 0, queuedInMode: 0 };
      await route.fulfill({ json: body });
    },
  );
  await page.route(
    (url) => url.pathname === '/api/chat/tiles',
    async (route) => (route.request().method() === 'GET' ? route.fulfill({ json: { tileChats: TILE_CHATS } }) : route.continue()),
  );
  const headers = { origin, 'content-type': 'application/json' };
  expect((await page.request.fetch(`${origin}/api/agents/active`, { method: 'PUT', headers, data: JSON.stringify({ agent: 'claude' }) })).status()).toBe(200);
  if (options.german) expect((await page.request.fetch(`${origin}/api/me`, { method: 'PUT', headers, data: JSON.stringify({ language: 'de' }) })).status()).toBe(200);
  await page.goto('/');
  await page.getByRole('button', { name: options.german ? G('Account: {name}', { name: 'Ada Example' }) : 'Account: Ada Example' }).waitFor();
  return page;
}

const message = (page: Page, id: string) => page.locator(`.chat-msg[data-message="${id}"]`);

test('at 1440: a mark per question and none for an answer, the title on pointing and on focus, a press jumps, the current mark follows, gaps, a routine’s hollow mark, keyboard and the newest', async ({ world, server }) => {
  const page = await chatPage(world, server.url, { viewport: { width: 1440, height: 900 } });
  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  const log = panel.locator('.chat-log');
  const rail = panel.getByRole('navigation', { name: 'Your questions' });
  await expect(rail).toBeVisible();

  // One mark per question of three words or more and one for the routine's report; "ok" is a tick
  // without a title; the answers have none.
  const marks = rail.getByRole('button');
  await expect(marks).toHaveCount(7);
  expect(await marks.evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')))).toEqual([
    'Jump to: What is on my list today?',
    'Jump to: Move the dentist to Friday afternoon, please',
    'Jump to: Plan a walk for the weekend with the weather in mind',
    'Jump to: Which of my tiles have not refreshed since yesterday?',
    'Jump to the routine’s report: Morning summary',
    'Jump to: Summarise the morning summary in three lines',
    'Jump to: What should I cook tonight with what is in the fridge?',
  ]);
  await expect(rail.locator('.chat-topic[data-kind="tick"]')).toHaveCount(1);
  await expect(rail.locator('.chat-topic[data-kind="routine"]')).toHaveCount(1);
  // At the end, the newest question is current.
  await expect(marks.nth(6)).toHaveAttribute('aria-current', 'true');

  // The marks lie right of the bubbles, left of the scrollbar.
  const railBox = (await rail.boundingBox())!;
  const logBox = (await log.boundingBox())!;
  const inner = await log.evaluate((el) => el.clientWidth);
  expect(railBox.x + railBox.width).toBeLessThanOrEqual(logBox.x + inner);
  for (const bubble of await panel.locator('.chat-msg[data-role="user"] .chat-bubble').all()) {
    const box = await bubble.boundingBox();
    if (box) expect(box.x + box.width).toBeLessThanOrEqual(railBox.x + railBox.width - 14);
  }

  // Gaps: the new day before the third question, the new conversation before the fourth.
  const items = rail.locator('li');
  await expect(items.nth(2)).toHaveAttribute('data-gap', '');
  await expect(items.nth(4)).toHaveAttribute('data-gap', '');
  await expect(items.nth(1)).not.toHaveAttribute('data-gap', '');
  const space = async (i: number) => {
    const before = (await items.nth(i - 1).boundingBox())!;
    const after = (await items.nth(i).boundingBox())!;
    return Math.round(after.y - (before.y + before.height));
  };
  expect(await space(4)).toBe(8);
  expect(await space(1)).toBe(0);

  // Pointing shows the question, with when it was asked.
  const tip = rail.getByRole('tooltip');
  await marks.nth(1).hover();
  await expect(tip).toContainText('Move the dentist to Friday afternoon, please');
  await marks.nth(4).hover();
  await expect(tip).toContainText('Morning summary');
  await expect(tip).toContainText(/Routine, Today, /);
  await page.mouse.move(10, 10);
  await expect(tip).toHaveCount(0);

  // A press jumps to the message, which takes the focus; the current mark follows.
  await marks.nth(0).click();
  await expect(message(page, 'm1')).toBeFocused();
  await expect(message(page, 'm1')).toBeInViewport();
  await expect(marks.nth(0)).toHaveAttribute('aria-current', 'true');
  await expect(marks.nth(6)).not.toHaveAttribute('aria-current', 'true');

  // Scrolled by hand, the current mark is the last question that passed the upper third.
  await message(page, 'm3').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await expect(marks.nth(2)).toHaveAttribute('aria-current', 'true');

  // The keyboard: the current mark is the one in the tab order; the arrows move, the title shows on
  // focus, Enter jumps.
  await expect(marks.nth(2)).toHaveAttribute('tabindex', '0');
  await expect(marks.nth(1)).toHaveAttribute('tabindex', '-1');
  await marks.nth(2).focus();
  await expect(tip).toContainText('Plan a walk for the weekend');
  await page.keyboard.press('ArrowDown');
  await expect(marks.nth(3)).toBeFocused();
  await expect(tip).toContainText('Which of my tiles have not refreshed since yesterday?');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(marks.nth(1)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(message(page, 'm2')).toBeFocused();
  await expect(message(page, 'm2')).toBeInViewport();

  // Scrolled up from the end: "jump to the newest", which brings the end back and goes.
  const newest = panel.getByRole('button', { name: 'Jump to the newest message' });
  await expect(newest).toBeVisible();
  await newest.click();
  await expect(newest).toHaveCount(0);
  await expect.poll(() => log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2);
  await expect(page.getByLabel('Message to the assistant')).toBeFocused();
  await expect(marks.nth(6)).toHaveAttribute('aria-current', 'true');

  // A tile chat has its own marks.
  await chooseChat(panel, 'Weather');
  await expect(rail.getByRole('button')).toHaveCount(4);
  await expect(rail.getByRole('button').first()).toHaveAttribute('aria-label', 'Jump to: Will it rain in Berlin on Saturday?');

  // No rail with fewer than three marks, though the log overflows; nor where it does not overflow.
  await chooseChat(panel, 'Echo');
  await expect(panel.locator('.chat-msg[data-role="user"]')).toHaveCount(2);
  expect(await log.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await expect(rail).toHaveCount(0);
  await panel.getByRole('tab', { name: 'Builder' }).click();
  await expect(panel.locator('.chat-msg[data-role="user"]')).toHaveCount(3);
  expect(await log.evaluate((el) => el.scrollHeight > el.clientHeight + 1)).toBe(false);
  await expect(rail).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Questions' })).toHaveCount(0);
});

test('at 390 with a finger: the "Questions" button and its list, a tap jumps and closes; the newest beside it, clear of the composer', async ({ world, server }) => {
  const page = await chatPage(world, server.url, { viewport: { width: 390, height: 844 }, touch: true });
  await page.getByRole('button', { name: 'Chat', exact: true }).tap();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await expect(panel.locator('.chat-msg[data-role="user"]')).toHaveCount(7);
  // No marks to aim at.
  await expect(panel.getByRole('navigation', { name: 'Your questions' })).toHaveCount(0);
  const questions = panel.getByRole('button', { name: 'Questions' });
  await expect(questions).toBeVisible();
  const button = (await questions.boundingBox())!;
  expect(button.width).toBeGreaterThanOrEqual(44);
  const composer = (await panel.locator('.chat-composer').boundingBox())!;
  expect(button.y + button.height).toBeLessThanOrEqual(composer.y);

  await questions.tap();
  const list = panel.getByRole('dialog', { name: 'Your questions' });
  await expect(list).toBeVisible();
  const entries = list.locator('.chat-topics-item');
  await expect(entries).toHaveCount(7);
  await expect(entries.nth(6)).toHaveAttribute('aria-current', 'true');
  await expect(entries.nth(6)).toBeFocused();
  await expect(entries.nth(4)).toContainText('Morning summary');
  await expect(entries.nth(4)).toContainText('Routine');
  // Grouped by the breaks: the first day, the next day, the new conversation today.
  await expect(list.locator('.chat-topics-day')).toHaveCount(3);
  await expect(list.locator('.chat-topics-day').nth(2)).toHaveText('TodayNew conversation');
  for (const entry of await entries.all()) expect((await entry.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  // A tap jumps and closes.
  await entries.nth(0).tap();
  await expect(list).toHaveCount(0);
  await expect(message(page, 'm1')).toBeInViewport();
  await expect(message(page, 'm1')).toBeFocused();

  // Scrolled up: "jump to the newest" in the middle, the "Questions" button at the right; neither
  // covers the other or the composer.
  const newest = panel.getByRole('button', { name: 'Jump to the newest message' });
  await expect(newest).toBeVisible();
  const down = (await newest.boundingBox())!;
  const right = (await questions.boundingBox())!;
  expect(down.x + down.width).toBeLessThanOrEqual(right.x);
  expect(down.y + down.height).toBeLessThanOrEqual(composer.y);
  expect(down.width).toBeGreaterThanOrEqual(44);
  await newest.tap();
  await expect(newest).toHaveCount(0);

  // Escape closes only the list.
  await questions.tap();
  await expect(list).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(panel).toBeVisible();
  await expect(questions).toBeFocused();
});

test('the log stays at its end when it grows again before the browser tells of the scroll there, and leaves it with the person', async ({ world, server }) => {
  const page = await chatPage(world, server.url, { viewport: { width: 390, height: 844 }, touch: true });
  await page.getByRole('button', { name: 'Chat', exact: true }).tap();
  const log = page.getByRole('log');
  const fromEnd = () => log.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
  await expect(message(page, 'm1')).toBeAttached();
  await expect.poll(fromEnd).toBe(0);
  // Something comes under the last answer, and with the news of the scroll that follows it something more, as two cards do.
  const grown = (by: number) => log.evaluate((el, height) => ((el.lastElementChild as HTMLElement).style.minHeight = `${height}px`), by);
  const height = await log.evaluate((el) => (el.lastElementChild as HTMLElement).offsetHeight);
  await log.evaluate((el, more) => {
    const again = (event: Event) => {
      if (event.target !== el) return;
      document.removeEventListener('scroll', again, true);
      (el.lastElementChild as HTMLElement).style.minHeight = `${more}px`;
    };
    document.addEventListener('scroll', again, true);
  }, height + 400);
  await grown(height + 100);
  await expect(log.locator('> :last-child')).toHaveCSS('min-height', `${height + 400}px`);
  await expect.poll(fromEnd).toBe(0);

  // Scrolled up by the person it stays where they are.
  await log.evaluate((el) => el.scrollBy(0, -120));
  await expect(page.getByRole('button', { name: 'Jump to the newest message' })).toBeVisible();
  await grown(height + 500);
  await page.waitForTimeout(300);
  expect(await fromEnd()).toBe(220);
});

test('in German: the marks, their titles and the buttons speak German', async ({ world, server }) => {
  const page = await chatPage(world, server.url, { viewport: { width: 1440, height: 900 }, german: true });
  await page.getByRole('button', { name: G('Chat') }).click();
  const panel = page.getByRole('complementary', { name: G('Chat') });
  const rail = panel.getByRole('navigation', { name: G('Your questions') });
  const marks = rail.getByRole('button');
  await expect(marks).toHaveCount(7);
  await expect(marks.nth(0)).toHaveAttribute('aria-label', G('Jump to: {title}', { title: 'What is on my list today?' }));
  await expect(marks.nth(4)).toHaveAttribute('aria-label', G('Jump to the routine’s report: {title}', { title: 'Morning summary' }));
  await marks.nth(4).hover();
  await expect(rail.getByRole('tooltip')).toContainText(`${G('Routine')}, ${G('Today')}, `);
  await marks.nth(0).click();
  await expect(panel.getByRole('button', { name: G('Jump to the newest message') })).toBeVisible();
});
