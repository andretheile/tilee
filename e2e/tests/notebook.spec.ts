// The starter Notebook on its owner's board, in the browser: its Graph shows the person's own notes and
// what their assistants know as one picture, drawn by the page in the tile's place. A note and an
// assistant's page of the same name are one dot; a note opens in the notebook from there; Back, a reload
// and the keyboard; without an assistant it has the person's notes. Whoever the tile is shared with has
// the graph of its notes alone, and hears nothing of the assistant's. A shared notebook stands beside one's
// own, and two people write in it. A board from before the notebook gets it once, by itself, and the bell
// says so.
//
// With SHOTS_DIR set, the tests also leave pictures there.

import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Locator, Page } from '@playwright/test';
import { starters } from '../../gallery/starters.mjs';
import { G } from '../support/german.ts';
import { family, notedPage } from '../support/known-pages.ts';
import { noticeOf, openNotices, workspaceOffline } from '../support/menu.ts';
import { fitsWidth } from '../support/page.ts';
import { putToUse } from '../support/press.ts';
import { apiCall, boardFiles, expect, pinned, test, type World } from '../support/server.ts';

const SHOTS = process.env.SHOTS_DIR;

const ago = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString();
/** Six notes in two subjects. Swimming is a page of the assistant's too; Lindau and Nora are only pages of the assistant's. */
const NOTES = () => ({
  folders: [
    { id: 'home', name: 'Family', icon: '🏡' },
    { id: 'garden', name: 'Garden', icon: '🌱' },
  ],
  notes: [
    { id: 'swim', folder: 'home', title: 'Swimming', text: '- [x] New goggles\n- [ ] Pay for the spring\n\nThe bag is in the hall, see [[Packing list]].', edited: ago(3) },
    { id: 'pack', folder: 'home', title: 'Packing list', text: 'For **Lindau** and the pool: towel, book, [[Lindau|the train tickets]].', edited: ago(30) },
    { id: 'gift', folder: 'home', title: 'Presents', text: '[[Nora]] wants a songbook.', edited: ago(50) },
    { id: 'tom', folder: 'garden', title: 'Tomatoes', text: 'Sow in March. They go to [[Bed plan]].', edited: ago(80) },
    { id: 'bed', folder: 'garden', title: 'Bed plan', text: 'Bed 2: [[Tomatoes]], basil.', edited: ago(90) },
  ],
  summaries: [],
});

type Options = { width?: number; mode?: string; style?: string; language?: 'de'; notes?: Record<string, string> | null; data?: unknown };

const files = ({ mode = 'light', style = 'day', language }: Options) => () => {
  const all = boardFiles(1) as Record<string, string>;
  return {
    ...all,
    'board.json': JSON.stringify({ ...(JSON.parse(all['board.json']!) as object), pinned: [{ widget: 'notebook', x: 0, y: 0, w: 4, h: 4 }, { widget: 'echo', x: 4, y: 0, w: 4, h: 2 }] }),
    'theme.json': JSON.stringify({ version: 1, mode, style }),
    'widgets/notebook/index.html': starters().notebook!.pages[language ?? 'en'],
    'widgets/notebook/widget.json': JSON.stringify({ version: 1, title: 'Notebook', de: { title: 'Notizbuch' }, size: { w: 4, h: 4 }, dataVersion: 1 }),
  };
};

/** A person with this notebook, and an assistant that noted this; `notes: null` is an account without an assistant. */
async function board(world: World, handle: string, options: Options = {}) {
  const { width = 1440, language, notes = family(), data = NOTES() } = options;
  const touch = width < 720;
  const user = await world.user(handle, { files: files(options), notes: notes ?? {}, viewport: { width, height: touch ? 844 : 900 }, touch });
  const { runner, page } = user;
  await runner.putData('notebook', data);
  if (notes !== null) await runner.connect();
  await page.goto('/');
  if (language) {
    expect((await page.request.put('/api/me', { headers: { origin: new URL(page.url()).origin, 'content-type': 'application/json' }, data: { language } })).status()).toBe(200);
    await page.goto('/');
  }
  if (notes !== null) await workspaceOffline(page, false);
  return user;
}

const sheet = (on: Page): Locator => on.locator('dialog[open]');
const inside = (on: Page) => sheet(on).frameLocator('iframe');
const graph = (on: Page): Locator => sheet(on).getByTestId('memory');
const picture = (on: Page): Locator => on.getByTestId('memory-picture');
const centre = (on: Page): Locator => picture(on).locator('.memory-dot[data-centre]');
const around = (on: Page): Locator => picture(on).locator('.memory-dot:not([data-centre])');

