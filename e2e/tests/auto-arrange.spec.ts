// The board that arranges itself each morning, in the browser: Settings, Board, "Arrange each
// morning" makes a routine "Morning" at the chosen time, marked to arrange the board, or marks a
// routine the person has; the routines panel shows the mark and moves it. A day's order that the
// marked routine's run sends puts the column on a phone in that order (a tile pinned since at its
// end) and lays the wide grid out anew in it, each entry at its own size from the top left, with a
// line above the tiles and its way back, "Use my own order"; board.json never changes, collapsed tiles
// close up under the day's places, and no tile's frame reloads. Arrange shows the person's own order
// and places, and finishing it with a change ends the day's order. Switching the setting off takes the
// mark away and leaves the routine. Without an agent the entry says so and has no switch. In German too.
//
// With SHOTS_DIR set, the tests also leave pictures there, at 1280 and at 390 pixels wide.

import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { AgentState, PinnedEntry } from '../support/fake-runner.ts';
import { G } from '../support/german.ts';
import { chooseInMenu, openHint, openSetting, settingsWindow } from '../support/menu.ts';
import { api } from '../support/page.ts';
import { boardFiles, expect, test, type UserOptions, type World } from '../support/server.ts';

const SHOTS = process.env.SHOTS_DIR;
const WIDE = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };
const PROMPT = 'Write me a short message about today: what is in my calendar, what stands in Today and what is due. Keep it brief.';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

/** A picture of the page at both widths, once what moves has come to rest; the width it had stays. */
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  const was = page.viewportSize();
  for (const [suffix, size] of [['1280', WIDE], ['390', PHONE]] as const) {
    await page.setViewportSize(size);
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished)));
    await page.screenshot({ path: path.join(SHOTS, `${name}-${suffix}.png`), animations: 'disabled' });
  }
  if (was) await page.setViewportSize(was);
}

/** The order the routine's next run sends, set by the test; null sends none. */
interface Arranger {
  order: string[] | null;
  /** What the hub answered the last one, and the prompt of the last routine run. */
  answer: { status: number; body: any } | null;
  prompt: string | null;
}

