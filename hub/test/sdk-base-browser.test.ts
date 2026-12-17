// The base every tile gets from the SDK, in a browser: a tile's page served as the tiles' origin
// serves it (the SDK put in, the same policy), framed by a page of the board's origin. Without
// Playwright's Chromium it is skipped.

import { chromium, type Browser, type Frame } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { injectSdk, sdkScriptTag } from '../src/sdk.ts';
import { DEFAULT_THEME, themeTokenSet } from '../src/shared/theme.ts';
import { widgetCsp } from '../src/widget-server.ts';

const BOARD = 'http://board.test';
const TILES = 'http://tiles.test';
const tokens = themeTokenSet(DEFAULT_THEME);

let browser: Browser | null = null;

beforeAll(async () => {
  browser = await chromium.launch().catch(() => null);
});

afterAll(async () => {
  await browser?.close();
});

/** The frame of a tile whose page is `html`, as the board shows it, in `view` when one is told. */
async function tile(html: string, view?: string): Promise<Frame> {
  const page = await browser!.newPage();
  const hash = view ? `#view=${view}` : '';
  await page.route(`${BOARD}/`, (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><iframe src="${TILES}/w/plain${hash}" sandbox="allow-scripts allow-forms" width="400" height="300"></iframe>` }));
  await page.route(`${TILES}/w/plain`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      headers: { 'Content-Security-Policy': widgetCsp(BOARD, TILES) },
      body: injectSdk(html, sdkScriptTag({ name: 'plain', shellOrigin: BOARD, theme: tokens })),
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
