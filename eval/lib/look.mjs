// A look at a tile in a browser (bench.mjs run --look): Chromium, headless, signed in with the
// benchmark's own session (its cookie, never the password typed into a page), opens the board as
// the test account and looks at the tile the task is about:
//
//   - at a desktop's size and at a phone's (390 wide), on the board: its frame shows something (text,
//     or a drawing: svg, canvas, img), and at the phone's size it does not scroll sideways;
//   - in each of these and opened, in light and dark, what a person could not read or reach, by the rules that
//     `bin/board see` has for the builder. It is counted (table.mjs), and fails nothing;
//   - opened (/widget/<name>), the task's `look` steps (tasks.mjs lookProblem): `shows`, `press`,
//     `type`, `stays`.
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const firstLine = (text) => String(text ?? '').split('\n').find((line) => line.trim()) ?? '';
const tileOnBoard = (name) => `[data-zone="pinned"][data-widget="${name}"]`;
const tileOpened = (name) => `[data-zone="full"][data-widget="${name}"]`;

/** What a tile's document shows: its visible text, whether something is drawn, and how far it is wider than its frame. */
function inFrame() {
  const text = (document.body?.innerText ?? '').trim();
  const drawn = [...document.querySelectorAll('svg, canvas, img')].some((element) => {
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
function finder(frame, target) {
  if (target.text !== undefined) return frame.getByText(target.text).first();
  let found = null;
  for (const role of [].concat(target.role)) {
    const one = frame.getByRole(role, target.name ? { name: new RegExp(target.name, 'iu') } : {});
    found = found ? found.or(one) : one;
  }
  return found.first();
}

/** Ticked: a checkbox or a switch that is checked, or a button that is pressed. */
const isTicked = (element) => element.checked === true || element.getAttribute('aria-checked') === 'true' || element.getAttribute('aria-pressed') === 'true';

/** Whether the tile shows what `target` finds (a pattern of its text, or an element, ticked or not); words when not. */
async function shows(page, selector, target) {
  const frame = page.frameLocator(`${selector} iframe`).first();
  const until = Date.now() + STEP_MS;
  if (typeof target === 'string') {
    const pattern = new RegExp(target, 'iu');
    let text = '';
    while (Date.now() < until) {
      text = await frame.locator('body').innerText({ timeout: STEP_MS }).catch(() => '');
      if (pattern.test(text)) return null;
      await sleep(500);
    }
    return `the tile does not show /${target}/ (it shows "${text.replace(/\s+/g, ' ').trim().slice(0, 120)}")`;
  }
  const element = finder(frame, target);
  try {
    await element.waitFor({ state: 'visible', timeout: STEP_MS });
  } catch {
    return `the tile shows no ${describe(target)}`;
  }
  if (target.checked === undefined) return null;
  while (Date.now() < until) {
    if ((await element.evaluate(isTicked).catch(() => null)) === target.checked) return null;
    await sleep(500);
  }
  return `${describe(target)} is ${target.checked ? 'not ticked' : 'ticked'}`;
}

const describe = (target) => (target.text !== undefined ? `"${target.text}"` : `${[].concat(target.role).join(' or ')}${target.name ? ` named /${target.name}/` : ''}`);

/** One step of `look` in the opened tile; words when it failed. */
async function step(page, selector, one) {
  if ('shows' in one) return shows(page, selector, one.shows);
  if ('stays' in one) {
    await sleep(SETTLE_MS);
    await page.reload();
    await frameShows(page, selector);
    const words = await shows(page, selector, one.stays);
    return words && `after loading the page again, ${words}`;
  }
  const frame = page.frameLocator(`${selector} iframe`).first();
  const target = 'press' in one ? one.press : one.into;
  const element = finder(frame, target);
  try {
    await element.waitFor({ state: 'visible', timeout: STEP_MS });
    // As a person does, the pointer comes to the tile first, and then a press, also before typing: the board stops a tile
    // that gets the keyboard in another way (shell/src/parts/focus-guard.ts).
    await page.locator(`${selector} iframe`).first().hover({ timeout: STEP_MS });
    await element.click({ timeout: STEP_MS });
    if ('type' in one) {
      await element.fill(one.type, { timeout: STEP_MS });
      if (one.enter) await element.press('Enter', { timeout: STEP_MS });
    }
  } catch (error) {
    return `could not ${'press' in one ? 'press' : 'type into'} ${describe(target)}: ${firstLine(error.message)}`;
  }
  await sleep(SETTLE_MS);
  return null;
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
        // The steps in the opened tile, where everything of it is: the cover shows only a part.
        const page = await visit('desktop', 'light');
        let opened = null;
        for (const [i, one] of task.look.entries()) {
          const target = one.tile ? names[one.tile] : name;
          if (!target) {
            steps.push({ step: i, ok: false, words: `no tile "${one.tile}" to look at` });
            break;
          }
          if (opened !== target) {
            await open(page, target).catch(() => {});
            opened = target;
          }
          const words = await step(page, tileOpened(target), one);
          steps.push({ step: i, ok: !words, ...(words ? { words } : {}) });
          if (words) {
            wrong.push(`look step ${i + 1}: ${words}`);
            break;
          }
        }
        if (opened) await picture(page.locator(tileOpened(opened)).first(), 'opened');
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
