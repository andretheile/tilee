// Updating a taken tile, end to end: the real hub, the fake runner of e2e/support (which answers the
// look at the tile and writes the update as the real runner does), and a browser. The card says what
// is on the board and, when there is a newer version, offers the update; the tile's menu does too;
// the board at rest says nothing of it. The dialog says what changes before the yes, with another
// person's script to read and a notice for changes made on the board; a tile changed after the dialog
// showed it is shown again, never updated by itself. A changed tile is shown with the changes and the
// new version in it, and where they do not go together, the builder combines them first. In English
// and German, on a phone too.
//
// With SHOTS_DIR set, the tests also leave pictures there, at 1440 and 390 wide.

import path from 'node:path';
import type { Page } from '@playwright/test';
import { de } from '../../shell/src/i18n/de.ts';
import type { AgentState, FakeRunner, Merge, Trigger } from '../support/fake-runner.ts';
import { expect, pinned, test, type UserOptions, type World } from '../support/server.ts';
import { api } from '../support/page.ts';

type Lang = 'en' | 'de';
const catalog: Record<string, string> = de;

/** A sentence of the page in `lang`, with its values, as the page shows it. */
function say(lang: Lang, key: string, values: Record<string, string | number> = {}): string {
  const text = lang === 'de' ? catalog[key] : key.replace(/#[a-z][a-z -]*$/, '');
  if (text === undefined) throw new Error(`no German for ${JSON.stringify(key)}`);
  return text.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`no value for {${name}} in ${key}`);
    return String(value);
  });
}

const SHOTS = process.env.SHOTS_DIR;
/** The page at 1440 and 390 wide into SHOTS_DIR, `ready` brought back after each change of size; nothing without it. */
async function shots(page: Page, name: string, ready: () => Promise<void> = async () => {}): Promise<void> {
  if (!SHOTS) return;
  const size = page.viewportSize() ?? { width: 1440, height: 900 };
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(150);
    await ready();
    await page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), animations: 'disabled' });
  }
  await page.setViewportSize(size);
}

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

interface Person {
  handle: string;
  runner: FakeRunner;
  page: Page;
  origin: string;
}

