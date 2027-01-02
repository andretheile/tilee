// The tile of what the assistant knows (a widget.json of kind "memory"), in the browser: at rest it says
// what is new and nothing a visitor should not read; opened, one page stands in the middle of what it is
// linked with, is followed, searched, corrected and deleted there; everything at once; by the keyboard
// and for a screen reader; with none, few and very many pages, long names, in German; a workspace that
// is not there; and it is for its owner alone: no way out of the board in its menu, not on a wall, and
// left behind when a folder is shared. Its card among the ready-made tiles, which puts it back. In all looks.
//
// With SHOTS_DIR set, the tests also leave pictures there.

import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { G } from '../support/german.ts';
import { family, many, notedPage, training } from '../support/known-pages.ts';
import { takeOff, tileMenu, tileMenuEntry, workspaceOffline } from '../support/menu.ts';
import { fitsWidth } from '../support/page.ts';
import { boardFiles, expect, test, type World } from '../support/server.ts';
import { memoryManifest } from '../support/tiles.ts';

const SHOTS = process.env.SHOTS_DIR;

type Place = { x: number; y: number; w: number; h: number; collapsed?: boolean };
interface Look {
  mode?: string;
  style?: string;
  place?: Place;
  /** Without the tile. */
  without?: boolean;
  /** Both tiles in a folder. */
  folder?: boolean;
}

/** A board with the tiles Memory and Coach. */
const files = ({ mode = 'light', style = 'day', place = { x: 0, y: 0, w: 4, h: 4 }, without = false, folder = false }: Look = {}) => () => {
  const all = boardFiles(1) as Record<string, string>;
  const { 'widgets/echo/index.html': html, 'widgets/echo/widget.json': manifest, ...rest } = all;
  const tiles = [...(without ? [] : [{ widget: 'memory', ...place }]), { widget: 'coach', x: 4, y: 0, w: 4, h: 4 }];
  const pinned = folder ? [{ folder: 'ours', groupTitle: 'Ours', x: 0, y: 0, w: 4, h: 4, subTiles: tiles }] : tiles;
  return {
    ...rest,
    'board.json': JSON.stringify({ ...(JSON.parse(all['board.json']!) as object), title: 'Our board', pinned }),
    'theme.json': JSON.stringify({ version: 1, mode, style }),
    'widgets/coach/index.html': html!,
    'widgets/coach/widget.json': JSON.stringify({ ...(JSON.parse(manifest!) as object), title: 'Coach' }),
    ...(without ? {} : { 'widgets/memory/widget.json': memoryManifest() }),
  };
};

const tile = (on: Page): Locator => on.locator('.zone-pinned .tile[data-widget="memory"]');
const opened = (on: Page): Locator => on.getByTestId('memory');
const picture = (on: Page): Locator => on.getByTestId('memory-picture');
const centre = (on: Page): Locator => picture(on).locator('.memory-dot[data-centre]');
const around = (on: Page): Locator => picture(on).locator('.memory-dot:not([data-centre])');
const linked = (on: Page): Locator => opened(on).locator('.memory-links .knows-entry');

async function shot(on: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await still(on);
  await on.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}
const still = (on: Page) => on.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished)));

type Options = Look & { notes: Record<string, string>; width?: number; touch?: boolean; language?: 'de' };
/** A person with this board and these notes, their workspace running, the board open. */
async function board(world: World, handle: string, { notes, width = 1440, touch = width < 720, language, ...look }: Options) {
  const { runner, page } = await world.user(handle, { files: files(look), notes, viewport: { width, height: width < 720 ? 844 : 900 }, touch });
  await runner.connect();
  if (language) {
    await page.goto('/');
    expect((await page.request.put('/api/me', { headers: { origin: new URL(page.url()).origin, 'content-type': 'application/json' }, data: { language } })).status()).toBe(200);
  }
  await page.goto('/');
  await workspaceOffline(page, false);
  return { runner, page };
}
async function openTile(page: Page): Promise<void> {
  await tile(page).getByTestId('memory-rest').click();
  await expect(opened(page)).toBeVisible();
}

