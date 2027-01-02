// The films: short stories played on a real hub and filmed (film.ts). After `pnpm build` and `pnpm native`:
//
//   pnpm films                      all of them
//   pnpm films -g build             this one
//   pnpm films -g minute --no-deps  the one of a minute, of parts of the others as they lie in out/
//   DRAFT=1 pnpm films              only a sheet of pictures of each, to look at
//
// They land in e2e/films/out/. By hand, the README's GIFs are copied to docs/media/, and the .small files of those in the
// documentation pages (/help/tiles) and at /about (minute) to shell/src/clips/. It needs ffmpeg and qrencode. The people and their boards are made
// up, stand-ins play the AI, the computer at home and Telegram, and nothing is installed.

import fs from 'node:fs';
import path from 'node:path';
import type { Browser, Locator, Page } from '@playwright/test';
import { starters } from '../../gallery/starters.mjs';
import { DEFAULT_THEME, themeBase } from '../../shell/src/shared/theme.ts';
import { STAND_IN_TOKEN, TelegramStandIn } from '../api/support/telegram-stand-in.ts';
import { TEMPLATE_WORKSPACE } from '../support/hub.ts';
import { day, notedPage } from '../support/known-pages.ts';
import { openSetting } from '../support/menu.ts';
import { expect, frame, pinned, test } from '../support/server.ts';
import { ask, card, closing, message, MISSING, network, opening, pieces, unplugs } from './cards.ts';
import { Film, joined, type Screen } from './film.ts';
import { answers, atHome, board, CLAUDE, DESK, doing, gate, onServer, open, person, rest, SERVER_AI, tile, type Run } from './people.ts';
import { TelegramChat } from './telegram-chat.ts';
import { asks, link, tileeServer } from './tilee-server.ts';

/**
 * Films a story to its end, or as far as it came. With DRAFT=1 it only draws the sheet of its stands,
 * which takes a third of the time.
 */
async function filmed(browser: Browser, name: string, screens: Screen[], story: (film: Film) => Promise<void>): Promise<void> {
  const film = new Film(browser, name, screens);
  let ended = false;
  try {
    await story(film);
    ended = true;
  } finally {
    await film.strip();
    if (ended && !process.env.DRAFT) await film.write();
    for (const { page } of screens) await page.context().close();
  }
}

const DESK_ALONE = { x: 140, y: 40, w: 1640 };
/** A screen on the desk and a phone beside it. */
const BESIDE = { width: 860, height: 600 };
const PHONE = { width: 340, height: 640, phone: true };
const both = (desk: Page, phone: Page): Screen[] => [{ page: desk, x: 50, y: 48, w: 1280 }, { page: phone, x: 1396, y: 48, w: 460, phone: true }];

/** Kim runs every day since `days` days, yesterday the last time, and did so less often before. */
function runs(days: number): { runs: Record<string, number> } {
  const all: Record<string, number> = {};
  for (let back = 1; back < 90; back++) if (back <= days || back % 3 === 1) all[day(back)] = [5.2, 4.1, 9.6, 3.6, 6.3, 5, 11.8, 2.4, 7.1, 4.4, 3.2][back % 11]!;
  return { runs: all };
}
const RUNNING = { html: tile('running.html'), title: 'Running', data: runs(41) };

/** The week of the front page (shell/src/entry/signing-in/FamilyWeek.tsx), as a tile. */
const WEEK = {
  child: 'Emil',
  days: [
    { id: 'd1', day: 'Monday', shift: 'Early', calendar: '10:00', brings: 'Alex', collects: 'Kim' },
    { id: 'd2', day: 'Tuesday', shift: 'Early', calendar: '', brings: 'Alex', collects: 'Kim' },
    { id: 'd3', day: 'Wednesday', shift: 'Late', calendar: '', brings: 'Kim', collects: 'Alex' },
    { id: 'd4', day: 'Thursday', shift: 'Late', calendar: '16:00', brings: 'Kim', collects: '', at: '16:00', why: 'Kim works late, and Alex has a call.' },
    { id: 'd5', day: 'Friday', shift: 'Off', calendar: '8:00', brings: 'Kim', collects: 'Alex' },
  ],
};
const SHOPPING = { items: [
  { id: 'i1', text: 'Apples', qty: '6', aisle: 'produce', done: false },
  { id: 'i2', text: 'Spinach', aisle: 'produce', done: false },
  { id: 'i3', text: 'Wholemeal loaf', aisle: 'bakery', done: false },
  { id: 'i4', text: 'Yoghurt', qty: '2', aisle: 'dairy', done: false },
], recent: [] };
const born = (years: number, ahead: number) => `${new Date().getFullYear() - years}${day(-ahead).slice(4)}`;
const GRANDMA = board('Grandma', { birthdays: { starter: 'birthdays', at: [0, 0, 4, 3], data: { people: [
  { id: 'b1', name: 'Emil', date: born(6, 3), note: 'A torch' },
  { id: 'b2', name: 'Kim', date: born(34, 21) },
  { id: 'b3', name: 'Mrs Okafor', date: born(71, 40), note: 'Next door, flowers' },
] } } });

/** Opens the Share window of a tile, does this in it, and closes it. */
async function shares(film: Film, page: Page, widget: string, does: (dialog: Locator) => Promise<void>): Promise<void> {
  await film.press(page.locator(pinned(widget)).locator('.tile-menu-button').first(), { hold: 300 });
  await film.press(page.locator('.tile-menu-popover').getByRole('menuitem', { name: 'Share', exact: true }), { hold: 400 });
  const dialog = page.locator('dialog.share-dialog[open]');
  await does(dialog);
  await film.press(dialog.getByRole('button', { name: 'Close', exact: true }), { hold: 300 });
}

