// Sharing with one person from the tile's Share window: a name or handle first, then what they may do,
// then done, without leaving the window or making a list; suggestions of known people only; a handle
// nobody has; the right changed and the share stopped in the person's row; what the other person sees
// ("View only", flat marks, an ended share by its title with the way off their board); and the window
// at a phone's width, in both languages.

import type { Locator, Page } from '@playwright/test';
import { renderStarter } from '../../gallery/render.mjs';
import { G } from '../support/german.ts';
import { moreWays, openNotices, tileMenuEntry } from '../support/menu.ts';
import { apiCall, boardFiles, expect, frame, pinned, test, type World } from '../support/server.ts';

const TASKS = { items: [{ id: 'a', text: 'Water the plants', done: false }, { id: 'b', text: 'Call the plumber', done: true }] };

/** Mira's board: the usual one with the to-do starter on it. */
function files(): Record<string, string> {
  const all = boardFiles(1);
  const board = JSON.parse(all['board.json']!) as { pinned: object[] };
  board.pinned.push({ widget: 'todo', x: 0, y: 4, w: 4, h: 4 });
  return {
    ...all,
    'board.json': JSON.stringify(board),
    'widgets/todo/index.html': renderStarter('todo', 'en'),
    'widgets/todo/widget.json': JSON.stringify({ version: 1, title: 'To-do', de: { title: 'Aufgaben' }, size: { w: 4, h: 4 } }),
  };
}

/** Theo's board, with Mira's to-do on it. */
const theirs = (ref: string) => ({
  ...boardFiles(1),
  'board.json': JSON.stringify({ version: 1, title: 'Theo', pinned: [{ widget: ref, x: 0, y: 0, w: 4, h: 4 }, { widget: 'echo', x: 4, y: 0, w: 4, h: 2 }] }),
});

async function twoPeople(world: World, prefix: string, options: { viewport?: { width: number; height: number }; touch?: boolean } = {}) {
  const mira = await world.user(`${prefix}mira`, { name: 'Mira Example', files, ...options });
  await mira.runner.putData('todo', TASKS);
  const ref = `@${mira.handle}/todo`;
  const theo = await world.user(`${prefix}theo`, { name: 'Theo Example', files: () => theirs(ref), ...options });
  return { mira, theo, ref };
}

async function openShare(page: Page, title = 'To-do'): Promise<Locator> {
  await (await tileMenuEntry(page.locator(pinned('todo')), 'Share')).click();
  const dialog = page.getByRole('dialog', { name: `Share “${title}”` });
  await expect(dialog).toBeVisible();
  return dialog;
}

const row = (dialog: Locator, handle: string) => dialog.locator(`.share-person-row[data-handle="${handle}"]`);
const field = (dialog: Locator) => dialog.getByRole('textbox', { name: 'Name or handle' });

test('one person, without a list: a handle, what they may do, Share, Done; they see it at once and tick in it', async ({ world }) => {
  const { mira, theo, ref } = await twoPeople(world, 'sp1');
  await theo.page.goto('/');
  await expect(theo.page.locator(pinned(ref))).toHaveAttribute('data-state', 'not-shared');
  await mira.page.goto('/');
  const dialog = await openShare(mira.page);
  // The window opens with the field in use; nobody is suggested, because she knows nobody here yet.
  await expect(field(dialog)).toBeFocused();
  await expect(dialog.locator('.share-suggestion')).toHaveCount(0);
  await mira.page.keyboard.type(`@${theo.handle}`);
  await dialog.getByRole('radio', { name: 'Can tick and add' }).check({ force: true });
  await dialog.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(row(dialog, theo.handle)).toContainText('Theo Example');
  await expect(row(dialog, theo.handle).getByRole('combobox', { name: 'What Theo Example may do' })).toHaveValue('edit');
  await expect(dialog.locator('.share-told')).toHaveText(`Shared with Theo Example (@${theo.handle}).`);
  await expect(field(dialog)).toHaveValue('');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(mira.page.locator(`${pinned('todo')} .share-badge`)).toHaveAttribute('title', 'Shared with Theo Example. Theo Example can tick and add.');
  // No list was made for it.
  expect(((await (await mira.page.request.get('/api/lists')).json()) as { owned: unknown[] }).owned).toEqual([]);

  const tile = theo.page.locator(pinned(ref));
  await expect(tile).toHaveAttribute('data-access', 'edit');
  await expect(tile.locator('.tile-view-only')).toHaveCount(0);
  const notice = (await openNotices(theo.page)).locator('.notice', { hasText: 'To-do' });
  await expect(notice).toContainText('Mira Example shares “To-do” with you');
});

