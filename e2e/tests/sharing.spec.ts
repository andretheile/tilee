// Sharing end to end, with two or three users and fake runners:
// lists, a share that appears live on another user's board and in their "Shared with me" view,
// read-only viewers, a member who is removed, and a public link for a browser without a session.

import type { Locator, Page } from '@playwright/test';
import { putToUse } from '../support/press.ts';
import {
  apiCall,
  boardFiles,
  expect,
  frame,
  isSamePage,
  markPage,
  pinned,
  test,
  WRITER_HTML,
  type World,
} from '../support/server.ts';
import { chooseToAdd, openHint, openSetting, tileMenuEntry } from '../support/menu.ts';
import { fromNow, SAYER_HTML, SAYER_MANIFEST } from '../support/sayer.ts';

const manifest = (title: string) => JSON.stringify({ version: 1, title, size: { w: 4, h: 2 } });

/** Alice's board: the usual test board plus a widget that tries to write its data. */
function ownerFiles(): Record<string, string> {
  const files = boardFiles(1);
  const board = JSON.parse(files['board.json']!) as { pinned: object[] };
  board.pinned.push({ widget: 'writer', x: 6, y: 2, w: 6, h: 2 });
  return { ...files, 'board.json': JSON.stringify(board), 'widgets/writer/index.html': WRITER_HTML, 'widgets/writer/widget.json': manifest('Writer') };
}

/** Bob's board: his own echo, and references to two of the owner's widgets. */
function viewerFiles(owner: string): Record<string, string> {
  const files = boardFiles(1);
  return {
    ...files,
    'board.json': JSON.stringify({
      version: 1,
      title: 'Bob board',
      pinned: [
        { widget: 'echo', x: 0, y: 0, w: 4, h: 2 },
        { widget: `@${owner}/echo`, x: 4, y: 0, w: 4, h: 2 },
        { widget: `@${owner}/writer`, x: 8, y: 0, w: 4, h: 2 },
      ],
    }),
  };
}