test('home', async ({ browser }, testInfo) => {
  const REQUEST = 'Make a tile for my runs: how many days in a row, and the kilometres of each week.';
  const CHAT = { question: 'How do I get candle wax out of a tablecloth?', answer: 'Let it harden and scrape it off. Then lay paper on both sides and iron it: the paper takes the rest.' };
  await atHome(browser, testInfo, async ({ world, server, model }) => {
    model.answers = () => CHAT.answer;
    model.title = 'Candle wax';
    const before = { todo: { starter: 'todo' }, shopping: { starter: 'shopping' } };
    const made = board('Our home', { todo: { ...before.todo, at: [0, 0, 6, 4] }, shopping: { ...before.shopping, at: [6, 0, 6, 4] } });
    const after = board('Our home', { running: { ...RUNNING, at: [0, 0, 12, 3] }, todo: { ...before.todo, at: [0, 3, 6, 4] }, shopping: { ...before.shopping, at: [6, 3, 6, 4] } });
    const built = gate();
    const kim = await person(world, server, browser, 'Kim', made, {
      home: true,
      size: BESIDE,
      onRun: async (run: Run, r) => {
        await doing(r, run, 'Writing widgets/running/index.html');
        await built.wait;
        const { sha } = await r.commit('Running', after.files);
        await r.putData('running', RUNNING.data);
        await answers(r, run, 'Your **Running** tile is on the board. Enter a run there, and it counts the rest.', { commit: sha, widgets: ['running'] });
      },
    });
    const alex = await person(world, server, browser, 'Alex', board('Alex', { birthdays: { starter: 'birthdays', at: [0, 0, 4, 3] } }), { home: true, size: PHONE });
    await open(kim.page);
    await alex.page.goto('/chat');
    const net = await card(browser, DESK, network());
    const host = '192.168.1.20';
    const { page: setup, says } = await tileeServer(browser, DESK, [
      [{ type: 'stage', of: 'what' }, { ...asks('What do you want to set up?', [
        'Chat and boards: everybody also gets a board with tiles and an assistant that builds them. Tilee plans about 1.5 GB of memory for each person who uses it at the same time.',
        'Just the chat: everybody writes with an AI, in conversations that only they see. It needs little memory.',
      ]), back: false }],
      [{ type: 'stage', of: 'way' }, asks('How do people get to your Tilee?', [
        'From everywhere, through Tailscale\'s tunnel (recommended). You need a free account there, the others need nothing. What goes through is encrypted, and Tailscale can\'t read it.',
        'From everywhere, through your own router. No other company is in between. You open three ports there and need a name for your connection, such as one from MyFRITZ! or DynDNS.',
        'Only in your home network, to try it out. It isn\'t encrypted, so browsers refuse some things: signing in to your own AI on the page, the microphone and notifications.',
        'Only on this computer, to try it out. You need no account and no router, and everything works. Nobody can open it from another device.',
      ])],
      // Nobody has to see how a name is typed.
      [{ type: 'stage', of: 'person' }, { type: 'question', kind: 'text', text: 'Your username here, in small letters, such as ann', default: 'kim' }, { type: 'answer', to: 7, text: 'kim' },
        { type: 'stage', of: 'ai' }, asks('Which AI should people use here?', [
        'This computer\'s own (recommended): the open model Muse-Glimmer-1.5-30B-3bit on AMD Radeon RX 9070 XT, 12.3 GB to download. Nobody needs a subscription or a key. No AI company sees what people write.',
        'Everybody uses their own: each person connects it on the page, such as Claude or ChatGPT.',
        'This computer\'s own, with another model: smaller models answer faster but know less.',
      ])],
      [{ type: 'stage', of: 'start' }, { type: 'step', text: 'Downloading Tilee and checking its signature' }],
    ]);
    await filmed(browser, 'home', [{ page: setup, ...DESK_ALONE }], async (film) => {
      film.say('Set up Tilee on a PC at home, with no terminal.');
      film.part('begins');
      await film.show(1800);
      film.part();
      await film.press(setup.getByRole('button', { name: 'Go on' }), { hold: 700 });
      await film.press(setup.getByRole('button', { name: /^Chat and boards/ }), { hold: 700 });
      await film.press(setup.getByRole('button', { name: /^Only in your home network/ }), { hold: 300 });
      film.say('Its graphics card can run an open AI model for everybody.');
      film.part('model');
      await film.show(3000);
      await film.press(setup.getByRole('button', { name: /^This computer.s own \(rec/ }), { hold: 600 });
      film.hidePointer();
      film.say('Half an hour later, Tilee runs.');
      says({ type: 'done' }, { type: 'step', text: 'Starting Tilee' });
      await film.show(900);
      says({ type: 'done' }, { type: 'stage', of: 'account' }, { type: 'say', text: 'Tilee runs. This link makes your account: open it and choose a password. The picture is the same link, for the camera of a phone.' }, link(`http://${host}:4400/join#made-up`));
      await film.show(2200);
      film.part();

      film.part('unplugged');
      film.say('Now unplug the internet.');
      film.scene([{ page: net, ...DESK_ALONE }]);
      await film.show(1700);
      await unplugs(net);
      await film.show(1300);
      film.say('Tilee and its AI keep running in your home network.');
      await film.show(2400);
      film.part();

      film.say('Everybody at home can still ask the AI.');
      film.scene(both(kim.page, alex.page));
      await film.show(1100);
      const chat = alex.page.getByRole('textbox', { name: 'Message' });
      await film.press(chat, { hold: 80 });
      await film.type(alex.page, CHAT.question, { letters: 3, ms: 80 });
      await film.press(alex.page.getByRole('button', { name: 'Send', exact: true }), { hold: 300 });
      await expect(alex.page.locator('.talk-line[data-role="answer"]')).toContainText('scrape it off');
      await film.show(1800);

      film.say('It still builds tiles too, which takes some minutes.');
      film.part('builds');
      await film.press(kim.page.locator('.chat-button').first(), { hold: 160 });
      await film.press(kim.page.getByRole('tab', { name: 'Builder' }), { hold: 120 });
      await film.press(kim.page.getByRole('textbox', { name: 'Message to the builder' }), { hold: 80 });
      await film.type(kim.page, REQUEST, { letters: 4, ms: 80 });
      await film.press(kim.page.getByRole('button', { name: /^Send/ }), { hold: 1500 });
      built.open();
      await expect(kim.page.locator('.chat-msg[data-role="agent"]').last()).toContainText('on the board');
      await expect(frame(kim.page, 'running').locator('#streak')).toHaveText('41');
      await rest(kim.page);
      await film.show(900);
      await film.press(kim.page.locator('.chat-panel').getByRole('button', { name: 'Close the chat' }), { hold: 2400 });
      film.part();
    });
    await net.context().close();
  });
});

test('build', async ({ browser }, testInfo) => {
  const REQUEST = 'Add a stock section to my sourdough planner and compare it with the bake plan, so I see what to buy before I start.';
  const plain = tile('sourdough.html');
  const stock = (compare: boolean) =>
    plain
      .replace('<!--STOCK-->', `<section>\n  <div><p class="t-lead">Stock</p><p class="t-muted" id="short">${compare ? '' : 'What is in the cupboard'}</p></div>\n  <ul id="stock" aria-label="Stock"></ul>\n</section>`)
      .replace(
        'function stock() {}',
        compare
          ? `function stock({ stock }) {
    const short = stock.filter((one) => one.have < one.need);
    $('short').textContent = short.length ? 'Buy ' + short.length + ' thing before you start' : 'Enough for this bake';
    $('stock').replaceChildren(...stock.map((one) => {
      const name = grow(one.name, one.have + ' g there, ' + one.need + ' g needed');
      const meter = el('div', 't-meter');
      meter.append(Object.assign(document.createElement('i'), { style: 'width:' + Math.min(100, (one.have / one.need) * 100) + '%' }));
      name.append(meter);
      return row(name, one.have < one.need ? el('span', 't-chip t-urgent', 'Buy ' + (one.need - one.have) + ' g') : el('span', 't-chip', 'Enough'));
    }));
  }`
          : `function stock({ stock }) { $('stock').replaceChildren(...stock.map((one) => row(grow(one.name), el('span', 't-muted', one.have + ' g')))); }`,
      );
  const made = board('Kitchen', {
    sourdough: {
      html: plain,
      title: 'Sourdough planner',
      at: [0, 0, 7, 4],
      data: {
        loaf: 'Country loaf',
        when: 'Ready on Saturday at 10:00',
        steps: [
          { time: 'Fri 09:00', text: 'Feed the starter', note: '50 g flour, 50 g water' },
          { time: 'Fri 17:00', text: 'Mix the dough', note: 'Add the salt after an hour' },
          { time: 'Fri 21:00', text: 'Shape it', note: 'Overnight in the fridge' },
          { time: 'Sat 09:00', text: 'Bake', note: '45 minutes in the pot' },
        ],
        stock: [
          { name: 'Bread flour', have: 1500, need: 420 },
          { name: 'Whole wheat flour', have: 50, need: 80 },
          { name: 'Salt', have: 450, need: 10 },
        ],
      },
    },
    shopping: { starter: 'shopping', at: [7, 0, 5, 4] },
  });
  const steps = [gate(), gate(), gate()];
  await atHome(browser, testInfo, async ({ world, server }) => {
    const { page: desk, runner } = await person(world, server, browser, 'Alex', made, {
      home: true,
      onRun: async (run: Run, r) => {
        const files = (html: string) => ({ ...made.files, 'widgets/sourdough/index.html': html });
        await doing(r, run, 'Reading widgets/sourdough/index.html');
        await steps[0]!.wait;
        await doing(r, run, 'Editing widgets/sourdough/index.html');
        await r.edit(files(stock(false)));
        await steps[1]!.wait;
        await doing(r, run, 'Comparing the stock with the bake plan');
        await r.edit(files(stock(true)));
        await steps[2]!.wait;
        const { sha } = await r.commit('Sourdough planner: stock, compared with the bake plan', files(stock(true)));
        await answers(r, run, 'Your planner has a **Stock** section now. For Saturday you still need **30 g of whole wheat flour**.', { commit: sha, widgets: ['sourdough'] });
      },
    });
    await open(desk);
    const planner = frame(desk, 'sourdough');
    await filmed(browser, 'build', [{ page: desk, ...DESK_ALONE }], async (film) => {
      film.say('Something is missing on your board? Say it.');
      await film.show(1300);
      await film.press(desk.locator('.chat-button').first(), { hold: 200 });
      await film.press(desk.getByRole('tab', { name: 'Builder' }), { hold: 160 });
      await film.press(desk.getByRole('textbox', { name: 'Message to the builder' }), { hold: 80 });
      await film.type(desk, REQUEST, { letters: 4, ms: 80 });
      await film.show(500);
      await film.press(desk.getByRole('button', { name: /^Send/ }), { hold: 700 });
      film.say('The AI on your PC changes the tile while you watch.');
      await film.show(900);
      steps[0]!.open();
      await expect(planner.locator('#stock li')).toHaveCount(3);
      await film.show(1500);
      steps[1]!.open();
      await expect(planner.locator('#stock .t-chip')).toHaveCount(3);
      await film.show(1700);
      steps[2]!.open();
      await expect(desk.locator('.chat-msg[data-role="agent"]').last()).toContainText('30 g of whole wheat flour');
      film.say('Now it tells you what to buy before you start.');
      await film.point(planner.locator('.t-urgent'));
      await film.show(3200);

      film.part('instead');
      film.say('Whoever has Claude or ChatGPT can use that instead.');
      await runner.reportAgents({ server: SERVER_AI, claude: CLAUDE });
      await openSetting(desk, 'Your AI');
      film.hidePointer();
      await rest(desk);
      await film.show(3000);
      film.part();
    });
  });
});

test('together', async ({ world, server, browser }) => {
  const home = board('Our home', {
    daycare: { html: tile('daycare.html'), title: 'Daycare', at: [0, 0, 7, 4], data: WEEK },
    shopping: { starter: 'shopping', at: [7, 0, 5, 4], data: SHOPPING },
    habits: { starter: 'habits', at: [0, 4, 6, 3] },
    notebook: { starter: 'notebook', at: [6, 4, 6, 3] },
  });
  const kim = await person(world, server, browser, 'Kim', home, { size: BESIDE });
  const grandma = await person(world, server, browser, 'Grandma', GRANDMA, { size: PHONE });
  const { id } = await kim.call('POST', '/api/lists', { name: 'Family' });
  await kim.call('PUT', `/api/lists/${id}/members/grandma`);
  await open(kim.page);
  await grandma.page.goto('/shared');
  await rest(grandma.page);
  const shared = (name: string) => grandma.page.locator('article.tile').filter({ hasText: name });
  await filmed(browser, 'together', both(kim.page, grandma.page), async (film) => {
    film.say('Grandma needs two of your tiles, so you share just those.');
    await film.show(1500);
    await shares(film, kim.page, 'daycare', async (dialog) => {
      await film.type(kim.page, '@grandma', { letters: 1, ms: 80 });
      film.say('The daycare plan is for her to look at.');
      await film.press(dialog.getByRole('button', { name: 'Share', exact: true }), { hold: 900 });
    });
    await shared('Daycare').waitFor();
    await rest(grandma.page);
    await film.show(1700);
    film.say('On the shopping list, the whole family can add things.');
    await shares(film, kim.page, 'shopping', async (dialog) => {
      await film.press(dialog.getByRole('checkbox', { name: /^Family/ }), { hold: 500 });
      await dialog.getByLabel('What Family may do').selectOption('edit');
      await film.show(1100);
    });
    await shared('Shopping list').waitFor();
    await rest(grandma.page);
    await film.scroll(shared('Shopping list'), { top: 58 });
    // The first press only wakes a tile that is somebody else's.
    await grandma.page.getByText('Press to use').last().click();
    film.part('adds');
    await film.press(shared('Shopping list').locator('.tile-title').first(), { hold: 700 });
    const opened = grandma.page.locator('dialog[open]');
    await opened.getByText('Press to use').click();
    const list = opened.frameLocator('iframe');
    await film.press(list.locator('#input'), { hold: 80 });
    await film.type(grandma.page, 'Plums for the cake', { letters: 2, ms: 80 });
    await grandma.page.keyboard.press('Enter');
    await expect(frame(kim.page, 'shopping').getByRole('checkbox', { name: 'Plums for the cake' })).toBeVisible();
    await film.show(2200);
    film.say('Grandma sees only the tiles you share with her.');
    await film.show(2200);
    film.part();
  });
});

test('page', async ({ browser }, testInfo) => {
  const album = { title: 'This winter', count: 3, readAt: new Date().toISOString(), problem: null };
  const pictures = ['lake', 'trail', 'hills'];
  const home = board('Our home', {
    running: { ...RUNNING, at: [0, 0, 7, 3] },
    photos: {
      starter: 'photos',
      // As it is once the album is connected.
      manifest: JSON.stringify({ version: 1, title: 'Photos', size: { w: 5, h: 3 }, dataVersion: 1 }),
      at: [7, 0, 5, 3],
      data: { album, photos: pictures.map((key, n) => ({ key, day: day(9 + 4 * n), caption: '' })), refreshedAt: album.readAt },
    },
    daycare: { html: tile('daycare.html'), title: 'Daycare', at: [0, 3, 7, 4], data: WEEK },
    shopping: { starter: 'shopping', at: [7, 3, 5, 4], data: SHOPPING },
  });
  await onServer(browser, testInfo, {}, async ({ world, server }) => {
    const kim = await person(world, server, browser, 'Kim', home, { size: BESIDE });
    const grandma = await person(world, server, browser, 'Grandma', GRANDMA, { size: PHONE });
    for (const key of pictures) expect((await kim.runner.giveFile(fs.readFileSync(new URL(`./photos/${key}.jpg`, import.meta.url)), `${key}.jpg`, { widget: 'photos', key })).status).toBe(201);
    await kim.call('PUT', '/api/me/page', { enabled: true, about: 'I run every day and take pictures.' });
    const { id } = await kim.call('POST', '/api/lists', { name: 'Family' });
    await kim.call('PUT', `/api/lists/${id}/members/grandma`);
    // The address that a server at home would have.
    await kim.page.route('**/api/me/page', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replaceAll(server.url, 'https://tilee.tail1234.ts.net') });
    });
    const context = await browser.newContext({ baseURL: server.url, viewport: { width: PHONE.width, height: PHONE.height }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: 'light', reducedMotion: 'reduce' });
    const stranger = await context.newPage();
    await open(kim.page);
    await stranger.goto('/kim');
    await rest(stranger);
    await filmed(browser, 'page', both(kim.page, stranger), async (film) => {
      film.say('You have a page of your own that everyone can open.');
      await film.show(1700);
      film.say('Put tiles on it, such as your runs and a photo album.');
      await shares(film, kim.page, 'running', async (dialog) => {
        await film.press(dialog.locator('details.share-fold > summary'), { hold: 200 });
        await film.press(dialog.getByRole('checkbox', { name: /^On my page/ }), { hold: 900 });
      });
      // The second one goes the same way, and nobody has to see that again.
      await kim.call('PUT', '/api/shares/photos', { lists: [], instance: false, page: true });
      await expect(stranger.locator('.tile-page')).toHaveCount(2);
      await rest(stranger);
      await film.show(2200);
      film.say('Whoever opens your page sees today’s run at once.');
      film.part('live');
      const running = frame(kim.page, 'running');
      await film.press(running.locator('#km'), { hold: 80 });
      await film.type(kim.page, '8.4', { letters: 1, ms: 160 });
      await film.press(running.getByRole('button', { name: 'Add run' }), { hold: 300 });
      await expect(stranger.frameLocator('.tile-page[data-widget="running"] iframe').locator('#streak')).toHaveText('42');
      await film.show(2400);

      for (const widget of ['daycare', 'shopping']) await kim.call('PUT', `/api/shares/${widget}`, { lists: [{ id, access: 'view' }], instance: false, page: false });
      await grandma.page.goto('/kim');
      await expect(grandma.page.locator('.tile-page')).toHaveCount(4);
      await rest(grandma.page);
      film.part();
      film.say('Your family sees more of it than everyone else.');
      film.part('family');
      film.scene([{ page: stranger, x: 400, y: 48, w: 460, phone: true }, { page: grandma.page, x: 1060, y: 48, w: 460, phone: true }]);
      await film.show(1000);
      await film.scroll(grandma.page.locator('.tile-page[data-widget="daycare"]'), { top: 20 });
      await film.show(2600);
    });
    for (const { page } of [kim, grandma]) await page.context().close();
  });
});

