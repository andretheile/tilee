// The icons of the two apps that a home screen can have, Tilee and its chat: `pnpm icons` draws them from
// shell/public/favicon.svg and chat.svg. A phone cuts an icon to a shape of its own, so the colour goes to every edge, and
// the mark stands within the four fifths in the middle that every shape leaves.

import fs from 'node:fs';
import { chromium } from '@playwright/test';

const PUBLIC = new URL('../../shell/public/', import.meta.url);
const ICONS = {
  'favicon.svg': { 'icon-192.png': 192, 'icon-512.png': 512, 'apple-touch-icon.png': 180 },
  'chat.svg': { 'chat-icon-192.png': 192, 'chat-icon-512.png': 512, 'chat-touch-icon.png': 180 },
};

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const page = await browser.newPage();
for (const [drawing, files] of Object.entries(ICONS)) {
  const svg = fs.readFileSync(new URL(drawing, PUBLIC), 'utf8');
  const ground = /<rect width="32" height="32"[^>]* fill="(#\w+)"/.exec(svg)![1]!;
  for (const [file, side] of Object.entries(files)) {
    await page.setViewportSize({ width: side, height: side });
    // 32 wide in the drawing, of which the mark has 22: here it has 56 in a hundred of the side.
    await page.setContent(`<style>* { margin: 0 } body { background: ${ground} } svg { position: absolute; inset: 9%; width: 82%; height: 82% }</style>${svg}`);
    fs.writeFileSync(new URL(file, PUBLIC), await page.screenshot());
  }
}
await browser.close();
