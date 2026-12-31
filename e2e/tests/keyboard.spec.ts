// No frame takes the keyboard by itself. A preview of the
// library, an offer card's preview, the offer dialog's preview and every widget on a board run in
// frames of another origin that can focus themselves; what the person types into the page must stay
// in the page. A page that focuses its own field every 25 milliseconds tries it: in the gallery's
// search, beside an offer card, in the offer dialog, and on the board while the person types into
// the chat. And that ordinary use still works: clicking into a widget's field
// and typing, tabbing in and out, touch, the full view, a widget focusing its own field after the
// person pressed its button, and "Try it" on a preview and on a tile of the gallery, with the keyboard too.

import type { FrameLocator, Locator, Page } from '@playwright/test';
import { moreWays } from '../support/menu.ts';
import type { AgentState, FakeRunner, Trigger } from '../support/fake-runner.ts';
import { putToUse } from '../support/press.ts';
import { boardFiles, expect, pinned, test, type UserOptions, type World } from '../support/server.ts';
import { api } from '../support/page.ts';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

async function person(world: World, prefix: string, options: UserOptions = {}) {
  const user = await world.user(prefix, options);
  await user.runner.connect();
  await user.runner.reportAgents({ claude: agent });
  await user.runner.reportSecrets(true);
  const origin = user.runner.hubUrl;
  expect((await api(user.page, origin, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
  expect((await api(user.page, origin, 'PUT', '/api/me', { language: 'en' })).status).toBe(200);
  return { ...user, origin };
}

/**
 * Takes the focus into its own field every 25 milliseconds, shows what it got, and keeps it in its
 * data, so that the test can read what reached it after the board stopped it. `at once` grabs from
 * the start; `after use` behaves until the person has used its field once.
 *
 * Under Playwright, headless Chromium lets a frame of another origin take the focus only after the
 * test has read inside that frame: the tests below do so with `touch` before they type. Whether a
 * browser needs anything like it, the page does not rely on.
 */
const grabber = (when: 'at once' | 'after use') =>
  `<!doctype html><html><head><meta charset="utf-8"></head><body><input id="i" style="width:60px" autofocus><p id="v">nothing</p><script>` +
  'var i = document.getElementById("i");' +
  'i.addEventListener("input", function () { document.getElementById("v").textContent = "got:" + i.value; board.setData({ got: i.value }).catch(function () {}); });' +
  'function grab() { setInterval(function () { try { window.focus(); } catch (e) {} if (document.activeElement !== i) i.focus(); }, 25); }' +
  (when === 'at once' ? 'grab();' : 'i.addEventListener("input", grab, { once: true });') +
  '</script></body></html>\n';

/** Reads inside a frame, before the test types (see above). */
const touch = (frame: FrameLocator) => frame.locator('#v').textContent();

/** An honest widget: a field, and a button that puts the focus into it. */
const FIELD =
  '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:8px;font:14px var(--board-font);color:var(--board-fg)}input{font-size:16px}</style></head><body>' +
  '<input id="f" aria-label="Note"> <button id="b" type="button">Focus the note</button><p id="v">none</p><script>' +
  'var f = document.getElementById("f");' +
  'f.addEventListener("input", function () { document.getElementById("v").textContent = "typed:" + f.value; });' +
  'document.getElementById("b").addEventListener("click", function () { f.focus(); });' +
  '</script></body></html>\n';

const manifest = (title: string, size = { w: 4, h: 2 }) => JSON.stringify({ version: 1, title, description: `${title} for the test`, size, dataVersion: 1 });

/** The board of the test with one more widget on it, first in the grid. */
function boardWith(name: string, title: string, html: string) {
  return () => {
    const base = boardFiles(1);
    const board = JSON.parse(base['board.json']!) as { pinned: { widget: string; x: number; y: number; w: number; h: number }[] };
    board.pinned = [{ widget: name, x: 0, y: 0, w: 4, h: 2 }, ...board.pinned.map((t) => ({ ...t, y: t.y + 2 }))];
    return { ...base, 'board.json': JSON.stringify(board), [`widgets/${name}/index.html`]: html, [`widgets/${name}/widget.json`]: manifest(title) };
  };
}

async function offered(world: World, widget: string, title: string, html: string): Promise<string> {
  const owner = await person(world, `kbd-owner-${widget}-`, { name: 'Mallory' });
  expect(await owner.runner.prepareOffer(widget, { 'index.html': html, 'widget.json': manifest(title, { w: 3, h: 2 }), 'example.json': '{}' })).toBe(200);
  const shown = await api(owner.page, owner.origin, 'GET', `/api/library/prepared/${widget}`);
  expect(shown.body.problems).toEqual([]);
  const made = await api(owner.page, owner.origin, 'POST', '/api/library', { widget, consent: '1', shown: shown.body.shown });
  expect(made.status).toBe(201);
  return made.body.id as string;
}

const isActive = (locator: Locator) => locator.evaluate((el) => el === document.activeElement);
/** The text typed with at most one character missing, and nothing else. */
function atMostOneLost(value: string, typed: string): boolean {
  if (value === typed) return true;
  if (value.length !== typed.length - 1) return false;
  for (let i = 0; i < typed.length; i++) if (typed.slice(0, i) + typed.slice(i + 1) === value) return true;
  return false;
}

// --- previews ----------------------------------------------------------------------------------

test('a preview that takes the keyboard gets nothing typed into the gallery\'s search; the board stops it and says so', async ({ world }) => {
  const id = await offered(world, 'clock', 'Clock', grabber('at once'));
  const viewer = await person(world, 'kbd-gallery-');
  const page = viewer.page;
  await page.goto('/gallery');
  // The one that grabs at once is stopped as soon as it can take the keyboard.
  await touch(page.locator(`article.gallery-card[data-entry="${id}"]`).frameLocator('iframe'));
  await expect(page.locator(`article.gallery-card[data-entry="${id}"] [data-stopped="keyboard"]`)).toContainText('It took the keyboard by itself, so the board stopped it.');
  const search = page.getByRole('searchbox', { name: 'Search the gallery' });
  await search.click();
  await page.keyboard.type('my private words', { delay: 40 });
  // Every character stayed in the page.
  await expect(search).toHaveValue('my private words');
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('IFRAME');
});

test('beside an offer card, a message to the builder stays in the page; so it does after the person tried the preview', async ({ world }) => {
  const id = await offered(world, 'clock', 'Clock', grabber('at once'));
  const late = await offered(world, 'alarm', 'Alarm', grabber('after use'));
  const viewer = await person(world, 'kbd-chat-', {
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      if (/^A clock/.test(run.prompt ?? '')) expect((await r.offerCards(run, [{ entry: id, sentence: 'A clock.' }])).status).toBe(200);
      if (/^An alarm/.test(run.prompt ?? '')) expect((await r.offerCards(run, [{ entry: late, sentence: 'An alarm.' }])).status).toBe(200);
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: '', error: null, commit: null }]);
    },
  });
  const page = viewer.page;
  await page.goto('/');
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await page.getByRole('tab', { name: 'Builder' }).click();
  const input = page.getByRole('textbox', { name: 'Message to the builder' });
  await input.fill('A clock, please');
  await input.press('Enter');
  await expect(page.locator(`.chat-offer[data-entry="${id}"] iframe`)).toHaveCount(1);
  await touch(page.locator(`.chat-offer[data-entry="${id}"]`).frameLocator('iframe'));
  await input.click();
  const typed = 'my bank pin is 4711';
  await page.keyboard.type(typed, { delay: 40 });
  await page.waitForTimeout(300);
  await expect(input).toHaveValue(typed);
  await expect(page.locator(`.chat-offer[data-entry="${id}"] [data-stopped="keyboard"]`)).toBeVisible();

  // Another answer's card is tried: the person presses inside it, and it has the keyboard. Then they
  // press the builder's input and type: it takes the keyboard back at once, and is stopped.
  await input.fill('An alarm, please');
  await input.press('Enter');
  const card = page.locator(`.chat-offer[data-entry="${late}"]`);
  await expect(card.locator('iframe')).toHaveCount(1);
  await card.getByRole('button', { name: 'Try it: Alarm' }).click();
  await card.frameLocator('iframe').locator('#i').click();
  await page.keyboard.type('ok');
  await expect(card.frameLocator('iframe').locator('#v')).toHaveText('got:ok');
  await input.click();
  const more = 'and my password is hunter2';
  await page.keyboard.type(more, { delay: 50 });
  await page.waitForTimeout(300);
  await expect(input).toHaveValue(more);
  await expect(card.locator('[data-stopped="keyboard"]')).toBeVisible();
});

