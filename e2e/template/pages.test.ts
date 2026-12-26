// What bin/board check tells a tile's author about the page: a script of a code host's address that the server
// does not serve, one from anywhere else, and what is hard to read or to use on a phone (manual/phone.md).
// About a phone there are warnings only, and only of what is wrong nearly always: never about the template's own
// examples or a starter of the gallery.

import { describe, expect, it } from 'vitest';
import { starters } from '../../gallery/starters.mjs';
import { ofTemplate, Repository } from './support/repository.ts';

async function checked(html: string, about = /code host/): Promise<string[]> {
  return (await Repository.of({ chart: { html } }).checked('widgets/chart/index.html')).filter((line) => about.test(line));
}

const VERSION = 'names a script at a code host without an exact version (chart.js@4.4.1); the hub fetches and serves only exact versions';
const BUILT = "puts a code host's address together while the page runs";
const ELSEWHERE = /loads a script from somewhere other than/;

describe('bin/board check and a script of a code host', () => {
  it('says nothing of an address with an exact version, written out whole', async () => {
    expect(
      await checked(
        '<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>\n<script src="https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js"></script>\n<script type="module">import * as d3 from "https://cdn.jsdelivr.net/npm/d3@7.9.0/+esm";</script>',
      ),
    ).toEqual([]);
  });

  it('warns of an address without an exact version', async () => {
    for (const address of ['https://cdn.jsdelivr.net/npm/chart.js', 'https://cdn.jsdelivr.net/npm/chart.js@4/dist/chart.umd.min.js', 'https://cdn.jsdelivr.net/gh/user/repo/x.js', 'https://cdnjs.cloudflare.com/ajax/libs/x/latest/x.js']) {
      const lines = await checked(`<script src="${address}"></script>`);
      expect(lines.length, address).toBe(1);
      expect(lines[0], address).toContain(VERSION);
    }
  });

  it('warns of an address put together while the page runs', async () => {
    for (const code of ['const u = "https://" + "cdn.jsdelivr.net/npm/x@1.0.0/x.js";', 'const u = `https://cdn.jsdelivr.net/npm/${name}@1.0.0/x.js`;']) {
      const lines = await checked(`<script>${code}</script>`);
      expect(lines.length, code).toBe(1);
      expect(lines[0], code).toContain(BUILT);
    }
  });

  it('says nothing of a script from either host, quoted or not, with spaces around =, in any case; warns of one from anywhere else', async () => {
    const valid = [
      '<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>',
      "<script src='https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js'></script>",
      '<script src=https://cdn.jsdelivr.net/npm/d3@7.9.0/dist/d3.min.js></script>',
      '<script defer src = "https://cdn.jsdelivr.net/npm/lodash@4.17.21/lodash.min.js"></script>',
      '<script type="module" src="HTTPS://CDN.JSDELIVR.NET/npm/lit@3.1.0/index.js"></script>',
    ];
    expect(await checked(valid.join('\n'), ELSEWHERE)).toEqual([]);
    for (const tag of [
      '<script src="https://unpkg.com/chart.js@4.4.1/dist/chart.umd.js"></script>',
      '<script src="./chart.js"></script>',
      '<script src = "https://cdn.jsdelivr.net.example/npm/x@1.0.0/x.js"></script>',
      '<script src="http://cdn.jsdelivr.net/npm/x@1.0.0/x.js"></script>',
    ]) {
      expect((await checked(tag, ELSEWHERE)).length, tag).toBe(1);
    }
  });
});

/** Its warnings that name manual/phone.md, for a board of these pages. */
const phoneLines = (pages: Record<string, string>): Promise<string[]> => Repository.of(Object.fromEntries(Object.entries(pages).map(([name, html]) => [name, { html }]))).checked('manual/phone.md');

/** The pages of the template's examples and of every starter. */
function ours(): Record<string, string> {
  const examples = ['todo', 'weather', 'package-tile', 'bookshelf'].map((name) => [`example-${name}`, ofTemplate(`examples/${name}/index.html`)]);
  return Object.fromEntries([...examples, ...Object.entries(starters()).map(([name, starter]) => [`starter-${name}`, starter.pages.en])]);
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

  it('has nothing to say about the template\'s examples or any starter', async () => {
    const pages = ours();
    expect(Object.keys(pages).length).toBeGreaterThan(15);
    expect(await phoneLines(pages)).toEqual([]);
  });
});

describe('bin/board check and the empty state', () => {
  const emptyLines = async (pages: Record<string, string>) =>
    (await Repository.of(Object.fromEntries(Object.entries(pages).map(([name, html]) => [name, { html }]))).checked('manual/cover.md')).filter((line) => line.includes('t-empty'));
  const EMPTY = '<div class="t-empty"><strong>No week yet</strong>Open it to add the first appointment.</div>';
  const TOGGLES = "<script>board.onData((data) => { document.body.classList.toggle('is-empty', data !== null && data.events.length === 0); });</script>";

  it('warns about a t-empty that nothing hides, with its line', async () => {
    const lines = await emptyLines({
      week: page(`<div id="grid"><br></div>\n<!-- t-empty -->\n${EMPTY}${TOGGLES}`),
      wrapped: page(`<main><section class="t-cover">${EMPTY}</section></main>`),
    });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^warning +widgets\/week\/index\.html:3 +nothing hides this t-empty/);
    expect(lines[1]).toMatch(/^warning +widgets\/wrapped\/index\.html:1 +nothing hides this t-empty/);
  });

  it('is quiet about one that the page has a way to hide', async () => {
    expect(
      await emptyLines({
        rule: page(`<style>body:not(.is-empty) > .t-empty { display: none; }</style>${EMPTY}${TOGGLES}`),
        hidden: page(EMPTY.replace('class', 'id="empty" hidden class')),
        classed: page(EMPTY.replace('t-empty', 'empty t-empty')),
        around: page(`<section id="nothing">${EMPTY}</section>`),
        script: page(`${EMPTY}<script>const empty = document.querySelector('.t-empty');</script>`),
        made: page(`<ul id="list"></ul><script>list.innerHTML = '${EMPTY}';</script>`),
        ...ours(),
      }),
    ).toEqual([]);
  });
});
