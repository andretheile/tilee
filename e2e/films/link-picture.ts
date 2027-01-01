// The picture that a link to Tilee's own pages shows in a post or a chat (og:image, crates/hub/src/page/search_engines.rs):
// `pnpm link-picture` draws it into shell/public/link-picture.png. Three tiles stand as in Tilee's mark: the sentence of the
// front page, one tile from the picture beside it (FamilyWeek.tsx), and the name. Most people see it as wide as a
// phone, so it says little, and large. X cuts a strip off above and below and writes the address or the title over the lower
// left corner, so nothing stands there that has to be read.

import fs from 'node:fs';
import { chromium } from '@playwright/test';
import { SUN } from '../../shell/src/shared/looks/tilee.ts';
import { STANDARD_MIX } from '../../shell/src/shared/theme/paints.ts';
import { STYLE_PRESETS } from '../../shell/src/shared/theme/presets.ts';

const { light: colour } = STYLE_PRESETS.tilee;
const [dove, white, deep, sage] = STANDARD_MIX;
const FONT = fs.readFileSync(new URL('../../shell/src/looks/fonts/rubik-tilee.woff2', import.meta.url)).toString('base64');
const PICTURE = new URL('../../shell/public/link-picture.png', import.meta.url);

const DAYS = [
  ['Mon', 'Kim', 'kim'],
  ['Tue', 'Kim', 'kim'],
  ['Wed', 'Alex', 'alex'],
  ['Thu', 'Grandma', 'hard'],
  ['Fri', 'Alex', 'alex'],
] as const;

const html = `<!doctype html>
<style>
  @font-face { font-family: 'Rubik Tilee'; font-weight: 400 700; src: url(data:font/woff2;base64,${FONT}) format('woff2'); }
  * { box-sizing: border-box; margin: 0; }
  body {
    display: grid;
    grid-template: 244px 1fr / 1fr 320px;
    gap: 12px;
    width: 1200px;
    height: 630px;
    padding: 36px;
    background: ${colour.bg};
    color: ${colour.fg};
    font-family: 'Rubik Tilee';
    font-weight: 500;
  }
  body > * { border-radius: 14px; }
  h1 {
    grid-column: 1 / -1;
    padding: 27px 40px;
    background: ${deep};
    color: ${white};
    font-size: 86px;
    font-weight: inherit;
    letter-spacing: -0.025em;
    line-height: 94px;
  }
  .tile { padding: 26px 40px; background: ${white}; }
  .name { font-size: 26px; line-height: 32px; }
  .answer { font-size: 48px; letter-spacing: -0.02em; line-height: 60px; }
  .days { display: grid; grid-template-columns: repeat(3, 1fr) 1.45fr 1fr; gap: 8px; margin-top: 14px; font-weight: 400; text-align: center; }
  .days small { display: block; color: ${colour.muted}; font-size: 26px; line-height: 40px; }
  .days b { display: block; border-radius: 10px; font-size: 30px; font-weight: inherit; line-height: 76px; }
  .kim b { background: ${dove}; }
  .alex b { background: ${sage}; }
  .hard { font-weight: 600; }
  .hard small { color: inherit; }
  .hard b { background: ${SUN}; }
  .brand { display: grid; place-content: center; justify-items: center; gap: 16px; background: ${dove}; font-size: 60px; letter-spacing: -0.02em; line-height: 64px; }
</style>
<h1>Personal apps you can<br>change until they fit.</h1>
<div class="tile">
  <p class="name">Daycare</p>
  <p class="answer">Thursday needs Grandma.</p>
  <div class="days">${DAYS.map(([day, who, kind]) => `<span class="${kind}"><small>${day}</small><b>${who}</b></span>`).join('')}</div>
</div>
<div class="brand">
  <svg width="120" height="120" viewBox="0 0 24 24">
    <rect x="2" y="2" width="20" height="6.6" rx="1.4" fill="${deep}"/>
    <rect x="8.7" y="10.2" width="6.6" height="11.8" rx="1.4" fill="${colour.fg}"/>
    <rect x="16.9" y="10.2" width="5.1" height="5.1" rx="1.4" fill="${white}"/>
  </svg>
  Tilee
</div>`;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(html);
await page.evaluate(() => document.fonts.ready);
fs.writeFileSync(PICTURE, await page.screenshot());
await browser.close();