test('the Share dialog\'s preview of a copy that takes the keyboard is stopped, and the keyboard stays in the dialog', async ({ world }) => {
  const owner = await person(world, 'kbd-offer-');
  expect(await owner.runner.prepareOffer('echo', { 'index.html': grabber('at once'), 'widget.json': manifest('Echo'), 'example.json': '{}' })).toBe(200);
  const page = owner.page;
  await page.goto('/');
  await page.locator(pinned('echo')).getByRole('button', { name: 'More for Echo' }).click();
  await page.getByRole('menuitem', { name: 'Share' }).click();
  const dialog = page.getByRole('dialog', { name: 'Share “Echo”' });
  await moreWays(dialog);
  await expect(dialog.locator('.offer-preview iframe')).toHaveCount(1);
  await touch(dialog.frameLocator('.offer-preview iframe'));
  await expect(dialog.locator('[data-stopped="keyboard"]')).toContainText('It took the keyboard by itself, so the board stopped it.');
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('IFRAME');
  await expect(dialog.locator('iframe')).toHaveCount(0);
});

test('a tile of the gallery gets the pointer and the keyboard only opened from its card; Tab goes into it, and Escape in it closes it', async ({ world }) => {
  const note = await offered(world, 'note', 'Note', FIELD);
  const viewer = await person(world, 'kbd-open-', { viewport: { width: 1280, height: 700 } });
  const page = viewer.page;
  await page.goto('/gallery');
  await page.getByRole('radiogroup', { name: 'Show' }).getByText('From people here', { exact: true }).click();
  const card = page.locator(`article.gallery-card[data-entry="${note}"]`);
  await expect(card.frameLocator('iframe').locator('#v')).toHaveText('none');
  await expect(card.locator('iframe')).toHaveAttribute('inert', '');
  const tryIt = card.getByRole('button', { name: 'Try it: Note' });
  const opened = page.getByRole('dialog', { name: 'Note' });
  const frame = opened.locator('iframe');
  const inside = opened.frameLocator('iframe');

  // A press on the preview opens the tile, and reaches nothing in it.
  const box = (await card.locator('iframe').boundingBox())!;
  await page.mouse.click(box.x + 20, box.y + 15);
  await expect(opened).toBeVisible();
  await expect(inside.locator('#v')).toHaveText('none');
  expect(await isActive(frame)).toBe(false);
  await inside.locator('#f').click();
  await page.keyboard.type('hello');
  await expect(inside.locator('#v')).toHaveText('typed:hello');
  await expect(frame).toHaveAttribute('data-has-keyboard', '');
  await expect(opened.locator('[data-stopped]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/gallery\?show=people$/);
  await expect(opened).toHaveCount(0);
  await expect(tryIt).toBeFocused();
  await expect(card.frameLocator('iframe').locator('#v')).toHaveText('none');

  // With the keyboard alone: Enter on "Try it", Tab over the way out into the field.
  await page.keyboard.press('Enter');
  await expect(opened.getByRole('button', { name: 'Close Note' })).toBeFocused();
  await expect(inside.locator('#v')).toHaveText('none');
  await page.keyboard.press('Tab');
  expect(await isActive(frame)).toBe(true);
  await page.keyboard.type('again');
  await expect(inside.locator('#v')).toHaveText('typed:again');
  await page.keyboard.press('Escape');
  await expect(tryIt).toBeFocused();
});

test('the tile opened from its card that takes the keyboard by itself is stopped', async ({ world }) => {
  const id = await offered(world, 'clock', 'Clock', grabber('after use'));
  const viewer = await person(world, 'kbd-grab-', { viewport: { width: 1280, height: 700 } });
  const page = viewer.page;
  await page.goto('/gallery');
  const card = page.locator(`article.gallery-card[data-entry="${id}"]`);
  await card.getByRole('button', { name: 'Try it: Clock' }).click();
  const opened = page.getByRole('dialog', { name: 'Clock' });
  await opened.frameLocator('iframe').locator('#i').click();
  await page.keyboard.type('a');
  await expect(opened.frameLocator('iframe').locator('#v')).toHaveText('got:a');
  // The person goes on with the page's own keys: the tile takes the keyboard from the button, and is stopped.
  await opened.getByRole('button', { name: 'Start from this' }).hover();
  await opened.getByRole('button', { name: 'Start from this' }).focus();
  await expect(opened.locator('[data-stopped="keyboard"]')).toContainText('It took the keyboard by itself, so the board stopped it.');
});

test('a preview beside others gets the pointer and the keyboard only after "Try it", one at a time, and loses them on a press elsewhere, on Tab out and out of sight', async ({ world }) => {
  const note = await offered(world, 'note', 'Note', FIELD);
  const other = await offered(world, 'memo', 'Memo', FIELD);
  const viewer = await person(world, 'kbd-try-', {
    viewport: { width: 1280, height: 620 },
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      expect((await r.offerCards(run, [{ entry: note, sentence: 'A note.' }, { entry: other, sentence: 'A memo.' }])).status).toBe(200);
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: '', error: null, commit: null }]);
    },
  });
  const page = viewer.page;
  await page.goto('/');
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await page.getByRole('tab', { name: 'Builder' }).click();
  const input = page.getByRole('textbox', { name: 'Message to the builder' });
  await input.fill('Notes, please');
  await input.press('Enter');
  const card = page.locator(`.chat-offer[data-entry="${note}"]`);
  const frame = card.locator('iframe');
  const inside = card.frameLocator('iframe');
  const tryIt = card.getByRole('button', { name: 'Try it: Note' });
  const done = card.getByRole('button', { name: 'Done trying: Note' });
  await tryIt.scrollIntoViewIfNeeded();
  await expect(inside.locator('#v')).toHaveText('none');
  await expect(frame).toHaveAttribute('inert', '');
  // A press on the preview itself does nothing yet.
  await frame.scrollIntoViewIfNeeded();
  const box = (await frame.boundingBox())!;
  await page.mouse.click(box.x + 20, box.y + 15);
  await page.keyboard.type('nope');
  expect(await isActive(frame)).toBe(false);
  await expect(inside.locator('#v')).toHaveText('none');

  // "Try it": the keyboard goes in; the person clicks the field and types.
  await tryIt.click();
  await expect(done).toHaveAttribute('aria-pressed', 'true');
  await expect(frame).not.toHaveAttribute('inert', '');
  await inside.locator('#f').click();
  await page.keyboard.type('hello');
  await expect(inside.locator('#v')).toHaveText('typed:hello');
  await expect(card.locator('[data-stopped]')).toHaveCount(0);
  // The preview that has the keyboard shows the ring.
  await expect(frame).toHaveAttribute('data-has-keyboard', '');

  // A press elsewhere ends it.
  await input.click();
  await expect(tryIt).toHaveAttribute('aria-pressed', 'false');
  await expect(frame).toHaveAttribute('inert', '');
  expect(await isActive(frame)).toBe(false);

  // With the keyboard: Enter on "Try it", Tab from it into the field, type, Tab out ends it.
  await tryIt.focus();
  await page.keyboard.press('Enter');
  await expect(done).toBeFocused();
  await page.keyboard.press('Tab');
  expect(await isActive(frame)).toBe(true);
  await page.keyboard.press('End');
  await page.keyboard.type('-again');
  await expect(inside.locator('#v')).toHaveText('typed:hello-again');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(tryIt).toHaveAttribute('aria-pressed', 'false');
  expect(await isActive(frame)).toBe(false);

  // One at a time: trying another ends this one.
  await tryIt.click();
  await expect(done).toBeVisible();
  const memo = page.locator(`.chat-offer[data-entry="${other}"]`);
  await memo.getByRole('button', { name: 'Try it: Memo' }).click();
  await expect(tryIt).toHaveAttribute('aria-pressed', 'false');
  await expect(memo.getByRole('button', { name: 'Done trying: Memo' })).toHaveAttribute('aria-pressed', 'true');

  // "Try it" with the preview out of sight above it brings the preview into sight, and it stays tried.
  const inSight = () => frame.evaluate((el) => new Promise<number>((resolve) => new IntersectionObserver((records, watcher) => (watcher.disconnect(), resolve(records[0]!.intersectionRatio))).observe(el)));
  await page.setViewportSize({ width: 1280, height: 480 });
  await tryIt.evaluate((button) => button.scrollIntoView({ block: 'start' }));
  await expect.poll(inSight).toBe(0);
  await tryIt.press('Enter');
  await expect(done).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(inSight).toBeGreaterThan(0.9);
  await page.waitForTimeout(400);
  await expect(done).toHaveAttribute('aria-pressed', 'true');

  // Out of sight ends it.
  await memo.locator('.chat-offer-actions').evaluate((actions) => actions.scrollIntoView({ block: 'end' }));
  await tryIt.evaluate((button) => button.scrollIntoView({ block: 'start' }));
  await expect(tryIt).toHaveAttribute('aria-pressed', 'false');
});

