// A question to other people that an assistant or a routine prepared, in the browser. The card under the
// answer shows all of it with every name, and nobody has been asked: only its button asks, "Change" opens
// the window that asks with everything in it, and "No" takes it away. From a routine it waits in the bell
// too. Whoever it is for sees nothing of it before.

import type { Page } from '@playwright/test';
import type { FakeRunner, Trigger } from '../support/fake-runner.ts';
import { G } from '../support/german.ts';
import type { ServerHub } from '../support/hub.ts';
import { noticeOf, openNotices, readHint } from '../support/menu.ts';
import { apiCall, boardFiles, claudeReady, expect, pinned, test, type UserOptions, type World } from '../support/server.ts';

const RIDES = { rides: [{ id: 'r1', text: 'Saturday', who: '' }, { id: 'r2', text: 'Sunday', who: '' }] };
const PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><p id="rides"></p><script>board.onData(function (d) { document.getElementById("rides").textContent = d ? d.rides.map(function (r) { return r.text + ": " + (r.who || "nobody"); }).join(", ") : ""; });</script></body></html>';
const rides = { version: 1, title: 'Rides', de: { title: 'Fahrten' }, size: { w: 5, h: 5 } };

/** Ada's board with the rides on it. */
function files(): Record<string, string> {
  const all = boardFiles(1);
  const board = JSON.parse(all['board.json']!) as { pinned: object[] };
  board.pinned.push({ widget: 'rides', x: 0, y: 4, w: 5, h: 5 });
  return { ...all, 'board.json': JSON.stringify(board), 'widgets/rides/index.html': PAGE, 'widgets/rides/widget.json': JSON.stringify(rides) };
}
const theirs = (ref: string) => ({ ...boardFiles(1), 'board.json': JSON.stringify({ version: 1, title: 'Board', pinned: [{ widget: ref, x: 0, y: 0, w: 5, h: 5 }] }) });

/**
 * Ada, whose assistant prepares `questions` in each run (and proposes `proposal` for the tile, read from a picture), and her rides
 * shared with Theo and Ivy. A question given as a function is made in the run: its time then counts from there, however long this took.
 */
async function team(world: World, server: ServerHub, prefix: string, questions: (object | (() => object))[], options: UserOptions = {}, proposal?: object) {
  const prepared: { status: number; body: any }[] = [];
  const ada = await claudeReady(world, `${prefix}ada`, {
    files,
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      for (const question of questions) prepared.push(await r.asAgent(run, 'POST', `/api/workspace/runs/${run.run}/asks`, { widget: 'rides', to: 'everyone', ...(typeof question === 'function' ? question() : question) }));
      if (proposal) prepared.push(await r.asAgent(run, 'POST', `/api/workspace/runs/${run.run}/propose`, { widget: 'rides', base: (await r.asAgent(run, 'GET', '/api/data/rides')).body.updatedAt, from: 'plan.jpg', data: proposal }));
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'I prepared it for you.', error: null, commit: null }]);
    },
    ...options,
  });
  expect(await apiCall(ada.page, server, 'PUT', '/api/data/rides', RIDES)).toBe(200);
  const ref = `@${ada.handle}/rides`;
  const theo = await world.user(`${prefix}theo`, { name: 'Theo Example', files: () => theirs(ref) });
  const ivy = await world.user(`${prefix}ivy`, { name: 'Ivy Example', files: () => theirs(ref) });
  for (const { handle } of [theo, ivy]) expect(await apiCall(ada.page, server, 'PUT', `/api/shares/rides/people/${handle}`, { access: 'view' })).toBe(200);
  await theo.page.goto('/');
  await ivy.page.goto('/');
  return { ada, theo, ivy, ref, prepared };
}