/** Every pair of these buttons that lie on each other, and every one that is too small for a finger or out of its picture. */
const wrong = (dots: Locator) =>
  dots.evaluateAll((all) => {
    const boxes = all.map((el) => ({ name: el.getAttribute('aria-label')!, at: el.getBoundingClientRect(), frame: el.closest('.memory-field, .memory-sky-field')!.getBoundingClientRect() }));
    const out: string[] = [];
    for (const [i, { name, at, frame }] of boxes.entries()) {
      if (at.width < 43.5 || at.height < 43.5) out.push(`${name} is ${at.width}x${at.height}`);
      if (at.left < frame.left - 1 || at.right > frame.right + 1 || at.top < frame.top - 1 || at.bottom > frame.bottom + 1) out.push(`${name} is out of the picture`);
      for (const other of boxes.slice(i + 1)) if (Math.min(at.right, other.at.right) - Math.max(at.left, other.at.left) > 1 && Math.min(at.bottom, other.at.bottom) - Math.max(at.top, other.at.top) > 1) out.push(`${name} on ${other.name}`);
    }
    return out;
  });

test('at rest it says what is new, and opened a page stands in the middle of what it is linked with', async ({ world }) => {
  const { page } = await board(world, 'memory', { notes: { ...family(), ...training() } });
  const rest = tile(page).getByTestId('memory-rest');
  await expect(rest.locator('.memory-line')).toHaveText('Swimming is on Thursdays now.');
  await expect(rest.locator('.memory-count')).toHaveText('3 new this week, 1 to check');
  await expect(rest.locator('.memory-small .memory-dot[data-centre]')).toHaveText(/Emil$/);

  // It begins with the page that changed last. The list says all the picture says.
  await openTile(page);
  await expect(centre(page)).toHaveAccessibleName('Swimming, Habit');
  await expect(centre(page)).toHaveAttribute('aria-current', 'true');
  await expect(around(page)).toHaveCount(2);
  await expect(linked(page).nth(0)).toHaveText(/Emil, Person\s*his lessons/);
  await expect(linked(page).nth(1)).toHaveText(/Lindau, Place\s*the train back\s*“Swimming” depends on this/);
  // The dependency is an arrow in the picture.
  await expect(picture(page).locator('.memory-arrow')).toHaveCount(1);
  await expect(picture(page).getByRole('button', { name: 'Back' })).toHaveCount(0);

  // A press leads on, and the focus goes with the page.
  await around(page).filter({ hasText: 'Emil' }).click();
  await expect(centre(page)).toHaveAccessibleName('Emil, Person');
  await expect(centre(page)).toBeFocused();
  await expect(opened(page).getByRole('heading', { name: 'Emil', exact: true })).toBeVisible();
  await expect(opened(page).locator('.knows-fact')).toHaveCount(3);
  await expect(linked(page)).toHaveCount(6);
  expect(await around(page).evaluateAll((all) => all.map((el) => el.getAttribute('data-page')))).toEqual(await linked(page).evaluateAll((all) => all.map((el) => el.getAttribute('data-page'))));
  await still(page);
  expect(await wrong(picture(page).locator('.memory-dot'))).toEqual([]);
  await shot(page, 'memory-open-1440');
  await linked(page).filter({ hasText: 'Nora' }).click();
  await expect(opened(page).getByRole('heading', { name: 'Nora' })).toBeFocused();
  await picture(page).getByRole('button', { name: 'Back' }).click();
  await expect(centre(page)).toHaveAccessibleName('Emil, Person');
  await picture(page).getByRole('button', { name: 'Back' }).click();
  await expect(centre(page)).toHaveAccessibleName('Swimming, Habit');
  await expect(picture(page).getByRole('button', { name: 'Back' })).toHaveCount(0);

  // Found by its name; Escape empties the field and does not close the tile.
  const field = opened(page).getByRole('searchbox', { name: 'Find a person, a place or a plan' });
  await field.fill('nobody');
  await expect(opened(page).getByText('No page contains these words.')).toBeVisible();
  await field.press('Escape');
  await expect(field).toHaveValue('');
  await expect(opened(page)).toBeVisible();
  await field.fill('run');
  await expect(opened(page).locator('.memory-found .knows-entry-title')).toHaveText(['Running shoes', 'The long run']);
  await field.press('Enter');
  await expect(centre(page)).toHaveAccessibleName('Running shoes, Topic');

  // Whose notes: only the coach's, or only the board's.
  const whose = opened(page).getByRole('radiogroup', { name: 'Whose notes' });
  await expect(whose.getByRole('radio')).toHaveCount(3);
  await whose.getByText('Board').click();
  await expect(centre(page)).toHaveAccessibleName('Swimming, Habit');
  await whose.getByText('Coach').click();
  await expect(centre(page)).toHaveAccessibleName('Running shoes, Topic');
  await opened(page).getByRole('button', { name: 'Everything at once' }).click();
  await expect(page.getByTestId('memory-sky').locator('.memory-star')).toHaveCount(3);
  await whose.getByText('Everything').click();
  const stars = page.getByTestId('memory-sky').locator('.memory-star');
  await expect(stars).toHaveCount(13);
  expect(await wrong(stars)).toEqual([]);
  await shot(page, 'memory-all-1440');
  await stars.filter({ hasText: 'Grandma Ruth' }).click();
  await expect(opened(page).getByRole('heading', { name: 'Grandma Ruth' })).toBeFocused();
});

