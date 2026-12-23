// The base every tile gets from the SDK, in a browser: a tile's page served as the tiles' origin
// serves it (the SDK put in, the same policy), framed by a page of the board's origin. Without
// Playwright's Chromium it is skipped.

import fs from 'node:fs';
import { chromium, type Browser, type Frame } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { injectSdk, sdkScriptTag } from '../src/sdk.ts';
import { themeBase, themeTokenSet } from '../src/shared/theme.ts';
import { widgetCsp } from '../src/widget-server.ts';

const BOARD = 'http://board.test';
const TILES = 'http://tiles.test';
// A style that draws nothing of its own in the tiles: what shows is the base.
const tokens = themeTokenSet(themeBase('calm'));

let browser: Browser | null = null;

beforeAll(async () => {
  browser = await chromium.launch().catch(() => null);
});

afterAll(async () => {
  await browser?.close();
});

/** The frame of a tile whose page is `html`, as the board shows it, in `view` when one is told. */
async function tile(html: string, view?: string, look?: string): Promise<Frame> {
  const page = await browser!.newPage();
  const hash = view ? `#view=${view}` : '';
  await page.route(`${BOARD}/`, (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><iframe src="${TILES}/w/plain${hash}" sandbox="allow-scripts allow-forms" width="400" height="300"></iframe>` }));
  await page.route(`${TILES}/w/plain`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      headers: { 'Content-Security-Policy': widgetCsp(BOARD, TILES) },
      body: injectSdk(html, sdkScriptTag({ name: 'plain', shellOrigin: BOARD, theme: tokens }).replace('({"name":"plain"', `({${look ? `"look":${JSON.stringify(look)},` : ''}"name":"plain"`)),
    }),
  );
  await page.goto(`${BOARD}/`);
  const frame = page.frames().find((f) => f.url() === `${TILES}/w/plain${hash}`)!;
  await frame.waitForSelector('#ready', { state: 'attached' });
  return frame;
}

/** Computed values in the frame, one per [selector, property]; a custom property as it is set. */
function computed(frame: Frame, pairs: Array<[string, string]>): Promise<string[]> {
  return frame.evaluate(`(${JSON.stringify(pairs)}).map(([s, p]) => getComputedStyle(document.querySelector(s)).getPropertyValue(p).trim())`) as Promise<string[]>;
}

describe('the base a tile gets', () => {
  it('arrives through the policy: the board\'s type, colours and tabular figures on a tile without CSS, the variables and the parts', async (ctx) => {
    if (!browser) return ctx.skip();
    const frame = await tile('<!doctype html><html><head><meta charset="utf-8"></head><body><p>1,111</p><button class="t-button t-primary">Save</button><p id="ready"></p></body></html>');
    const [size, family, color, figures, scale, accent, background, radius] = await computed(frame, [
      ['body', 'font-size'],
      ['body', 'font-family'],
      ['body', 'color'],
      ['p', 'font-variant-numeric'],
      ['html', '--t-xl'],
      ['html', '--board-accent'],
      ['button', 'background-color'],
      ['button', 'border-radius'],
    ]);
    const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
    expect(await frame.evaluate('document.head.firstElementChild.hasAttribute("data-board-base")')).toBe(true);
    expect(size).toBe('13px');
    // The board's stack (Chromium writes some of its names its own way): its first font.
    const firstFont = (stack: string) => stack.split(',')[0]!.replace(/["'\s]/g, '');
    expect(firstFont(family!)).toBe(firstFont(tokens.light.font));
    expect(color).toBe(rgb(tokens.light.fg));
    expect(figures).toBe('tabular-nums');
    expect(scale).toBe('18px');
    expect(accent).toBe(tokens.light.accent);
    expect([background, radius]).toEqual([rgb(tokens.light.accent), '999px']);
    await frame.page().close();
  });

  it('loses to every rule the tile writes itself, layered or not', async (ctx) => {
    if (!browser) return ctx.skip();
    const frame = await tile(
      '<!doctype html><html><head><meta charset="utf-8"><style>@layer own { .t-chip { font-size: 20px; } } body { font-size: 15px; } .t-button { border-radius: 2px; }</style></head>' +
        '<body><span class="t-chip">3</span><button class="t-button">Go</button><p id="ready"></p></body></html>',
    );
    expect(await computed(frame, [['body', 'font-size'], ['.t-chip', 'font-size'], ['.t-button', 'border-radius']])).toEqual(['15px', '20px', '2px']);
    await frame.page().close();
  });
});

describe('a box to tick', () => {
  it('shows its tick by aria-checked or aria-pressed, its own or the button\'s around it, and is flat where it cannot be pressed', async (ctx) => {
    if (!browser) return ctx.skip();
    const frame = await tile(
      '<!doctype html><html><head><meta charset="utf-8"></head><body>' +
        '<button id="open" class="t-check" role="checkbox" aria-checked="false" aria-label="a"></button>' +
        '<button id="done" class="t-check" role="checkbox" aria-checked="true" aria-label="b"></button>' +
        '<button id="row" role="checkbox" aria-checked="true"><span id="in" class="t-check"></span>c</button>' +
        '<button id="flat" class="t-check" aria-pressed="false" aria-label="d" disabled></button><p id="ready"></p></body></html>',
    );
    const drawn = (id: string) =>
      frame.evaluate(`(() => { const e = document.getElementById(${JSON.stringify(id)}); const s = getComputedStyle(e); return [s.backgroundColor !== 'rgba(0, 0, 0, 0)', s.borderTopColor !== 'rgba(0, 0, 0, 0)', getComputedStyle(e, '::before').visibility, e.offsetWidth]; })()`);
    expect(await drawn('open')).toEqual([false, true, 'hidden', 18]);
    expect(await drawn('done')).toEqual([true, true, 'visible', 18]);
    expect(await drawn('in')).toEqual([true, true, 'visible', 18]);
    expect(await drawn('flat')).toEqual([false, false, 'hidden', 18]);
    await frame.page().close();
  });
});

describe('a list on the cover with as many rows as fit (board.fitRows)', () => {
  // A line of 20 pixels, rows of 20, a line that says how many are left out, and 10 pixels of padding, in a frame of 300.
  const page = (count: number, css = '') =>
    `<!doctype html><html><head><meta charset="utf-8"><style>html, body { margin: 0; height: 100%; } body { box-sizing: border-box; padding: 10px; } p, li { margin: 0; height: 20px; } ul { margin: 0; padding: 0; list-style: none; } ${css}</style></head>` +
    '<body><p>Things</p><div id="box"><ul id="list"></ul></div><p id="more"></p><p id="ready" hidden></p><script>' +
    'let made = 0; const more = document.getElementById("more");' +
    `const draw = (n) => board.fitRows(document.getElementById("list"), Array.from({ length: n }, (_, i) => i), (item, index) => { made += 1; const li = document.createElement("li"); li.textContent = item + ":" + index; return li; }, (left) => { more.hidden = left === 0; more.textContent = "+ " + left; });` +
    `draw(${count});</script></body></html>`;
  const shown = (frame: Frame) => frame.evaluate('[document.querySelectorAll("li").length, document.getElementById("more").hidden ? "" : document.getElementById("more").textContent]');
  const sized = (frame: Frame, height: number) => frame.page().evaluate(`document.querySelector('iframe').height = ${height}`);

  it('fills the frame, says how many are left out, and follows the frame\'s height without making a row twice', async (ctx) => {
    if (!browser) return ctx.skip();
    const frame = await tile(page(30), 'cover');
    // 280 pixels: the line, 12 rows and "+ 18".
    expect(await shown(frame)).toEqual([12, '+ 18']);
    expect(await frame.evaluate('document.querySelector("li:last-child").textContent')).toBe('11:11');
    await sized(frame, 200);
    await expect.poll(() => shown(frame)).toEqual([7, '+ 23']);
    await sized(frame, 300);
    await expect.poll(() => shown(frame)).toEqual([12, '+ 18']);
    // The row tried and taken off again is kept for the next time.
    expect(await frame.evaluate('made')).toBe(13);
    // Too low for more than one, there is one; folded away, the rows stay as they are.
    await sized(frame, 40);
    await expect.poll(() => shown(frame)).toEqual([1, '+ 29']);
    await sized(frame, 0);
    await frame.page().waitForTimeout(100);
    expect(await shown(frame)).toEqual([1, '+ 29']);
    await frame.page().close();
  });

  it('shows them all where they fit, fewer items the next time, and says nothing is left out', async (ctx) => {
    if (!browser) return ctx.skip();
    const frame = await tile(page(13), 'cover');
    // Without the line for the rest there is room for one more.
    expect(await shown(frame)).toEqual([13, '']);
    await frame.evaluate('draw(2)');
    expect(await shown(frame)).toEqual([2, '']);
    await frame.evaluate('draw(0)');
    await sized(frame, 200);
    await frame.page().waitForTimeout(100);
    expect(await shown(frame)).toEqual([0, '']);
    await frame.page().close();
  });

  it('measures a list in a part that scrolls, and at the board\'s larger text; a list nobody sees gets three', async (ctx) => {
    if (!browser) return ctx.skip();
    const within = await tile(page(30, 'body { display: flex; flex-direction: column; } #box { flex: 1; min-height: 0; overflow-y: auto; }'), 'cover');
    expect(await shown(within)).toEqual([12, '+ 18']);
    await within.page().evaluate(`document.querySelector('iframe').contentWindow.postMessage(${JSON.stringify({ type: 'board:theme', theme: { ...tokens.light, zoom: 1.5 } })}, '*')`);
    // 200 of the page's own pixels in the frame's 300.
    await expect.poll(() => shown(within)).toEqual([7, '+ 23']);
    await within.page().close();
    // The same where the page itself is as high as the frame.
    const plain = await tile(page(30), 'cover');
    await plain.page().evaluate(`document.querySelector('iframe').contentWindow.postMessage(${JSON.stringify({ type: 'board:theme', theme: { ...tokens.light, zoom: 1.5 } })}, '*')`);
    await expect.poll(() => shown(plain)).toEqual([7, '+ 23']);
    await plain.page().close();
    const unseen = await tile(page(30, '#box { display: none; }'), 'cover');
    expect(await shown(unseen)).toEqual([3, '+ 27']);
    await unseen.page().close();
  });
});

describe('the look a tile is drawn in', () => {
  const page =
    '<!doctype html><html><head><meta charset="utf-8"><style>.own { border-radius: 2px; }</style></head>' +
    '<body><span class="t-chip">3</span><span class="t-chip own">4</span><span id="word" style="font: 40px \'Example Mono\', serif">iiiiWWWW</span><p id="ready"></p></body></html>';
  const look = '@layer board { .t-chip { border-radius: 5px; } }';
  const corners = (frame: Frame) => computed(frame, [['.t-chip', 'border-radius'], ['.own', 'border-radius']]);
  /** What the board's page posts to its frame. */
  const post = (frame: Frame, message: object) => frame.page().evaluate(`document.querySelector('iframe').contentWindow.postMessage(${JSON.stringify(message)}, '*')`);

  it('comes after the base and before the tile\'s own rules, and goes with the next look', async (ctx) => {
    if (!browser) return ctx.skip();
    const frame = await tile(page, undefined, look);
    expect(await corners(frame)).toEqual(['5px', '2px']);
    await post(frame, { type: 'board:theme', theme: tokens.dark, look: '@layer board { .t-chip { border-radius: 0; } }' });
    await expect.poll(() => corners(frame)).toEqual(['0px', '2px']);
    // An older page of the board says nothing of a look: the tile keeps the one it has.
    await post(frame, { type: 'board:theme', theme: { ...tokens.dark, fg: '#123456' } });
    await expect.poll(() => computed(frame, [['html', '--board-fg']])).toEqual(['#123456']);
    expect(await corners(frame)).toEqual(['0px', '2px']);
    await post(frame, { type: 'board:theme', theme: tokens.light, look: '' });
    await expect.poll(() => corners(frame)).toEqual(['999px', '2px']);
    await frame.page().close();
  });

  it('gets its fonts as bytes, which the policy lets it load from nowhere; without them, or with a broken one, the next font shows', async (ctx) => {
    if (!browser) return ctx.skip();
    const width = (frame: Frame) => frame.evaluate('document.getElementById("word").offsetWidth') as Promise<number>;
    const send = (frame: Frame, bytes: number[]) =>
      frame.page().evaluate(
        `document.querySelector('iframe').contentWindow.postMessage({ type: 'board:fonts', fonts: [{ family: 'Example Mono', weight: '100 800', data: new Uint8Array(${JSON.stringify(bytes)}).buffer }] }, '*')`,
      );
    const file = [...fs.readFileSync(new URL('../../shell/src/fonts/jetbrains-mono-latin.woff2', import.meta.url))];

    const frame = await tile(page);
    const without = await width(frame);
    await send(frame, file);
    // A fixed width for every letter: 8 of 24 pixels.
    await expect.poll(() => width(frame)).toBe(192);
    expect(without).not.toBe(192);
    await frame.page().close();

    const other = await tile(page);
    await send(other, [1, 2, 3]);
    await post(other, { type: 'board:theme', theme: tokens.dark, look });
    await expect.poll(() => corners(other)).toEqual(['5px', '2px']);
    expect(await width(other)).toBe(without);
    await other.page().close();
  });
});

describe('the view a tile is shown in', () => {
  // The tile's own rule shows both parts as flex; the base's view still hides one of them.
  const page =
    '<!doctype html><html><head><meta charset="utf-8"><style>.t-detail, .t-cover { display: flex; }</style></head>' +
    '<body><form class="t-detail"><input></form><p class="t-cover">+ 10 more</p><p id="ready"></p></body></html>';
  const shown = (frame: Frame) => computed(frame, [['html', '--none'], ['.t-detail', 'display'], ['.t-cover', 'display']]).then(([, detail, cover]) => [detail, cover]);

  it('as the cover leaves out t-detail, opened leaves out t-cover, and set before the tile\'s own script runs', async (ctx) => {
    if (!browser) return ctx.skip();
    const seen = '<script>document.write(\'<i id="seen">\' + document.documentElement.getAttribute("data-view") + \'</i>\')</script>';
    const cover = await tile(page.replace('<body>', `<body>${seen}`), 'cover');
    expect(await shown(cover)).toEqual(['none', 'flex']);
    expect(await cover.evaluate('document.getElementById("seen").textContent')).toBe('cover');
    await cover.page().close();
    const open = await tile(page, 'open');
    expect(await shown(open)).toEqual(['flex', 'none']);
    await open.page().close();
  });

  it('is none where the board tells none, or something else: both parts show, as on a page without marks', async (ctx) => {
    if (!browser) return ctx.skip();
    for (const view of [undefined, 'large']) {
      const frame = await tile(page, view);
      expect(await frame.evaluate('document.documentElement.hasAttribute("data-view")')).toBe(false);
      expect(await shown(frame)).toEqual(['flex', 'flex']);
      await frame.page().close();
    }
  });

  it('shows an opened empty tile\'s empty state in the upper third, not in the middle; the cover keeps it centred', async (ctx) => {
    if (!browser) return ctx.skip();
    const empty =
      '<!doctype html><html><head><meta charset="utf-8"><style>html, body { height: 100%; margin: 0; } body { display: flex; flex-direction: column; }</style></head>' +
      '<body><div class="t-empty"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/></svg><strong>No birthdays yet</strong><span>Add the first one.</span></div><p id="ready" hidden></p></body></html>';
    /** Where the empty state stands in the 300 pixels high frame: its top, its middle, and its icon's width. */
    const where = (frame: Frame) =>
      frame.evaluate('(() => { const box = document.querySelector(".t-empty").getBoundingClientRect(); return [box.top, box.top + box.height / 2, document.querySelector(".t-empty svg").getBoundingClientRect().width]; })()') as Promise<number[]>;
    const open = await tile(empty, 'open');
    const [top, middle, icon] = await where(open);
    // 15vh of the frame's 300 pixels, and its middle in the upper third.
    expect(top).toBeCloseTo(45, 0);
    expect(middle).toBeLessThan(100);
    expect(icon).toBe(48);
    expect((await computed(open, [['.t-empty', 'max-width']]))[0]).toBe('416px');
    await open.page().close();
    const cover = await tile(empty, 'cover');
    const [, coverMiddle, coverIcon] = await where(cover);
    expect(Math.abs(coverMiddle! - 150)).toBeLessThan(15);
    expect(coverIcon).toBe(34);
    await cover.page().close();
  });
});

describe('a press on a cover', () => {
  // A cover with a free spot, a button, a field, an element the page listens to, one marked, and a row
  // that a listener on the body handles.
  const cover =
    '<!doctype html><html><head><meta charset="utf-8"><style>body { margin: 0; } div, p { height: 30px; margin: 0; }</style></head><body>' +
    '<p id="free" class="t-cover">12 words to learn</p><button id="button">Start</button><input id="field">' +
    '<div id="listened"><span id="inside">card</span></div><div id="marked" data-no-open><span id="deep">chart</span></div><p id="ready"></p>' +
    '<script>document.getElementById("listened").addEventListener("click", function () {}); document.body.addEventListener("click", function () {});</script></body></html>';

  /** The messages the frame sends the board, as the board's page receives them. */
  async function opened(frame: Frame, ids: string[]): Promise<string[]> {
    const page = frame.page();
    await page.evaluate('window.said = []; window.addEventListener("message", (event) => window.said.push(event.data && event.data.type))');
    const pressed: string[] = [];
    for (const id of ids) {
      await page.evaluate('window.said = []');
      await frame.click(`#${id}`);
      await page.waitForTimeout(80);
      if (((await page.evaluate('window.said')) as string[]).includes('board:open')) pressed.push(id);
    }
    return pressed;
  }

  it('asks the board to open the tile on a free spot only, and shows the pointer there', async (ctx) => {
    if (!browser) return ctx.skip();
    const frame = await tile(cover, 'cover');
    expect(await opened(frame, ['free', 'button', 'field', 'listened', 'inside', 'marked', 'deep', 'ready'])).toEqual(['free', 'ready']);
    expect(await computed(frame, [['#free', 'cursor'], ['#field', 'cursor'], ['#deep', 'cursor']])).toEqual(['pointer', 'auto', 'auto']);
    await frame.page().close();
  });

  it('asks it of a page without t-cover or t-detail alike, and nothing of an opened tile or for a press with a modifier or one the page took', async (ctx) => {
    if (!browser) return ctx.skip();
    // A tile with nothing to hide is a tile at rest all the same.
    const plain = await tile(cover.replace(' class="t-cover"', ''), 'cover');
    expect(await opened(plain, ['free', 'button'])).toEqual(['free']);
    expect(await computed(plain, [['#free', 'cursor']])).toEqual(['pointer']);
    await plain.page().close();
    // Opened, the cover's own line is not shown: a press on another free spot.
    const open = await tile(cover, 'open');
    expect(await opened(open, ['ready'])).toEqual([]);
    await open.page().close();
    const taken = await tile(cover.replace('function () {});</script>', 'function (event) { event.preventDefault(); });</script>'), 'cover');
    expect(await opened(taken, ['free'])).toEqual([]);
    await taken.page().close();
    const frame = await tile(cover, 'cover');
    const page = frame.page();
    await page.evaluate('window.said = []; window.addEventListener("message", (event) => window.said.push(event.data && event.data.type))');
    await frame.click('#free', { modifiers: ['Shift'] });
    await page.waitForTimeout(80);
    expect(await page.evaluate('window.said')).not.toContain('board:open');
    await page.close();
  });
});

describe('a page that says it has nothing to show', () => {
  // The board's page answers the tile's hello when asked to (`answer`), sends it new data (`send`) and
  // keeps every message it gets (`said`).
  const board = (theme: unknown) =>
    '<!doctype html><iframe id="tile" src="' +
    `${TILES}/w/plain#view=cover` +
    '" sandbox="allow-scripts allow-forms" width="400" height="300"></iframe><script>' +
    'window.said = []; let tile = null;' +
    'window.addEventListener("message", (event) => { tile = event.source; window.said.push(event.data); });' +
    `window.answer = (data) => tile.postMessage({ type: "board:init", name: "plain", theme: ${JSON.stringify(theme)}, readOnly: false, data, updatedAt: "t1", by: null, byMe: false }, "*");` +
    'let version = 1; window.send = (data) => tile.postMessage({ type: "board:data", data, updatedAt: "t" + ++version, by: null, byMe: false }, "*");' +
    '</script>';
  // A list that sets is-empty where it draws its empty state, as the starters do.
  const list =
    '<!doctype html><html><head><meta charset="utf-8"></head><body><p id="ready"></p><script>' +
    'board.onData((data) => { const items = (data && data.items) || []; document.body.classList.toggle("is-empty", items.length === 0); });' +
    '</script></body></html>';

  async function framed(html: string) {
    const page = await browser!.newPage();
    await page.route(`${BOARD}/`, (route) => route.fulfill({ contentType: 'text/html', body: board(tokens.light) }));
    await page.route(`${TILES}/w/plain`, (route) =>
      route.fulfill({ contentType: 'text/html', headers: { 'Content-Security-Policy': widgetCsp(BOARD, TILES) }, body: injectSdk(html, sdkScriptTag({ name: 'plain', shellOrigin: BOARD, theme: tokens })) }),
    );
    await page.goto(`${BOARD}/`);
    await page.waitForFunction('window.said.some((m) => m && m.type === "board:ready")');
    const empties = async () => ((await page.evaluate('window.said')) as { type: string; empty?: boolean }[]).filter((m) => m.type === 'board:empty').map((m) => m.empty);
    return { page, empties };
  }

  it('tells the board once its first data was handled, then at every change and only then, at any size', async (ctx) => {
    if (!browser) return ctx.skip();
    const { page, empties } = await framed(list);
    // Nothing before its data: the class the page has before is no report.
    await page.waitForTimeout(150);
    expect(await empties()).toEqual([]);
    await page.evaluate('window.answer(null)');
    await expect.poll(empties).toEqual([true]);
    await page.evaluate('window.send({ items: ["milk"] })');
    await expect.poll(empties).toEqual([true, false]);
    // The same again, another class, another size: nothing to tell.
    await page.evaluate('window.send({ items: ["milk", "bread"] })');
    await page.frames()[1]!.evaluate('document.body.classList.add("read-only")');
    await page.evaluate('document.getElementById("tile").height = "30"');
    await page.waitForTimeout(150);
    expect(await empties()).toEqual([true, false]);
    await page.evaluate('window.send({ items: [] })');
    await expect.poll(empties).toEqual([true, false, true]);
    await page.close();
  });

  it('a page that never sets it says once that it is not empty', async (ctx) => {
    if (!browser) return ctx.skip();
    const { page, empties } = await framed('<!doctype html><html><head><meta charset="utf-8"></head><body><p id="ready">12</p></body></html>');
    await page.evaluate('window.answer(null)');
    await expect.poll(empties).toEqual([false]);
    await page.waitForTimeout(150);
    expect(await empties()).toEqual([false]);
    await page.close();
  });
});

describe('the band a cover draws in', () => {
  // A board's page with the tile's frame at 400 by 300, answering its hello at once, keeping what it says.
  const board =
    '<!doctype html><iframe id="tile" src="' +
    `${TILES}/w/plain#view=cover` +
    '" sandbox="allow-scripts allow-forms" width="400" height="300"></iframe><script>' +
    'window.said = [];' +
    'window.addEventListener("message", (event) => { window.said.push(event.data); if (event.data && event.data.type === "board:ready") event.source.postMessage({ type: "board:init", name: "plain", theme: window.theme, readOnly: false, data: null, updatedAt: null, by: null, byMe: false }, "*"); });' +
    '</script>';
  /** A cover whose body has no margin and a padding of 10 pixels, with `css` and `body` of its own. */
  const cover = (css: string, body: string, rootStyle = '') =>
    `<!doctype html><html${rootStyle}><head><meta charset="utf-8"><style>html, body { margin: 0; height: 100%; } body { box-sizing: border-box; padding: 10px; } ${css}</style></head><body>${body}</body></html>`;

  async function framed(html: string, theme: unknown = tokens.light, routes?: (page: import('@playwright/test').Page) => Promise<void>) {
    const page = await browser!.newPage();
    await page.route(`${BOARD}/`, (route) => route.fulfill({ contentType: 'text/html', body: board.replace('<script>', `<script>window.theme = ${JSON.stringify(theme)};`) }));
    await page.route(`${TILES}/w/plain`, (route) =>
      route.fulfill({ contentType: 'text/html', headers: { 'Content-Security-Policy': widgetCsp(BOARD, TILES) }, body: injectSdk(html, sdkScriptTag({ name: 'plain', shellOrigin: BOARD, theme: tokens })) }),
    );
    if (routes) await routes(page);
    await page.goto(`${BOARD}/`);
    const extents = async () => ((await page.evaluate('window.said')) as { type: string; top: number; bottom: number; more: boolean }[]).filter((m) => m.type === 'board:extent');
    const last = async () => {
      const said = (await extents()).at(-1);
      return said ? { top: said.top, bottom: said.bottom, more: said.more } : null;
    };
    const frame = () => page.frames().find((f) => f.url().startsWith(`${TILES}/w/plain`))!;
    return { page, extents, last, frame };
  }

  it('is the text and what is drawn, with the body\'s padding, and nothing of a hidden subtree', async (ctx) => {
    if (!browser) return ctx.skip();
    const { page, last } = await framed(
      cover(
        'p { margin: 0; height: 20px; background: #ddd; } .gone { display: none; } .unseen { visibility: hidden; } .clear { opacity: 0; }',
        '<p></p><p></p><div class="gone"><p>a</p><p>b</p><p>c</p></div><p class="unseen">x</p><p class="clear">y</p><div style="height: 200px"></div>',
      ),
    );
    // The two painted lines: 10..50, and the padding above and below. An empty box, a hidden or clear line count for nothing.
    await expect.poll(last).toEqual({ top: 0, bottom: 60, more: false });
    await page.close();
    // Text without a box of its own counts as far as its lines go (50..80 with a line height of 30), wherever its box ends.
    const text = await framed(cover('p { margin: 40px 0 0; height: 200px; font-size: 20px; line-height: 30px; }', '<p id="t">Words</p>'));
    await expect.poll(text.last).not.toBeNull();
    const band = (await text.last())!;
    expect(Math.abs(band.top - 40)).toBeLessThanOrEqual(1);
    expect(Math.abs(band.bottom - 90)).toBeLessThanOrEqual(1);
    await text.page.close();
  });

  it('moves with a centred figure, and grows when a picture arrives late', async (ctx) => {
    if (!browser) return ctx.skip();
    const html = cover('body { display: flex; flex-direction: column; justify-content: center; } .n { height: 50px; margin: 0; background: #ddd; }', '<p class="n"></p><img id="late" alt="" style="display: block; align-self: flex-start">');
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const { page, last, frame } = await framed(html, tokens.light, async (p) => {
      await p.route(`${TILES}/f/late.svg`, async (route) => {
        await held;
        await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="60"></svg>' });
      });
    });
    // The figure alone, in the middle of the 300 pixels: 125..175, with the padding.
    await expect.poll(last).toEqual({ top: 115, bottom: 185, more: false });
    await frame().evaluate(`document.getElementById("late").src = "${TILES}/f/late.svg"`);
    // Asked for, not there yet: nothing changed.
    await frame().page().waitForTimeout(400);
    expect(await last()).toEqual({ top: 115, bottom: 185, more: false });
    release();
    // Figure and picture: 110 high in the middle, 95..205.
    await expect.poll(last).toEqual({ top: 85, bottom: 215, more: false });
    await page.close();
  });

  it('is the whole frame for a chart that fills it, a list that scrolls in its room, t-fill and a page past 3,000 elements', async (ctx) => {
    if (!browser) return ctx.skip();
    const chart = await framed(cover('body { display: flex; flex-direction: column; } h1 { margin: 0; height: 20px; background: #ddd; } canvas { flex: 1; min-height: 0; width: 100%; }', '<h1></h1><canvas></canvas>'));
    await expect.poll(chart.last).toEqual({ top: 0, bottom: 300, more: false });
    await chart.page.close();
    // A list longer than its box, which scrolls: its own cut, so not more.
    const rows = Array.from({ length: 30 }, (_, i) => `<li>row ${i}</li>`).join('');
    const list = await framed(cover('body { display: flex; flex-direction: column; } ul { flex: 1; min-height: 0; overflow-y: auto; margin: 0; } li { height: 20px; background: #ddd; }', `<ul>${rows}</ul>`));
    await expect.poll(list.last).toEqual({ top: 0, bottom: 300, more: false });
    await list.page.close();
    const fill = await framed(cover('', '<p style="margin: 0">One line</p>').replace('<body>', '<body class="t-fill">'));
    await expect.poll(fill.last).toEqual({ top: 0, bottom: 300, more: false });
    await fill.page.close();
    const many = await framed(cover('i { display: block; height: 0; }', '<p style="margin: 0; height: 20px; background: #ddd"></p>' + '<i></i>'.repeat(3100)));
    await expect.poll(many.last).toEqual({ top: 0, bottom: 300, more: false });
    await many.page.close();
  });

  it('says more where drawn content runs below the frame, and follows a change of the page', async (ctx) => {
    if (!browser) return ctx.skip();
    const rows = Array.from({ length: 20 }, (_, i) => `<li>row ${i}</li>`).join('');
    const { page, last, extents, frame } = await framed(cover('ul { margin: 0; padding: 0; list-style: none; } li { height: 20px; background: #ddd; }', `<ul id="list">${rows}</ul>`));
    await expect.poll(last).toEqual({ top: 0, bottom: 300, more: true });
    await frame().evaluate('document.querySelectorAll("li").forEach((li, i) => i >= 3 && li.remove())');
    await expect.poll(last).toEqual({ top: 0, bottom: 80, more: false });
    // The same again: nothing more to say.
    const count = (await extents()).length;
    await frame().evaluate('document.getElementById("list").setAttribute("data-x", "1")');
    await page.waitForTimeout(400);
    expect((await extents()).length).toBe(count);
    await page.close();
  });

  it('says `cut` in a frame of one line whose page has no form that fits it, and never in a higher one', async (ctx) => {
    if (!browser) return ctx.skip();
    const css = 'body { padding: 0; } p { margin: 0; line-height: 20px; } @media (max-height: 100px) { .more { display: none; } }';
    const oneLine = async (html: string, height = 54) => {
      const { page, extents } = await framed(html, tokens.light, async (p) => {
        await p.route(`${BOARD}/`, (route) => route.fulfill({ contentType: 'text/html', body: board.replace('height="300"', `height="${height}"`).replace('<script>', `<script>window.theme = ${JSON.stringify(tokens.light)};`) }));
      });
      await expect.poll(async () => (await extents()).length).toBeGreaterThan(0);
      const { cut } = (await extents()).at(-1)! as { cut?: boolean };
      await page.close();
      return cut;
    };
    const lines = (n: number, attributes = '') => `<p${attributes}>line</p>`.repeat(n);
    expect(await oneLine(cover(css, `<p>12 things</p>${lines(5, ' class="more"')}`))).toBe(false);
    expect(await oneLine(cover(css, lines(5)))).toBe(true);
    // One line of a longer text shows, by the page's own clamp: that is a form of one line.
    expect(await oneLine(cover(`${css} div { height: 20px; overflow: hidden; }`, `<div>${lines(5)}</div>`))).toBe(false);
    // Nothing drawn says nothing; a tile that fills its frame is asked too.
    expect(await oneLine(cover(css, ''))).toBe(true);
    expect(await oneLine(cover(css, lines(5)).replace('<body>', '<body class="t-fill">'))).toBe(true);
    expect(await oneLine(cover(css, lines(30)), 300)).toBe(false);
  });

  it('agrees with the frame\'s pixels under the board\'s font size (the root\'s zoom), and says nothing of an opened tile unless its page asks (`fit`)', async (ctx) => {
    if (!browser) return ctx.skip();
    // zoom 1.5: the 20 pixels of a line are 30, the padding 15.
    const { page, last } = await framed(cover('p { margin: 0; height: 20px; background: #ddd; }', '<p></p>'), { ...tokens.light, zoom: 1.5 });
    await expect.poll(last).toEqual({ top: 0, bottom: 60, more: false });
    await page.close();
    const opened = (init: string) =>
      framed(cover('p { margin: 0; height: 20px; background: #ddd; }', '<p></p>'), tokens.light, async (p) => {
        await p.route(`${BOARD}/`, (route) => route.fulfill({ contentType: 'text/html', body: board.replace('#view=cover', '#view=open').replace('readOnly: false', init).replace('<script>', `<script>window.theme = ${JSON.stringify(tokens.light)};`) }));
      });
    const open = await opened('readOnly: false');
    await expect.poll(async () => ((await open.page.evaluate('window.said')) as { type: string }[]).some((m) => m.type === 'board:empty')).toBe(true);
    await open.page.waitForTimeout(400);
    expect(await open.extents()).toEqual([]);
    await open.page.close();
    // The page of a public link shows the opened tile as high as what it draws.
    const fits = await opened('readOnly: false, fit: true');
    await expect.poll(fits.last).toEqual({ top: 0, bottom: 40, more: false });
    await fits.page.close();
  });
});
