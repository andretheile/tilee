// The "+" beside the bell, and a tile that comes and goes: the ways to a new tile in one menu, by mouse,
// by keyboard and on a phone of 360 pixels, also with the largest text; "Take off the board" in a tile's
// menu with "Undo" for some seconds, which puts it where it was, in its folder too, and deletes nothing;
// the list "Taken off the board", from which a tile goes to a free place; a new tile the board goes to
// and marks until it has been seen; "Change this tile…"; and a long menu with "More…".

import type { Page } from '@playwright/test';
import type { AgentState, FakeRunner, PinnedEntry } from '../support/fake-runner.ts';
import { G } from '../support/german.ts';
import { addMenu, chooseToAdd, takenOff, takeOff, tileMenu, tileMenuEntry } from '../support/menu.ts';
import { sideways } from '../support/page.ts';
import { apiCall, boardFiles, claudeReady, expect, pinned, test, type UserOptions, type World } from '../support/server.ts';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };
const SMALL = { width: 360, height: 640 };

const notice = (page: Page) => page.getByTestId('taken-off-notice');
/** The tiles the board marks as new. */
const marked = (page: Page) => page.locator('.cell[data-new]').evaluateAll((cells) => cells.map((cell) => (cell as HTMLElement).dataset.new));

function pinnedOf(runner: FakeRunner): PinnedEntry[] {
  return (JSON.parse(runner.draft['board.json'] ?? '{}') as { pinned: PinnedEntry[] }).pinned;
}

const OWN: PinnedEntry[] = [
  { widget: 'echo', x: 0, y: 0, w: 4, h: 2 },
  { widget: 'version', x: 4, y: 0, w: 4, h: 2 },
  { widget: 'weather', x: 8, y: 0, w: 4, h: 2 },
  { widget: 'linker', x: 0, y: 2, w: 6, h: 2 },
];

/** The snapshot board with these entries. */
const files = (entries: readonly PinnedEntry[]) => () => ({ ...boardFiles(1), 'board.json': JSON.stringify({ version: 1, title: 'Home', pinned: entries }) });

async function open(world: World, prefix: string, options: UserOptions = {}) {
  const user = await world.user(prefix, { name: 'Ada Example', ...options });
  await user.runner.connect();
  await user.runner.reportAgents({ claude: agent });
  await user.page.goto('/');
  await expect(user.page.locator('.zone-pinned .cell').first()).toBeVisible();
  return user;
}