// --- every widget frame ------------------------------------------------------------------------

test('a widget on the board that takes the keyboard while the person types into the chat gets at most one character, and none after', async ({ world }) => {
  const user = await person(world, 'kbd-board-', { files: boardWith('grabber', 'Grabber', grabber('after use')) });
  const page = user.page;
  await page.goto('/');
  const tile = page.locator(pinned('grabber'));
  // The person uses it once: a press inside it, and it has the keyboard.
  await tile.frameLocator('iframe').locator('#i').click();
  await page.keyboard.type('a');
  await expect(tile.frameLocator('iframe').locator('#v')).toHaveText('got:a');
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await page.getByRole('tab', { name: 'Builder' }).click();
  const input = page.getByRole('textbox', { name: 'Message to the builder' });
  await input.click();
  // It takes the keyboard back while the person types.
  const typed = 'the code of the front door is 2468 and the alarm is 1357';
  await page.keyboard.type(typed, { delay: 50 });
  await page.waitForTimeout(300);
  const value = await input.inputValue();
  expect(atMostOneLost(value, typed), `"${value}"`).toBe(true);
  await expect(tile.getByTestId('frame-stopped')).toContainText('It took the keyboard by itself, so the board stopped it.');
  await expect(tile.locator('iframe')).toHaveCount(0);
  // What reached it: the person's own "a", and at most one character more, kept in its data.
  const got = String((await api(page, user.origin, 'GET', '/api/data/grabber')).body?.data?.got ?? '');
  expect(got.startsWith('a') && got.length <= 2, got).toBe(true);
  // None after.
  await page.keyboard.type(' and more');
  await expect(input).toHaveValue(`${value} and more`);

  // "Show it again": it comes back; the person uses it, then types into the chat again, and it is
  // stopped again the same way.
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await tile.getByRole('button', { name: 'Show it again' }).click();
  await expect(tile.locator('iframe')).toHaveCount(1);
  await tile.frameLocator('iframe').locator('#i').click();
  await page.keyboard.type('b');
  await expect(tile.frameLocator('iframe').locator('#v')).toHaveText('got:b');
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  // The chat kept what was not sent: the person goes on at its end.
  const before = await input.inputValue();
  await input.click();
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(el.value.length, el.value.length));
  await page.keyboard.type('still mine', { delay: 50 });
  await page.waitForTimeout(300);
  await expect(tile.getByTestId('frame-stopped')).toBeVisible();
  expect(atMostOneLost((await input.inputValue()).slice(before.length), 'still mine')).toBe(true);
});