const say = async (page: Page, server: ServerHub, text = 'Ask who can drive on Saturday') => expect(await apiCall(page, server, 'POST', '/api/chat/messages', { text, conversation: 'assistant' })).toBe(202);
const cards = (page: Page) => page.locator('.chat-proposals').getByTestId('prepared-ask');
/** The chat, once its panel has slid in: on its way, 44 pixels are measured as 43.99997 now and then. */
const openChat = async (page: Page) => {
  await page.locator('.chat-button').click();
  await page.getByRole('complementary', { name: 'Chat' }).evaluate((panel) => Promise.all(panel.getAnimations().map((animation) => animation.finished)));
};
const askWindow = (page: Page) => page.getByTestId('ask-window');
const strip = (page: Page, ref: string) => page.locator(pinned(ref)).getByTestId('tile-ask');

test('the card shows the whole question and every name; nobody hears of it before the press, and one press asks', async ({ world, server }) => {
  const { ada, theo, ivy, ref, prepared } = await team(world, server, 'ap1', [{ text: 'Who can drive on Saturday?', change: { list: 'rides', id: 'r1', set: { who: '$name' } } }]);
  await say(ada.page, server);
  await expect.poll(() => prepared.map((one) => one.status)).toEqual([201]);
  await ada.page.locator('.chat-button').click();
  const card = cards(ada.page);
  await expect(card.locator('strong')).toHaveText('Who can drive on Saturday?');
  await expect(card).toContainText('Nobody has been asked yet.');
  await expect(card.getByTestId('prepared-ask-people')).toHaveText('Ivy Example, Theo Example');
  await expect(card.locator('dd')).toHaveText(['Ivy Example, Theo Example', 'Yes, No', 'As soon as one person says yes. Without a time, it ends after 14 days.', /^“Rides”The first “yes” goes into the tile: Saturday, who = their name\.$/]);
  // Those it is for see nothing of it, on their board or in their bell, and cannot send it either.
  for (const { page } of [theo, ivy]) {
    await page.reload();
    await expect(page.locator(pinned(ref))).toHaveAttribute('data-state', 'ok');
    await expect(strip(page, ref)).toHaveCount(0);
    await expect(noticeOf(await openNotices(page), 'ask')).toHaveCount(0);
    expect(await apiCall(page, server, 'POST', `/api/asks/prepared/${prepared[0]!.body.id}/send`, { people: prepared[0]!.body.people.map((one: { id: string }) => one.id) })).toBe(404);
    await page.keyboard.press('Escape');
  }
  await card.getByRole('button', { name: 'Ask 2 people' }).click();
  const sent = ada.page.locator('.chat-proposals [data-state="allowed"]');
  await expect(sent).toContainText('You asked Ivy Example, Theo Example: Who can drive on Saturday?');
  await expect(card).toHaveCount(0);
  await strip(theo.page, ref).getByRole('button', { name: 'Yes' }).click();
  await expect(sent).toContainText('Theo Example said yes: Who can drive on Saturday? Entered in the tile.');
  await sent.getByRole('button', { name: 'See the answers' }).click();
  await expect(ada.page.getByTestId('asks-dialog').locator('.ask-names li')).toHaveText(['Ivy Example hasn’t answered', 'Theo Example “Yes”']);
  await ada.page.keyboard.press('Escape');
  await expect(ada.page.locator(pinned('rides')).frameLocator('iframe').locator('#rides')).toHaveText('Saturday: Theo Example, Sunday: nobody');
});

