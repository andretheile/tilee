// What every tile gets from its board to be drawn with (docs/publishing.md, "A widget"): the base and its parts, the look, the view it
// is shown in, and what it tells the board of what it draws.

import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { init, TileFrame, TILES, TOKENS, type TileOptions } from '../support/tile-frame.ts';

const page = (css: string, body: string) => `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>${body}</body></html>`;
/** Long enough for the tile to say what it has to say: for what it must not say. */
const awhile = (tile: TileFrame) => tile.page.waitForTimeout(300);

test.describe('the base', () => {
  test("gives a tile without CSS the board's type, colours and tabular figures, the variables and the parts", async ({ page: browser }) => {
    const tile = await TileFrame.open(browser, page('', '<p>1,111</p><button class="t-button t-primary">Save</button>'));
    const [size, family, color, figures, scale, accent, background, radius] = await tile.styles(
      ['body', 'font-size'],
      ['body', 'font-family'],
      ['body', 'color'],
      ['p', 'font-variant-numeric'],
      ['html', '--t-xl'],
      ['html', '--board-accent'],
      ['button', 'background-color'],
      ['button', 'border-radius'],
    );
    const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
    expect(await tile.is('document.head.firstElementChild.hasAttribute("data-board-base")')).toBe(true);
    expect([size, color, figures, scale]).toEqual(['13px', rgb(TOKENS.light.fg), 'tabular-nums', '18px']);
    // Chromium writes some names of the board's fonts its own way: the first of them.
    const firstFont = (stack: string) => stack.split(',')[0]!.replace(/["'\s]/g, '');
    expect(firstFont(family!)).toBe(firstFont(TOKENS.light.font));
    expect([accent, background, radius]).toEqual([TOKENS.light.accent, rgb(TOKENS.light.accent), '999px']);
  });

  test('loses to every rule the tile writes itself, layered or not', async ({ page: browser }) => {
    const css = '@layer own { .t-chip { font-size: 20px; } } body { font-size: 15px; } .t-button { border-radius: 2px; }';
    const tile = await TileFrame.open(browser, page(css, '<span class="t-chip">3</span><button class="t-button">Go</button>'));
    expect(await tile.styles(['body', 'font-size'], ['.t-chip', 'font-size'], ['.t-button', 'border-radius'])).toEqual(['15px', '20px', '2px']);
  });

  test('draws a box to tick as it is, its own state or that of the button around it, and flat where it cannot be pressed', async ({ page: browser }) => {
    const tile = await TileFrame.open(
      browser,
      page(
        '',
        '<button id="open" class="t-check" role="checkbox" aria-checked="false" aria-label="a"></button>' +
          '<button id="done" class="t-check" role="checkbox" aria-checked="true" aria-label="b"></button>' +
          '<button role="checkbox" aria-checked="true"><span id="in" class="t-check"></span>c</button>' +
          '<button id="flat" class="t-check" aria-pressed="false" aria-label="d" disabled></button>',
      ),
    );
    const drawn = (id: string) =>
      tile.is(`(() => {
        const box = document.getElementById(${JSON.stringify(id)});
        const { backgroundColor, borderTopColor } = getComputedStyle(box);
        return { filled: backgroundColor !== 'rgba(0, 0, 0, 0)', edge: borderTopColor !== 'rgba(0, 0, 0, 0)', tick: getComputedStyle(box, '::before').visibility, width: box.offsetWidth };
      })()`);
    expect(await drawn('open')).toEqual({ filled: false, edge: true, tick: 'hidden', width: 18 });
    expect(await drawn('done')).toEqual({ filled: true, edge: true, tick: 'visible', width: 18 });
    expect(await drawn('in')).toEqual({ filled: true, edge: true, tick: 'visible', width: 18 });
    expect(await drawn('flat')).toEqual({ filled: false, edge: false, tick: 'hidden', width: 18 });
  });
});

test.describe('a list with as many rows as fit', () => {
  // A line of 20 pixels, rows of 20, a line that says how many are left out, and 10 pixels of padding, in a frame of 300.
  const things = (count: number, css = '') =>
    page(
      `html, body { margin: 0; height: 100%; } body { box-sizing: border-box; padding: 10px; } p, li { margin: 0; height: 20px; } ul { margin: 0; padding: 0; list-style: none; } ${css}`,
      `<p>Things</p><div id="box"><ul id="list"></ul></div><p id="more"></p><script>
        let made = 0;
        const more = document.getElementById('more');
        const row = (item, index) => {
          made += 1;
          const li = document.createElement('li');
          li.textContent = item + ':' + index;
          return li;
        };
        const draw = (n) => board.fitRows(document.getElementById('list'), Array.from({ length: n }, (_, i) => i), row, (left) => {
          more.hidden = left === 0;
          more.textContent = '+ ' + left;
        });
        draw(${count});
      </script>`,
    );
  const cover = (browser: Page, html: string) => TileFrame.open(browser, html, { view: 'cover' });
  const shown = (tile: TileFrame) => tile.is('[document.querySelectorAll("li").length, more.hidden ? "" : more.textContent]');

  test('fills the frame, says how many are left out, and follows its height without making a row twice', async ({ page: browser }) => {
    const tile = await cover(browser, things(30));
    // 280 pixels: the line, 12 rows and "+ 18".
    expect(await shown(tile)).toEqual([12, '+ 18']);
    expect(await tile.is('document.querySelector("li:last-child").textContent')).toBe('11:11');
    await tile.resize(200);
    await expect.poll(() => shown(tile)).toEqual([7, '+ 23']);
    await tile.resize(300);
    await expect.poll(() => shown(tile)).toEqual([12, '+ 18']);
    // The row tried and taken off again is kept for the next time.
    expect(await tile.is('made')).toBe(13);
    // Too low for more than one, there is one; folded away, the rows stay as they are.
    await tile.resize(40);
    await expect.poll(() => shown(tile)).toEqual([1, '+ 29']);
    await tile.resize(0);
    await awhile(tile);
    expect(await shown(tile)).toEqual([1, '+ 29']);
  });

  test('shows them all where they fit, also fewer the next time, and says that nothing is left out', async ({ page: browser }) => {
    const tile = await cover(browser, things(13));
    // Without the line for the rest there is room for one more.
    expect(await shown(tile)).toEqual([13, '']);
    await tile.is('draw(2)');
    expect(await shown(tile)).toEqual([2, '']);
    await tile.is('draw(0)');
    await tile.resize(200);
    await awhile(tile);
    expect(await shown(tile)).toEqual([0, '']);
  });

  test("is measured at the board's larger text, also in a part that scrolls", async ({ page: browser }) => {
    for (const css of ['', 'body { display: flex; flex-direction: column; } #box { flex: 1; min-height: 0; overflow-y: auto; }']) {
      const tile = await cover(browser, things(30, css));
      expect(await shown(tile), css).toEqual([12, '+ 18']);
      await tile.tell({ type: 'board:theme', theme: { ...TOKENS.light, zoom: 1.5 } });
      // 200 of the page's own pixels in the frame's 300.
      await expect.poll(() => shown(tile), css).toEqual([7, '+ 23']);
    }
  });

  test('gets three rows where nobody sees it', async ({ page: browser }) => {
    expect(await shown(await cover(browser, things(30, '#box { display: none; }')))).toEqual([3, '+ 27']);
  });
});

test.describe('the look a tile is drawn in', () => {
  const look = '@layer board { .t-chip { border-radius: 5px; } }';
  const chips = page('.own { border-radius: 2px; }', `<span class="t-chip">3</span><span class="t-chip own">4</span><span id="word" style="font: 40px 'Example Mono', serif">iiiiWWWW</span>`);
  const corners = (tile: TileFrame) => tile.styles(['.t-chip', 'border-radius'], ['.own', 'border-radius']);

  test("comes after the base and before the tile's own rules, and goes with the next look", async ({ page: browser }) => {
    const tile = await TileFrame.open(browser, chips, { look });
    expect(await corners(tile)).toEqual(['5px', '2px']);
    await tile.tell({ type: 'board:theme', theme: TOKENS.dark, look: '@layer board { .t-chip { border-radius: 0; } }' });
    expect(await corners(tile)).toEqual(['0px', '2px']);
    // An older page of the board says nothing of a look: the tile keeps the one it has.
    await tile.tell({ type: 'board:theme', theme: { ...TOKENS.dark, fg: '#123456' } });
    expect(await tile.styles(['html', '--board-fg'])).toEqual(['#123456']);
    expect(await corners(tile)).toEqual(['0px', '2px']);
    await tile.tell({ type: 'board:theme', theme: TOKENS.light, look: '' });
    expect(await corners(tile)).toEqual(['999px', '2px']);
  });

  test('brings its fonts as bytes, since the tile may load them from nowhere; without them, or with a broken one, the next font shows', async ({ page: browser }) => {
    const width = (tile: TileFrame) => tile.is<number>('document.getElementById("word").offsetWidth');
    const bring = (tile: TileFrame, bytes: Uint8Array) =>
      tile.page.evaluate(`tell({ type: 'board:fonts', fonts: [{ family: 'Example Mono', weight: '100 800', data: Uint8Array.from(atob('${Buffer.from(bytes).toString('base64')}'), (c) => c.charCodeAt(0)).buffer }] })`);
    const broken = await TileFrame.open(browser, chips);
    const without = await width(broken);
    await bring(broken, new Uint8Array([1, 2, 3]));
    await broken.tell({ type: 'board:theme', theme: TOKENS.dark, look });
    expect(await corners(broken)).toEqual(['5px', '2px']);
    expect(await width(broken)).toBe(without);
    const tile = await TileFrame.open(browser, chips);
    await bring(tile, fs.readFileSync(new URL('../../shell/src/fonts/jetbrains-mono-latin.woff2', import.meta.url)));
    // A fixed width for every letter: 8 of 24 pixels.
    await expect.poll(() => width(tile)).toBe(192);
    expect(without).not.toBe(192);
  });
});

test.describe('the view a tile is shown in', () => {
  // The tile's own rule shows both parts as flex; the base still hides one of them.
  const seen = '<script>const seen = document.documentElement.getAttribute("data-view");</script>';
  const both = page('.t-detail, .t-cover { display: flex; }', `${seen}<form class="t-detail"><input></form><p class="t-cover">+ 10 more</p>`);
  const parts = (tile: TileFrame) => tile.styles(['.t-detail', 'display'], ['.t-cover', 'display']);

  test("is there before the tile's own script runs: the cover leaves out what is for the opened tile, and the opened tile what is for the cover", async ({ page: browser }) => {
    const cover = await TileFrame.open(browser, both, { view: 'cover' });
    expect(await parts(cover)).toEqual(['none', 'flex']);
    expect(await cover.is('seen')).toBe('cover');
    expect(await parts(await TileFrame.open(browser, both, { view: 'open' }))).toEqual(['flex', 'none']);
  });

  test('is none where the board tells none, or something else: both parts show', async ({ page: browser }) => {
    for (const view of [undefined, 'large']) {
      const tile = await TileFrame.open(browser, both, { view });
      expect(await tile.is('seen')).toBeNull();
      expect(await parts(tile)).toEqual(['flex', 'flex']);
    }
  });

  test("puts an opened tile's empty state in the upper third, and a cover's in the middle", async ({ page: browser }) => {
    const empty = page(
      'html, body { height: 100%; margin: 0; } body { display: flex; flex-direction: column; }',
      '<div class="t-empty"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/></svg><strong>No birthdays yet</strong><span>Add the first one.</span></div>',
    );
    const where = (tile: TileFrame) =>
      tile.is<{ top: number; middle: number; icon: number }>(`(() => {
        const { top, height } = document.querySelector('.t-empty').getBoundingClientRect();
        return { top, middle: top + height / 2, icon: document.querySelector('.t-empty svg').getBoundingClientRect().width };
      })()`);
    const open = await TileFrame.open(browser, empty, { view: 'open' });
    const opened = await where(open);
    // 15vh of the frame's 300 pixels.
    expect(opened.top).toBeCloseTo(45, 0);
    expect(opened.middle).toBeLessThan(100);
    expect(opened.icon).toBe(48);
    expect(await open.styles(['.t-empty', 'max-width'])).toEqual(['416px']);
    const cover = await where(await TileFrame.open(browser, empty, { view: 'cover' }));
    expect(Math.abs(cover.middle - 150)).toBeLessThan(15);
    expect(cover.icon).toBe(34);
  });
});

test.describe('a cover on a slow device', () => {
  /** A dot that pulses for ever and a card that comes in, both by CSS; a halo of an SVG's own; a curve and a number that scripts draw again and again. */
  const restless = page(
    `@keyframes pulse { to { opacity: 0; } } @keyframes enter { from { opacity: 0; } to { opacity: 0.8; } }
    #dot { animation: pulse 1s infinite alternate !important; } #card { animation: enter 60s forwards; } #bar { width: 10px; transition: width 60s; }`,
    `<i id="dot">.</i><p id="card">Card</p><p id="bar"></p>
    <svg><circle id="halo" r="4"><animate attributeName="r" values="4;9" dur="1s" repeatCount="indefinite"/></circle>
      <rect id="line" width="10" height="1"><animate attributeName="width" from="10" to="100" dur="60s" fill="freeze"/></rect></svg>
    <script>
      const ran = { frames: 0, ticks: 0, slowTicks: 0 };
      const draw = () => { ran.frames++; requestAnimationFrame(draw); };
      draw();
      setInterval((by) => { ran.ticks += by; }, 20, 1);
      setInterval(() => { ran.slowTicks++; }, 500);
      const never = requestAnimationFrame(() => { ran.cancelled = true; });
      cancelAnimationFrame(never);
      const swing = document.getElementById('card').animate({ rotate: ['0deg', '5deg'] }, { duration: 1000, iterations: Infinity });
      const arrival = document.getElementById('card').animate({ left: ['0px', '50px'] }, { duration: 60000, fill: 'forwards' });
    </script>`,
  );
  const running = `document.getAnimations().filter((animation) => animation.playState === 'running').length`;
  /** How often the scripts drew in this time. */
  const during = async (tile: TileFrame, ms: number) => {
    const before = await tile.is<Record<string, number>>('({ ...ran })');
    await tile.page.waitForTimeout(ms);
    const after = await tile.is<Record<string, number>>('({ ...ran })');
    return { frames: after.frames! - before.frames!, ticks: after.ticks! - before.ticks!, slowTicks: after.slowTicks! - before.slowTicks! };
  };
  const atRest = (tile: TileFrame) => expect.poll(async () => (await during(tile, 400)).frames, { timeout: 10_000 }).toBeLessThanOrEqual(1);

  test('stands still: what moves by itself is where its motion ends, and what a script draws again and again goes on once a second', async ({ page: browser }) => {
    const tile = await TileFrame.open(browser, restless, { view: 'cover&still', answer: init() });
    expect(await tile.is('document.documentElement.dataset.view')).toBe('cover');
    await expect.poll(() => tile.is(running)).toBe(0);
    expect(await tile.is(`getComputedStyle(document.getElementById('card')).opacity`)).toBe('0.8');
    expect(await tile.is(`getComputedStyle(document.getElementById('card')).left`)).toBe('50px');
    expect(await tile.is(`[swing.playState, arrival.playState]`)).toEqual(['paused', 'finished']);
    expect(await tile.is(`document.querySelector('svg').animationsPaused()`)).toBe(true);
    expect(await tile.is(`document.getElementById('line').width.animVal.value`)).toBe(100);
    await tile.is(`document.getElementById('bar').style.width = '90px'`);
    await expect.poll(() => tile.is(`document.getElementById('bar').offsetWidth`)).toBe(90);

    await atRest(tile);
    const quiet = await during(tile, 2500);
    expect(quiet.frames).toBeGreaterThanOrEqual(1);
    expect(quiet.frames).toBeLessThanOrEqual(4);
    expect(quiet.ticks).toBeGreaterThanOrEqual(1);
    expect(quiet.ticks).toBeLessThanOrEqual(4);
    expect(quiet.slowTicks).toBeGreaterThanOrEqual(4);
    expect(await tile.is('ran.cancelled')).toBeUndefined();
  });

  test('draws at full speed for a moment when its data changed or somebody pressed something in it', async ({ page: browser }) => {
    const tile = await TileFrame.open(browser, restless, { view: 'cover&still', answer: init() });
    await atRest(tile);
    await tile.tell({ type: 'board:data', data: { price: 2 }, updatedAt: '2026-12-25T10:00:00.000Z' });
    expect((await during(tile, 500)).frames).toBeGreaterThan(5);
    await atRest(tile);
    await tile.frame.locator('#card').click();
    expect((await during(tile, 500)).frames).toBeGreaterThan(5);
  });

  test('moves as its page says everywhere else', async ({ page: browser }) => {
    for (const view of ['cover', 'open', 'open&still']) {
      const tile = await TileFrame.open(browser, restless, { view, answer: init() });
      expect(await tile.is(running), view).toBeGreaterThanOrEqual(4);
      expect(await tile.is(`document.querySelector('svg').animationsPaused()`), view).toBe(false);
      await browser.waitForTimeout(3200);
      expect((await during(tile, 500)).frames, view).toBeGreaterThan(5);
    }
  });
});

test.describe('a press on a cover', () => {
  // A free spot, a button, a field, an element the page listens to, one marked, and a listener on the body, which hears them all.
  const cover = (onBody = '') =>
    page(
      'body { margin: 0; } div, p { height: 30px; margin: 0; }',
      `<p id="free" class="t-cover">12 words to learn</p><button id="button">Start</button><input id="field">
      <div id="listened"><span id="inside">card</span></div><div id="marked" data-no-open><span id="deep">chart</span></div><p id="last">.</p>
      <script>
        document.getElementById('listened').addEventListener('click', () => {});
        document.body.addEventListener('click', (event) => { ${onBody} });
      </script>`,
    );
  /** Which of these the board is asked to open the tile for. */
  async function opens(tile: TileFrame, ids: string[], modifiers: 'Shift'[] = []): Promise<string[]> {
    const pressed: string[] = [];
    for (const id of ids) {
      const before = (await tile.said('board:open')).length;
      await tile.frame.click(`#${id}`, { modifiers });
      await tile.page.waitForTimeout(80);
      if ((await tile.said('board:open')).length > before) pressed.push(id);
    }
    return pressed;
  }

  test('asks the board to open the tile on a free spot only, and shows the pointer there', async ({ page: browser }) => {
    const tile = await TileFrame.open(browser, cover(), { view: 'cover' });
    expect(await opens(tile, ['free', 'button', 'field', 'listened', 'inside', 'marked', 'deep', 'last'])).toEqual(['free', 'last']);
    expect(await tile.styles(['#free', 'cursor'], ['#field', 'cursor'], ['#deep', 'cursor'])).toEqual(['pointer', 'auto', 'auto']);
    // With a key held, a press is for something else.
    expect(await opens(tile, ['free'], ['Shift'])).toEqual([]);
  });

  test('asks it also where nothing is marked for the cover, and never where the tile is opened or its page took the press', async ({ page: browser }) => {
    const plain = await TileFrame.open(browser, cover().replace(' class="t-cover"', ''), { view: 'cover' });
    expect(await opens(plain, ['free', 'button'])).toEqual(['free']);
    expect(await plain.styles(['#free', 'cursor'])).toEqual(['pointer']);
    expect(await opens(await TileFrame.open(browser, cover(), { view: 'open' }), ['last'])).toEqual([]);
    expect(await opens(await TileFrame.open(browser, cover('event.preventDefault();'), { view: 'cover' }), ['free'])).toEqual([]);
  });
});

test.describe('a tile that has nothing to show', () => {
  const empties = async (tile: TileFrame) => (await tile.said('board:empty')).map((message) => message.empty as boolean);

  test('tells the board once its first data was handled, then at every change and only then', async ({ page: browser }) => {
    // A list that says so where it draws its empty state, as the starters do.
    const list = page('', `<script>board.onData((data) => { document.body.classList.toggle('is-empty', !data?.items?.length); });</script>`);
    const tile = await TileFrame.open(browser, list, { view: 'cover' });
    const items = (n: number, ...all: string[]) => ({ type: 'board:data', data: { items: all }, updatedAt: `t${n}`, by: null, byMe: false });
    // Nothing before its data: what the page is before is no report.
    await awhile(tile);
    expect(await empties(tile)).toEqual([]);
    await tile.tell(init());
    await expect.poll(() => empties(tile)).toEqual([true]);
    await tile.tell(items(2, 'milk'));
    await expect.poll(() => empties(tile)).toEqual([true, false]);
    // More of the same, another class, another size: nothing to tell.
    await tile.tell(items(3, 'milk', 'bread'));
    await tile.is('document.body.classList.add("read-only")');
    await tile.resize(30);
    await awhile(tile);
    expect(await empties(tile)).toEqual([true, false]);
    await tile.tell(items(4));
    await expect.poll(() => empties(tile)).toEqual([true, false, true]);
  });

  test('is one whose page says so: any other says once that it is not empty', async ({ page: browser }) => {
    const tile = await TileFrame.open(browser, page('', '<p>12</p>'), { view: 'cover', answer: init() });
    await expect.poll(() => empties(tile)).toEqual([false]);
    await awhile(tile);
    expect(await empties(tile)).toEqual([false]);
  });
});

test.describe('the band a cover draws in', () => {
  /** A cover without a margin and with a padding of 10 pixels, in a frame of 400 by 300. */
  const drawn = (css: string, body: string) => page(`html, body { margin: 0; height: 100%; } body { box-sizing: border-box; padding: 10px; } ${css}`, body);
  const shown = (browser: Page, html: string, more: TileOptions = {}) => TileFrame.open(browser, html, { view: 'cover', answer: init(), ...more });
  /** What the tile said last of where it draws. */
  const band = async (tile: TileFrame) => {
    const said = (await tile.said('board:extent')).at(-1);
    return said ? { top: said.top as number, bottom: said.bottom as number, more: said.more as boolean } : null;
  };
  const WHOLE = { top: 0, bottom: 300, more: false };
  const LINE = 'p { margin: 0; height: 20px; background: #ddd; }';

  test("is what is painted, with the body's padding, and nothing of what is hidden", async ({ page: browser }) => {
    const tile = await shown(
      browser,
      drawn(
        `${LINE} .gone { display: none; } .unseen { visibility: hidden; } .clear { opacity: 0; }`,
        '<p></p><p></p><div class="gone"><p>a</p><p>b</p><p>c</p></div><p class="unseen">x</p><p class="clear">y</p><div style="height: 200px"></div>',
      ),
    );
    // Two painted lines, 10 to 50. An empty box, a hidden or a clear line count for nothing.
    await expect.poll(() => band(tile)).toEqual({ top: 0, bottom: 60, more: false });
  });

  test('is as high as the lines of a text, wherever its box ends', async ({ page: browser }) => {
    const tile = await shown(browser, drawn('p { margin: 40px 0 0; height: 200px; font-size: 20px; line-height: 30px; }', '<p>Words</p>'));
    await expect.poll(() => band(tile)).not.toBeNull();
    const { top, bottom } = (await band(tile))!;
    expect(Math.abs(top - 40)).toBeLessThanOrEqual(1);
    expect(Math.abs(bottom - 90)).toBeLessThanOrEqual(1);
  });

  test('moves with a centred figure, and grows when a picture arrives late', async ({ page: browser }) => {
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    await browser.route(`${TILES}/f/late.svg`, async (route) => {
      await arrived;
      await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="60"></svg>' });
    });
    const css = 'body { display: flex; flex-direction: column; justify-content: center; } p { height: 50px; margin: 0; background: #ddd; } img { display: block; align-self: flex-start; }';
    const tile = await shown(browser, drawn(css, '<p></p><img id="late" alt="">'));
    // The figure alone, in the middle of the 300 pixels: 125 to 175.
    const alone = { top: 115, bottom: 185, more: false };
    await expect.poll(() => band(tile)).toEqual(alone);
    await tile.is(`(document.getElementById('late').src = '${TILES}/f/late.svg', null)`);
    await awhile(tile);
    expect(await band(tile)).toEqual(alone);
    arrive();
    // Figure and picture, 110 high.
    await expect.poll(() => band(tile)).toEqual({ top: 85, bottom: 215, more: false });
  });

  const rows = (n: number) => Array.from({ length: n }, (_, i) => `<li>row ${i}</li>`).join('');
  for (const [what, html] of [
    ['a chart that fills it', drawn(`body { display: flex; flex-direction: column; } ${LINE} canvas { flex: 1; min-height: 0; width: 100%; }`, '<p></p><canvas></canvas>')],
    // Its own cut, so there is not more.
    ['a list that scrolls in its room', drawn('body { display: flex; flex-direction: column; } ul { flex: 1; min-height: 0; overflow-y: auto; margin: 0; } li { height: 20px; background: #ddd; }', `<ul>${rows(30)}</ul>`)],
    ['a page that asks for it', drawn('', '<p style="margin: 0">One line</p>').replace('<body>', '<body class="t-fill">')],
    ['a page of more than 3,000 elements', drawn(`${LINE} i { display: block; height: 0; }`, `<p></p>${'<i></i>'.repeat(3100)}`)],
  ] as const) {
    test(`is the whole frame for ${what}`, async ({ page: browser }) => {
      const tile = await shown(browser, html);
      await expect.poll(() => band(tile)).toEqual(WHOLE);
    });
  }

  test('says that there is more below the frame, and follows a change of the page', async ({ page: browser }) => {
    const tile = await shown(browser, drawn('ul { margin: 0; padding: 0; list-style: none; } li { height: 20px; background: #ddd; }', `<ul>${rows(20)}</ul>`));
    await expect.poll(() => band(tile)).toEqual({ ...WHOLE, more: true });
    await tile.is('document.querySelectorAll("li").forEach((li, i) => { if (i >= 3) li.remove(); })');
    await expect.poll(() => band(tile)).toEqual({ top: 0, bottom: 80, more: false });
    const said = (await tile.said('board:extent')).length;
    await tile.is('document.querySelector("ul").setAttribute("data-x", "1")');
    await awhile(tile);
    expect(await tile.said('board:extent')).toHaveLength(said);
  });

  test("is in the frame's pixels at the board's larger text", async ({ page: browser }) => {
    // One and a half times: the 20 pixels of a line are 30, the padding 15.
    const tile = await shown(browser, drawn(LINE, '<p></p>'), { answer: init({ theme: { ...TOKENS.light, zoom: 1.5 } }) });
    await expect.poll(() => band(tile)).toEqual({ top: 0, bottom: 60, more: false });
  });

  test('is told of an opened tile only where its board asks for it, as the page of a public link does', async ({ page: browser }) => {
    const open = await shown(browser, drawn(LINE, '<p></p>'), { view: 'open' });
    await open.hears('board:empty');
    await awhile(open);
    expect(await open.said('board:extent')).toEqual([]);
    const fits = await shown(browser, drawn(LINE, '<p></p>'), { view: 'open', answer: init({ fit: true }) });
    await expect.poll(() => band(fits)).toEqual({ top: 0, bottom: 40, more: false });
  });

  test('is cut in a frame of one line whose page has no form that fits there, and never in a higher one', async ({ page: browser }) => {
    const css = 'body { padding: 0; } p { margin: 0; line-height: 20px; } @media (max-height: 100px) { .more { display: none; } }';
    const lines = (n: number, attributes = '') => `<p${attributes}>line</p>`.repeat(n);
    const cut = async (html: string, height = 54) => (await (await shown(browser, html, { height })).hears('board:extent')).cut as boolean;
    expect(await cut(drawn(css, `<p>12 things</p>${lines(5, ' class="more"')}`))).toBe(false);
    expect(await cut(drawn(css, lines(5)))).toBe(true);
    // One line of a longer text shows, by the page's own clamp: that is a form of one line.
    expect(await cut(drawn(`${css} div { height: 20px; overflow: hidden; }`, `<div>${lines(5)}</div>`))).toBe(false);
    // Nothing drawn says nothing; a tile that fills its frame is asked too.
    expect(await cut(drawn(css, ''))).toBe(true);
    expect(await cut(drawn(css, lines(5)).replace('<body>', '<body class="t-fill">'))).toBe(true);
    expect(await cut(drawn(css, lines(30)), 300)).toBe(false);
  });
});
