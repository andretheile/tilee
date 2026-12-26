// The picture that a link to Tilee's own pages shows in a post or a chat (og:image, crates/hub/src/page/search_engines.rs):
// `pnpm link-picture` draws it into shell/public/link-picture.png. Three tiles stand as in Tilee's mark: the sentence of the
// front page, one tile from the picture beside it (FamilyWeek.tsx), and the name. Most people see it as wide as a
// phone, so it says little, and large. X cuts a strip off above and below and writes the address or the title over the lower
// left corner, so nothing stands there that has to be read.

import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { STYLE_PRESETS } from '../../shell/src/shared/theme/presets.ts';

const { light: colour, accent } = STYLE_PRESETS.day;

const DAYS = [
  ['Mon', 'Kim', 'kim'],
  ['Tue', 'Kim', 'kim'],
  ['Wed', 'Alex', 'alex'],
  ['Thu', 'Grandma', 'hard'],
  ['Fri', 'Alex', 'alex'],
] as const;

const html = `<!doctype html>
<style>
  * { box-sizing: border-box; margin: 0; }
  body {
    display: grid;
    grid-template: 236px 1fr / 1fr 320px;
    gap: 24px;
    width: 1200px;
    height: 630px;
    padding: 40px;
    /* The gradient "mist", as behind the front page. */
    background:
      radial-gradient(70% 60% at 20% 0%, #dfe7f2 0%, transparent 70%),
      radial-gradient(60% 60% at 100% 100%, #e7e2ef 0%, transparent 70%),
      linear-gradient(180deg, #f2f4f7, #eceef2);
    color: ${colour.fg};
    font-family: Inter, system-ui, sans-serif;
    font-feature-settings: 'kern', 'cv11';
    font-weight: 650;
  }
  body > * { border-radius: 28px; box-shadow: ${colour.shadow}; }
  h1 {
    grid-column: 1 / -1;
    padding: 21px 40px;
    background: ${accent};
    color: #fff;
    font-size: 87px;
    font-weight: inherit;
    letter-spacing: -0.032em;
    line-height: 92px;
  }
  .tile { padding: 24px 44px; background: ${colour.surface}; }
  .name { color: ${colour.muted}; font-size: 26px; line-height: 32px; }
  .answer { font-size: 46px; letter-spacing: -0.02em; line-height: 56px; }
  .days { display: grid; grid-template-columns: repeat(3, 1fr) 1.45fr 1fr; gap: 12px; margin-top: 14px; font-weight: 450; text-align: center; }
  .days small { display: block; color: ${colour.muted}; font-size: 26px; line-height: 38px; }
  .days b { display: block; border-radius: 14px; font-size: 30px; font-weight: inherit; line-height: 74px; }
  .kim b { background: #e0d3f3; }
  .alex b { background: #d3f1e1; }
  .hard { font-weight: 700; }
  .hard small { color: inherit; }
  .hard b { background: #f6cc96; }
  .brand { display: grid; place-content: center; justify-items: center; gap: 14px; background: #cfd5df; font-size: 58px; letter-spacing: -0.025em; line-height: 64px; }
</style>
<h1>Personal apps you can<br>change until they fit.</h1>
<div class="tile">
  <p class="name">Daycare</p>
  <p class="answer">Thursday needs Grandma.</p>
  <div class="days">${DAYS.map(([day, who, kind]) => `<span class="${kind}"><small>${day}</small><b>${who}</b></span>`).join('')}</div>
</div>
<div class="brand">
  <svg width="112" height="112" viewBox="0 0 24 24">
    <rect x="2.5" y="2.5" width="19" height="6.2" rx="2" fill="${accent}"/>
    <rect x="2.5" y="11" width="11.2" height="10.5" rx="2"/>
    <rect x="16" y="11" width="5.5" height="10.5" rx="2" opacity="0.34"/>
  </svg>
  Tilee
</div>`;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(html);
await page.screenshot({ path: fileURLToPath(new URL('../../shell/public/link-picture.png', import.meta.url)) });
await browser.close();
