// The board as a list (shell/src/board/list.ts): which tiles stand open, and what a line says.

import { describe, expect, it } from 'vitest';
import { openEntries, openRows, saidNow } from '../src/board/list.ts';
import type { NowLine } from '../src/server/index.ts';
import { lineTokens, contrastRatio, resolveTheme, themeBase, type PinnedEntry } from '../src/shared/index.ts';

const NOW = Date.parse('2026-12-22T09:00:00Z');
const TODAY = '2026-12-22';
const line = (widget: string, text: string, more: Partial<NowLine> = {}): NowLine => ({ widget, text, until: '2026-12-23T09:00:00Z', ...more });
const tile = (widget: string, more: object = {}): PinnedEntry => ({ widget, x: 0, y: 0, w: 4, h: 2, ...more });
const folder = (key: string, ...widgets: string[]): PinnedEntry => ({ folder: key, x: 0, y: 0, w: 4, h: 2, subTiles: widgets.map((widget) => ({ widget, x: 0, y: 0, w: 4, h: 2 })) });
const list = [tile('a'), tile('b'), folder('papers', 'passport', 'contracts'), tile('c'), tile('d'), tile('e'), tile('f')];
const open = (lines: NowLine[], shut: string[] = []) => openEntries(list, saidNow(lines, [], [], NOW, TODAY), (entry) => 'widget' in entry && shut.includes(entry.widget));

describe('the tiles that stand open', () => {
  it('are the first two of the list where Today says nothing', () => {
    expect(open([])).toEqual(['a', 'b']);
  });

  it('are what is overdue, then what is due today, four at most', () => {
    expect(open([line('e', 'today', { due: TODAY }), line('c', 'late', { due: '2026-12-01' })])).toEqual(['c', 'e']);
    expect(open(['f', 'e', 'd', 'c', 'b', 'a'].map((widget) => line(widget, 'today', { due: TODAY })))).toEqual(['a', 'b', 'c', 'd']);
  });

  it('are filled to two with what else Today says, and with nothing collapsed or empty', () => {
    expect(open([line('e', 'today', { due: TODAY }), line('d', 'rain at one')])).toEqual(['e', 'd']);
    expect(open([], ['a', 'b'])).toEqual(['folder:papers', 'c']);
    // Something due stands open even so.
    expect(open([line('a', 'today', { due: TODAY })], ['a', 'b'])).toEqual(['a', 'folder:papers']);
  });

  it('count a folder for any of its tiles', () => {
    expect(open([line('contracts', 'cancel the gym', { due: TODAY })])).toEqual(['folder:papers', 'a']);
  });
});

describe('what a line says', () => {
  it('is the most pressing of what the tile says now, and nothing that is over, finished or yet to come', () => {
    const later = line('a', 'tomorrow', { from: '2026-12-23T00:00:00Z' });
    const over = line('b', 'over', { until: '2026-12-22T08:00:00Z' });
    const done = line('c', 'done', { due: TODAY });
    const said = saidNow([later, over, done, line('d', 'rain at one'), line('d', 'pay the rent', { due: TODAY })], [{ line: done } as never], [{ widget: 'e', reason: 'look at it', until: '2026-12-23T09:00:00Z', by: 'user' }], NOW, TODAY);
    expect([...said]).toEqual([
      ['d', { rank: 1, text: 'pay the rent' }],
      ['e', { rank: 2, text: 'look at it' }],
    ]);
  });
});

it('an open tile takes whole lines beside the list, and no less height than on the grid', () => {
  for (const height of [88, 192, 296, 608]) expect(openRows(height) * 54).toBeGreaterThanOrEqual(height);
});

it('the two colours read at 7:1 on the list and beside it, in the light and in the dark', () => {
  for (const dark of [false, true]) {
    const tokens = resolveTheme(themeBase('lines'), dark);
    const onLine = lineTokens(tokens);
    expect(onLine).toMatchObject({ surface: tokens.bg, gap: 0 });
    for (const colour of [tokens.fg, tokens.muted, tokens.accent, tokens.danger, tokens.warning, tokens.success]) {
      expect(contrastRatio(colour, tokens.surface)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(colour, onLine.surface)).toBeGreaterThanOrEqual(7);
    }
  }
});
