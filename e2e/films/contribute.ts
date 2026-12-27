// The cards of the film for contributors: what Tilee is for, what works today, and what is still to be built. They
// say what is true now: a piece that Tilee has got leaves TO_BUILD, and the film is recorded again.

import type { Browser, Page } from '@playwright/test';

const REPOSITORY = 'andretheile/tilee';

/** Works today: README.md, "Run a server" and "Your AI and what it costs". */
const WORKS = ['Apps on a server of your own', 'Open models that build them, through OpenCode'];
/** The open issues that keep it from being strong. */
const TO_BUILD = [
  { issue: 11, text: 'Connect an open model on the page, not in a terminal' },
  { issue: 10, text: 'Use the model that runs on your own computer' },
  { issue: 14, text: 'Host open source programs that keep running' },
];

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const TICK = '<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="10" fill="#1d7044"/><path d="m5.6 10.4 3 3 5.8-6.4" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const STYLE = `
  * { box-sizing: border-box; margin: 0; }
  body { display: grid; align-content: center; height: 100vh; padding: 0 72px; overflow: hidden; font: 20px/1.4 system-ui, sans-serif; color: #0b0d11; background: radial-gradient(70% 80% at 0% 0%, #dfe7f4, transparent), radial-gradient(60% 70% at 100% 100%, #ebe4f5, transparent), #fff; }
  h1 { font-size: 66px; line-height: 1.08; letter-spacing: -.03em; font-weight: 680; text-wrap: balance; }
  h2 { margin-bottom: 12px; font-size: 21px; font-weight: 600; color: #55606f; }
  ul { display: grid; gap: 9px; margin: 0 0 30px; padding: 0; list-style: none; }
  li { display: flex; align-items: center; gap: 16px; min-height: 54px; padding: 10px 20px; border: 1px solid #dfe3e9; border-radius: 15px; background: #fff; font-size: 24px; font-weight: 560; letter-spacing: -.01em; }
  li span { margin-left: auto; color: #55606f; font-size: 20px; font-weight: 500; }
  svg, li i { flex: none; width: 26px; height: 26px; }
  li i { border: 2.5px dashed #8b95a3; border-radius: 50%; }
  ul:last-child { margin: 0; }
  .where { margin-top: 34px; font-size: 32px; font-weight: 600; letter-spacing: -.01em; }
  .licence { margin-top: 8px; color: #55606f; font-size: 22px; }`;

/** A page that is no part of Tilee, as large as `size` and sharp enough to film. */
export async function card(browser: Browser, size: { width: number; height: number }, body: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: size, deviceScaleFactor: 2 })).newPage();
  await page.setContent(`<!doctype html><style>${STYLE}</style><body>${body}</body>`);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page;
}

export const message = () => '<h1>Open source needs strong hosting, and open models that build for it.</h1>';

/** What works, and as many of the pieces that are missing as were named so far. */
export const pieces = (named: number) => `
  <h2>Works today</h2>
  <ul>${WORKS.map((text) => `<li>${TICK}${escape(text)}</li>`).join('')}</ul>
  <h2>Still to be built</h2>
  <ul>${TO_BUILD.map(({ issue, text }, n) => `<li${n < named ? '' : ' style="visibility:hidden"'}><i></i>${escape(text)}<span>#${issue}</span></li>`).join('')}</ul>`;
export const MISSING = TO_BUILD.length;

export const ask = () => `
  <h1>Help us build it.</h1>
  <p class="where">github.com/${REPOSITORY}</p>
  <p class="licence">Open source, Apache 2.0</p>`;
