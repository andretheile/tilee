// Which theme the page shows (src/look/theme.ts): the board's, one on its way, one the settings show, and a look that the
// person only tries.

import { beforeEach, describe, expect, it } from 'vitest';
import './as-page.ts';
import { chosenTheme, keepLook, previewTheme, removeLook, saveTheme, shownTheme, themeSeen, triedLook, tryLook } from '../src/look/theme.ts';
import { store } from '../src/parts/store.ts';
import { sendsBy, signedOut, type BoardResponse, type OwnLook } from '../src/server/index.ts';
import { DEFAULT_THEME, type ThemeFile } from '../src/shared/index.ts';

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

describe('the look that is tried', () => {
  it('is sent as the board’s where it is one of the person’s own', async () => {
    tryLook('cookbook');
    const kept = keepLook({ ...large, look: 'cookbook' });
    expect([sent[0], triedLook.get()]).toMatchObject([{ route: 'PUT /api/theme', body: { look: 'cookbook' } }, null]);
    sent[0]!.answer({ trigger: '1', outcome: { id: '1', type: 'board-edit', ok: true, message: '' } });
    await kept;
  });

  it('can be CSS, which is over the look that the board has and is no longer tried once the board has it', async () => {
    const css = { page: 'p { rotate: 1deg }' };
    tryLook({ css });
    const shown = shownTheme(store(boardOf(large))).get();
    expect(shown).toEqual({ ...large, css });
    themeSeen(boardOf(large));
    expect(triedLook.get()).toEqual({ css });
    themeSeen(boardOf({ ...large, css }));
    expect(triedLook.get()).toBeNull();
  });

  it('is taken where it is one of the gallery, and goes on showing when it did not come', async () => {
    let comes = false;
    const taken: ThemeFile[] = [];
    const offered = { look: { ...cookbook, name: 'lk_product_cookbook' }, take: async (theme: ThemeFile) => void (comes ? taken.push(theme) : await Promise.reject(new Error('the disk is full'))) };
    tryLook(offered);
    await expect(keepLook(large)).rejects.toThrow('the disk is full');
    expect(triedLook.get()).toBe(offered);
    comes = true;
    await keepLook(large);
    expect([taken, triedLook.get(), sent]).toEqual([[large], null, []]);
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
