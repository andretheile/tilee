// What the glazed look adds to a board besides its CSS: tones made of the accent (shared/looks/tones.ts),
// the day as a rectangle of the grid and the free places around the tiles (shell/src/layout.ts), the
// patterns, the one from the board's name first (shell/src/looks/ornament.ts), and which tiles are about today
// (shell/src/today.ts).

import { describe, expect, it } from 'vitest';
import { besideDay, openPlaces, wholeRows, type Rect } from '../../shell/src/layout.ts';
import { MOTIFS, ornament, patternOf, type OrnamentTile } from '../../shell/src/looks/ornament.ts';
import { tilesDueToday } from '../../shell/src/today.ts';
import { stackedPlaces, THEME_PATTERNS } from '../src/shared/types.ts';
import { dueTokens, folderTokens, lookTones } from '../src/shared/looks/tones.ts';
import { contrastRatio, resolveTheme, themeBase } from '../src/shared/theme.ts';
import type { NowLine, PinnedEntry } from '../src/shared/types.ts';

// The accents the settings offer, and three a person may type that are hard to read on.
const ACCENTS = ['#c44628', '#b4532a', '#1d5a3b', '#2b59c3', '#4f7cff', '#d9468f', '#b7791f', '#0f766e', '#57534e', '#ffe600', '#000000', '#ffffff'];

describe('the tones of the glaze', () => {
  for (const dark of [false, true]) {
    it(`keep every text at 7:1 with any accent, ${dark ? 'dark' : 'light'}`, () => {
      for (const accent of [undefined, ...ACCENTS]) {
        const tokens = resolveTheme({ ...themeBase('glaze'), accent }, dark);
        const tones = lookTones(tokens);
        for (const [text, ground] of [['--day-fg', '--day'], ['--day-second', '--day'], ['--pale-second', '--pale'], ['--glow-fg', '--glow']] as const) {
          expect(contrastRatio(tones[text]!, tones[ground]!), `${accent} ${text}`).toBeGreaterThanOrEqual(7);
        }
        for (const [name, on] of [['folder', folderTokens(tokens)], ['due', dueTokens(tokens)!]] as const) {
          for (const colour of ['fg', 'muted', 'accent', 'danger', 'warning', 'success'] as const) {
            expect(contrastRatio(on[colour], on.surface), `${accent} ${name} ${colour}`).toBeGreaterThanOrEqual(7);
          }
          expect(contrastRatio(on.accentFg, on.accent), `${accent} ${name} accentFg`).toBeGreaterThanOrEqual(7);
        }
        expect(folderTokens(tokens).surface).toBe(tones['--pale']);
        expect(dueTokens(tokens)!.surface).toBe(tones['--glow']);
      }
    });
  }

  it('are the glazed look\'s alone', () => {
    const tokens = resolveTheme(themeBase('day'), false);
    expect(lookTones(tokens)).toEqual({});
    expect(folderTokens(tokens)).toBe(tokens);
    expect(dueTokens(tokens)).toBeNull();
  });
});

const tile = (widget: string, x: number, y: number, w: number, h: number): PinnedEntry => ({ widget, x, y, w, h });
const spot = ({ x, y, w, h }: Rect) => [x, y, w, h];

describe('the day at the top left of the grid', () => {
  const day = { x: 0, y: 0, w: 6, h: 3 };
  it('moves down what it covers, leaves the rest where it is, and changes nothing that is stored', () => {
    const layout = [tile('left', 0, 0, 6, 3), tile('right', 6, 0, 3, 3), tile('under', 0, 3, 3, 3), tile('far', 9, 4, 3, 2)];
    const stored = structuredClone(layout);
    const shown = besideDay(layout, day);
    expect(shown.map((entry) => spot(entry))).toEqual([[0, 3, 6, 3], [6, 0, 3, 3], [0, 6, 3, 3], [9, 4, 3, 2]]);
    expect(layout).toEqual(stored);
  });

  it('leaves a board alone that has nothing there', () => {
    const layout = [tile('right', 6, 0, 6, 4), tile('under', 0, 3, 6, 2)];
    expect(besideDay(layout, day).map((entry) => spot(entry))).toEqual(layout.map((entry) => spot(entry)));
  });
});