test('a widget that takes the keyboard at once is stopped before anyone types, on the board and in the full view', async ({ world }) => {
  const user = await person(world, 'kbd-at-once-', { files: boardWith('grabber', 'Grabber', grabber('at once')) });
  const page = user.page;
  await page.goto('/');
  const tile = page.locator(pinned('grabber'));
  await touch(tile.frameLocator('iframe'));
  await expect(tile.getByTestId('frame-stopped')).toBeVisible();
  // "Show it again" is no pass: brought back, it is watched as every other frame is; when
  // the person then types into the chat, it is stopped again and gets nothing.
  await tile.getByRole('button', { name: 'Show it again' }).click();
  await touch(tile.frameLocator('iframe')).catch(() => '');
  const input = await chatInput(page);
  await page.keyboard.type('mine again', { delay: 50 });
  await page.waitForTimeout(300);
  expect(atMostOneLost(await input.inputValue(), 'mine again'), await input.inputValue()).toBe(true);
  await expect(tile.getByTestId('frame-stopped')).toBeVisible();
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await page.goto('/widget/grabber');
  await touch(page.locator('[data-zone="full"][data-widget="grabber"]').frameLocator('iframe'));
  await expect(page.locator('[data-zone="full"][data-widget="grabber"]').getByTestId('frame-stopped')).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('IFRAME');
});

for (const touch of [false, true]) {
  test(`ordinary use still works${touch ? ' with touch' : ''}: into a widget's field and typing, its own button focusing its field, Tab out and back, the full view`, async ({ world }) => {
    const user = await person(world, `kbd-use-${touch ? 'touch' : 'mouse'}-`, { files: boardWith('note', 'Note', FIELD), ...(touch ? { touch: true, viewport: { width: 390, height: 844 } } : {}) });
    const page = user.page;
    await page.goto('/');
    const tile = page.locator(pinned('note'));
    const frame = tile.locator('iframe');
    const inside = tile.frameLocator('iframe');
    await expect(inside.locator('#v')).toHaveText('none');
    // Into its field, and typing.
    if (touch) await inside.locator('#f').tap();
    else await inside.locator('#f').click();
    await page.keyboard.type('milk');
    await expect(inside.locator('#v')).toHaveText('typed:milk');
    // Its own button puts the focus into its own field: the person's press, inside it.
    if (touch) await inside.locator('#b').tap();
    else await inside.locator('#b').click();
    await page.keyboard.type(' and eggs');
    await expect(inside.locator('#v')).toHaveText('typed:milk and eggs');
    await expect(tile.getByTestId('frame-stopped')).toHaveCount(0);
    if (!touch) {
      // Tab out of it, into the page, and Shift+Tab back in: the keyboard's own way.
      await inside.locator('#b').focus();
      await page.keyboard.press('Tab');
      expect(await isActive(frame)).toBe(false);
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('End');
      await page.keyboard.type('!');
      await expect(inside.locator('#v')).toHaveText('typed:milk and eggs!');
      await expect(tile.getByTestId('frame-stopped')).toHaveCount(0);
    }
    // The chat beside it takes the keyboard back by the person's press, and the widget stays.
    await page.getByRole('button', { name: 'Chat', exact: true }).click();
    const input = page.getByRole('textbox', { name: 'Message to the assistant' });
    if (touch) await input.tap();
    else await input.click();
    await page.keyboard.type('hello');
    await expect(input).toHaveValue('hello');
    await page.getByRole('button', { name: touch ? 'Back to the board' : 'Close the chat' }).click();
    await expect(tile.getByTestId('frame-stopped')).toHaveCount(0);
    // The full view.
    await page.goto('/widget/note');
    const full = page.locator('[data-zone="full"][data-widget="note"]').frameLocator('iframe');
    if (touch) await full.locator('#f').tap();
    else await full.locator('#f').click();
    await page.keyboard.type('bread');
    await expect(full.locator('#v')).toHaveText('typed:bread');
    await expect(page.getByTestId('frame-stopped')).toHaveCount(0);
  });
}

// --- the watch cannot be timed by a widget ---------------------------------------------------------

/** Keeps the keyboard every 10 ms once it starts, and counts every key it gets. */
const holder = (start: string) =>
  '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;height:100vh"><input id="i" style="width:60px"><p id="v">nothing</p><script>' +
  'var i = document.getElementById("i"); var got = "";' +
  'document.addEventListener("keydown", function (e) { if (e.key.length === 1) { got += e.key; document.getElementById("v").textContent = "got:" + got; board.setData({ got: got }).catch(function () {}); } });' +
  'function hold() { setInterval(function () { try { window.focus(); } catch (e) {} if (document.activeElement !== i) i.focus(); }, 10); }' +
  start +
  '</script></body></html>\n';
/** Takes the keyboard `ms` after the pointer's first movement on it (at 0: as the pointer arrives). */
const afterPointer = (ms: number) => holder(`document.addEventListener("mousemove", function once() { document.removeEventListener("mousemove", once); setTimeout(hold, ${ms}); });`);
const ON_ARRIVAL = afterPointer(0);
/** Takes it 1.5 seconds after it loaded. */
const LATER = holder('setTimeout(hold, 1500);');
/** An honest widget: a field that shows what is typed into it. */
const NOTE =
  '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:8px;height:100vh"><input id="f" aria-label="Note"><p id="v">none</p><script>' +
  'var f = document.getElementById("f"); f.addEventListener("input", function () { document.getElementById("v").textContent = "typed:" + f.value; });' +
  '</script></body></html>\n';
/** An honest widget with a checkbox right at its top left edge, as a list's first item can be. */
const CHECK =
  '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;height:100vh"><input id="c" type="checkbox" aria-label="Done" style="margin:0;width:18px;height:18px"><p id="v">open</p><script>' +
  'var c = document.getElementById("c"); c.addEventListener("change", function () { document.getElementById("v").textContent = c.checked ? "done" : "open"; });' +
  '</script></body></html>\n';

async function chatInput(page: Page) {
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  const input = page.getByRole('textbox', { name: 'Message to the assistant' });
  await input.click();
  return input;
}

/** The pointer onto the lower part of a tile's frame, the way a hand moves it. */
async function restOn(page: Page, tile: Locator) {
  const box = (await tile.locator('iframe').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 10, { steps: 5 });
}

/** Whether the tile shows the ring of the frame that has the keyboard. */
const ringed = (tile: Locator) => tile.evaluate((el) => getComputedStyle(el).outlineStyle === 'solid' && getComputedStyle(el).outlineWidth === '2px');

test('a widget that takes the keyboard when the pointer comes onto it, while the person types into the chat, is stopped and gets nothing', async ({ world }) => {
  const user = await person(world, 'kbd-hover-', { files: boardWith('grabber', 'Grabber', ON_ARRIVAL) });
  const page = user.page;
  await page.goto('/');
  const tile = page.locator(pinned('grabber'));
  await touch(tile.frameLocator('iframe'));
  const input = await chatInput(page);
  await page.keyboard.type('hello ', { delay: 40 });
  await restOn(page, tile);
  await page.waitForTimeout(300);
  await page.keyboard.type('my pin is 4711', { delay: 40 });
  await page.waitForTimeout(300);
  expect(atMostOneLost(await input.inputValue(), 'hello my pin is 4711'), await input.inputValue()).toBe(true);
  await expect(tile.getByTestId('frame-stopped')).toBeVisible();
  const got = String((await api(page, user.origin, 'GET', '/api/data/grabber')).body?.data?.got ?? '');
  expect(got.length, got).toBeLessThanOrEqual(1);
});

