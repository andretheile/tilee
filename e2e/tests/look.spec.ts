// The look of the board and the model settings and chat commands, end to end, with the fake runner
// writing what the page sends into its "repo".

import path from 'node:path';
import type { Page } from '@playwright/test';
import { MODEL_NAME_MAX } from '../../shell/src/rules/model-names.ts';
import { DEFAULT_THEME, hexToRgb, resolveTheme, themeBase, tileTokens, worstTileColour } from '../../shell/src/shared/theme.ts';
import { THEME_STYLES } from '../../shell/src/shared/theme-file.ts';
import type { AgentState, FakeRunner, Trigger } from '../support/fake-runner.ts';
import { ROOT } from '../support/hub.ts';
import { readPng } from '../support/png.ts';
import { boardFiles, expect, frame, test, type UserOptions, type World } from '../support/server.ts';
import { adjustLook, chooseInMenu, openSetting, readHint, workspaceOffline } from '../support/menu.ts';

// A gradient with soft circles, 1600 by 1000, drawn on a canvas and written by Chrome's JPEG encoder.
const PICTURE = path.join(ROOT, 'e2e', 'fixtures', 'background.jpg');

const agent = (change: Partial<AgentState> = {}): AgentState => ({
  installed: true,
  version: '2.1.326',
  signedIn: true,
  method: 'subscription',
  expiresAt: null,
  detail: '',
  ...change,
});

type OnRun = (run: Trigger & { run: string }, runner: FakeRunner) => Promise<void>;

