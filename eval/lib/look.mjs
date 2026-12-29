// A look at a tile in a browser (bench.mjs run --look): Chromium, headless, signed in with the
// benchmark's own session (its cookie, never the password typed into a page), opens the board as
// the test account and looks at the tile the task is about:
//
//   - at a desktop's size and at a phone's (390 wide), on the board: its frame shows something (text,
//     or a drawing: svg, canvas, img), and at the phone's size it does not scroll sideways;
//   - in each of these and opened, in light and dark, what a person could not read or reach, by the rules that
//     `bin/board see` has for the builder. It is counted (table.mjs), and fails nothing;
//   - the task's `look` steps (tasks.mjs lookProblem) in the opened tile (/widget/<name>), or where a step says.
//
// A tile's runtime errors are not read here: the page reports them to the hub, and the board's
// problems hold them (GET /api/check), which the `no-problems` check reads after the look. A picture
// of each view goes into the folder given, beside the result file. When the browser does not start,
// every look says so and is not counted against the agent.

import fs from 'node:fs';
import path from 'node:path';

const DESKTOP = { width: 1280, height: 860 };
const PHONE = { width: 390, height: 844 };
const FAULTS = fs.readFileSync(new URL('../../crates/workspace/src/fenced/see/faults.js', import.meta.url), 'utf8');
/** How long the board and a tile get to show something, and a step to find what it looks for. */
const WAIT_MS = 20_000;
const STEP_MS = 10_000;
/** After a press or a typed text, before the page is loaded again: the tile stores its data meanwhile. */
const SETTLE_MS = 2000;
/** Before a tile is measured and pictured: what moves as it opens has come to rest. */
const REST_MS = 1000;
/** So long what `stands` finds has to stay as it is, and a person takes between two keys. */
const STANDS_MS = 3000;
const KEY_MS = 120;
/** A press `until` something shows is tried as often as this. */
const PRESSES = 40;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const firstLine = (text) => String(text ?? '').split('\n').find((line) => line.trim()) ?? '';
const tileOnBoard = (name) => `[data-zone="pinned"][data-widget="${name}"]`;
const tileOpened = (name) => `[data-zone="full"][data-widget="${name}"]`;

/** What a tile's document shows: its visible text, whether something is drawn or there to write into, and how far it is wider than its frame. */
function inFrame() {
  const text = (document.body?.innerText ?? '').trim();
  const drawn = [...document.querySelectorAll('svg, canvas, img, input, textarea, select')].some((element) => {
    const box = element.getBoundingClientRect();
    return box.width > 4 && box.height > 4;
  });
  const wider = Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth ?? 0) - document.documentElement.clientWidth;
  return { text: text.slice(0, 2000), drawn, wider };
}

/** Waits until the frame of `selector` shows something, or the time is up; what it shows. */
async function frameShows(page, selector) {
  const element = page.locator(`${selector} iframe`).first();
  await element.waitFor({ state: 'attached', timeout: WAIT_MS });
  await element.scrollIntoViewIfNeeded({ timeout: WAIT_MS }).catch(() => {});
  const until = Date.now() + WAIT_MS;
  let seen = { text: '', drawn: false, wider: 0 };
  for (;;) {
    const frame = await (await element.elementHandle({ timeout: WAIT_MS }))?.contentFrame();
    if (frame) seen = await frame.evaluate(inFrame).catch(() => seen);
    if (seen.text || seen.drawn || Date.now() > until) return { frame, seen };
    await sleep(500);
  }
}

/** Adds what a person could not read or reach in this frame to `faults`: once for each fault, with every place that it is at. */
async function measure(frame, device, isOpen, isDark, faults) {
  const place = `${device}${isOpen ? ', opened' : ''}${isDark ? ', dark' : ''}`;
  for (const { kind, element, words, size, needs } of await frame.evaluate(`(${FAULTS})(${device === 'phone'})`)) {
    const key = JSON.stringify([kind, element, words]);
    if (!faults.has(key)) faults.set(key, { kind, element, words, size, ...(needs ? { needs } : {}), places: [] });
    faults.get(key).places.push(place);
  }
}

/** The element a step finds in the tile: by its text, or by one of its roles and its name. */
function finder(frame, target, all = false) {
  if (target.text !== undefined) return frame.getByText(target.text).first();
  let found = null;
  for (const role of [].concat(target.role)) {
    const one = frame.getByRole(role, target.name ? { name: new RegExp(target.name, 'iu') } : {});
    found = found ? found.or(one) : one;
  }
  return all ? found : found.first();
}

/** Ticked: a checkbox or a switch that is checked, or a button that is pressed. */
const isTicked = (element) => element.checked === true || element.getAttribute('aria-checked') === 'true' || element.getAttribute('aria-pressed') === 'true';

