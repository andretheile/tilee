// The films: short stories played on a real hub and filmed (film.ts). After `pnpm build`:
//
//   pnpm films                 all of them
//   pnpm films -g build        this one
//
// They land in e2e/films/out/. By hand, the README's GIFs are copied to docs/media/, and the .small
// files of those in the documentation pages (/help/tiles) to shell/src/clips/. It needs ffmpeg. The
// people and their boards are made up, and a stand-in plays the AI.

import fs from 'node:fs';
import path from 'node:path';
import type { Browser } from '@playwright/test';
import { DEFAULT_THEME, themeBase } from '../../shell/src/shared/theme.ts';
import { memoryManifest } from '../../rules/tile-kinds.ts';
import { TEMPLATE_WORKSPACE } from '../support/hub.ts';
import { family } from '../support/known-pages.ts';
import { expect, frame, pinned, test } from '../support/server.ts';
import { Film, type Screen } from './film.ts';
import { answers, board, doing, gate, open, person, rest, tile, type Run } from './people.ts';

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

test('build', async ({ world, server, browser }) => {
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
        when: 'Out of the oven on Saturday at 10:00',
        steps: [
          { time: 'Fri 09:00', text: 'Feed the starter', note: '50 g flour, 50 g water' },
          { time: 'Fri 17:00', text: 'Mix the dough', note: 'Rest it for an hour, then add the salt' },
          { time: 'Fri 21:00', text: 'Shape it', note: 'Overnight in the fridge' },
          { time: 'Sat 09:00', text: 'Bake', note: '20 minutes with the lid on, 25 without' },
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
  const { page: desk } = await person(world, server, browser, 'Nora', made, {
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
    film.say('Your own AI changes the tile while you watch.');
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
  });
});

test('together', async ({ world, server, browser }) => {
  const match = {
    when: 'Saturday, away at Lindau, 13:30',
    rides: [
      { id: 'r1', who: 'Mira', seats: 4, note: 'leaves at 12:15' },
      { id: 'r2', who: 'Jonas', seats: 4, note: '' },
      { id: 'r3', who: '', seats: 4, note: '' },
    ],
  };
  const team = board('Under 11s', {
    rides: { html: tile('rides.html'), title: 'Rides', at: [0, 0, 6, 4], data: match },
    todo: { starter: 'todo', at: [6, 0, 6, 4], data: { items: [
      { id: 't1', text: 'Wash the shirts', done: false },
      { id: 't2', text: 'Book the pitch for January', done: false },
      { id: 't3', text: 'Order new balls', done: true },
    ] } },
  });
  const his = board('Theo', { habits: { starter: 'habits', at: [0, 0, 4, 3] }, shopping: { starter: 'shopping', at: [4, 0, 4, 3] } });
  const mira = await person(world, server, browser, 'Mira', team, { size: { width: 860, height: 580 } });
  const theo = await person(world, server, browser, 'Theo', his, { size: { width: 340, height: 640, phone: true } });
  await open(mira.page);
  await open(theo.page);
  const screens = [{ page: mira.page, x: 50, y: 48, w: 1280 }, { page: theo.page, x: 1396, y: 48, w: 460, phone: true }];
  await filmed(browser, 'together', screens, async (film) => {
    film.say('Share one tile with one person.');
    await film.show(1200);
    const rides = mira.page.locator(pinned('rides'));
    await film.press(rides.locator('.tile-menu-button').first(), { hold: 300 });
    await film.press(mira.page.locator('.tile-menu-popover').getByRole('menuitem', { name: 'Share', exact: true }), { hold: 400 });
    const share = mira.page.getByRole('dialog', { name: 'Share “Rides”' });
    await film.type(mira.page, '@theo', { letters: 1, ms: 120 });
    await film.press(share.getByText('Can tick and add', { exact: true }), { hold: 250 });
    await film.press(share.getByRole('button', { name: 'Share', exact: true }), { hold: 900 });
    await film.press(share.getByRole('button', { name: 'Close', exact: true }), { hold: 300 });
    film.say('Theo sees this tile, and nothing else of the board.');
    await expect(theo.page.getByTestId('notices-button')).toHaveAttribute('data-dot', 'waits');
    await film.show(500);
    await film.press(theo.page.getByTestId('notices-button'), { hold: 900 });
    await film.press(theo.page.locator('.notice', { hasText: 'shares “Rides”' }).getByRole('button', { name: 'Show' }), { hold: 300 });
    await film.scroll(theo.page.locator('article.tile').first(), { top: 58 });
    await film.show(1200);
    film.say('A car is missing? Ask the others.');
    // A press just before counts for five seconds, and a tile opens no window of the page's by that one.
    await mira.page.waitForTimeout(5_200);
    await film.press(frame(mira.page, 'rides').getByRole('button', { name: 'Ask the others' }), { hold: 1200 });
    await mira.page.waitForTimeout(800);
    await film.press(mira.page.getByTestId('ask-send'), { hold: 1100 });
    film.say('One press on the phone, and Theo is in the plan.');
    await film.press(theo.page.getByRole('group', { name: 'Your answer' }).getByRole('button', { name: 'Yes', exact: true }).first(), { hold: 600 });
    await expect(frame(mira.page, 'rides').getByText('Theo')).toBeVisible();
    await film.show(3000);
  });
});

test('day', async ({ world, server, browser }) => {
  const home = board('Our home', {
    weather: { starter: 'weather', at: [0, 0, 6, 3] },
    todo: { starter: 'todo', at: [6, 0, 3, 3] },
    budget: { starter: 'budget', at: [9, 0, 3, 3] },
    birthdays: { starter: 'birthdays', at: [0, 3, 3, 3] },
    habits: { starter: 'habits', at: [3, 3, 3, 3] },
    chores: { starter: 'chores', at: [6, 3, 3, 3] },
    shopping: { starter: 'shopping', at: [9, 3, 3, 3] },
    countdown: { starter: 'countdown', at: [0, 6, 6, 3] },
  });
  const { page, runner } = await person(world, server, browser, 'Ada', home);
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
    film.say('Every tile is a small app with its own data.');
    await film.press(frame(page, 'todo').locator('.t-check').first(), { hold: 700 });
    await film.press(page.locator(pinned('budget')).locator('.tile-title').first(), { hold: 2200 });
    await page.keyboard.press('Escape');
    // Nothing of the story's own presses is left on the board: no pointer, no ring.
    film.hidePointer();
    await page.mouse.move(0, 0);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await film.show(700);
    for (const [style, name] of [['glaze', 'Glazed tiles'], ['leaf', 'Tear-off calendar'], ['lines', 'One line each'], ['terminal', 'Terminal'], ['day', 'Calm']] as const) {
      const theme = style === DEFAULT_THEME.style ? DEFAULT_THEME : themeBase(style);
      await runner.commit(`Look: ${name}`, { ...home.files, 'theme.json': JSON.stringify({ ...theme, mode: 'light' }) });
      await expect(page.locator('html')).toHaveAttribute('data-style', style);
      await page.evaluate(() => scrollTo(0, 0));
      await rest(page);
      film.say(`And the look is yours: ${name}`);
      await film.show(style === 'day' ? 2000 : 1500, 320);
    }
  });
});

