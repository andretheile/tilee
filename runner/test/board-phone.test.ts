// What bin/board check says about a page on a phone (manual/phone.md): a chart whose text the browser
// shrinks with its drawing, and a field a phone zooms into. Warnings only, and only what is wrong
// nearly always: never about the template's own widgets or any starter of the gallery.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { listStarters, renderStarter } from '../../gallery/render.mjs';
import { cleanupTmp, runBoard, TEMPLATE_DIR, tmpDir, write, writeWorkspace } from './helpers.ts';

afterAll(cleanupTmp);

const noHub = { PGHOST: '', BOARD_SOCKET: '', BOARD_HUB_URL: 'http://127.0.0.1:9' };

/** bin/board check's warnings that name manual/phone.md, for a workspace with these widgets' pages. */
async function phoneLines(pages: Record<string, string>): Promise<string[]> {
  const dir = tmpDir('ws-');
  writeWorkspace(dir);
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.copyFileSync(path.join(TEMPLATE_DIR, 'bin', 'board'), path.join(dir, 'bin', 'board'));
  const names = Object.keys(pages);
  write(dir, 'board.json', JSON.stringify({ version: 1, title: 'T', pinned: names.map((widget, i) => ({ widget, x: 0, y: i * 3, w: 4, h: 3 })) }));
  for (const [name, html] of Object.entries(pages)) {
    write(dir, `widgets/${name}/index.html`, html);
    write(dir, `widgets/${name}/widget.json`, JSON.stringify({ version: 1, title: name }));
  }
  const r = await runBoard(dir, ['check'], noHub);
  return (r.stdout + r.stderr).split('\n').filter((line) => line.includes('manual/phone.md'));
}

const page = (body: string) => `<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`;
const CHART = `<svg id="c"></svg><script>
  const svg = document.getElementById('c');
  svg.setAttribute('viewBox', '0 0 520 180');
  const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  label.textContent = 'Jan';
  svg.append(label);
</script>`;

describe('bin/board check on a phone', () => {
  it('warns about text drawn into a viewBox that is never drawn again, with its line', async () => {
    const lines = await phoneLines({ fixed: page(CHART), literal: page('<svg viewBox="0 0 800 200"><text x="0" y="10">Jan</text></svg>') });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^warning +widgets\/fixed\/index\.html:\d+ +draws text into an SVG viewBox/);
    expect(lines[1]).toMatch(/^warning +widgets\/literal\/index\.html:1 +draws text into an SVG viewBox/);
  });

  it('is quiet about a chart drawn again on resize or by a ResizeObserver, and about an icon without text', async () => {
    expect(await phoneLines({
      resize: page(CHART.replace('</script>', "window.addEventListener('resize', () => {});</script>")),
      observer: page(CHART.replace('</script>', 'new ResizeObserver(() => {}).observe(svg);</script>')),
      icon: page('<svg viewBox="0 0 24 24"><path d="M2 2h20"/></svg>'),
      // An icon beside an HTML element of the class "text": no SVG text.
      classed: page(`<svg viewBox="0 0 24 24"><path d="M2 2h20"/></svg><script>const el = (tag, cls) => Object.assign(document.createElement(tag), { className: cls }); document.body.append(el('span', 'text'));</script>`),
    })).toEqual([]);
  });

  it('warns about a field without t-field, once a page, unless the page sizes fields for a finger', async () => {
    const lines = await phoneLines({
      plain: page('<input placeholder="Add"><select><option>a</option></select>'),
      area: page('<textarea class="note"></textarea>'),
      tfield: page('<input class="t-field"><select class="pick t-field"></select><textarea class="t-field"></textarea>'),
      boxes: page('<input type="checkbox"><input type="radio" name="r"><input type="hidden" value="1">'),
      finger: page('<style>@media (pointer: coarse) { input { font-size: 16px; } }</style><input>'),
    });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^warning +widgets\/area\/index\.html:1 +a <textarea> without the class t-field/);
    expect(lines[1]).toMatch(/^warning +widgets\/plain\/index\.html:1 +a <input> without the class t-field/);
  });

  it('has nothing to say about the template\'s widgets or any starter', async () => {
    const pages: Record<string, string> = {};
    for (const name of fs.readdirSync(path.join(TEMPLATE_DIR, 'widgets'))) pages[`template-${name}`] = fs.readFileSync(path.join(TEMPLATE_DIR, 'widgets', name, 'index.html'), 'utf8');
    pages['example-package-tile'] = fs.readFileSync(path.join(TEMPLATE_DIR, 'examples', 'package-tile', 'index.html'), 'utf8');
    for (const name of listStarters()) pages[`starter-${name}`] = renderStarter(name, 'en');
    expect(Object.keys(pages).length).toBeGreaterThan(15);
    expect(await phoneLines(pages)).toEqual([]);
  });
});
