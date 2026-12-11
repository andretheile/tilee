// Where I am told, end to end: a hub that polls the stand-in for Telegram's API
// (hub/test/telegram-stand-in.ts, started here, never Telegram), the fake runner answering the runs.
// Settings shows what passes through Telegram before anything is switched on, a code to pair with,
// then the chat as paired; a message written on Telegram becomes a run whose answer goes back there
// and stands on the board with the message marked; and unpairing, in the page.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STAND_IN_TOKEN, TelegramStandIn } from '../../hub/test/telegram-stand-in.ts';
import type { AgentState, FakeRunner, Trigger } from '../support/fake-runner.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { apiCall, expect, test as base } from '../support/server.ts';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

const test = base.extend<object, { telegram: TelegramStandIn; server: ServerHub }>({
  telegram: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const standIn = await TelegramStandIn.start();
      await use(standIn);
      await standIn.close();
    },
    { scope: 'worker' },
  ],
  server: [
    async ({ telegram }, use) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-e2e-telegram-'));
      const tokenFile = path.join(dir, 'telegram-token');
      fs.writeFileSync(tokenFile, STAND_IN_TOKEN, { mode: 0o600 });
      const { hub, stop } = await startServerHub({ APP_NAME: 'Tilee', TELEGRAM_TOKEN_FILE: tokenFile, TELEGRAM_API_URL: telegram.url });
      await use(hub);
      await stop();
      fs.rmSync(dir, { recursive: true, force: true });
    },
    { scope: 'worker' },
  ],
});

test('pairing in Settings, a message from Telegram answered there and shown on the board with its mark, and unpairing', async ({ world, server, telegram }) => {
  const { page, runner } = await world.user('tg', {
    name: 'Tom Example',
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'Pong from your board.', error: null, commit: null }]);
    },
  });
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  await page.goto('/settings/messages');
  expect(await apiCall(page, server, 'PUT', '/api/agents/active', { agent: 'claude' })).toBe(200);
  const dialog = page.locator('dialog.settings-dialog');
  await expect(dialog.getByRole('heading', { name: 'Messages outside the board' })).toBeVisible();
  const part = dialog.getByTestId('telegram-channel');
  // Before anything is switched on: what passes through Telegram, what is sent, how it stops.
  await expect(part).toHaveAttribute('data-state', 'unpaired');
  await expect(part).toContainText('passes through Telegram’s servers');
  await expect(part).toContainText('Unpair here to switch it off');
  await part.getByRole('button', { name: 'Pair with Telegram' }).click();
  await expect(part).toHaveAttribute('data-state', 'pairing');
  const code = (await part.getByTestId('pairing-code').textContent())!.trim();
  expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  await expect(part.getByRole('link', { name: 'Open the chat in Telegram' })).toHaveAttribute('href', `https://t.me/tilee_test_bot?start=${code.replace(/-/g, '')}`);

  const chat = 424_242_001;
  telegram.text(chat, code);
  await expect(part).toHaveAttribute('data-state', 'paired');
  await expect(part.getByTestId('pairing-code')).toHaveCount(0);
  await expect.poll(() => telegram.to(chat).map((m) => m.text).join('\n')).toContain('paired with @');

  telegram.text(chat, 'Ping from my phone');
  await expect.poll(() => telegram.to(chat).map((m) => m.text)).toContain('Pong from your board.');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await panel.getByRole('tab', { name: 'Assistant' }).click();
  const mine = panel.locator('.chat-msg[data-role="user"]').filter({ hasText: 'Ping from my phone' });
  await expect(mine.getByTestId('chat-via')).toHaveText('Written on Telegram');
  await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble').last()).toHaveText('Pong from your board.');

  // Unpairing: the chat is a stranger again.
  await page.goto('/settings/messages');
  const again = page.locator('dialog.settings-dialog').getByTestId('telegram-channel');
  await again.getByRole('button', { name: 'Unpair' }).click();
  await again.getByRole('group', { name: 'Unpair Telegram?' }).getByRole('button', { name: 'Unpair' }).click();
  await expect(again).toHaveAttribute('data-state', 'unpaired');
  telegram.text(chat, 'Still there?');
  await expect.poll(() => telegram.to(chat).at(-1)?.text ?? '').toContain('this bot answers only people who paired it');
});
