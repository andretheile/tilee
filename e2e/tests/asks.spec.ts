// "Ask the others", in the browser: a question from the tile's menu to the people it is shared with by
// name, answered with one press at the tile or in the bell; what each of them sees; the first yes
// entered in the tile; asking again, closing, deleting; "No more questions" and the way back; and a
// tile that wants to ask: only right after the person's own press in that tile, never by itself, on no
// page and no public link, and never past the window's own button.

import type { Locator, Page } from '@playwright/test';
import { G } from '../support/german.ts';
import { moreWays, openNotices, openSetting, tileMenuEntry } from '../support/menu.ts';
import { apiCall, boardFiles, expect, pinned, test, type World } from '../support/server.ts';

const RIDES = { rides: [{ id: 'r1', text: 'Saturday', who: '' }, { id: 'r2', text: 'Sunday', who: '' }] };

/** Shows its rides and its open questions; "Ask" asks about Saturday, and with `auto` in its data it asks by itself. */
const TILE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>body{margin:0;padding:10px}button{min-height:44px}</style></head><body>
<p id="rides"></p><p>can: <span id="can">-</span> asks: <span id="asks">-</span> result: <span id="result">-</span> auto: <span id="auto">0</span></p>
<button id="ask" type="button">Ask</button>
<script>
  var $ = function (id) { return document.getElementById(id); };
  var question = { text: 'Who can drive on Saturday?', change: { list: 'rides', id: 'r1', set: { who: '$name' } } };
  function ask() { return board.ask(question).then(function () { return 'ok'; }, function (e) { return e.code; }); }
  $('ask').onclick = function () { ask().then(function (said) { $('result').textContent = said; }); };
  board.onAsks(function (asks) {
    $('can').textContent = String(board.canAsk);
    $('asks').textContent = asks === null ? 'null' : asks.map(function (a) { return a.text + ' ' + a.counts.join('/') + ' of ' + a.asked + ' ' + a.named.length; }).join(', ') || 'none';
  });
  var tries = 0;
  // With "grab" it also takes the keyboard, as soon as the pointer is on it.
  var grab = false;
  addEventListener('mousemove', function () { if (grab) window.focus(); });
  board.onData(function (data) {
    if (!data) return;
    grab = data.grab === true;
    $('rides').textContent = data.rides.map(function (r) { return r.text + ': ' + (r.who || 'nobody'); }).join(', ');
    if (data.auto && !tries) { tries = 1; setInterval(function () { ask().then(function (said) { $('auto').textContent = said + ' ' + tries++; }); }, 300); }
  });