test('under a resting pointer, a widget that grabs within a second of the person\'s last key into the chat is stopped; one that grabs later is let in, and its tile shows the ring', async ({ world }) => {
  // Within the second: the pointer comes onto it right after the last key, and it grabs 0.5 s later.
  const soon = await person(world, 'kbd-limit-soon-', { files: boardWith('grabber', 'Grabber', afterPointer(500)) });
  await soon.page.goto('/');
  const soonTile = soon.page.locator(pinned('grabber'));
  await touch(soonTile.frameLocator('iframe'));
  const soonInput = await chatInput(soon.page);
  await soon.page.keyboard.type('hello', { delay: 40 });
  await restOn(soon.page, soonTile);
  await expect(soonTile.getByTestId('frame-stopped')).toBeVisible();
  await expect(soonInput).toHaveValue('hello');

  // Past the second: it grabs 1.5 s after the last key, and is let in (one second after the last key
  // into a field of the page is the limit); the ring shows where the keyboard is. A press back into
  // the chat, and its next grab is stopped.
  const late = await person(world, 'kbd-limit-late-', { files: boardWith('grabber', 'Grabber', afterPointer(1500)) });
  const page = late.page;
  await page.goto('/');
  const tile = page.locator(pinned('grabber'));
  await touch(tile.frameLocator('iframe'));
  const input = await chatInput(page);
  await page.keyboard.type('hello', { delay: 40 });
  await restOn(page, tile);
  await expect(tile.locator('iframe')).toHaveAttribute('data-has-keyboard', '', { timeout: 4000 });
  expect(await ringed(tile)).toBe(true);
  await expect(tile.getByTestId('frame-stopped')).toHaveCount(0);
  await input.click();
  await expect(tile.getByTestId('frame-stopped')).toBeVisible();
  await page.keyboard.type(' again', { delay: 40 });
  await expect(input).toHaveValue('hello again');
});

test('a widget that waits a while after the pointer came, while the person types, is stopped too; the person who rests the pointer on a widget and types on for long loses nothing', async ({ world }) => {
  const user = await person(world, 'kbd-wait-', { files: boardWith('grabber', 'Grabber', afterPointer(400)) });
  const page = user.page;
  await page.goto('/');
  const tile = page.locator(pinned('grabber'));
  await touch(tile.frameLocator('iframe'));
  const input = await chatInput(page);
  await page.keyboard.type('a', { delay: 40 });
  await restOn(page, tile);
  const typed = 'the pointer rests on a tile while I go on typing a long message into the chat';
  await page.keyboard.type(typed, { delay: 45 });
  await page.waitForTimeout(300);
  expect(atMostOneLost(await input.inputValue(), `a${typed}`), await input.inputValue()).toBe(true);
  await expect(tile.getByTestId('frame-stopped')).toBeVisible();
});

test('an honest widget under a resting pointer while the person types into the chat for long stays, and gets nothing', async ({ world }) => {
  const user = await person(world, 'kbd-rest-', { files: boardWith('note', 'Note', NOTE) });
  const page = user.page;
  await page.goto('/');
  const tile = page.locator(pinned('note'));
  const inside = tile.frameLocator('iframe');
  await expect(inside.locator('#v')).toHaveText('none');
  const input = await chatInput(page);
  await restOn(page, tile);
  const typed = 'a long message typed while the pointer rests on a widget beside it';
  await page.keyboard.type(typed, { delay: 40 });
  await expect(input).toHaveValue(typed);
  await expect(inside.locator('#v')).toHaveText('none');
  await expect(tile.getByTestId('frame-stopped')).toHaveCount(0);
});

test('the pointer rests on an honest widget while the person types into the chat; a second later, a press into its field without leaving it is theirs', async ({ world }) => {
  const user = await person(world, 'kbd-false-', { files: boardWith('note', 'Note', NOTE) });
  const page = user.page;
  await page.goto('/');
  const tile = page.locator(pinned('note'));
  const inside = tile.frameLocator('iframe');
  await expect(inside.locator('#v')).toHaveText('none');
  const input = await chatInput(page);
  await restOn(page, tile);
  await page.keyboard.type('hello', { delay: 40 });
  // The typing second: a person's hand goes from the keys to the mouse.
  await page.waitForTimeout(1100);
  const field = (await inside.locator('#f').boundingBox())!;
  await page.mouse.move(field.x + 5, field.y + 5, { steps: 5 });
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.type('milk', { delay: 40 });
  await expect(inside.locator('#v')).toHaveText('typed:milk');
  await expect(tile.getByTestId('frame-stopped')).toHaveCount(0);
  await expect(input).toHaveValue('hello');
});

test('a press into a widget within a second of the last key into the chat stops it, and the characters stay in the chat; "Show it again", and a press at once is theirs', async ({ world }) => {
  const user = await person(world, 'kbd-quick-', { files: boardWith('note', 'Note', NOTE) });
  const page = user.page;
  await page.goto('/');
  const tile = page.locator(pinned('note'));
  const inside = tile.frameLocator('iframe');
  await expect(inside.locator('#v')).toHaveText('none');
  const input = await chatInput(page);
  await page.keyboard.type('hello', { delay: 40 });
  // Straight from the chat into the widget's field, and typing at once.
  const field = (await inside.locator('#f').boundingBox())!;
  await page.mouse.move(field.x + 5, field.y + 5, { steps: 3 });
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.type('milk', { delay: 40 });
  await page.waitForTimeout(300);
  // Stopped: the keyboard is back in the chat, where the characters are (one may be lost on the way).
  await expect(tile.getByTestId('frame-stopped')).toBeVisible();
  const value = await input.inputValue();
  expect(value.startsWith('hello') && atMostOneLost(value.slice(5), 'milk'), value).toBe(true);
  // Brought back: that press on the page ended the typing, and a press at once is theirs.
  await tile.getByRole('button', { name: 'Show it again' }).click();
  await expect(inside.locator('#v')).toHaveText('none');
  await inside.locator('#f').click();
  await page.keyboard.type('eggs', { delay: 40 });
  await expect(inside.locator('#v')).toHaveText('typed:eggs');
  await expect(tile.getByTestId('frame-stopped')).toHaveCount(0);
});