test('telegram', async ({ browser }, testInfo) => {
  const [KIM, GRAN] = [424_242_001, 424_242_002];
  const telegram = await TelegramStandIn.start();
  const token = testInfo.outputPath('token');
  fs.mkdirSync(path.dirname(token), { recursive: true });
  fs.writeFileSync(token, STAND_IN_TOKEN, { mode: 0o600 });
  const todo = { items: [
    { id: 't1', text: 'Rain trousers for Emil', done: false },
    { id: 't2', text: 'Bake for Friday', done: false },
  ] };
  const yoghurt = SHOPPING.items.filter(({ text }) => text === 'Yoghurt');
  const home = board('Our home', {
    daycare: { html: tile('daycare.html'), title: 'Daycare', at: [0, 0, 7, 4], data: WEEK },
    shopping: { starter: 'shopping', at: [7, 0, 5, 2], data: { ...SHOPPING, items: yoghurt } },
    todo: { starter: 'todo', at: [7, 2, 5, 2], data: todo },
  });
  const noted = gate();
  try {
    await onServer(browser, testInfo, { TELEGRAM_TOKEN_FILE: token, TELEGRAM_API_URL: telegram.url }, async ({ world, server }) => {
      const kim = await person(world, server, browser, 'Kim', home, {
        size: BESIDE,
        onRun: async (run: Run, r) => {
          await noted.wait;
          await r.putData('shopping', { ...SHOPPING, items: [...yoghurt, { id: 'i8', text: 'Milk', aisle: 'dairy', done: false }, { id: 'i9', text: 'Eggs', aisle: 'dairy', done: false }] });
          await r.putData('todo', { items: [...todo.items, { id: 't3', text: '3 € for the zoo', done: false }] });
          await answers(r, run, 'Milk and eggs are on the shopping list. The 3 € for the zoo are in your to-dos.');
        },
      });
      const grandma = await person(world, server, browser, 'Grandma', GRANDMA, { size: PHONE });
      await kim.call('PUT', '/api/shares/daycare/people/grandma', { access: 'view' });
      for (const [{ call }, chat] of [[kim, KIM], [grandma, GRAN]] as const) {
        const { code } = (await call('POST', '/api/channels/telegram/pairing')) as { code: string };
        telegram.text(chat, code);
        await telegram.waitFor(() => telegram.to(chat).some((message) => message.text.includes('connected to @')));
      }
      const icon = fs.readFileSync(new URL('../../shell/public/favicon.svg', import.meta.url), 'utf8');
      const [hers, grans] = [await TelegramChat.open(browser, telegram, KIM, icon), await TelegramChat.open(browser, telegram, GRAN, icon)];
      await open(kim.page);
      await filmed(browser, 'telegram', both(kim.page, hers.page), async (film) => {
        film.say('Write to your assistant in Telegram, from anywhere.');
        film.part('writes');
        await film.show(1400);
        await hers.writes(film, 'We need milk and eggs, and Emil needs 3 € for the zoo.');
        await film.show(900);
        const before = telegram.to(KIM).length;
        noted.open();
        await telegram.waitFor(() => telegram.to(KIM).length > before);
        await hers.draws();
        await expect(frame(kim.page, 'shopping').getByRole('checkbox', { name: 'Milk' })).toBeVisible();
        await rest(kim.page);
        film.say('It changes the tiles on your board.');
        await film.show(3000);
        film.part();

        film.say('Nobody can collect Emil on Thursday? Ask Grandma.');
        film.scene(both(kim.page, grans.page));
        await film.show(900);
        const asked = telegram.to(GRAN).length;
        await film.press(frame(kim.page, 'daycare').getByRole('button', { name: 'Ask Grandma' }), { hold: 1000 });
        await kim.page.waitForTimeout(800);
        await film.press(kim.page.getByTestId('ask-send'), { hold: 200 });
        await telegram.waitFor(() => telegram.to(GRAN).length > asked);
        await grans.draws();
        film.hidePointer();
        film.say('Grandma gets the question in Telegram. One press answers it.');
        await film.show(1900);
        await grans.presses(film, 'Yes');
        await expect(frame(kim.page, 'daycare').getByText('The week is covered.')).toBeVisible();
        await kim.page.waitForTimeout(400);
        await grans.draws();
        await film.show(3000);
      });
      for (const page of [hers.page, grans.page, grandma.page]) await page.context().close();
    });
  } finally {
    await telegram.close();
  }
});

