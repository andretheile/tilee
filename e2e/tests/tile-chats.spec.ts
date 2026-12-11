// The chats of tiles, end to end: under the assistant's tab a chip for the board's chat and one per
// tile chat; a tile chat is opened from the list of the board's tiles, has its own history, shows
// that it works and that something new came while another chat was shown; it is removed only after
// one question, and opened again it starts afresh.

import type { AgentState, FakeRunner, Trigger } from '../support/fake-runner.ts';
import { expect, test } from '../support/server.ts';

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

  // Removing asks first, in one sentence; Keep keeps it.
  await panel.getByRole('button', { name: 'Remove this tile chat' }).click();
  const question = panel.getByRole('group', { name: 'Remove this tile chat?' });
  await expect(question).toContainText('Remove the chat of Weather? Its messages here, its waiting and running answers and its agent session end.');
  await question.getByRole('button', { name: 'Keep' }).click();
  await expect(question).toHaveCount(0);
  await expect(weatherChip).toBeVisible();
  await panel.getByRole('button', { name: 'Remove this tile chat' }).click();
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
