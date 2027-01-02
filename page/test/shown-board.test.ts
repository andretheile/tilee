// The board that the page draws (src/board/shown.ts): with what the person changed a moment ago, and in a look of their own
// or of the gallery while they try it, which is this page's alone.

import { beforeEach, describe, expect, it } from 'vitest';
import './as-page.ts';
import { board, boardView, saveLayout, savePageLayout, shownBoard } from '../src/board/index.ts';
import { chosenTheme, saveTheme, tryLook, triedLook } from '../src/look/index.ts';
import type { BoardResponse, OwnLook } from '../src/server/index.ts';
import { sendsBy, signedOut } from '../src/server/index.ts';
import { DEFAULT_THEME, type PinnedTile, type ThemeFile } from '../src/shared/index.ts';
import { withLook } from '../src/look/theme-file.ts';

/** A look with this page colour; the others do not matter here. */
const look = (name: string, bg = '#f3e9d7'): OwnLook => ({ name, title: name, base: 'day', wears: { light: { bg }, dark: { bg } } as unknown as OwnLook['wears'] });
const tile = (widget: string): PinnedTile => ({ widget, x: 0, y: 0, w: 4, h: 3 });
const boardOf = (looks: OwnLook[], more: object = {}) => ({ view: 'draft', theme: DEFAULT_THEME, looks, board: { version: 1, title: 'Home', pinned: [], now: [] }, widgets: {}, ...more }) as unknown as BoardResponse;

const cookbook = look('cookbook');
const stored = boardOf([cookbook, look('kiosk')]);
const large: ThemeFile = { ...DEFAULT_THEME, fontSize: 'large' };

beforeEach(() => {
  signedOut();
  // The hub never answers: what is sent stays on its way.
  sendsBy(() => new Promise(() => {}));
  board.set(stored);
});

describe('a look that is being tried', () => {
  it('is drawn on the board, over what the board has or is about to have, and is not its look', () => {
    expect(shownBoard.get()).toBe(stored);
    tryLook('cookbook');
    expect(shownBoard.get()!.theme).toEqual(withLook(DEFAULT_THEME, cookbook));
    expect(chosenTheme(stored)).toBe(DEFAULT_THEME);
    void saveTheme(large);
    expect(shownBoard.get()!.theme).toBe(large);
    tryLook('cookbook');
    expect(shownBoard.get()!.theme).toEqual(withLook(large, cookbook));
    expect(chosenTheme(stored)).toBe(large);
  });

  it('is the same board as long as the board and the look are, whatever else changes', () => {
    tryLook('cookbook');
    const first = shownBoard.get();
    expect(shownBoard.get()).toBe(first);
    board.set(boardOf([look('cookbook', '#e6d6b8')]));
    expect(shownBoard.get()!.theme.wears?.light.bg).toBe('#e6d6b8');
  });

  it('is one of the gallery, whatever looks the board has and wears', () => {
    const wearing = boardOf([cookbook], { theme: withLook(DEFAULT_THEME, cookbook) });
    board.set(wearing);
    tryLook({ look: look('lk_product_cookbook', '#cfe6e6'), take: () => Promise.resolve() });
    expect(shownBoard.get()!.theme.wears?.light.bg).toBe('#cfe6e6');
    expect(chosenTheme(wearing)?.wears?.light.bg).toBe('#f3e9d7');
    board.set(boardOf([]));
    expect(shownBoard.get()!.theme.look).toBe('lk_product_cookbook');
  });

  it('is nothing on the published board, and nothing once the board has no such look', () => {
    tryLook('cookbook');
    const published = boardOf([cookbook], { view: 'published' });
    board.set(published);
    expect(shownBoard.get()).toBe(published);
    const gone = boardOf([]);
    board.set(gone);
    expect(shownBoard.get()).toBe(gone);
  });

  it('is tried on the person’s own board, and over once they look at the published one', () => {
    boardView.set('published');
    tryLook('cookbook');
    expect([boardView.get(), triedLook.get()]).toEqual(['draft', 'cookbook']);
    boardView.set('published');
    expect(triedLook.get()).toBeNull();
  });
});

it('an arrangement shows at once, and the public page follows the board again', () => {
  const own = boardOf([], { board: { version: 1, title: 'Home', pinned: [tile('a')], now: [], page: { pinned: [tile('b')] } } });
  board.set(own);
  void saveLayout([tile('c')]);
  expect(shownBoard.get()!.board).toMatchObject({ title: 'Home', pinned: [tile('c')], page: { pinned: [tile('b')] } });
  void savePageLayout(null);
  expect(shownBoard.get()!.board).toEqual({ version: 1, title: 'Home', pinned: [tile('c')], now: [] });
  expect(own.board.page).toBeDefined();
});
