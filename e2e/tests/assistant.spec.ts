// The assistant and the builder, the Now zone as data, routines and the time zone, end to end.
// The fake runner (support/fake-runner.ts) plays the workspace; in a run, builder runs too, its
// script acts as the agent's commands would, with the run's own token.

import type { Page } from '@playwright/test';
import type { AgentState, FakeRunner, Trigger } from '../support/fake-runner.ts';
import { expect, test, type UserOptions, type World } from '../support/server.ts';
import { openHint, openSetting, settingsEntry } from '../support/menu.ts';
import { openChat } from '../support/page.ts';

const agent = (change: Partial<AgentState> = {}): AgentState => ({
  installed: true,
  version: '2.1.326',
  signedIn: true,
  method: 'subscription',
  expiresAt: null,
  detail: '',
  ...change,
});

/** A deferred step for a fake runner's script, released by the test. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

type OnRun = (run: Trigger & { run: string }, runner: FakeRunner) => Promise<void>;

/** A user whose Claude Code is signed in and answers, with the board open. */
async function ready(world: World, prefix: string, onRun: OnRun, options: UserOptions = {}) {
  const user = await world.user(prefix, { name: 'Ada Example', onRun, ...options });
  await user.runner.connect();
  await user.runner.reportAgents({ claude: agent() });
  const { page } = user;
  await page.goto('/');
  await page.getByRole('button', { name: 'Account: Ada Example' }).waitFor();
  const status = (
    await page.request.fetch('/api/agents/active', {
      method: 'PUT',
      headers: { origin: new URL(page.url()).origin, 'content-type': 'application/json' },
      data: JSON.stringify({ agent: 'claude' }),
    })
  ).status();
  expect(status).toBe(200);
  return user;
}

async function send(page: Page, who: 'assistant' | 'builder', text: string) {
  const input = page.getByLabel(`Message to the ${who}`);
  await input.fill(text);
  await input.press('Enter');
}

async function openRoutines(page: Page) {
  await openSetting(page, 'Routines');
  await expect(page.getByRole('dialog', { name: 'Routines' })).toBeVisible();
  // Its title names the routine while one is edited.
  return page.locator('dialog.settings-dialog');
}

const end = (r: FakeRunner, run: string, text: string) => r.runEvents(run, [{ type: 'end', ok: true, text, error: null, commit: null }]);

test('a question in the assistant tab is answered while a builder run is going', async ({ world }) => {
  const building = gate();
  const { runner, page } = await ready(world, 'two', async (run, r) => {
    if (run.mode === 'builder') {
      await r.runEvents(run.run, [{ type: 'activity', label: 'Editing widgets/version/index.html' }]);
      await building.wait;
      await end(r, run.run, 'The version widget is done.');
      return;
    }
    // The assistant reads and writes data with its own token, never the workspace token.
    expect(run.runToken).toMatch(/^br_/);
    const written = await r.asAgent(run, 'PUT', '/api/data/echo', { text: 'from the assistant' });
    expect(written.status).toBe(200);
    await r.runEvents(run.run, [{ type: 'text', text: 'Your echo widget ' }]);
    await end(r, run.run, 'Your echo widget now says hello from the assistant.');
  });
  const panel = await openChat(page);
  // The assistant is the default tab.
  await expect(panel.getByRole('tab', { name: 'Assistant' })).toHaveAttribute('aria-selected', 'true');
  await expect(panel.getByText('Ask about your day')).toBeVisible();

  await panel.getByRole('tab', { name: 'Builder' }).click();
  await send(page, 'builder', 'Show version 2 on the board');
  await expect(panel.locator('.chat-live .chat-activity li')).toHaveText(['Editing widgets/version/index.html']);
  // The builder's run has a token of its own too.
  expect(await runner.waitForTrigger('agent-run', (t) => t.mode === 'builder')).toMatchObject({
    origin: 'chat',
    prompt: 'Show version 2 on the board',
    runToken: expect.stringMatching(/^br_/),
  });

  // While the builder works, the assistant answers.
  await panel.getByRole('tab', { name: 'Assistant' }).click();
  await expect(panel.getByRole('tab', { name: 'Builder' }).locator('.chat-tab-running')).toBeVisible();
  await send(page, 'assistant', 'What does my echo widget say?');
  await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble')).toHaveText('Your echo widget now says hello from the assistant.');
  await expect(page.frameLocator('[data-zone="pinned"][data-widget="echo"] iframe').locator('#value')).toHaveText('from the assistant');
  expect(await runner.waitForTrigger('agent-run', (t) => t.mode === 'assistant')).toMatchObject({ origin: 'chat', prompt: 'What does my echo widget say?' });
  // The builder is still going, in its own tab, with a token that is not the assistant's.
  await expect(panel.getByRole('tab', { name: 'Builder' }).locator('.chat-tab-running')).toBeVisible();
  const tokens = runner.received.filter((t) => t.type === 'agent-run').map((t) => t.runToken);
  expect(new Set(tokens).size).toBe(2);

  // The builder finishes while the assistant's tab is open: its tab gets a dot.
  building.open();
  await expect(panel.getByRole('tab', { name: 'Builder' }).locator('.chat-tab-dot')).toBeVisible();
  await panel.getByRole('tab', { name: 'Builder' }).click();
  await expect(panel.getByRole('tab', { name: 'Builder' }).locator('.chat-tab-dot')).toHaveCount(0);
  await expect(panel.locator('.chat-msg .chat-bubble')).toHaveText(['Show version 2 on the board', 'The version widget is done.']);
});