const textOf = (frame) => frame.locator('body').innerText({ timeout: STEP_MS }).catch(() => '');
const short = (text) => text.replace(/\s+/g, ' ').trim().slice(0, 120);

/** Whether the tile shows what `target` finds (a pattern of its text, or an element, in the state asked for) within `ms`; words when not. */
async function shows(frame, target, ms = STEP_MS) {
  const until = Date.now() + ms;
  if (typeof target === 'string') {
    const pattern = new RegExp(target, 'iu');
    let text;
    do {
      text = await textOf(frame);
      if (pattern.test(text)) return null;
      await sleep(500);
    } while (Date.now() < until);
    return `the tile does not show /${target}/ (it shows "${short(text)}")`;
  }
  if (target.value !== undefined) {
    let held;
    do {
      held = await finder(frame, target, true).evaluateAll((fields) => fields.map((field) => field.value ?? '')).catch(() => []);
      if (held.some((value) => new RegExp(target.value, 'iu').test(value))) return null;
      await sleep(500);
    } while (Date.now() < until);
    return `no ${describe(target)} holds /${target.value}/ (they hold ${held.map((value) => `"${short(value)}"`).join(', ') || 'nothing'})`;
  }
  const element = finder(frame, target);
  try {
    // To wait for no time at all would miss what is there: the answer alone takes longer.
    if (!(await element.isVisible())) await element.waitFor({ state: 'visible', timeout: Math.max(ms, 1) });
  } catch {
    return `the tile shows no ${describe(target)}`;
  }
  if (target.checked === undefined) return null;
  do {
    if ((await element.evaluate(isTicked).catch(() => null)) === target.checked) return null;
    await sleep(500);
  } while (Date.now() < until);
  return `${describe(target)} is ${target.checked ? 'not ticked' : 'ticked'}`;
}

/** Whether the tile stops showing it; words when it goes on. */
async function hides(frame, target) {
  const until = Date.now() + STEP_MS;
  do {
    if (await shows(frame, target, 0)) return null;
    await sleep(500);
  } while (Date.now() < until);
  return `the tile shows ${typeof target === 'string' ? `/${target}/` : describe(target)}`;
}

/**
 * In the tile's frame: the patterns that no text of it has where a person can read it without swiping sideways. One
 * word has to stand in one line, and the letters have to be of a size.
 */
function unread(_body, patterns) {
  const width = window.innerWidth;
  const seen = (node, at, length) => {
    let [left, right, top, bottom] = [0, width, -Infinity, Infinity];
    for (let around = node.parentElement; around && around !== document.body; around = around.parentElement) {
      const style = getComputedStyle(around);
      const box = around.getBoundingClientRect();
      if (style.overflowX !== 'visible') [left, right] = [Math.max(left, box.left), Math.min(right, box.right)];
      if (/hidden|clip/.test(style.overflowY)) [top, bottom] = [Math.max(top, box.top), Math.min(bottom, box.bottom)];
    }
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + length);
    const boxes = [...range.getClientRects()].filter((box) => box.width > 0);
    const isWhole = boxes.length > 0 && boxes.every((box) => box.left >= left - 1 && box.right <= right + 1 && box.bottom > top + 1 && box.top < bottom - 1);
    const isOneLine = /\s/.test(node.data.slice(at, at + length)) || boxes.every((box) => Math.abs(box.top - boxes[0].top) < box.height / 2);
    return isWhole && isOneLine && parseFloat(getComputedStyle(node.parentElement).fontSize) >= 9.5;
  };
  return patterns.filter((source) => {
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const node = walk.currentNode;
      if (!node.parentElement.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      for (const found of node.data.matchAll(new RegExp(source, 'giu'))) if (found[0] && seen(node, found.index, found[0].length)) return false;
    }
    return true;
  });
}

/** In the tile's frame: the largest drawing of it, "svg" or "canvas", or nothing when none is of a size to read. */
function drawing() {
  return [...document.querySelectorAll('svg, canvas')].find((element) => {
    const { width, height } = element.getBoundingClientRect();
    return width >= 120 && height >= 50 && element.checkVisibility({ visibilityProperty: true });
  })?.localName;
}

/** Asks again until the answer is none (null), or the time is up; the last answer. */
async function untilNone(ask) {
  const until = Date.now() + STEP_MS;
  for (;;) {
    const words = await ask();
    if (!words || Date.now() > until) return words;
    await sleep(500);
  }
}

const listed = (patterns) => patterns.map((pattern) => `/${pattern}/`).join(', ');