test('"Change" opens the window with everything in it, "No" takes the question away, and the tile has a line for one that waits', async ({ world, server }) => {
  const { ada, theo, ivy, ref } = await team(world, server, 'ap2', [
    { text: 'Pizza or soup?', answers: ['Pizza', 'Soup', 'Neither'], need: 0, to: ['Theo Example'], until: new Date(Date.now() + 3 * 86_400_000).toISOString() },
    { text: 'Who can drive on Sunday?', answers: ['I can', 'No'], change: { list: 'rides', id: 'r2', set: { who: '$name' } } },
    { text: 'Never sent?' },
  ]);
  await say(ada.page, server);
  // At the tile: a line that opens the newest of them.
  const line = ada.page.locator(pinned('rides')).getByTestId('tile-ask-prepared');
  await expect(line).toHaveText('Ready to send: Never sent?');
  await line.click();
  await expect(askWindow(ada.page)).toContainText('prepared by your assistant. Nobody is asked until you press the button below.');
  await askWindow(ada.page).getByRole('button', { name: 'Don’t ask this' }).click();
  await expect(askWindow(ada.page)).toHaveCount(0);

  await ada.page.locator('.chat-button').click();
  await expect(cards(ada.page).locator('strong')).toHaveText(['Pizza or soup?', 'Who can drive on Sunday?']);
  const [pizza, sunday] = [cards(ada.page).filter({ hasText: 'Pizza' }), cards(ada.page).filter({ hasText: 'Sunday' })];
  await expect(pizza).toContainText(/When everyone has answered\. Ends /);
  await expect(pizza.getByRole('button', { name: 'Ask 1 person' })).toBeVisible();
  await pizza.getByRole('button', { name: 'No', exact: true }).click();
  await expect(pizza).toHaveCount(0);

  await sunday.getByRole('button', { name: 'Change' }).click();
  const window = askWindow(ada.page);
  await expect(window.getByLabel('Your question')).toHaveValue('Who can drive on Sunday?');
  await expect(window.getByLabel('The answer that counts as “yes”')).toHaveValue('I can');
  await expect(window.getByTestId('ask-change')).toHaveText('The first “I can” goes into the tile: Sunday, who = their name.');
  await window.getByRole('checkbox', { name: /Ivy Example/ }).uncheck();
  await window.getByLabel('Your question').fill('Who can drive on Sunday at 10?');
  await expect(window.getByTestId('ask-send')).toHaveText('Ask 1 person');
  await window.getByTestId('ask-send').click();
  await expect(window).toHaveCount(0);
  await expect(ada.page.locator('.chat-proposals [data-state="allowed"]')).toContainText('You asked Theo Example: Who can drive on Sunday at 10?');
  await strip(theo.page, ref).getByRole('button', { name: 'I can' }).click();
  await ada.page.keyboard.press('Escape');
  await expect(ada.page.locator(pinned('rides')).frameLocator('iframe').locator('#rides')).toHaveText('Saturday: nobody, Sunday: Theo Example');
  await expect(line).toHaveCount(0);
  await expect(strip(ivy.page, ref)).toHaveCount(0);
});

