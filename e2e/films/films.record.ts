// The films: short stories played on a real hub and filmed (film.ts). After `pnpm build` and `pnpm native`:
//
//   pnpm films                 all of them
//   pnpm films -g build        this one
//   DRAFT=1 pnpm films         only a sheet of pictures of each, to look at
//
// They land in e2e/films/out/. By hand, the README's GIFs are copied to docs/media/, and the .small
// files of those in the documentation pages (/help/tiles) to shell/src/clips/. It needs ffmpeg. The
// people and their boards are made up, and a stand-in plays the AI.

import fs from 'node:fs';
import path from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { DEFAULT_THEME, themeBase } from '../../shell/src/shared/theme.ts';
import { TEMPLATE_WORKSPACE } from '../support/hub.ts';
import { day, notedPage } from '../support/known-pages.ts';
import { api } from '../support/page.ts';
import { expect, frame, pinned, test } from '../support/server.ts';
import { CHANGE, CHECKED, code, dev, editor, idea, ideas, openIdeas, prop, pull, terminal, tested, type Edit } from './contribute.ts';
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
    await film.press(card.locator('label', { hasText: 'Me and my family' }), { hold: 300 });
    await film.press(card.getByRole('button', { name: 'Everyday and shopping' }), { hold: 300 });
    await film.press(card.getByRole('button', { name: 'Show suggestions' }), { hold: 1000 });
    await film.press(card.getByRole('button', { name: /^Add \d tiles$/ }), { hold: 0 });
    await rest(page);
    await film.show(900);
    film.say('Choose how your board looks.');
    await film.press(card.getByRole('radio', { name: /^Tear-off calendar/ }), { hold: 900 });
    await film.press(card.getByRole('radio', { name: /^Calm/ }), { hold: 500 });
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
  test.setTimeout(480_000);
  const tasks = (first: string, second: string) => ({ items: [{ id: 't1', text: first, done: false, due: day(0) }, { id: 't2', text: second, done: false }] });
  const trip = (title: string, late: string, next: string) => ({ title, date: day(-40), time: '06:40', since: day(30), milestones: [{ id: 'm1', text: late, date: day(3), done: false }, { id: 'm2', text: next, date: day(-14), done: false }] });
  const mine = board('Sam', {
    todo: { starter: 'todo', at: [0, 0, 6, 3], data: tasks('Water the plants', 'Book the dentist') },
    countdown: { starter: 'countdown', at: [0, 3, 6, 3], data: trip('Trip to Lisbon', 'Renew the passport', 'Travel insurance') },
  });
  const before = code();
  const passed = tested();
  const local = await dev(mine.files);
  const props: Page[] = [];
  const beside = { width: 720, height: 602 };
  const alone = { width: 1040, height: 572 };
  const drawn = async (body: string, cls: string, size = beside) => {
    const page = await prop(browser, size, body, cls);
    props.push(page);
    return page;
  };
  try {
    const context = await browser.newContext({ baseURL: local.url, viewport: { width: 467, height: 602 }, deviceScaleFactor: 2.5, colorScheme: 'light', reducedMotion: 'reduce' });
    const mineOpen = await context.newPage();
    props.push(mineOpen);
    for (const [widget, data] of Object.entries(mine.data)) expect((await api(mineOpen, local.url, 'PUT', `/api/data/${widget}`, data)).status).toBeLessThan(300);
    await open(mineOpen);
    const lines = mineOpen.locator('section.today .today-line-text');
    await expect(lines).toHaveText(['Due today: Water the plants', 'Overdue: Renew the passport']);

    // Two people who never heard of it, with the version after it.
    const noor = await person(world, server, browser, 'Noor', board('Noor', {
      weather: { starter: 'weather', at: [0, 0, 6, 3] },
      todo: { starter: 'todo', at: [6, 0, 6, 3], data: tasks('Call the plumber', 'Birthday card for Ben') },
      countdown: { starter: 'countdown', at: [0, 3, 6, 3], data: trip('We move', 'Cancel the old flat', 'Pack the kitchen') },
      shopping: { starter: 'shopping', at: [6, 3, 6, 3] },
    }, themeBase('leaf')), { size: { width: 860, height: 580 } });
    const jana = await person(world, server, browser, 'Jana', board('Jana', {
      todo: { starter: 'todo', language: 'de', at: [0, 0, 4, 3], data: tasks('Müll rausbringen', 'Fahrrad abholen') },
      countdown: { starter: 'countdown', language: 'de', at: [4, 0, 4, 3], data: trip('Umzug', 'Strom anmelden', 'Küche packen') },
    }, { mode: 'dark' }), { language: 'de', size: { width: 340, height: 640, phone: true } });
    props.push(noor.page, jana.page);
    await open(noor.page);
    await open(jana.page);

    const LEFT = { x: 50, y: 40, w: 1080 };
    const right = { page: mineOpen, x: 1170, y: 40, w: 700 };
    const card = await drawn(idea(), 'idea');
    await filmed(browser, 'contribute', [{ page: card, ...LEFT }, right], async (film) => {
      film.say('Something in Tilee could be better? It is open source.');
      await film.show(3200);

      film.say('The board runs on your computer, beside its code.');
      const lines_ = [...before.shown];
      const file = await drawn(editor({ lines: lines_, from: before.from }), 'dark');
      const draw = async (edit: Partial<Edit>) => {
        const body = editor({ lines: lines_, from: before.from, unsaved: true, ...edit });
        await file.evaluate((html) => void (document.body.innerHTML = html), body);
      };
      film.scene([{ page: file, ...LEFT }, right]);
      await film.show(1800);
      const [comment, sorted] = CHANGE.after;
      const at = before.changed;
      lines_.splice(at, 0, '    ');
      for (let n = 4; n <= comment.length; n += 4) {
        lines_[at] = comment.slice(0, n);
        await draw({ changed: [at], caret: { line: at, column: lines_[at].length } });
        await film.show(80, 0);
      }
      lines_[at] = comment;
      const old = CHANGE.before[0];
      const start = '    .sort((a, b) => '.length;
      const added = sorted.slice(start, sorted.length - (old.length - start));
      for (let n = 4; n < added.length + 4; n += 4) {
        lines_[at + 1] = old.slice(0, start) + added.slice(0, n) + old.slice(start);
        await draw({ changed: [at, at + 1], caret: { line: at + 1, column: start + Math.min(n, added.length) } });
        await film.show(80, 0);
      }
      await film.show(500);
      film.say('Save it, and the board changes at once.');
      await draw({ changed: [at, at + 1], unsaved: false });
      local.save(before.after);
      await expect(lines).toHaveText(['Overdue: Renew the passport', 'Due today: Water the plants']);
      await film.show(2600);

      film.say('A test makes sure that it stays that way.');
      const printed = passed.output.split('\n').map((line) => line.trimEnd());
      const shell = await drawn(terminal(passed.command, 0), 'dark');
      film.scene([{ page: shell, ...LEFT }, right]);
      const print = async (letters: number, count = 0) => {
        await shell.evaluate((html) => void (document.body.innerHTML = html), terminal(passed.command, letters, printed.slice(0, count)));
      };
      for (let n = 6; n < passed.command.length + 6; n += 6) {
        await print(n);
        await film.show(80, 0);
      }
      for (let n = 1; n <= printed.length; n++) {
        await print(passed.command.length, n);
        await film.show(printed[n - 1]!.trim() ? 160 : 40, 0);
      }
      await film.show(1500);

      film.say('Open a pull request. The other checks run by themselves.');
      const request = await drawn(pull(0), 'pull', alone);
      film.scene([{ page: request, ...DESK_ALONE }]);
      await film.show(1500);
      for (let n = 1; n <= CHECKED; n++) {
        await request.evaluate((html) => void (document.body.innerHTML = html), pull(n));
        await film.show(280, 120);
      }
      await film.show(700);
      await request.evaluate((html) => void (document.body.innerHTML = html), pull(CHECKED, true));
      await film.show(1500);

      film.say('With the next release it is on everybody’s board.');
      film.scene([{ page: noor.page, x: 50, y: 48, w: 1280 }, { page: jana.page, x: 1396, y: 48, w: 460, phone: true }]);
      await film.show(3600);

      film.say('Which one is yours?');
      const waiting = await drawn(ideas(await openIdeas()), 'ideas', alone);
      film.scene([{ page: waiting, ...DESK_ALONE }]);
      await film.show(4200);
    });
  } finally {
    for (const page of props) await page.context().close();
    await local.stop();
  }
});