/** Presses the choice that `source` names: an option of a list to choose from, or something to press. */
async function choose(frame, source) {
  const pattern = new RegExp(source, 'iu');
  const lists = frame.locator('select');
  for (const list of await lists.all()) {
    const options = await list.locator('option').allInnerTexts();
    const option = options.find((text) => pattern.test(text));
    if (option !== undefined && (await list.isVisible())) return list.selectOption({ label: option.trim() }, { timeout: STEP_MS });
  }
  const element = finder(frame, { role: ['radio', 'button', 'tab', 'switch', 'checkbox', 'option', 'menuitem'], name: source });
  await element.waitFor({ state: 'attached', timeout: STEP_MS });
  // A radio button of a page's own look is often hidden, and its label is what a person presses.
  return element.click({ timeout: 2000 }).catch(() => element.evaluate((hidden) => (hidden.labels?.[0] ?? hidden).click()));
}

/** Presses or types as a person does: the pointer comes to the tile first, since the board stops a tile that gets the keyboard in another way (shell/src/parts/focus-guard.ts). */
async function act(page, selector, frame, one) {
  await page.locator(`${selector} iframe`).first().hover({ timeout: STEP_MS });
  if ('choose' in one) return choose(frame, one.choose);
  const element = finder(frame, one.press ?? one.into);
  await element.waitFor({ state: 'visible', timeout: STEP_MS });
  if ('type' in one && (await element.evaluate((field) => field.localName === 'select'))) {
    const option = (await element.locator('option').allInnerTexts()).find((text) => text.split(/[^\p{L}\p{N}]+/u).includes(one.type));
    if (option === undefined) throw new Error(`it has no choice "${one.type}"`);
    return element.selectOption({ label: option.trim() }, { timeout: STEP_MS });
  }
  await element.click({ timeout: STEP_MS });
  if (!('type' in one)) return undefined;
  if (one.slowly) {
    await element.press('ControlOrMeta+End', { timeout: STEP_MS });
    await element.pressSequentially(one.type, { delay: KEY_MS, timeout: STEP_MS + one.type.length * KEY_MS * 2 });
  } else await element.fill(one.type, { timeout: STEP_MS });
  return one.enter ? element.press('Enter', { timeout: STEP_MS }) : undefined;
}

const describe = (target) => (target.text !== undefined ? `"${target.text}"` : `${[].concat(target.role).join(' or ')}${target.name ? ` named /${target.name}/` : ''}`);

/** One step of `look` in the tile; words when it failed. */
async function step(page, selector, one) {
  const frame = page.frameLocator(`${selector} iframe`).first();
  if ('shows' in one) return shows(frame, one.shows);
  if ('hides' in one) return hides(frame, one.hides);
  if ('stays' in one) {
    await sleep(SETTLE_MS);
    await page.reload();
    await frameShows(page, selector);
    const words = await shows(frame, one.stays);
    return words && `after loading the page again, ${words}`;
  }
  if ('reads' in one) {
    return untilNone(async () => {
      const missing = await frame.locator('body').evaluate(unread, [].concat(one.reads));
      return missing.length > 0 ? `nobody can read ${listed(missing)} without swiping sideways` : null;
    });
  }
  if ('draws' in one) {
    return untilNone(async () => {
      const kind = await frame.locator('body').evaluate(drawing);
      if (!kind) return 'the tile has no drawing of a size to read';
      const text = await textOf(frame);
      const missing = kind === 'canvas' ? [] : [].concat(one.draws).filter((pattern) => !new RegExp(pattern, 'iu').test(text));
      return missing.length > 0 ? `the drawing does not name ${listed(missing)}` : null;
    });
  }
  if ('stands' in one) {
    const read = async () => new RegExp(one.stands, 'iu').exec(await textOf(frame))?.[0];
    const missing = await shows(frame, one.stands);
    if (missing) return missing;
    const before = await read();
    await sleep(STANDS_MS);
    const after = await read();
    return before === after ? null : `"${before}" does not stand still: three seconds later it is "${after ?? 'gone'}"`;
  }
  if (one.unless && !(await shows(frame, one.unless, 0))) return null;
  const what = 'choose' in one ? `choose /${one.choose}/` : 'press' in one ? `press ${describe(one.press)}` : `type into ${describe(one.into)}`;
  for (let times = 1; ; times += 1) {
    try {
      await act(page, selector, frame, one);
    } catch (error) {
      return `could not ${what}: ${firstLine(error.message)}`;
    }
    await sleep(one.until ? 500 : SETTLE_MS);
    if (!one.until || !(await shows(frame, one.until, 0))) return null;
    if (times === PRESSES) return `${what}: after ${PRESSES} times the tile still does not show /${one.until}/`;
  }
}

/**
 * Starts the browser for the looks of one benchmark run. `look({ task, rep, name, names })` looks at
 * tile `name` (`names`: the task's tiles by key, for steps that name another) and answers
 * { ok, words, pictures, steps }, or { notMade: true, words } when the browser did not start.
 */