test('on a phone, in German: hostile words stay words, somebody who said no more questions is named and left out, and one whose time is over does not go', async ({ world, server }) => {
  const hostile = '<img src=x onerror=alert(1)> **now** [press](javascript)';
  const { ada, theo } = await team(world, server, 'ap3', [() => ({ text: hostile, to: ['Theo Example', 'Ivy Example'], until: new Date(Date.now() + 9_000).toISOString() })], { viewport: { width: 390, height: 844 }, touch: true });
  expect(await apiCall(ada.page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  await ada.page.goto('/');
  await say(ada.page, server);
  await openChat(ada.page);
  const card = cards(ada.page);
  await expect(card.locator('strong')).toHaveText(hostile);
  await expect(card.locator('img, a')).toHaveCount(0);
  await expect(card).toContainText(G('Nobody has been asked yet.'));
  await expect(card.getByRole('button', { name: G('Ask {n} person|Ask {n} people', { n: 2 }) })).toBeEnabled();
  for (const button of await card.getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // Theo's share ends: his name goes from the card.
  expect(await apiCall(ada.page, server, 'DELETE', `/api/shares/rides/people/${theo.handle}`)).toBe(200);
  await expect(card.getByTestId('prepared-ask-people')).toHaveText('Ivy Example');
  // Its time passes while the card is open.
  await expect(card).toContainText(G('Time is up. Press Change to choose another.'), { timeout: 15_000 });
  await expect(card.getByRole('button', { name: G('Ask {n} person|Ask {n} people', { n: 1 }) })).toBeDisabled();
  await card.getByRole('button', { name: G('Change#ask') }).click();
  await expect(askWindow(ada.page).locator('input[type="datetime-local"]')).toHaveValue('');
  expect(await readHint(askWindow(ada.page), G('Until when (optional)'), G)).toContain(G('Everyone gets one reminder.'));
});

test('from a routine it waits in the bell: looked at in the window, or turned down there', async ({ world, server }) => {
  const { ada, theo, ref } = await team(world, server, 'ap4', [{ text: 'Who can drive on Saturday?' }, { text: 'Who can drive on Sunday?' }]);
  const made = await ada.page.request.post('/api/routines', { headers: { origin: server.url }, data: { title: 'Rides of the week', prompt: 'Plan the rides.', schedule: { kind: 'daily', times: ['07:00'] } } });
  expect(made.status(), await made.text()).toBe(201);
  expect(await apiCall(ada.page, server, 'POST', `/api/routines/${(await made.json()).id}/run`)).toBeLessThan(300);
  const panel = await openNotices(ada.page);
  const entries = noticeOf(panel, 'ask-prepared');
  await expect(entries).toHaveCount(2);
  const sunday = entries.filter({ hasText: 'Sunday' });
  await expect(sunday.locator('.notice-title')).toHaveText('“Rides of the week” has prepared a question: Who can drive on Sunday?');
  await expect(sunday).toContainText('It will go to Ivy Example, Theo Example. Nobody has been asked yet.');
  await sunday.getByRole('button', { name: 'No', exact: true }).click();
  await expect(entries).toHaveCount(1);
  await entries.getByRole('button', { name: 'Look at it' }).click();
  await expect(askWindow(ada.page)).toContainText('prepared by your routine “Rides of the week”');
  await expect(strip(theo.page, ref)).toHaveCount(0);
  await askWindow(ada.page).getByTestId('ask-send').click();
  await expect(askWindow(ada.page)).toHaveCount(0);
  await expect(strip(theo.page, ref)).toContainText('Who can drive on Saturday?');
  await expect(noticeOf(await openNotices(ada.page), 'ask-prepared')).toHaveCount(0);
});

test('on a phone, a question and a change for the same tile stand under one answer, alike, and each goes by its own press', async ({ world, server }) => {
  const change = { rides: [...RIDES.rides, { id: 'r3', text: 'Monday', who: '' }] };
  const { ada, theo, ref, prepared } = await team(world, server, 'ap5', [{ text: 'Who can drive on Saturday?', change: { list: 'rides', id: 'r1', set: { who: '$name' } } }], { viewport: { width: 390, height: 844 }, touch: true }, change);
  await ada.page.goto('/');
  await say(ada.page, server);
  await expect.poll(() => prepared.map((one) => one.status)).toEqual([201, 201]);
  await openChat(ada.page);
  const card = cards(ada.page);
  const proposed = ada.page.getByTestId('proposed-change');
  const [first, second] = [(await proposed.boundingBox())!, (await card.boundingBox())!];
  expect([first.x, first.width]).toEqual([second.x, second.width]);
  expect(first.y + first.height).toBeLessThan(second.y);
  for (const button of await ada.page.locator('.chat-proposals .button').all()) expect((await button.boundingBox())!.height, await button.innerText()).toBeGreaterThanOrEqual(44);

  // The change taken over asks nobody.
  await proposed.getByRole('button', { name: 'Take it over: Rides' }).click();
  await expect(proposed).toContainText('Taken over');
  await expect(card).toContainText('Nobody has been asked yet.');
  await expect(strip(theo.page, ref)).toHaveCount(0);
  // And the question still enters its yes in the tile as it is now.
  await card.getByRole('button', { name: 'Ask 2 people' }).click();
  await strip(theo.page, ref).getByRole('button', { name: 'Yes' }).click();
  await expect(ada.page.locator('.chat-proposals [data-state="allowed"]').filter({ hasText: 'Theo Example said yes' })).toContainText('Entered in the tile.');
  expect((await (await ada.page.request.get('/api/data/rides')).json()).data.rides).toEqual([{ id: 'r1', text: 'Saturday', who: 'Theo Example' }, RIDES.rides[1], change.rides[2]]);
});
