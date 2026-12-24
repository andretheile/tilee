// Which tiles the board marks as new (shell/src/new-tiles.ts).

import { describe, expect, it } from 'vitest';
import { tilesNewOnBoard } from '../../shell/src/new-tiles.ts';
import type { BoardResponse, PinnedEntry } from '../src/shared/types.ts';
import { idFor } from './helpers.ts';

const tile = (widget: string): PinnedEntry => ({ widget, x: 0, y: 0, w: 4, h: 2 });
const folder = (key: string, ...widgets: string[]): PinnedEntry => ({ folder: key, x: 0, y: 0, w: 4, h: 2, subTiles: widgets.map((widget) => ({ widget, x: 0, y: 0, w: 4, h: 2 })) });
const board = (pinned: PinnedEntry[], extra: Partial<BoardResponse> = {}) => ({ mode: 'server', user: idFor('ada'), view: 'draft', board: { version: 1, title: 'Home', pinned }, ...extra }) as BoardResponse;

describe('the tiles that are new on the board', () => {
  it('those that came since the board before, on it or in a folder; one that only moved is not new', () => {
    const before = board([tile('a'), folder('f', 'b')]);
    expect(tilesNewOnBoard(before, board([tile('a'), tile('b'), folder('f', 'c')]), [])).toEqual(['c']);
    expect(tilesNewOnBoard(before, board([folder('f', 'a', 'b')]), [])).toEqual([]);
  });

  it('they stay new until seen, and one that is off the board again is not', () => {
    const before = board([tile('a'), tile('b')]);
    expect(tilesNewOnBoard(before, board([tile('a'), tile('b'), tile('c')]), ['b'])).toEqual(['b', 'c']);
    expect(tilesNewOnBoard(before, board([tile('a')]), ['b'])).toEqual([]);
    // Nothing changed: the same list, so that nothing is drawn again.
    const known = ['b'];
    expect(tilesNewOnBoard(before, before, known)).toBe(known);
  });

  it('the first board, another account and the published board have nothing new', () => {
    const now = board([tile('a')]);
    expect(tilesNewOnBoard(null, now, [])).toEqual([]);
    expect(tilesNewOnBoard(board([], { user: idFor('theo') }), now, [])).toEqual([]);
    expect(tilesNewOnBoard(board([]), board([tile('a')], { view: 'published' }), [])).toEqual([]);
  });
});