async function person(world: World, prefix: string, lang: Lang, options: UserOptions = {}): Promise<Person> {
  const user = await world.user(prefix, options);
  await user.runner.connect();
  await user.runner.reportAgents({ claude: agent });
  await user.runner.reportSecrets(true);
  const origin = user.runner.hubUrl;
  expect((await api(user.page, origin, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
  expect((await api(user.page, origin, 'PUT', '/api/me', { language: lang })).status).toBe(200);
  return { ...user, origin };
}

const PAGE = (n: number) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:12px;font:14px var(--board-font);color:var(--board-fg)}</style></head><body><p id="v">empty</p><p>version ${n}</p><script>board.onData(function (d) { document.getElementById("v").textContent = d && d.count !== undefined ? "count " + d.count : "empty"; });</script></body></html>\n`;
const SCRIPT = "#!/usr/bin/env node\nconst res = await fetch('https://api.example.org/count', { headers: { authorization: process.env.TALLY_TOKEN } });\nconsole.log(await res.text());\n";
const MANIFEST = { version: 1, title: 'Tally', description: 'Counts what you tap', size: { w: 3, h: 2 }, dataVersion: 1 };
const V1 = { 'index.html': PAGE(1), 'widget.json': JSON.stringify(MANIFEST), 'example.json': '{ "count": 7 }' };
const V2 = {
  'index.html': PAGE(1),
  'widget.json': JSON.stringify({ ...MANIFEST, description: 'Counts what you tap, and fetches the count of the day', refresh: { command: './refresh.mjs', every: '1h', secrets: ['TALLY_TOKEN'] } }),
  'example.json': '{ "count": 7 }',
  'refresh.mjs': SCRIPT,
};

async function offered(owner: Person, widget: string, files: Record<string, string>): Promise<string> {
  expect(await owner.runner.prepareOffer(widget, files)).toBe(200);
  const shown = await api(owner.page, owner.origin, 'GET', `/api/library/prepared/${widget}`);
  expect(shown.body.problems).toEqual([]);
  const made = await api(owner.page, owner.origin, 'POST', '/api/library', { widget, consent: '1', shown: shown.body.shown });
  expect(made.status).toBe(201);
  return made.body.id as string;
}

/** The viewer takes `entry` as the dialog would, and waits until the tile is on the board. */
async function taken(viewer: Person, entry: string): Promise<void> {
  const took = await api(viewer.page, viewer.origin, 'POST', `/api/library/${entry}/take`, { version: 1, place: true });
  expect(took.status).toBe(202);
  await expect.poll(() => viewer.runner.head?.message).toBe('Add widgets/tally/ from the library');
  // The take's answer came back; the tile starts without data (the example is the gallery's preview only).
  await expect.poll(() => viewer.runner.answered.find((a) => a.id === took.body.trigger)?.ok).toBe(true);
  expect((await api(viewer.page, viewer.origin, 'GET', '/api/data/tally')).body?.data ?? null).toBeNull();
}

const card = (page: Page, id: string) => page.locator(`article.gallery-card[data-entry="${id}"]`);

for (const lang of ['en', 'de'] as const) {
  test(`[${lang}] the card and the tile's menu offer a newer version; the dialog says what changes and shows another's script; the yes updates the tile and keeps its data`, async ({ world }) => {
    const owner = await person(world, `update-owner-${lang}-`, lang, { name: 'Ottilie Owner' });
    const tally = await offered(owner, 'tally', V1);
    const viewer = await person(world, `update-${lang}-`, lang);
    const page = viewer.page;
    await taken(viewer, tally);
    await viewer.runner.putData('tally', { count: 41 });

    // Version 1 on the board, nothing newer: the card says so, and offers no update.
    await page.goto('/gallery');
    const entry = card(page, tally);
    await expect(entry.getByTestId('gallery-on-board').locator('span').first()).toHaveText(say(lang, 'On your board: version {n}', { n: 1 }));
    await expect(entry.getByRole('button', { name: /Update|Aktualisieren/ })).toHaveCount(0);

    // Version 2 comes, with a script.
    await offered(owner, 'tally', V2);
    await page.reload();
    const update = entry.getByRole('button', { name: say(lang, 'Update to version {n}…', { n: 2 }) });
    await expect(update).toBeVisible();
    await shots(page, `card-${lang}`, () => entry.getByTestId('gallery-on-board').scrollIntoViewIfNeeded());

    // The board at rest says nothing of it; the tile's menu offers it.
    await page.goto('/');
    const tile = page.locator(pinned('tally'));
    await expect(tile).toBeVisible();
    await expect(tile).not.toContainText(/version 2|Version 2/);
    const more = tile.getByRole('button', { name: say(lang, 'More for {title}', { title: 'Tally' }) });
    const item = page.getByRole('menuitem', { name: say(lang, 'Update to version {n}…', { n: 2 }) });
    // A change of the window's size closes the menu: it is opened again for each picture.
    const menu = async () => {
      await expect(async () => {
        if (!(await item.isVisible())) await more.click();
        await expect(item).toBeVisible({ timeout: 1000 });
      }).toPass();
    };
    await menu();
    await shots(page, `menu-${lang}`, menu);
    await menu();
    await item.click();

    const dialog = page.getByTestId('tile-update');
    await expect(dialog.getByRole('heading', { level: 2 })).toHaveText(say(lang, 'Update “{title}”', { title: 'Tally' }));
    await expect(dialog.getByTestId('update-versions')).toHaveText(say(lang, 'From version {from} to version {to} of “{source}”.', { from: 1, to: 2, source: 'Tally' }));
    await expect(dialog.getByTestId('update-source')).toContainText('Counts what you tap, and fetches the count of the day');
    await expect(dialog.getByTestId('update-changes').locator('li')).toHaveText([
      say(lang, 'It gets a refresh script: {file}', { file: 'refresh.mjs' }),
      say(lang, 'It newly asks for {names}.', { names: 'TALLY_TOKEN' }),
      say(lang, 'Its scripts newly contact {hosts}.', { hosts: 'api.example.org' }),
      say(lang, 'It keeps its name, its place on the board, its data, its keys and who it is shared with.'),
    ]);
    await expect(dialog.getByTestId('update-edited')).toHaveCount(0);
    await expect(dialog.getByTestId('script-sentence')).toContainText(say(lang, 'This tile brings a script by {name}. It runs for you and contacts {hosts}.', { name: 'Ottilie Owner', hosts: 'api.example.org' }));
    await expect(dialog.locator('pre.code-file-text')).toHaveText(SCRIPT);
    await shots(page, `dialog-script-${lang}`);
    // Nothing is updated before the yes.
    expect(viewer.runner.updates).toEqual([]);
    await dialog.getByRole('button', { name: say(lang, 'Update') }).click();
    await expect(dialog.getByTestId('update-done')).toHaveText(say(lang, 'Updated to version {n}.', { n: 2 }));
    expect(viewer.runner.updates).toEqual([{ widget: 'tally', version: 2 }]);
    expect(viewer.runner.head?.message).toBe('Update widgets/tally/ from the library to version 2');
    expect(viewer.runner.head?.files['widgets/tally/refresh.mjs']).toBe(SCRIPT);
    await dialog.locator('.dialog-foot').getByRole('button', { name: say(lang, 'Close') }).click();
    // Its data stays; the menu offers nothing more.
    await expect(page.frameLocator(`${pinned('tally')} iframe`).locator('#v')).toHaveText('count 41');
    await tile.getByRole('button', { name: say(lang, 'More for {title}', { title: 'Tally' }) }).click();
    await expect(page.getByRole('menuitem', { name: say(lang, 'Share') })).toBeVisible();
    await expect(page.getByTestId('tile-update-item')).toHaveCount(0);
  });
}

test('a tile changed on the board is said so; changed again after the dialog, it is shown again and not updated', async ({ world }) => {
  const owner = await person(world, 'update-edit-owner-', 'en', { name: 'Ottilie Owner' });
  const tally = await offered(owner, 'tally', V1);
  const viewer = await person(world, 'update-edit-', 'en');
  const page = viewer.page;
  await taken(viewer, tally);
  // The builder changed the tile's page.
  await viewer.runner.commit('Change the tally', { ...viewer.runner.draft, 'widgets/tally/index.html': PAGE(1).replace('version 1', 'my own version') });
  await offered(owner, 'tally', { ...V1, 'index.html': PAGE(2) });

  await page.goto('/gallery');
  await card(page, tally).getByRole('button', { name: 'Update to version 2…' }).click();
  const dialog = page.getByTestId('tile-update');
  await expect(dialog.getByTestId('update-changes').locator('li').first()).toHaveText('Its page changes.');
  await expect(dialog.getByTestId('update-edited')).toHaveText('This tile was changed on your board since you took it. The update replaces those changes; the tile’s history keeps them.');
  // One's own changes are not another's script: nothing to read.
  await expect(dialog.getByTestId('script-sentence')).toHaveCount(0);
  await shots(page, 'dialog-edited-en');

  // Changed again while the dialog is open: the runner refuses, the dialog shows the update anew.
  await viewer.runner.edit({ ...viewer.runner.draft, 'widgets/tally/index.html': PAGE(1).replace('version 1', 'changed again') });
  await dialog.getByRole('button', { name: 'Update' }).click();
  await expect(dialog.getByTestId('update-again')).toBeVisible();
  expect(viewer.runner.updates).toEqual([]);
  await dialog.getByRole('button', { name: 'Update' }).click();
  await expect(dialog.getByTestId('update-done')).toHaveText('Updated to version 2.');
  expect(viewer.runner.head?.files['widgets/tally/index.html']).toBe(PAGE(2));
  // The card says what is on the board now.
  await dialog.locator('.dialog-foot').getByRole('button', { name: 'Close' }).click();
  await expect(card(page, tally).getByTestId('gallery-on-board').locator('span').first()).toHaveText('On your board: version 2');
});

/** The viewer took the tally of somebody else and changed its page, and there is version 2. */
async function changedTally(world: World, prefix: string, lang: Lang): Promise<{ viewer: Person; tally: string; both: Merge['files'] }> {
  const owner = await person(world, `${prefix}-owner-`, lang, { name: 'Ottilie Owner' });
  const tally = await offered(owner, 'tally', V1);
  const viewer = await person(world, `${prefix}-`, lang);
  await taken(viewer, tally);
  await viewer.runner.putData('tally', { count: 41 });
  const mine = (n: number) => PAGE(n).replace('<p>version', '<p id="mine">my own line</p><p>version');
  await viewer.runner.commit('Change the tally', { ...viewer.runner.draft, 'widgets/tally/index.html': mine(1) });
  await offered(owner, 'tally', { ...V1, 'index.html': PAGE(2) });
  // As the workspace makes it: the record in widget.json is the new version's.
  const manifest = JSON.parse(viewer.runner.draft['widgets/tally/widget.json']!) as { from: { version: number } };
  manifest.from.version = 2;
  return { viewer, tally, both: [{ path: 'index.html', content: mine(2) }, { path: 'widget.json', content: `${JSON.stringify(manifest, null, 2)}\n` }] };
}

for (const lang of ['en', 'de'] as const) {
  test(`[${lang}] the person's own changes stay: the dialog begins with the tile that has both, and the yes takes that one`, async ({ world }) => {
    const { viewer, tally, both } = await changedTally(world, `update-both-${lang}`, lang);
    const { runner, page } = viewer;
    runner.merges.set('tally', { files: both, byBuilder: false, both: [], unknown: false, laidOut: false });

    await page.goto('/gallery');
    await card(page, tally).getByRole('button', { name: say(lang, 'Update to version {n}…', { n: 2 }) }).click();
    const dialog = page.getByTestId('tile-update');
    const own = dialog.getByTestId('update-own');
    await expect(own).toContainText(say(lang, 'You changed this tile, and your changes stay. This is how it looks with the new version.'));
    // Somebody else's page, which is not on the board yet, does not get what the tile holds.
    const shown = own.frameLocator('iframe');
    await expect(shown.locator('body')).toContainText('my own line');
    await expect(shown.locator('body')).toContainText('version 2');
    await expect(shown.locator('#v')).toHaveText('count 7');
    await expect(own).toContainText(say(lang, 'It shows made-up data here. Nothing you press in it here is kept.'));
    await expect(dialog.getByTestId('update-edited')).toHaveCount(0);
    await shots(page, `dialog-both-${lang}`);

    // The new version alone is there as well, and says what it takes away.
    await own.getByRole('button', { name: say(lang, 'Take the new version without my changes') }).click();
    await expect(dialog.getByTestId('update-edited')).toBeVisible();
    await expect(own.locator('iframe')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: say(lang, 'Update without my changes') })).toBeEnabled();
    await shots(page, `dialog-without-${lang}`);
    await own.getByRole('button', { name: say(lang, 'Keep my changes') }).click();

    await dialog.getByRole('button', { name: say(lang, 'Update'), exact: true }).click();
    await expect(dialog.getByTestId('update-done')).toHaveText(say(lang, 'Updated to version {n}.', { n: 2 }));
    await expect(dialog.getByTestId('update-way-back')).toContainText(say(lang, 'Your changes are still in it. The tile’s history has it as it was before, if you want it back.'));
    await shots(page, `dialog-both-done-${lang}`);
    expect(runner.updates).toEqual([{ widget: 'tally', version: 2 }]);
    expect(runner.head?.files['widgets/tally/index.html']).toBe(both![0]!.content);
    await dialog.locator('.dialog-foot').getByRole('button', { name: say(lang, 'Close') }).click();
    await expect(card(page, tally).getByTestId('gallery-on-board').locator('span').first()).toHaveText(say(lang, 'On your board: version {n}', { n: 2 }));
  });
}