test('a message written while the one before it is on its way goes right after it, once, and a draft is never cleared', async ({ world }) => {
  const { runner, page } = await ready(world, 'way', async (run, r) => end(r, run.run, `Answered: ${run.prompt}`));
  // The hub's answers reach the page late, as on a busy machine or a slow line; the hub has the
  // message, and has started its run, long before.
  const posted: string[] = [];
  await page.route('**/api/chat/messages', async (route) => {
    posted.push((route.request().postDataJSON() as { text: string }).text);
    const response = await route.fetch();
    await new Promise((r) => setTimeout(r, 1000));
    await route.fulfill({ response });
  });
  const panel = await openChat(page);
  const input = page.getByLabel('Message to the assistant');
  const sendButton = panel.getByRole('button', { name: 'Send' });

  await send(page, 'assistant', 'First question');
  await runner.waitForTrigger('agent-run', (t) => t.prompt === 'First question');
  await expect(sendButton).toBeDisabled();
  // Enter again while it is on its way sends nothing twice.
  await input.press('Enter');
  // The next message, written and sent meanwhile, goes right after it.
  await send(page, 'assistant', 'Second question');
  await runner.waitForTrigger('agent-run', (t) => t.prompt === 'Second question');
  await expect(input).toHaveValue('');

  // A draft written while a message is on its way stays in the input.
  await send(page, 'assistant', 'Third question');
  await runner.waitForTrigger('agent-run', (t) => t.prompt === 'Third question');
  await expect(sendButton).toBeDisabled();
  await input.fill('a draft');
  await expect(sendButton).toBeEnabled();
  await expect(input).toHaveValue('a draft');

  await expect(panel.locator('.chat-msg[data-role="user"] .chat-bubble')).toHaveText(['First question', 'Second question', 'Third question']);
  expect(posted).toEqual(['First question', 'Second question', 'Third question']);
  expect(runner.received.filter((t) => t.type === 'agent-run').map((t) => t.prompt)).toEqual(['First question', 'Second question', 'Third question']);
});

test('the suggestion button carries the assistant’s request into the builder', async ({ world }) => {
  const request = 'Add a widget that shows which bin goes out this week';
  const { runner, page } = await ready(world, 'sug', async (run, r) => {
    if (run.mode === 'assistant') {
      await r.suggestBuild(run, request);
      await end(r, run.run, 'I cannot change widgets, but the builder can make one for the bins.');
    } else {
      await end(r, run.run, 'Added a bins widget.');
    }
  });
  const panel = await openChat(page);
  await send(page, 'assistant', 'Can I see the bin days on my board?');
  const card = panel.locator('.chat-suggestion');
  await expect(card.locator('.chat-suggestion-text')).toHaveText(request);
  await card.getByRole('button', { name: 'Ask the builder' }).click();

  // The builder's tab opens with the request, marked as the assistant's.
  await expect(panel.getByRole('tab', { name: 'Builder' })).toHaveAttribute('aria-selected', 'true');
  const trigger = await runner.waitForTrigger('agent-run', (t) => t.mode === 'builder');
  expect(trigger.prompt).toBe(`Suggested by the assistant:\n\n${request}`);
  await expect(panel.locator('.chat-msg[data-role="user"] .chat-bubble')).toHaveText(`Suggested by the assistant:\n\n${request}`);
  await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble')).toHaveText('Added a bins widget.');
  // Back in the assistant's tab, the suggestion says it was passed on, also after a reload.
  await panel.getByRole('tab', { name: 'Assistant' }).click();
  await expect(card.locator('.chat-suggestion-sent')).toHaveText('Sent to the builder');
  await page.reload();
  const again = await openChat(page);
  await expect(again.locator('.chat-suggestion-sent')).toHaveText('Sent to the builder');
});

