// A tile's text for the index is prepared in time that grows with its page, whatever stands in it:
// an agent wrote the page, or anybody. What is read of a page is tested in crates/search.

import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { native } from '../src/native.ts';

/** What a page may have at most. */
const SIZE = 1024 * 1024;
/** One whose time grows with the square of the page misses it by far: it takes minutes at this size. */
const BOUND_MS = 1500;

/** As many repetitions of `piece` as fill `size` characters, between a start and an end. */
const fill = (piece: string, start = '', end = '', size = SIZE) => start + piece.repeat(Math.floor((size - start.length - end.length) / piece.length)) + end;
const script = (piece: string) => fill(piece, '<script>\n', '</script>');

const PAGES: Record<string, string> = {
  'one word': fill('a'),
  'text and tags': fill(`<div>${'word '.repeat(50)}</div>\n`),
  'tags that are never closed': fill('<a', '<!doctype html>'),
  'scripts that are never closed': fill('<script'),
  'comments that are never closed': fill('<!--', '<p>'),
  'drawing tags that are never closed': fill('<path d="M0 0'),
  'a tag with attributes that is never closed': fill(' title="a" placeholder="b"', '<p>Text</p><input'),
  'deeply nested tags': fill('<div class="box">', '', '', SIZE / 2) + fill('</div>', '', '', SIZE / 2),
  'deeply nested tags with labels': fill('<span title="Label">', '', '', SIZE / 2) + fill('</span>', '', '', SIZE / 2),
  'a very long attribute value': fill('x', '<p title="', '">Text</p>'),
  'a very long attribute value that is never closed': fill('title ', '<p title="', '>'),
  'text with a < in every sentence': fill('a < b ', '<p>', '</p>'),
  'lines of digits that end in a letter': script(`${'1'.repeat(40)}x\n`),
  'lines of keys that end in a letter': script(`${'a: 1, '.repeat(30)}x\n`),
  'lines of an open list': script(`${'[1,'.repeat(60)}\n`),
  'lines of long strings': script(`'${'w '.repeat(90)}'\n`),
  'lines of strings that are never closed': script(`'${'w '.repeat(100)}\n`),
  'lines of quotation marks': script(`${"'".repeat(200)}\n`),
  'lines of escaped quotation marks': script(`'${"\\'".repeat(110)}\n`),
  'lines of backticks and words': script('`w w \n'),
  'lines of long template strings': script(`\`${'w '.repeat(110)}\n`),
};

describe('the text of a page of 1 MB is prepared within its bound', () => {
  for (const [kind, page] of Object.entries(PAGES)) {
    it(kind, async () => {
      expect(page.length).toBeGreaterThan(0.99 * SIZE);
      // The best of three: other work on the machine only makes one slower.
      let best = Infinity;
      for (let i = 0; i < 3; i++) {
        const started = performance.now();
        const { text, hash } = await native.prepareText('hard', 'Hard', 'A page', page);
        best = Math.min(best, performance.now() - started);
        expect(text).toMatch(/^title: Hard \| text: A page/);
        expect(hash).toMatch(/^[0-9a-f]{64}$/);
      }
      console.log(`preparing: ${kind}: ${best.toFixed(0)} ms`);
      expect(best).toBeLessThan(BOUND_MS);
    });
  }
});