/** A user with the board open, the workspace connected and Claude Code chosen. */
async function ready(world: World, prefix: string, options: UserOptions & { onRun?: OnRun } = {}) {
  const user = await world.user(prefix, { name: 'Ada Example', ...options });
  await user.runner.connect();
  await user.runner.reportAgents({ claude: agent() });
  const { page } = user;
  await page.goto('/');
  await page.getByRole('button', { name: 'Account: Ada Example' }).waitFor();
  await expect(frame(page, 'echo').locator('#value')).toBeAttached();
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

async function openSettings(page: Page, tab: 'Look' | 'AI' = 'Look') {
  const dialog = await openSetting(page, tab === 'Look' ? 'Look' : 'Models');
  await expect(dialog).toBeVisible();
  return dialog;
}

const CALM = themeBase('day');

/** A CSS variable as the widget's own document sees it. */
function widgetVariable(page: Page, widget: string, name: string): Promise<string> {
  return frame(page, widget)
    .locator('html')
    .evaluate((html, variable) => getComputedStyle(html).getPropertyValue(variable).trim(), name);
}

test('a style and an accent show at once on the board and in a widget, and reach the runner; Neon is dark first and glows', async ({ world }) => {
  const { page, runner } = await ready(world, 'sty');
  const dialog = await openSettings(page);
  await adjustLook(dialog, 'Calm');
  // Every style is offered, as a look or as a variant of Calm, Soft and Neon too. "Calm" is both.
  await expect(dialog.getByRole('radiogroup', { name: /^(Choose a look|Version)$/ }).getByRole('radio')).toHaveCount(THEME_STYLES.length + 1);
  await dialog.getByRole('radio', { name: /^Neon/ }).click();
  // The preview: before anything is sent.
  await expect(page.locator('html')).toHaveAttribute('data-style', 'neon');
  await dialog.getByRole('radio', { name: 'Accent #d9468f' }).click();

  // Neon is dark first; the accent is the shade that reads on its tiles.
  const expected = resolveTheme({ ...themeBase('neon'), accent: '#d9468f' }, false);
  expect(expected.mode).toBe('dark');
  await expect.poll(() => widgetVariable(page, 'echo', '--board-accent')).toBe(expected.accent);
  await expect.poll(() => widgetVariable(page, 'echo', '--board-surface')).toBe(expected.surface);
  expect(await widgetVariable(page, 'echo', '--board-glow')).toBe(expected.glow);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--board-bg').trim())).toBe(expected.bg);

  // 600 ms after the last change it goes to the workspace, which writes and commits theme.json.
  const trigger = await runner.waitForTrigger('board-edit', (t) => t.theme?.accent === '#d9468f');
  expect(trigger.theme).toEqual({ ...themeBase('neon'), accent: '#d9468f' });
  await expect.poll(() => JSON.parse(runner.draft['theme.json'] ?? '{}')).toEqual(trigger.theme);
  await expect.poll(() => runner.head?.message).toBe('Change the look of the board');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  // It is the board's own look now, also after a reload; Back to the defaults is the standard look, written out.
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-style', 'neon');
  const again = await openSettings(page);
  await expect((await adjustLook(again, 'Calm')).getByRole('radio', { name: /^Neon/ })).toHaveAttribute('aria-checked', 'true');
  await again.getByRole('button', { name: 'Back to the defaults' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-style', DEFAULT_THEME.style);
  const back = await runner.waitForTrigger('board-edit', (t) => t.theme?.style === DEFAULT_THEME.style);
  expect(back.theme).toEqual(DEFAULT_THEME);
  await expect(page.locator('.board-backdrop')).toHaveCount(0);
  const standard = resolveTheme(DEFAULT_THEME, false);
  // The tile has a colour of its own in it, and what is pressed there is in its ink.
  await expect.poll(() => widgetVariable(page, 'echo', '--board-accent')).toBe(tileTokens(standard, 'echo').accent);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--board-bg').trim())).toBe(standard.bg);
});

test('the looks are cards and what belongs to the chosen one alone waits in a fold: the keyboard chooses nothing on its way, a variant brings its own accent, and what is behind the tiles stays', async ({ world }) => {
  const theme = { ...CALM, accent: '#1d5a3b', background: { kind: 'gradient', preset: 'moss', dim: 0.2 } };
  const { page, runner } = await ready(world, 'adjust', { files: () => ({ ...boardFiles(1), 'theme.json': JSON.stringify(theme) }) });
  const dialog = await openSettings(page);
  const cards = (name: string) => dialog.getByRole('radiogroup', { name, exact: true }).getByRole('radio');
  const names = (name: string) => cards(name).evaluateAll((all) => all.map((card) => card.getAttribute('aria-label')!.split(':')[0]));
  expect(await names('Choose a look')).toEqual(['Coloured tiles', 'Calm', 'Glazed tiles', 'Tear-off calendar', 'One line each', 'Terminal', 'Contrast']);
  await expect(cards('Choose a look').filter({ hasText: 'Calm' })).toBeChecked();
  await expect(cards('Version').first()).toBeHidden();
  const adjust = await adjustLook(dialog, 'Calm');
  expect(await names('Version')).toEqual(['Calm', 'First version', 'Atelier', 'Clean', 'Paper', 'Soft', 'Neon']);

  // Tab goes from card to card and chooses nothing on the way: the accent is still the person's.
  await cards('Choose a look').filter({ hasText: 'Calm' }).focus();
  for (const next of ['Glazed tiles', 'Tear-off calendar', 'One line each', 'Terminal', 'Contrast']) {
    await page.keyboard.press('Tab');
    await expect(cards('Choose a look').filter({ hasText: next })).toBeFocused();
  }
  await cards('Version').first().focus();
  for (const next of ['First version', 'Atelier', 'Clean', 'Paper']) {
    await page.keyboard.press('Tab');
    await expect(cards('Version').filter({ hasText: next })).toBeFocused();
  }
  await expect(page.locator('html')).not.toHaveAttribute('data-variant');
  await expect(adjust.getByRole('radio', { name: 'Accent #1d5a3b' })).toBeChecked();
  // A press on the look that shows changes nothing either.
  await cards('Choose a look').filter({ hasText: 'Calm' }).click();
  await expect(adjust.getByRole('radio', { name: 'Accent #1d5a3b' })).toBeChecked();

  await cards('Version').filter({ hasText: 'Paper' }).focus();
  await page.keyboard.press('Space');
  await expect(page.locator('html')).toHaveAttribute('data-variant', 'paper');
  await expect(page.locator('html')).toHaveAttribute('data-style', 'day');
  await expect(cards('Version').filter({ hasText: 'Paper' })).toBeChecked();
  const trigger = await runner.waitForTrigger('board-edit', (t) => t.theme?.variant === 'paper');
  expect(trigger.theme).toEqual({ ...CALM, variant: 'paper', background: theme.background });
  const paper = resolveTheme(themeBase('paper'), false);
  await expect.poll(() => widgetVariable(page, 'echo', '--board-surface')).toBe(paper.surface);
  await expect.poll(() => widgetVariable(page, 'echo', '--board-accent')).toBe(paper.accent);

  // The way back to the look as it is.
  await adjust.getByRole('button', { name: 'Undo the adjustments' }).click();
  const back = await runner.waitForTrigger('board-edit', (t) => t.theme !== undefined && t.theme.variant === undefined && t.id !== trigger.id);
  expect(back.theme).toEqual({ ...CALM, background: theme.background });
  await expect(adjust.getByRole('button', { name: 'Undo the adjustments' })).toBeDisabled();
});

test('a board with a style from before the looks stays as it was, and the settings show it as Calm with that variant; Today and the chat move, and back it is the same file', async ({ world }) => {
  const old = { ...themeBase('paper'), mode: 'light' as const, accent: '#1d5a3b' };
  const { page, runner } = await ready(world, 'before', { viewport: { width: 1440, height: 900 }, files: () => ({ ...boardFiles(1), 'theme.json': JSON.stringify(old) }) });
  const today = page.locator('section.today');
  const floating = page.locator('.board-dock .chat-button');
  const inBar = page.locator('.board-bar .chat-button');
  await expect(page.locator('html')).toHaveAttribute('data-style', 'paper');
  await expect(floating).toBeVisible();
  await expect(inBar).toHaveCount(0);
  await expect(today.locator('.today-headline')).toHaveCount(0);

  const dialog = await openSettings(page);
  await expect(dialog.getByRole('radio', { name: /^Calm:/ })).toBeChecked();
  const adjust = await adjustLook(dialog, 'Calm');
  await expect(adjust.getByRole('radio', { name: 'Paper' })).toBeChecked();
  const place = (group: string, name: string) => adjust.getByRole('radiogroup', { name: group, exact: true }).getByRole('radio', { name });
  await expect(place('Today', 'On a card')).toBeChecked();
  await expect(place('Chat button', 'Floating')).toBeChecked();

  // The chat into the bar: the style is the one the board has.
  const move = (to: string) => adjust.getByText(to, { exact: true }).click();
  await move('At the top');
  await expect(inBar).toBeVisible();
  await expect(floating).toHaveCount(0);
  const moved = await runner.waitForTrigger('board-edit', (t) => t.theme?.chat === 'bar');
  expect(moved.theme).toEqual({ ...old, chat: 'bar' });
  // Today as the headline: Calm's order of the page in Paper's colours, and the accent stays.
  await move('As a headline');
  await expect(today.locator('.today-headline')).toBeVisible();
  const headline = await runner.waitForTrigger('board-edit', (t) => t.theme?.style === 'day');
  expect(headline.theme).toEqual({ ...old, style: 'day', variant: 'paper' });
  await expect.poll(() => widgetVariable(page, 'echo', '--board-accent')).toBe(resolveTheme(old, false).accent);

  await move('On a card');
  await move('Floating');
  await expect(floating).toBeVisible();
  await expect(today.locator('.today-headline')).toHaveCount(0);
  await expect.poll(() => JSON.parse(runner.draft['theme.json'] ?? '{}')).toEqual(old);
});

test('Calm itself takes Today on a card and a floating chat', async ({ world }) => {
  const { page, runner } = await ready(world, 'layout', { viewport: { width: 1440, height: 900 }, files: () => ({ ...boardFiles(1), 'theme.json': JSON.stringify(CALM) }) });
  await expect(page.locator('section.today .today-headline')).toBeVisible();
  const dialog = await openSettings(page);
  const adjust = await adjustLook(dialog, 'Calm');
  await adjust.getByText('On a card', { exact: true }).click();
  await adjust.getByText('Floating', { exact: true }).click();
  const trigger = await runner.waitForTrigger('board-edit', (t) => t.theme?.chat === 'float');
  expect(trigger.theme).toEqual({ ...CALM, today: 'card', chat: 'float' });
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.reload();
  await expect(page.locator('.board-dock .chat-button')).toBeVisible();
  await expect(page.locator('.board-bar .chat-button')).toHaveCount(0);
  await expect(page.locator('section.today')).toBeVisible();
  await expect(page.locator('section.today .today-headline')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-style', 'day');
});

test('a colour plate is one of the list, reaches the widget as its colours and never as its name; a chosen style is written out, Clean too', async ({ world }) => {
  const { page, runner } = await ready(world, 'plate');
  await page.emulateMedia({ colorScheme: 'light' });
  const dialog = await openSettings(page);
  const plates = (await adjustLook(dialog, 'Calm')).getByRole('radiogroup', { name: 'Colour plate' }).getByRole('radio');
  await expect(plates).toHaveText(["From the look", 'Travertine', 'Alabaster', 'Linen', 'Sage', 'Slate', 'Clay']);
  await dialog.getByRole('radio', { name: /^Paper/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-style', 'paper');
  await plates.filter({ hasText: 'Sage' }).click();
  const expected = resolveTheme({ ...themeBase('paper'), palette: 'sage' }, false);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--board-bg').trim())).toBe(expected.bg);
  await expect.poll(() => widgetVariable(page, 'echo', '--board-surface')).toBe(expected.surface);
  await expect.poll(() => widgetVariable(page, 'echo', '--board-bg')).toBe(expected.bg);
  // What the widget has of the look: the tokens of before, never the plate's name.
  const seen = await frame(page, 'echo').locator('html').evaluate(() => JSON.stringify((window as unknown as { board: { theme: object } }).board.theme));
  expect(seen).not.toContain('sage');
  expect(Object.keys(JSON.parse(seen) as object)).not.toContain('palette');
  const plated = await runner.waitForTrigger('board-edit', (t) => t.theme?.palette === 'sage');
  expect(plated.theme).toEqual({ ...themeBase('paper'), palette: 'sage' });

  // Choosing a style starts from its own palette, and the style is written out, Clean included, so that
  // a later change of the standard look does not change this board.
  await dialog.getByRole('radio', { name: /^Clean/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-style', 'clean');
  const clean = await runner.waitForTrigger('board-edit', (t) => t.theme?.style === 'clean');
  expect(clean.theme).toEqual(themeBase('clean'));
  await expect.poll(() => JSON.parse(runner.draft['theme.json'] ?? '{}').style).toBe('clean');
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--board-bg').trim())).toBe('#f5f5f2');
});

test('a background picture goes up, shows behind translucent tiles that stay readable, and comes off', async ({ world, server }) => {
  const { page, runner } = await ready(world, 'pic');
  await page.emulateMedia({ colorScheme: 'light' });
  const dialog = await openSettings(page);
  await dialog.getByLabel('Picture to upload').setInputFiles(PICTURE);
  await expect(dialog.getByRole('radio', { name: 'Your picture' })).toHaveAttribute('aria-checked', 'true');

  const backdrop = page.locator('.board-backdrop[data-kind="image"]');
  await expect(backdrop).toBeAttached();
  const image = await backdrop.evaluate((el) => getComputedStyle(el).backgroundImage);
  const url = /url\("(.+)"\)/.exec(image)?.[1] ?? '';
  expect(url.startsWith(`${server.widgetOrigin}/a/`)).toBe(true);
  // The browser loads it under the shell's policy, from the widget origin.
  expect(await page.evaluate((src) => new Promise((done) => {
    const img = new Image();
    img.onload = () => done(img.naturalWidth);
    img.onerror = () => done(-1);
    img.src = src;
  }), url)).toBe(1600);

  await dialog.getByRole('slider', { name: 'Tiles' }).fill('0.6');
  await expect(page.locator('html')).toHaveAttribute('data-translucent', '');
  const trigger = await runner.waitForTrigger('board-edit', (t) => (t.theme?.tileOpacity as number) === 0.6);
  expect(trigger.theme).toMatchObject({ background: { kind: 'image' }, tileOpacity: 0.6 });

  // The widget paints no surface of its own over the tile, and never sees the picture or its address.
  await expect.poll(() => widgetVariable(page, 'echo', '--board-surface')).toBe('transparent');
  expect(await frame(page, 'echo').locator('html').evaluate((html) => html.outerHTML.includes('/a/'))).toBe(false);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  // Measured: over a black picture a tile is never darker than the colour its text is made for.
  await page.addStyleTag({ content: '.board-backdrop { background: #000 !important; filter: none !important } .board-backdrop::after { opacity: 0 !important }' });
  const bar = (await page.locator('[data-zone="pinned"][data-widget="version"] .tile-bar').boundingBox())!;
  await page.mouse.move(0, 0);
  await page.waitForTimeout(300);
  const shot = readPng(await page.screenshot({ clip: { x: bar.x + bar.width - 50, y: bar.y + 6, width: 20, height: 10 } }));
  const [r, g, b] = shot.at(10, 5);
  const expectedRgb = hexToRgb(worstTileColour(resolveTheme(themeBase('atelier'), false).surface, 0.6, 'light')).map((c) => Math.round(c * 255));
  [r, g, b].forEach((channel, idx) => expect(Math.abs(channel - expectedRgb[idx]!)).toBeLessThanOrEqual(6));

  // Removed: no picture, no background, and the board says so to the runner.
  const look = await openSettings(page);
  await look.getByRole('button', { name: 'Remove picture' }).click();
  await expect(look.getByRole('radio', { name: 'None' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('.board-backdrop')).toHaveCount(0);
  await expect(page.locator('html')).not.toHaveAttribute('data-translucent', '');
  expect((await (await page.request.get('/api/assets')).json()).background).toBeNull();
  await runner.waitForTrigger('board-edit', (t) => (t.theme?.background as { kind: string } | undefined)?.kind === 'none' && t.id !== trigger.id);
});

test('the sign-in page shows the standard look whole, on a light and on a dark system', async ({ page }) => {
  const standard = resolveTheme(DEFAULT_THEME, false);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    const root = page.locator('html');
    await expect(root).toHaveAttribute('data-style', DEFAULT_THEME.style);
    await expect(root).toHaveAttribute('data-mode', 'light');
    await expect(page.locator('.board-backdrop')).toHaveCount(0);
    const shown = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      const title = getComputedStyle(document.querySelector('.auth-title')!);
      const body = getComputedStyle(document.body);
      return { bg: style.getPropertyValue('--board-bg').trim(), accent: style.getPropertyValue('--board-accent').trim(), radius: style.getPropertyValue('--board-radius').trim(), titleFont: title.fontFamily === body.fontFamily };
    });
    // The title in the style's own font, not atelier's display serif.
    expect(shown).toEqual({ bg: standard.bg, accent: standard.accent, radius: `${standard.radius}px`, titleFont: true });
  }
});

test('the help and the legal texts opened directly show the standard look; the help reached from a board keeps the board\'s look', async ({ world }) => {
  const standard = resolveTheme(DEFAULT_THEME, false);
  const shown = (page: Page) =>
    page.evaluate(() => {
      const root = document.documentElement;
      return { style: root.dataset.style, mode: root.dataset.mode, bg: getComputedStyle(root).getPropertyValue('--board-bg').trim() };
    });
  const stranger = await world.anonymous();
  await stranger.emulateMedia({ colorScheme: 'dark' });
  for (const address of ['/privacy', '/help']) {
    await stranger.goto(address);
    await expect(stranger.getByRole('heading', { level: 1 })).toBeVisible();
    await expect.poll(() => shown(stranger)).toEqual({ style: DEFAULT_THEME.style, mode: 'light', bg: standard.bg });
    await expect(stranger.locator('.board-backdrop')).toHaveCount(0);
  }

  // A dark atelier board on a dark system: the help reached from its menu keeps that look.
  const user = await world.user('helplook', { files: () => ({ ...boardFiles(1), 'theme.json': JSON.stringify({ version: 1, mode: 'dark', style: 'atelier' }) }) });
  await user.runner.connect();
  const { page } = user;
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-style', 'atelier');
  const board = await shown(page);
  await page.locator('.account-button').click();
  await chooseInMenu(page, 'Help');
  await expect(page.getByTestId('help')).toHaveAttribute('data-loaded', '');
  expect(await shown(page)).toEqual({ style: 'atelier', mode: 'dark', bg: board.bg });
  await expect(page.locator('.board-backdrop')).toHaveCount(0);
  // Reloaded, no board's look is there: the standard.
  await page.reload();
  await expect(page.getByTestId('help')).toHaveAttribute('data-loaded', '');
  await expect.poll(() => shown(page)).toEqual({ style: DEFAULT_THEME.style, mode: 'light', bg: standard.bg });
});

test('the look says why it cannot change while the workspace is offline', async ({ world }) => {
  const { page, runner } = await ready(world, 'off');
  await runner.disconnect();
  await workspaceOffline(page, true);
  const dialog = await openSettings(page);
  await expect(dialog.getByText(/Your AI is offline, so the look can’t be changed now/)).toBeVisible();
  await expect((await adjustLook(dialog, 'Calm')).getByRole('radio', { name: /^Soft/ })).toBeDisabled();
  // The agent settings live in the hub and still work.
  await openSetting(dialog.page(), 'Models');
  await expect(dialog.getByLabel('Model for Builder')).toBeEnabled();
});

test('a model chosen in the settings and with /model reaches the trigger, and the answer names its model', async ({ world }) => {
  const { page, runner } = await ready(world, 'mod', {
    onRun: async (run, r) => {
      const ignored = run.effort === 'max';
      await r.runEvents(run.run, [
        { type: 'end', ok: true, text: `Answered by ${run.model}.`, error: null, commit: null, model: `claude-${run.model}`, ...(ignored ? { effortIgnored: true as const } : {}) },
      ]);
    },
  });
  const dialog = await openSettings(page, 'AI');
  expect(await readHint(dialog, 'Models')).toMatch(/A larger model and a higher thinking level use up more/);
  const builderModel = dialog.getByLabel('Model for Builder');
  await expect(builderModel).toHaveAttribute('placeholder', 'default: opus');
  await expect(dialog.getByLabel('Model for Routines')).toHaveAttribute('placeholder', 'default: haiku');
  await builderModel.fill('sonnet');
  await builderModel.press('Enter');
  await dialog.getByLabel('Thinking level for Builder').selectOption('max');
  await expect
    .poll(async () => (await (await page.request.get('/api/agents/models')).json()).settings.claude.builder)
    .toEqual({ model: 'sonnet', effort: 'max' });
  await expect(dialog.locator('.model-row[data-kind="builder"] .model-status')).toHaveText('Saved.');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await panel.getByRole('tab', { name: 'Builder' }).click();
  const input = page.getByLabel('Message to the builder');
  await input.fill('Make the clock bigger');
  await input.press('Enter');
  expect(await runner.waitForTrigger('agent-run', (t) => t.mode === 'builder')).toMatchObject({ model: 'sonnet', effort: 'max' });
  await expect(panel.locator('.chat-msg[data-role="agent"] .chat-model')).toHaveText('claude-sonnet');
  await expect(panel.locator('.chat-notice[data-notice="model"]')).toContainText('did not accept the thinking level “max”');

  // In the assistant's tab: typing "/" offers the six commands (`/web` among them); /model changes that conversation only.
  await panel.getByRole('tab', { name: 'Assistant' }).click();
  const ask = page.getByLabel('Message to the assistant');
  await ask.fill('/');
  const commands = panel.getByRole('listbox', { name: 'Chat commands' });
  await expect(commands.locator('code')).toHaveText(['/model <name>', '/effort <level>', '/web off|search|sites|open', '/new', '/stop', '/help']);
  await commands.getByRole('button', { name: /^\/model/ }).click();
  await expect(ask).toHaveValue('/model ');
  await ask.pressSequentially('haiku');
  await ask.press('Enter');
  await expect(panel.locator('.chat-notice[data-notice="command"] p').last()).toHaveText('The assistant now uses “haiku”. A larger model uses more of your allowance.');
  await ask.fill('/effort ultra');
  await ask.press('Enter');
  await expect(panel.locator('.chat-notice[data-notice="command"] p').last()).toHaveText('“ultra” is not a thinking level of Claude. Levels: low, medium, high, xhigh, max.');
  await ask.fill('What is on today?');
  await ask.press('Enter');
  expect(await runner.waitForTrigger('agent-run', (t) => t.mode === 'assistant')).toMatchObject({ model: 'haiku', effort: null });
  expect(runner.received.filter((t) => t.type === 'agent-run')).toHaveLength(2);

  // Anything else that starts with "/" goes to the agent as it is.
  await ask.fill('/review-day');
  await ask.press('Enter');
  expect(await runner.waitForTrigger('agent-run', (t) => t.prompt === '/review-day')).toMatchObject({ raw: true, mode: 'assistant' });
});

test('the model field takes a name as long as the hub accepts, and refuses what the hub refuses', async ({ world }) => {
  const { page } = await ready(world, 'mln');
  const dialog = await openSettings(page, 'AI');
  const builderModel = dialog.getByLabel('Model for Builder');
  const long = `m${'1'.repeat(MODEL_NAME_MAX - 1)}`;
  await builderModel.fill(long);
  await expect(builderModel).toHaveValue(long);
  await builderModel.press('Enter');
  await expect
    .poll(async () => (await (await page.request.get('/api/agents/models')).json()).settings.claude.builder.model)
    .toBe(long);
  await expect(dialog.locator('.model-row[data-kind="builder"] .model-status')).toHaveText('Saved.');
  // One more character does not go into the field.
  await builderModel.fill(`${long}x`);
  await expect(builderModel).toHaveValue(long);
  // A "/" is refused for Claude Code, and nothing is stored.
  await builderModel.fill('anthropic/sonnet');
  await builderModel.press('Enter');
  await expect(dialog.locator('.model-row[data-kind="builder"] .model-status')).toHaveText('Claude takes a model name without "/".');
  expect((await (await page.request.get('/api/agents/models')).json()).settings.claude.builder.model).toBe(long);
});

test('at phone width the settings fit, and nothing scrolls sideways', async ({ world }) => {
  const phone = { width: 390, height: 844 };
  const { page } = await ready(world, 'pht', { viewport: phone });
  const dialog = await openSettings(page);
  // A sheet from the bottom, once its opening animation is over.
  await expect.poll(async () => (await dialog.boundingBox())?.width).toBe(phone.width);
  await (await adjustLook(dialog, 'Calm')).getByRole('radio', { name: /^Paper/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-style', 'paper');
  await openSetting(dialog.page(), 'Models');
  await expect(dialog.getByLabel('Model for Routines')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
});