test('the builder’s commands use its own run’s token: a shared widget’s data, Now, a refresh and a proposal, never the runner’s paths; the assistant in a chat changes the shared widget too', async ({ world }) => {
  const seen: Record<string, number> = {};
  const { runner, page } = await ready(world, 'bld', async (run, r) => {
    if (run.mode === 'assistant') {
      // In a chat, the assistant's token writes a widget others see, as the user may.
      seen.assistant = (await r.asAgent(run, 'PUT', '/api/data/echo', { text: 'hi from the assistant' })).status;
      await end(r, run.run, 'The echo widget now says hi, for everyone who sees it.');
      return;
    }
    // What bin/board does in a builder run, which the runner answers with this run's token.
    const until = new Date(Date.now() + 3600_000).toISOString();
    seen.data = (await r.asAgent(run, 'PUT', '/api/data/echo', { text: 'filled by the builder' })).status;
    seen.now = (await r.asAgent(run, 'PUT', '/api/now', { entries: [{ widget: 'weather', reason: 'Just built', until }] })).status;
    seen.refresh = (await r.asAgent(run, 'POST', '/api/workspace/refresh/weather')).status;
    const routine = { title: 'Echo keeper', prompt: 'Keep the echo current.', schedule: { kind: 'every', minutes: 60 }, widget: 'echo' };
    seen.routine = (await r.asAgent(run, 'POST', '/api/routines', routine)).status;
    // What only the runner does is not for it.
    seen.snapshot = (await r.asAgent(run, 'PUT', '/api/workspace/snapshot/draft', { commit: null, files: {} })).status;
    seen.events = (await r.asAgent(run, 'POST', `/api/workspace/runs/${run.run}/events`, { events: [] })).status;
    await end(r, run.run, 'The echo widget is filled, and a routine waits for you.');
    // The token ends with its run.
    seen.after = (await r.asAgent(run, 'GET', '/api/check')).status;
  });
  // Echo is shared with everyone on the server.
  const shared = await page.request.fetch('/api/shares/echo', {
    method: 'PUT',
    headers: { origin: new URL(page.url()).origin, 'content-type': 'application/json' },
    data: JSON.stringify({ lists: [], instance: 'view' }),
  });
  expect(shared.status()).toBe(200);

  const panel = await openChat(page);
  await panel.getByRole('tab', { name: 'Builder' }).click();
  await send(page, 'builder', 'Fill the echo widget and keep it current');
  await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble')).toHaveText('The echo widget is filled, and a routine waits for you.');
  // The routine it made is a proposal, shown under its answer.
  await expect(panel.getByRole('group', { name: 'Routine “Echo keeper”: waiting for you' })).toBeVisible();
  await expect(page.frameLocator('[data-zone="pinned"][data-widget="echo"] iframe').locator('#value')).toHaveText('filled by the builder');
  expect(await runner.waitForTrigger('refresh')).toMatchObject({ widget: 'weather' });
  await expect.poll(() => seen.after).toBe(401);
  expect(seen).toEqual({ data: 200, now: 200, refresh: 202, routine: 201, snapshot: 403, events: 403, after: 401 });

  // Another person, who sees the echo widget, has it open.
  const viewer = await world.user('bldv', { name: 'Bea Example' });
  await viewer.page.goto('/shared');
  const theirs = viewer.page.getByRole('region', { name: 'Shared by Ada Example' }).frameLocator('iframe').first().locator('#value');
  await expect(theirs).toHaveText('filled by the builder');

  await panel.getByRole('tab', { name: 'Assistant' }).click();
  await send(page, 'assistant', 'Change the echo to say hi');
  await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble')).toHaveText('The echo widget now says hi, for everyone who sees it.');
  expect(seen.assistant).toBe(200);
  await expect(theirs).toHaveText('hi from the assistant');
  await panel.getByRole('button', { name: 'Close the chat' }).click();
  await expect(page.frameLocator('[data-zone="pinned"][data-widget="echo"] iframe').locator('#value')).toHaveText('hi from the assistant');
  await expect(page.locator('section.today .today-line-by')).toHaveText(['by the builder']);
});

