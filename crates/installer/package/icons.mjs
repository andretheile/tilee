// Draws the installer's icons from the page's (shell/public/favicon.svg): tilee.ico for Windows and tilee.icns for
// macOS, both of which hold pictures as PNG. Run it after a change of that file, from the root of the repository:
//
//   node crates/installer/package/icons.mjs

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const here = import.meta.dirname;
const svg = fs.readFileSync(path.join(here, '../../../shell/public/favicon.svg'), 'utf8');
const browser = await chromium.launch();

/** The icon as a PNG of this size; `room` is the part of it that stays empty on each side. */
async function png(size, room) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>body{margin:${size * room}px}svg{display:block;width:${size * (1 - 2 * room)}px;height:auto}</style>${svg}`);
  const picture = await page.screenshot({ omitBackground: true });
  await page.close();
  return picture;
}

const ico = await Promise.all([16, 24, 32, 48, 64, 256].map(async (size) => ({ size, data: await png(size, 0) })));
const head = Buffer.alloc(6 + 16 * ico.length);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(ico.length, 4);
let place = head.length;
for (const [n, { size, data }] of ico.entries()) {
  const entry = 6 + 16 * n;
  head.writeUInt8(size % 256, entry);
  head.writeUInt8(size % 256, entry + 1);
  head.writeUInt16LE(1, entry + 4);
  head.writeUInt16LE(32, entry + 6);
  head.writeUInt32LE(data.length, entry + 8);
  head.writeUInt32LE(place, entry + 12);
  place += data.length;
}
fs.writeFileSync(path.join(here, 'tilee.ico'), Buffer.concat([head, ...ico.map(({ data }) => data)]));

// Apple's icons leave a tenth of the picture free around them.
const kinds = { ic11: 32, ic12: 64, ic07: 128, ic13: 256, ic08: 256, ic14: 512, ic09: 512, ic10: 1024 };
const parts = [];
for (const [kind, size] of Object.entries(kinds)) {
  const data = await png(size, 0.1);
  const part = Buffer.alloc(8);
  part.write(kind, 'latin1');
  part.writeUInt32BE(data.length + 8, 4);
  parts.push(part, data);
}
const whole = Buffer.concat(parts);
const icns = Buffer.alloc(8);
icns.write('icns', 'latin1');
icns.writeUInt32BE(whole.length + 8, 4);
fs.writeFileSync(path.join(here, 'tilee.icns'), Buffer.concat([icns, whole]));

await browser.close();
