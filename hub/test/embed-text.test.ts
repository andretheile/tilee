// Preparing a page for the index takes time that grows with the page,
// not with its square: the preparation (hub/src/embed-text.ts) reads a page once. Where a piece of
// a page begins inside another, the page is read as it comes; those pages are named below with what
// the preparation gives.

import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { isDataLine, prepareWidget } from '../src/embed-text.ts';
import { ordinaryPages } from './embed-pages.ts';

const KB = 1024;
/**
 * The bounds, at 24 KB, 240 KB and 1 MB. A reading that grows with the square of the page takes 0.2
 * to 0.6 seconds at 24 KB, so it would take about 100 times that at 240 KB and 1,800 times at 1 MB:
 * it misses each bound by far. The preparation in a worker may take 5 seconds.
 */
const SIZES: readonly { size: number; boundMs: number }[] = [
  { size: 24 * KB, boundMs: 30 },
  { size: 240 * KB, boundMs: 300 },
  { size: 1024 * KB, boundMs: 1500 },
];

/** The best of three: the test machine is shared, and noise only makes a try slower. */
function timed(fn: () => unknown, tries = 3): number {
  let best = Infinity;
  for (let i = 0; i < tries; i++) {
    const started = performance.now();
    fn();
    best = Math.min(best, performance.now() - started);
  }
  return best;
}

/** As many repetitions of `piece` as fill `size` characters, between a start and an end. */
const fill = (size: number, piece: string, start = '', end = '') => start + piece.repeat(Math.max(1, Math.floor((size - start.length - end.length) / piece.length))) + end;

/** Pages that a reading which goes back over the page would take long for. */
const HARD: Record<string, (size: number) => string> = {
  'tags that are never closed': (size) => fill(size, '<a', '<!doctype html>'),
  'scripts that are never closed': (size) => fill(size, '<script'),
  'drawing tags that are never closed': (size) => fill(size, '<path d="M0 0'),
  'a tag with attributes that is never closed': (size) => fill(size, ' title="a" placeholder="b"', '<p>Text</p><input'),
  'deeply nested tags': (size) => fill(size / 2, '<div class="box">') + fill(size / 2, '</div>'),
  'deeply nested tags with labels': (size) => fill(size / 2, '<span title="Label">') + fill(size / 2, '</span>'),
  'a very long attribute value': (size) => `<p title="${'x'.repeat(size - 20)}">Text</p>`,
  'a very long attribute value that is never closed': (size) => fill(size, 'title ', '<p title="', '>'),
  'text with a < in every sentence': (size) => fill(size, 'a < b ', '<p>', '</p>'),
  'a script of lines of digits that end in a letter': (size) => fill(size, `${'1'.repeat(40)}x\n`, '<script>\n', '</script>'),
  'a script of lines of keys that end in a letter': (size) => fill(size, `${'a: 1, '.repeat(30)}x\n`, '<script>\n', '</script>'),
  'a script of strings that are never closed': (size) => fill(size, `'${'w '.repeat(150)}\n`, '<script>\n', '</script>'),
};

describe('preparing a page takes time that grows with the page', () => {
  for (const [kind, make] of Object.entries(HARD)) {
    it(`${kind}: within its bound at 24 KB, 240 KB and 1 MB`, { timeout: 60_000 }, () => {
      const times: string[] = [];
      for (const { size, boundMs } of SIZES) {
        const html = make(size);
        expect(html.length).toBeGreaterThan(0.9 * size);
        expect(html.length).toBeLessThanOrEqual(size);
        const ms = timed(() => prepareWidget('hard', { title: 'Hard', description: 'A page' }, html));
        times.push(`${size / KB} KB ${ms.toFixed(1)} ms`);
        expect(ms, `${kind} at ${size / KB} KB`).toBeLessThanOrEqual(boundMs);
      }
      console.log(`preparing: ${kind}: ${times.join(', ')}`);
    });
  }
});