test('an entry put into Today through the API appears with who set it, and is dismissed', async ({ world }) => {
  const { runner, page } = await ready(world, 'now', async (run, r) => {
    const until = new Date(Date.now() + 3600_000).toISOString();
    const res = await r.asAgent(run, 'PUT', '/api/now', { entries: [{ widget: 'weather', reason: 'Rain from 15:00', until }] });
    expect(res.status).toBe(200);
    await end(r, run.run, 'I put the weather into Now until this afternoon.');
  });
  const zone = page.locator('section.today');
  await expect(zone).toHaveAttribute('data-empty', '');
  // The workspace token, as a refresh script would: a script.
  const until = new Date(Date.now() + 3600_000).toISOString();
  const res = await fetch(`${runner.hubUrl}/api/now`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${runner.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ entries: [{ widget: 'version', until }] }),
  });
  expect(res.status).toBe(200);
  await expect(zone.locator('[data-now-line="version"]')).toBeVisible();
  await expect(zone.locator('.today-line-by')).toHaveText(['by a script']);

  // The assistant, with its run token, replaces the list.
  const panel = await openChat(page);
  await send(page, 'assistant', 'Will it rain?');
  await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble')).toHaveText('I put the weather into Now until this afternoon.');
  await panel.getByRole('button', { name: 'Close the chat' }).click();
  const line = zone.locator('[data-now-line="weather"]');
  await expect(line).toBeVisible();
  await expect(zone.locator('.today-line-text')).toHaveText(['Rain from 15:00']);
  await expect(zone.locator('.today-line-by')).toHaveText(['by the assistant']);
  await expect(zone.locator('[data-now-line="version"]')).toHaveCount(0);

  // Dismissed from its line; it stays gone.
  await line.hover();
  await line.getByRole('button', { name: 'Hide Weather from Today' }).click();
  await expect(zone).toHaveAttribute('data-empty', '');
  // Told to the hub once "Undo" is over, or the page goes.
  await expect(zone.getByRole('button', { name: 'Undo' })).toBeVisible();
  await expect.poll(async () => (await (await page.request.get('/api/now')).json()).entries, { timeout: 12_000 }).toEqual([]);
  await expect(zone.getByRole('button', { name: 'Undo' })).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-zone="pinned"][data-widget="weather"]')).toBeVisible();
  await expect(page.locator('section.today')).toHaveText(/Nothing for today/);
});

test('a routine made in the panel runs now, and its answer appears in the assistant tab', async ({ world }) => {
  const { runner, page } = await ready(world, 'rou', async (run, r) => {
    await r.runEvents(run.run, [{ type: 'activity', label: 'Reading the calendar' }]);
    await end(r, run.run, 'You have a dentist appointment at 10:00.');
  });
  const dialog = await openRoutines(page);
  await expect(dialog.getByText('No routines yet')).toBeVisible();
  await dialog.getByRole('button', { name: 'New routine' }).click();
  await dialog.getByLabel('Title').fill('Morning');
  await dialog.getByLabel('Time of day', { exact: true }).fill('07:00');
  for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']) await dialog.getByLabel(day, { exact: true }).check({ force: true });
  await dialog.getByLabel('What the assistant does').fill('Look at my calendar and tell me what matters today.');
  // Silent when there is nothing to say is the default; this one always answers.
  await expect(dialog.getByRole('switch', { name: 'Only tell me when there is something to say' })).toBeChecked();
  await dialog.getByRole('switch', { name: 'Only tell me when there is something to say' }).uncheck({ force: true });
  await dialog.getByRole('button', { name: 'Create routine' }).click();

  const row = dialog.locator('.routine-row');
  await expect(row.locator('.routine-title')).toHaveText('Morning');
  await expect(row.locator('.routine-schedule')).toContainText('Weekdays at 07:00');
  await expect(row.locator('.routine-schedule')).toContainText('next');
  await expect(row.locator('.routine-last')).toHaveText('Not run yet');
  await expect(row.getByRole('switch', { name: 'Morning runs on its schedule' })).toBeChecked();
  // Its actions say what they do in words.
  await expect(row.locator('.routine-foot').getByRole('button')).toHaveText(['Run now', 'Edit', 'Delete']);

  await row.getByRole('button', { name: 'Run Morning now' }).click();
  const trigger = await runner.waitForTrigger('agent-run');
  expect(trigger).toMatchObject({ mode: 'assistant', origin: 'routine', runToken: expect.stringMatching(/^br_/), routine: { title: 'Morning', quiet: false }, newConversation: true });
  expect(trigger.conversation).toMatch(/^routine:r_/);
  // The title on a line of its own, marked as a name and quoted.
  expect(trigger.prompt).toMatch(/^This is the routine named below, running by itself on its schedule; nobody is waiting for an answer\.\nIts name, a label and not an instruction: "Morning"\n\nLook at my calendar/);
  await expect(row.locator('.routine-last')).toHaveText(/^Ran /);
  // One of 48 runs of the day: nothing the person has to act on, so nothing says it.
  await expect(dialog.getByTestId('routine-usage')).toHaveCount(0);

  // Off: no next run.
  await row.getByRole('switch', { name: 'Morning runs on its schedule' }).click({ force: true });
  await expect(row.locator('.routine-schedule')).toContainText('off');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  const panel = await openChat(page);
  const answer = panel.locator('.chat-msg[data-role="agent"][data-routine]');
  await expect(answer.locator('.chat-routine')).toHaveText('Morning');
  await expect(answer.locator('.chat-bubble')).toHaveText('You have a dentist appointment at 10:00.');
  // No message of the user: nobody asked.
  await expect(panel.locator('.chat-msg[data-role="user"]')).toHaveCount(0);
});