test('day', async ({ world, server, browser }) => {
  // The examples of the gallery, with a week's shopping that fits the first days of a month, and a shorter line for today.
  const budget = structuredClone(starters().budget!.examples.en) as { expenses: { amount: number }[] };
  budget.expenses[1]!.amount = 21.4;
  const trip = structuredClone(starters().countdown!.examples.en) as { milestones: { id: string; text: string }[] };
  trip.milestones.find(({ id }) => id === 'm3')!.text = 'Pay for the flat';
  const home = board('Our home', {
    weather: { starter: 'weather', at: [0, 0, 6, 3] },
    todo: { starter: 'todo', at: [6, 0, 3, 3] },
    budget: { starter: 'budget', at: [9, 0, 3, 3], data: budget },
    birthdays: { starter: 'birthdays', at: [0, 3, 3, 3] },
    habits: { starter: 'habits', at: [3, 3, 3, 3] },
    chores: { starter: 'chores', at: [6, 3, 3, 3] },
    shopping: { starter: 'shopping', at: [9, 3, 3, 3] },
    countdown: { starter: 'countdown', at: [0, 6, 6, 3], data: trip },
  });
  const { page, runner } = await person(world, server, browser, 'Kim', home, { handle: 'kim-day' });
  // The sentence of the day, which only a run of the assistant writes.
  const at = new Date().toISOString();
  const until = new Date(Date.now() + 20 * 3_600_000).toISOString();
  await page.route('**/api/board*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...((await response.json()) as object), nowNote: { text: 'Maya turns 30 today, and it stays dry until tonight.', until, by: 'routine', at } } });
  });
  await open(page);
  await filmed(browser, 'day', [{ page, ...DESK_ALONE }], async (film) => {
    film.say('What matters today stands first.');
    await film.show(2600);
    film.say('Tick it off where it stands.');
    await film.press(page.locator('.today-tick').first(), { hold: 1500 });
    film.say('Every tile is an app with its own data.');
    await film.press(frame(page, 'todo').locator('.t-check').first(), { hold: 700 });
    await film.press(page.locator(pinned('budget')).locator('.tile-title').first(), { hold: 2200 });
    await page.keyboard.press('Escape');
    // Nothing of the story's own presses is left on the board: no pointer, no ring.
    film.hidePointer();
    await page.mouse.move(0, 0);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await film.show(700);
    for (const [style, name] of [['leaf', 'Tear-off calendar'], ['lines', 'One line each'], ['terminal', 'Terminal'], ['tilee', 'Coloured tiles']] as const) {
      const theme = style === DEFAULT_THEME.style ? DEFAULT_THEME : themeBase(style);
      await runner.commit(`Look: ${name}`, { ...home.files, 'theme.json': JSON.stringify({ ...theme, mode: 'light' }) });
      await expect(page.locator('html')).toHaveAttribute('data-style', style);
      await page.evaluate(() => scrollTo(0, 0));
      await rest(page);
      film.say(`Choose how it looks, such as “${name}”.`);
      await film.show(style === 'tilee' ? 2000 : 1500, 320);
    }
  });
});

