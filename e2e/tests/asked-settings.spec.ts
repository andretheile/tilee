// What an agent asks its person for in the settings, on the page: a card with the changes it proposes, a
// field for a key, a button to a page there, and a change of a routine. Nothing changes before the press; a
// press sets exactly what the card shows. A key's value goes encrypted to where the tile's script runs and
// is nowhere else, least of all in the chat. An answer's own text makes none of this.
//
// With SHOTS_DIR set, the tests leave pictures there (desktop and 390 px wide).

import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { FakeRunner, Trigger } from '../support/fake-runner.ts';
import { G } from '../support/german.ts';
import { noticeOf, openNotices, settingsWindow } from '../support/menu.ts';
import { openChat, sideways } from '../support/page.ts';
import { apiCall, boardFiles, claudeReady, expect, test, type World } from '../support/server.ts';
import { allFiles, recordTraffic } from '../support/traffic.ts';

const SHOTS = process.env.SHOTS_DIR;
async function shot(target: Page | Locator, name: string) {
  if (SHOTS) await target.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}

type Run = Trigger & { run: string };
/** What the agent of a test does when it is asked with a text that has these words: its commands' requests, then its answer. */
type Plays = Record<string, { asks?: [path: string, body: unknown, status?: number][]; says: string }>;

const WEATHER = JSON.stringify({ version: 1, title: 'Weather', size: { w: 4, h: 2 }, refresh: { command: './refresh.mjs', every: '15m', secrets: ['WEATHER_API_KEY'] } });

/** A person whose AI answers, with a tile whose script needs a key. */
async function asking(world: World, prefix: string, plays: Plays) {
  const onRun = async (run: Run, runner: FakeRunner) => {
    const [, play] = Object.entries(plays).find(([words]) => String(run.prompt).includes(words)) ?? [];
    for (const [to, body, status = 201] of play?.asks ?? []) {
      const { status: got, body: answer } = await runner.asAgent(run, 'POST', to.replace(':run', run.run), body);
      expect(got, JSON.stringify(answer)).toBe(status);
    }
    await runner.runEvents(run.run, [{ type: 'end', ok: true, text: play?.says ?? 'Done.', error: null, commit: null }]);
  };
  return claudeReady(world, prefix, { files: () => ({ ...boardFiles(1), 'widgets/weather/widget.json': WEATHER }), onRun });
}

async function say(page: Page, text: string, label = 'Message to the assistant') {
  const input = page.getByLabel(label);
  await input.fill(text);
  await input.press('Enter');
}

const get = async (page: Page, at: string) => (await page.request.get(at)).json();
const SETTINGS = '/api/workspace/runs/:run/settings';

test('changes of the settings wait for a press, which sets exactly what the card shows', async ({ world, server }) => {
  const { page } = await asking(world, 'askset', {
    'Speak German': { asks: [[SETTINGS, { set: { language: 'de', 'model.assistant': 'sonnet' } }]], says: 'You can switch both below.' },
    'think harder': { asks: [[SETTINGS, { set: { 'thinking.assistant': 'high', timezone: 'Europe/Vienna' } }]], says: 'I suggest this.' },
    'No, think less': { asks: [[SETTINGS, { set: { 'thinking.assistant': 'low' } }]], says: 'Then this.' },
  });
  const panel = await openChat(page);

  await say(page, 'Please think harder');
  const first = panel.getByTestId('asked-settings').first();
  await expect(first.locator('[data-field="thinking.assistant"]')).toHaveText('Thinking level of the assistantDefault → high');
  await expect(first.locator('[data-field="timezone"] dd')).toContainText('→ Vienna');
  // A newer one takes its place where it is about the same setting, and a no is a no.
  await say(page, 'No, think less');
  await expect(first.locator('[data-field]')).toHaveCount(1);
  await expect(first.locator('[data-field="timezone"]')).toBeVisible();
  const second = panel.getByTestId('asked-settings').nth(1);
  await second.getByRole('button', { name: 'No' }).click();
  await expect(second).toHaveText('Not changed: Thinking level of the assistant');
  await first.getByRole('button', { name: 'No' }).click();
  await expect(first).toHaveText('Not changed: Time zone');

  await say(page, 'Speak German, and use a faster model');
  const card = panel.getByTestId('asked-settings').nth(2);
  await expect(card.locator('[data-field="language"]')).toHaveText('LanguageEnglish → Deutsch');
  await expect(card.locator('[data-field="model.assistant"]')).toHaveText('Model of the assistantDefault → sonnet');
  await shot(panel, 'settings-desktop-light');
  // Nothing of it is so yet, and the bell says that it waits.
  const models = async () => (await get(page, '/api/agents/models')).settings.claude.assistant;
  expect(await models()).toEqual({ model: null, effort: null });
  const waiting = noticeOf(await openNotices(page), 'settings-proposal');
  await expect(waiting.locator('.notice-title')).toHaveText('Allow this change to your settings?');
  await expect(waiting.locator('.notice-sentence')).toHaveText('Language and Model of the assistant');
  await waiting.getByRole('button', { name: 'Look at it' }).click();
  await expect(card).toBeInViewport();

  await card.getByRole('button', { name: 'Change' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(card.getByRole('status')).toHaveText('Sprache: Deutsch und Modell des Assistenten: sonnet');
  expect(await models()).toEqual({ model: 'sonnet', effort: null });
  expect(await get(page, '/api/me')).toMatchObject({ language: 'de' });
  expect((await get(page, '/api/me')).timezone).not.toBe('Europe/Vienna');
  // It stays so after a reload, and the bell is quiet.
  await page.reload();
  await expect(page.getByTestId('asked-settings').nth(2)).toHaveAttribute('data-became', 'set');
  await expect(page.getByTestId('asked-settings').nth(2).getByRole('button')).toHaveCount(0);
  expect((await get(page, '/api/notices')).notices.filter(({ kind }: { kind: string }) => kind === 'settings-proposal')).toEqual([]);
  expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'en' })).toBe(200);
});