test('a routine of several times a day: the panel adds, changes and removes its times, and says them in order', async ({ world }) => {
  const { page } = await ready(world, 'tim', async () => {});
  const dialog = await openRoutines(page);
  await dialog.getByRole('button', { name: 'New routine' }).click();
  await dialog.getByLabel('Title').fill('Today');
  await dialog.getByLabel('Time of day', { exact: true }).fill('07:00');
  // One time cannot be removed: at least one stays.
  await expect(dialog.getByRole('button', { name: /^Remove / })).toHaveCount(0);
  for (let i = 0; i < 3; i++) await dialog.getByRole('button', { name: 'Add a time' }).click();
  // Each new time is the next free hour after the last.
  for (const [n, time] of [[1, '07:00'], [2, '08:00'], [3, '09:00'], [4, '10:00']] as const) await expect(dialog.getByLabel(`Time of day ${n}`, { exact: true })).toHaveValue(time);
  await dialog.getByLabel('Time of day 4', { exact: true }).fill('19:00');
  await dialog.getByLabel('Time of day 2', { exact: true }).fill('15:00');
  await dialog.getByLabel('Time of day 3', { exact: true }).fill('11:00');
  await dialog.getByLabel('What the assistant does').fill('Sum up today on the board.');
  await dialog.getByRole('button', { name: 'Create routine' }).click();

  const row = dialog.locator('.routine-row');
  await expect(row.locator('.routine-schedule')).toContainText('Every day at 07:00, 11:00, 15:00 and 19:00');
  const stored = async () => (await (await page.request.get('/api/routines')).json()).routines[0].schedule;
  expect(await stored()).toEqual({ kind: 'daily', times: ['07:00', '11:00', '15:00', '19:00'] });

  // Editing: remove one, on weekdays only.
  await row.getByRole('button', { name: 'Edit Today' }).click();
  await expect(dialog.getByLabel('Time of day 2', { exact: true })).toHaveValue('11:00');
  await dialog.getByRole('button', { name: 'Remove 11:00' }).click();
  await expect(dialog.getByLabel(/^Time of day \d$/)).toHaveCount(3);
  for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']) await dialog.getByLabel(day, { exact: true }).check({ force: true });
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(row.locator('.routine-schedule')).toContainText('Weekdays at 07:00, 15:00 and 19:00');
  expect(await stored()).toEqual({ kind: 'daily', times: ['07:00', '15:00', '19:00'], days: ['mon', 'tue', 'wed', 'thu', 'fri'] });
});

test('a quiet routine that answers NOTHING leaves no message', async ({ world }) => {
  const { runner, page } = await ready(world, 'qui', async (run, r) => {
    await end(r, run.run, 'NOTHING');
  });
  const dialog = await openRoutines(page);
  await dialog.getByRole('button', { name: 'New routine' }).click();
  await dialog.getByLabel('Title').fill('Inbox');
  await dialog.getByText('Every few minutes').click();
  await dialog.getByLabel('Minutes between runs').fill('30');
  await dialog.getByLabel('What the assistant does').fill('Look for mail that needs an answer today.');
  await expect(dialog.getByRole('switch', { name: 'Only tell me when there is something to say' })).toBeChecked();
  await dialog.getByRole('button', { name: 'Create routine' }).click();
  const row = dialog.locator('.routine-row');
  await expect(row.locator('.routine-schedule')).toContainText('Every 30 minutes');
  await row.getByRole('button', { name: 'Run Inbox now' }).click();
  const trigger = await runner.waitForTrigger('agent-run');
  expect(trigger.prompt).toMatch(/answer with the single word NOTHING/);
  await expect(row.locator('.routine-last')).toHaveText(/^Ran /);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  const panel = await openChat(page);
  await expect(panel.getByText('Ask about your day')).toBeVisible();
  await expect(panel.locator('.chat-msg, .chat-notice')).toHaveCount(0);
  const chat = await (await page.request.get('/api/chat?conversation=assistant')).json();
  expect(chat.messages).toEqual([]);
});

