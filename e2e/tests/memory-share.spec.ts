// Notes shown to others, in the browser: a page says who sees it, note by note, and the window to show it
// says what goes along; the other person is asked once in the bell and sees those notes and nothing else.
// The person's own correction reaches them at once, an assistant's change waits for a yes. In the picture
// somebody else's pages stand in a field of their own, linked only by the person's own lines. Whoever has
// no workspace sees what is shown to them on "Shared with me", and anybody can want none of it.
//
// What the hub decides is tested in e2e/api/sharing/notes-*.test.ts. With SHOTS_DIR set, the tests also
// leave pictures there.

import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { memoryManifest } from '../../rules/tile-kinds.ts';
import type { FakeRunner } from '../support/fake-runner.ts';
import { family, notedPage } from '../support/known-pages.ts';
import { workspaceOffline } from '../support/menu.ts';
import { api, fitsWidth } from '../support/page.ts';
import { apiCall, boardFiles, expect, test, type World } from '../support/server.ts';

type Server = Parameters<typeof apiCall>[1];

const SHOTS = process.env.SHOTS_DIR;

interface Look {
  mode?: string;
  style?: string;
  width?: number;
  language?: 'de';
}

const files = ({ mode = 'light', style = 'day' }: Look) => () => ({
  ...(boardFiles(1) as Record<string, string>),
  'board.json': JSON.stringify({ version: 1, title: 'Our board', pinned: [{ widget: 'memory', x: 0, y: 0, w: 4, h: 4 }] }),
  'theme.json': JSON.stringify({ version: 1, mode, style }),
  'widgets/memory/widget.json': memoryManifest(),
});

const TRIP = 'memory/board/trip.md';
/** Jonas' notes: a trip with four, of which one is for nobody, one from a mail and one about health. */
const trip = (): Record<string, string> => ({
  [TRIP]: notedPage('trip00', 'Christmas in Lindau', 'plan', 'Three days by the lake.', [
    { text: 'The train leaves at nine on the 24th. [[arrival|how we get there]]', ago: 2 },
    { text: 'Ann’s present is hidden in the cellar.', ago: 1 },
    { text: 'The guest house has a room on the ground floor.', ago: 6, from: 'mail' },
    { text: 'Grandpa needs his medicine at six.', ago: 8 },
  ]),
  'memory/board/arrival.md': notedPage('arri00', 'The way there', 'plan', 'By train, with one change.', [{ text: 'Change in Ulm, eleven minutes. needs [[trip|the day]]', ago: 9 }]),
  'memory/board/house.md': notedPage('hous00', 'Guest house', 'place', 'Two streets from the harbour.', [{ text: 'Breakfast from eight. [[trip|we stay there]]', ago: 12 }]),
  'memory/board/ruth.md': notedPage('ruth77', 'Ruth', 'person', 'Cooks on the first evening.', [{ text: 'Likes to be called before noon. [[trip|cooks for all]]', ago: 14 }]),
});
/** Ann's own: the family, and Lindau depends on what Jonas shows her. */
const ours = (jonas: string): Record<string, string> => ({
  ...family(),
  'memory/board/lindau.md': notedPage('lind00', 'Lindau', 'place', 'Where the grandparents live.', [
    { text: `We go there for Christmas. needs [[@${jonas}/p-trip00|his plan]]`, ago: 0 },
    { text: 'Ruth and Otto live there. [[ruth|lives there]]', ago: 80 },
    { text: `The harbour is close. [[@${jonas}/f-hous0000|where we sleep]] [[@${jonas}/p-hidden1|a secret]]`, ago: 81 },
  ]),
});

const phone = (width: number) => ({ viewport: { width, height: width < 720 ? 844 : 900 }, touch: width < 720 });