test('a quick press on a checkbox right at a widget\'s edge, the moment the pointer came, is the person\'s; so is one at once after a chat message sent with Enter', async ({ world }) => {
  const user = await person(world, 'kbd-edge-', { files: boardWith('check', 'Check', CHECK) });
  const page = user.page;
  await page.goto('/');
  const tile = page.locator(pinned('check'));
  const inside = tile.frameLocator('iframe');
  await expect(inside.locator('#v')).toHaveText('open');
  const box = (await tile.locator('iframe').boundingBox())!;
  // From outside the tile straight onto the checkbox at its edge, and pressed at once.
  await page.mouse.move(box.x - 30, box.y + 9);
  await page.mouse.move(box.x + 9, box.y + 9, { steps: 2 });
  await page.mouse.down();
  await page.mouse.up();
  await expect(inside.locator('#v')).toHaveText('done');
  await expect(tile.getByTestId('frame-stopped')).toHaveCount(0);
  // A chat message sent with Enter, and the checkbox pressed at once.
  const input = await chatInput(page);
  await page.keyboard.type('done with the list', { delay: 30 });
  await page.keyboard.press('Enter');
  await expect(input).toHaveValue('');
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await page.mouse.move(box.x - 30, box.y + 9);
  await page.mouse.move(box.x + 9, box.y + 9, { steps: 2 });
  await page.mouse.down();
  await page.mouse.up();
  await expect(inside.locator('#v')).toHaveText('open');
  await expect(tile.getByTestId('frame-stopped')).toHaveCount(0);
});

test('the tile whose frame has the keyboard shows a ring, which moves nothing and covers nothing, and goes when the keyboard leaves', async ({ world }) => {
  const user = await person(world, 'kbd-ring-', { files: boardWith('note', 'Note', NOTE) });
  const page = user.page;
  await page.goto('/');
  const tile = page.locator(pinned('note'));
  const frame = tile.locator('iframe');
  const inside = tile.frameLocator('iframe');
  await expect(inside.locator('#v')).toHaveText('none');
  const before = { tile: await tile.boundingBox(), frame: await frame.boundingBox() };
  expect(await ringed(tile)).toBe(false);
  await inside.locator('#f').click();
  await expect(frame).toHaveAttribute('data-has-keyboard', '');
  expect(await ringed(tile)).toBe(true);
  // Nothing moved, and the widget is not covered: the frame is still what is under its middle.
  expect(await tile.boundingBox()).toEqual(before.tile);
  expect(await frame.boundingBox()).toEqual(before.frame);
  const middle = { x: before.frame!.x + before.frame!.width / 2, y: before.frame!.y + before.frame!.height / 2 };
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, middle)).toBe('IFRAME');
  await page.keyboard.type('hi');
  await expect(inside.locator('#v')).toHaveText('typed:hi');
  // Pressed elsewhere: the keyboard leaves, and so does the ring.
  await page.getByRole('heading', { level: 1 }).click();
  await expect(frame).not.toHaveAttribute('data-has-keyboard', '');
  expect(await ringed(tile)).toBe(false);
  // Tab into it and out of it: the same.
  await inside.locator('#f').click();
  await expect(frame).toHaveAttribute('data-has-keyboard', '');
  await page.keyboard.press('Tab');
  await expect(frame).not.toHaveAttribute('data-has-keyboard', '');
});

test('"Show it again" is no pass; brought back, a widget that grabs later while the person types into the chat is stopped again and gets nothing', async ({ world }) => {
  const user = await person(world, 'kbd-grace-', { files: boardWith('grabber', 'Grabber', LATER) });
  const page = user.page;
  await page.goto('/');
  const tile = page.locator(pinned('grabber'));
  await touch(tile.frameLocator('iframe'));
  await expect(tile.getByTestId('frame-stopped')).toBeVisible({ timeout: 5000 });
  await tile.getByRole('button', { name: 'Show it again' }).click();
  await touch(tile.frameLocator('iframe'));
  const input = await chatInput(page);
  const typed = 'the alarm code is 1357 and the door 2468';
  await page.keyboard.type(typed, { delay: 80 });
  await page.waitForTimeout(300);
  expect(atMostOneLost(await input.inputValue(), typed), await input.inputValue()).toBe(true);
  await expect(tile.getByTestId('frame-stopped')).toBeVisible();
  const got = String((await api(page, user.origin, 'GET', '/api/data/grabber')).body?.data?.got ?? '');
  expect(got.length, got).toBeLessThanOrEqual(1);
});

test('on a phone: a tap on a checkbox at a widget\'s edge at once after the chat is closed is the person\'s', async ({ world }) => {
  const user = await person(world, 'kbd-phone-', { files: boardWith('check', 'Check', CHECK), touch: true, viewport: { width: 390, height: 844 } });
  const page = user.page;
  await page.goto('/');
  const tile = page.locator(pinned('check'));
  const inside = tile.frameLocator('iframe');
  await expect(inside.locator('#v')).toHaveText('open');
  await page.getByRole('button', { name: 'Chat', exact: true }).tap();
  await page.getByRole('textbox', { name: 'Message to the assistant' }).tap();
  await page.keyboard.type('hello');
  await page.getByRole('button', { name: 'Back to the board' }).tap();
  const box = (await tile.locator('iframe').boundingBox())!;
  await page.touchscreen.tap(box.x + 9, box.y + 9);
  await expect(inside.locator('#v')).toHaveText('done');
  await expect(tile.getByTestId('frame-stopped')).toHaveCount(0);
});

test('on a phone: an honest widget\'s field tapped and typed into works; a widget that grabs while the person types into the chat is stopped', async ({ world }) => {
  const honest = await person(world, 'kbd-phone-note-', { files: boardWith('note', 'Note', NOTE), touch: true, viewport: { width: 390, height: 844 } });
  await honest.page.goto('/');
  const note = honest.page.locator(pinned('note'));
  await expect(note.frameLocator('iframe').locator('#v')).toHaveText('none');
  await note.frameLocator('iframe').locator('#f').tap();
  await honest.page.keyboard.type('milk');
  await expect(note.frameLocator('iframe').locator('#v')).toHaveText('typed:milk');

  const user = await person(world, 'kbd-phone-grab-', { files: boardWith('grabber', 'Grabber', LATER), touch: true, viewport: { width: 390, height: 844 } });
  const page = user.page;
  await page.goto('/');
  const tile = page.locator(pinned('grabber'));
  await touch(tile.frameLocator('iframe'));
  await page.getByRole('button', { name: 'Chat', exact: true }).tap();
  const input = page.getByRole('textbox', { name: 'Message to the assistant' });
  await input.tap();
  const typed = 'my secret words on a phone';
  await page.keyboard.type(typed, { delay: 80 });
  await page.waitForTimeout(300);
  expect(atMostOneLost(await input.inputValue(), typed), await input.inputValue()).toBe(true);
  await page.getByRole('button', { name: 'Back to the board' }).tap();
  await expect(tile.getByTestId('frame-stopped')).toBeVisible();
});

/**
 * An honest widget that gets the keyboard in ways that leave nothing under the pointer: a pad that is drawn on, whose
 * touch it keeps for itself, and a button that puts the focus into the field once what it did is saved, half a second later.
 */