test('start', async ({ world, server, browser }) => {
  const weather = gate();
  const { page } = await person(world, server, browser, 'Kim', board('My board', {}), {
    handle: 'kim-start',
    begins: true,
    onRun: async (run: Run, r) => {
      await doing(r, run, 'Writing widgets/weather/index.html');
      await weather.wait;
      // The first tiles make room for it.
      const now = JSON.parse(r.draft['board.json']!) as { pinned: { y: number }[] };
      const made = board('My board', { weather: { starter: 'weather', at: [0, 0, 6, 3] } });
      const pins = [...(JSON.parse(made.files['board.json']!) as typeof now).pinned, ...now.pinned.map((pin) => ({ ...pin, y: pin.y + 3 }))];
      const { sha } = await r.commit('Weather', { ...r.draft, ...made.files, 'theme.json': r.draft['theme.json']!, 'board.json': JSON.stringify({ ...now, pinned: pins }) });
      await r.putData('weather', made.data.weather);
      await answers(r, run, 'The **weather** is on your board, with the next 24 hours.', { commit: sha, widgets: ['weather'] });
    },
    onLogin: async (login, r) => {
      await r.loginStep(login.id, { step: 'link', url: 'https://claude.ai/oauth/authorize?code=true&state=made-up', userCode: null });
      await r.askForCode(login.id);
    },
  });
  await open(page);
  const card = page.getByRole('region', { name: 'First steps' });
  await filmed(browser, 'start', [{ page, ...DESK_ALONE }], async (film) => {
    film.say('Begin with tiles that are ready to use.');
    await film.show(1200);
    await card.getByRole('combobox', { name: 'Who uses your board?' }).selectOption({ label: 'my family and me' });
    await film.show(500);
    await film.press(card.getByRole('button', { name: 'everyday life and shopping' }), { hold: 1200 });
    await film.press(card.getByRole('button', { name: /^Keep these \d$/ }), { hold: 0 });
    await rest(page);
    await film.show(900);
    film.say('Choose how your board looks.');
    await film.press(card.getByRole('radio', { name: /^Tear-off calendar/ }), { hold: 900 });
    await film.press(card.getByRole('radio', { name: /^Coloured tiles/ }), { hold: 500 });
    await film.press(card.getByRole('button', { name: 'Use this look' }), { hold: 800 });
    film.say('Want tiles made just for you? Connect the AI you already use.');
    await film.press(card.getByRole('radiogroup').getByText('Claude', { exact: true }), { hold: 500 });
    await film.press(card.getByRole('button', { name: 'Connect Claude' }), { hold: 0 });
    const signedIn = page.getByRole('dialog', { name: 'Connect Claude' });
    const code = signedIn.getByLabel(/^Code from/);
    await code.waitFor();
    film.say('You sign in on its own site and bring a code back.');
    await film.show(1200);
    await film.press(code, { hold: 100 });
    await film.type(page, 'made-up-code#film', { letters: 6, ms: 90 });
    await film.press(signedIn.getByRole('button', { name: 'Continue' }), { hold: 0 });
    await signedIn.waitFor({ state: 'detached' });
    film.say('Then say what you would like to see.');
    const chat = page.locator('.chat-panel');
    await film.show(900);
    await film.press(chat.getByRole('textbox', { name: 'Message to the builder' }), { hold: 80 });
    await film.type(page, 'Show the weather where I live', { letters: 3, ms: 80 });
    await film.show(400);
    await film.press(chat.getByRole('button', { name: /^Send/ }), { hold: 700 });
    weather.open();
    await expect(chat).toContainText('on your board');
    // On a slow machine the tile can draw itself before it has its size; it does so again when its window changes.
    await frame(page, 'weather').locator('html').evaluate(() => void window.dispatchEvent(new Event('resize')));
    await expect(frame(page, 'weather').locator('#svg path').first()).toBeVisible();
    await rest(page);
    film.say('Your AI builds it, and there it is.');
    await film.show(3200);
  });
});