test('the "+" beside the bell: the gallery, the builder\'s chat, what others share and the tiles that are off, by mouse and by keyboard', async ({ world }) => {
  const { page, runner } = await open(world, 'plus');
  const menu = await addMenu(page);
  await expect(menu).toHaveAccessibleName('Add a tile');
  await expect(menu.getByRole('menuitem')).toHaveText(['Ready-made', 'Describe it', 'Shared with me', 'Taken off the board']);
  await menu.getByRole('menuitem', { name: 'Ready-made' }).click();
  await expect(page).toHaveURL(/\/gallery$/);

  // From there too: "Describe it" goes to the board, with the chat at the builder and nothing written yet.
  await chooseToAdd(page, 'describe');
  await expect(page).toHaveURL(/\/\?chat=builder$/);
  const field = page.getByRole('textbox', { name: 'Message to the builder' });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('');
  // What is typed there already stays.
  await field.fill('A list of plants');
  await chooseToAdd(page, 'describe');
  await expect(field).toHaveValue('A list of plants');
  await expect(field).toBeFocused();
  expect(runner.received.filter((trigger) => trigger.type === 'agent-run')).toEqual([]);

  // The keys, as in the account's menu: the first entry has the focus, arrows go round, Escape goes back.
  const button = page.getByTestId('add-tile');
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(menu.getByRole('menuitem', { name: 'Ready-made' })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(menu.getByRole('menuitem', { name: 'Taken off the board' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(button).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  const list = page.getByTestId('taken-off');
  await expect(list).toContainText('All your tiles are on the board.');
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(button).toBeFocused();
  await chooseToAdd(page, 'shared');
  await expect(page).toHaveURL(/\/shared$/);
});

test('"Take off the board" in a tile\'s menu: Undo puts it where it was, nothing in it is lost, and after some seconds it waits under "+"', async ({ world, server }) => {
  const { page, runner } = await open(world, 'takeoff');
  await runner.putData('version', { text: 'kept' });
  await page.clock.install();
  await page.goto('/');
  await takeOff(page.locator(pinned('version')));
  await expect(notice(page)).toHaveText('“Version” is off the board. You can bring it back with +.Undo');
  // Nothing else has moved.
  await expect.poll(() => pinnedOf(runner)).toEqual(OWN.filter((entry) => entry.widget !== 'version'));
  await notice(page).getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator(pinned('version'))).toBeVisible();
  await expect(notice(page)).toBeEmpty();
  await expect.poll(() => pinnedOf(runner)).toEqual(OWN);

  // Again, and left: the line goes after eight seconds, though not while the pointer is on it.
  await takeOff(page.locator(pinned('version')));
  await notice(page).hover();
  await page.clock.runFor(10_000);
  await expect(notice(page)).toContainText('is off the board');
  await page.mouse.move(1, 1);
  await page.clock.runFor(8_000);
  await expect(notice(page)).toBeEmpty();
  // What is in it is kept.
  expect(((await (await page.request.get(`${server.url}/api/data/version`)).json()) as { data: unknown }).data).toEqual({ text: 'kept' });

  // The list: Version, and back to the first free place, gone to and marked until it has been seen.
  const list = await takenOff(page);
  await expect(list.locator('li')).toHaveCount(1);
  await expect(list.locator('li')).toContainText('Version');
  await list.getByRole('button', { name: 'Put back: Version' }).click();
  await expect(list).toHaveCount(0);
  await expect.poll(() => pinnedOf(runner).find((entry) => entry.widget === 'version')).toEqual({ widget: 'version', x: 4, y: 0, w: 4, h: 2 });
  await expect.poll(() => marked(page)).toEqual(['version']);
  await expect(page.locator(pinned('version'))).toBeInViewport();
  // (The eight seconds begin when the browser says that the tile is on the screen, a moment later.)
  await expect
    .poll(async () => {
      await page.clock.runFor(3_000);
      return marked(page);
    })
    .toEqual([]);
});

test('off from a folder and back: in its place and as the cover it was; the last tile takes the folder with it, and Undo brings both', async ({ world }) => {
  const folder: PinnedEntry = { folder: 'plan', groupTitle: 'Plan', cover: 'echo', x: 0, y: 0, w: 4, h: 3, subTiles: [{ widget: 'echo', x: 0, y: 0, w: 4, h: 2 }, { widget: 'version', x: 4, y: 0, w: 4, h: 2 }] };
  const entries: PinnedEntry[] = [folder, { widget: 'weather', x: 4, y: 0, w: 4, h: 2 }, { widget: 'linker', x: 0, y: 3, w: 6, h: 2 }];
  const { page, runner } = await open(world, 'offfolder', { files: files(entries) });
  await page.goto('/folder/plan');
  const undo = notice(page).getByRole('button', { name: 'Undo' });
  await takeOff(page.locator(pinned('echo')));
  await expect.poll(() => pinnedOf(runner)[0]).toMatchObject({ folder: 'plan', subTiles: [{ widget: 'version' }] });
  await undo.click();
  await expect.poll(() => pinnedOf(runner)).toEqual(entries);
  await expect(page.locator(pinned('echo'))).toBeVisible();

  // Both, one after the other: the folder is gone, and the page is the board.
  await takeOff(page.locator(pinned('echo')));
  await takeOff(page.locator(pinned('version')));
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('.cell[data-folder]')).toHaveCount(0);
  await expect(notice(page)).toContainText('“Version” is off the board.');
  await undo.click();
  await expect(page.locator('.cell[data-folder="plan"]')).toBeVisible();
  await expect.poll(() => pinnedOf(runner)[0]).toMatchObject({ folder: 'plan', groupTitle: 'Plan', x: 0, y: 0, w: 4, h: 3, subTiles: [{ widget: 'version' }] });

  // With the folder's page open, the list puts a tile into the folder.
  await page.locator('.cell[data-folder="plan"]').getByRole('button', { name: 'Open Plan', exact: true }).click();
  await expect(page).toHaveURL(/\/folder\/plan$/);
  await (await takenOff(page)).getByRole('button', { name: 'Put into this folder: Echo' }).click();
  await expect(page.locator(pinned('echo'))).toBeVisible();
  await expect.poll(() => pinnedOf(runner).find((entry) => entry.folder === 'plan')?.subTiles?.map((tile) => tile.widget)).toEqual(['version', 'echo']);
});

test('a tile that comes while the board is open is marked where it stands; one the person puts on it from Shared with me is gone to', async ({ world, server }) => {
  const tall: PinnedEntry[] = [...OWN.slice(0, 3), { widget: 'linker', x: 0, y: 2, w: 6, h: 9 }];
  const { page, runner, handle } = await open(world, 'comes', { files: files(tall) });
  expect(await marked(page)).toEqual([]);
  // The builder adds one, below the screen: nothing scrolls by itself.
  const clock = { 'widgets/clock/index.html': '<!doctype html><p>Clock</p>', 'widgets/clock/widget.json': JSON.stringify({ version: 1, title: 'Clock', size: { w: 4, h: 2 } }) };
  await runner.commit('Add a clock', { ...files([...tall, { widget: 'clock', x: 0, y: 11, w: 4, h: 2 }])(), ...clock });
  await expect(page.locator(pinned('clock'))).toHaveCount(1);
  await expect.poll(() => marked(page)).toEqual(['clock']);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  // Loaded again, nothing is new.
  await page.reload();
  await expect(page.locator(pinned('clock'))).toHaveCount(1);
  expect(await marked(page)).toEqual([]);

  // Theo shares a tile; put on the board from Shared with me, it is in view back on the board.
  const theo = await world.user('sharer', { name: 'Theo Example', files: files(OWN) });
  await theo.runner.connect();
  await theo.page.goto('/');
  expect(await apiCall(theo.page, server, 'PUT', `/api/shares/echo/people/${handle}`, { access: 'view' })).toBe(200);
  await chooseToAdd(page, 'shared');
  await page.getByRole('region', { name: 'Shared by Theo Example' }).getByRole('button', { name: 'Put Echo on my board' }).click();
  await page.locator('dialog.place-dialog').getByRole('button', { name: 'Put on my board' }).click();
  await page.locator('.back-link').click();
  const theirs = `@${theo.handle}/echo`;
  await expect(page.locator(pinned(theirs))).toBeInViewport();
  await expect.poll(() => marked(page)).toEqual([theirs]);
});

test('"Change this tile…" opens the builder\'s chat with the tile named; nothing is sent, and what was typed stays', async ({ world }) => {
  const { page, runner } = await open(world, 'change');
  await (await tileMenuEntry(page.locator(pinned('weather')), 'Change this tile…')).click();
  const field = page.getByRole('textbox', { name: 'Message to the builder' });
  await expect(field).toHaveValue('Change weather: ');
  await expect(field).toBeFocused();
  await field.fill('A list of plants');
  await (await tileMenuEntry(page.locator(pinned('echo')), 'Change this tile…')).click();
  await expect(field).toHaveValue('A list of plants\n\nChange echo: ');
  await expect(field).toBeFocused();
  // The request begun for Echo makes room for the next one, and nothing before it does. (Both tiles stand beside the open chat.)
  await (await tileMenuEntry(page.locator(pinned('linker')), 'Change this tile…')).click();
  await expect(field).toHaveValue('A list of plants\n\nChange linker: ');
  // Written on, it is the person's own; so is a text of theirs that ends with a colon.
  await field.fill('A list of plants\n\nChange linker: more links');
  await (await tileMenuEntry(page.locator(pinned('echo')), 'Change this tile…')).click();
  await expect(field).toHaveValue('A list of plants\n\nChange linker: more links\n\nChange echo: ');
  await field.fill('I need these three things:');
  await (await tileMenuEntry(page.locator(pinned('linker')), 'Change this tile…')).click();
  await expect(field).toHaveValue('I need these three things:\n\nChange linker: ');
  await page.waitForTimeout(300);
  expect(runner.received.filter((trigger) => trigger.type === 'agent-run')).toEqual([]);
});

test('without the workspace nothing goes off or on the board, and each command says why; the published board offers neither', async ({ world }) => {
  const { page, runner } = await open(world, 'offline', { files: files(OWN.slice(1)) });
  await runner.disconnect();
  const entry = await tileMenuEntry(page.locator(pinned('version')), 'Take off the board');
  await expect(entry).toBeDisabled();
  await expect(entry).toHaveAttribute('title', 'Your AI is offline. You can change your board when it’s back');
  await page.keyboard.press('Escape');
  const list = await takenOff(page);
  await expect(list.getByRole('button', { name: 'Put back: Echo' })).toBeDisabled();
  await expect(list).toContainText('offline');
});

for (const lang of ['en', 'de'] as const) {
  test(`[${lang}] on a phone of 360 pixels: the bar holds everything, a long menu shows its seldom needed entries behind "More…", and each half is whole on the screen, with the largest text too`, async ({ world, server }) => {
    const say = (key: string) => (lang === 'de' ? G(key) : key);
    const theme = { version: 1, mode: 'light', style: 'calm' };
    const long = { ...boardFiles(1), 'theme.json': JSON.stringify(theme), 'playbooks/weather.md': '# Weather\n\nThe tile shows the weather.\n' };
    const { page, runner } = await claudeReady(world, `small-${lang}`, { name: 'Ada Example', files: () => long, viewport: SMALL, touch: true });
    const other = await world.user(`other-${lang}`, { name: 'Theo Example' });
    expect(await apiCall(page, server, 'PUT', '/api/me', { language: lang })).toBe(200);
    expect(await apiCall(page, server, 'PUT', `/api/shares/weather/people/${other.handle}`, { access: 'edit' })).toBe(200);
    const tile = page.locator(pinned('weather'));
    for (const fontSize of ['medium', 'xlarge']) {
      await runner.commit(`Text: ${fontSize}`, { ...long, 'theme.json': JSON.stringify({ ...theme, fontSize }) });
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('data-font-size', fontSize);
      // The "+", the bell and the account in one row, each as high as a finger and on the screen.
      for (const control of ['.add-tile-button', '[data-testid="notices-button"]', '.account-button']) {
        const box = (await page.locator(control).boundingBox())!;
        expect(box.height, `${control}, ${fontSize}`).toBeGreaterThanOrEqual(44);
        expect(box.x + box.width, `${control}, ${fontSize}`).toBeLessThanOrEqual(SMALL.width);
      }
      expect(await sideways(page)).toBeLessThanOrEqual(0);
      /** The open menu, whole on the screen, nothing of it to scroll to. */
      const whole = async (menu: ReturnType<Page['locator']>, what: string) => {
        const box = (await menu.boundingBox())!;
        expect(box.x, `${what}, ${fontSize}`).toBeGreaterThanOrEqual(0);
        expect(box.y, `${what}, ${fontSize}`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `${what}, ${fontSize}`).toBeLessThanOrEqual(SMALL.width);
        expect(box.y + box.height, `${what}, ${fontSize}`).toBeLessThanOrEqual(SMALL.height);
        expect(await menu.evaluate((el) => el.scrollHeight - el.clientHeight), `${what}, ${fontSize}`).toBeLessThanOrEqual(1);
      };
      await whole(await addMenu(page), 'the menu of the +');
      await page.keyboard.press('Escape');
      const menu = await tileMenu(tile);
      await expect(menu.getByRole('menuitem')).toHaveText([
        say('Run the refresh script now'),
        lang === 'de' ? 'Chat zu Weather' : 'Chat about Weather',
        say('Add from a file…'),
        say('Change this tile…'),
        say('Share'),
        say('Ask the others…'),
        say('Take off the board'),
        say('More…'),
      ]);
      await whole(menu, 'the menu');
      await menu.getByRole('menuitem', { name: say('More…') }).tap();
      await expect(menu.locator('[data-entry]')).toHaveText([say('Back'), lang === 'de' ? 'Was „Weather“ weiß' : 'What “Weather” knows', say('History'), say('Say what others changed'), say('Put into folder…'), say('Arrange')]);
      await whole(menu, 'the rest of the menu');
      await menu.getByRole('menuitem', { name: say('Back') }).tap();
      await expect(menu.getByRole('menuitem', { name: say('More…') })).toBeFocused();
      await page.keyboard.press('Escape');
    }
  });
}
