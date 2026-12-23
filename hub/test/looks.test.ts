// What a look may bring besides its colours (shared/looks.ts): settings of its own, which hide what
// theme.json holds of them without touching it, a font; and the page's store of the fonts
// (shell/src/looks/font-store.ts). An earlier style, which has none of it, is given it here.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fontStore } from '../../shell/src/looks/font-store.ts';
import { lookOf, STYLE_LOOKS, tileLook, wornTheme, type StyleLook } from '../src/shared/looks.ts';
import { FONT_STACKS, resolveTheme, themeBase, themeTokenSet } from '../src/shared/theme.ts';
import { THEME_PATTERNS, THEME_STYLES, type FrameFont, type ThemeFile } from '../src/shared/types.ts';
import { sdkScriptTag } from '../src/sdk.ts';

const before = { ...STYLE_LOOKS };
afterEach(() => void Object.assign(STYLE_LOOKS, before));
const calmBrings = (look: StyleLook) => (STYLE_LOOKS.calm = look);

/** A board whose person set everything there is to set. */
const full: ThemeFile = {
  version: 1, mode: 'dark', style: 'calm', palette: 'sage', accent: '#12ab34', radius: 3, font: 'mono', fontSize: 'large',
  density: 'compact', background: { kind: 'image', dim: 0.3 }, tileOpacity: 0.7,
};

describe('a look that brings settings itself', () => {
  it('shows none of what theme.json holds of them, and all of it again after another style', () => {
    calmBrings({ own: ['palette', 'accent', 'font', 'radius', 'density', 'background'] });
    expect(resolveTheme(full, true)).toEqual(resolveTheme({ ...themeBase('calm'), mode: 'dark', fontSize: 'large' }, true));
    // The file itself is as it was: the picture and its dimming come back with a style that shows them.
    const other = { ...full, style: 'contrast' as const };
    expect(wornTheme(other)).toBe(other);
    expect(full.background).toEqual({ kind: 'image', dim: 0.3 });
  });

  it('keeps what it does not bring: an accent where only the font is its own', () => {
    calmBrings({ own: ['font', 'background'] });
    expect(wornTheme(full)).toEqual({ ...full, font: undefined, background: { kind: 'none' }, tileOpacity: 1 });
  });
});

describe('a look\'s font', () => {
  it('shows where the person chose none', () => {
    calmBrings({ font: '"Example Sans", sans-serif' });
    expect(resolveTheme(themeBase('calm'), false).font).toBe('"Example Sans", sans-serif');
    expect(resolveTheme({ ...themeBase('calm'), font: 'serif' }, false).font).toBe(FONT_STACKS.serif);
  });
});

describe('a look\'s CSS for its tiles', () => {
  it('goes into the tile\'s document with the SDK; a style without any adds nothing to it', () => {
    const tag = () => sdkScriptTag({ name: 'todo', shellOrigin: 'http://localhost:4400', theme: themeTokenSet(themeBase('calm')) });
    expect(tileLook(resolveTheme(themeBase('calm'), false))).toBe('');
    expect(tag()).not.toContain('"look":');
    calmBrings({ tile: '@layer board { .t-chip { border-radius: 0; } }' });
    expect(tag()).toContain('"look":"@layer board { .t-chip { border-radius: 0; } }"');
  });
});

describe('what the person chose of a look\'s layout', () => {
  it('puts Today on a card or makes it the headline, and the chat into the bar or lets it float', () => {
    const day = STYLE_LOOKS.day;
    expect(lookOf({ style: 'day' })).toBe(day);
    expect(lookOf({ style: 'day', today: 'headline', chat: 'bar' })).toBe(day);
    expect(lookOf({ style: 'day', today: 'card' })).toEqual({ ...day, today: undefined });
    expect(lookOf({ style: 'day', chat: 'float' })).toEqual({ ...day, chat: undefined });
    // The table itself stays.
    expect(day).toMatchObject({ today: 'headline', chat: 'bar' });
    // A style from before the looks has Today on its card, and its chat may go to the top.
    expect(lookOf({ style: 'paper' })).toBe(STYLE_LOOKS.paper);
    expect(lookOf({ style: 'paper', chat: 'bar' })).toEqual({ ...STYLE_LOOKS.paper, chat: 'bar' });
    expect(lookOf({ style: 'paper', today: 'headline' })).toBe(STYLE_LOOKS.paper);
  });

  it('says nothing in a look that has one place for them', () => {
    for (const style of THEME_STYLES.filter((name) => !STYLE_LOOKS[name].adjusts)) {
      for (const today of ['headline', 'card'] as const) for (const chat of ['bar', 'float'] as const) expect(lookOf({ style, today, chat }), style).toBe(STYLE_LOOKS[style]);
    }
  });
});

describe('what the person chose of a look\'s pattern', () => {
  it('stands in the place of the one from the board\'s name, and says nothing in a look without a pattern', () => {
    expect(lookOf({ style: 'glaze' })).toBe(STYLE_LOOKS.glaze);
    expect(STYLE_LOOKS.glaze.mosaic).toBe('name');
    for (const pattern of THEME_PATTERNS) {
      expect(lookOf({ style: 'glaze', pattern })).toEqual({ ...STYLE_LOOKS.glaze, mosaic: pattern });
      for (const style of THEME_STYLES.filter((name) => name !== 'glaze')) expect(lookOf({ style, pattern }), style).toBe(STYLE_LOOKS[style]);
    }
  });
});

describe('the page\'s fonts of the looks', () => {
  const sans = { family: 'Example Sans', file: 'sans.woff2', weight: '400 700' };
  const serif = { family: 'Example Serif', file: 'serif.woff2', weight: '600' };

  it('are loaded once each, however many frames ask, and made known to the page once', async () => {
    const load = vi.fn(async (file: string) => new TextEncoder().encode(file).buffer as ArrayBuffer);
    const made: FrameFont[] = [];
    const fonts = fontStore(load, (font) => made.push(font));
    const [one, two] = await Promise.all([fonts([sans, serif]), fonts([serif])]);
    expect(one!.map((f) => [f.family, f.weight])).toEqual([['Example Sans', '400 700'], ['Example Serif', '600']]);
    expect(two).toEqual([one![1]]);
    await fonts([sans]);
    expect(load.mock.calls).toEqual([['sans.woff2'], ['serif.woff2']]);
    expect(made).toHaveLength(2);
  });

  it('do without a file that does not come, and ask for it again the next time', async () => {
    let there = false;
    const fonts = fontStore(async (file) => {
      if (file === 'serif.woff2' && !there) throw new Error('404');
      return new ArrayBuffer(8);
    }, () => {});
    expect((await fonts([sans, serif])).map((f) => f.family)).toEqual(['Example Sans']);
    there = true;
    expect((await fonts([sans, serif])).map((f) => f.family)).toEqual(['Example Sans', 'Example Serif']);
  });
});
