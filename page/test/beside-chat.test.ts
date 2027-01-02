// How much room a page has beside the open chat (parts/beside-chat.ts), and that the style sheets have the same numbers.

import './as-page.ts';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { wideQuery } from '../src/parts/beside-chat.ts';

/** Whether a window this wide meets a query of `min-width` and `max-width`. */
const meets = (query: string, width: number): boolean =>
  query.split(',').some((part) => [...part.matchAll(/\((min|max)-width: (\d+)px\)/g)].every(([, side, px]) => (side === 'min' ? width >= Number(px) : width <= Number(px))));

describe('how wide a page is beside the chat', () => {
  it('without the chat a page is as wide as the window', () => {
    expect([839, 840, 1160, 1271].map((width) => meets(wideQuery(840, false), width))).toEqual([false, true, true, true]);
  });

  it('a window under 1160 keeps the page as wide as it is, a wider one gives the chat 432 pixels of it', () => {
    expect([839, 840, 1159, 1160, 1271, 1272].map((width) => meets(wideQuery(840, true), width))).toEqual([false, true, true, false, false, true]);
    expect([1100, 1159, 1160, 1531, 1532].map((width) => meets(wideQuery(1100, true), width))).toEqual([true, true, false, false, true]);
  });

  it('a page that gives way is never asked for less than it has there', () => {
    expect([721, 1159, 1160].map((width) => meets(wideQuery(721, true), width))).toEqual([true, true, true]);
  });

  it('the style sheets make room from the same width of the window on', () => {
    const css = ['board/board.css', 'looks/lines.css', 'looks/glaze.css'].map((file) => fs.readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'));
    for (const sheet of css) expect(sheet).toMatch(/@media \(min-width: 1160px\) \{\s+(:root\[[^{]*)?[^{]*\[data-chat-open\]/);
  });
});