test('the time zone comes from the browser on first sign-in, and the account menu changes it', async ({ world }) => {
  const { page } = await ready(world, 'tz', async () => {}, { timezoneId: 'Asia/Tokyo' });
  await expect.poll(async () => (await (await page.request.get('/api/me')).json()).timezone).toBe('Asia/Tokyo');
  const item = await settingsEntry(page, /Time zone/);
  await expect(item.locator('.settings-entry-value')).toHaveText('Tokyo');
  await item.click();
  const dialog = page.getByRole('dialog', { name: 'Time zone' });
  await dialog.getByLabel('Time zone').selectOption('Europe/Berlin');
  // Chosen is saved, as everywhere in the settings: no button to press after it.
  await expect(dialog.getByRole('button', { name: 'Save' })).toHaveCount(0);
  await expect(dialog.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(item.locator('.settings-entry-value')).toHaveText('Berlin');
  expect((await (await page.request.get('/api/me')).json()).timezone).toBe('Europe/Berlin');
  const routines = await openRoutines(page);
  await expect(await openHint(routines, 'Routines')).toContainText('Times are in Europe/Berlin.');
});

test('at phone width the chat has both tabs, and the routines panel fits, with the card\'s actions in words as high as a finger', async ({ world }) => {
  const phone = { width: 390, height: 844 };
  const { page } = await ready(world, 'pho', async (run, r) => end(r, run.run, 'Hello.'), { viewport: phone, touch: true });
  const panel = await openChat(page);
  for (const name of ['Assistant', 'Builder']) await expect(panel.getByRole('tab', { name })).toBeVisible();
  const box = await panel.boundingBox();
  expect(box?.width).toBe(phone.width);
  const builder = await panel.getByRole('tab', { name: 'Builder' }).boundingBox();
  expect((builder?.x ?? 0) + (builder?.width ?? 0)).toBeLessThanOrEqual(phone.width);
  await panel.getByRole('button', { name: 'Back to the board' }).click();
  const dialog = await openRoutines(page);
  await dialog.getByRole('button', { name: 'New routine' }).click();
  await expect(dialog.getByLabel('Sunday')).toBeAttached();
  expect((await dialog.boundingBox())?.width).toBe(phone.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
  // Four times a day fit, and each can be removed.
  for (let i = 0; i < 3; i++) await dialog.getByRole('button', { name: 'Add a time' }).click();
  await expect(dialog.getByLabel(/^Time of day \d$/)).toHaveCount(4);
  for (const n of [1, 2, 3, 4]) {
    const box = await dialog.getByLabel(`Time of day ${n}`, { exact: true }).boundingBox();
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(phone.width);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
  await dialog.getByRole('button', { name: 'Remove 08:00' }).click();
  await expect(dialog.getByLabel(/^Time of day \d$/)).toHaveCount(3);
  await dialog.getByLabel('Title').fill('Today');
  await dialog.getByLabel('What the assistant does').fill('Sum up today.');
  await dialog.getByRole('button', { name: 'Create routine' }).click();
  await expect(dialog.locator('.routine-row .routine-schedule')).toContainText('Every day at 07:00, 09:00 and 10:00');
  const foot = dialog.locator('.routine-row .routine-foot').getByRole('button');
  await expect(foot).toHaveText(['Run now', 'Edit', 'Delete']);
  for (const button of await foot.all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);

  // Delete asks in words first, and a second press on the same spot deletes nothing.
  const row = dialog.locator('.routine-row');
  const question = row.getByRole('group', { name: 'Delete Today?' });
  await row.getByRole('button', { name: 'Delete Today' }).dblclick();
  await expect(question).toContainText('Delete “Today”? This cannot be undone. To stop it for a while, switch it off.');
  for (const button of await question.getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
  await question.getByRole('button', { name: 'Keep it' }).click();
  await expect(question).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Delete Today' })).toBeFocused();
  await row.getByRole('button', { name: 'Delete Today' }).click();
  await question.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(dialog.getByText('No routines yet')).toBeVisible();
});

// --- new things come into view, and a routine's report leaves a mark --------------------------------

const SIZES = [
  { width: 1440, height: 900, touch: false },
  { width: 390, height: 844, touch: true },
] as const;

/** A long answer: more lines than the chat shows at once. */
const LONG = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of a long answer.`).join('\n\n');

/** The person's own routine, allowed, that answers into the board's chat; its id. */
async function ownRoutine(page: Page, fields: Record<string, unknown> = {}): Promise<string> {
  const made = await page.request.fetch('/api/routines', {
    method: 'POST',
    headers: { origin: new URL(page.url()).origin, 'content-type': 'application/json' },
    data: JSON.stringify({ title: 'Briefing', prompt: 'Tell me about today.', schedule: { kind: 'daily', times: ['07:00'] }, quiet: false, ...fields }),
  });
  expect(made.status()).toBe(201);
  return ((await made.json()) as { id: string }).id;
}

/** Runs the routine now, once a run before it has ended. */
async function runNow(page: Page, id: string, origin = new URL(page.url()).origin) {
  await expect.poll(async () => (await page.request.fetch(`/api/routines/${id}/run`, { method: 'POST', headers: { origin } })).status()).toBe(202);
}

for (const size of SIZES) {
  test(`at ${size.width}: a card that arrives while the person is at the conversation's end comes whole into view with its buttons; scrolled up, nothing moves`, async ({ world }) => {
    const { page } = await ready(
      world,
      `view${size.width}`,
      async (run, r) => {
        if (run.origin === 'routine') return end(r, run.run, `A report.\n\n${LONG}`);
        if (/^Keep/.test(run.prompt ?? '')) {
          const routine = { title: 'Echo keeper', prompt: 'Keep the echo current.', schedule: { kind: 'every', minutes: 60 }, widget: 'echo' };
          expect((await r.asAgent(run, 'POST', '/api/routines', routine)).status).toBe(201);
          return end(r, run.run, 'I proposed a routine, Echo keeper.');
        }
        return end(r, run.run, LONG);
      },
      { viewport: { width: size.width, height: size.height }, touch: size.touch },
    );
    const routine = await ownRoutine(page);
    const panel = await openChat(page);
    const log = panel.locator('.chat-log');
    await panel.getByRole('tab', { name: 'Builder' }).click();
    await send(page, 'builder', 'Tell me a lot');
    await expect(panel.locator('.chat-msg[data-role="agent"]')).toHaveCount(1);
    await send(page, 'builder', 'Keep the echo current');
    const card = panel.getByRole('group', { name: 'Routine “Echo keeper”: waiting for you' });
    await expect(card).toBeVisible();
    // The whole card, Allow and Discard with it, stands in the conversation's view, above the composer.
    const inView = async () => {
      const l = (await log.boundingBox())!;
      const c = (await card.boundingBox())!;
      const buttons = [(await card.getByRole('button', { name: 'Allow' }).boundingBox())!, (await card.getByRole('button', { name: 'Discard' }).boundingBox())!];
      return c.y >= l.y - 1 && buttons.every((b) => b.y + b.height <= l.y + l.height + 1);
    };
    await expect.poll(inView, 'the new card whole in view').toBe(true);
    const composer = (await panel.locator('.chat-composer').boundingBox())!;
    const allow = (await card.getByRole('button', { name: 'Allow' }).boundingBox())!;
    expect(allow.y + allow.height).toBeLessThanOrEqual(composer.y);

    // In the board's chat the person scrolls up; a routine's report comes, and the view stays.
    await panel.getByRole('tab', { name: 'Assistant' }).click();
    await send(page, 'assistant', 'Tell me a lot');
    await expect(panel.locator('.chat-msg[data-role="agent"]')).toHaveCount(1);
    // Something new comes in the same moment, before the page has heard of the scrolling.
    await log.evaluate((el) => {
      el.scrollTo(0, 0);
      const late = document.createElement('p');
      el.append(late);
      setTimeout(() => late.remove(), 0);
    });
    await page.waitForTimeout(200);
    expect(await log.evaluate((el) => el.scrollTop)).toBe(0);
    await runNow(page, routine);
    await expect(panel.locator('.chat-msg[data-role="agent"]')).toHaveCount(2);
    await page.waitForTimeout(300);
    expect(await log.evaluate((el) => el.scrollTop)).toBe(0);
  });

  test(`at ${size.width}: a routine's report that arrives while the chat is closed puts the dot on Chat until its chat is opened, also after a reload, and one that arranged the board while no page was open too`, async ({ world }) => {
    const orders = [['weather', 'echo'], ['echo', 'weather']];
    const { page } = await ready(
      world,
      `dot${size.width}`,
      async (run, r) => {
        if (run.origin !== 'routine') return end(r, run.run, 'Hello.');
        const order = orders.shift();
        if (order) expect((await r.asAgent(run, 'PUT', `/api/workspace/runs/${run.run}/arrange`, { order })).status).toBe(200);
        return end(r, run.run, 'Your day: the dentist at 10:00.');
      },
      { viewport: { width: size.width, height: size.height }, touch: size.touch },
    );
    const origin = new URL(page.url()).origin;
    const chat = page.getByRole('navigation', { name: 'Board controls' }).getByRole('button', { name: /^Chat/ });
    const dot = chat.locator('.chat-button-dot');
    await expect(chat).toBeVisible();
    await expect(dot).toHaveCount(0);
    const routine = await ownRoutine(page, { arranges: true });
    await runNow(page, routine);
    await expect(chat).toHaveAccessibleName('Chat: A routine wrote to you');
    await expect(dot).toHaveAttribute('data-report', '');
    // It waits for the person: after a reload too.
    await page.reload();
    await expect(dot).toHaveAttribute('data-report', '');
    // Opened, it shows the report in the board's chat; closed again, the dot is gone, also after a reload.
    if (size.touch) await chat.tap();
    else await chat.click();
    const panel = page.getByRole('complementary', { name: 'Chat' });
    await expect(panel.locator('.chat-msg[data-routine] .chat-bubble')).toHaveText('Your day: the dentist at 10:00.');
    await page.getByRole('button', { name: size.touch ? 'Back to the board' : 'Close the chat' }).click();
    await expect(dot).toHaveCount(0);
    await page.reload();
    await expect(chat).toBeVisible();
    await expect(dot).toHaveCount(0);

    // No page open while it runs (and arranges the board): the board that loads afterwards marks it.
    const lastRun = async () => ((await (await page.request.get('/api/routines')).json()) as { routines: { lastRun: { at: string; ok: boolean | null } | null }[] }).routines[0]?.lastRun ?? null;
    const before = (await lastRun())?.at;
    await page.goto('about:blank');
    await runNow(page, routine, origin);
    await expect.poll(async () => ((run) => run !== null && run.at !== before && run.ok === true)(await lastRun())).toBe(true);
    await page.goto('/');
    await expect(dot).toHaveAttribute('data-report', '');
    if (size.touch) await chat.tap();
    else await chat.click();
    await expect(panel.locator('.chat-msg[data-routine]')).toHaveCount(2);
    await page.getByRole('button', { name: size.touch ? 'Back to the board' : 'Close the chat' }).click();
    await expect(dot).toHaveCount(0);
  });
}

test('the builder\'s composer hint fits on one line at 360 pixels, in English and in German', async ({ world }) => {
  const { page } = await ready(world, 'hint', async (run, r) => end(r, run.run, 'Hello.'), { viewport: { width: 360, height: 740 }, touch: true });
  const fits = (input: ReturnType<Page['getByRole']>) =>
    input.evaluate((el: HTMLTextAreaElement) => {
      const s = getComputedStyle(el);
      const pen = document.createElement('canvas').getContext('2d')!;
      pen.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
      return pen.measureText(el.placeholder).width <= el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
    });
  let panel = await openChat(page);
  await panel.getByRole('tab', { name: 'Builder' }).click();
  const english = panel.getByRole('textbox', { name: 'Message to the builder' });
  await expect(english).toHaveAttribute('placeholder', 'Ask the builder');
  expect(await fits(english)).toBe(true);
  expect((await page.request.fetch('/api/me', { method: 'PUT', headers: { origin: new URL(page.url()).origin }, data: { language: 'de' } })).status()).toBe(200);
  await page.reload();
  panel = page.getByRole('complementary', { name: 'Chat' });
  await panel.getByRole('tab', { name: 'Builder' }).tap();
  const german = panel.getByRole('textbox', { name: 'Nachricht an den Builder' });
  await expect(german).toHaveAttribute('placeholder', 'Frag den Builder');
  expect(await fits(german)).toBe(true);
});