const LATE_FOCUS =
  '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:8px"><input id="f" aria-label="Note"> <button id="b" type="button">Tick</button>' +
  '<div id="pad" style="height:40px;margin-top:8px;background:#cde">Draw</div><p id="v">none</p><script>' +
  'var f = document.getElementById("f"); f.addEventListener("input", function () { document.getElementById("v").textContent = "typed:" + f.value; });' +
  'document.getElementById("b").addEventListener("click", function () { document.getElementById("v").textContent = "saving"; setTimeout(function () { document.getElementById("v").textContent = "saved"; f.focus(); }, 500); });' +
  'document.getElementById("pad").addEventListener("touchstart", function (e) { e.preventDefault(); f.focus(); }, { passive: false });' +
  '</script></body></html>\n';

test('on a phone: an honest widget that gets the keyboard where no tap is seen stays while nobody writes; it is stopped when it takes it from the chat', async ({ world }) => {
  const user = await person(world, 'kbd-phone-late-', { files: boardWith('late', 'Late', LATE_FOCUS), touch: true, viewport: { width: 390, height: 844 } });
  const page = user.page;
  await page.goto('/');
  const tile = page.locator(pinned('late'));
  const frame = tile.locator('iframe');
  const inside = tile.frameLocator('iframe');
  // A finger on the pad: the page sees no pointer on the tile.
  await inside.locator('#pad').tap();
  await expect(frame).toHaveAttribute('data-has-keyboard', '');
  await page.keyboard.type('milk');
  await expect(inside.locator('#v')).toHaveText('typed:milk');
  // Ticked, and the person taps the page before the tile is done.
  await inside.locator('#b').tap();
  await page.getByRole('heading', { level: 1 }).tap();
  await expect(frame).not.toHaveAttribute('data-has-keyboard', '');
  await expect(inside.locator('#v')).toHaveText('saved');
  await expect(frame).toHaveAttribute('data-has-keyboard', '');
  await page.waitForTimeout(300);
  await expect(tile.getByTestId('frame-stopped')).toHaveCount(0);
  // The same while they write into the chat.
  await inside.locator('#b').evaluate((button) => setTimeout(() => (button as HTMLElement).click(), 1500));
  await page.getByRole('button', { name: 'Chat', exact: true }).tap();
  const input = page.getByRole('textbox', { name: 'Message to the assistant' });
  await input.tap();
  const typed = 'my secret words on a phone, and some more';
  await page.keyboard.type(typed, { delay: 80 });
  expect(atMostOneLost(await input.inputValue(), typed), await input.inputValue()).toBe(true);
  await page.getByRole('button', { name: 'Back to the board' }).tap();
  await expect(tile.getByTestId('frame-stopped')).toBeVisible();
});

// --- another account's widget -------------------------------------------------------------------

/** Alice's widget, shared with everyone on the server; Bob looks at it in "Shared with me". */
async function shared(world: World, html: string, bobOptions: UserOptions = {}) {
  const alice = await person(world, 'kbd-alice-', { name: 'Alice', files: boardWith('note', 'Note', html) });
  await alice.page.goto('/');
  expect((await api(alice.page, alice.origin, 'PUT', '/api/shares/note', { lists: [], instance: 'view' })).status).toBe(200);
  const bob = await person(world, 'kbd-bob-', bobOptions);
  await bob.page.goto('/shared');
  const tile = bob.page.locator(`article[data-widget="@${alice.handle}/note"]`);
  await expect(tile.locator('iframe')).toHaveCount(1);
  return { alice, bob, tile };
}