</script></body></html>`;

/** Mira's board: the usual one with the rides on it. */
function files(): Record<string, string> {
  const all = boardFiles(1);
  const board = JSON.parse(all['board.json']!) as { pinned: object[] };
  board.pinned.push({ widget: 'rides', x: 0, y: 4, w: 5, h: 5 });
  return {
    ...all,
    'board.json': JSON.stringify(board),
    'widgets/rides/index.html': TILE,
    'widgets/rides/widget.json': JSON.stringify({ version: 1, title: 'Rides', de: { title: 'Fahrten' }, size: { w: 5, h: 5 } }),
  };
}

const theirs = (ref: string) => ({
  ...boardFiles(1),
  'board.json': JSON.stringify({ version: 1, title: 'Board', pinned: [{ widget: ref, x: 0, y: 0, w: 5, h: 5 }, { widget: 'echo', x: 5, y: 0, w: 4, h: 2 }] }),
});

type Size = { viewport?: { width: number; height: number }; touch?: boolean };

/** Mira's rides, shared with Theo (who may change them) and Ivy (who may look). */
async function team(world: World, prefix: string, options: Size = {}) {
  const mira = await world.user(`${prefix}mira`, { name: 'Mira Example', files, ...options });
  await mira.runner.putData('rides', RIDES);
  const ref = `@${mira.handle}/rides`;
  const theo = await world.user(`${prefix}theo`, { name: 'Theo Example', files: () => theirs(ref), ...options });
  const ivy = await world.user(`${prefix}ivy`, { name: 'Ivy Example', files: () => theirs(ref), ...options });
  await mira.page.goto('/');
  const server = { url: new URL(mira.page.url()).origin } as Parameters<typeof apiCall>[1];
  expect(await apiCall(mira.page, server, 'PUT', `/api/shares/rides/people/${theo.handle}`, { access: 'edit' })).toBe(200);
  expect(await apiCall(mira.page, server, 'PUT', `/api/shares/rides/people/${ivy.handle}`, { access: 'view' })).toBe(200);
  return { mira, theo, ivy, ref, server };
}

const askWindow = (page: Page) => page.getByTestId('ask-window');
const strip = (page: Page, widget: string) => page.locator(pinned(widget)).getByTestId('tile-ask');
const line = (page: Page, widget: string) => page.locator(pinned(widget)).getByTestId('tile-ask-line');
const rides = (page: Page, widget: string) => page.locator(pinned(widget)).frameLocator('iframe');

/** Opens the window from the tile's menu. */
async function openWindow(page: Page, widget = 'rides', entry = 'Ask the others…'): Promise<Locator> {
  // A page that still arranges its tiles scrolls, and that closes a menu: then it is opened once more.
  await expect(async () => {
    await (await tileMenuEntry(page.locator(pinned(widget)), entry)).click({ timeout: 2_000 });
    await expect(askWindow(page)).toBeVisible({ timeout: 2_000 });
  }).toPass();
  return askWindow(page);
}

/** Mira asks everyone from the menu. */
async function asks(page: Page, text = 'Who can drive on Saturday?'): Promise<void> {
  const window = await openWindow(page);
  await window.getByLabel('Your question').fill(text);
  await window.getByTestId('ask-send').click();
  await expect(window).toHaveCount(0);
}

test('from the menu: the window shows what the others will see and who sees the answers; one press asks, one press answers', async ({ world }) => {
  const { mira, theo, ivy, ref } = await team(world, 'ak1');
  await theo.page.goto('/');
  await ivy.page.goto('/');
  const window = await openWindow(mira.page);
  await expect(window.getByLabel('Your question')).toBeFocused();
  const people = window.locator('.ask-people li');
  await expect(people).toHaveText([/Ivy Example$/, /Theo Example$/]);
  await expect(window.getByRole('checkbox')).toHaveCount(2);
  for (const box of await window.getByRole('checkbox').all()) await expect(box).toBeChecked();
  await expect(window.getByTestId('ask-send')).toHaveText('Ask 2 people');
  await window.getByLabel('Your question').fill('Who can drive on Saturday?');
  await expect(window.getByTestId('ask-preview')).toContainText('Mira Example asks');
  await expect(window.getByTestId('ask-preview').locator('.facts > *').last()).toHaveText('Rides');
  await expect(window.getByTestId('ask-preview')).toContainText('Who can drive on Saturday?');
  await expect(window.getByTestId('ask-who-sees')).toHaveText('You see all answers. Others only see numbers.');
  // Enter in the question asks nobody.
  await window.getByLabel('Your question').press('Enter');
  await expect(window).toBeVisible();
  await window.getByTestId('ask-send').click();
  await expect(window).toHaveCount(0);
  await expect(line(mira.page, 'rides')).toHaveText('0 of 2 answered: Who can drive on Saturday?');

  // Theo answers at the tile; what the press changes is there for both at once.
  const his = strip(theo.page, ref);
  await expect(his).toContainText('Mira Example asks');
  await expect(his).toContainText('Mira Example sees your answer.');
  await expect(his.getByRole('group', { name: 'Your answer' }).getByRole('button')).toHaveText(['Yes', 'No']);
  await his.getByRole('button', { name: 'No', exact: true }).click();
  await expect(his).toHaveCount(0);
  await expect(line(theo.page, ref)).toHaveText('You said “No”: Who can drive on Saturday?');
  await expect(line(mira.page, 'rides')).toHaveText('1 of 2 answered: Who can drive on Saturday?');

  // Ivy answers in the bell, and that settles it: it is gone at both tiles, and Mira's bell says who.
  const panel = await openNotices(ivy.page);
  const entry = panel.locator('.notice', { hasText: 'Mira Example asks: Who can drive on Saturday?' });
  await expect(entry).toContainText('On the tile “Rides”.');
  await expect(entry).not.toContainText('Theo');
  await entry.getByRole('button', { name: 'Yes', exact: true }).click();
  await expect(entry).toHaveCount(0);
  await expect(strip(ivy.page, ref)).toHaveCount(0);
  await expect(line(theo.page, ref)).toHaveCount(0);
  await expect(line(mira.page, 'rides')).toHaveCount(0);
  const told = (await openNotices(mira.page)).locator('.notice', { hasText: 'Ivy Example said yes: Who can drive on Saturday?' });
  await told.getByRole('button', { name: 'See the answers' }).click();
  const list = mira.page.getByTestId('asks-dialog');
  await expect(list.locator('.ask-names li')).toHaveText(['Ivy Example “Yes”', 'Theo Example “No”']);
});

test('the answer can be changed until it is settled; those asked see numbers and no names; asked again, closed, deleted', async ({ world }) => {
  const { mira, theo, ivy, ref } = await team(world, 'ak2');
  const window = await openWindow(mira.page);
  await window.getByLabel('Your question').fill('Pizza or soup?');
  await window.getByLabel('The answer that counts as “yes”').fill('Pizza');
  await window.getByLabel('Answer 2').fill('Soup');
  await window.getByRole('button', { name: 'Another answer' }).click();
  await window.getByLabel('Answer 3').fill('Neither');
  await window.getByLabel('When is it decided?').selectOption({ label: 'When everyone has answered' });
  await expect(window.getByLabel('When is it decided?').locator('option')).toHaveText(['As soon as one person says “Pizza”', 'As soon as 2 people say “Pizza”', 'When everyone has answered']);
  await window.getByTestId('ask-send').click();
  await expect(window).toHaveCount(0);

  await theo.page.goto('/');
  await strip(theo.page, ref).getByRole('button', { name: 'Soup' }).click();
  await line(theo.page, ref).click();
  const his = theo.page.getByTestId('asks-dialog');
  await expect(his.getByRole('button', { name: 'Soup' })).toHaveAttribute('aria-pressed', 'true');
  await expect(his.locator('.ask-names li')).toHaveText(['Pizza 0', 'Soup 1', 'Neither 0']);
  await his.getByRole('button', { name: 'Pizza' }).click();
  await expect(his.locator('.ask-names li')).toHaveText(['Pizza 1', 'Soup 0', 'Neither 0']);
  await expect(his).not.toContainText('Ivy');
  await expect(his.getByRole('button', { name: 'Delete' })).toHaveCount(0);

  await line(mira.page, 'rides').click();
  const hers = mira.page.getByTestId('asks-dialog');
  await expect(hers.locator('.ask-names li')).toHaveText(['Ivy Example hasn’t answered', 'Theo Example “Pizza”']);
  await hers.getByRole('button', { name: 'Ask again' }).click();
  await expect(hers.locator('.ask-state')).toContainText('Asked again.');
  // Once a day: from when it goes again stands in place of the button.
  await expect(hers).toContainText('You can ask again from ');
  await expect(hers.getByRole('button', { name: 'Ask again' })).toHaveCount(0);
  await hers.getByRole('button', { name: 'Close this question' }).click();
  await expect(hers.locator('.ask-state')).toHaveText('Closed: 1 said “Pizza”, 1 hasn’t answered.');
  await ivy.page.goto('/');
  await expect(ivy.page.locator(pinned(ref))).toHaveAttribute('data-state', 'ok');
  await expect(strip(ivy.page, ref)).toHaveCount(0);

  // Asked anew from the ended one: the window with it filled in.
  await hers.getByRole('button', { name: 'Ask again' }).click();
  await expect(askWindow(mira.page).getByLabel('Your question')).toHaveValue('Pizza or soup?');
  await expect(askWindow(mira.page).getByLabel('Answer 3')).toHaveValue('Neither');
  await askWindow(mira.page).getByRole('button', { name: 'Questions so far (1)' }).click();
  await hers.getByRole('button', { name: 'Delete' }).click();
  await hers.getByRole('button', { name: 'Delete it with its answers' }).click();
  await expect(hers).toContainText('There’s no question here any more.');
});

test('a tile’s own button opens the window filled in; the first yes is entered in the tile and can be undone', async ({ world }) => {
  const { mira, theo, ref } = await team(world, 'ak3');
  const tile = rides(mira.page, 'rides');
  await expect(tile.locator('#can')).toHaveText('true');
  await tile.locator('#ask').click();
  const window = askWindow(mira.page);
  await expect(window).toContainText('filled in by the tile. Nobody is asked until you press the button below.');
  await expect(tile.locator('#result')).toHaveText('ok');
  // The focus is on the window, and its button takes no press in the first moment.
  await expect(window.locator('.ask-top')).toBeFocused();
  await expect(window.getByLabel('Your question')).toHaveValue('Who can drive on Saturday?');
  await expect(window.getByTestId('ask-change')).toHaveText('The first “yes” goes into the tile: Saturday, who = their name.');
  await window.getByRole('checkbox', { name: /Ivy/ }).uncheck();
  await expect(window.getByTestId('ask-send')).toHaveText('Ask 1 person');
  await window.getByTestId('ask-send').click();
  await expect(window).toHaveCount(0);
  // The focus goes to the tile's menu, never back into its page by itself.
  await expect(mira.page.locator(`${pinned('rides')} .tile-menu-button`)).toBeFocused();
  await expect(tile.locator('#asks')).toHaveText('Who can drive on Saturday? 0/0 of 1 0');

  await theo.page.goto('/');
  await expect(strip(theo.page, ref)).toContainText('If you’re the first to say yes, your name goes into the tile.');
  await strip(theo.page, ref).getByRole('button', { name: 'Yes', exact: true }).click();
  await expect(tile.locator('#rides')).toHaveText('Saturday: Theo Example, Sunday: nobody');
  await expect(tile.locator('#asks')).toHaveText('none');
  await expect((await openNotices(mira.page)).locator('.notice', { hasText: 'said yes' })).toContainText('Theo Example said yes: Who can drive on Saturday? Entered in the tile.');
});

test('a tile cannot ask by itself, nor at a press elsewhere, nor where the person may not ask', async ({ world }) => {
  const { mira, theo, ivy, ref } = await team(world, 'ak4');
  await mira.runner.putData('rides', { ...RIDES, auto: true });
  await mira.page.goto('/');
  const tile = rides(mira.page, 'rides');
  await expect(tile.locator('#auto')).toContainText(/^no_press [3-9]/);
  // The person presses on the page and in another tile meanwhile.
  await mira.page.locator(`${pinned('rides')} .tile-title`).hover();
  await mira.page.locator(`${pinned('echo')} .tile-menu-button`).click();
  await mira.page.keyboard.press('Escape');
  const before = Number((await tile.locator('#auto').innerText()).split(' ')[1]);
  await expect.poll(async () => Number((await tile.locator('#auto').innerText()).split(' ')[1])).toBeGreaterThan(before + 3);
  await expect(tile.locator('#auto')).toContainText('no_press');
  await expect(askWindow(mira.page)).toHaveCount(0);

  // Ivy may only look: her menu has no such entry, and the tile is told that she cannot ask.
  await mira.runner.putData('rides', RIDES);
  await ivy.page.goto('/');
  await expect(rides(ivy.page, ref).locator('#can')).toHaveText('false');
  await expect(rides(ivy.page, ref).locator('#asks')).toHaveText('none');
  await expect(ivy.page.locator(pinned(ref)).locator('.tile-menu-button')).toHaveCount(1);
  await ivy.page.locator(pinned(ref)).locator('.tile-menu-button').click();
  await expect(ivy.page.locator('.tile-menu-popover [data-entry="ask"]')).toHaveCount(0);

  // Theo may change it: he can ask its owner, and learns of nobody else.
  await theo.page.goto('/');
  const window = await openWindow(theo.page, ref);
  await expect(window.locator('.ask-people li')).toHaveText([/Mira ExampleThe tile’s owner$/]);
  await expect(window).not.toContainText('Ivy');
  await window.getByLabel('Your question').fill('May I add Monday?');
  await window.getByTestId('ask-send').click();
  await expect(strip(mira.page, 'rides')).toContainText('Theo Example asks');

  // On a public link there is no question and nobody to ask.
  await (await tileMenuEntry(mira.page.locator(pinned('rides')), 'Share')).click();
  const share = mira.page.getByRole('dialog', { name: 'Share “Rides”' });
  await moreWays(share);
  await share.getByRole('button', { name: 'Create public link' }).click();
  const link = share.getByRole('textbox', { name: 'Public link' });
  await expect(link).toHaveValue(/\/p\//);
  const stranger = await world.anonymous();
  await stranger.goto(await link.inputValue());
  await expect(stranger.frameLocator('.tile-public iframe').locator('#asks')).toHaveText('null');
  await expect(stranger.getByTestId('tile-ask')).toHaveCount(0);
});

test('in the opened tile, whose opening press may still count, a line offers the window; the person’s press there opens it', async ({ world }) => {
  const { mira } = await team(world, 'ak8');
  const page = mira.page;
  await page.goto('/');
  const sheet = page.locator('dialog.tile-sheet');
  const tile = page.frameLocator('.tile-sheet iframe');
  await page.locator(`${pinned('rides')} .tile-title`).click();
  await tile.getByRole('button', { name: 'Ask' }).click();
  const offer = sheet.getByTestId('tile-ask-offer');
  await expect(offer).toHaveText('This tile has a question for the others');
  await expect(tile.locator('#result')).toHaveText('ok');
  await expect(askWindow(page)).toHaveCount(0);
  await offer.click();
  await expect(askWindow(page).getByLabel('Your question')).toHaveValue('Who can drive on Saturday?');
  await expect(offer).toHaveCount(0);
  await askWindow(page).getByTestId('ask-send').click();
  await expect(askWindow(page)).toHaveCount(0);
  await expect(sheet.locator('.tile-menu-button')).toBeFocused();
  await expect(sheet.getByTestId('tile-ask-line')).toHaveText('0 of 2 answered: Who can drive on Saturday?');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);

  // A tile that takes the keyboard as the pointer comes onto it, and asks on and on, gets no more than
  // that line for a press beside it, also once that press has run out. Whatever the test looks for
  // through Playwright counts as a press there, so from then on it only moves the mouse and looks past it.
  await mira.runner.putData('rides', { ...RIDES, auto: true, grab: true });
  await page.goto('/');
  const pinnedTile = page.locator(pinned('rides'));
  await expect(rides(page, 'rides').locator('#auto')).toContainText(/^no_press/);
  await pinnedTile.locator('iframe').scrollIntoViewIfNeeded();
  const box = (await pinnedTile.locator('iframe').boundingBox())!;
  const ask = (await rides(page, 'rides').locator('#ask').boundingBox())!;
  const devtools = await page.context().newCDPSession(page);
  const count = async (id: string) => (await devtools.send('Runtime.evaluate', { expression: `document.querySelectorAll('[data-testid="${id}"]').length`, userGesture: false })).result.value as number;
  await page.mouse.click(5, 5);
  await page.mouse.move(box.x + 60, box.y + 20);
  await page.mouse.move(box.x + 65, box.y + 25);
  await expect.poll(() => count('tile-ask-offer')).toBe(1);
  for (let i = 0; i < 16; i++) {
    await page.waitForTimeout(500);
    expect(await count('ask-window')).toBe(0);
  }
  expect(await count('tile-ask-offer')).toBe(1);
  // It was still asking: with a press in it now, the window opens. The mouse alone presses the button:
  // Playwright's click looks into the tile first, which opens the window over it. The line has moved the
  // tile's page down, and the button with it.
  const top = (await devtools.send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(`${pinned('rides')} iframe`)}).getBoundingClientRect().top`, userGesture: false })).result.value as number;
  await page.mouse.click(ask.x + ask.width / 2, top + (ask.y - box.y) + ask.height / 2);
  await expect(askWindow(page)).toBeVisible();
});

