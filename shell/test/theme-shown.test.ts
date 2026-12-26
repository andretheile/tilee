// Which theme the page shows (src/look/theme.ts): the board's, one on its way, one the settings show, and a look that the
// person only tries.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_THEME, type BoardResponse, type OwnLook, type ThemeFile } from '../src/shared/index.ts';

vi.stubGlobal('window', globalThis);

const { sendsBy, signedOut } = await import('../src/server/index.ts');
const { chosenTheme, previewTheme, removeLook, saveTheme, themeSeen, tryLook } = await import('../src/look/theme.ts');

const cookbook: OwnLook = { name: 'cookbook', title: { en: 'Cookbook', de: 'Kochbuch' }, base: 'tilee', wears: {} } as unknown as OwnLook;
const boardOf = (theme: ThemeFile, looks: OwnLook[] = [cookbook]) => ({ theme, looks }) as unknown as BoardResponse;
const large: ThemeFile = { ...DEFAULT_THEME, fontSize: 'large' };

let sent: { route: string; body: unknown; answer: (answer: unknown) => void }[];
beforeEach(() => {
  signedOut();
  sent = [];
  sendsBy(<T>(method: string, url: string, body?: unknown) => new Promise<T>((resolve) => sent.push({ route: `${method} ${url}`, body, answer: (answer) => resolve(answer as T) })));
});

describe('the theme as the person chose it', () => {
  it('is the one of the settings before the one on its way, and that before the board’s', async () => {
    const board = boardOf(DEFAULT_THEME);
    expect([chosenTheme(null), chosenTheme(board)]).toEqual([undefined, DEFAULT_THEME]);
    previewTheme(large);
    expect(chosenTheme(board)).toBe(large);
    const saved = saveTheme({ ...large, mode: 'dark' });
    expect(chosenTheme(board)).toEqual({ ...large, mode: 'dark' });
    previewTheme(large);
    expect(chosenTheme(board)).toBe(large);
    previewTheme(null);
    expect(sent).toMatchObject([{ route: 'PUT /api/theme', body: { fontSize: 'large', mode: 'dark' } }]);
    sent[0]!.answer({ trigger: '1', outcome: { id: '1', type: 'board-edit', ok: true, message: '' } });
    expect(await saved).toBe(true);
    themeSeen(boardOf({ ...large, mode: 'dark' }));
    expect(chosenTheme(board)).toBe(DEFAULT_THEME);
  });

  it('goes back to the board’s when it was not saved, and says so to who saved it', async () => {
    const saved = saveTheme(large);
    sent[0]!.answer({ trigger: '1', outcome: { id: '1', type: 'board-edit', ok: false, message: 'the disk is full' } });
    expect(await saved).toBe(false);
    expect(chosenTheme(boardOf(DEFAULT_THEME))).toBe(DEFAULT_THEME);
  });

  it('is not the look that they only try', () => {
    tryLook('cookbook');
    expect(chosenTheme(boardOf(DEFAULT_THEME))).toBe(DEFAULT_THEME);
  });
});

describe('a look of the person’s own', () => {
  it('that was not removed says why', async () => {
    const removed = removeLook('cookbook');
    sent[0]!.answer({ trigger: '1', outcome: { id: '1', type: 'board-edit', ok: false, message: '' } });
    await expect(removed).rejects.toThrow('It could not be removed.');
    expect(sent[0]!.route).toBe('DELETE /api/looks/cookbook');
  });
});