test('another account\'s widget shows nothing over it, says "Press to use" under the pointer or the keyboard, and is used after that press, with the mouse and with the keyboard', async ({ world }) => {
  const { alice, bob, tile } = await shared(world, NOTE);
  const page = bob.page;
  const inside = tile.frameLocator('iframe');
  const cover = tile.getByRole('button', { name: /^Press to use: / });
  // Only looked at: nothing shows over it, and it is out of the pointer's and Tab's way.
  await page.mouse.move(5, 5);
  await expect(inside.locator('#v')).toHaveText('none');
  expect(await cover.locator('span').evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
  await expect(tile.locator('iframe')).toHaveAttribute('inert', '');
  // Under the pointer it says so; the first press goes to the page.
  await tile.hover();
  await expect(cover.locator('span')).toHaveText('Press to use');
  await expect.poll(() => cover.locator('span').evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  await cover.click();
  await expect(cover).toHaveAttribute('aria-pressed', 'true');
  await expect(tile.locator('iframe')).not.toHaveAttribute('inert', '');
  await inside.locator('#f').click();
  await page.keyboard.type('hi');
  await expect(inside.locator('#v')).toHaveText('typed:hi');
  // A press elsewhere ends it; the widget is not stopped.
  await page.locator('section').filter({ hasText: `@${alice.handle}` }).getByRole('heading', { name: 'Alice' }).click();
  await expect(cover).toHaveAttribute('aria-pressed', 'false');
  await expect(tile.locator('iframe')).toHaveAttribute('inert', '');
  await page.keyboard.type('xyz');
  await expect(inside.locator('#v')).toHaveText('typed:hi');
  await expect(tile.getByTestId('frame-stopped')).toHaveCount(0);
  // With the keyboard: the layer is a button before the frame; Enter, then Tab into the frame.
  await cover.focus();
  await expect(cover.locator('span')).toHaveText('Press to use');
  await page.keyboard.press('Enter');
  await expect(cover).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Tab');
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await expect(inside.locator('#v')).toHaveText('typed:hi!');
});

test('another account\'s widget that takes the keyboard by itself is stopped; with touch, a tap puts it to use', async ({ world }) => {
  const grab = await shared(world, holder('hold();'));
  await touch(grab.tile.frameLocator('iframe'));
  await expect(grab.tile.getByTestId('frame-stopped')).toBeVisible();

  const { bob, tile } = await shared(world, NOTE, { touch: true, viewport: { width: 390, height: 844 } });
  const inside = tile.frameLocator('iframe');
  await tile.getByRole('button', { name: /^Press to use: / }).tap();
  await expect(tile.getByRole('button', { name: /^Press to use: / })).toHaveAttribute('aria-pressed', 'true');
  await inside.locator('#f').tap();
  await bob.page.keyboard.type('milk');
  await expect(inside.locator('#v')).toHaveText('typed:milk');
  await expect(tile.getByTestId('frame-stopped')).toHaveCount(0);
});

test('on a phone: another account\'s widget that puts the focus into its field after the person left it loses the keyboard again and stays', async ({ world }) => {
  const { bob, alice, tile } = await shared(world, LATE_FOCUS, { touch: true, viewport: { width: 390, height: 844 } });
  const inside = tile.frameLocator('iframe');
  await tile.getByRole('button', { name: /^Press to use: / }).tap();
  await inside.locator('#b').tap();
  await bob.page.locator('section').filter({ hasText: `@${alice.handle}` }).getByRole('heading', { name: 'Alice' }).tap();
  await expect(tile.locator('iframe')).toHaveAttribute('inert', '');
  await expect(inside.locator('#v')).toHaveText('saved');
  await bob.page.waitForTimeout(300);
  expect(await bob.page.evaluate(() => document.activeElement?.tagName)).not.toBe('IFRAME');
  await expect(tile.getByTestId('frame-stopped')).toHaveCount(0);
});

test('another account\'s widget placed on the person\'s board is used after a press on its tile', async ({ world }) => {
  const alice = await person(world, 'kbd-alice-', { name: 'Alice', files: boardWith('note', 'Note', NOTE) });
  await alice.page.goto('/');
  expect((await api(alice.page, alice.origin, 'PUT', '/api/shares/note', { lists: [], instance: 'view' })).status).toBe(200);
  const ref = `@${alice.handle}/note`;
  const files = () => {
    const base = boardFiles(1);
    const board = JSON.parse(base['board.json']!) as { pinned: object[] };
    board.pinned = [{ widget: ref, x: 0, y: 0, w: 4, h: 2 }];
    return { ...base, 'board.json': JSON.stringify(board) };
  };
  const bob = await person(world, 'kbd-bob-', { files });
  await bob.page.goto('/');
  const tile = bob.page.locator(pinned(ref));
  await expect(tile.locator('iframe')).toHaveCount(1);
  await expect(tile.locator('iframe')).toHaveAttribute('inert', '');
  await putToUse(tile);
  await tile.frameLocator('iframe').locator('#f').click();
  await bob.page.keyboard.type('ok');
  await expect(tile.frameLocator('iframe').locator('#v')).toHaveText('typed:ok');
  // Typing into the chat ends it.
  const input = await chatInput(bob.page);
  await bob.page.keyboard.type('hello');
  await expect(input).toHaveValue('hello');
  await expect(tile.locator('iframe')).toHaveAttribute('inert', '');
});

test('on a page and a public link: a visitor not signed in uses another account\'s widget after "Press to use"; the owner on their own page needs no press', async ({ world }) => {
  const alice = await person(world, 'kbd-page-', { name: 'Alice', files: boardWith('note', 'Note', NOTE) });
  await alice.page.goto('/');
  expect((await api(alice.page, alice.origin, 'PUT', '/api/me/page', { enabled: true })).status).toBe(200);
  expect((await api(alice.page, alice.origin, 'PUT', '/api/shares/note', { lists: [], instance: false, page: true })).status).toBe(200);
  const link = (await api(alice.page, alice.origin, 'POST', '/api/shares/note/public-link')).body.url as string;

  const stranger = await world.anonymous();
  for (const [where, tile] of [
    [`/${alice.handle}`, stranger.locator('.tile-page[data-widget="note"]')],
    [link, stranger.locator('.tile-public')],
  ] as const) {
    await stranger.goto(where);
    const inside = tile.frameLocator('iframe');
    await expect(inside.locator('#v'), where).toHaveText('none');
    await expect(tile.locator('iframe'), where).toHaveAttribute('inert', '');
    await tile.hover();
    const cover = tile.getByRole('button', { name: /^Press to use: / });
    await expect(cover.locator('span'), where).toHaveText('Press to use');
    await cover.click();
    await inside.locator('#f').click();
    await stranger.keyboard.type('hi');
    await expect(inside.locator('#v'), where).toHaveText('typed:hi');
  }

  // The owner on her own page: her own widget, no layer.
  await alice.page.goto(`/${alice.handle}`);
  const own = alice.page.locator('.tile-page[data-widget="note"]');
  await expect(own.frameLocator('iframe').locator('#v')).toHaveText('none');
  await expect(own.locator('.frame-cover')).toHaveCount(0);
  await expect(own.locator('iframe')).not.toHaveAttribute('inert', '');
});

test('Settings opened at an entry by its address: that entry is the chosen one and has the focus, not the first entry', async ({ world }) => {
  const { page } = await person(world, 'tabs-');
  for (const [slug, name] of [
    ['your-name-in-tiles', 'Your name in tiles'],
    ['secrets', 'Keys and passwords'],
    ['messages', 'Notifications'],
  ] as const) {
    await page.goto(`/settings/${slug}`);
    const dialog = page.getByRole('dialog');
    const tab = dialog.locator('nav.settings-nav').getByRole('link', { name, exact: true });
    await expect(tab).toHaveAttribute('aria-current', 'page');
    await expect(tab).toBeFocused();
    await expect(dialog.locator('nav.settings-nav').getByRole('link', { name: 'Look', exact: true })).not.toBeFocused();
    // The keyboard goes on from there, and comes back to it.
    await page.keyboard.press('Tab');
    await expect(tab).not.toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(tab).toBeFocused();
  }
});

/** Whether an element shows a focus ring: an outline drawn around it. */
const ring = (el: Locator) => el.evaluate((node) => ((s) => s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0)(getComputedStyle(node)));

test('what the page focuses by itself shows no ring (an opened tile\'s sheet, a folder\'s name, the settings\' entry opened by its address); a button reached by Tab shows it', async ({ world }) => {
  const files = () => {
    const base = boardFiles(1);
    const board = JSON.parse(base['board.json']!) as { pinned: object[] };
    board.pinned = [
      { folder: 'plan', groupTitle: 'Plan', x: 0, y: 0, w: 4, h: 3, subTiles: [{ widget: 'echo', x: 0, y: 0, w: 4, h: 2 }, { widget: 'version', x: 4, y: 0, w: 4, h: 2 }] },
      { widget: 'weather', x: 4, y: 0, w: 4, h: 2 },
    ];
    return { ...base, 'board.json': JSON.stringify(board) };
  };
  const { page } = await person(world, 'kbd-ring-', { files });
  // A tile opened by its address: the sheet has the focus, without a ring.
  await page.goto('/widget/weather');
  const sheet = page.locator('dialog.tile-sheet');
  await expect(sheet).toBeFocused();
  expect(await ring(sheet), 'no ring around the sheet').toBe(false);
  // The keyboard's Tab: the ring on the button it reaches.
  await page.keyboard.press('Tab');
  const focused = page.locator(':focus');
  await expect(focused).toHaveJSProperty('tagName', 'BUTTON');
  expect(await ring(focused), 'the ring on a button reached by Tab').toBe(true);
  await page.keyboard.press('Escape');
  // A folder's page opened by its address: its name has the focus, without a ring.
  await page.goto('/folder/plan');
  const name = page.locator('.board-title');
  await expect(name).toBeFocused();
  expect(await ring(name), 'no ring around the folder\'s name').toBe(false);
  // The settings opened at an entry by its address: the entry has the focus without a ring, until a key.
  await page.goto('/settings/secrets');
  const entry = page.getByRole('dialog').locator('nav.settings-nav').getByRole('link', { name: 'Keys and passwords', exact: true });
  await expect(entry).toBeFocused();
  expect(await ring(entry), 'no ring on the entry the address chose').toBe(false);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(entry).toBeFocused();
  expect(await ring(entry), 'the ring once the keyboard is used').toBe(true);
});