test('“No more questions” takes what waits away; the asker learns only that they cannot be asked; the settings give it back', async ({ world }) => {
  const { mira, theo, ref } = await team(world, 'ak5');
  await asks(mira.page);
  await theo.page.goto('/');
  await strip(theo.page, ref).getByRole('button', { name: 'No more questions…' }).click();
  const stop = theo.page.getByTestId('stop-asks');
  await expect(stop.getByRole('button', { name: 'None from the tile “Rides”' })).toBeVisible();
  await stop.getByRole('button', { name: 'None from Mira Example' }).click();
  await expect(stop).toHaveCount(0);
  await expect(strip(theo.page, ref)).toHaveCount(0);
  await line(mira.page, 'rides').click();
  await expect(mira.page.getByTestId('asks-dialog').locator('.ask-names li')).toHaveText(['Ivy Example hasn’t answered', '1 can’t be asked']);
  await mira.page.keyboard.press('Escape');
  const window = await openWindow(mira.page);
  await expect(window.getByRole('checkbox', { name: /Theo Example Can’t be asked/ })).toBeDisabled();
  await window.getByRole('button', { name: 'Cancel' }).click();

  await openSetting(theo.page, 'Your name in tiles');
  const stops = theo.page.getByTestId('ask-stops');
  await expect(stops.locator('.secret-name')).toHaveText(['Mira Example']);
  await stops.getByRole('button', { name: 'Allow again: Mira Example' }).click();
  await expect(stops).toHaveCount(0);
  await expect((await openWindow(mira.page)).getByRole('checkbox', { name: /Theo Example/ })).toBeEnabled();
});

