// The cards of the films: where they begin and end, and in the one for contributors what Tilee is for, what works today and
// what is still to be built. They say what is true now: a piece that Tilee has got leaves TO_BUILD, and the film is recorded again.

import type { Browser, Page } from '@playwright/test';
import { STANDARD_MIX } from '../../shell/src/shared/theme/paints.ts';
import { STYLE_PRESETS } from '../../shell/src/shared/theme/presets.ts';
import { RUBIK } from './film.ts';

const REPOSITORY = 'andretheile/tilee';

/** Works today: README.md, "Run a server" and "Your AI and what it costs". */
const WORKS = ['Apps on a server of your own', 'Open models that build them, through OpenCode', 'The model on your own computer, for the whole server'];
/** The open issues that keep it from being strong. */
const TO_BUILD = [
  { issue: 14, text: 'Host open source programs that keep running' },
  { issue: 5, text: 'Let a website you publish show live data' },
];

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const [DOVE, WHITE, DEEP, SAGE, , SAND] = STANDARD_MIX as [string, string, string, string, string, string];
const { bg, fg, muted } = STYLE_PRESETS.tilee.light;
const TICK = `<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="10" fill="${fg}"/><path d="m5.6 10.4 3 3 5.8-6.4" fill="none" stroke="${WHITE}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const STYLE = `
  ${RUBIK}
  * { box-sizing: border-box; margin: 0; }
  body { display: grid; align-content: center; height: 100vh; padding: 0 72px; overflow: hidden; font: 20px/1.4 'Rubik Tilee'; color: ${fg}; background: ${bg}; }
  h1 { font-size: 66px; line-height: 1.1; letter-spacing: -.028em; font-weight: 500; text-wrap: balance; }
  h2 { margin-bottom: 12px; font-size: 21px; font-weight: 500; color: ${muted}; }
  ul { display: grid; gap: 6px; margin: 0 0 30px; padding: 0; list-style: none; }
  li { display: flex; align-items: center; gap: 16px; min-height: 56px; padding: 10px 20px; border-radius: 8px; background: ${SAGE}; font-size: 24px; letter-spacing: -.01em; }
  li.open { border: 2px dashed ${DEEP}; background: none; }
  li span { margin-left: auto; color: ${muted}; font-size: 20px; }
  svg { flex: none; width: 26px; height: 26px; }
  ul:last-child { margin: 0; }
  .where { margin-top: 30px; font-size: 34px; font-weight: 500; letter-spacing: -.012em; }
  .licence { margin-top: 8px; color: ${muted}; font-size: 22px; }
  .note { margin-top: 60px; color: ${muted}; font-size: 20px; }
  .mark { width: 92px; height: 92px; margin-bottom: 26px; }
  .net { display: grid; grid-template-columns: 220px 1fr 330px 1fr 220px; align-items: center; font-size: 26px; font-weight: 500; letter-spacing: -.012em; }
  .net div { display: grid; gap: 12px; }
  .net p { display: grid; place-content: center; height: 118px; border: 3px solid transparent; border-radius: 8px; background: ${SAND}; }
  .net .pc { padding: 20px; border-radius: 10px; color: ${WHITE}; background: ${DEEP}; }
  .net .pc p { color: ${fg}; background: ${DOVE}; }
  .net i { height: 5px; background: ${fg}; }
  .net .out p { background: ${WHITE}; }
  .net.cut .out p { border: 3px dashed ${muted}; color: ${muted}; background: none; }
  .net.cut .line { visibility: hidden; }`;

/** A page that is no part of Tilee, as large as `size` and sharp enough to film. */
export async function card(browser: Browser, size: { width: number; height: number }, body: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: size, deviceScaleFactor: 2 })).newPage();
  await page.setContent(`<!doctype html><style>${STYLE}</style><body>${body}</body>`);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page;
}

/** Tilee's mark, as on the link's picture (link-picture.ts), on a pale ground. */
const MARK = `<svg class="mark" viewBox="2 2 20 20"><rect x="2" y="2" width="20" height="6.6" rx="1.4" fill="${DEEP}"/><rect x="8.7" y="10.2" width="6.6" height="11.8" rx="1.4" fill="${fg}"/><rect x="16.9" y="10.2" width="5.1" height="5.1" rx="1.4" fill="${DOVE}"/></svg>`;

/** Where the film of a minute begins, and where it ends. */
export const opening = () => `${MARK}<h1>Apps for you and your family, built by an AI on your own PC.</h1>`;
export const closing = () => `
  ${MARK}<h1>Tilee</h1>
  <p class="where">github.com/${REPOSITORY}</p>
  <p class="licence">For Windows, Mac and Linux. Open source, Apache 2.0.</p>
  <p class="note">The people in this film are made up, and prepared answers stand in for the AI.</p>`;

/** What stands in the home and what outside. `unplugs` takes the line to the internet away. */
export const network = () => `
  <div class="net">
    <div class="out"><p>Internet</p></div><i class="line"></i>
    <div class="pc">PC in the study<p>Tilee</p><p>Open AI model</p></div><i></i>
    <div><p>Laptop</p><p>Phone</p></div>
  </div>`;
export const unplugs = (page: Page) => page.locator('.net').evaluate((net) => net.classList.add('cut'));

export const message = () => '<h1>Open source needs strong hosting, and open models that build for it.</h1>';

/** What works, and as many of the pieces that are missing as were named so far. */
export const pieces = (named: number) => `
  <h2>Works today</h2>
  <ul>${WORKS.map((text) => `<li>${TICK}${escape(text)}</li>`).join('')}</ul>
  <h2>Still to be built</h2>
  <ul>${TO_BUILD.map(({ issue, text }, n) => `<li class="open"${n < named ? '' : ' style="visibility:hidden"'}>${escape(text)}<span>#${issue}</span></li>`).join('')}</ul>`;
export const MISSING = TO_BUILD.length;

export const ask = () => `
  <h1>Help us build it.</h1>
  <p class="where">github.com/${REPOSITORY}</p>
  <p class="licence">Open source, Apache 2.0</p>`;