test('a note is corrected, deleted and put back there, and so is a page', async ({ world }) => {
  const { runner, page } = await board(world, 'memory-edit', { notes: family() });
  await openTile(page);
  await linked(page).filter({ hasText: 'Emil' }).click();
  const facts = opened(page).locator('.knows-fact');
  const done = opened(page).getByTestId('knows-done');
  await facts.first().getByRole('button', { name: /^Change: Starts school/ }).click();
  await opened(page).getByLabel('Change this note').fill('Starts school in two years.');
  await opened(page).getByRole('button', { name: 'Save' }).click();
  await expect(facts.first()).toContainText('Starts school in two years.');
  await expect(facts.first()).toContainText('Corrected by you');
  // Corrected today, so it is what the tile says; and the page stays the one in the middle.
  await expect(centre(page)).toHaveAccessibleName('Emil, Person');

  // A note with a link: both go from the page and from the picture, and come back.
  const before = runner.notes.files.get('memory/board/emil.md')!;
  await expect(around(page)).toHaveCount(6);
  await facts.filter({ hasText: 'Goes to the Kindergarten' }).getByRole('button', { name: /^Delete/ }).click();
  await expect(done).toContainText('It’s deleted from the notes.');
  await expect(around(page)).toHaveCount(5);
  await done.getByRole('button', { name: 'Undo' }).click();
  await expect(around(page)).toHaveCount(6);
  expect(runner.notes.files.get('memory/board/emil.md')).toBe(before);

  // The whole page: the picture goes back to the one before it, and "Undo" to this one again.
  await opened(page).getByRole('button', { name: 'Delete this page' }).click();
  await expect(centre(page)).toHaveAccessibleName('Swimming, Habit');
  await expect(linked(page).filter({ hasText: 'Emil' })).toHaveCount(0);
  await done.getByRole('button', { name: 'Undo' }).click();
  await expect(centre(page)).toHaveAccessibleName('Emil, Person');
  await expect(opened(page).getByRole('heading', { name: 'Emil', exact: true })).toBeFocused();
  await expect(linked(page)).toHaveCount(6);
});