describe('where a piece begins inside another, the page is read as it comes', () => {
  // [page, what is read of it]: the text of the one part, without the description.
  const cases: [string, string, string][] = [
    [
      'a script inside a comment is left out with the comment',
      "<p>Hello there</p><!-- <script>const old = 'Old code here';</script> -->",
      'Hello there',
    ],
    [
      'a script inside a tag is part of the tag',
      '<div data-x="<script>">Text here</div><p>More text</p>',
      '">Text here · More text',
    ],
    [
      'a script inside a style is left out with the style',
      "<style>.a {} <script>const s = 'Styled away';</script></style><p>Shown text</p>",
      'Shown text',
    ],
    [
      'a style inside a comment is left out with the comment',
      '<!-- <style> --><p>Visible text</p>',
      'Visible text',
    ],
    [
      'a style inside a tag is part of the tag',
      '<div title="<style>">Visible text</div>',
      '">Visible text',
    ],
    [
      'a comment inside a tag ends the tag at its `>`',
      '<input placeholder="Your name" <!-- note --> title="Hint text">',
      'Your name · title="Hint text">',
    ],
    [
      'a drawing tag inside a tag is part of the tag',
      '<p>Shown words</p>< x <path d="M0 0"> hidden words >',
      'Shown words · hidden words >',
    ],
  ];
  for (const [what, html, read] of cases) {
    it(what, () => {
      expect(prepareWidget('w', { title: 'W' }, html).parts[0]).toBe(read);
    });
  }
});

describe('a line of literals is told as p1 told it, by reading it once', () => {
  const DATA_LINE = /^[\s[\]{}(),:]*(?:(?:[A-Za-z_$][\w$]*\s*:\s*)?(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`[^`$]*`|-?\d[\d.e+-]*|true|false|null)[\s,]*[\]})]*[\s,;]*)+$/;

  it('the same answer as its expression for 600,000 short lines made at random', () => {
    let seed = 7;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const chars = ['1', '2', '-', '.', 'e', '+', 'a', 'k', '_', '$', ':', ' ', ',', ';', '[', ']', '{', '}', '(', ')', "'", '"', '`', '\\', 't', 'r', 'u', 'f', 'l', 's', 'n', '\n', ' ', 'x', ' ', '\t'];
    const tokens = ['1', '12', '-3.5e+2', "'a'", '"b\\"c"', '`t`', '`${x}`', 'true', 'false', 'null', 'key: ', 'k:', ' ', ', ', '[', ']', '{', '}', '(', ')', ';', 'e: ', '1e', 'x', 'nul', 'tru', "'\\'", '$a: '];
    let matched = 0;
    for (const [alphabet, longest] of [[chars, 12], [tokens, 8]] as const) {
      for (let i = 0; i < 300_000; i++) {
        let line = '';
        for (let k = 1 + Math.floor(random() * longest); k > 0; k--) line += alphabet[Math.floor(random() * alphabet.length)];
        const expected = DATA_LINE.test(line);
        if (expected) matched++;
        if (isDataLine(line) !== expected) expect(isDataLine(line), JSON.stringify(line)).toBe(expected);
      }
    }
    // Both answers occur often.
    expect(matched).toBeGreaterThan(50_000);
    expect(matched).toBeLessThan(550_000);
  });

  it("the same answer for every line of the ordinary pages' scripts", () => {
    let lines = 0;
    for (const page of ordinaryPages()) {
      for (const script of page.html?.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) ?? []) {
        for (const line of script.split('\n').map((l) => l.replace(/\s+/g, ' ').trim().slice(0, 240))) {
          lines++;
          expect(isDataLine(line), line).toBe(DATA_LINE.test(line));
        }
      }
    }
    expect(lines).toBeGreaterThan(5000);
  });

  it('in time that grows with the line', () => {
    expect(timed(() => isDataLine(`${'1'.repeat(240)}x`))).toBeLessThan(5);
    expect(timed(() => isDataLine(`${'a: 1 '.repeat(48)}x`))).toBeLessThan(5);
  });
});