/** A press in the opened tile as a person's hand makes it: the pointer comes to the frame first (focus-guard.ts). */
async function press(on: Page, what: (frame: ReturnType<typeof inside>) => Locator): Promise<void> {
  await sheet(on).locator('iframe').hover();
  await what(inside(on)).click();
}

/** The notebook opened, and its Graph pressed. */
async function openGraph(page: Page): Promise<void> {
  await page.goto('/widget/notebook');
  await press(page, (notebook) => notebook.locator('#open-graph'));
  await expect(graph(page)).toBeVisible();
}

const still = (on: Page) => on.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished)));
async function shot(on: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await still(on);
  await on.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}

test('its graph has the notes and what the assistant knows, and a name both have is one dot', async ({ world }) => {
  const { page } = await board(world, 'nbone');
  await shot(page, 'board-1440');
  await page.goto('/widget/notebook');
  await expect(inside(page).locator('#open-graph')).toBeVisible();
  await shot(page, 'notebook-1440');
  await press(page, (notebook) => notebook.locator('#open-graph'));
  // Everything at once: ten pages of the assistant's and five notes, of which Swimming is in both.
  const sky = graph(page).locator('.memory-sky');
  await expect(graph(page)).toHaveAttribute('data-view', 'all');
  await expect(sky.locator('.memory-dot[aria-label^="Swimming"]')).toHaveCount(1);
  await expect(sky.locator('.memory-dot')).toHaveCount(14);
  await expect(sky.locator('.memory-dot[aria-label="Swimming, Habit, Your note"]')).toBeVisible();
  await expect(sky.locator('.memory-dot[aria-label="Packing list, Your note"]')).toBeVisible();
  await expect(page).toHaveURL(/\/widget\/notebook\?graph/);
  await shot(page, 'graph-all-1440');

  // The one of both: the note, what the assistant knows, and what it is linked with by either.
  await sky.locator('.memory-dot[aria-label^="Swimming"]').click();
  await expect(centre(page)).toHaveAccessibleName('Swimming, Habit, Your note');
  await expect(around(page)).toHaveCount(3);
  const note = graph(page).getByTestId('own-note');
  await expect(note).toContainText('☑ New goggles');
  await expect(note).toContainText('see Packing list.');
  await expect(graph(page).getByRole('heading', { name: 'What your assistant knows' })).toBeVisible();
  await expect(graph(page).locator('.knows-fact').first()).toContainText('Swimming is on Thursdays now.');
  await shot(page, 'graph-both-1440');

  // A note leads to a page only the assistant has.
  await around(page).filter({ hasText: 'Packing list' }).click();
  await expect(centre(page)).toHaveAccessibleName('Packing list, Your note');
  await expect(graph(page).locator('.memory-links .knows-entry').filter({ hasText: 'Lindau' })).toBeVisible();
  await shot(page, 'graph-note-1440');

  // Opened from here, the notebook stands at that note, and the graph is gone.
  await graph(page).getByRole('button', { name: 'Open this note' }).click();
  await expect(graph(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/widget\/notebook$/);
  await expect(inside(page).locator('#main')).toContainText('For Lindau and the pool');
  await shot(page, 'opened-from-graph-1440');
});

test('from a note it begins at that note; a reload keeps the graph, and its way back leads to the notebook', async ({ world }) => {
  const { page } = await board(world, 'nbtwo');
  await page.goto('/widget/notebook');
  await press(page, (notebook) => notebook.locator('#nav').getByText('Family'));
  await press(page, (notebook) => notebook.locator('#main').getByText('Presents'));
  await press(page, (notebook) => notebook.getByRole('button', { name: 'Show in the graph' }));
  await expect(centre(page)).toHaveAccessibleName('Presents, Your note');
  await expect(around(page)).toHaveCount(1);
  await page.reload();
  await expect(graph(page)).toBeVisible();
  // The notebook behind it takes no press and no Tab.
  await expect(sheet(page).locator('iframe')).toHaveAttribute('inert', '');
  await graph(page).locator('.memory-dot[aria-label^="Tomatoes"]').click();
  await graph(page).getByRole('button', { name: 'Open this note' }).click();
  await expect(inside(page).locator('#main')).toContainText('Sow in March.');
  await press(page, (notebook) => notebook.locator('#open-graph'));
  await graph(page).getByRole('button', { name: 'Notes', exact: true }).click();
  await expect(graph(page)).toHaveCount(0);
  await expect(inside(page).locator('#main')).toContainText('Sow in March.');
  // Closing the tile leads to the board, however often the graph was opened.
  await page.goBack();
  await expect(sheet(page)).toHaveCount(0);
});

test('a tile in the picture opens, and Back leads to the picture as it was; closed, it begins anew', async ({ world }) => {
  const notes = { 'memory/board/bath.md': notedPage('bath00', 'Bathroom', 'plan', 'New tiles in spring.', [{ text: 'Costs as much as the tile says.', ago: 1, from: 'tile:echo' }]) };
  const { page } = await board(world, 'nbtile', { notes });
  await openGraph(page);
  await graph(page).locator('.memory-sky .memory-dot[aria-label^="Bathroom"]').click();
  await picture(page).locator('.memory-dot[aria-label$="Tile"]').click();
  await expect(page).toHaveURL(/\/widget\/echo$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/widget\/notebook\?graph/);
  await expect(centre(page)).toHaveAccessibleName('Bathroom, Plan');
  await graph(page).getByRole('button', { name: 'Notes', exact: true }).click();
  await press(page, (notebook) => notebook.locator('#open-graph'));
  await expect(graph(page)).toHaveAttribute('data-view', 'all');
});

test('without an assistant it is the graph of the notes', async ({ world }) => {
  const { page } = await board(world, 'nbnone', { notes: null });
  await openGraph(page);
  await expect(graph(page).locator('.memory-sky .memory-dot')).toHaveCount(5);
  await shot(page, 'graph-no-assistant-1440');
});

test('whoever it is shared with has the graph of its notes alone', async ({ world, server }) => {
  const mira = await board(world, 'nbmira');
  const ref = `@${mira.handle}/notebook`;
  const theo = await world.user('nbtheo', { name: 'Theo Example', files: () => ({ ...boardFiles(1), 'board.json': JSON.stringify({ version: 1, title: 'Theo', pinned: [{ widget: ref, x: 0, y: 0, w: 4, h: 4 }] }) }) });
  expect(await apiCall(mira.page, server, 'PUT', `/api/shares/notebook/people/${theo.handle}`, { access: 'view' })).toBe(200);
  const asked: string[] = [];
  // His own page asks what others show him of their notes (`/shown`); nothing more is asked for this tile.
  theo.page.on('request', (request) => void (/\/api\/notes(?!\/shown$)/.test(request.url()) && asked.push(request.url())));
  await theo.page.goto('/');
  await expect(theo.page.locator(pinned(ref))).toBeVisible();
  await theo.page.goto(`/shared/${mira.handle}/notebook`);
  await putToUse(sheet(theo.page).locator('.tile[data-zone="full"]'));
  await press(theo.page, (notebook) => notebook.locator('#open-graph'));
  await expect(inside(theo.page).locator('.dot-b').filter({ hasText: 'Packing list' })).toBeVisible();
  await expect(graph(theo.page)).toHaveCount(0);
  await expect(inside(theo.page).locator('body')).not.toContainText('Thursdays');
  // Nor by the address.
  await theo.page.goto(`/shared/${mira.handle}/notebook?graph`);
  await expect(inside(theo.page).locator('#open-graph')).toBeVisible();
  await expect(graph(theo.page)).toHaveCount(0);
  expect(asked).toEqual([]);
});

test('a shared notebook beside one’s own: two write in it, and one’s own stays one’s own', async ({ world, server }) => {
  const { pages, files: taken } = starters()['shared-notebook']!;
  const manifest = taken.find((file) => file.path === 'widget.json')!.content;
  const mira = await world.user('nbshmira', {
    notes: family(),
    files: () => ({
      ...files({})(),
      'board.json': JSON.stringify({ version: 1, title: 'Mira', pinned: [{ widget: 'notebook', x: 0, y: 0, w: 4, h: 4 }, { widget: 'shared-notebook', x: 4, y: 0, w: 4, h: 4 }] }),
      'widgets/shared-notebook/index.html': pages.en,
      'widgets/shared-notebook/widget.json': manifest,
    }),
  });
  await mira.runner.putData('notebook', { folders: [{ id: 'own', name: 'Just me', icon: '🔒' }], notes: [{ id: 'gift', folder: 'own', title: 'Surprise for Theo', text: 'A kite.', edited: ago(2) }], summaries: [] });
  await mira.runner.putData('shared-notebook', NOTES());
  await mira.runner.connect();
  const ref = `@${mira.handle}/shared-notebook`;
  const theo = await world.user('nbshtheo', { name: 'Theo Example', files: () => ({ ...boardFiles(1), 'board.json': JSON.stringify({ version: 1, title: 'Theo', pinned: [{ widget: ref, x: 0, y: 0, w: 4, h: 4 }] }) }) });
  await mira.page.goto('/');
  await expect(mira.page.locator(pinned('shared-notebook')).locator('.tile-title')).toHaveText('Shared notebook');
  await expect(mira.page.locator('.tile-alert')).toHaveCount(0);
  expect(await apiCall(mira.page, server, 'PUT', `/api/shares/shared-notebook/people/${theo.handle}`, { access: 'edit' })).toBe(200);

  // Both have it open, in two subjects, and both write.
  await mira.page.goto('/widget/shared-notebook');
  await theo.page.goto(`/shared/${mira.handle}/shared-notebook`);
  await putToUse(sheet(theo.page).locator('.tile[data-zone="full"]'));
  for (const [{ page }, subject, title, text] of [[theo, 'Garden', 'Watering', 'Every evening, see [[Tomatoes]].'], [mira, 'Family', 'Bikes', 'Pump the tyres.']] as const) {
    await press(page, (notebook) => notebook.locator('#nav button').filter({ hasText: subject }));
    await press(page, (notebook) => notebook.getByRole('button', { name: 'New note' }));
    await inside(page).locator('.title-in').fill(title);
    await inside(page).locator('.write').fill(text);
  }
  for (const { page } of [theo, mira]) await press(page, (notebook) => notebook.getByRole('button', { name: 'Done' }));

  // Theo's graph has both, and nothing of her assistant's or of her own notebook; hers has the assistant's too.
  await press(theo.page, (notebook) => notebook.locator('#open-graph'));
  for (const note of ['Watering', 'Bikes', 'Packing list']) await expect(inside(theo.page).locator('.dot-b').filter({ hasText: note })).toBeVisible();
  await expect(inside(theo.page).locator('.dot-b')).toHaveCount(7);
  await expect(graph(theo.page)).toHaveCount(0);
  await shot(theo.page, 'shared-notebook-theo');
  await press(mira.page, (notebook) => notebook.locator('#open-graph'));
  const dot = (name: string) => graph(mira.page).locator(`.memory-sky .memory-dot[aria-label^="${name}"]`);
  for (const name of ['Watering', 'Bikes', 'Nora']) await expect(dot(name)).toBeVisible();
  await expect(dot('Surprise for Theo')).toHaveCount(0);
  await shot(mira.page, 'shared-notebook-mira');
  expect(await apiCall(theo.page, server, 'GET', `/api/shared/${mira.handle}/notebook/data`)).toBe(404);
});

test('on a phone, and in German', async ({ world }) => {
  const { page } = await board(world, 'nbphone', { width: 390, language: 'de' });
  await shot(page, 'board-390-de');
  await openGraph(page);
  await still(page);
  await fitsWidth(page);
  await shot(page, 'graph-all-390-de');
  await graph(page).locator('.memory-sky .memory-dot[aria-label^="Swimming"]').click();
  await expect(graph(page).getByTestId('own-note')).toBeVisible();
  await shot(page, 'graph-both-390-de');
  await graph(page).getByRole('button', { name: G('Open this note') }).click();
  await expect(graph(page)).toHaveCount(0);
  await expect(inside(page).locator('#main')).toContainText('The bag is in the hall');
  await shot(page, 'opened-from-graph-390-de');
});

for (const [style, mode] of [['day', 'dark'], ['terminal', 'dark'], ['contrast', 'light'], ['lines', 'light']] as const) {
  test(`the look ${style}, ${mode}: a note of one's own differs by its form`, async ({ world }) => {
    const { page } = await board(world, `nb${style}${mode}`, { style, mode });
    await openGraph(page);
    await shot(page, `graph-all-1440-${style}-${mode}`);
    await graph(page).locator('.memory-sky .memory-dot[aria-label^="Swimming"]').click();
    await expect(graph(page).getByTestId('own-note')).toBeVisible();
    await shot(page, `graph-both-1440-${style}-${mode}`);
  });
}

test('a board from before the notebook gets it once, and the bell says so', async ({ world, server }) => {
  const { page, runner, handle } = await world.user('nbold', { viewport: { width: 1440, height: 900 } });
  const db = new DatabaseSync(path.join(server.dataDir, 'hub.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.prepare('UPDATE users SET created_at = ? WHERE handle = ?').run(ago(48), handle);
  } finally {
    db.close();
  }
  await runner.connect();
  await page.goto('/');
  const tile = page.locator(pinned('notebook'));
  await expect(page.locator('.cell[data-new]', { has: tile })).toBeVisible();
  await shot(page, 'given-board-1440');
  const notice = noticeOf(await openNotices(page), 'given');
  await expect(notice).toContainText('New on your board: Notebook');
  await shot(page, 'given-notice-1440');
  await notice.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(tile).toBeFocused();
});