test('a handle nobody has is told in the window and shares nothing; words that are no handle never reach the server', async ({ world }) => {
  const { mira, theo } = await twoPeople(world, 'sp2');
  await mira.page.goto('/');
  const asked: string[] = [];
  mira.page.on('request', (request) => {
    if (request.url().includes('/people/')) asked.push(request.method());
  });
  const dialog = await openShare(mira.page);
  const said = 'Nobody here has that handle. Ask them for it: it starts with @.';
  // A stranger's name: she does not know them, so it is not looked up, and nothing is suggested.
  await field(dialog).fill('Theo Example');
  await expect(dialog.locator('.share-suggestion')).toHaveCount(0);
  await field(dialog).press('Enter');
  await expect(dialog.getByRole('alert')).toHaveText(said);
  expect(asked).toEqual([]);
  // Most of a handle that exists: no hint that it was close.
  await field(dialog).fill(theo.handle.slice(0, -1));
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await field(dialog).press('Enter');
  await expect(dialog.getByRole('alert')).toHaveText(said);
  await expect(field(dialog)).toBeFocused();
  await expect(dialog.locator('.share-person-row')).toHaveCount(0);
  await expect(mira.page.locator(`${pinned('todo')} .share-badge`)).toHaveCount(0);
  // Her own.
  await field(dialog).fill(`@${mira.handle}`);
  await field(dialog).press('Enter');
  await expect(dialog.getByRole('alert')).toHaveText('You always see your own tiles; share them with other people.');
});

test('a name never stands for a handle: a person named like somebody else’s handle is picked or not shared with', async ({ world, server }) => {
  const { mira, theo } = await twoPeople(world, 'sp6');
  // Eve's name is Theo's handle, and Ivy's is the handle of a stranger, whom Mira does not know.
  const eve = await world.user('sp6eve', { name: theo.handle });
  const stranger = await world.user('sp6anna', { name: 'Anna Example' });
  const ivy = await world.user('sp6ivy', { name: stranger.handle });
  await mira.page.goto('/');
  for (const known of [theo, eve, ivy]) expect(await apiCall(mira.page, server, 'PUT', `/api/shares/echo/people/${known.handle}`, { access: 'view' })).toBe(200);
  const put: string[] = [];
  mira.page.on('request', (request) => {
    if (request.method() === 'PUT' && request.url().includes('/api/shares/todo/people/')) put.push(new URL(request.url()).pathname.split('/').at(-1)!);
  });
  const dialog = await openShare(mira.page);
  const ask = 'Everyone chooses their own name. Pick the person below, or type their handle with @ in front.';

  // Theo's handle is Eve's name too: it asks, with Theo first, and shares with nobody yet.
  await field(dialog).fill(theo.handle);
  await field(dialog).press('Enter');
  await expect(dialog.getByRole('alert')).toHaveText(ask);
  await expect(dialog.locator('.share-suggestion-handle')).toHaveText([`@${theo.handle}`, `@${eve.handle}`]);
  expect(put).toEqual([]);
  // With @ in front it is his handle and nothing else.
  await field(dialog).fill(`@${theo.handle}`);
  await field(dialog).press('Enter');
  await expect(row(dialog, theo.handle)).toBeVisible();
  expect(put).toEqual([theo.handle]);

  // The name of one she knows, the handle of one she does not: it asks as well, and does not tell that somebody has that handle.
  await field(dialog).fill(stranger.handle);
  await field(dialog).press('Enter');
  await expect(dialog.getByRole('alert')).toHaveText(ask);
  await expect(dialog.locator('.share-suggestion-handle')).toHaveText([`@${ivy.handle}`]);
  expect(put).toEqual([theo.handle]);
  // Picking puts the handle into the field, which is what is shared with.
  await dialog.locator('.share-suggestion').click();
  await expect(field(dialog)).toHaveValue(`@${ivy.handle}`);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await field(dialog).fill(`@${stranger.handle}`);
  await field(dialog).press('Enter');
  await expect(row(dialog, stranger.handle)).toBeVisible();
  await expect(row(dialog, ivy.handle)).toHaveCount(0);

  // A full name that only one known person has asks too: names decide nothing.
  await field(dialog).fill('theo example');
  await field(dialog).press('Enter');
  await expect(dialog.getByRole('alert')).toHaveText(ask);
  expect(put).toEqual([theo.handle, stranger.handle]);
});