describe('the free places of the grid', () => {
  it('are rectangles that cover every free cell once', () => {
    const taken = [tile('a', 0, 0, 6, 3), tile('b', 6, 0, 3, 2), tile('c', 0, 3, 3, 3), tile('d', 8, 4, 4, 2)];
    const open = openPlaces(taken);
    const cells = new Map<string, number>();
    for (const { x, y, w, h } of [...taken, ...open]) {
      for (let row = y; row < y + h; row++) for (let column = x; column < x + w; column++) cells.set(`${column}:${row}`, (cells.get(`${column}:${row}`) ?? 0) + 1);
    }
    expect(cells.size).toBe(12 * 6);
    expect([...cells.values()].every((n) => n === 1)).toBe(true);
    // Beside a tile, as high as the tile is; across a wider row, a piece of its own.
    expect(open.map(spot)).toContainEqual([9, 0, 3, 2]);
  });

  it('are none on a full grid and on an empty one', () => {
    expect(openPlaces([tile('a', 0, 0, 12, 2)])).toEqual([]);
    expect(openPlaces([])).toEqual([]);
  });

  it('a tile folded to its title takes one whole row, and what stood under it follows', () => {
    const layout = [tile('folded', 0, 0, 3, 3), tile('under', 0, 3, 3, 2), tile('beside', 3, 0, 9, 2)];
    const rows = stackedPlaces(layout, (entry) => entry === layout[0]).map(wholeRows);
    expect(rows).toEqual([0, 1, 0]);
  });
});

describe('the pattern of a board\'s name', () => {
  const piece = (name: string) => JSON.stringify(Array.from({ length: 48 }, (_, i) => ornament(name)(i % 12, Math.floor(i / 12))));
  it('is the same for a name every time, and another for another name', () => {
    const names = ['Our home', 'Zuhause', 'Family', 'Work', 'Büro', ''];
    for (const name of names) expect(piece(name)).toBe(piece(name));
    expect(new Set(names.map(piece)).size).toBe(names.length);
  });

  it('has a tile for every place, the bar\'s row above the first included, in colours that differ', () => {
    const at = ornament('Our home');
    for (let y = -1; y < 40; y++) {
      for (let x = 0; x < 12; x++) {
        const { motif, colours } = at(x, y);
        expect(MOTIFS[motif!]).toBeDefined();
        expect(colours[0]).not.toBe(colours[1]);
      }
    }
  });
});

describe('the patterns to choose from', () => {
  const row = (at: (x: number, y: number) => OrnamentTile, y: number, from = 0, to = 12) => Array.from({ length: to - from }, (_, i) => at(from + i, y));

  it('are the board\'s own unless another one is chosen, and none in a look without', () => {
    expect(row(patternOf('name', 'Our home')!, -1)).toEqual(row(ornament('Our home'), -1));
    for (const mosaic of ['none', undefined] as const) expect(patternOf(mosaic, 'Our home')).toBeNull();
  });

  for (const pattern of THEME_PATTERNS.filter((name) => name !== 'none')) {
    it(`${pattern}: the same for every name, a tile for every place, and all of its colours in the bar`, () => {
      const at = patternOf(pattern, 'Our home')!;
      for (let y = -1; y < 40; y++) {
        expect(row(at, y)).toEqual(row(patternOf(pattern, 'Zuhause')!, y));
        for (const { motif, colours } of row(at, y)) {
          if (motif !== null) expect(MOTIFS[motif]).toBeDefined();
          expect([...colours].sort()).toEqual([0, 1, 2]);
        }
        // It repeats within the grid, so it goes on from one free place to the next.
        expect(row(at, y, 0, 4)).toEqual(row(at, y, 4, 8));
      }
      // The bar shows six tiles from the fourth column: the glaze and the white are both among them.
      const bar = row(at, -1, 3, 9);
      const shown = new Set(bar.flatMap(({ motif, colours }) => (motif === null ? [colours[0]] : colours)));
      expect([...shown]).toEqual(expect.arrayContaining([0, 2]));
    });
  }
});

describe('the tiles that are about today', () => {
  const now = Date.parse('2026-05-04T09:00:00Z');
  const line = (widget: string, more: Partial<NowLine> = {}): NowLine => ({ widget, text: `${widget} says it`, until: '2026-05-04T22:00:00Z', due: '2026-05-04', ...more }) as NowLine;
  const among = new Set(['todo', 'birthdays', 'papers', 'bins']);
  const due = (lines: NowLine[], finished: Parameters<typeof tilesDueToday>[1] = []) => [...tilesDueToday(lines, finished, among, now, '2026-05-04', 2)];

  it('are the first two with something due on this day, the soonest to end first', () => {
    expect(due([line('todo'), line('birthdays', { until: '2026-05-04T12:00:00Z' }), line('birthdays'), line('papers')])).toEqual(['birthdays', 'todo']);
  });

  it('are not those with another day, no day, a line that does not show, or a tile that is not there', () => {
    expect(due([
      line('todo', { due: '2026-05-03' }),
      line('birthdays', { due: '2026-05-05' }),
      line('papers', { due: undefined }),
      line('bins', { from: '2026-05-04T18:00:00Z' }),
      line('bins', { later: '2026-05-05T00:00:00Z' }),
      line('bins', { dismissed: true }),
      line('bins', { until: '2026-05-04T08:00:00Z' }),
      line('other'),
    ])).toEqual([]);
  });

  it('are none once the line is ticked off', () => {
    const said = line('todo');
    expect(due([said], [{ line: said, state: 'done' }] as unknown as Parameters<typeof tilesDueToday>[1])).toEqual([]);
  });
});
