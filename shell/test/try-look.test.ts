// Trying a look, one of the person's own or one of the gallery (client.ts, boardWithEdits): the board the page draws while one is
// tried, which is the page's alone, and what of the state it is made of.

import { afterAll, describe, expect, it, vi } from 'vitest';
import type { ClientState } from '../src/client.ts';
import { DEFAULT_THEME, type BoardResponse, type OwnLook, type ThemeFile } from '../src/shared/index.ts';
import { withLook, type OfferedLook } from '../src/theme-file.ts';

// The client looks at the page as it is loaded (its build, a wall): here there is none.
vi.stubGlobal('document', { querySelector: () => null, addEventListener: () => {} });
vi.stubGlobal('window', { location: { search: '' }, addEventListener: () => {} });
const { boardWithEdits, chosenTheme, triedLook } = await import('../src/client.ts');
afterAll(() => vi.unstubAllGlobals());

/** A look with this page colour; the others do not matter here. */
const look = (name: string, bg = '#f3e9d7'): OwnLook => ({ name, title: name, base: 'day', wears: { light: { bg }, dark: { bg } } as unknown as OwnLook['wears'] });

const board = (theme: ThemeFile, looks: OwnLook[]) => ({ view: 'draft', theme, looks, board: { version: 1, title: 'Home', pinned: [] }, widgets: {}, problems: [] }) as unknown as BoardResponse;
const state = (over: Partial<ClientState>): ClientState => ({ board: null, view: 'draft', themePreview: null, tryingLook: null, pendingTheme: null, pendingLayout: null, pendingPage: null, ...over }) as ClientState;

const cookbook = look('cookbook');
const stored = board(DEFAULT_THEME, [cookbook, look('kiosk')]);

describe('a look that is being tried', () => {
  it('is drawn on the board, over what the board has or is about to have, and is not its look', () => {
    expect(boardWithEdits(state({ board: stored }))).toBe(stored);
    const trying = state({ board: stored, tryingLook: 'cookbook' });
    expect(triedLook(trying)).toBe(cookbook);
    expect(boardWithEdits(trying)!.theme).toEqual(withLook(DEFAULT_THEME, cookbook));
    expect(chosenTheme(trying)).toBe(DEFAULT_THEME);
    const large: ThemeFile = { ...DEFAULT_THEME, fontSize: 'large' };
    const onItsWay = state({ board: stored, tryingLook: 'cookbook', pendingTheme: { value: large, trigger: null, written: false } });
    expect(boardWithEdits(onItsWay)!.theme).toEqual(withLook(large, cookbook));
    expect(chosenTheme(onItsWay)).toBe(large);
  });

  it('is the same board as long as the board and the look are, whatever else changes', () => {
    const first = boardWithEdits(state({ board: stored, tryingLook: 'cookbook' }));
    expect(boardWithEdits(state({ board: stored, tryingLook: 'cookbook', historyError: 'not there' }))).toBe(first);
    // Drawn again from the board that shows it, it stays what it is.
    expect(boardWithEdits(state({ board: first, tryingLook: 'cookbook' }))).toBe(first);
    const darker = board(DEFAULT_THEME, [look('cookbook', '#e6d6b8')]);
    expect(boardWithEdits(state({ board: darker, tryingLook: 'cookbook' }))!.theme.wears?.light.bg).toBe('#e6d6b8');
  });

  it('is one of the gallery, whatever the board has: also beside one of the same name, and until it is taken', () => {
    const offered: OfferedLook = { look: look('lk_product_cookbook', '#cfe6e6'), take: () => Promise.resolve() };
    const trying = state({ board: board({ ...DEFAULT_THEME, look: 'cookbook', wears: cookbook.wears }, [cookbook]), tryingLook: offered });
    expect(triedLook(trying)).toBe(offered.look);
    expect(boardWithEdits(trying)!.theme.wears?.light.bg).toBe('#cfe6e6');
    expect(chosenTheme(trying)?.wears?.light.bg).toBe('#f3e9d7');
    const first = boardWithEdits(trying);
    expect(boardWithEdits({ ...trying, chatTab: 'builder' })).toBe(first);
    expect(boardWithEdits({ ...trying, board: first })).toBe(first);
    expect(triedLook(state({ board: board(DEFAULT_THEME, []), tryingLook: offered }))).toBe(offered.look);
  });

  it('is nothing on the published board, and nothing once the board has no such look', () => {
    const published = { ...stored, view: 'published' } as BoardResponse;
    expect(boardWithEdits(state({ board: published, tryingLook: 'cookbook' }))).toBe(published);
    const gone = board(DEFAULT_THEME, []);
    expect(triedLook(state({ board: gone, tryingLook: 'cookbook' }))).toBeNull();
    expect(boardWithEdits(state({ board: gone, tryingLook: 'cookbook' }))).toBe(gone);
  });
});
