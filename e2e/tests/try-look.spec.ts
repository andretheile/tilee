// A look the builder made, tried before it is kept: its card under the answer, the line that stays in
// sight while the board shows it, "Use this look" and "Back", with the suite's stand-in agent. Trying
// is one page's own: nothing is sent, a second browser sees nothing of it, and leaving the page ends
// it. With SHOTS_DIR set, pictures.

import path from 'node:path';
import type { Page } from '@playwright/test';
import { DEFAULT_THEME, themeBase } from '../../shell/src/shared/theme.ts';
import { ownLook } from '../looks/board.ts';
import type { AgentState, FakeRunner, Trigger } from '../support/fake-runner.ts';
import type { ServerHub } from '../support/hub.ts';
import { openSetting, tapArea } from '../support/menu.ts';
import { apiCall, boardFiles, expect, test } from '../support/server.ts';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };
const SHOTS = process.env.SHOTS_DIR;

const COOKBOOK = { light: '#f3e9d7', darker: '#e6d6b8' };
const HARBOUR = '#cfe6e6';

const files = () => ({ ...boardFiles(1), 'theme.json': JSON.stringify({ ...DEFAULT_THEME, mode: 'light' }) });
const text = (name: string) => ownLook(name).files[`looks/${name}.json`]!;

const variable = (page: Page, name: string) => page.evaluate((key) => getComputedStyle(document.documentElement).getPropertyValue(key).trim(), name);
const pageColour = (page: Page) => () => variable(page, '--board-bg');

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}

/** The stand-in builder: a cookbook, the same one darker, one nobody can read, or three to choose from. */
async function build(run: Trigger & { run: string }, r: FakeRunner): Promise<void> {
  const prompt = run.prompt ?? '';
  const made: Record<string, string> = prompt.includes('three')
    ? { cookbook: text('cookbook'), harbour: text('harbour'), kiosk: text('kiosk') }
    : prompt.includes('darker')
      ? { cookbook: text('cookbook').replace(COOKBOOK.light, COOKBOOK.darker) }
      : prompt.includes('black on black')
        ? { night: text('cookbook').replace(COOKBOOK.light, '#1c130d') }
        : { cookbook: text('cookbook') };
  const commit = await r.commit(prompt, { ...r.draft, ...Object.fromEntries(Object.entries(made).map(([name, look]) => [`looks/${name}.json`, look])) });
  await r.runEvents(run.run, [{ type: 'end', ok: true, text: `Done: ${prompt}`, error: null, commit: commit.sha, looks: Object.keys(made) }]);
}

async function withBuilder(page: Page, runner: FakeRunner, server: ServerHub) {
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  expect(await apiCall(page, server, 'PUT', '/api/agents/active', { agent: 'claude' })).toBe(200);
}

const ask = async (page: Page, label: string, request: string) => {
  const input = page.getByRole('textbox', { name: label });
  await input.fill(request);
  await input.press('Enter');
};