test('a change of the settings can be taken back where it was allowed', async ({ world }) => {
  const { page } = await asking(world, 'askundo', {
    'think harder': { asks: [[SETTINGS, { set: { 'thinking.assistant': 'high', timezone: 'Europe/Vienna' } }]], says: 'I suggest this.' },
  });
  const panel = await openChat(page);
  const zone = (await get(page, '/api/me')).timezone;
  await say(page, 'Please think harder');
  const card = panel.getByTestId('asked-settings');
  await card.getByRole('button', { name: 'Change' }).click();
  await expect(card.getByRole('status')).toHaveText('Time zone: Vienna and Thinking level of the assistant: high');
  await card.getByRole('button', { name: 'Undo' }).click();
  await expect(card).toHaveText('Not changed: Time zone and Thinking level of the assistant');
  expect((await get(page, '/api/agents/models')).settings.claude.assistant).toEqual({ model: null, effort: null });
  expect((await get(page, '/api/me')).timezone).toBe(zone);
});

test('a key is typed into a field of the page and is nowhere in the chat', async ({ world, server }) => {
  const VALUE = 'TEST-ONLY-made-up-api-key-5b91d0e7c4a2';
  const FAKE = '<form><input type="password" aria-label="Value of WEATHER_API_KEY"><button>Set</button></form>';
  const { page, runner } = await asking(world, 'askkey', {
    'set up the weather': { asks: [[SETTINGS, { key: 'WEATHER_API_KEY' }]], says: 'It needs the key of the weather service.' },
    'my bank': { asks: [[SETTINGS, { key: 'BANK_PASSWORD' }, 404]], says: FAKE },
    'new key': { asks: [[SETTINGS, { key: 'WEATHER_API_KEY' }]], says: 'The service refused the old one.' },
  });
  const traffic = await recordTraffic(page);
  await page.goto('/');
  const panel = await openChat(page);

  // A key that no tile names gets no field, and what an answer writes is text.
  await say(page, 'Log in to my bank');
  await expect(panel.locator('.chat-msg[data-role="agent"]').last()).toContainText('<form><input type="password"');
  await expect(panel.locator('input[type="password"]')).toHaveCount(0);

  await say(page, 'Please set up the weather');
  const card = panel.getByTestId('asked-key').first();
  await expect(card).toContainText('The key WEATHER_API_KEY for Weather');
  await expect(card).toContainText('This is encrypted in your browser. Even the server can’t read it, and nobody can look at it here again.');
  // It stands on the page itself, in no tile's frame.
  const field = page.mainFrame().getByLabel('Value of WEATHER_API_KEY');
  await expect(field).toHaveAttribute('type', 'password');
  await shot(panel, 'key-desktop-light');
  await field.fill(VALUE);
  await card.getByRole('button', { name: 'Set' }).click();
  await expect(card).toHaveText('WEATHER_API_KEY is stored.');
  expect(runner.secrets.get('WEATHER_API_KEY')?.value).toBe(VALUE);

  // Asked for again, it is replaced, in the newest answer alone.
  await say(page, 'I have a new key');
  await expect(panel.getByTestId('asked-key')).toHaveCount(2);
  await expect(panel.getByTestId('asked-key').nth(1).getByRole('button', { name: 'Replace' })).toBeVisible();
  await expect(panel.locator('input[type="password"]')).toHaveCount(1);

  // One request carried anything of it, encrypted, and none of the chat's.
  const carrying = traffic.requests.filter((request) => request.body.includes('ciphertext'));
  expect(carrying.map((request) => `${request.method} ${new URL(request.url).pathname}`)).toEqual(['PUT /api/secrets/WEATHER_API_KEY']);
  for (const text of [...traffic.requests.map((request) => `${request.url} ${request.body}`), ...traffic.responses, ...(await traffic.events())]) expect(text).not.toContain(VALUE);
  expect(JSON.stringify(await get(page, '/api/chat?conversation=assistant'))).not.toContain(VALUE);
  expect(server.output()).not.toContain(VALUE);
  for (const file of allFiles(server.dataDir)) expect(fs.readFileSync(file).includes(Buffer.from(VALUE)), file).toBe(false);
});