test('people she knows are suggested, by a list or another tile; the right is changed and the share stopped in the row', async ({ world, server }) => {
  const { mira, theo, ref } = await twoPeople(world, 'sp3');
  const nina = await world.user('sp3nina', { name: 'Nina Example' });
  await mira.page.goto('/');
  const list = (await (await mira.page.request.post('/api/lists', { headers: { origin: server.url }, data: { name: 'Secret club' } })).json()) as { id: string };
  expect(await apiCall(mira.page, server, 'PUT', `/api/lists/${list.id}/members/${nina.handle}`)).toBe(200);
  expect(await apiCall(mira.page, server, 'PUT', `/api/shares/echo/people/${theo.handle}`, { access: 'view' })).toBe(200);
  const dialog = await openShare(mira.page);
  await expect(dialog.locator('.share-suggestion-name')).toHaveText(['Nina Example', 'Theo Example']);
  await field(dialog).fill('the');
  await expect(dialog.locator('.share-suggestion-name')).toHaveText(['Theo Example']);
  await dialog.locator('.share-suggestion').click();
  await expect(field(dialog)).toHaveValue(`@${theo.handle}`);
  await dialog.getByRole('button', { name: 'Share', exact: true }).click();
  const theirRow = row(dialog, theo.handle);
  const access = theirRow.getByRole('combobox', { name: 'What Theo Example may do' });
  await expect(access).toHaveValue('view');
  await expect(dialog.locator('.share-suggestion-name')).toHaveText(['Nina Example']);

  // Only to look at: said on the tile, and its marks are flat.
  await theo.page.goto('/');
  const tile = theo.page.locator(pinned(ref));
  await expect(tile).toHaveAttribute('data-access', 'view');
  await expect(tile.locator('.tile-view-only')).toHaveText('View only');
  await expect(tile.locator('.tile-view-only')).toBeVisible();
  const mark = frame(theo.page, ref).getByRole('checkbox', { name: 'Water the plants' });
  await expect(mark).toBeDisabled();
  await expect(mark).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');

  // More, then less, then nothing: his open board follows each.
  await access.selectOption('edit');
  await expect(tile).toHaveAttribute('data-access', 'edit');
  await expect(tile.locator('.tile-view-only')).toHaveCount(0);
  await expect(mark).toBeEnabled();
  await expect(mark).not.toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
  await access.selectOption('view');
  await expect(tile).toHaveAttribute('data-access', 'view');
  await theirRow.getByRole('button', { name: 'Stop sharing with Theo Example' }).click();
  await expect(theirRow).toHaveCount(0);
  await expect(field(dialog)).toBeFocused();
  await expect(tile).toHaveAttribute('data-state', 'not-shared');

  // Who stopped, and which tile, never its reference; and one press takes it off his board.
  await expect(tile).toContainText('Mira Example stopped sharing “To-do”');
  await expect(tile.locator('.tile-title')).toHaveText('To-do');
  await expect(tile).not.toContainText('@');
  const entry = (await openNotices(theo.page)).locator('.notice', { hasText: 'stopped sharing' });
  await expect(entry).toContainText('Mira Example stopped sharing “To-do”');
  await expect(entry).not.toContainText(ref);
  await theo.page.keyboard.press('Escape');
  await theo.runner.connect();
  await tile.getByRole('button', { name: 'Take it off my board' }).click();
  await expect(tile).toHaveCount(0);
  // Nina's list never came up on anyone's page but Mira's.
  await nina.page.goto('/lists');
  await expect(nina.page.locator(`.row[data-owner="${mira.handle}"]`)).toContainText('Through a list: No tile now');
  await expect(nina.page.getByText('Secret club')).toHaveCount(0);
});