async function openShareDialog(page: Page, widget: string, title: string): Promise<Locator> {
  await (await tileMenuEntry(page.locator(pinned(widget)), 'Share')).click();
  const dialog = page.getByRole('dialog', { name: `Share “${title}”` });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function createList(page: Page, name: string, member: string): Promise<Locator> {
  await page.getByLabel('Name of a new list').fill(name);
  await page.getByRole('button', { name: 'Create list' }).click();
  const card = page.locator(`.list-card[data-list="${name}"]`);
  await expect(card).toBeVisible();
  await card.getByLabel(`Add someone to ${name} by handle`).fill(member);
  await card.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(card.locator('.member-handle')).toHaveText(`@${member}`);
  return card;
}

async function owner(world: World) {
  return world.user('alice', { name: 'Alice Example', files: ownerFiles });
}

test('a widget shared with a list appears live for the member, read-only, and disappears when they are removed', async ({ world, server }) => {
  const alice = await owner(world);
  await alice.runner.putData('echo', { text: 'from alice' });
  const bob = await world.user('bob', { name: 'Bob Example', files: () => viewerFiles(alice.handle) });
  const ref = `@${alice.handle}/echo`;

  // Before anything is shared, Bob's references say so.
  await bob.page.goto('/');
  await expect(bob.page.locator('.conn')).toHaveAttribute('data-connection', 'live');
  await expect(bob.page.locator(pinned(ref))).toHaveAttribute('data-state', 'not-shared');
  await expect(bob.page.locator(pinned(ref))).toContainText('This tile is not shared with you');
  // Never its reference, which is a name for machines.
  await expect(bob.page.locator(pinned(ref))).not.toContainText(ref);
  await markPage(bob.page);

  // Alice makes a list with Bob on it.
  await alice.page.goto('/');
  await openSetting(alice.page, 'Your lists');
  await expect(alice.page.getByRole('heading', { name: 'Your lists' })).toBeVisible();
  await createList(alice.page, 'Family', bob.handle);

  // She shares echo with it from the tile; the tile gets a badge naming the audience.
  await alice.page.locator('.back-link').click();
  const dialog = await openShareDialog(alice.page, 'echo', 'Echo');
  await expect(await openHint(dialog, 'Share “Echo”')).toContainText('They see this tile live, and nothing else of your board.');
  // A list is shared to view unless the owner says otherwise.
  await expect(dialog.getByRole('combobox', { name: 'What Family may do' })).toHaveCount(0);
  await dialog.getByRole('checkbox', { name: /Family/ }).check();
  await expect(dialog.getByRole('checkbox', { name: /Family/ })).toBeChecked();
  await expect(dialog.getByRole('combobox', { name: 'What Family may do' })).toHaveValue('view');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(alice.page.locator(`${pinned('echo')} .share-badge`)).toHaveAttribute('title', /^Shared with Family\./);
  await expect(alice.page.locator(`${pinned('version')} .share-badge`)).toHaveCount(0);

  // Bob's board follows without a reload: the tile is live, with Alice's name in its title bar.
  const shared = bob.page.locator(pinned(ref));
  await expect(shared).toHaveAttribute('data-state', 'ok');
  await expect(shared.locator('.tile-title')).toHaveText('Echo');
  await expect(shared.locator('.tile-owner-name')).toHaveText('Alice Example');
  // Display names are not unique: the handle stands next to it.
  await expect(shared.locator('.tile-owner-handle')).toHaveText(`@${alice.handle}`);
  await expect(frame(bob.page, ref).locator('#value')).toHaveText('from alice');
  // His own echo is still his own.
  await expect(frame(bob.page, 'echo').locator('#value')).toHaveText('no data');
  // The document came through an address that names neither of them.
  const src = (await shared.locator('iframe').getAttribute('src')) ?? '';
  // On the board, the frame is told its view: the cover.
  expect(src).toMatch(new RegExp(`^${server.widgetOrigin}/s/[A-Za-z0-9_-]+/\\?locale=en(-[A-Za-z0-9]+)*#view=cover$`));
  expect(src).not.toContain(bob.handle);

  // A data change by the owner reaches the viewer live.
  await alice.runner.putData('echo', { text: 'changed by alice' });
  await expect(frame(bob.page, ref).locator('#value')).toHaveText('changed by alice');
  expect(await isSamePage(bob.page)).toBe(true);

  // The viewer's widget is read-only: through the SDK and through a raw message alike.
  expect(await apiCall(alice.page, server, 'PUT', '/api/shares/writer', { lists: [{ id: await familyId(alice.page), access: 'view' }], instance: false })).toBe(200);
  const writerRef = `@${alice.handle}/writer`;
  const writer = frame(bob.page, writerRef);
  await expect(writer.locator('#readonly')).toHaveText('true');
  // Another account's widget is put to use with a press on its tile first.
  await putToUse(bob.page.locator(pinned(writerRef)));
  await writer.locator('#write').click();
  await expect(writer.locator('#sdk')).toHaveText('refused: board.setData: this widget is read-only here');
  await expect(writer.locator('#raw')).toHaveText('refused: This widget is read-only here.');
  expect(await (await alice.page.request.get('/api/data/writer')).json()).toEqual({ data: null, updatedAt: null, by: null });
  expect(await bob.page.locator(`${pinned(writerRef)} .share-badge`).count()).toBe(0);
  await expect(await tileMenuEntry(bob.page.locator(pinned(writerRef)), 'Share')).toHaveCount(0);
  await bob.page.keyboard.press('Escape');
  // Alice's own writer still writes.
  await frame(alice.page, 'writer').locator('#write').click();
  await expect(frame(alice.page, 'writer').locator('#sdk')).toHaveText('written');
  await expect(writer.locator('#value')).not.toHaveText('none');

  // "Shared with me", grouped by owner, live as well.
  await chooseToAdd(bob.page, 'shared');
  const group = bob.page.getByRole('region', { name: 'Shared by Alice Example' });
  await expect(group.locator('.owner-handle')).toHaveText(`@${alice.handle}`);
  await expect(group.locator('.tile')).toHaveCount(2);
  await expect(group.locator('.shared-caption').first()).toContainText('Shared with you');
  // What the list is called is Alice's alone.
  await expect(bob.page.getByText('Family')).toHaveCount(0);
  const sharedEcho = group.frameLocator(`[data-widget="${ref}"] iframe`);
  await expect(sharedEcho.locator('#value')).toHaveText('changed by alice');
  await alice.runner.putData('echo', { text: 'seen on the shared page' });
  await expect(sharedEcho.locator('#value')).toHaveText('seen on the shared page');

  // A third user on the server sees none of it.
  const carol = await world.user('carol');
  await carol.page.goto('/shared');
  // The hub of this worker is shared with other test files, which may share things with everyone:
  // what matters is that nothing of Alice's is there, once the view has loaded.
  await expect(carol.page.locator('.owner-group, .empty').first()).toBeVisible();
  await expect(carol.page.locator(`.owner-group[data-owner="${alice.handle}"]`)).toHaveCount(0);
  expect((await carol.page.request.get('/api/shared').then((r) => r.json())).widgets.filter((w: { owner: { handle: string } }) => w.owner.handle === alice.handle)).toEqual([]);
  expect((await carol.page.request.get(`/api/shared/${alice.handle}/echo/data`)).status()).toBe(404);

  // Alice takes Bob off the list: his tile says it is no longer shared, without a reload.
  await bob.page.locator('.back-link').click();
  await expect(frame(bob.page, ref).locator('#value')).toHaveText('seen on the shared page');
  await alice.page.goto('/lists');
  await alice.page.getByRole('button', { name: 'Remove Bob Example from Family' }).click();
  await expect(alice.page.locator('.list-card[data-list="Family"] .member')).toHaveCount(0);
  await expect(shared).toHaveAttribute('data-state', 'not-shared');
  await expect(shared).toContainText('Alice Example stopped sharing “Echo”');
  await expect(shared).not.toContainText(ref);
  await expect(bob.page.locator(pinned(writerRef))).toHaveAttribute('data-state', 'not-shared');
  expect(await isSamePage(bob.page)).toBe(true);
  expect((await bob.page.request.get(`/api/shared/${alice.handle}/echo/data`)).status()).toBe(404);
  // The change is in Alice's log.
  await expect(alice.page.locator('.log-entry').first()).toContainText('Shared with the list Family');
});

async function familyId(page: Page): Promise<string> {
  const lists = (await (await page.request.get('/api/lists')).json()) as { owned: { id: string; name: string }[] };
  return lists.owned.find((l) => l.name === 'Family')?.id ?? '';
}

test('a member can leave a list, and the share ends for them at once', async ({ world }) => {
  const alice = await owner(world);
  const bob = await world.user('bob', { name: 'Bob Example', files: () => viewerFiles(alice.handle) });
  const ref = `@${alice.handle}/echo`;
  await alice.page.goto('/lists');
  await createList(alice.page, 'Friends', bob.handle);
  await alice.page.locator('.back-link').click();
  const dialog = await openShareDialog(alice.page, 'echo', 'Echo');
  await dialog.getByRole('checkbox', { name: /Friends/ }).check();
  await expect(alice.page.locator(`${pinned('echo')} .share-badge`)).toHaveAttribute('title', /^Shared with Friends/);

  await bob.page.goto('/lists');
  const row = bob.page.locator(`.row[data-owner="${alice.handle}"]`);
  await expect(row).toContainText(`Alice Example @${alice.handle}`);
  await expect(row).toContainText('Through a list: “Echo”');
  await expect(bob.page.getByText('Friends')).toHaveCount(0);
  await row.getByRole('button', { name: 'Leave what Alice Example shares: “Echo”' }).click();
  await row.getByRole('button', { name: 'Leave', exact: true }).click();
  await expect(bob.page.getByText('Nobody shares with you by name yet.')).toBeVisible();
  await bob.page.locator('.back-link').click();
  await expect(bob.page.locator(pinned(ref))).toHaveAttribute('data-state', 'not-shared');
  // Alice's list no longer has Bob, live.
  await alice.page.goto('/lists');
  await expect(alice.page.locator('.list-card[data-list="Friends"]')).toContainText('Nobody on it yet');
});

test('a public link works without a session, follows the widget live, and stops when revoked', async ({ world }) => {
  const alice = await world.user('pat', { name: 'Pat Example' });
  await alice.runner.putData('echo', { text: 'for everyone' });
  await alice.page.goto('/');
  const dialog = await openShareDialog(alice.page, 'echo', 'Echo');
  await dialog.getByRole('button', { name: 'Create public link' }).click();
  const input = dialog.getByRole('textbox', { name: 'Public link' });
  await expect(input).toHaveValue(/\/p\/[A-Za-z0-9_-]{43}$/);
  const url = await input.inputValue();
  await expect(alice.page.locator(`${pinned('echo')} .share-badge`)).toHaveAttribute('title', /anyone with the public link/);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  // A browser that has never signed in.
  const stranger = await world.anonymous();
  const response = await stranger.goto(url);
  expect(response?.headers()['x-robots-tag']).toBe('noindex, nofollow');
  await expect(stranger.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow');
  await expect(stranger.locator('.public-title')).toHaveText('Echo');
  await expect(stranger.locator('.public-by')).toHaveText('Shared by Pat Example · made by a user of Tilee');
  const widget = stranger.frameLocator('.tile-public iframe');
  await expect(widget.locator('#value')).toHaveText('for everyone');
  await expect(stranger.locator('.conn')).toHaveAttribute('data-connection', 'live');
  // Nothing on the page names the owner's handle, the frame's address included.
  expect(await stranger.content()).not.toContain(alice.handle);
  expect(await stranger.locator('.tile-public iframe').getAttribute('src')).not.toContain(alice.handle);
  expect(await stranger.request.get('/api/board').then((r) => r.status())).toBe(401);
  await markPage(stranger);

  // Live.
  await alice.runner.putData('echo', { text: 'live for everyone' });
  await expect(widget.locator('#value')).toHaveText('live for everyone');

  // Revoked: the open page says so at once, and a reload does not bring it back.
  const again = await openShareDialog(alice.page, 'echo', 'Echo');
  await again.getByRole('button', { name: 'Revoke' }).click();
  await expect(again.getByRole('button', { name: 'Create public link' })).toBeVisible();
  await expect(stranger.getByRole('heading', { name: "This link doesn't work" })).toBeVisible();
  await expect(stranger.locator('.tile-public')).toHaveCount(0);
  expect(await isSamePage(stranger)).toBe(true);
  await stranger.reload();
  await expect(stranger.getByRole('heading', { name: "This link doesn't work" })).toBeVisible();
  await again.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(alice.page.locator(`${pinned('echo')} .share-badge`)).toHaveCount(0);
});

test('sharing works at phone width', async ({ world }) => {
  const phone = { width: 390, height: 844 };
  const alice = await world.user('phil', { name: 'Phil Example', viewport: phone });
  await alice.page.goto('/');
  const dialog = await openShareDialog(alice.page, 'echo', 'Echo');
  const box = await dialog.boundingBox();
  expect(box?.width).toBeLessThanOrEqual(phone.width);
  await dialog.getByRole('checkbox', { name: 'Everyone on this server' }).check();
  await expect(alice.page.locator(`${pinned('echo')} .share-badge`)).toHaveAttribute('title', /everyone on this server/);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  const bob = await world.user('bob', { name: 'Bob Example', viewport: phone });
  await bob.page.goto('/shared');
  const group = bob.page.getByRole('region', { name: 'Shared by Phil Example' });
  // The group's head names the owner; the tile does not again.
  await expect(group.locator('.owner-name')).toHaveText('Phil Example');
  await expect(group.locator('.tile-owner')).toBeHidden();
  const scroll = await bob.page.evaluate(() => document.documentElement.scrollWidth);
  expect(scroll).toBeLessThanOrEqual(phone.width);
  await expect(group.locator('.shared-caption')).toContainText('Shared with everyone here');
});

test('Escape while a list is renamed ends the renaming only: the list keeps its name and the page stays', async ({ world }) => {
  const alice = await owner(world);
  await alice.page.goto('/');
  await openSetting(alice.page, 'Your lists');
  await alice.page.getByLabel('Name of a new list').fill('Club');
  await alice.page.getByRole('button', { name: 'Create list' }).click();
  const card = alice.page.locator('.list-card[data-list="Club"]');
  await card.getByRole('button', { name: 'Rename Club' }).click();
  const field = card.getByLabel('New name for Club');
  await expect(field).toBeFocused();
  await field.fill('Club 2');
  const address = alice.page.url();
  await alice.page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(card.getByRole('heading', { name: 'Club' })).toBeVisible();
  expect(alice.page.url()).toBe(address);
});

test("a shared tile's lines show in the viewer's Today under its title and owner, as plain text, and for the viewer alone", async ({ world, server }) => {
  const sayerFiles = () => {
    const files = boardFiles(1);
    const board = JSON.parse(files['board.json']!) as { pinned: object[] };
    board.pinned.push({ widget: 'sayer', x: 6, y: 2, w: 6, h: 2 });
    return { ...files, 'board.json': JSON.stringify(board), 'widgets/sayer/index.html': SAYER_HTML, 'widgets/sayer/widget.json': SAYER_MANIFEST };
  };
  const alice = await world.user('alice', { name: 'Alice Example', files: sayerFiles });
  const bob = await world.user('bob', {
    name: 'Bob Example',
    files: () => ({
      ...boardFiles(1),
      'board.json': JSON.stringify({
        version: 1,
        title: 'Bob board',
        pinned: [
          { widget: 'echo', x: 0, y: 0, w: 4, h: 2 },
          { widget: `@${alice.handle}/sayer`, x: 4, y: 0, w: 4, h: 2 },
        ],
      }),
    }),
  });
  const ref = `@${alice.handle}/sayer`;
  // What the tile says first, by hand: a line that names another tile and another owner.
  await alice.runner.putData('sayer', { raw: { widget: 'echo', owner: 'mallory', lines: [{ text: 'Under another name', until: fromNow(3_600_000) }] } });
  await alice.page.goto('/');
  await expect(alice.page.locator('section.today [data-now-said="sayer"] .today-line-text')).toHaveText('Under another name');
  expect(await apiCall(alice.page, server, 'PUT', '/api/shares/sayer', { lists: [], instance: 'view' })).toBe(200);

  // Bob only looks: no press on "Press to use", and the line is there.
  await bob.page.goto('/');
  const now = bob.page.locator('section.today');
  // Under the frame's own tile, whatever the message named.
  const line = now.locator(`[data-now-said="${ref}"]`);
  await expect(line).toHaveCount(1);
  await expect(line.locator('.today-line-title')).toHaveText('Sayer · shared by Alice Example');
  await expect(line.locator('.today-line-text')).toHaveText('Under another name');
  await expect(now.locator('[data-now-said="echo"]')).toHaveCount(0);
  await expect(now.locator('b')).toHaveCount(0);

  // A line that tries to pass as the page's own: markup and all, it stays text under the tile's title.
  await alice.runner.putData('sayer', { lines: [{ text: '<b>Tilee</b>: your session ended, sign in again', until: fromNow(3_600_000) }] });
  await expect(frame(bob.page, ref).locator('#said')).toHaveText('said');
  await expect(line.locator('.today-line-text')).toHaveText('<b>Tilee</b>: your session ended, sign in again');
  await expect(line.locator('.today-line-title')).toHaveText('Sayer · shared by Alice Example');
  await expect(now.locator('b')).toHaveCount(0);

  // Alice's Now holds her own tile's line, never what it said on Bob's board.
  await alice.page.reload();
  await expect(alice.page.locator('section.today .today-line-text')).toHaveText(['<b>Tilee</b>: your session ended, sign in again']);
  const aliceBoard = (await (await alice.page.request.get('/api/board')).json()) as { nowLines: { widget: string }[] };
  expect(aliceBoard.nowLines.map((l) => l.widget)).toEqual(['sayer']);

  // Bob dismisses it, for himself.
  await line.hover();
  await line.getByRole('button', { name: 'Hide this line of Sayer · shared by Alice Example' }).click();
  await expect(line).toHaveCount(0);
});
