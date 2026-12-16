// The chats of tiles, end to end: under the assistant's tab a chip for the board's chat and one per
// tile chat; a tile chat is opened from the list of the board's tiles, has its own history, shows
// that it works and that something new came while another chat was shown; it is removed only after
// one question, and opened again it starts afresh. Routines report outside the board's chat: a
// tile's routine opens its chat by itself, the others gather in "Routines", where a reply works,
// reached from the routines panel too. With SHOTS_DIR set, the pictures of both.

import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { AgentState, FakeRunner, Trigger } from '../support/fake-runner.ts';
import { openSetting } from '../support/menu.ts';
import { expect, test } from '../support/server.ts';

const SHOTS = process.env.SHOTS_DIR;

async function shot(page: Page, name: string, target?: Locator) {
  if (!SHOTS) return;
  await (target ?? page).screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

test('a tile chat: opened from the list, its own history, marks while another chat shows, removed after one question, fresh when opened again', async ({ world }) => {
  const prompts: string[] = [];
  let hold: { wait: Promise<void>; open: () => void } | null = null;
  const { page, runner } = await world.user('tilechat', {
    name: 'Ada Example',
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      prompts.push(run.prompt ?? '');
      if (hold) await hold.wait;
      const text = `Answer ${prompts.length}`;
      await r.runEvents(run.run, [{ type: 'end', ok: true, text, error: null, commit: null, model: 'claude-opus' }]);
    },
  });
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  await page.goto('/');
  await page.getByRole('button', { name: 'Account: Ada Example' }).waitFor();
  const active = await page.request.fetch('/api/agents/active', {
    method: 'PUT',
    headers: { origin: new URL(page.url()).origin, 'content-type': 'application/json' },
    data: JSON.stringify({ agent: 'claude' }),
  });
  expect(active.status()).toBe(200);

  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  const chips = panel.getByRole('group', { name: 'Assistant chats' });
  const boardChip = chips.getByRole('button', { name: 'Board' });
  await expect(boardChip).toHaveAttribute('aria-pressed', 'true');

  // The board's assistant first, so that its history is there to tell apart.
  await page.getByLabel('Message to the assistant').fill('Plan my day');
  await page.getByLabel('Message to the assistant').press('Enter');
  await expect(panel.locator('.chat-msg[data-role="agent"]')).toHaveText(/Answer 1/);

  // Opening the chat of a tile: the list holds the board's tiles by their titles.
  const add = chips.getByRole('combobox', { name: 'Open a chat for one tile' });
  await expect(add.locator('option')).toHaveText(['+ Tile chat…', 'Echo', 'Version', 'Weather', 'Linker']);
  await add.selectOption({ label: 'Weather' });
  const weatherChip = chips.getByRole('button', { name: 'Weather' });
  await expect(weatherChip).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByText('Ask about Weather').first()).toBeVisible();
  await expect(panel.locator('.chat-msg')).toHaveCount(0);
  await expect(add.locator('option')).toHaveText(['+ Tile chat…', 'Echo', 'Version', 'Linker']);

  // Its own history; its run names the tile.
  hold = gate();
  const input = page.getByLabel('Message in the chat of Weather');
  await input.fill('Will it rain?');
  await input.press('Enter');
  await expect(panel.locator('.chat-msg[data-role="user"]')).toHaveText(/Will it rain\?/);
  await expect.poll(() => prompts.length).toBe(2);
  expect(prompts[1]).toContain('named "Weather"');
  expect(prompts[1]).toContain('Will it rain?');

  // While it works, its chip says so from the board's chat; its answer leaves a dot there.
  await boardChip.click();
  await expect(panel.locator('.chat-msg[data-role="user"]')).toHaveText(/Plan my day/);
  await expect(weatherChip.getByLabel('working')).toBeVisible();
  hold.open();
  hold = null;
  await expect(weatherChip.getByLabel('working')).toHaveCount(0);
  await expect(weatherChip.getByLabel('new')).toBeVisible();
  await weatherChip.click();
  await expect(weatherChip.getByLabel('new')).toHaveCount(0);
  await expect(panel.locator('.chat-msg[data-role="agent"]')).toHaveText(/Answer 2/);

  // Removing is in the menu beside the chips, not a row of its own; it asks first, in one sentence,
  // with the focus on Keep, and Keep keeps it and gives the focus back to the menu's button.
  await expect(panel.getByRole('button', { name: 'Remove this tile chat' })).toHaveCount(0);
  const more = panel.getByRole('button', { name: 'More for the chat of Weather' });
  await more.click();
  await expect(page.getByRole('menu', { name: 'More for the chat of Weather' }).getByRole('menuitem')).toHaveText(['Remove this tile chat']);
  await page.getByRole('menuitem', { name: 'Remove this tile chat' }).click();
  const question = panel.getByRole('group', { name: 'Remove this tile chat?' });
  await expect(question).toContainText('Remove the chat of Weather? Its messages here, its waiting and running answers and its agent session end.');
  await expect(question.getByRole('button', { name: 'Keep' })).toBeFocused();
  await question.getByRole('button', { name: 'Keep' }).click();
  await expect(question).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(weatherChip).toBeVisible();
  // The menu by the keyboard: Escape closes it and leaves the focus on its button.
  await more.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Remove this tile chat' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu', { name: 'More for the chat of Weather' })).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(panel).toBeVisible();
  await more.click();
  await page.getByRole('menuitem', { name: 'Remove this tile chat' }).click();
  await question.getByRole('button', { name: 'Remove' }).click();
  await expect(weatherChip).toHaveCount(0);
  await expect(boardChip).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('.chat-msg[data-role="agent"]')).toHaveText(/Answer 1/);

  // Opened again, it starts afresh, and so it is after a reload.
  await add.selectOption({ label: 'Weather' });
  await expect(weatherChip).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByText('Ask about Weather').first()).toBeVisible();
  await expect(panel.locator('.chat-msg')).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: 'Chat' }).click();
  await expect(chips.getByRole('button', { name: 'Weather' })).toBeVisible();
});

