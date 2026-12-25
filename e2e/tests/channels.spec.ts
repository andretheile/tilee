// Where I am told, end to end: a hub that polls the stand-in for Telegram's API
// (e2e/api/support/telegram-stand-in.ts, started here, never Telegram), the fake runner answering the runs.
// Settings shows what passes through Telegram before anything is switched on, a code to pair with,
// then the chat as paired; a message written on Telegram becomes a run whose answer goes back there
// and stands on the board with the message marked; a question about a tile answered there with a press, and
// its switch; and unpairing, in the page.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STAND_IN_TOKEN, TelegramStandIn } from '../api/support/telegram-stand-in.ts';
import type { AgentState, FakeRunner, Trigger } from '../support/fake-runner.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { readHint, tileMenuEntry } from '../support/menu.ts';
import { apiCall, boardFiles, expect, test as base } from '../support/server.ts';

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
  await expect(dialog.getByRole('heading', { name: 'Notifications', exact: true })).toBeVisible();
  const part = dialog.getByTestId('telegram-channel');
  // Before anything is switched on: what passes through Telegram, what is sent, how it stops.
  await expect(part).toHaveAttribute('data-state', 'unpaired');
  const said = await readHint(part, 'Telegram');
  expect(said).toContain('passes through Telegram’s servers');
  expect(said).toContain('Unpair here to switch it off');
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
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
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

test('a question about a tile comes to the paired chat with a button per answer, one press answers it, and a switch keeps questions away', async ({ world, server, telegram }) => {
  const mira = await world.user('qm', { name: 'Mira Example' });
  await mira.page.goto('/');
  const ref = `@${mira.handle}/echo`;
  const theo = await world.user('qt', { name: 'Theo Example', files: () => ({ ...boardFiles(1), 'board.json': JSON.stringify({ version: 1, title: 'Board', pinned: [{ widget: ref, x: 0, y: 0, w: 4, h: 4 }] }) }) });
  expect(await apiCall(mira.page, server, 'PUT', `/api/shares/echo/people/${theo.handle}`, { access: 'view' })).toBe(200);
  await theo.page.goto('/settings/messages');
  const part = theo.page.locator('dialog.settings-dialog').getByTestId('telegram-channel');
  await part.getByRole('button', { name: 'Pair with Telegram' }).click();
  const chat = 424_242_077;
  telegram.text(chat, (await part.getByTestId('pairing-code').textContent())!.trim());
  await expect(part).toHaveAttribute('data-state', 'paired');
  expect(await readHint(part, 'Telegram')).toContain('questions from people you share tiles with');
  const asks = part.getByRole('switch', { name: 'Questions from people I share tiles with' });
  await expect(asks).toBeChecked();

  const people = (await (await mira.page.request.get(`/api/asks/${mira.handle}/echo/people`)).json()).people as { id: string }[];
  const ask = (text: string) => apiCall(mira.page, server, 'POST', '/api/asks', { owner: mira.handle, widget: 'echo', text, answers: ['Yes', 'No'], need: 1, until: null, people: people.map(({ id }) => id) });
  expect(await ask('Who can drive on Saturday?')).toBe(201);
  const strip = theo.page.locator('.tile').getByTestId('tile-ask');
  await theo.page.goto('/');
  await expect(strip).toContainText('Who can drive on Saturday?');
  const message = await telegram.waitFor(() => telegram.to(chat).find((m) => m.text.includes('Mira Example asks: Who can drive on Saturday?')));
  expect(message.buttons.flat().map((button) => button.text)).toEqual(['Yes', 'No']);
  telegram.press(chat, message, 'Yes');
  await expect(strip).toHaveCount(0);
  await expect.poll(() => message.text).toContain('Your answer: Yes. This is settled.');

  await theo.page.goto('/settings/messages');
  await asks.click();
  await expect(asks).not.toBeChecked();
  expect(await ask('And on Sunday?')).toBe(201);
  await theo.page.goto('/');
  await expect(strip).toContainText('And on Sunday?');
  expect(telegram.to(chat).some((m) => m.text.includes('Sunday'))).toBe(false);
});

test('a tile’s lines to the phone: the switch in its menu, offered once Telegram is paired, on and off', async ({ world, server, telegram }) => {
  const files = boardFiles(1);
  const { page } = await world.user('ph', {
    name: 'Pia Example',
    // The calm look, with a tile as a person would have it.
    files: () => ({ ...files, 'theme.json': JSON.stringify({ version: 1, mode: 'light', style: 'calm' }), 'widgets/echo/widget.json': JSON.stringify({ version: 1, title: 'Sourdough', size: { w: 4, h: 2 } }) }),
  });
  await page.goto('/');
  const tile = page.locator('.tile[data-widget="echo"]');
  await expect(tile).toBeVisible();
  // Not paired: no switch.
  await expect(await tileMenuEntry(tile, 'Also send its Today lines to my phone', { role: 'menuitemcheckbox' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  const res = await page.request.post(`${server.url}/api/channels/telegram/pairing`, { headers: { origin: server.url } });
  expect(res.status()).toBe(201);
  const chat = 424_242_002;
  telegram.text(chat, ((await res.json()) as { code: string }).code);
  await expect.poll(() => telegram.to(chat).map((m) => m.text).join('\n')).toContain('paired with @');

  // Paired: the switch is there, off, right after Share; on, it shows a check, also after a reload.
  const entry = () => tileMenuEntry(tile, 'Also send its Today lines to my phone', { role: 'menuitemcheckbox' });
  await expect(await entry()).toHaveAttribute('aria-checked', 'false');
  const order = await page.locator('.tile-menu-popover [data-entry]').evaluateAll((els) => els.map((el) => el.getAttribute('data-entry')));
  expect(order.indexOf('phone')).toBe(order.indexOf('share') + 1);
  await (await entry()).click();
  await expect.poll(async () => ((await (await page.request.get(`${server.url}/api/board`)).json()) as { phone?: { on: string[] } }).phone?.on).toEqual(['echo']);
  await page.reload();
  await expect(tile).toBeVisible();
  const on = await entry();
  await expect(on).toHaveAttribute('aria-checked', 'true');
  await expect(on.locator('.menu-item-check')).toBeVisible();
  // A picture for a person to look at, only when PHONE_PICTURE names a file.
  const picture = process.env.PHONE_PICTURE;
  if (picture) {
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1440, height: 900 });
    await entry();
    await page.screenshot({ path: picture, animations: 'disabled' });
  }
  await (await entry()).click();
  await expect.poll(async () => ((await (await page.request.get(`${server.url}/api/board`)).json()) as { phone?: { on: string[] } }).phone?.on).toEqual([]);
  expect(await apiCall(page, server, 'PUT', '/api/tile-phone/nothing')).toBe(404);
});