export async function startLooker(hub, folder) {
  // The browser's time zone is the account's: a page saves the browser's own where the account has none.
  const timezoneId = (await hub.get('/api/me')).timezone ?? 'UTC';
  let browser;
  try {
    const { chromium } = await import('@playwright/test');
    browser = await chromium.launch({ headless: true });
  } catch (error) {
    const words = `the browser did not start: ${firstLine(error.message)}`;
    return { notStarted: words, look: async () => ({ ok: false, notMade: true, words, pictures: [] }), close: async () => {} };
  }
  const cookies = [...hub.cookies].map(([name, value]) => ({ name, value, url: hub.origin }));

  async function look({ task, rep, name, names }) {
    fs.mkdirSync(folder, { recursive: true });
    const pictures = [];
    const picture = async (locator, kind) => {
      const file = `${task.id}-${rep}-${kind}.png`;
      try {
        await locator.screenshot({ path: path.join(folder, file), timeout: STEP_MS });
        pictures.push(`${path.basename(folder)}/${file}`);
      } catch {
        // A picture that cannot be taken takes nothing from the look.
      }
    };
    const wrong = [];
    const steps = [];
    const faults = new Map();
    let notMeasured = null;
    /** What cannot be measured takes nothing from the look, but then the tile's faults are not known. */
    const measured = (...given) => measure(...given, faults).catch((error) => { notMeasured ??= firstLine(error.message); });
    let context = null;
    /** The page of a new visitor, on the board. */
    const visit = async (size, colorScheme) => {
      const phone = size === 'phone';
      context = await browser.newContext({ viewport: phone ? PHONE : DESKTOP, colorScheme, timezoneId, locale: task.lang === 'de' ? 'de-DE' : 'en-GB', ...(phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
      await context.addCookies(cookies);
      const page = await context.newPage();
      await page.goto(`${hub.origin}/`);
      return page;
    };
    const open = async (page, target) => {
      await page.goto(`${hub.origin}/widget/${encodeURIComponent(target)}`);
      return frameShows(page, tileOpened(target));
    };
    const leave = async () => {
      await context?.close().catch(() => {});
      context = null;
    };
    try {
      for (const colorScheme of ['light', 'dark']) {
        const isDark = colorScheme === 'dark';
        for (const size of ['desktop', 'phone']) {
          const page = await visit(size, colorScheme);
          let shown;
          try {
            shown = await frameShows(page, tileOnBoard(name));
          } catch (error) {
            notMeasured ??= `no tile at ${size} size`;
            if (!isDark) wrong.push(`at ${size} size the board shows no tile ${name}: ${firstLine(error.message)}`);
            await leave();
            continue;
          }
          if (!isDark) {
            await picture(page.locator(tileOnBoard(name)).first(), size);
            if (!shown.seen.text && !shown.seen.drawn) wrong.push(`at ${size} size the tile shows nothing`);
            if (size === 'phone' && shown.seen.wider > 1) wrong.push(`at ${PHONE.width} px the tile scrolls sideways (${shown.seen.wider} px wider than its frame)`);
          }
          await sleep(REST_MS);
          await measured(shown.frame, size, false, isDark);
          shown = await open(page, name);
          await sleep(REST_MS);
          if (!isDark) await picture(page.locator(tileOpened(name)).first(), `${size}-opened`);
          await measured(shown.frame, size, true, isDark);
          await leave();
        }
      }
      if (task.look.length > 0) {
        let opened = null;
        // The steps, most of them in the opened tile, where everything of it is: the cover shows only a part.
        let page = null;
        let there = '';
        for (const [i, one] of task.look.entries()) {
          const target = one.tile ? names[one.tile] : name;
          if (!target) {
            steps.push({ step: i, ok: false, words: `no tile "${one.tile}" to look at` });
            break;
          }
          const place = `${target} ${one.at ?? 'opened'}`;
          if (there !== place) {
            await leave();
            page = await visit(one.at === 'phone' ? 'phone' : 'desktop', 'light');
            await (one.at === 'board' ? frameShows(page, tileOnBoard(target)) : open(page, target)).catch(() => {});
            opened = one.at === 'board' ? tileOnBoard(target) : tileOpened(target);
            there = place;
          }
          const words = await step(page, opened, one);
          steps.push({ step: i, ok: !words, ...(words ? { words } : {}) });
          if (words) {
            wrong.push(`look step ${i + 1}: ${words}`);
            break;
          }
        }
        if (opened) await picture(page.locator(opened).first(), 'opened');
      }
    } catch (error) {
      notMeasured ??= 'the look stopped';
      wrong.push(`the look stopped: ${firstLine(error.message)}`);
    } finally {
      await leave();
    }
    return { ok: wrong.length === 0, words: wrong.join('; '), pictures, steps, ...(notMeasured ? { notMeasured } : { faults: [...faults.values()] }) };
  }

  return { look, close: () => browser.close() };
}