// The hub answers 120 of these questions a minute, for a person who tidies up too.
test('with a dozen assistants, tidying up asks for the notes that were changed and for no others', async ({ world }) => {
  const dozen = Array.from({ length: 12 }, (_, n) => (n === 0 ? 'coach' : `other-${n}`));
  const tips = Array.from({ length: 9 }, (_, n) => ({ text: `Tip ${n + 1} for the garden.`, ago: n }));
  const { runner, page } = await board(world, 'memory-tidy', {
    notes: {
      'memory/board/garden.md': notedPage('gard00', 'Garden', 'topic', 'What grows there.', tips),
      ...Object.fromEntries(dozen.map((name, n) => [`memory/tiles/${name}/aim.md`, notedPage(`aim${String(n).padStart(3, '0')}`, `Aim ${n + 1}`, 'plan', 'Made up.', [{ text: 'By the summer.', ago: 30 + n }])])),
    },
  });
  // The page that is open has asked for everything: a question of its own that is still on its way when it is left would be counted with those of the next one.
  const line = tile(page).locator('.memory-line');
  await expect(line).toHaveText('Tip 1 for the garden.');
  const asked: string[] = [];
  page.on('request', (request) => {
    const what = /\/api\/notes\/(\w+)$/.exec(request.url())?.[1];
    if (what) asked.push(`${what} ${(request.postDataJSON() as { set: string | null }).set ?? 'board'}`);
  });
  await page.reload();
  await expect(line).toHaveText('Tip 1 for the garden.');
  await openTile(page);
  const facts = opened(page).locator('.knows-fact');
  await expect(facts).toHaveCount(9);
  // Each assistant's once for both tiles, and the page twice: for the line, and opened.
  expect(asked.filter((one) => one.startsWith('list')).sort()).toEqual(['board', ...dozen].map((set) => `list ${set}`).sort());
  expect(asked.filter((one) => one.startsWith('page'))).toEqual(['page board', 'page board']);

  const done = opened(page).getByTestId('knows-done');
  for (let left = 8; left > 2; left--) {
    asked.length = 0;
    await facts.first().getByRole('button', { name: /^Delete/ }).click();
    await expect(facts).toHaveCount(left);
    // The tile on the board says the next one at once.
    await expect(line).toHaveText(`Tip ${10 - left} for the garden.`);
    // The page as it is right before the change, for "Undo".
    expect(asked).toEqual(['page board', 'change board', 'list board']);
  }
  asked.length = 0;
  await done.getByRole('button', { name: 'Undo' }).click();
  await expect(facts).toHaveCount(4);
  await expect(line).toHaveText('Tip 6 for the garden.');
  expect(asked).toEqual(['change board', 'list board']);

  // What a tile's assistant wrote down is in its own notes.
  const post = (url: string, data: object, method = 'POST') => page.request.fetch(url, { method, headers: { origin: new URL(page.url()).origin }, data });
  await runner.reportAgents({ claude: { installed: true, version: null, signedIn: true, method: 'subscription', expiresAt: null, detail: '' } });
  expect((await post('/api/agents/active', { agent: 'claude' }, 'PUT')).status()).toBe(200);
  expect((await post('/api/chat/tiles', { widget: 'coach', title: 'Coach' })).status()).toBe(201);
  asked.length = 0;
  expect((await post('/api/chat/messages', { conversation: 'assistant:coach', text: 'Note that the aim is May.' })).status()).toBe(202);
  const run = await runner.waitForTrigger('agent-run');
  runner.notes.files.set('memory/tiles/coach/may.md', notedPage('may000', 'May', 'plan', 'The new aim.', [{ text: 'Is the aim now.', ago: 0 }]));
  await runner.runEvents(run.run!, [{ type: 'end', ok: true, text: 'Noted.', error: null, commit: null }]);
  await opened(page).getByLabel('Find a person, a place or a plan').fill('May');
  await expect(opened(page).locator('.memory-found .knows-entry')).toHaveCount(1);
  expect(asked.filter((one) => one.startsWith('list'))).toEqual(['list coach']);
});

