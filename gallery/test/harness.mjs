// Shows a starter's page as the board would: in a sandboxed frame on an origin of its own, as the
// document that a hub makes of it, with the SDK and the headers (gallery/starters.mjs), and with the
// board's real theme tokens (shell/src/shared/theme.ts). The page
// around the frames is a stand-in for the shell: it answers board:ready with board:init, keeps the
// data and its version, refuses a write whose base is not the stored version (409 `changed`, as
// the hub does), delivers every stored value to every frame of that widget, and records every
// write, every error a frame reports, the lines each frame says for Now, what it says of being empty, and every request that
// tried to leave. It does not check for
// a gesture before a write, as the shell does for someone else's widget: Playwright's
// own calls into a page count as one. The tests check something stronger: a starter that is only
// shown writes nothing at all.
//
// Playwright comes from the repository root. Without its Chromium these tests are skipped.
// They show every starter in the standard look, with its fonts, where a test names no style of its own. `GALLERY_LOOK=terminal`
// before the command takes that look in its place: for whoever builds one (shell/src/shared/looks.ts).

import { readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { STYLE_LOOKS, tileLook } from '../../shell/src/shared/looks.ts';
import { DEFAULT_THEME, themeBase, themeTokenSet } from '../../shell/src/shared/theme.ts';
import { itemChangeOf } from '../../shell/src/rules/item-change.ts';
import { starters, tileeGallery } from '../starters.mjs';

const SHELL_ORIGIN = 'http://shell.test';
// Scripts come from this origin's mirror of the two code hosts, never from a code host; the mirror is
// not served here, so a starter that names a code host's script is a request that tried to leave, and
// its test fails.
const WIDGET_ORIGIN = 'http://widgets.test';

/** The day the tests live on, unless a test says otherwise: a Friday, late in a month. */
export const TODAY = '2026-11-27';
export const NOW = new Date('2026-11-27T09:30:00+01:00');
const TIME_ZONE = 'Europe/Berlin';

// ---------------------------------------------------------------- the starters

const STARTERS = starters({ at: NOW, zone: TIME_ZONE });
export const STARTER_NAMES = Object.keys(STARTERS);

/** A starter's page in a language. */
export const starterPage = (name, lang) => STARTERS[name].pages[lang];
/** The data its preview shows on the tests' day, for the test to change. */
export const starterExample = (name, lang) => structuredClone(STARTERS[name].examples[lang]);
/** The `widget.json` that a take writes. */
export const starterManifest = (name) => JSON.parse(STARTERS[name].files.find((file) => file.path === 'widget.json').content);

// ---------------------------------------------------------------- tile sizes

// The grid of the standard look (shell/src/looks/tilee.css): 12 columns and rows of 88 px, a gap of 6 px, a title
// bar of 40 px (44 px on a touch screen) and no border. A board 1,200 px wide is a window
// of 1,280 px; a phone of 360 px shows one column of 328 px.
const ROW = 88;
const GAP = 6;
const BAR = 40;
const BOARD_WIDTH = 1200;
const PHONE_WIDTH = 328;

/** The frame of a tile w by h on a wide board. */
export function tileFrame({ w, h }) {
  const column = (BOARD_WIDTH - 11 * GAP) / 12;
  return { width: Math.floor(w * column + (w - 1) * GAP), height: h * ROW + (h - 1) * GAP - BAR };
}

/**
 * The sizes and views every starter is checked at: its cover at its own size, at the smallest tile
 * (2 by 1) and at its own height on a phone, as one line (a frame at most 100 px high, as wide as a
 * tile of 3 columns, and a low one as wide as 2), and opened, in the sheet of a wide screen (760 by
 * 840 less its border and bar of 52 px) and on a phone's whole screen.
 */
export function sizesFor(size) {
  return {
    own: { ...tileFrame(size), view: 'cover' },
    smallest: { ...tileFrame({ w: 2, h: 1 }), view: 'cover' },
    'one line': { width: tileFrame({ w: 3, h: 1 }).width, height: 100, view: 'cover' },
    'one low line': { width: tileFrame({ w: 2, h: 1 }).width, height: 36, view: 'cover' },
    phone: { width: PHONE_WIDTH, height: size.h * ROW + (size.h - 1) * GAP - 44, view: 'cover' },
    opened: { width: 758, height: 840 - 52 - 2, view: 'open' },
    'opened on a phone': { width: PHONE_WIDTH + 32, height: 640 - 52, view: 'open' },
  };
}

// ---------------------------------------------------------------- themes

const LOOK = process.env.GALLERY_LOOK ?? DEFAULT_THEME.style;
const LOOK_FONTS = (STYLE_LOOKS[LOOK].fonts ?? []).map(({ family, file, weight }) => ({
  family,
  weight,
  bytes: readFileSync(new URL(`../../shell/src/looks/fonts/${file}`, import.meta.url)).toString('base64'),
}));

/** The size of a tile's text: the SDK's base, or the look's own step. */
export const BASE_SIZE = /--t-m: (\d+px)/.exec(STYLE_LOOKS[LOOK].tile ?? '')?.[1] ?? '13px';

export function themeSet(mode, theme = {}) {
  // The theme's fields over what its style, or the standard look, gives (as validateTheme lays them).
  return themeTokenSet({ ...themeBase(theme.style ?? LOOK), ...theme, mode });
}
export const tokens = (mode, theme = {}) => themeSet(mode, theme)[mode];

// ---------------------------------------------------------------- the stand-in shell

const FAKE_SHELL = String.raw`
window.fakeShell = (() => {
  const frames = new Map();    // name -> { el, cfg, answered }
  const widgets = new Map();   // widget -> { data, updatedAt, by, version }
  // unanswered: writes taken in whose answer is not posted yet (held ones are not taken in).
  const log = { writes: [], errors: [], links: [], refused: 0, stored: 0, unanswered: 0, marks: [], now: [], empty: [], asks: [], graphs: [] };
  let hold = false;
  const queue = [];
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const later = (fn) => setTimeout(fn, 0);
  const stateFor = (f) => {
    const w = widgets.get(f.cfg.widget);
    return { data: clone(w.data), updatedAt: w.updatedAt, by: w.by, byMe: Boolean(w.by && f.cfg.user && w.by.id === f.cfg.user.id) };
  };
  const post = (f, message) => f.el.contentWindow && f.el.contentWindow.postMessage(message, '*');
  // Given only to a frame whose tile knows its people (cfg.people: { list, me, owner }).
  const peopleFor = (f) => (f.cfg.people ? { people: { people: clone(f.cfg.people.list), me: f.cfg.people.me, marks: clone(widgets.get(f.cfg.widget).marks) } } : {});
  // Given only to a frame on a person's own board (cfg.asks: { asks, can }): the open questions, and whether they may ask.
  const asksFor = (f) => (f.cfg.asks ? { asks: clone(f.cfg.asks) } : {});
  const deliver = (widget) => {
    for (const g of frames.values()) if (g.cfg.widget === widget && g.answered) post(g, { type: 'board:data', ...stateFor(g) });
  };

  function add(cfg) {
    if (!widgets.has(cfg.widget)) {
      const has = cfg.data !== undefined && cfg.data !== null;
      widgets.set(cfg.widget, { data: has ? clone(cfg.data) : null, updatedAt: has ? 't0' : null, by: cfg.by || null, version: 0, marks: {} });
    }
    const el = document.createElement('iframe');
    el.name = cfg.name;
    el.title = cfg.title || cfg.name;
    el.setAttribute('sandbox', 'allow-scripts allow-forms');
    el.referrerPolicy = 'no-referrer';
    el.style.cssText = 'display:block;border:0;width:' + cfg.width + 'px;height:' + cfg.height + 'px;background:transparent';
    el.src = cfg.url;
    (cfg.into ? document.querySelector(cfg.into) : document.body).append(el);
    frames.set(cfg.name, { el, cfg, answered: false, versions: new Map() });
  }

  function store(f, m) {
    const w = widgets.get(f.cfg.widget);
    // A write made of an earlier one of the same frame goes on top of that one's version.
    const base = f.versions.get(m.after) ?? (m.base === '' ? null : m.base ?? null);
    if ('base' in m && base !== w.updatedAt) {
      log.refused++;
      log.unanswered++;
      const s = stateFor(f);
      later(() => { post(f, { type: 'board:set-data-result', id: m.id, ok: false, error: 'changed', code: 'changed', ...s }); log.unanswered--; });
      return;
    }
    w.version++;
    log.stored++;
    log.unanswered++;
    w.data = clone(m.data);
    w.updatedAt = 't' + w.version;
    w.by = f.cfg.user || null;
    const updatedAt = w.updatedAt;
    f.versions.set(m.id, updatedAt);
    later(() => {
      deliver(f.cfg.widget);
      later(() => { post(f, { type: 'board:set-data-result', id: m.id, ok: true, updatedAt }); log.unanswered--; });
    });
  }

  window.addEventListener('message', (event) => {
    const f = [...frames.values()].find((x) => x.el.contentWindow === event.source);
    const m = event.data;
    if (!f || !m || typeof m.type !== 'string') return;
    switch (m.type) {
      case 'board:ready':
        if (f.answered) return;
        f.answered = true;
        post(f, { type: 'board:init', name: f.cfg.widget, theme: f.cfg.theme, readOnly: Boolean(f.cfg.readOnly), ...stateFor(f), ...peopleFor(f), ...asksFor(f), ...(f.cfg.graph ? { graph: true } : {}) });
        break;
      // The page's graph in the tile's place (cfg.graph: this frame has it), only right after a press on this frame.
      case 'board:graph': {
        const pressed = navigator.userActivation && navigator.userActivation.isActive && document.activeElement === f.el;
        const code = !f.cfg.graph ? 'not_here' : !pressed ? 'no_press' : null;
        log.graphs.push({ frame: f.cfg.name, note: m.note, refused: code });
        later(() => post(f, { type: 'board:graph-result', id: m.id, ...(code ? { ok: false, error: code, code } : { ok: true }) }));
        break;
      }
      // What a tile wants to ask, only right after a press on this frame: the page opens its window and asks nobody yet.
      case 'board:ask': {
        const pressed = navigator.userActivation && navigator.userActivation.isActive && document.activeElement === f.el;
        const code = !f.cfg.asks || !f.cfg.asks.can ? 'not_here' : !pressed ? 'no_press' : null;
        log.asks.push({ frame: f.cfg.name, request: clone(m.request), refused: code });
        later(() => post(f, { type: 'board:ask-result', id: m.id, ...(code ? { ok: false, error: code, code } : { ok: true }) }));
        break;
      }
      // A mark of the person looking, only right after their press on this frame.
      case 'board:mark': {
        const w = widgets.get(f.cfg.widget);
        const answer = (result) => later(() => post(f, { type: 'board:mark-result', id: m.id, ...result }));
        log.marks.push({ frame: f.cfg.name, key: m.key, clear: m.clear || null });
        if (!f.cfg.people) { answer({ ok: false, error: 'no people', code: 'no_people' }); break; }
        const pressed = navigator.userActivation && navigator.userActivation.isActive && document.activeElement === f.el;
        if (!pressed) { answer({ ok: false, error: 'no press', code: 'no_press' }); break; }
        const me = f.cfg.people.list.find((p) => p.id === f.cfg.people.me);
        if (m.keys) {
          // Several keys cleared as one change: everyone's (the owner's), or one's own.
          if (m.clear === 'all' && !f.cfg.people.owner) { answer({ ok: false, error: 'not the owner', code: 'not_owner' }); break; }
          const keys = {};
          for (const key of m.keys) {
            const rest = m.clear === 'all' ? [] : (w.marks[key] || []).filter((x) => !me || x.by.id !== me.id);
            if (rest.length > 0) w.marks[key] = rest;
            else delete w.marks[key];
            keys[key] = clone(w.marks[key] || []);
          }
          answer({ ok: true, marks: keys[m.key] || [], keys });
          for (const g of frames.values()) if (g.cfg.widget === f.cfg.widget && g.answered && g.cfg.people) for (const key of m.keys) post(g, { type: 'board:marks', key, marks: keys[key] });
          break;
        }
        if (m.clear === 'all') {
          if (!f.cfg.people.owner) { answer({ ok: false, error: 'not the owner', code: 'not_owner' }); break; }
          delete w.marks[m.key];
        } else {
          if (!me) { answer({ ok: false, error: 'unnamed', code: 'unnamed' }); break; }
          const rest = (w.marks[m.key] || []).filter((x) => x.by.id !== me.id);
          if (m.clear !== 'mine') rest.push({ by: { id: me.id, name: me.name }, value: clone(m.value), at: new Date().toISOString() });
          if (rest.length > 0) w.marks[m.key] = rest;
          else delete w.marks[m.key];
        }
        const marks = clone(w.marks[m.key] || []);
        answer({ ok: true, marks });
        for (const g of frames.values()) if (g.cfg.widget === f.cfg.widget && g.answered && g.cfg.people) post(g, { type: 'board:marks', key: m.key, marks });
        break;
      }
      case 'board:set-data': {
        const entry = { frame: f.cfg.name, data: clone(m.data), hasBase: 'base' in m, base: m.base };
        log.writes.push(entry);
        if (f.cfg.readOnly) {
          post(f, { type: 'board:set-data-result', id: m.id, ok: false, error: 'This widget is read-only here.' });
          break;
        }
        if (f.cfg.failNext) {
          const message = f.cfg.failNext;
          f.cfg.failNext = null;
          later(() => post(f, { type: 'board:set-data-result', id: m.id, ok: false, error: message }));
          break;
        }
        if (hold === true || hold === f.cfg.name) queue.push([f, m]);
        else store(f, m);
        break;
      }
      case 'board:error':
        log.errors.push({ frame: f.cfg.name, message: String(m.message), stack: String(m.stack || '') });
        break;
      case 'board:open-link':
        log.links.push({ frame: f.cfg.name, url: m.url });
        break;
      // Whether the page says it has nothing to show (is-empty on its body), for its collapse.
      case 'board:empty':
        log.empty.push({ frame: f.cfg.name, empty: m.empty });
        break;
      // The tile's lines for Now, as it sent them (the tests check them as the page does).
      case 'board:now':
        log.now.push({ frame: f.cfg.name, lines: clone(m.lines) });
        later(() => post(f, { type: 'board:now-result', id: m.id, ok: true }));
        break;
    }
  });

  return {
    add,
    log,
    stored: (widget) => clone(widgets.get(widget).data),
    marks: (widget) => clone(widgets.get(widget).marks),
    version: (widget) => widgets.get(widget).updatedAt,
    /** A change from elsewhere: another person, a script, an agent. */
    change(widget, data, by) {
      const w = widgets.get(widget);
      w.version++;
      w.data = clone(data);
      w.updatedAt = 't' + w.version;
      w.by = by || null;
      deliver(widget);
    },
    theme(name, theme) {
      const f = frames.get(name);
      f.cfg.theme = theme;
      post(f, { type: 'board:theme', theme });
    },
    /** The fonts of a look, as bytes in base64. */
    fonts(name, fonts) {
      const data = (bytes) => Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0)).buffer;
      post(frames.get(name), { type: 'board:fonts', fonts: fonts.map(({ family, weight, bytes }) => ({ family, weight, data: data(bytes) })) });
    },
    /** The open questions of a frame's tile as the board tells them anew. */
    asks(name, asks) {
      const f = frames.get(name);
      f.cfg.asks = { ...f.cfg.asks, asks };
      post(f, { type: 'board:asks', asks: clone(f.cfg.asks) });
    },
    /** The person chose this note in the page's graph. */
    openNote(name, note) { post(frames.get(name), { type: 'board:open-note', note }); },
    hold(value) { hold = value; },
    release() { hold = false; queue.splice(0).forEach(([f, m]) => store(f, m)); },
    queued: () => queue.length,
    failNext(name, message) { frames.get(name).cfg.failNext = message; },
    ready: (name) => frames.get(name).answered,
  };
})();`;

function shellPage(extraHead = '', body = '') {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0}body{background:#7a7a7a}</style>${extraHead}</head><body>${body}<script>${FAKE_SHELL}</script></body></html>`;
}

/** Where a frame's picture (board.picture) is served, under the tiles' origin's path of given files, as the hub does. */
const pictureAddress = (widget, key) => `${WIDGET_ORIGIN}/f/${widget}.${key}`;

const documents = new Map();

/** What the tiles' origin of a hub answers for this frame: the document with its headers. */
function served(html, { widget, mode = 'light', theme, lang, pictures = {} }) {
  const tokens = themeSet(mode, theme);
  const tile = JSON.stringify({
    boardOrigin: SHELL_ORIGIN,
    tilesOrigin: WIDGET_ORIGIN,
    name: widget,
    page: html,
    language: lang,
    theme: tokens,
    look: tileLook(tokens.light),
    pictures: Object.fromEntries(Object.keys(pictures).map((key) => [key, pictureAddress(widget, key)])),
  });
  if (!documents.has(tile)) documents.set(tile, JSON.parse(tileeGallery(['document'], tile)));
  return documents.get(tile);
}

let browserPromise = null;
/** One Chromium for the whole run, or null when Playwright's browser is not installed. */
export function browser() {
  browserPromise ??= chromium.launch().catch(() => null);
  return browserPromise;
}
export async function closeBrowser() {
  const b = await browserPromise;
  browserPromise = null;
  await b?.close();
}

/**
 * A page with the stand-in shell and the given frames. Each frame: `{ html, widget, data, mode,
 * width, height, user, readOnly, pictures }`; frames of the same widget share its data. `pictures` are
 * the pictures kept for the widget, key to PNG bytes (null: named, but gone: its address answers 404).
 * Returns helpers; `close()` ends it and throws when a frame reported an error or anything tried
 * to load from elsewhere.
 */
export async function openBoard(frames, { now = NOW, timeZone = TIME_ZONE, locale = 'en-GB', head = '', body = '', viewport, colorScheme = 'light', touch = false } = {}) {
  const b = await browser();
  if (!b) return null;
  const context = await b.newContext({ timezoneId: timeZone, locale, viewport: viewport ?? { width: 1400, height: 1000 }, colorScheme, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
  await context.clock.setFixedTime(now);
  const page = await context.newPage();
  const outside = [];
  const consoleErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(error.message));
  const answers = new Map();
  // The page's language and locale, as the board gives them to a frame (board.lang, board.locale): the browser's.
  const lang = /^de\b/i.test(locale) ? 'de' : 'en';
  const pictures = new Map();
  for (const [name, f] of Object.entries(frames)) {
    const widget = f.widget ?? 'starter';
    answers.set(name, served(f.html, { widget, mode: f.mode ?? 'light', theme: f.theme, lang, pictures: f.pictures }));
    for (const [key, bytes] of Object.entries(f.pictures ?? {})) pictures.set(pictureAddress(widget, key), bytes);
  }
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === SHELL_ORIGIN && url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: shellPage(head, body) });
    const m = url.origin === WIDGET_ORIGIN && /^\/w\/([^/]+)\/$/.exec(url.pathname);
    if (m && answers.has(m[1])) {
      const { headers, document } = answers.get(m[1]);
      return route.fulfill({ contentType: 'text/html; charset=utf-8', headers, body: document });
    }
    if (pictures.has(url.href)) {
      const body = pictures.get(url.href);
      return body ? route.fulfill({ contentType: 'image/png', headers: { 'Cross-Origin-Resource-Policy': 'cross-origin' }, body }) : route.fulfill({ status: 404, contentType: 'text/plain', body: 'Picture not found.' });
    }
    outside.push(route.request().url());
    return route.abort();
  });
  await page.goto(`${SHELL_ORIGIN}/`);
  for (const [name, f] of Object.entries(frames)) {
    await page.evaluate((cfg) => window.fakeShell.add(cfg), {
      name,
      widget: f.widget ?? 'starter',
      // The view the board tells it (the tile base reads it from the address): the opened tile unless a
      // test asks for the cover, or for none (null).
      url: `${WIDGET_ORIGIN}/w/${name}/?locale=${encodeURIComponent(locale)}${f.view === null ? '' : `#view=${f.view ?? 'open'}`}`,
      width: f.width ?? 400,
      height: f.height ?? 300,
      theme: tokens(f.mode ?? 'light', f.theme),
      readOnly: f.readOnly === true,
      user: f.user ?? { id: 'u_owner', name: 'Owner' },
      data: f.data ?? null,
      title: f.title,
      into: f.into,
      people: f.people,
      asks: f.asks,
      graph: f.graph === true,
    });
  }
  for (const name of Object.keys(frames)) await page.waitForFunction((n) => window.fakeShell.ready(n), name);
  if (LOOK_FONTS.length > 0) {
    for (const name of Object.keys(frames)) await page.evaluate(([n, fonts]) => window.fakeShell.fonts(n, fonts), [name, LOOK_FONTS]);
    for (const name of Object.keys(frames)) await page.frame({ name }).evaluate(() => document.fonts.ready);
  }
  // Let every frame draw what board:init delivered.
  for (const name of Object.keys(frames)) await page.frame({ name }).evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  // A page fades in with its first data (the tile base): what a test looks at is the page that has come in, as `bin/board see` does.
  for (const name of Object.keys(frames)) await page.frame({ name }).evaluate(() => document.body.getAnimations().forEach((fade) => fade.finish()));

  const shell = (expr, arg) => page.evaluate(expr, arg);
  return {
    page,
    context,
    frame: (name) => page.frame({ name }),
    locator: (name) => page.frameLocator(`iframe[name="${name}"]`),
    shell,
    writes: () => shell(() => window.fakeShell.log.writes),
    // The stored data, once every write the shell took in is answered and every frame has handled
    // its answer: a test that sees its change stored may go on as the person would (a form that
    // closes on the answer has closed).
    stored: async (widget = 'starter') => {
      await until(() => shell(() => window.fakeShell.log.unanswered === 0), { message: 'every write answered' });
      for (const name of Object.keys(frames)) await page.frame({ name }).evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))));
      return shell((w) => window.fakeShell.stored(w), widget);
    },
    log: () => shell(() => window.fakeShell.log),
    setTheme: async (name, mode, theme = {}) => {
      await shell(([n, t]) => window.fakeShell.theme(n, t), [name, tokens(mode, theme)]);
      await page.frame({ name }).evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    },
    problems: async () => {
      const log = await shell(() => window.fakeShell.log);
      return [
        ...log.errors.map((e) => `${e.frame} reported: ${e.message}`),
        ...consoleErrors.map((e) => `console: ${e}`),
        ...outside.map((u) => `tried to load ${u}`),
      ];
    },
    close: async () => {
      await context.close();
    },
  };
}

/** What a press on the board's tick for a line of Today leaves in the tile's data, as the hub makes it (crates/rules/src/item_change.rs). */
export function pressed(data, done, day = TODAY) {
  const { change, error } = itemChangeOf(done, ['$today']);
  if (error) throw new Error(error);
  const { list, id, set, add = {}, once } = change;
  const filled = (values) => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value === '$today' ? day : value]));
  const after = structuredClone(data);
  const items = after[list].filter((item) => String(item.id) === id);
  if (items.length !== 1) throw new Error(`the line is about ${items.length} items`);
  Object.assign(items[0], filled(set ?? {}));
  for (const [key, entry] of Object.entries(add)) {
    if (once && items[0][key]?.some((one) => one[once] === entry[once])) throw new Error("the line's change is made already");
    items[0][key] = [...(items[0][key] ?? []), filled(entry)];
  }
  return after;
}

/** Waits until fn() returns something truthy, or fails after `timeout` ms. */
export async function until(fn, { timeout = 10_000, message = 'condition' } = {}) {
  const start = Date.now();
  let last;
  for (;;) {
    last = await fn();
    if (last) return last;
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${message}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