/** Jonas and Ann, who know each other: Jonas is on their board with the pages, Ann too. */
async function two(world: World, server: Server, prefix: string, look: { jonas?: Look; ann?: Look; notes?: (jonas: string) => Record<string, string> } = {}) {
  const jonas = await world.user(`${prefix}j`, { name: 'Jonas Example', files: files(look.jonas ?? {}), notes: trip(), ...phone(look.jonas?.width ?? 1440) });
  const ann = await world.user(`${prefix}a`, { name: 'Ann Example', files: files(look.ann ?? {}), notes: (look.notes ?? ours)(jonas.handle), ...phone(look.ann?.width ?? 1440) });
  expect((await api(jonas.page, server.url, 'POST', '/api/lists', { name: 'Family' })).status).toBeLessThan(300);
  const { owned } = (await api(jonas.page, server.url, 'GET', '/api/lists')).body as { owned: { id: string }[] };
  expect((await api(jonas.page, server.url, 'PUT', `/api/lists/${owned[0]!.id}/members/${ann.handle}`)).status).toBeLessThan(300);
  await jonas.runner.connect();
  await ann.runner.connect();
  for (const [one, { language } = {} as Look] of [[jonas, look.jonas], [ann, look.ann]] as const) {
    if (language) expect(await apiCall(one.page, server, 'PUT', '/api/me', { language })).toBe(200);
    await one.page.goto('/');
    if (!language) await workspaceOffline(one.page, false);
  }
  return { jonas, ann };
}
type Someone = { page: Page; handle: string; runner: FakeRunner };

/** `who` shows `person` notes of a page without the window, which has a test of its own. */
async function shows(server: Server, who: Someone, person: string, file: string, facts: string[]): Promise<void> {
  const { body } = await api(who.page, server.url, 'POST', '/api/notes/page', { set: null, path: file });
  expect((await api(who.page, server.url, 'POST', '/api/notes/show', { set: null, path: file, sha: body.page.sha, person, facts })).body).toHaveProperty('readers');
}
const showsAll = async (server: Server, jonas: Someone, ann: Someone) => {
  await shows(server, jonas, ann.handle, 'trip.md', ['f-trip0000']);
  await shows(server, jonas, ann.handle, 'arrival.md', ['f-arri0000']);
  await shows(server, jonas, ann.handle, 'house.md', ['f-hous0000']);
  await shows(server, jonas, ann.handle, 'ruth.md', ['f-ruth7700']);
};
const looks = async (server: Server, who: Someone, owner: string) => expect(await apiCall(who.page, server, 'PUT', `/api/shown-notes/${owner}`, { answer: 'look' })).toBe(200);

const opened = (on: Page): Locator => on.getByTestId('memory');
const picture = (on: Page): Locator => on.getByTestId('memory-picture');
const centre = (on: Page): Locator => picture(on).locator('.memory-dot[data-centre]');
const theirs = (on: Page): Locator => picture(on).locator('.memory-dot[data-theirs]');
const readers = (on: Page): Locator => on.getByTestId('note-readers');
const note = (on: Page | Locator, text: string): Locator => on.getByTestId('knows-fact').filter({ hasText: text });
const seenBy = (on: Page | Locator, text: string): Locator => note(on, text).getByTestId('note-reader');
const windowOf = (on: Page): Locator => on.getByTestId('show-notes');
const looked = (on: Page): Locator => on.getByTestId('looked-at');

const still = (on: Page) => on.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished)));
async function shot(on: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await still(on);
  await on.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}
