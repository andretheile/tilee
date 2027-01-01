// What the settings offer under "Advanced looks" (src/look/part-choices.ts): every way that is chosen is found again, in the
// colours that somebody gave it, and nothing else of the theme changes.

import { describe, expect, it } from 'vitest';
import { BUTTONS, chosenWay, edgeColours, EDGES, fillColours, FULL_SCREENS, PAGES, shadowColours, SHADOWS, TITLES, withParts, type Way } from '../src/look/part-choices.ts';
import { isAdjusted, unadjusted, withoutAdvanced } from '../src/look/theme-file.ts';
import { resolveTheme, themeBase, type LookParts, type ThemeFile } from '../src/shared/index.ts';
import { pageParts } from '../src/shared/parts.ts';

const day = themeBase('day');

/** Each of `ways` is the one that is shown as chosen once it is, also in other colours. `put` lays it into the parts. */
function areFoundAgain<T>(ways: readonly Way<T>[], read: Parameters<typeof chosenWay<T>>[2], put: (made: T) => LookParts) {
  for (const way of ways) {
    for (const colours of [way.colours, way.colours.map((_, i) => `#12345${i}`)]) {
      for (const strength of way.strength === undefined ? [0] : [way.strength, 15]) {
        const made = way.make(colours, strength);
        const chosen = chosenWay(ways, made, read);
        expect([chosen.name, chosen.colours.slice(0, colours.length)], way.name).toEqual([way.name, colours]);
        if (way.strength !== undefined) expect(chosen.strength).toBe(strength);
        const theme = withParts(day, put(made));
        expect(pageParts(resolveTheme(theme, false)).marks, way.name).not.toBe('');
      }
    }
  }
}

describe('a way to draw a part', () => {
  it('is found again, whatever its colours are', () => {
    areFoundAgain(EDGES, edgeColours, (edge) => ({ tile: { edge } }));
    areFoundAgain(SHADOWS, shadowColours, (shadow) => ({ tile: { shadow } }));
    areFoundAgain(TITLES, fillColours, (fill) => ({ title: { fill } }));
    areFoundAgain(PAGES, fillColours, (fill) => ({ page: { fill } }));
    areFoundAgain(BUTTONS, () => ({}), (made) => made);
    areFoundAgain(FULL_SCREENS, () => ({}), (full) => ({ full }));
  });

  it('is none of these where a file has drawn another one, and the look’s own where it says nothing', () => {
    expect(chosenWay(EDGES, [{ width: 7, colour: 'fg' }], edgeColours).name).toBeNull();
    expect(chosenWay(SHADOWS, undefined, shadowColours).name).toBeUndefined();
  });

  it('goes back to the look’s own without a trace', () => {
    const edge = [{ width: 1, colour: 'fg' }];
    const both = withParts(withParts(day, { tile: { edge } }), { tile: { edge, corners: 4 }, gap: 8 });
    expect(both.parts).toEqual({ tile: { edge, corners: 4 }, gap: 8 });
    expect(withParts(both, { tile: { edge: undefined, corners: 4 } }).parts).toEqual({ tile: { corners: 4 }, gap: 8 });
    expect(withParts(both, { tile: { edge: undefined }, gap: undefined })).toEqual(day);
  });
});

it('"Undo the adjustments" leaves what is set under "Advanced looks", and its own way back leaves the adjustments', () => {
  const advanced: ThemeFile = { ...day, parts: { gap: 8 }, css: { page: 'p { rotate: 1deg }' } };
  expect(isAdjusted(advanced)).toBe(false);
  expect(unadjusted({ ...advanced, radius: 3 })).toEqual(advanced);
  expect(withoutAdvanced({ ...advanced, radius: 3 })).toEqual({ ...day, radius: 3 });
});