test('someone shared with by name can leave, and is not told that the owner stopped', async ({ world, server }) => {
  const { mira, theo, ref } = await twoPeople(world, 'sp4');
  expect(await apiCall(mira.page, server, 'PUT', `/api/shares/todo/people/${theo.handle}`, { access: 'view' })).toBe(200);
  await theo.page.goto('/');
  await expect(theo.page.locator(pinned(ref))).toHaveAttribute('data-state', 'ok');
  await theo.page.goto('/lists');
  const way = theo.page.locator(`.row[data-owner="${mira.handle}"]`);
  await expect(way).toContainText('With you alone: “To-do”');
  await way.getByRole('button', { name: 'Leave what Mira Example shares: “To-do”' }).click();
  await way.getByRole('button', { name: 'Leave', exact: true }).click();
  await expect(way).toHaveCount(0);
  await theo.page.goto('/');
  await expect(theo.page.locator(pinned(ref))).toContainText('This tile is not shared with you');
  await expect(theo.page.locator(pinned(ref))).not.toContainText('Mira');
});

for (const lang of ['en', 'de'] as const) {
  test(`[${lang}] on a phone the window fits, its targets are 44 px high, and the page and copies wait in the fold`, async ({ world, server }) => {
    const { mira, theo } = await twoPeople(world, `sp5${lang}`, { viewport: { width: 390, height: 844 }, touch: true });
    const page = mira.page;
    if (lang === 'de') expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
    const say = (text: string, values: Record<string, string> = {}) => (lang === 'de' ? G(text, values) : Object.entries(values).reduce((s, [k, v]) => s.replace(`{${k}}`, v), text));
    expect(await apiCall(page, server, 'PUT', `/api/shares/todo/people/${theo.handle}`, { access: 'edit' })).toBe(200);
    expect(await apiCall(page, server, 'PUT', `/api/shares/echo/people/${theo.handle}`, { access: 'view' })).toBe(200);
    await page.goto('/');
    await (await tileMenuEntry(page.locator(pinned('todo')), say('Share'), { exact: true })).click();
    const dialog = page.locator('dialog.share-dialog');
    await expect(row(dialog, theo.handle)).toBeVisible();
    // The keyboard would cover the window before it was read.
    await expect(dialog.getByRole('textbox', { name: say('Name or handle') })).not.toBeFocused();
    await expect(dialog.getByTestId('share-copies')).toHaveCount(0);
    const small = await dialog.evaluate((el) =>
      [...el.querySelectorAll<HTMLElement>('.share-person .input, .share-person .button, .share-person .segmented span, .share-person-row select, .share-person-row button, .share-more > summary')]
        .map((one) => ({ what: one.className || one.tagName, height: one.offsetHeight }))
        .filter((one) => one.height < 44),
    );
    expect(small).toEqual([]);
    // The right is no louder than the rest: the text's colour and weight, at 16 px, so that the phone does not zoom in.
    const right = row(dialog, theo.handle).locator('.share-access');
    await expect(right).toHaveCSS('font-weight', '400');
    await expect(right).toHaveCSS('font-size', '16px');
    await moreWays(dialog);
    await expect(dialog.getByTestId('share-copies')).toBeVisible();
    await expect(dialog.getByRole('checkbox', { name: new RegExp(say('On my page')) })).toBeVisible();
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
}