/** How far the text of each of these is apart from what is behind it, the least of them. */
const contrast = (texts: Locator): Promise<number> =>
  texts.evaluateAll((all) => {
    const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    // A colour as it is painted, whichever way it is written.
    const light = (color: string) => {
      pen.clearRect(0, 0, 1, 1);
      pen.fillStyle = color;
      pen.fillRect(0, 0, 1, 1);
      const [r, g, b] = [...pen.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
    };
    return Math.min(...all.map((el) => {
      const [text, behind] = [light(getComputedStyle(el).color), light(getComputedStyle(el).backgroundColor)];
      return Math.max(text, behind) / Math.min(text, behind);
    }));
  });
/** Everything written in the field of somebody else's pages. */
const inTheField = (on: Page): Locator => picture(on).locator('.memory-theirs > bdi, .memory-dot[data-theirs] > .memory-name');
async function openMemory(on: Page): Promise<void> {
  await on.locator('.zone-pinned .tile[data-widget="memory"]').getByTestId('memory-rest').click();
  await expect(opened(on)).toBeVisible();
}
async function goTo(on: Page, title: string): Promise<void> {
  await opened(on).getByRole('searchbox').fill(title);
  await opened(on).locator('.memory-found').getByRole('button', { name: title }).first().click();
  await expect(centre(on)).toHaveAccessibleName(new RegExp(`^${title}, `));
}

test('a page is shown note by note: the window says what goes along, the other is asked once, and sees that and no more', async ({ world, server }) => {
  const { jonas, ann } = await two(world, server, 'mh1');
  const { page } = jonas;
  await openMemory(page);
  await goTo(page, 'Christmas in Lindau');
  await expect(readers(page)).toContainText('Only you see this page.');
  await expect(page.getByTestId('note-reader')).toHaveCount(0);

  await readers(page).getByRole('button', { name: 'Show this page…' }).click();
  await expect(windowOf(page)).toHaveAccessibleName('Show “Christmas in Lindau”');
  // Somebody the hub knows by no name is as unknown as a page account, and nobody is suggested but whom Jonas knows.
  await expect(windowOf(page).locator('.share-suggestion')).toHaveText([/Ann Example/]);
  await windowOf(page).locator('.share-suggestion').click();
  const ticks = windowOf(page).getByRole('checkbox');
  await expect(windowOf(page).getByRole('heading', { name: 'What Ann Example sees' })).toBeFocused();
  // What somebody else wrote and what is about health is not ticked, and says why.
  await expect(ticks).toHaveCount(4);
  expect(await ticks.evaluateAll((all: HTMLInputElement[]) => all.map((one) => one.checked))).toEqual([true, true, false, false]);
  await expect(windowOf(page).locator('.show-ticks li').nth(2)).toContainText('From a mail. Somebody else wrote this.');
  await expect(windowOf(page).locator('.show-ticks li').nth(3)).toContainText('This seems to be about health.');
  await ticks.nth(1).uncheck();
  await expect(windowOf(page).getByTestId('show-preview')).toContainText('Three days by the lake.');
  await expect(windowOf(page).getByTestId('looked-at')).toHaveText([/The train leaves at nine on the 24th\./]);
  // The words of its link are read before the press, with when she gets them.
  await expect(windowOf(page).locator('.show-ticks li').first()).toContainText('With a link to “The way there”: how we get there.');
  await expect(windowOf(page).getByTestId('looked-at').locator('.knows-link')).toHaveText(['The way therehow we get there']);
  await expect(windowOf(page)).toContainText('A link and its words are there for Ann Example as soon as they see the page it leads to as well.');
  await shot(page, 'share-window-light');
  await windowOf(page).getByRole('button', { name: 'Show Ann Example' }).click();
  await expect(windowOf(page)).toHaveCount(0);
  await expect(readers(page)).toContainText('Ann Example sees 1 of 4 notes on this page.');
  await expect(seenBy(page, 'The train leaves')).toContainText('You and Ann Example');
  await expect(seenBy(page, 'present is hidden')).toContainText('Only you');
  await expect(opened(page)).toContainText('Whatever your assistant adds here stays yours until you show it.');
  await shot(page, 'share-page-light');

  // Ann is asked, with no word of what it is.
  await ann.page.getByTestId('notices-button').click();
  const asked = ann.page.getByTestId('notices-panel').locator('[data-group="waiting"] li').filter({ hasText: 'Jonas Example wants to show you 1 page of their notes' });
  await expect(asked).toHaveCount(1);
  await expect(ann.page.locator('body')).not.toContainText('The train leaves');
  await shot(ann.page, 'share-bell-light');
  await asked.getByRole('button', { name: 'Look' }).click();
  const shown = ann.page.getByTestId('notes-of');
  await expect(shown).toHaveAccessibleName('Notes of Jonas Example');
  await expect(looked(ann.page)).toHaveCount(1);
  await expect(looked(ann.page)).toContainText('The train leaves at nine on the 24th.');
  // The link leads to a page she does not see: nothing is there, and nothing says that something is missing.
  await expect(shown.locator('.knows-link')).toHaveCount(0);
  for (const text of ['present', 'guest house', 'medicine', 'The way there', 'hidden']) await expect(shown).not.toContainText(text);
  await shot(ann.page, 'share-look-light');
  // Asked once: the question is gone, also after another page.
  await shown.getByRole('button', { name: 'Close' }).click();
  await shows(server, jonas, ann.handle, 'arrival.md', ['f-arri0000']);
  await ann.page.reload();
  await ann.page.getByTestId('notices-button').click();
  await expect(ann.page.getByTestId('notices-empty')).toBeVisible();
});

test('one press shows a note more, or stops it; a correction reaches the other at once, and the field says so before', async ({ world, server }) => {
  const { jonas, ann } = await two(world, server, 'mh2');
  const { page } = jonas;
  await shows(server, jonas, ann.handle, 'trip.md', ['f-trip0000']);
  await looks(server, ann, jonas.handle);
  await openMemory(page);
  await goTo(page, 'Christmas in Lindau');
  await seenBy(page, 'The guest house').getByRole('button', { name: /^Show Ann Example/ }).click();
  await expect(readers(page)).toContainText('Ann Example sees 2 of 4 notes on this page.');
  // The same button says the other thing now and keeps the focus.
  await expect(seenBy(page, 'The guest house').getByRole('button', { name: /^Stop showing/ })).toBeFocused();
  await ann.page.goto('/shared');
  const open = async () => {
    await ann.page.getByTestId('notes-shown-me').getByRole('button', { name: /Christmas in Lindau/ }).click();
    await expect(ann.page.getByTestId('their-page')).toBeVisible();
  };
  await open();
  await expect(looked(ann.page)).toHaveCount(2);

  await note(page, 'The train leaves').getByRole('button', { name: /^Change/ }).click();
  await expect(note(page, '').locator('.knows-edit').first()).toContainText('Ann Example sees this note, and gets your new words as soon as you save.');
  await page.getByRole('textbox', { name: 'Change this note' }).fill('The train leaves at ten on the 24th.');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(looked(ann.page).filter({ hasText: 'The train leaves at ten on the 24th.' })).toHaveCount(1);
  await expect(page.getByTestId('older-words')).toHaveCount(0);

  await seenBy(page, 'The guest house').getByRole('button', { name: /^Stop showing/ }).click();
  await expect(seenBy(page, 'The guest house')).toContainText('Only you');
  await expect(looked(ann.page)).toHaveCount(1);
  // Deleted, the last one takes the page along: it is gone from her window as she looks at it.
  await note(page, 'The train leaves').getByRole('button', { name: /^Delete/ }).click();
  await expect(readers(page)).toContainText('Only you see this page.');
  await expect(ann.page.getByTestId('notes-of')).toContainText('Nothing is shown to you here now.');
  await expect(ann.page.getByTestId('notes-shown-me')).toHaveCount(0);
});

test('what an assistant changes waits: the other sees the older words until the person says yes, and what it adds stays the person’s', async ({ world, server }) => {
  const { jonas, ann } = await two(world, server, 'mh3');
  const { page, runner } = jonas;
  await shows(server, jonas, ann.handle, 'trip.md', ['f-trip0000', 'f-trip0002']);
  await looks(server, ann, jonas.handle);
  const was = runner.notes.files.get(TRIP)!;
  runner.notes.files.set(TRIP, `${was.replace('leaves at nine', 'leaves at seven').replace('title: Christmas in Lindau', 'title: The surprise')}- 2026-12-20: Ann must not know. <!-- f-news0001 you - -->\n`);
  await page.goto('/');
  await openMemory(page);
  // It is among what there is to check, and leads to the page.
  await opened(page).getByTestId('memory-check').click();
  const row = page.getByTestId('to-check').locator('[data-why="older"]');
  await expect(row).toContainText('“The surprise” is another one now, and somebody you show it to still sees the older words.');
  await row.getByRole('button', { name: 'Look at it' }).click();
  await expect(centre(page)).toHaveAccessibleName('The surprise, Plan');
  const older = page.getByTestId('older-words');
  await expect(older).toHaveCount(2);
  await expect(readers(page).getByTestId('older-words')).toContainText('Christmas in Lindau');
  await expect(note(page, 'leaves at seven').getByTestId('older-words')).toContainText('The train leaves at nine on the 24th.');
  await expect(seenBy(page, 'Ann must not know')).toContainText('Only you');
  await shot(page, 'share-older-light');
  await ann.page.goto('/shared');
  const hers = ann.page.getByTestId('notes-shown-me');
  await hers.getByRole('button', { name: /Christmas in Lindau/ }).click();
  await expect(looked(ann.page)).toHaveText([/room on the ground floor/, /leaves at nine/]);

  await note(page, 'leaves at seven').getByRole('button', { name: 'Show Ann Example the new words' }).click();
  await expect(older).toHaveCount(1);
  await expect(looked(ann.page)).toHaveText([/room on the ground floor/, /leaves at seven/]);
  // The one yes was to that note: the title waits for its own.
  await expect(hers).toContainText('Christmas in Lindau');
  await readers(page).getByRole('button', { name: 'Show Ann Example the new words' }).click();
  await expect(older).toHaveCount(0);
  await expect(hers).toContainText('The surprise');
  // What is left there is the question about the mail.
  await expect(opened(page).getByTestId('memory-check')).toHaveText('To check 1');
  await opened(page).getByTestId('memory-check').click();
  await expect(page.getByTestId('to-check')).toContainText('Is it right?');
  await expect(row).toHaveCount(0);
  await expect(ann.page.locator('body')).not.toContainText('Ann must not know');
});

test('in the picture somebody else’s pages stand in a field of their own, linked by the person’s own lines, and only as long as they are shown', async ({ world, server }) => {
  const { jonas, ann } = await two(world, server, 'mh4');
  const { page } = ann;
  await showsAll(server, jonas, ann);
  await openMemory(page);
  await goTo(page, 'Lindau');
  // Before she said that she wants to look nothing is there, nor of a link that leads nowhere.
  await expect(theirs(page)).toHaveCount(0);
  await expect(opened(page)).not.toContainText('Jonas');
  await expect(opened(page)).not.toContainText('secret');
  await looks(server, ann, jonas.handle);
  await expect(theirs(page)).toHaveCount(4);
  await expect(picture(page).locator('.memory-theirs')).toHaveText(['Notes of Jonas Example']);
  await expect(centre(page)).toHaveAccessibleName('Lindau, Place');
  // Two lines are hers, each to the page that has the note, and one says what depends on what.
  const lists = opened(page).locator('.memory-links');
  await expect(lists).toHaveCount(2);
  await expect(lists.nth(1)).toContainText('Linked with notes of Jonas Example');
  await expect(lists.nth(1).locator('.knows-entry')).toHaveText([/Christmas in Lindau, Plan\s*his plan\s*“Lindau” depends on this/, /Guest house, Place\s*where we sleep/]);
  await expect(picture(page).locator('.memory-far:not(.memory-side)')).toHaveCount(2);
  await expect(opened(page)).not.toContainText('secret');
  await expect(inTheField(page)).toHaveCount(5);
  expect(await contrast(inTheField(page))).toBeGreaterThanOrEqual(7);
  await shot(page, 'share-graph-light');

  // Everything at once: a field for Jonas below her own.
  await opened(page).getByRole('button', { name: 'Everything at once' }).click();
  const sky = page.getByTestId('memory-sky');
  await expect(sky).toContainText('10 pages of yours, 4 that Jonas Example shows you');
  await expect(sky.locator('.memory-dot[data-theirs]')).toHaveCount(4);
  await shot(page, 'share-sky-light');

  // One of Jonas' pages in the middle is only looked at, and can be said to be the same as one of hers.
  await sky.getByRole('button', { name: /^Ruth, Person, Notes of Jonas Example/ }).click();
  const side = page.getByTestId('their-page');
  await expect(side).toContainText('Likes to be called before noon.');
  await expect(side.getByRole('button', { name: /^(Change|Delete)/ })).toHaveCount(0);
  await expect(side).toContainText('Only to look. Jonas Example decides what stands here.');
  await shot(page, 'share-theirs-light');
  await side.getByRole('button', { name: 'The same as a page of mine…' }).click();
  await side.getByRole('combobox').selectOption({ label: 'Grandma Ruth' });
  await side.getByRole('button', { name: 'Link them' }).click();
  await expect(side.locator('.memory-links').nth(1)).toHaveText(/Linked with your notes\s*GGrandma Ruth, Person\s*the same/);
  expect(ann.runner.notes.files.get('memory/board/ruth.md')).toContain(`This is the same as a page that @${jonas.handle} shows me. [[@${jonas.handle}/p-ruth77|the same]]`);
  // Only she sees that line: nothing of it reaches Jonas.
  expect(JSON.stringify((await api(jonas.page, server.url, 'GET', '/api/shown-notes')).body)).toBe('{"offers":[],"from":[],"never":[]}');
  await side.getByRole('button', { name: /Grandma Ruth/ }).click();
  await expect(centre(page)).toHaveAccessibleName('Grandma Ruth, Person');

  // Jonas stops: dots, field and lines are gone at once, and nothing says that they were there.
  expect(await apiCall(jonas.page, server, 'POST', '/api/notes/unshow', { person: ann.handle, entry: null })).toBe(200);
  await expect(theirs(page)).toHaveCount(0);
  await expect(picture(page).locator('.memory-theirs')).toHaveCount(0);
  await expect(opened(page).locator('.memory-links')).toHaveCount(1);
});

test('without a workspace: the question, the pages and the way to want none are on “Shared with me”; the owner sees whom they show what', async ({ world, server }) => {
  const { jonas } = await two(world, server, 'mh5');
  // Nobody runs anything for Ben.
  const { page, handle } = await world.user('mh5b', { name: 'Ben Example' });
  await shows(server, jonas, handle, 'trip.md', ['f-trip0000']);
  await shows(server, jonas, handle, 'house.md', ['f-hous0000']);
  await page.goto('/shared');
  const shown = page.getByTestId('notes-shown-me');
  await expect(shown).toContainText('Jonas Example wants to show you 2 pages of their notes');
  await expect(shown).not.toContainText('Lindau');
  await shown.getByRole('button', { name: 'Look' }).click();
  const window = page.getByTestId('notes-of');
  await window.getByRole('button', { name: /Guest house/ }).click();
  await expect(looked(page)).toContainText('Breakfast from eight.');
  await window.getByRole('button', { name: 'Christmas in Lindau' }).click();
  await expect(window.getByRole('heading', { name: 'Christmas in Lindau' })).toBeFocused();
  await window.getByRole('button', { name: 'Close' }).click();

  // Jonas sees whom they show what, and stops one page there.
  await jonas.page.goto('/shared');
  const mine = jonas.page.getByTestId('notes-i-show');
  await expect(mine).toContainText('Ben Example');
  await shot(jonas.page, 'share-overview-light');
  await mine.getByRole('button', { name: 'Stop showing Ben Example: Guest house' }).click();
  await expect(shown.getByRole('button', { name: /Guest house/ })).toHaveCount(0);

  await shown.getByRole('button', { name: 'No longer show me notes of Jonas Example' }).click();
  await page.getByTestId('no-notes').getByRole('button', { name: 'None from Jonas Example, also later' }).click();
  await expect(shown.locator('[data-never]')).toContainText('Jonas Example');
  await expect(mine).toHaveCount(0);
  await openMemoryAgain(jonas.page);
  await goTo(jonas.page, 'Christmas in Lindau');
  await readers(jonas.page).getByRole('button', { name: 'Show this page…' }).click();
  await windowOf(jonas.page).getByRole('textbox', { name: 'Name or handle' }).fill(`@${handle}`);
  await windowOf(jonas.page).getByRole('button', { name: 'Next' }).click();
  await windowOf(jonas.page).getByRole('button', { name: `Show @${handle}` }).click();
  await expect(windowOf(jonas.page).getByRole('alert')).toHaveText('This person does not want to be shown notes by you.');
  await shown.getByRole('button', { name: 'Allow Jonas Example again' }).click();
  await expect(shown).toHaveCount(0);
  await windowOf(jonas.page).getByRole('button', { name: `Show @${handle}` }).click();
  await expect(windowOf(jonas.page)).toHaveCount(0);
  await expect(shown).toContainText('Jonas Example wants to show you 1 page of their notes');
});
async function openMemoryAgain(on: Page): Promise<void> {
  await on.goto('/');
  await openMemory(on);
}

test('in German, dark and on a phone: everything fits, and every button is as large as a finger', async ({ world, server }) => {
  const { jonas, ann } = await two(world, server, 'mh6', { jonas: { width: 390, mode: 'dark', language: 'de' }, ann: { width: 360, mode: 'dark', language: 'de' } });
  await showsAll(server, jonas, ann);
  await looks(server, ann, jonas.handle);
  const tall = async (within: Locator) => {
    for (const button of await within.getByRole('button').all()) {
      const box = await button.boundingBox();
      if (box) expect(box.height, (await button.textContent()) ?? '').toBeGreaterThanOrEqual(44);
    }
  };
  const { page } = ann;
  await openMemory(page);
  await goTo(page, 'Lindau');
  await expect(theirs(page)).toHaveCount(2);
  await expect(picture(page).locator('.memory-theirs')).toHaveText(['Notizen von Jonas Example']);
  await fitsWidth(page);
  expect(await contrast(inTheField(page))).toBeGreaterThanOrEqual(7);
  await shot(page, 'share-graph-phone-dark');
  await opened(page).getByRole('button', { name: 'Alles auf einmal' }).click();
  await page.getByTestId('memory-sky').locator('.memory-dot[data-theirs]').first().scrollIntoViewIfNeeded();
  await shot(page, 'share-sky-phone-dark');
  await page.getByTestId('memory-sky').getByRole('button', { name: /^Christmas in Lindau/ }).click();
  await expect(picture(page).locator('.memory-theirs')).toHaveText(['Notizen von Jonas Example', 'Deine Notizen']);
  await fitsWidth(page);
  await shot(page, 'share-theirs-phone-dark');

  await openMemory(jonas.page);
  await goTo(jonas.page, 'Christmas in Lindau');
  await expect(readers(jonas.page)).toContainText('Ann Example sieht 1 von 4 Notizen auf dieser Seite.');
  await readers(jonas.page).scrollIntoViewIfNeeded();
  await tall(readers(jonas.page));
  await tall(seenBy(jonas.page, 'present is hidden'));
  await shot(jonas.page, 'share-page-phone-dark');
  await readers(jonas.page).getByRole('button', { name: 'Diese Seite zeigen …' }).click();
  await windowOf(jonas.page).getByRole('button', { name: 'Wählen, was Ann Example sieht' }).click();
  await tall(windowOf(jonas.page).locator('.dialog-foot'));
  await fitsWidth(jonas.page);
  await shot(jonas.page, 'share-window-phone-dark');
});
