// The colours of the tiles as the settings change them (shell/src/look/mix.ts): what stands in theme.json, and how all the
// tiles get other colours at once.

import { describe, expect, it } from 'vitest';
import { mixedAnew, mixOf, READY, READY_MIXES, readyMix, withColour, withMix, withoutPaint, withPaint, type PaintedPlace } from '../src/look/mix.ts';
import { contrastRatio, DEFAULT_THEME, painted, PAINT_COUNT, paintOf, STANDARD_MIX } from '../src/shared/index.ts';

/** The same numbers every run. */
function dice(seed: number): () => number {
  let now = seed;
  return () => (now = (now * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
}

describe('the mixes to choose from', () => {
  it('each have seven colours that stay as they are: ink or white reads on every one', () => {
    for (const name of READY) {
      expect(READY_MIXES[name], name).toHaveLength(PAINT_COUNT);
      for (const [i, colour] of READY_MIXES[name].entries()) {
        const { surface, fg, muted } = painted(READY_MIXES[name], i + 1, 'light');
        expect(surface, `${name} ${i + 1}`).toBe(colour);
        expect(Math.min(contrastRatio(fg, surface), contrastRatio(muted, surface)), `${name} ${i + 1}`).toBeGreaterThanOrEqual(7);
      }
    }
  });
});

describe('what theme.json says of them', () => {
  it('is the mix and the tiles that somebody chose, and nothing where all is as the look has it', () => {
    expect([mixOf(DEFAULT_THEME), readyMix(DEFAULT_THEME)]).toEqual([STANDARD_MIX, 'dove']);
    const moss = withMix(DEFAULT_THEME, READY_MIXES.moss);
    expect([moss.paints, readyMix(moss)]).toEqual([{ mix: [...READY_MIXES.moss] }, 'moss']);
    const own = withColour(withPaint(moss, 'todo', 3), 2, '#eeeeee');
    expect([own.paints!.mix![1], own.paints!.of, readyMix(own)]).toEqual(['#eeeeee', { todo: 3 }, undefined]);
    // Another mix leaves each tile its number, and the look's own mix is not written out.
    expect(withMix(own, STANDARD_MIX).paints).toEqual({ of: { todo: 3 } });
    expect(withoutPaint(withMix(own, STANDARD_MIX))).toEqual(DEFAULT_THEME);
  });
});

describe('all the tiles mixed anew', () => {
  const place = (ref: string, x: number, y: number, w = 4, h = 3, within?: string): PaintedPlace => ({ ref, title: ref, x, y, w, h, within });
  const board = [...Array(12)].map((_, i) => place(`tile${i}`, (i % 3) * 4, Math.floor(i / 3) * 3));
  const inFolder = [place('a', 0, 0, 4, 3, 'folder:trip'), place('b', 4, 0, 4, 3, 'folder:trip')];

  it('has no two alike side by side, nor one after the other on a phone', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const theme = mixedAnew(DEFAULT_THEME, [...board, place('folder:trip', 0, 12), ...inFolder], dice(seed));
      const of = (ref: string) => paintOf(ref, theme.paints);
      for (const [i, one] of board.entries()) {
        if (i % 3 < 2) expect(of(one.ref), `${seed}: ${i}`).not.toBe(of(board[i + 1]!.ref));
        if (i < 9) expect(of(one.ref), `${seed}: ${i}`).not.toBe(of(board[i + 3]!.ref));
        if (i < 11) expect(of(one.ref), `${seed}: ${i}`).not.toBe(of(board[i + 1]!.ref));
      }
      expect(of('a')).not.toBe(of('b'));
      // The dark one is for few.
      expect(board.filter(({ ref }) => of(ref) === 7).length, String(seed)).toBeLessThanOrEqual(2);
    }
  });

  it('is another each time, and leaves the mix and a tile that is off the board as they were', () => {
    const before = withPaint(withMix(DEFAULT_THEME, READY_MIXES.rose), 'put-away', 5);
    const [first, second] = [mixedAnew(before, board, dice(1)), mixedAnew(before, board, dice(2))];
    expect(first.paints!.of).not.toEqual(second.paints!.of);
    expect([first.paints!.mix, first.paints!.of!['put-away']]).toEqual([before.paints!.mix, 5]);
  });
});