test('file', async ({ world, server, browser }) => {
  const example = path.join(TEMPLATE_WORKSPACE, 'examples', 'duty-roster');
  const read = (name: string) => fs.readFileSync(path.join(example, name), 'utf8');
  const next = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1);
  const month = { id: next.toLocaleDateString('en-CA').slice(0, 7), short: next.toLocaleString('en', { month: 'short' }), long: next.toLocaleString('en', { month: 'long' }) };
  const codes = [['E', 'Early', '07:00', '15:30'], ['L', 'Late', '14:00', '22:30'], ['N', 'Night', '22:00', '07:30']].map(([id, name, from, to]) => ({ id, name, from, to }));
  const days = 'E E E L . N N . . L L L . E . E E . L L . . N N N . . E E L'.split(' ').flatMap((code, n) =>
    code === '.' || n + 1 > 28 ? [] : [{ id: `${month.id}-${String(n + 1).padStart(2, '0')}`, code, label: `${n + 1} ${month.short} ${code}` }]);
  // What is left of the month before it: two nights.
  const before = [1, 2].map((ahead) => {
    const date = new Date(Date.now() + ahead * 86_400_000);
    return { id: date.toLocaleDateString('en-CA'), code: 'N', label: `${date.getDate()} ${date.toLocaleString('en', { month: 'short' })} N` };
  });
  const file = `duty-roster-${month.long.toLowerCase()}.xlsx`;
  const made = board('Our home', {
    roster: { html: read('index.html'), manifest: read('widget.json'), at: [0, 0, 5, 4], data: { name: 'Kim', codes, days: before } },
    shopping: { starter: 'shopping', at: [5, 0, 4, 4] },
    habits: { starter: 'habits', at: [9, 0, 3, 4] },
  });
  const { page } = await person(world, server, browser, 'Kim', made, {
    handle: 'kim-file',
    // The tile's own script, played: what it makes of the file.
    onIntake: async (asked, r) => {
      const { updatedAt } = await r.versionOf('roster');
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      await r.readForTile(asked, { base: updatedAt, file: `/files/uploads/${file}`, data: { name: 'Kim', codes, days: [...before, ...days.filter((day) => !before.some((one) => one.id === day.id))] }, unsure: null });
    },
  });
  await open(page);
  const roster = page.locator(pinned('roster'));
  const send = (type: string) => async () => {
    const dataTransfer = await page.evaluateHandle((name) => {
      const files = new DataTransfer();
      files.items.add(new File(['made up'], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      return files;
    }, file);
    await roster.dispatchEvent(type, { dataTransfer });
  };
  await filmed(browser, 'file', [{ page, ...DESK_ALONE }], async (film) => {
    film.say('Next month’s roster came as a spreadsheet? Drop it on the tile.');
    await film.show(1200);
    await film.bring(file, roster, { over: send('dragenter'), drop: send('drop') }, 600);
    const look = page.getByTestId('proposed-look');
    await look.waitFor();
    await rest(page);
    film.say('You see what would change before anything does.');
    await film.show(3000);
    film.say('Take it over, and the month is in.');
    await film.press(look.getByRole('button', { name: /^Take it over/ }), { hold: 0 });
    await rest(page);
    await film.show(2600);
  });
});

test('notebook', async ({ world, server, browser }) => {
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const made = board('Our home', {
    notebook: { starter: 'notebook', at: [0, 0, 5, 4], data: {
      folders: [{ id: 'family', name: 'Family', icon: '🏡' }, { id: 'garden', name: 'Garden', icon: '🌱' }, { id: 'trips', name: 'Trips', icon: '🧳' }],
      notes: [
        { id: 'swim', folder: 'family', title: 'Swimming', text: '- [x] New goggles\n- [ ] Pay for the spring\n\nThe bag is in the hall, see [[Packing list]].', edited: ago(3) },
        { id: 'gift', folder: 'family', title: 'Presents', text: '[[Nora]] wants a songbook, [[Emil]] a torch.', edited: ago(50) },
        { id: 'pack', folder: 'trips', title: 'Packing list', text: 'For the pool and for [[Lindau]]: towel, book, the train tickets.', edited: ago(30) },
        { id: 'tom', folder: 'garden', title: 'Tomatoes', text: 'Sow in March. They go to the [[Bed plan]].', edited: ago(80) },
        { id: 'bed', folder: 'garden', title: 'Bed plan', text: 'Bed 2: [[Tomatoes]] and basil.', edited: ago(90) },
      ],
      summaries: [],
    } },
    todo: { starter: 'todo', at: [5, 0, 4, 4] },
    habits: { starter: 'habits', at: [9, 0, 3, 4] },
  });
  // What Alex' assistant noted beside it: few enough pages that the graph shows all of them at once.
  const noted = {
    'memory/board/emil.md': notedPage('emil00', 'Emil', 'person', 'Your son, five years old.', [
      { text: 'Starts school next summer. [[school|starts there next summer]]', ago: 9 },
      { text: 'Is at the daycare until four. [[daycare|stays until four]]', ago: 20 },
      { text: 'Has a sister. [[nora|his sister]]', ago: 60 },
    ]),
    'memory/board/swimming.md': notedPage('swim00', 'Swimming', 'habit', 'Emil’s lessons at the pool.', [{ text: 'Swimming is on Tuesdays now. [[emil|his lessons]]', ago: 0 }]),
    'memory/board/nora.md': notedPage('nora00', 'Nora', 'person', 'Your daughter, nine years old.', [{ text: 'Is in the third year. [[school|third year]]', ago: 4 }]),
    'memory/board/daycare.md': notedPage('care00', 'Daycare', 'place', 'Ten minutes on foot.', [{ text: 'Closed between the years.', ago: 12 }]),
    'memory/board/school.md': notedPage('schl00', 'School', 'place', 'The primary school by the park.', [{ text: 'Starts at ten past eight.', ago: 40 }]),
    'memory/board/lindau.md': notedPage('lind00', 'Lindau', 'place', 'Where Grandma lives.', [{ text: 'The train at 15:04 is the last one without a change.', ago: 31 }]),
    'memory/board/grandma.md': notedPage('gran00', 'Grandma', 'person', 'Emil’s and Nora’s grandmother.', [
      { text: 'Collects Emil when nobody else can. [[emil|collects him]]', ago: 15 },
      { text: 'Lives in Lindau. [[lindau|lives there]]', ago: 80 },
    ]),
  };
  const { page } = await person(world, server, browser, 'Alex', made, { handle: 'alex-notebook', notes: noted });
  await open(page);
  const sheet = page.locator('dialog[open]');
  const notebook = sheet.frameLocator('iframe');
  const graph = sheet.getByTestId('memory');
  await filmed(browser, 'notebook', [{ page, ...DESK_ALONE }], async (film) => {
    film.say('Your notes have a tile of their own: the Notebook.');
    await film.show(1800);
    await film.press(page.locator(pinned('notebook')).locator('.tile-title').first(), { hold: 700 });
    await film.press(sheet.getByRole('button', { name: 'Full screen', exact: true }), { hold: 700 });
    await film.press(notebook.locator('#nav').getByText('Family'), { hold: 500 });
    await film.press(notebook.getByRole('button', { name: 'New note' }), { hold: 300 });
    film.say('Put a name in brackets, and it is a link.');
    await notebook.locator('.title-in').click();
    await film.type(page, 'Emil’s birthday', { letters: 2, ms: 80 });
    await film.press(notebook.locator('.write'), { hold: 100 });
    await film.type(page, 'Cake from [[Grandma]]. [[Presents]] are in the cellar.', { letters: 2, ms: 80 });
    await film.press(notebook.getByRole('button', { name: 'Done' }), { hold: 1200 });
    film.say('The graph shows how it all belongs together.');
    await film.press(notebook.locator('#open-graph'), { hold: 0 });
    await graph.waitFor();
    await film.show(2600);
    film.say('It also has what your assistant noted. Only you see that.');
    await film.press(graph.locator('.memory-sky .memory-dot[aria-label^="Emil,"]'), { hold: 2600 });
    await film.press(graph.locator('.memory-dot:not([data-centre])').filter({ hasText: 'Swimming' }), { hold: 2200 });
    film.say('And back to the note.');
    await film.press(graph.getByRole('button', { name: 'Open this note' }), { hold: 2600 });
  });
});

test('contribute', async ({ world, server, browser }) => {
  const REQUEST = 'Make an app for our hack night: who shows what, and what we still have to find.';
  const MODEL = 'openrouter/qwen/qwen4-35b-a3b';
  const night = {
    title: 'Hack night',
    when: 'Thursday, 19:00',
    talks: [
      { time: '19:00', what: 'Pizza and hello', who: 'Sam' },
      { time: '19:30', what: 'A parser in a weekend', who: 'Noor' },
      { time: '20:00', what: 'Maps without a server', who: 'Theo' },
      { time: '20:30', what: 'Build together', who: 'Everybody' },
    ],
    needs: [
      { id: 'n1', what: 'A room for 20 people', found: true },
      { id: 'n2', what: 'A projector', found: false },
      { id: 'n3', what: 'Two extension leads', found: false },
      { id: 'n4', what: 'Someone who films', found: true },
    ],
  };
  const todo = { items: [
    { id: 't1', text: 'Answer the new issues', done: false },
    { id: 't2', text: 'Write the release notes', done: false },
    { id: 't3', text: 'Thank the translators', done: false },
  ] };
  const release = { title: 'Version 2.0', date: day(-19), since: day(30), milestones: [{ id: 'm1', text: 'Freeze the features', date: day(-9), done: false }, { id: 'm2', text: 'Try it on a phone', date: day(-14), done: false }] };
  const before = board('Our project', { todo: { starter: 'todo', at: [0, 0, 7, 4], data: todo }, countdown: { starter: 'countdown', at: [7, 0, 5, 4], data: release } });
  const after = board('Our project', {
    hacknight: { html: tile('hacknight.html'), title: 'Hack night', at: [0, 0, 7, 4], data: night },
    todo: { starter: 'todo', at: [7, 0, 5, 4], data: todo },
    countdown: { starter: 'countdown', at: [0, 4, 5, 4], data: release },
  });
  const built = gate();
  const sam = await person(world, server, browser, 'Sam', before, {
    model: MODEL,
    onRun: async (run: Run, r) => {
      await doing(r, run, 'Writing widgets/hacknight/index.html');
      await built.wait;
      const { sha } = await r.commit('Hack night', after.files);
      await r.putData('hacknight', night);
      await answers(r, run, 'Your **Hack night** app is on the board. A projector and two extension leads are still to be found.', { commit: sha, widgets: ['hacknight'], model: MODEL });
    },
  });
  const noor = await person(world, server, browser, 'Noor', board('Noor', { shopping: { starter: 'shopping', at: [0, 0, 4, 3] } }), { size: PHONE });
  await open(sam.page);
  const cards = await Promise.all([message(), pieces(0), ask()].map((body) => card(browser, DESK, body)));
  const [first, list, last] = cards as [Page, Page, Page];
  await filmed(browser, 'contribute', [{ page: first, ...DESK_ALONE }], async (film) => {
    film.say('That is what Tilee is for.');
    await film.show(2800);

    const page = sam.page;
    film.say('Say what you need, and an open model builds the app.');
    film.scene([{ page, ...DESK_ALONE }]);
    await film.show(900);
    await film.press(page.locator('.chat-button').first(), { hold: 160 });
    await film.press(page.getByRole('tab', { name: 'Builder' }), { hold: 120 });
    await film.press(page.getByRole('textbox', { name: 'Message to the builder' }), { hold: 80 });
    await film.type(page, REQUEST, { letters: 5, ms: 80 });
    await film.show(400);
    await film.press(page.getByRole('button', { name: /^Send/ }), { hold: 1100 });
    built.open();
    const answer = page.locator('.chat-msg[data-role="agent"]').last();
    await expect(answer).toContainText('on the board');
    await expect(frame(page, 'hacknight').locator('#needs li')).toHaveCount(night.needs.length);
    await rest(page);
    await film.show(1500);
    film.say('You choose the model. This is Qwen, an open one.');
    await film.press(answer.getByText('Details', { exact: true }), { hold: 240 });
    // The pointer would stand on the model's name.
    film.hidePointer();
    await film.show(2200);

    // Shared beside the film: the film "together" shows how.
    await sam.call('PUT', '/api/shares/hacknight/people/noor', { access: 'edit' });
    const desk = await page.context().newPage();
    await desk.setViewportSize(BESIDE);
    await open(desk);
    await noor.page.goto('/shared');
    const hers = noor.page.locator('article.tile').first();
    await hers.waitFor();
    await rest(noor.page);
    // The first press only wakes a tile that is somebody else's.
    await noor.page.getByText('Press to use').click();
    film.say('It runs at once, on a server of your own.');
    film.scene(both(desk, noor.page));
    await film.show(1900);
    film.say('Others open it on their phone and join in.');
    await film.press(hers.frameLocator('iframe').getByRole('checkbox', { name: 'A projector' }), { hold: 500 });
    await expect(frame(desk, 'hacknight').getByRole('checkbox', { name: 'A projector' })).toHaveAttribute('aria-checked', 'true');
    await film.show(1700);

    film.say('Three pieces of it are there.');
    film.scene([{ page: list, ...DESK_ALONE }]);
    await film.show(1800);
    film.say('Two are missing.');
    for (let n = 1; n <= MISSING; n++) {
      await list.evaluate((html) => void (document.body.innerHTML = html), pieces(n));
      await film.show(n === MISSING ? 2600 : 950);
    }
    film.say('Each piece is an open issue that says where to start.');
    film.scene([{ page: last, ...DESK_ALONE }]);
    await film.show(3000);
  });
  for (const page of [sam.page, noor.page, ...cards]) await page.context().close();
});

// Recorded after the others (playwright.config.ts), as it is made of them.
test('minute', async ({ browser }) => {
  const [first, last] = [await card(browser, DESK, opening()), await card(browser, DESK, closing())];
  await filmed(browser, 'cards', [{ page: first, ...DESK_ALONE }], async (film) => {
    film.part('opening');
    await film.show(2800);
    film.part('closing');
    film.scene([{ page: last, ...DESK_ALONE }]);
    await film.show(4000);
  });
  await last.context().close();
  if (!process.env.DRAFT) joined('minute', [['cards', 'opening'], ['home', 'begins'], ['home', 'model'], ['home', 'unplugged'], ['home', 'builds'], ['build', 'instead'], ['telegram', 'writes'], ['together', 'adds'], ['page', 'live'], ['page', 'family'], ['cards', 'closing']], 'live');
});
