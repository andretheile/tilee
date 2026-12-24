// The check of a tile's cover (cover-check.ts): a field, a select, a text area or a form outside
// `.t-detail` and a default size over 4x4 that is not a chart's 6x4 at most are warnings; what the
// page holds as text (a script, a style, a comment) is not looked into; and hostile text takes time
// that grows with its length only.

import { describe, expect, it } from 'vitest';
import { coverWarnings, readCover } from '../src/cover-check.ts';

const page = (body: string) => `<!doctype html>\n<html><head><style>input { color: red }</style></head><body>\n${body}\n</body></html>`;

describe('the check of a cover', () => {
  it('finds fields outside t-detail, with their lines, and leaves checkboxes, radio buttons and what is in t-detail alone', () => {
    const html = page([
      '<p class="lead">3 open</p>',
      '<input type="checkbox" aria-label="Done"><input type=radio name=a><input type="hidden" name="x">',
      '<form class="add"><input placeholder="Add"></form>',
      '<div class="t-muted t-detail"><form><input type="date"><select><option>a</option></select><textarea>a <input> in text</textarea></form></div>',
      '<section class="t-detail"><div><p>deep</p><input></div></section>',
      '<select id="s"></select>',
      '<textarea></textarea>',
    ].join('\n'));
    expect(readCover(html).outside).toEqual([
      { element: '<form>', line: 5 },
      { element: '<input type="text">', line: 5 },
      { element: '<select>', line: 8 },
      { element: '<textarea>', line: 9 },
    ]);
  });

  it('does not look into scripts, styles and comments, and survives stray and missing closing tags', () => {
    const html = page([
      '<script>const s = "<input>"; document.body.innerHTML = "<form></form>";</script>',
      '<!-- <select></select> -->',
      '<div class="t-detail"><p>open <b>bold</div></p></span>',
      '<input type="email">',
    ].join('\n'));
    expect(readCover(html).outside).toEqual([{ element: '<input type="email">', line: 6 }]);
  });

  it('knows a chart by a canvas, an svg with role="img" or a chart library from a CDN', () => {
    expect(readCover(page('<svg aria-hidden="true"></svg>')).chart).toBe(false);
    expect(readCover(page('<svg role="img" aria-label="Rain"></svg>')).chart).toBe(true);
    expect(readCover(page('<canvas></canvas>')).chart).toBe(true);
    expect(readCover(page('<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>')).chart).toBe(true);
  });

  it('warns about a default size over 4x4, except a chart of at most 6x4', () => {
    const sizes = (html: string, w: number, h: number) => coverWarnings(html, { w, h }).filter((x) => x.reason === 'cover_size').length;
    const plain = page('<p>7</p>');
    const chart = page('<svg role="img"></svg>');
    expect([sizes(plain, 3, 2), sizes(plain, 4, 4), sizes(plain, 5, 3), sizes(plain, 4, 5)]).toEqual([0, 0, 1, 1]);
    expect([sizes(chart, 6, 4), sizes(chart, 7, 4), sizes(chart, 6, 5)]).toEqual([0, 1, 1]);
    expect(coverWarnings(plain, null)).toEqual([]);
    expect(coverWarnings(null, { w: 12, h: 7 })).toMatchObject([{ file: 'widget.json', line: null, reason: 'cover_size', messageSaid: { code: 'library.warning.cover_size', values: { w: 12, h: 7 } } }]);
  });

  it('names at most five fields', () => {
    expect(coverWarnings(page('<input>'.repeat(40)), { w: 3, h: 3 })).toHaveLength(5);
  });

  it('reads hostile text in time that grows with its length', () => {
    const hostile = [
      '<a '.repeat(80_000),
      `<script src="${'"'.repeat(80_000)}`,
      `<div class="${'t-detail '.repeat(20_000)}`,
      '<!--'.repeat(50_000),
      '<div>'.repeat(100_000) + '</span>'.repeat(100_000),
      '</div>'.repeat(100_000),
    ];
    for (const html of hostile) {
      const start = performance.now();
      readCover(html);
      expect(performance.now() - start, html.slice(0, 20)).toBeLessThan(1000);
    }
  });
});