test('start', async ({ world, server, browser }) => {
  const weather = gate();
  const { page } = await person(world, server, browser, 'Lena', board('My board', {}), {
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
    await film.press(card.locator('label', { hasText: 'Me and my family' }), { hold: 300 });
    await film.press(card.getByRole('button', { name: 'Everyday and shopping' }), { hold: 300 });
    await film.press(card.getByRole('button', { name: 'Continue to the suggestions' }), { hold: 1000 });
    await film.press(card.getByRole('button', { name: /^Continue with \d tiles$/ }), { hold: 0 });
    await rest(page);
    await film.show(900);
    film.say('Choose how your board looks.');
    await film.press(card.getByRole('radio', { name: /^Tear-off calendar/ }), { hold: 900 });
    await film.press(card.getByRole('radio', { name: /^Calm/ }), { hold: 500 });
    await film.press(card.getByRole('button', { name: 'Continue with this look' }), { hold: 800 });
    film.say('Want tiles made just for you? Connect the AI you already use.');
    await film.press(card.getByRole('radiogroup').getByText('Claude', { exact: true }), { hold: 500 });
    await film.press(card.getByRole('button', { name: 'Continue with Claude' }), { hold: 0 });
    const signedIn = page.getByRole('dialog', { name: 'Sign in to Claude Code' });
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
    await film.press(chat.getByRole('button', { name: 'Show the weather where I live' }), { hold: 500 });
    await film.press(chat.getByRole('button', { name: /^Send/ }), { hold: 700 });
    weather.open();
    await expect(chat).toContainText('is on your board');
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
  const codes = [['F', 'Early', '07:00', '15:30'], ['S', 'Late', '14:00', '22:30'], ['N', 'Night', '22:00', '07:30']].map(([id, name, from, to]) => ({ id, name, from, to }));
  const days = 'F F F S . N N . . S S S . F . F F . S S . . N N N . . F F S'.split(' ').flatMap((code, n) =>
    code === '.' || n + 1 > 28 ? [] : [{ id: `${month.id}-${String(n + 1).padStart(2, '0')}`, code, label: `${n + 1} ${month.short} ${code}` }]);
  // What is left of the month before it: two nights.
  const before = [1, 2].map((ahead) => {
    const date = new Date(Date.now() + ahead * 86_400_000);
    return { id: date.toLocaleDateString('en-CA'), code: 'N', label: `${date.getDate()} ${date.toLocaleString('en', { month: 'short' })} N` };
  });
  const file = `duty-roster-${month.long.toLowerCase()}.xlsx`;
  const made = board('Ines', {
    roster: { html: read('index.html'), manifest: read('widget.json'), at: [0, 0, 5, 4], data: { name: 'Ines', codes, days: before } },
    shopping: { starter: 'shopping', at: [5, 0, 4, 4] },
    habits: { starter: 'habits', at: [9, 0, 3, 4] },
  });
  const { page } = await person(world, server, browser, 'Ines', made, {
    // The tile's own script, played: what it makes of the file.
    onIntake: async (asked, r) => {
      const { updatedAt } = await r.versionOf('roster');
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      await r.readForTile(asked, { base: updatedAt, file: `/files/uploads/${file}`, data: { name: 'Ines', codes, days: [...before, ...days.filter((day) => !before.some((one) => one.id === day.id))] }, unsure: null });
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

test('memory', async ({ world, server, browser }) => {
  const made = board('Our home', {
    memory: { manifest: memoryManifest(), at: [0, 0, 5, 4] },
    todo: { starter: 'todo', at: [5, 0, 4, 4] },
    habits: { starter: 'habits', at: [9, 0, 3, 4] },
  });
  const { page } = await person(world, server, browser, 'Ruben', made, { notes: family() });
  await open(page);
  await expect(page.getByTestId('memory-rest').locator('.memory-line')).toBeVisible();
  const picture = page.getByTestId('memory-picture');
  await filmed(browser, 'memory', [{ page, ...DESK_ALONE }], async (film) => {
    film.say('Your assistant notes what you tell it. Memory shows it.');
    await film.show(2000);
    await film.press(page.getByTestId('memory-rest'), { hold: 900 });
    await film.press(page.getByRole('button', { name: 'Full screen', exact: true }), { hold: 900 });
    film.say('People, places, plans and habits, and how they belong together.');
    await film.press(picture.locator('.memory-dot:not([data-centre])').filter({ hasText: 'Emil' }), { hold: 1800 });
    await film.press(picture.locator('.memory-dot:not([data-centre])').filter({ hasText: 'Ruth' }), { hold: 1500 });
    const memory = page.getByTestId('memory');
    await film.press(memory.getByRole('button', { name: 'Everything at once' }), { hold: 2400 });
    film.say('Only you see it, and you can change or delete every note.');
    await film.press(memory.getByRole('button', { name: 'One page at a time' }), { hold: 700 });
    await film.point(memory.locator('.knows-fact').first().getByRole('button').last());
    await film.show(2600);
  });
});
