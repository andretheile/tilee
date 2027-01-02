// What the page writes to the builder when somebody picks one of its cards: nothing in it is a text that
// another account wrote.

import { expect, it } from 'vitest';
import { LIBRARY_BUILD_NEW_LINE, libraryStartFromLine } from '../src/gallery/rules.ts';

it('"Start from this" names the tile that was taken by its name alone, and "Build something new" names none', () => {
  const line = libraryStartFromLine('tally-2');
  expect(line).toContain('widgets/tally-2/');
  expect(line).not.toMatch(/"/);
  expect(LIBRARY_BUILD_NEW_LINE).not.toMatch(/\{|\$/);
});