test('where the changes and the new version do not go together, the builder combines them, and its answer leads back to the update', async ({ world }) => {
  const { viewer, both } = await changedTally(world, 'update-combine', 'en');
  const { runner, page } = viewer;
  runner.merges.set('tally', { files: null, byBuilder: false, both: ['index.html'], unknown: false, laidOut: false });

  await page.goto('/');
  await page.locator(pinned('tally')).getByRole('button', { name: 'More for Tally' }).click();
  await page.getByRole('menuitem', { name: 'Update to version 2…' }).click();
  const dialog = page.getByTestId('tile-update');
  const own = dialog.getByTestId('update-own');
  await expect(own).toContainText('Your changes to this tile and the new version do not go together by themselves. Your builder can combine them.');
  // There is nothing to say yes to yet.
  await expect(dialog.getByRole('button', { name: 'Update', exact: true })).toHaveCount(0);
  await expect(dialog.getByTestId('update-changes')).toHaveCount(0);
  await shots(page, 'dialog-combine-en');

  const asked = runner.waitForTrigger('agent-run', (t) => (t.prompt ?? '').includes('Combine my changes to widgets/tally/ with its newer version: updates/tally/open.md says how.'));
  await dialog.getByRole('button', { name: 'Have the builder combine them' }).click();
  const { run } = (await asked) as Trigger & { run: string };
  // The builder has both versions before it is asked.
  expect(runner.merges.get('tally')?.laidOut).toBe(true);
  await expect(own).toContainText('The builder is combining them.');
  await shots(page, 'dialog-combining-en');
  await dialog.locator('.dialog-foot').getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);

  runner.merges.set('tally', { files: both, byBuilder: true, both: ['index.html'], unknown: false, laidOut: true });
  await runner.runEvents(run, [{ type: 'end', ok: true, text: 'Your line stands above the new version’s now.', error: null, commit: null, updates: ['tally'] }]);
  await page.getByRole('button', { name: 'Chat' }).click();
  await page.getByRole('tab', { name: 'Builder' }).click();
  const hint = page.getByRole('complementary', { name: 'Chat' }).getByTestId('merged-hint');
  await expect(hint).toContainText('“Tally” has your changes and the new version in it now. It goes on your board when you say so.');
  await shots(page, 'chat-combined-en');
  await hint.getByRole('button', { name: 'Look at it' }).click();
  await expect(own).toContainText('Your builder combined your changes with the new version. This is how it looks.');
  await expect(own.frameLocator('iframe').locator('body')).toContainText('my own line');
  await dialog.getByRole('button', { name: 'Update', exact: true }).click();
  await expect(dialog.getByTestId('update-done')).toHaveText('Updated to version 2.');
  await dialog.locator('.dialog-foot').getByRole('button', { name: 'Close' }).click();
  // On the board: nothing is left to look at, and the tile has what it held.
  await expect(hint).toHaveCount(0);
  await expect(page.frameLocator(`${pinned('tally')} iframe`).locator('body')).toContainText('my own line');
  await expect(page.frameLocator(`${pinned('tally')} iframe`).locator('#v')).toHaveText('count 41');
});

test('a tile whose newer version has the same script of somebody else as before is updated', async ({ world }) => {
  const owner = await person(world, 'update-script-owner-', 'en', { name: 'Ottilie Owner' });
  const tally = await offered(owner, 'tally', V2);
  const viewer = await person(world, 'update-script-', 'en');
  const took = await api(viewer.page, viewer.origin, 'POST', `/api/library/${tally}/take`, { version: 1, place: true, script: 'seen' });
  await expect.poll(() => viewer.runner.answered.find((a) => a.id === took.body.trigger)?.ok).toBe(true);
  await offered(owner, 'tally', { ...V2, 'index.html': PAGE(2) });

  await viewer.page.goto('/gallery');
  await card(viewer.page, tally).getByRole('button', { name: 'Update to version 2…' }).click();
  const dialog = viewer.page.getByTestId('tile-update');
  await expect(dialog.getByTestId('script-sentence')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Update' }).click();
  await expect(dialog.getByTestId('update-done')).toHaveText('Updated to version 2.');
});
