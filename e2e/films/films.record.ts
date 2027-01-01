// The films: short stories played on a real hub and filmed (film.ts). After `pnpm build` and `pnpm native`:
//
//   pnpm films                 all of them
//   pnpm films -g build        this one
//   DRAFT=1 pnpm films         only a sheet of pictures of each, to look at
//
// `chat` is one picture and no film. They land in e2e/films/out/. By hand, the README's GIFs and that picture are copied to docs/media/, and the .small
// files of those in the documentation pages (/help/tiles) to shell/src/clips/. It needs ffmpeg. The
// people and their boards are made up, and a stand-in plays the AI.

import fs from 'node:fs';
import path from 'node:path';
import type { Browser, Page } from '@playwright/test';
import type { ServerModels } from '../../shell/src/server/api.ts';
import { DEFAULT_THEME, themeBase } from '../../shell/src/shared/theme.ts';
import { ModelStandIn } from '../api/support/model-stand-in.ts';
import { startServerHub, TEMPLATE_WORKSPACE } from '../support/hub.ts';
import { day, notedPage } from '../support/known-pages.ts';
import { modelComputer } from '../support/model-computer.ts';
import { api } from '../support/page.ts';
import { createAccount, expect, frame, pinned, serverWorld, signIn, test } from '../support/server.ts';
import { ask, card, message, MISSING, pieces } from './contribute.ts';
import { Film, type Screen } from './film.ts';
import { answers, board, DESK, doing, gate, open, person, rest, tile, type Run } from './people.ts';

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
  const { page: desk } = await person(world, server, browser, 'Alex', made, {
    handle: 'alex-build',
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
  // The week of the front page (shell/src/entry/signing-in/FamilyWeek.tsx), as a tile.
  const week = {
    child: 'Emil',
    days: [
      { id: 'd1', day: 'Monday', shift: 'Early', calendar: '10:00', brings: 'Alex', collects: 'Kim' },
      { id: 'd2', day: 'Tuesday', shift: 'Early', calendar: '', brings: 'Alex', collects: 'Kim' },
      { id: 'd3', day: 'Wednesday', shift: 'Late', calendar: '', brings: 'Kim', collects: 'Alex' },
      { id: 'd4', day: 'Thursday', shift: 'Late', calendar: '16:00', brings: 'Kim', collects: '', at: '16:00', why: 'Kim works late, and Alex has a call.' },
      { id: 'd5', day: 'Friday', shift: 'Off', calendar: '8:00', brings: 'Kim', collects: 'Alex' },
    ],
  };
  const home = board('Our home', {
    daycare: { html: tile('daycare.html'), title: 'Daycare', at: [0, 0, 8, 4], data: week },
    todo: { starter: 'todo', at: [8, 0, 4, 4], data: { items: [
      { id: 't1', text: 'Rain trousers for Emil', done: false },
      { id: 't2', text: 'Pay for the zoo trip', done: false },
      { id: 't3', text: 'Bake for Friday', done: true },
    ] } },
  });
  const born = (years: number, ahead: number) => `${new Date().getFullYear() - years}${day(-ahead).slice(4)}`;
  const hers = board('Grandma', { birthdays: { starter: 'birthdays', at: [0, 0, 4, 3], data: { people: [
    { id: 'b1', name: 'Emil', date: born(6, 3), note: 'A torch' },
    { id: 'b2', name: 'Kim', date: born(34, 21) },
    { id: 'b3', name: 'Mrs Okafor', date: born(71, 40), note: 'Next door, flowers' },
  ] } }, shopping: { starter: 'shopping', at: [4, 0, 4, 3] } });
  const kim = await person(world, server, browser, 'Kim', home, { size: { width: 860, height: 580 } });
  const grandma = await person(world, server, browser, 'Grandma', hers, { size: { width: 340, height: 640, phone: true } });
  await open(kim.page);
  await open(grandma.page);
  const screens = [{ page: kim.page, x: 50, y: 48, w: 1280 }, { page: grandma.page, x: 1396, y: 48, w: 460, phone: true }];
  await filmed(browser, 'together', screens, async (film) => {
    film.say('Share one tile with one person.');
    await film.show(1400);
    const daycare = kim.page.locator(pinned('daycare'));
    await film.press(daycare.locator('.tile-menu-button').first(), { hold: 300 });
    await film.press(kim.page.locator('.tile-menu-popover').getByRole('menuitem', { name: 'Share', exact: true }), { hold: 400 });
    const share = kim.page.getByRole('dialog', { name: 'Share “Daycare”' });
    await film.type(kim.page, '@grandma', { letters: 1, ms: 90 });
    await film.press(share.getByRole('button', { name: 'Share', exact: true }), { hold: 900 });
    await film.press(share.getByRole('button', { name: 'Close', exact: true }), { hold: 300 });
    film.say('It is on Grandma’s phone at once, and nothing else of your board.');
    await expect(grandma.page.getByTestId('notices-button')).toHaveAttribute('data-dot', 'waits');
    await film.show(500);
    await film.press(grandma.page.getByTestId('notices-button'), { hold: 900 });
    await film.press(grandma.page.locator('.notice', { hasText: 'shares “Daycare”' }).getByRole('button', { name: 'Show' }), { hold: 300 });
    await film.scroll(grandma.page.locator('article.tile').first(), { top: 58 });
    await film.show(1200);
    film.say('Nobody can collect Emil on Thursday? Ask her.');
    // A press just before counts for five seconds, and a tile opens no window of the page's by that one.
    await kim.page.waitForTimeout(5_200);
    await film.press(frame(kim.page, 'daycare').getByRole('button', { name: 'Ask Grandma' }), { hold: 1200 });
    await kim.page.waitForTimeout(800);
    await film.press(kim.page.getByTestId('ask-send'), { hold: 1100 });
    film.say('One press on the phone, and the week is covered.');
    await kim.page.mouse.move(0, 0);
    await film.press(grandma.page.getByRole('group', { name: 'Your answer' }).getByRole('button', { name: 'Yes', exact: true }).first(), { hold: 600 });
    await expect(frame(kim.page, 'daycare').getByText('The week is covered.')).toBeVisible();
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
    for (const [style, name] of [['glaze', 'Glazed tiles'], ['leaf', 'Tear-off calendar'], ['lines', 'One line each'], ['terminal', 'Terminal'], ['day', 'Calm'], ['tilee', 'Coloured tiles']] as const) {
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
  const noor = await person(world, server, browser, 'Noor', board('Noor', { shopping: { starter: 'shopping', at: [0, 0, 4, 3] } }), { size: { width: 340, height: 640, phone: true } });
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
    await desk.setViewportSize({ width: 860, height: 580 });
    await open(desk);
    await noor.page.goto('/shared');
    const hers = noor.page.locator('article.tile').first();
    await hers.waitFor();
    await rest(noor.page);
    // The first press only wakes a tile that is somebody else's.
    await noor.page.getByText('Press to use').click();
    await hers.evaluate((tile) => scrollTo(0, tile.getBoundingClientRect().top - 58));
    film.say('It runs at once, on a server of your own.');
    film.scene([{ page: desk, x: 50, y: 48, w: 1280 }, { page: noor.page, x: 1396, y: 48, w: 460, phone: true }]);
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

test('chat', async ({ browser }, testInfo) => {
  const talks = [
    ['Fractions for Mila', 'How do I explain fractions to a child of nine?', 'Cut a pizza: half of it is as much as two quarters.'],
    ['Pancakes for six', 'What do I need for pancakes for six people?', '500 g of flour, 1 l of milk and 6 eggs.'],
    ['Paint for the old door', 'Which paint fits an old wooden door?', 'Chalk paint covers well and dries fast:\n\n1. **Sand** the door and wipe off the dust.\n2. Two thin coats, with four hours between them.\n3. Seal it with **wax**, as it is touched a lot.\n\nHalf a litre is enough for both sides.'],
  ] as const;
  const model = await ModelStandIn.start();
  model.answers = (question) => talks.find(([, asked]) => asked === question)![2];
  const { hub, stop } = await startServerHub({ ADMINS: 'kim' });
  try {
    await createAccount(hub, 'kim', 'Kim');
    await createAccount(hub, 'alex', 'Alex');
    await serverWorld(browser, hub, async () => {
      const [desk, phone] = await Promise.all(([['kim', { width: 860, height: 580 }], ['alex', { width: 340, height: 640 }]] as const).map(async ([handle, viewport]) => {
        const context = await browser.newContext({ baseURL: hub.url, viewport, deviceScaleFactor: handle === 'alex' ? 3 : 2, colorScheme: 'light', reducedMotion: 'reduce' });
        await signIn(context, hub, handle);
        return context.newPage();
      })) as [Page, Page];
      // Two computers at home, each with a model that has a name for the family.
      for (const [name, called, served] of [['PC in the study', 'Family AI', 'muse-glimmer-1.5-30b'], ['Mac mini', 'Homework AI', 'qwen3.5-9b']] as const) {
        const { code } = (await api(desk, hub.url, 'POST', '/api/admin/models/computer')).body as { code: string };
        (await modelComputer(hub, code, name, model.env.MODEL_URL)).does({ is: 'serving', model: served, context: 65_536 });
        await expect(async () => {
          const { models } = (await api(desk, hub.url, 'GET', '/api/admin/models')).body as ServerModels;
          const { id } = models.find(({ model }) => model === served)!;
          expect((await api(desk, hub.url, 'PUT', `/api/admin/models/${id}`, { title: called, forChosen: false })).status).toBe(200);
        }).toPass({ timeout: 10_000 });
      }
      await desk.goto('/chat');
      for (const [title, question, answer] of talks) {
        model.title = title;
        await desk.getByRole('button', { name: 'New conversation' }).first().click();
        await desk.getByRole('textbox', { name: 'Message' }).fill(question);
        await desk.getByRole('button', { name: 'Send', exact: true }).click();
        await expect(desk.locator('.talk-line[data-role="answer"]')).toContainText(answer.slice(0, 12));
        await expect(desk.getByRole('link', { name: title })).toBeVisible();
      }
      await phone.goto('/chat');
      await phone.getByRole('button', { name: /^Model:/ }).click();
      await expect(phone.getByRole('menuitemradio')).toHaveCount(2);
      const film = new Film(browser, 'chat', [{ page: desk, x: 50, y: 48, w: 1280 }, { page: phone, x: 1396, y: 48, w: 460, phone: true }]);
      film.say('A chat for the whole family, answered by a PC at home.');
      await film.show(400);
      await film.picture();
      for (const page of [desk, phone]) await page.context().close();
    }, testInfo);
  } finally {
    await stop();
    await model.close();
  }
});