test('on a wall no question waits and no tile asks: whoever stands in front of it is not the account', async ({ world }) => {
  const { mira, theo, ref } = await team(world, 'akw');
  await asks(mira.page);
  await theo.page.goto('/?wall=1');
  // The tile itself still learns that a question is open there, but nobody can ask or answer.
  await expect(rides(theo.page, ref).locator('#asks')).toHaveText('Who can drive on Saturday? 0/0 of 2 0');
  await expect(rides(theo.page, ref).locator('#can')).toHaveText('false');
  await expect(strip(theo.page, ref)).toHaveCount(0);
  await theo.page.goto('/?wall=0');
  await expect(strip(theo.page, ref)).toBeVisible();
});

test('with the keyboard alone: from the menu through the window, and the answer at the tile', async ({ world }) => {
  const { mira, theo, ref } = await team(world, 'ak6');
  const page = mira.page;
  const menu = page.locator(`${pinned('rides')} .tile-menu-button`);
  const entry = page.locator('.tile-menu-popover [data-entry="ask"]');
  // A page that still scrolls to the tile closes its menu.
  await expect(async () => {
    await menu.focus();
    await page.keyboard.press('Enter');
    await expect(entry).toBeVisible({ timeout: 500 });
  }).toPass();
  await entry.focus();
  await page.keyboard.press('Enter');
  await expect(askWindow(page).getByLabel('Your question')).toBeFocused();
  await page.keyboard.type('Who brings the cake?');
  // Through the answers and the people to the button, each stop in the order it is read.
  const stops: string[] = [];
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Tab');
    const name = await page.evaluate(() => {
      const at = document.activeElement as HTMLElement;
      return at.getAttribute('aria-label') ?? at.closest('label')?.textContent ?? at.textContent ?? '';
    });
    stops.push(name.trim());
    if (/^Ask 2 people$/.test(name.trim())) break;
  }
  expect(stops.map((stop) => stop.replace(/^\w{1,2}(?=(Ivy|Theo) )/, '').slice(0, 14))).toEqual([
    'The answer tha',
    'Answer 2',
    'Another answer',
    'Ivy Example',
    'Theo Example',
    'When is it dec',
    ...stops.slice(6, -2).map((stop) => stop.slice(0, 14)),
    'Cancel',
    'Ask 2 people',
  ]);
  await page.keyboard.press('Enter');
  await expect(askWindow(page)).toHaveCount(0);
  await expect(menu).toBeFocused();

  await theo.page.goto('/');
  const his = strip(theo.page, ref);
  await his.getByRole('button', { name: 'Yes', exact: true }).focus();
  await theo.page.keyboard.press('Space');
  await expect(his).toHaveCount(0);
  // For a screen reader the question is a named part of the page, and the answers a named group.
  await asks(mira.page, 'And who fetches it?');
  await expect(theo.page.getByRole('region', { name: 'A question for you' })).toContainText('And who fetches it?');
});