test('a look is tried on the board, on this page only, and kept or given back; a later answer about it changes what is worn', async ({ world, server }) => {
  const { page, runner } = await world.user('trylook', { files, viewport: { width: 1440, height: 900 }, onRun: build });
  await withBuilder(page, runner, server);
  await page.goto('/?chat=builder');
  const chat = page.getByRole('complementary', { name: 'Chat' });
  const strip = page.locator('.trying-look');
  const plain = await variable(page, '--board-bg');
  const edits = () => runner.received.filter((t) => t.type === 'board-edit').length;
  const other = await page.context().newPage();
  await other.goto('/');

  await ask(page, 'Message to the builder', 'A look like an old cookbook');
  const card = chat.getByRole('group', { name: 'Old cookbook' });
  await expect(card.locator('.style-sample')).toHaveCount(2);
  await expect.poll(pageColour(page)).toBe(plain);
  await shot(page, 'try-card');

  // Trying it: at once, with the line that says so and the focus where it was, and nothing is sent.
  await card.getByRole('button', { name: 'Try it: Old cookbook' }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(pageColour(page)).toBe(COOKBOOK.light);
  await expect(strip).toHaveRole('status');
  await expect(strip).toContainText('You are trying “Old cookbook”.');
  await expect(card.getByRole('button', { name: 'Back' })).toBeFocused();
  await shot(page, 'try-desk');
  // Beside the chat, over no part of it, on every page of the board.
  const [line, panel] = [(await strip.boundingBox())!, (await chat.boundingBox())!];
  expect(line.x + line.width).toBeLessThanOrEqual(panel.x);
  // Another page of the same person has its own look.
  expect(await variable(other, '--board-bg')).toBe(plain);

  // Back, from the card and from the line; and leaving the page is "Back" too.
  await page.keyboard.press('Enter');
  await expect(strip).toHaveCount(0);
  await expect.poll(pageColour(page)).toBe(plain);
  await card.getByRole('button', { name: 'Try it' }).click();
  await strip.getByRole('button', { name: 'Back' }).click();
  await expect.poll(pageColour(page)).toBe(plain);
  await card.getByRole('button', { name: 'Try it' }).click();
  await expect(strip).toBeVisible();
  await page.reload();
  await expect(card).toBeVisible();
  await expect(strip).toHaveCount(0);
  await expect.poll(pageColour(page)).toBe(plain);
  expect(edits()).toBe(0);

  // A look that is being tried changes with the answer that changes it, and its card moves there.
  await card.getByRole('button', { name: 'Try it' }).click();
  await ask(page, 'Message to the builder', 'A bit darker');
  await expect.poll(pageColour(page)).toBe(COOKBOOK.darker);
  await expect(card).toHaveCount(1);
  await expect(chat.locator('.chat-proposals:has(.chat-look)')).toHaveCount(1);

  // Keeping it: the board's look from now on, for every page.
  await strip.getByRole('button', { name: 'Use this look' }).click();
  const chosen = await runner.waitForTrigger('board-edit', (t) => t.theme?.look === 'cookbook');
  expect(chosen.theme).toEqual({ ...themeBase('day'), mode: 'light', look: 'cookbook', background: { kind: 'none' } });
  await expect(strip).toHaveCount(0);
  await expect(card).toContainText('Your board has this look.');
  await expect(card.getByRole('button')).toHaveCount(0);
  await expect.poll(pageColour(other)).toBe(COOKBOOK.darker);

  // Worn, it follows the builder without a question.
  await ask(page, 'Message to the builder', 'As it was at first');
  await expect.poll(pageColour(page)).toBe(COOKBOOK.light);
});

test('three looks to choose from are three cards, one after another on the board; one nobody could read has none', async ({ world, server }) => {
  const { page, runner } = await world.user('threelooks', { files, viewport: { width: 1440, height: 900 }, onRun: build });
  await withBuilder(page, runner, server);
  await page.goto('/?chat=builder');
  const chat = page.getByRole('complementary', { name: 'Chat' });
  const strip = page.locator('.trying-look');
  await ask(page, 'Message to the builder', 'Give me three to choose from');
  const titles = chat.locator('.chat-look > .chat-copy-title');
  await expect(titles).toHaveCount(3);
  await chat.getByRole('button', { name: 'Try it: Old cookbook' }).click();
  await expect.poll(pageColour(page)).toBe(COOKBOOK.light);
  await chat.getByRole('button', { name: 'Try it: Harbour' }).click();
  await expect.poll(pageColour(page)).toBe(HARBOUR);
  await expect(strip).toContainText('You are trying “Harbour”.');
  await expect(chat.locator('.chat-look').getByRole('button', { name: 'Back' })).toHaveCount(1);

  // On the board's other pages the line stays, and the settings of the look end the trying: they show what the board has.
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await shot(page, 'try-desk-dock');
  await page.evaluate(() => document.querySelector<HTMLAnchorElement>('a[href="/shared"]')?.click());
  const dialog = await openSetting(page, 'Look');
  await expect(strip).toHaveCount(0);
  await expect(dialog.getByRole('radio', { name: /^Coloured tiles:/ })).toBeChecked();

  await page.goto('/?chat=builder');
  const answered = page.waitForResponse(async (response) => response.url().endsWith('/api/board') && (await response.text()).includes('looks/night.json'));
  await ask(page, 'Message to the builder', 'Something black on black');
  await expect(chat.getByText('Done: Something black on black')).toBeVisible();
  // The board has the file by now, and says why nobody can wear it.
  await answered;
  await expect(titles).toHaveText(['Old cookbook', 'Harbour', 'Kiosk']);
});

test('on a phone the chat closes for the look, and the line stands over the board and covers nothing of it, in German too', async ({ world, server }) => {
  const { page, runner } = await world.user('tryphone', { files, viewport: { width: 360, height: 740 }, touch: true, onRun: build });
  await withBuilder(page, runner, server);
  expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  await page.goto('/?chat=builder');
  const chat = page.getByRole('complementary', { name: 'Chat' });
  const strip = page.locator('.trying-look');
  await ask(page, 'Nachricht an den Builder', 'Ein Look wie ein altes Kochbuch');
  const card = chat.getByRole('group', { name: 'Altes Kochbuch' });
  const attempt = card.getByRole('button', { name: 'Ausprobieren: Altes Kochbuch' });
  const tap = await tapArea(attempt);
  expect(Math.min(tap.width, tap.height)).toBeGreaterThanOrEqual(44);
  await shot(page, 'try-phone-card');
  await attempt.tap();
  await expect(chat).toHaveCount(0);
  await expect.poll(pageColour(page)).toBe(COOKBOOK.light);
  await expect(strip).toContainText('Du probierst „Altes Kochbuch“ aus.');
  await shot(page, 'try-phone');
  const [line, board] = [(await strip.boundingBox())!, (await page.locator('.page').boundingBox())!];
  expect(line.y).toBe(0);
  expect(board.y).toBeGreaterThanOrEqual(line.y + line.height);
  expect(line.height).toBeLessThanOrEqual(120);
  for (const button of await strip.getByRole('button').all()) {
    const { width, height } = await tapArea(button);
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  // Scrolled down it is in sight still.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect.poll(async () => (await strip.boundingBox())!.y).toBe(0);
  await strip.getByRole('button', { name: 'Diesen Look nehmen' }).tap();
  await runner.waitForTrigger('board-edit', (t) => t.theme?.look === 'cookbook');
  await expect(strip).toHaveCount(0);
  await expect.poll(pageColour(page)).toBe(COOKBOOK.light);
});

test('the settings lead to the builder, with the request begun in the chat', async ({ world, server }) => {
  const { page, runner } = await world.user('asklook', { files, viewport: { width: 1440, height: 900 }, onRun: build });
  await withBuilder(page, runner, server);
  await page.goto('/settings/look');
  await page.getByRole('button', { name: 'Make a look with the builder' }).scrollIntoViewIfNeeded();
  await shot(page, 'try-settings');
  await page.getByRole('button', { name: 'Make a look with the builder' }).click();
  await expect(page.locator('.settings-dialog')).toHaveCount(0);
  const input = page.getByRole('textbox', { name: 'Message to the builder' });
  await expect(input).toHaveValue('Make me a look for my board: ');
  await expect(input).toBeFocused();
});