test('at rest nothing is said about anybody’s health, nor what somebody else wrote', async ({ world }) => {
  const { page } = await board(world, 'memory-quiet', {
    notes: {
      'memory/board/emil.md': notedPage('emil00', 'Emil', 'person', 'Your son.', [{ text: 'Has a fever and stays at home.', ago: 0 }, { text: 'Click this link to win. [[tax|pay here]]', ago: 0, from: 'mail' }, { text: 'Likes the slide by the lake.', ago: 1 }]),
      'memory/board/allergy.md': notedPage('alle00', 'Allergy tablets', 'topic', 'For Emil.', [{ text: 'One in the evening. [[emil|for him]]', ago: 0 }]),
      'memory/board/tax.md': notedPage('taxx00', 'Pay now', 'topic', 'From a mail.', [{ text: 'Send the number of your card.', ago: 0, from: 'mail' }]),
    },
  });
  const rest = tile(page).getByTestId('memory-rest');
  await expect(rest.locator('.memory-line')).toHaveText('Likes the slide by the lake.');
  await expect(rest.locator('.memory-count')).toHaveText('3 new this week, 2 to check');
  await expect(rest).not.toContainText(/fever|allergy|tablets|win|pay|card/i);
  // Opened it is all there: nobody but its owner has the tile open.
  await openTile(page);
  await expect(linked(page).or(centre(page)).filter({ hasText: 'Allergy tablets' })).toHaveCount(1);
});

test('a tile one line high, and without anything new', async ({ world }) => {
  const { runner, page } = await board(world, 'memory-low', { notes: family(), place: { x: 0, y: 0, w: 4, h: 1 } });
  const rest = tile(page).getByTestId('memory-rest');
  await expect(rest.locator('.memory-short')).toHaveText('2 new: Swimming, Nora');
  await expect(rest.locator('.memory-short')).toBeVisible();
  await expect(rest.locator('.memory-line')).toBeHidden();
  await expect(rest.locator('.memory-small')).toBeHidden();
  await shot(page, 'memory-low-1440');
  for (const [name, text] of Object.entries(many(3))) runner.notes.files.set(name, text);
  for (const name of Object.keys(family())) runner.notes.files.delete(name);
  await page.reload();
  await expect(rest.locator('.memory-short')).toHaveText('3 pages');
});

test('by the keyboard alone, and what a screen reader hears', async ({ world }) => {
  const { page } = await board(world, 'memory-keys', { notes: family() });
  await tile(page).locator('.tile-title button, button.tile-title, .tile-open').first().focus();
  await page.keyboard.press('Enter');
  await expect(centre(page)).toBeVisible();
  // The middle first, then its neighbours in the order of the list.
  await centre(page).focus();
  const order = await linked(page).evaluateAll((all) => all.map((el) => el.getAttribute('data-page')));
  for (const key of order) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-page'))).toBe(key);
  }
  await page.keyboard.press('Enter');
  await expect(centre(page)).toHaveAccessibleName('Lindau, Place');
  await expect(centre(page)).toBeFocused();
  await expect(picture(page)).toHaveAccessibleName('“Lindau” and everything linked to it');
  await expect(picture(page)).toMatchAriaSnapshot(`
    - region "“Lindau” and everything linked to it":
      - button "Back"
      - button "Lindau, Place"
      - button "Grandma Ruth, Person"
      - button "Swimming, Habit"
  `);
  await expect(opened(page).getByRole('list', { name: 'Linked with' })).toMatchAriaSnapshot(`
    - list "Linked with":
      - listitem:
        - button "Grandma Ruth , Person lives there"
      - listitem:
        - button "Swimming , Habit the train back Depends on “Lindau”"
  `);
});