/** A user whose Claude Code is signed in and chosen, with the board open; a routine's run sends `arranger.order`. */
async function ready(world: World, prefix: string, options: UserOptions = {}) {
  const arranger: Arranger = { order: null, answer: null, prompt: null };
  const user = await world.user(prefix, {
    name: 'Ada Example',
    timezoneId: 'Europe/Berlin',
    onRun: async (run, runner) => {
      if (run.origin === 'routine') {
        arranger.prompt = run.prompt ?? null;
        if (arranger.order) arranger.answer = await runner.asAgent(run, 'PUT', `/api/workspace/runs/${run.run}/arrange`, { order: arranger.order });
      }
      await runner.runEvents(run.run, [{ type: 'end', ok: true, text: 'Your dentist is at 10:00; Linker stands first.', error: null, commit: null }]);
    },
    ...options,
  });
  await user.runner.connect();
  await user.runner.reportAgents({ claude: agent });
  const { page } = user;
  await page.goto('/');
  await page.getByRole('button', { name: 'Account: Ada Example' }).waitFor();
  const origin = new URL(page.url()).origin;
  expect((await api(page, origin, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
  // The time zone comes from the browser on the first page.
  await expect.poll(async () => (await api(page, origin, 'GET', '/api/me')).body.timezone).toBe('Europe/Berlin');
  return { ...user, origin, arranger };
}

/** The column as it stands on the screen, from the top: each entry's widget, or `folder:<key>`. */
async function column(page: Page): Promise<string[]> {
  return page.locator('.zone-pinned .grid > .cell').evaluateAll((cells) =>
    cells
      .map((cell) => {
        const el = cell as HTMLElement;
        const name = el.dataset.folder ? `folder:${el.dataset.folder}` : (el.querySelector(':scope > article[data-widget]')?.getAttribute('data-widget') ?? '');
        return { name, top: el.getBoundingClientRect().top };
      })
      .sort((a, b) => a.top - b.top)
      .map((c) => c.name),
  );
}

/** Where a pinned tile is on the wide grid, from its cell. */
async function placeOf(page: Page, widget: string) {
  return page.locator(`.cell:has(> article[data-widget="${widget}"])`).evaluate((cell) => {
    const value = (name: string) => Number((cell as HTMLElement).style.getPropertyValue(name));
    return { x: value('--x') - 1, y: value('--y') - 1, w: value('--w'), h: value('--h') };
  });
}

async function routinesOf(page: Page, origin: string): Promise<{ id: string; title: string; prompt: string; schedule: unknown; quiet: boolean; arranges: boolean; tell: string[]; enabled: boolean }[]> {
  return (await api(page, origin, 'GET', '/api/routines')).body.routines;
}

async function arrangedOf(page: Page, origin: string) {
  return (await api(page, origin, 'GET', '/api/board')).body.arranged;
}

/** Runs the routine `id` now and waits until its order is today's. */
async function runAndArrange(page: Page, origin: string, arranger: Arranger, id: string, order: string[]) {
  arranger.order = order;
  arranger.answer = null;
  expect((await api(page, origin, 'POST', `/api/routines/${id}/run`)).status).toBeLessThan(300);
  await expect.poll(() => arranger.answer?.status).toBe(200);
}

const entryOf = (page: Page) => settingsWindow(page).getByTestId('arrange-morning');
const switchOf = (page: Page, name = 'Arrange each morning') => entryOf(page).getByRole('switch', { name });

test('switched on, the setting makes the routine Morning at the chosen time, marked to arrange; its run’s order puts the wide grid and the phone’s column in that order with the line; a tile pinned since comes last; “Use my own order” ends it', async ({ world }) => {
  const { page, origin, runner, arranger } = await ready(world, 'aam');
  await page.setViewportSize(WIDE);

  await openSetting(page, 'Arrange each morning');
  const window = settingsWindow(page);
  await expect(window.getByRole('heading', { level: 2, name: 'Arrange each morning' })).toBeVisible();
  await expect(switchOf(page)).not.toBeChecked();
  // The title's "?" says what it does; the switch says its state.
  await expect(await openHint(window, 'Arrange each morning')).toHaveText('A routine of yours that sends you a message about the day each morning and puts your tiles in the order of what matters today.');
  await page.keyboard.press('Escape');
  await expect(entryOf(page)).not.toContainText('each morning');
  await expect(switchOf(page)).toHaveAccessibleDescription('Off');
  await shot(page, 'entry-off');

  await switchOf(page).click({ force: true });
  const dialog = page.getByTestId('arrange-morning-form');
  await expect(dialog).toBeVisible();
  // No routine yet: nothing to choose between.
  await expect(dialog.getByText('Which routine')).toHaveCount(0);
  await expect(dialog.getByLabel('Time of day')).toHaveValue('07:00');
  await expect(await openHint(dialog, 'Time of day')).toHaveText('Every day, in Europe/Berlin.');
  await page.keyboard.press('Escape');
  await expect(page.locator('.hint')).toHaveCount(0);
  // Nothing paired: where to pair one.
  await expect(dialog.getByTestId('arrange-morning-no-channel')).toHaveText(
    'It comes in the assistant’s conversation. To get it on Telegram or by mail too, pair one in Settings, Notifications.',
  );
  await shot(page, 'dialog');
  // Cancel takes back the question; nothing was switched on.
  await window.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(switchOf(page)).toBeFocused();
  await expect(window).toBeVisible();
  await expect(switchOf(page)).not.toBeChecked();

  await switchOf(page).click({ force: true });
  await dialog.getByLabel('Time of day').fill('06:30');
  await settingsWindow(page).getByRole('button', { name: 'Switch on' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(switchOf(page)).toBeChecked();
  await expect(entryOf(page).getByTestId('arrange-morning-routine')).toHaveText('Morning arranges your board, every day at 06:30.');
  await expect(switchOf(page)).toHaveAccessibleDescription('Morning arranges your board, every day at 06:30.');
  const [made] = await routinesOf(page, origin);
  expect(made).toMatchObject({ title: 'Morning', prompt: PROMPT, schedule: { kind: 'daily', times: ['06:30'] }, quiet: false, arranges: true, tell: [], enabled: true });
  await shot(page, 'entry-on');

  // It leads to the routine, whose card carries the mark.
  await entryOf(page).getByRole('button', { name: 'Show it in Routines' }).click();
  const row = window.locator(`.routine-row[data-routine="${made!.id}"]`);
  await expect(row.getByTestId('routine-arranges')).toHaveText('Arranges your board');
  await shot(page, 'routine-card');

  // Its run is told how to arrange, and sends the day's order.
  await runAndArrange(page, origin, arranger, made!.id, ['linker', 'weather']);
  expect(arranger.prompt).toContain('\n\nWrite me a short message about today');
  expect(arranger.prompt).toContain("This routine also arranges the user's board for today.");
  await window.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(window).toHaveCount(0);

  // The wide grid stands in the day's order too, under the line.
  await expect(page.locator('.tile[data-widget="echo"]')).toBeVisible();
  await expect.poll(() => arrangedOf(page, origin)).toMatchObject({ order: ['linker', 'weather', 'echo', 'version'], routine: 'Morning' });
  await expect.poll(() => placeOf(page, 'linker')).toEqual({ x: 0, y: 0, w: 6, h: 2 });
  expect(await placeOf(page, 'echo')).toEqual({ x: 0, y: 2, w: 4, h: 2 });
  await expect(page.getByTestId('arranged-line')).toHaveText('Arranged for today by Morning·Use my own order');

  // On a phone the column stands in the day's order, with the line and its way back.
  await page.setViewportSize(PHONE);
  await expect.poll(() => column(page)).toEqual(['linker', 'weather', 'echo', 'version']);
  const line = page.getByTestId('arranged-line');
  await expect(line).toHaveText('Arranged for today by Morning·Use my own order');
  const own = line.getByRole('button', { name: 'Use my own order' });
  const box = (await own.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  // The line stands above the tiles.
  expect(box.y).toBeLessThan((await page.locator('.zone-pinned').boundingBox())!.y);
  await shot(page, 'column-arranged');

  // A tile pinned after the order: at the end of the column.
  const files = boardFiles(1);
  const board = JSON.parse(files['board.json']!) as { pinned: PinnedEntry[] };
  board.pinned.unshift({ widget: 'notes', x: 0, y: 4, w: 4, h: 2 });
  await runner.commit('Add Notes', { ...files, 'board.json': JSON.stringify(board), 'widgets/notes/index.html': files['widgets/echo/index.html']!, 'widgets/notes/widget.json': JSON.stringify({ version: 1, title: 'Notes', size: { w: 4, h: 2 } }) });
  await expect.poll(() => column(page)).toEqual(['linker', 'weather', 'echo', 'version', 'notes']);

  // The way back: the person's own order for the rest of the day.
  await own.click();
  await expect(line).toHaveCount(0);
  await expect.poll(() => column(page)).toEqual(['echo', 'version', 'weather', 'linker', 'notes']);
  await expect.poll(() => arrangedOf(page, origin)).toBeUndefined();
  await page.reload();
  await expect(page.locator('.tile[data-widget="echo"]')).toBeVisible();
  await expect(page.getByTestId('arranged-line')).toHaveCount(0);
});

test('on a phone: Arrange shows the person’s own order; finishing without a change leaves the day’s order, a collapse leaves it, finishing with a change ends it', async ({ world }) => {
  const { page, origin, arranger } = await ready(world, 'aah');
  const made = (await api(page, origin, 'POST', '/api/routines', { title: 'Briefing', prompt: 'Tell me about today.', schedule: { kind: 'daily', times: ['07:00'] }, quiet: false, arranges: true })).body;
  expect(made.arranges).toBe(true);
  await runAndArrange(page, origin, arranger, made.id, ['version', 'linker']);
  await page.setViewportSize(PHONE);
  await page.reload();
  await expect(page.locator('.tile[data-widget="echo"]')).toBeVisible();
  await expect.poll(() => column(page)).toEqual(['version', 'linker', 'echo', 'weather']);
  const line = page.getByTestId('arranged-line');
  await expect(line).toContainText('Arranged for today by Briefing');

  // A collapse is no arranging.
  const arrow = page.getByRole('button', { name: /^(Collapse|Expand) Version$/ });
  const collapsed = async () => (await page.locator('.cell:has(> article[data-widget="version"])').getAttribute('data-collapsed')) !== null;
  const before = await collapsed();
  await arrow.click();
  await expect.poll(collapsed).toBe(!before);
  await expect(line).toBeVisible();
  expect(await arrangedOf(page, origin)).toMatchObject({ routine: 'Briefing' });
  await arrow.click();
  await expect.poll(collapsed).toBe(before);

  // Arrange: the person's own order, and no line, with a word in its note that today's order ends;
  // Done without a change leaves today's.
  await chooseInMenu(page, 'Arrange');
  await expect(page.getByRole('region', { name: 'Arranging the board' })).toBeVisible();
  await expect(page.locator('.arrange-lead')).toHaveText('Arranging.');
  await expect(page.locator('.arrange-how p')).toHaveText(
    'The arrows move a tile up or down. This order is for narrow screens such as a phone; the board on a wide screen stays as it is. You are changing your own order; today’s order ends.',
  );
  await expect.poll(() => column(page)).toEqual(['echo', 'version', 'weather', 'linker']);
  await expect(line).toHaveCount(0);
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect.poll(() => column(page)).toEqual(['version', 'linker', 'echo', 'weather']);
  await expect(line).toBeVisible();
  expect(await arrangedOf(page, origin)).toMatchObject({ routine: 'Briefing' });

  // With a change: the person took over, and today's order goes.
  await chooseInMenu(page, 'Arrange');
  await page.getByRole('button', { name: 'Move Weather up', exact: true }).click();
  await expect.poll(() => column(page)).toEqual(['echo', 'weather', 'version', 'linker']);
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect.poll(() => arrangedOf(page, origin)).toBeUndefined();
  await expect(line).toHaveCount(0);
  await expect.poll(() => column(page)).toEqual(['echo', 'weather', 'version', 'linker']);
});

test('with routines already there it marks one of them instead; the panel moves the mark; switched off, the routine stays and the entry says where to remove it', async ({ world }) => {
  const { page, origin } = await ready(world, 'aak');
  const briefing = (await api(page, origin, 'POST', '/api/routines', { title: 'Briefing', prompt: 'Tell me about today.', schedule: { kind: 'daily', times: ['08:15'] }, quiet: false })).body;
  const evening = (await api(page, origin, 'POST', '/api/routines', { title: 'Evening', prompt: 'Sum up the day.', schedule: { kind: 'daily', times: ['19:00'] }, quiet: true })).body;

  await openSetting(page, 'Arrange each morning');
  await switchOf(page).click({ force: true });
  const dialog = page.getByTestId('arrange-morning-form');
  await expect(dialog.getByRole('radio', { name: 'A new routine “Morning”' })).toBeChecked();
  await dialog.getByRole('radio', { name: /^Let Briefing arrange too/ }).check();
  // Its own time stays: no time to choose.
  await expect(dialog.getByLabel('Time of day')).toHaveCount(0);
  await settingsWindow(page).getByRole('button', { name: 'Switch on' }).click();
  await expect(switchOf(page)).toBeChecked();
  await expect(entryOf(page).getByTestId('arrange-morning-routine')).toContainText('Briefing arranges your board, every day at 08:15.');
  let routines = await routinesOf(page, origin);
  expect(routines.map((r) => [r.title, r.arranges])).toEqual([
    ['Briefing', true],
    ['Evening', false],
  ]);

  // The routines panel: the mark on its card; switched on in another's form, it moves there.
  const window = await openSetting(page, 'Routines');
  await expect(window.locator(`.routine-row[data-routine="${briefing.id}"]`).getByTestId('routine-arranges')).toBeVisible();
  await expect(window.locator(`.routine-row[data-routine="${evening.id}"]`).getByTestId('routine-arranges')).toHaveCount(0);
  await window.getByRole('button', { name: 'Edit Evening' }).click();
  const mark = window.getByRole('switch', { name: 'Arranges your board' });
  await expect(mark).not.toBeChecked();
  await expect(await openHint(window, 'Arranges your board')).toHaveText('Its runs also put your tiles in the order of what matters today. One routine arranges your board: switched on here, it no longer does in another.');
  await page.keyboard.press('Escape');
  await mark.click({ force: true });
  await window.getByRole('button', { name: 'Save' }).click();
  await expect(window.locator(`.routine-row[data-routine="${evening.id}"]`).getByTestId('routine-arranges')).toBeVisible();
  await expect(window.locator(`.routine-row[data-routine="${briefing.id}"]`).getByTestId('routine-arranges')).toHaveCount(0);

  // Off: the mark goes, the routine stays.
  await openSetting(page, 'Arrange each morning');
  await expect(entryOf(page).getByTestId('arrange-morning-routine')).toContainText('Evening arranges your board');
  await switchOf(page).click({ force: true });
  await expect(switchOf(page)).not.toBeChecked();
  await expect(entryOf(page).getByTestId('arrange-morning-left')).toContainText(
    'Evening no longer arranges your board. It stays and still sends its message; to remove it, delete it in Settings, Routines.',
  );
  routines = await routinesOf(page, origin);
  expect(routines.map((r) => [r.title, r.arranges, r.enabled])).toEqual([
    ['Briefing', false, true],
    ['Evening', false, true],
  ]);
});

test('without an agent the entry says what the routines panel says, and has no switch', async ({ world }) => {
  const { page, runner } = await world.user('aan', { name: 'Ada Example' });
  await runner.connect();
  await runner.reportAgents({ claude: { ...agent, signedIn: false, method: null } });
  await page.goto('/');
  await openSetting(page, 'Arrange each morning');
  await expect(entryOf(page)).toContainText('Connect your AI first.');
  await expect(entryOf(page).getByRole('switch')).toHaveCount(0);
});

test('in German: the entry, its form, the routine Morgenroutine with its prompt, the mark, and the line with its action', async ({ world }) => {
  const { page, origin, arranger } = await ready(world, 'aad');
  // The first page saves the browser's language for the account; German after that.
  await expect.poll(async () => (await api(page, origin, 'GET', '/api/me')).body.language).not.toBeNull();
  expect((await api(page, origin, 'PUT', '/api/me', { language: 'de' })).status).toBe(200);
  await page.goto('/');
  await openSetting(page, G('Arrange each morning'));
  await expect(settingsWindow(page).getByRole('heading', { level: 2, name: 'Jeden Morgen anordnen' })).toBeVisible();
  await expect(await openHint(settingsWindow(page), 'Jeden Morgen anordnen', G)).toHaveText('Eine Routine von dir, die dir jeden Morgen eine Nachricht zum Tag schickt und deine Kacheln danach ordnet, was heute zählt.');
  await expect(switchOf(page, 'Jeden Morgen anordnen')).toHaveAccessibleDescription('Aus');
  await shot(page, 'entry-off-de');
  await switchOf(page, 'Jeden Morgen anordnen').click({ force: true });
  const dialog = page.getByTestId('arrange-morning-form');
  await expect(await openHint(dialog, G('Time of day'), G)).toHaveText(G('Every day, in {zone}.', { zone: 'Europe/Berlin' }));
  await settingsWindow(page).getByRole('button', { name: 'Einschalten' }).click();
  // The routine is "Morgenroutine", which cannot be read as "tomorrow".
  await expect(entryOf(page).getByTestId('arrange-morning-routine')).toHaveText('Morgenroutine ordnet dein Board an, jeden Tag um 07:00.');
  await shot(page, 'entry-on-de');
  const [made] = await routinesOf(page, origin);
  expect(made).toMatchObject({ title: 'Morgenroutine', prompt: G(PROMPT), arranges: true });
  await entryOf(page).getByRole('button', { name: G('Show it in Routines') }).click();
  await expect(settingsWindow(page).getByTestId('routine-arranges')).toHaveText('Ordnet dein Board an');
  await runAndArrange(page, origin, arranger, made!.id, ['weather']);
  await settingsWindow(page).getByRole('button', { name: 'Schließen', exact: true }).click();
  // The line on a wide screen too.
  await page.setViewportSize(WIDE);
  await expect(page.getByTestId('arranged-line')).toHaveText('Für heute angeordnet von Morgenroutine·Meine Anordnung nehmen');
  await expect.poll(() => placeOf(page, 'weather')).toEqual({ x: 0, y: 0, w: 4, h: 2 });
  await page.setViewportSize(PHONE);
  await expect.poll(() => column(page)).toEqual(['weather', 'echo', 'version', 'linker']);
  const line: Locator = page.getByTestId('arranged-line');
  await expect(line).toHaveText('Für heute angeordnet von Morgenroutine·Meine Anordnung nehmen');
  // Arranging on the phone says that today's order ends.
  await chooseInMenu(page, 'Anordnen');
  await expect(page.getByRole('region', { name: 'Board anordnen' })).toContainText('Du änderst deine eigene Anordnung; die Anordnung von heute endet.');
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  await line.getByRole('button', { name: 'Meine Anordnung nehmen' }).click();
  await expect(line).toHaveCount(0);
  await expect.poll(() => column(page)).toEqual(['echo', 'version', 'weather', 'linker']);
});

const PLAIN = (text: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>html,body{margin:0}body{padding:10px 14px;font:14px/1.4 var(--board-font);color:var(--board-fg)}</style></head><body><p id="text">${text}</p></body></html>`;

/** Nine entries of mixed sizes, a folder among them, as the person arranged them. */
const OWN: PinnedEntry[] = [
  { widget: 'calendar', x: 0, y: 0, w: 4, h: 3 },
  { widget: 'todo', x: 4, y: 0, w: 4, h: 2 },
  { widget: 'weather', x: 8, y: 0, w: 4, h: 2 },
  { folder: 'home', groupTitle: 'Home', x: 4, y: 2, w: 4, h: 2, subTiles: [{ widget: 'lights', x: 0, y: 0, w: 4, h: 2 }, { widget: 'heating', x: 4, y: 0, w: 4, h: 2 }] },
  { widget: 'news', x: 8, y: 2, w: 4, h: 3 },
  { widget: 'steps', x: 0, y: 3, w: 4, h: 2 },
  { widget: 'budget', x: 4, y: 4, w: 4, h: 2 },
  { widget: 'quote', x: 8, y: 5, w: 4, h: 1 },
  { widget: 'shopping', x: 0, y: 6, w: 6, h: 2 },
];
const TILES: Record<string, [string, string]> = {
  calendar: ['Calendar', '10:00 Dentist · 14:30 Call with Ben · 18:00 Choir'],
  todo: ['To-do', 'Pay the rent · Book the train'],
  weather: ['Weather', '12° and rain from noon'],
  lights: ['Lights', 'All off'],
  heating: ['Heating', '20°'],
  news: ['News', 'Three new stories'],
  steps: ['Steps', '4,210 of 8,000'],
  budget: ['Budget', '312 left this month'],
  quote: ['Quote', 'Well begun is half done.'],
  shopping: ['Shopping', 'Milk, bread, apples, coffee'],
};

function wideFiles(): Record<string, string> {
  const files: Record<string, string> = {
    'board.json': JSON.stringify({ version: 1, title: 'My day', pinned: OWN }),
    // A style with the line in a row of its own above the tiles.
    'theme.json': JSON.stringify({ version: 1, mode: 'light', style: 'calm' }),
  };
  for (const [name, [title, text]] of Object.entries(TILES)) {
    const entry = OWN.find((e) => e.widget === name) ?? OWN.flatMap((e) => e.subTiles ?? []).find((e) => e.widget === name)!;
    files[`widgets/${name}/index.html`] = PLAIN(text);
    files[`widgets/${name}/widget.json`] = JSON.stringify({ version: 1, title, size: { w: entry.w, h: entry.h } });
  }
  return files;
}

/** The place of every entry of the board on the wide grid (its cell's, in rows and columns): by its widget, or `folder:<key>`. */
async function places(page: Page): Promise<Record<string, [number, number, number, number]>> {
  return page.locator('.zone-pinned .grid > .cell').evaluateAll((cells) =>
    Object.fromEntries(
      cells.map((cell) => {
        const el = cell as HTMLElement;
        const name = el.dataset.folder ? `folder:${el.dataset.folder}` : (el.querySelector(':scope > article[data-widget]')?.getAttribute('data-widget') ?? '');
        const value = (v: string) => Number(el.style.getPropertyValue(v));
        return [name, [value('--x') - 1, value('--y') - 1, value('--w'), value('--h')]];
      }),
    ),
  );
}

/** The room between the cells of two tiles, the one below the other, in pixels, rounded. */
async function gapBelow(page: Page, upper: string, lower: string): Promise<number> {
  const box = async (widget: string) => (await page.locator(`.cell:has(> article[data-widget="${widget}"])`).boundingBox())!;
  const a = await box(upper);
  const b = await box(lower);
  return Math.round(b.y - (a.y + a.height));
}

const ownPlaces = Object.fromEntries(OWN.map((e) => [e.folder ? `folder:${e.folder}` : e.widget!, [e.x, e.y, e.w, e.h]]));

/** A mark in every tile's frame and on every cell, which a frame that loads again, or a cell made anew, loses. */
async function markFrames(page: Page): Promise<number> {
  const frames = await page.locator('.zone-pinned iframe').elementHandles();
  for (const frame of frames) await (await frame.contentFrame())!.evaluate(() => ((window as unknown as { kept: boolean }).kept = true));
  await page.locator('.zone-pinned .grid > .cell').evaluateAll((cells) => cells.forEach((cell) => ((cell as HTMLElement).dataset.kept = '')));
  return frames.length;
}

async function framesKept(page: Page): Promise<boolean[]> {
  const frames = await page.locator('.zone-pinned iframe').elementHandles();
  const kept = await Promise.all(frames.map(async (frame) => (await frame.contentFrame())!.evaluate(() => (window as unknown as { kept?: boolean }).kept === true)));
  const cells = await page.locator('.zone-pinned .grid > .cell').evaluateAll((all) => all.map((cell) => (cell as HTMLElement).dataset.kept !== undefined));
  return [...kept, ...cells];
}

/** A picture of the page as it is, when SHOTS_DIR is set. */
async function shotHere(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished)));
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled', fullPage: true });
}

test('on a wide screen: the grid is laid out anew in the day’s order, each entry at its size from the top left, board.json unchanged and no frame reloaded; collapsed tiles close up under it; Arrange shows the own places and a change ends it; the way back', async ({ world }) => {
  const { page, origin, runner, arranger } = await ready(world, 'aaw', { files: wideFiles, viewport: WIDE });
  await expect(page.frameLocator('[data-widget="shopping"] iframe').locator('#text')).toHaveText(TILES.shopping![1]);
  for (const name of ['calendar', 'todo', 'weather', 'news', 'steps', 'budget', 'quote']) {
    await expect(page.frameLocator(`[data-widget="${name}"] iframe`).locator('#text')).toBeVisible();
  }
  expect(await places(page)).toEqual(ownPlaces);
  await shotHere(page, 'wide-own-1280');
  const frames = await markFrames(page);
  expect(frames).toBeGreaterThanOrEqual(8);
  const pinnedNow = () => (JSON.parse(runner.draft['board.json'] ?? '{}') as { pinned: PinnedEntry[] }).pinned;

  const made = (await api(page, origin, 'POST', '/api/routines', { title: 'Morning', prompt: 'Tell me about today.', schedule: { kind: 'daily', times: ['07:00'] }, quiet: false, arranges: true })).body;
  await runAndArrange(page, origin, arranger, made.id, ['todo', 'weather', 'folder:home', 'calendar', 'shopping', 'news', 'quote']);

  // In that order from the top left, each at its own size in the highest place its width fits, the
  // leftmost at a tie; Steps and Budget, which the order leaves out, after it in the person's own order.
  const day = {
    todo: [0, 0, 4, 2],
    weather: [4, 0, 4, 2],
    'folder:home': [8, 0, 4, 2],
    calendar: [0, 2, 4, 3],
    shopping: [4, 2, 6, 2],
    news: [4, 4, 4, 3],
    quote: [8, 4, 4, 1],
    steps: [0, 5, 4, 2],
    budget: [8, 5, 4, 2],
  };
  await expect.poll(() => places(page)).toEqual(day);
  const line = page.getByTestId('arranged-line');
  await expect(line).toHaveText('Arranged for today by Morning·Use my own order');
  const own = line.getByRole('button', { name: 'Use my own order' });
  expect((await own.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect((await own.boundingBox())!.y).toBeLessThan((await page.locator('.zone-pinned').boundingBox())!.y);
  // Only drawn: board.json as it was, no edit sent; every frame and cell the same.
  expect(pinnedNow()).toEqual(OWN);
  expect(runner.received.filter((trigger) => trigger.type === 'board-edit')).toEqual([]);
  expect(await framesKept(page)).not.toContain(false);
  await shotHere(page, 'wide-day-1280');

  // Two collapsed: the day's order is laid out with each of them one row high, and what stands under a
  // bar follows one gap below it, beside it nothing is left free for its page; the order stays (a
  // collapse is no arranging).
  await page.getByRole('button', { name: 'Collapse Calendar', exact: true }).click();
  await page.getByRole('button', { name: 'Collapse Shopping', exact: true }).click();
  const dayCollapsed = {
    todo: [0, 0, 4, 2],
    weather: [4, 0, 4, 2],
    'folder:home': [8, 0, 4, 2],
    calendar: [0, 2, 4, 1],
    shopping: [4, 2, 6, 1],
    news: [0, 3, 4, 3],
    quote: [4, 3, 4, 1],
    steps: [8, 3, 4, 2],
    budget: [4, 4, 4, 2],
  };
  await expect.poll(() => places(page)).toEqual(dayCollapsed);
  await expect.poll(() => gapBelow(page, 'calendar', 'news')).toBe(16);
  expect(await gapBelow(page, 'shopping', 'quote')).toBe(16);
  expect(await gapBelow(page, 'shopping', 'steps')).toBe(16);
  expect(await gapBelow(page, 'quote', 'budget')).toBe(16);
  await expect(line).toBeVisible();
  expect(await arrangedOf(page, origin)).toMatchObject({ routine: 'Morning' });
  await shotHere(page, 'wide-day-collapsed-1280');
  // Opened again: back to the day's places at full sizes; board.json holds the person's own places.
  await page.getByRole('button', { name: 'Expand Calendar', exact: true }).click();
  await page.getByRole('button', { name: 'Expand Shopping', exact: true }).click();
  await expect.poll(() => places(page)).toEqual(day);
  await expect.poll(pinnedNow).toEqual(OWN);
  expect(await framesKept(page)).not.toContain(false);

  // Arrange: the person's own places at once, and no line; Done without a change leaves the day's order.
  // The wide note is as it was.
  await chooseInMenu(page, 'Arrange');
  await expect(page.getByRole('region', { name: 'Arranging the board' })).toBeVisible();
  await expect(page.locator('.arrange-bar')).not.toContainText('today’s order');
  await expect.poll(() => places(page)).toEqual(ownPlaces);
  await expect(line).toHaveCount(0);
  expect(await framesKept(page)).not.toContain(false);
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect.poll(() => places(page)).toEqual(day);
  await expect(line).toBeVisible();

  // With a change: the day's order ends, and the grid is the person's own, changed.
  await chooseInMenu(page, 'Arrange');
  await page.locator('.arrange-layer[data-widget="quote"]').focus();
  await page.keyboard.press('ArrowDown');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect.poll(() => arrangedOf(page, origin)).toBeUndefined();
  await expect(line).toHaveCount(0);
  await expect.poll(() => places(page)).toEqual({ ...ownPlaces, quote: [8, 6, 4, 1] });
  await expect.poll(() => pinnedNow().find((e) => e.widget === 'quote')).toEqual({ widget: 'quote', x: 8, y: 6, w: 4, h: 1 });
  expect(await framesKept(page)).not.toContain(false);

  // The way back: another day's order, then Use my own order; the grid is the person's own again.
  await runAndArrange(page, origin, arranger, made.id, ['quote', 'shopping']);
  await expect.poll(() => places(page).then((p) => p.quote)).toEqual([0, 0, 4, 1]);
  await expect(line).toBeVisible();
  await own.click();
  await expect(line).toHaveCount(0);
  await expect.poll(() => places(page)).toEqual({ ...ownPlaces, quote: [8, 6, 4, 1] });
  await expect.poll(() => arrangedOf(page, origin)).toBeUndefined();
  expect(await framesKept(page)).not.toContain(false);
});