test('what the person decides alone is a page of the settings, which a button opens', async ({ world }) => {
  const { page } = await asking(world, 'askpage', {
    'more internet': { asks: [[SETTINGS, { open: 'models-and-internet' }], [SETTINGS, { set: { 'internet.assistant': 'open' } }, 400], [SETTINGS, { open: 'accounts' }, 400]], says: 'You choose how much of the internet I have.' },
  });
  const panel = await openChat(page);
  await say(page, 'Give yourself more internet');
  const pages = panel.getByTestId('asked-pages');
  await expect(pages.getByRole('button')).toHaveText(['Open Your AI']);
  await pages.getByRole('button').click();
  await expect(settingsWindow(page)).toHaveAccessibleName('Your AI');
  await expect(settingsWindow(page).getByRole('heading', { name: 'Internet', exact: true })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/settings/models-and-internet');
});

test('a routine goes on as it is until the person says yes to its change', async ({ world, server }) => {
  const plays: Plays = {};
  const { page } = await asking(world, 'askroutine', plays);
  const origin = new URL(page.url()).origin;
  const made = await page.request.post('/api/routines', { headers: { origin }, data: { title: 'Morning', prompt: 'Read the weather.', schedule: { kind: 'daily', times: ['07:00'] } } });
  const { id } = (await made.json()) as { id: string };
  const change = `/api/routines/${id}/change`;
  plays['at six'] = { asks: [[change, { schedule: { kind: 'daily', times: ['06:00'] } }, 200]], says: 'It would start at six.' };
  plays['and my calendar'] = { asks: [[change, { prompt: 'Read the weather and the calendar.' }, 200]], says: 'It would read both.' };
  const routine = async () => (await get(page, '/api/routines')).routines[0];

  const panel = await openChat(page);
  await say(page, 'Start the morning at six');
  const card = panel.getByTestId('routine-change');
  await expect(card.locator('.routine-proposal-head')).toHaveText('The routine Morning would change:');
  await expect(card.locator('[data-field="schedule"]')).toContainText('06:00');
  await shot(panel, 'routine-desktop-light');
  expect(await routine()).toMatchObject({ approved: true, schedule: { times: ['07:00'] } });
  await card.getByRole('button', { name: 'Change' }).click();
  await expect(card).toHaveCount(0);
  await expect(panel.locator('.routine-proposal[data-state="allowed"]')).toContainText('You allowed the routine Morning');
  expect(await routine()).toMatchObject({ approved: true, schedule: { times: ['06:00'] } });

  await say(page, 'Read the weather and my calendar');
  await expect(card.locator('[data-field="prompt"] pre')).toHaveText(['Read the weather.', 'Read the weather and the calendar.']);
  // The bell leads to the same card in the settings.
  await noticeOf(await openNotices(page), 'routine-change').getByRole('button', { name: 'Look at it' }).click();
  const there = settingsWindow(page).getByTestId('routine-change');
  await there.getByRole('button', { name: 'No' }).click();
  await expect(there).toHaveCount(0);
  expect(await routine()).toMatchObject({ approved: true, prompt: 'Read the weather.' });
  expect(await apiCall(page, server, 'DELETE', `/api/routines/${id}`)).toBe(200);
});

test('in German at a phone’s width', async ({ world, server }) => {
  const { page } = await asking(world, 'askphone', {
    Benachrichtige: { asks: [[SETTINGS, { set: { timezone: 'Europe/Vienna', 'thinking.assistant': 'high' } }], [SETTINGS, { key: 'WEATHER_API_KEY' }], [SETTINGS, { open: 'messages' }]], says: 'Das kannst du hier entscheiden.' },
  });
  expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole('button', { name: G('Chat') }).click();
  await say(page, 'Benachrichtige mich, bitte', G('Message to the assistant'));
  const panel = page.getByRole('complementary', { name: G('Chat') });
  await expect(panel.getByTestId('asked-settings')).toContainText('Denkstufe des Assistenten');
  await expect(panel.getByTestId('asked-key')).toContainText('Der Schlüssel WEATHER_API_KEY für Weather');
  await expect(panel.getByTestId('asked-pages').getByRole('button')).toHaveText(['Mitteilungen öffnen']);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await shot(page, 'phone-dark-de');
});