test('an opened tile\'s sheet has the dock, and its chat is the tile\'s own when it has one, else the assistant\'s of the board', async ({ world }) => {
  const { page, runner } = await world.user('fullchat', { name: 'Ada Example' });
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  await page.goto('/');
  await page.getByRole('button', { name: 'Account: Ada Example' }).waitFor();
  const origin = new URL(page.url()).origin;
  expect((await page.request.fetch('/api/agents/active', { method: 'PUT', headers: { origin }, data: { agent: 'claude' } })).status()).toBe(200);
  expect((await page.request.fetch('/api/chat/tiles', { method: 'POST', headers: { origin }, data: { widget: 'weather', title: 'Weather' } })).status()).toBeLessThan(300);

  // A tile with a chat of its own: the dock opens that chat.
  await page.goto('/widget/weather');
  const dock = page.getByRole('navigation', { name: 'Board controls' });
  await dock.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  const chips = panel.getByRole('group', { name: 'Assistant chats' });
  await expect(chips.getByRole('button', { name: 'Weather' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Message in the chat of Weather')).toBeVisible();
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await expect(panel).toHaveCount(0);
  await expect(dock.getByRole('button', { name: 'Chat' })).toBeFocused();

  // A tile without one: the board's assistant, also after the builder was shown last.
  await page.goto('/widget/version');
  await dock.getByRole('button', { name: 'Chat' }).click();
  await panel.getByRole('tab', { name: 'Builder' }).click();
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await dock.getByRole('button', { name: 'Chat' }).click();
  await expect(panel.getByRole('tab', { name: 'Assistant' })).toHaveAttribute('aria-selected', 'true');
  await expect(chips.getByRole('button', { name: 'Board' })).toHaveAttribute('aria-pressed', 'true');
  // The way back to the board is the sheet's close button.
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^Close / }).click();
  await expect(page).toHaveURL(/\/$/);
});

test('routines report outside the board’s chat: a tile’s routine opens its chat, the others gather in “Routines”, where a reply works', async ({ world }) => {
  const prompts: string[] = [];
  const { page, runner } = await world.user('rtchat', {
    name: 'Ada Example',
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      const text = run.routine
        ? run.routine.quiet
          ? 'NOTHING'
          : run.routine.title === 'Weather check'
            ? 'Rain from 15:00: take an umbrella.'
            : 'Good morning. A dentist appointment at 10:00, and the parcel arrives today.'
        : 'Leave at 09:30 for the dentist; the parcel can wait at the door.';
      if (!run.routine) prompts.push(run.prompt ?? '');
      await r.runEvents(run.run, [{ type: 'end', ok: true, text, error: null, commit: null }]);
    },
  });
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  await page.goto('/');
  await page.getByRole('button', { name: 'Account: Ada Example' }).waitFor();
  const origin = new URL(page.url()).origin;
  const call = (method: string, url: string, data?: unknown) => page.request.fetch(url, { method, headers: { origin }, ...(data ? { data } : {}) });
  expect((await call('PUT', '/api/agents/active', { agent: 'claude' })).status()).toBe(200);
  const every = { kind: 'every', minutes: 60 };
  const made = async (body: Record<string, unknown>) => ((await (await call('POST', '/api/routines', { prompt: 'Look.', schedule: every, ...body })).json()) as { id: string }).id;
  const quiet = await made({ title: 'Echo watch', widget: 'echo', quiet: true });
  const weather = await made({ title: 'Weather check', widget: 'weather', quiet: false });
  const morning = await made({ title: 'Morning', quiet: false });
  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  const chips = panel.getByRole('group', { name: 'Assistant chats' });
  await expect(chips.locator('.chat-tile-chip')).toHaveText([/^Board/]);
  // One after another: a routine's run starts while no other one goes.
  for (const id of [quiet, weather, morning]) {
    expect((await call('POST', `/api/routines/${id}/run`)).status()).toBe(202);
    await expect.poll(async () => ((await (await call('GET', '/api/routines')).json()) as { routines: { id: string; lastRun: { ok: boolean | null } | null }[] }).routines.find((r) => r.id === id)?.lastRun?.ok).toBe(true);
  }

  // The board's chat holds none of it; "Routines" and the tile chat of Weather came, with something new; the quiet one opened none.
  await expect(chips.getByRole('button', { name: 'Board' })).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('.chat-msg')).toHaveCount(0);
  const routinesChip = chips.locator('.chat-tile-chip[data-conversation="routines"]');
  const weatherChip = chips.locator('.chat-tile-chip[data-conversation="assistant:weather"]');
  await expect(chips.locator('.chat-tile-chip')).toHaveText([/^Board/, /^Routines/, /^Weather/]);
  await expect(routinesChip.getByLabel('new')).toBeVisible();
  await expect(weatherChip.getByLabel('new')).toBeVisible();

  // The tile chat its routine opened.
  await weatherChip.click();
  await expect(panel.locator('.chat-msg[data-role="agent"][data-routine] .chat-routine')).toHaveText('Weather check');
  await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble')).toHaveText('Rain from 15:00: take an umbrella.');
  await shot(page, 'routines-chat-tile-chat', panel);

  // "Routines": the report, and a reply there, which goes to the agent as typed.
  await routinesChip.click();
  await expect(routinesChip).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('.chat-msg[data-role="agent"][data-routine] .chat-routine')).toHaveText('Morning');
  const input = page.getByLabel('Message about the routines’ reports');
  await expect(input).toHaveAttribute('placeholder', 'Answer a report');
  await input.fill('When do I have to leave?');
  await input.press('Enter');
  await expect(panel.locator('.chat-msg[data-role="agent"]').last()).toContainText('Leave at 09:30');
  expect(prompts).toEqual(['When do I have to leave?']);
  await shot(page, 'routines-chat-routines', panel);
  await chips.getByRole('button', { name: 'Board' }).click();
  await expect(panel.locator('.chat-msg')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close the chat' }).click();

  // The routines panel says where reports appear, and opens "Routines".
  const dialog = await openSetting(page, 'Routines');
  await expect(dialog.getByTestId('routines-where')).toContainText('never in the board’s chat');
  await dialog.getByRole('button', { name: 'Open “Routines”' }).click();
  await expect(routinesChip).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('dialog.settings-dialog')).toHaveCount(0);

  // Removed after one question; the next report brings it back.
  await panel.getByRole('button', { name: 'More for the routines’ conversation' }).click();
  await page.getByRole('menuitem', { name: 'Remove the routines’ conversation' }).click();
  await panel.getByRole('group', { name: 'Remove the routines’ conversation?' }).getByRole('button', { name: 'Remove' }).click();
  await expect(routinesChip).toHaveCount(0);
  await expect(chips.getByRole('button', { name: 'Board' })).toHaveAttribute('aria-pressed', 'true');
  expect((await call('POST', `/api/routines/${morning}/run`)).status()).toBe(202);
  await expect(routinesChip).toBeVisible();
});