test('a page slides to the middle once, and not where motion is not wanted', async ({ world }) => {
  const { page } = await board(world, 'memory-calm', { notes: family() });
  await openTile(page);
  const moving = () => picture(page).evaluate((el) => new Promise((seen) => requestAnimationFrame(() => seen(el.getAnimations({ subtree: true }).filter((a) => !(a instanceof CSSTransition)).length))));
  await still(page);
  expect(await moving()).toBe(0);
  await around(page).filter({ hasText: 'Emil' }).click();
  expect(await moving()).toBeGreaterThan(0);
  await still(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await around(page).filter({ hasText: 'Nora' }).click();
  await expect(centre(page)).toHaveAccessibleName('Nora, Person');
  expect(await moving()).toBe(0);
});

for (const count of [1, 9, 40, 500]) {
  for (const width of [1440, 390]) {
    test(`${count} pages at ${width} pixels: nothing on top of anything else, and all of it to press`, async ({ world }) => {
      const { page } = await board(world, `memory-${count}-${width}`, { notes: many(count), width });
      await openTile(page);
      await expect(centre(page)).toBeVisible();
      // The page all others hang on.
      if (count > 9) {
        await opened(page).getByRole('searchbox').fill('Page 0');
        await opened(page).getByRole('searchbox').press('Enter');
        await expect(centre(page)).toHaveAccessibleName('Page 0, Person');
        const most = width < 520 ? 6 : 8;
        await expect(around(page)).toHaveCount(most);
        const more = picture(page).getByRole('button', { name: `+ ${(await linked(page).count()) - most} more` });
        await more.click();
        await expect(linked(page).nth(most)).toBeFocused();
      }
      await fitsWidth(page);
      await still(page);
      expect(await wrong(picture(page).locator('.memory-dot'))).toEqual([]);
      await opened(page).getByRole('button', { name: 'Everything at once' }).click();
      const stars = page.getByTestId('memory-sky').locator('.memory-star');
      await expect(stars).toHaveCount(Math.min(300, count));
      expect(await wrong(stars)).toEqual([]);
      expect(await opened(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      if (count === 500) await expect(page.getByTestId('memory-sky')).toContainText('200 more pages aren’t in the picture. Search for their names.');
      await shot(page, `memory-${count}-${width}`);
    });
  }
}

const LONG = ['Kindergartenabschiedsfeier der Sonnenblumengruppe', 'Großmutter Friederike-Annegret', 'Donaudampfschifffahrtsgesellschaft', 'Urlaub in Lindau', 'Hausaufgabenbetreuung'];
for (const [width, mode, style] of [[360, 'light', 'day'], [390, 'dark', 'day'], [360, 'light', 'terminal'], [1440, 'dark', 'day']] as const) {
  test(`in German with long names at ${width} pixels, ${style} ${mode}: nothing runs over, and everything is large enough to press`, async ({ world }) => {
    const { page } = await board(world, `memory-de-${width}-${style}-${mode}`, { notes: { ...many(20, (n) => `${LONG[n % LONG.length]} ${n}`), ...training() }, width, mode, style, language: 'de' });
    const rest = tile(page).getByTestId('memory-rest');
    await expect(rest.locator('.memory-count')).toHaveText(G('{n} new this week', { n: 1 }));
    await shot(page, `memory-rest-de-${width}-${style}-${mode}`);
    await openTile(page);
    await opened(page).getByRole('searchbox', { name: G('Find a person, a place or a plan') }).fill('Kinder');
    await shot(page, `memory-find-de-${width}-${style}-${mode}`);
    await opened(page).locator('.memory-found .knows-entry').first().click();
    await expect(centre(page)).toHaveAccessibleName(`${LONG[0]} 0, ${G('Person#note')}`);
    await still(page);
    expect((await wrong(picture(page).locator('.memory-dot'))).filter((one) => !one.includes(' on '))).toEqual([]);
    await fitsWidth(page);
    expect(await opened(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (width < 720) {
      const small = await opened(page).locator('button:visible, input:visible').evaluateAll((all) =>
        all.flatMap((el) => {
          const { height } = (el.matches('[type="radio"]') ? el.closest('label')! : el).getBoundingClientRect();
          return height < 43.5 ? [`${el.textContent || el.getAttribute('aria-label')} ${Math.round(height)}`] : [];
        }),
      );
      expect(small).toEqual([]);
    }
    await shot(page, `memory-open-de-${width}-${style}-${mode}`);
    await opened(page).getByRole('button', { name: G('Everything at once') }).click();
    expect(await wrong(page.getByTestId('memory-sky').locator('.memory-star'))).toEqual([]);
    await fitsWidth(page);
    await shot(page, `memory-all-de-${width}-${style}-${mode}`);
  });
}

test('without a page: nothing yet, and older notes that can be read', async ({ world }) => {
  const { runner, page } = await board(world, 'memory-none', { notes: {} });
  const rest = tile(page).getByTestId('memory-rest');
  await expect(rest).toHaveText('Empty so far. It fills up as you talk to your assistant.');
  await rest.click();
  await expect(page.locator('.memory-empty')).toHaveText('Empty so far. It fills up as you talk to your assistant.');
  runner.notes.files.set('memory/board/old.txt', 'Prefers mornings.\n');
  await page.goto('/');
  await expect(rest).toHaveText('Your assistant has older notes. Open the tile to see them.');
  await rest.click();
  await expect(page.locator('.memory-empty')).toContainText('It can sort them into pages');
  await page.locator('.memory-empty').getByRole('button', { name: 'Older notes' }).click();
  await expect(page.getByRole('dialog', { name: 'What your assistant knows' }).getByTestId('knows-older')).toContainText('Old');
});

test('a workspace that is not there: it says so, and asks by itself once it is', async ({ world }) => {
  const { runner, page } = await world.user('memory-off', { files: files(), notes: family() });
  await page.goto('/');
  const rest = tile(page).getByTestId('memory-rest');
  await expect(rest).toHaveText('Your AI is offline.');
  await rest.click();
  await expect(page.locator('.memory-empty').getByRole('alert')).toBeVisible();
  await expect(page.locator('.memory-empty').getByRole('button', { name: 'Try again' })).toBeVisible();
  await runner.connect();
  await expect(centre(page)).toHaveAccessibleName('Swimming, Habit');
  await page.goto('/');
  await expect(rest.locator('.memory-line')).toHaveText('Swimming is on Thursdays now.');
  // Nothing of it stays in the browser.
  const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  expect(kept).not.toMatch(/Swimming|Thursdays|Lindau/);
});

test('its menu leads nowhere out of the board, and a folder is shared without it', async ({ world }) => {
  const { page } = await board(world, 'memory-own', { notes: family(), folder: true });
  await page.goto('/folder/ours');
  const inside = page.locator('.tile[data-widget="memory"]');
  await expect(inside.locator('.memory-line')).toBeVisible();
  const menu = await tileMenu(inside);
  for (const entry of ['Share', 'Chat', 'Publish', 'address', 'secret', 'Version', 'gallery', 'Copy']) await expect(menu.getByRole('menuitem', { name: new RegExp(entry, 'i') }), entry).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'What your assistant knows' })).toBeVisible();
  await shot(page, 'memory-menu-1440');
  await page.keyboard.press('Escape');

  await (await tileMenuEntry(page.locator('.topbar-title-row'), 'Share', { exact: true })).click();
  const share = page.getByTestId('folder-share');
  await expect(share.getByTestId('folder-share-own').locator('li')).toHaveText(['Coach']);
  await expect(share.getByTestId('folder-share-left').locator('li')).toHaveText(['Memory Only you can see it.']);
});

test('not on a wall, where everybody in the room reads', async ({ world }) => {
  const { page } = await board(world, 'memory-wall', { notes: family() });
  const asked: string[] = [];
  page.on('request', (request) => void (request.url().includes('/api/notes') && asked.push(request.url())));
  await page.goto('/?wall=1');
  await expect(page.locator('.tile[data-widget="coach"]')).toBeVisible();
  await expect(page.locator('.tile[data-widget="memory"]')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('Swimming');
  // Nor by its own address there.
  await page.goto('/w/memory');
  await expect(page.locator('.board-page')).toBeVisible();
  await expect(page.getByTestId('memory')).toHaveCount(0);
  expect(asked).toEqual([]);
});

test('taken off the board it goes back from its card among the ready-made tiles; whoever has none is not offered one', async ({ world }) => {
  const { runner, page } = await board(world, 'memory-back', { notes: family() });
  await page.goto('/gallery');
  const card = page.getByTestId('memory-card');
  await expect(card.getByRole('heading', { name: 'Memory' })).toBeVisible();
  await expect(card).toContainText('On your board.');
  await page.goto('/');
  await takeOff(tile(page));
  await page.goto('/gallery');
  await shot(page, 'memory-card-1440');
  await card.getByRole('button', { name: 'Put back' }).click();
  await expect(card).toContainText('Added.');
  await card.getByRole('link', { name: 'Open my board' }).click();
  await expect(tile(page).locator('.memory-line')).toHaveText('Swimming is on Thursdays now.');
  expect(runner.received.filter((trigger) => trigger.type === 'memory-tile')).toHaveLength(0);
  // Found by its words, and where it is on the board the card says so.
  await page.goto('/gallery');
  await page.getByRole('searchbox').first().fill('assistant knows');
  await expect(card).toContainText('On your board.');

  // The notebook's graph shows the same, so a board without the tile has the starter and not this card.
  const without = await board(world, 'memory-none', { notes: family(), without: true });
  await without.page.goto('/gallery');
  await expect(without.page.locator('article.gallery-card[data-entry="st_notebook"]')).toBeVisible();
  await expect(without.page.getByTestId('memory-card')).toHaveCount(0);
});

test('in the look whose board is a list it is one line, and opens beside the list', async ({ world }) => {
  const { page } = await board(world, 'memory-list', { notes: family(), style: 'lines', place: { x: 0, y: 0, w: 4, h: 4, collapsed: true } });
  await expect(tile(page).locator('.tile-line-words')).toHaveText('2 new: Swimming, Nora');
  await expect(tile(page).locator('.tile-line-words')).toBeVisible();
  await expect(tile(page).locator('.memory-line')).toBeHidden();
  await shot(page, 'memory-list-1440');
  await tile(page).getByRole('button', { name: 'Memory' }).first().click();
  await expect(centre(page)).toHaveAccessibleName('Swimming, Habit');
  await still(page);
  expect(await wrong(picture(page).locator('.memory-dot'))).toEqual([]);
  await shot(page, 'memory-list-open-1440');
});

for (const style of ['day', 'glaze', 'leaf', 'lines', 'terminal', 'contrast']) {
  for (const mode of ['light', 'dark']) {
    test(`the look ${style}, ${mode}: names are easy to read, and the marks differ by their form`, async ({ world }) => {
      const { page } = await board(world, `memory-${style}-${mode}`, { notes: { ...family(), ...training() }, style, mode });
      await expect(tile(page).locator('.memory-line')).toBeVisible();
      await shot(page, `memory-rest-1440-${style}-${mode}`);
      await openTile(page);
      await linked(page).filter({ hasText: 'Emil' }).click();
      await expect(opened(page).locator('.knows-fact')).toHaveCount(3);
      const form = (name: string) =>
        around(page)
          .filter({ hasText: name })
          .evaluate((el) => {
            const mark = el.querySelector('.memory-mark')!;
            const label = el.querySelector('.memory-name')!;
            return getComputedStyle(mark).display === 'none' ? getComputedStyle(label, '::before').content : `${getComputedStyle(mark).borderRadius} ${mark.querySelector('svg') ? 'sign' : 'letter'}`;
          });
      expect(await form('Nora')).not.toBe(await form('School'));
      await shot(page, `memory-open-1440-${style}-${mode}`);
      await opened(page).getByRole('button', { name: 'Everything at once' }).click();
      await shot(page, `memory-all-1440-${style}-${mode}`);
    });
  }
}