for (const width of [360, 390, 1440] as const) {
  for (const lang of ['en', 'de'] as const) {
    test(`[${lang}] at ${width} px everything fits, and with a finger every target is 44 px high`, async ({ world }) => {
      const phone = width < 700;
      const { mira, theo, ref, server } = await team(world, `ak7${lang}${width}`, phone ? { viewport: { width, height: 800 }, touch: true } : { viewport: { width, height: 900 } });
      const say = (text: string, values: Record<string, string> = {}) => (lang === 'de' ? G(text, values) : Object.entries(values).reduce((s, [k, v]) => s.replace(`{${k}}`, v), text));
      if (lang === 'de') for (const page of [mira.page, theo.page]) expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
      await mira.page.goto('/');
      const fits = async (page: Page, part: Locator) => {
        const box = (await part.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        // Nothing runs out sideways, and with a finger nothing is lower than 44 px (from inside a small button's own area).
        const wrong = await part.evaluate((root, touch) => {
          const out: string[] = [];
          if (root.scrollWidth > root.clientWidth + 1) out.push(`wider than itself: ${root.scrollWidth} > ${root.clientWidth}`);
          for (const el of root.querySelectorAll<HTMLElement>('button, input:not([type="checkbox"]), select, textarea, label.share-option')) {
            const { height, left, right } = el.getBoundingClientRect();
            if (height === 0) continue;
            const reach = el.matches('.button-small') ? 6 : el.matches('.hint-mark') ? 22 : 0;
            if (touch && height + reach < 43.5) out.push(`${height} px high: ${el.textContent || el.getAttribute('aria-label')}`);
            if (left < -1 || right > innerWidth + 1) out.push(`outside: ${el.textContent}`);
          }
          // No control takes the press meant for its neighbour.
          const boxes = [...root.querySelectorAll<HTMLElement>('button, input:not([type="checkbox"]), select, textarea, label.share-option')].map((el) => ({ el, box: el.getBoundingClientRect() })).filter(({ box }) => box.height > 0);
          boxes.forEach((a, i) => {
            for (const b of boxes.slice(i + 1)) {
              const over = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
              const beside = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
              const foot = (el: HTMLElement) => el.closest('.dialog-foot') !== null;
              if (over > 1 && beside > 1 && foot(a.el) === foot(b.el)) out.push(`${over} px of "${a.el.textContent || a.el.getAttribute('aria-label')}" under "${b.el.textContent || b.el.getAttribute('aria-label')}"`);
            }
          });
          return out;
        }, phone);
        expect(wrong).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      };
      const window = await openWindow(mira.page, 'rides', say('Ask the others…'));
      await window.getByLabel(say('Your question')).fill('Wer kann am Donnerstagnachmittag beim Wintergartenaufbau in der Kindertagesstätte mithelfen?');
      await fits(mira.page, window);
      await window.getByTestId('ask-send').click();
      await expect(window).toHaveCount(0);
      await theo.page.goto('/');
      await expect(strip(theo.page, ref)).toBeVisible();
      await fits(theo.page, strip(theo.page, ref));
      const panel = await openNotices(theo.page);
      await fits(theo.page, panel.locator('.notice', { hasText: 'Wintergartenaufbau' }));
      await theo.page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      await strip(theo.page, ref).getByRole('button', { name: say('No'), exact: true }).click();
      await expect(line(theo.page, ref)).toBeVisible();
      await line(mira.page, 'rides').click();
      await fits(mira.page, mira.page.getByTestId('asks-dialog'));
    });
  }
}
