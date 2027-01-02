// What the Look settings write into theme.json (shell/src/look/theme-file.ts): a look, one of its variants,
// where Today and the chat are, and the way back. A board with a style from before the looks shows as
// a variant of Calm there and keeps its style until the person changes something.

import { describe, expect, it } from 'vitest';
import { backTo, chosenVariant, isAdjusted, isStandardLook, layoutOf, lookStyle, sentTheme, tidyTheme, unadjusted, withLayout, withLook, withoutLook, withStyle, withVariant } from '../src/look/theme-file.ts';
import type { OwnLook } from '../src/server/index.ts';
import { DEFAULT_THEME, lookOf, presetOf, resolveTheme, STYLE_LOOKS, THEME_PATTERNS, THEME_STYLES, themeBase, variantsOf, type ThemeFile } from '../src/shared/index.ts';

const day: ThemeFile = { ...themeBase('day'), mode: 'auto', fontSize: 'large', background: { kind: 'gradient', preset: 'mist' } };
const earlier = THEME_STYLES.filter((style) => STYLE_LOOKS[style].variantOf);

/** What the person sees of a theme, light and dark: the colours, corners and font, Today and the chat. */
const seen = (theme: ThemeFile) => ({ light: { ...resolveTheme(theme, false), style: '', variant: '' }, dark: { ...resolveTheme(theme, true), style: '', variant: '' }, ...layoutOf(theme) });

describe('a style from before the looks in the Look settings', () => {
  it('is Calm with that variant, Today on a card and the chat floating', () => {
    expect(earlier).toEqual(['calm', 'atelier', 'clean', 'paper', 'soft', 'neon']);
    for (const style of earlier) {
      const theme = themeBase(style);
      expect([lookStyle(theme), chosenVariant(theme), layoutOf(theme)], style).toEqual(['day', style, { today: 'card', chat: 'float' }]);
    }
    expect([lookStyle(day), chosenVariant(day), layoutOf(day)]).toEqual(['day', undefined, { today: 'headline', chat: 'bar' }]);
  });

  it('is what the file says again whenever a variant of Calm has Today on a card', () => {
    for (const style of earlier) {
      const old: ThemeFile = { ...themeBase(style), accent: '#1d5a3b', density: 'compact' };
      // Today as the headline and back: the file is the one the board had.
      const headline = withLayout(old, { today: 'headline' });
      expect(headline, style).toEqual({ ...old, style: 'day', variant: style, chat: 'float' });
      expect(withLayout(headline, { today: 'card' }), style).toEqual(old);
      // The other way round: from Calm, the variant and then the card.
      expect(withLayout(withVariant(day, style as never), { today: 'card', chat: 'float' }), style).toEqual({ ...day, style });
    }
  });

  it('keeps its colours when only its layout changes, and its layout when only its colours do', () => {
    for (const style of earlier) {
      const old = themeBase(style);
      for (const today of ['headline', 'card'] as const) {
        for (const chat of ['bar', 'float'] as const) {
          const moved = withLayout(old, { today, chat });
          expect(seen(moved), `${style} ${today} ${chat}`).toEqual({ ...seen(old), today, chat });
          expect(lookOf(moved).today, `${style} ${today}`).toBe(today === 'headline' ? 'headline' : undefined);
          expect(layoutOf(withVariant(moved, 'neon')), `${style} ${today} ${chat}`).toEqual({ today, chat });
          expect(layoutOf(withVariant(moved, undefined)), `${style} ${today} ${chat}`).toEqual({ today, chat });
        }
      }
    }
  });
});

describe('the other choices of a look', () => {
  it('go back to the look from before the standard one with all that was adjusted of it, and leave what is no part of a look', () => {
    const before: ThemeFile = { ...themeBase('leaf'), mode: 'auto', fontSize: 'small', accent: '#1d5a3b', radius: 4, background: { kind: 'gradient', preset: 'mist' } };
    const now: ThemeFile = { ...DEFAULT_THEME, mode: 'dark', fontSize: 'large', density: 'compact', accent: '#4f7cff', paints: { of: { notes: 3 } } };
    expect(backTo(before, now)).toEqual({ ...before, mode: 'dark', fontSize: 'large', density: 'compact', paints: { of: { notes: 3 } } });
  });

  it('start from the variant\'s own accent, plate, corners and font, and keep what belongs to the board', () => {
    const mine: ThemeFile = { ...themeBase('lines'), mode: 'dark', fontSize: 'xlarge', density: 'compact', font: 'mono', accent: '#1d5a3b', background: { kind: 'image', dim: 0.2 }, tileOpacity: 0.8 };
    expect(withVariant(mine, 'mint')).toEqual({ ...themeBase('lines'), variant: 'mint', mode: 'dark', fontSize: 'xlarge', density: 'compact', background: { kind: 'image', dim: 0.2 }, tileOpacity: 0.8 });
    expect(withVariant({ ...mine, variant: 'mint' }, undefined)).not.toHaveProperty('variant');
  });

  it('say nothing of Today and the chat in a look that has one place for them', () => {
    for (const style of ['glaze', 'leaf', 'lines', 'terminal', 'contrast'] as const) {
      const theme = withLayout(themeBase(style), { today: 'card', chat: 'float' });
      expect(theme, style).toEqual(themeBase(style));
    }
  });

  it('are gone with another look, and with the way back to the look\'s own', () => {
    const adjusted = withLayout(withVariant({ ...day, accent: '#1d5a3b' }, 'paper'), { chat: 'float' });
    expect(adjusted).toEqual({ ...day, variant: 'paper', chat: 'float' });
    expect(withStyle(adjusted, 'leaf')).toEqual({ ...day, style: 'leaf' });
    expect(isAdjusted(adjusted)).toBe(true);
    expect(withStyle(adjusted, lookStyle(adjusted))).toEqual(day);
    // Light or dark, the text size and the spacing belong to the board, not to the look.
    for (const style of THEME_STYLES) {
      const own: ThemeFile = { ...themeBase(style), mode: 'dark', fontSize: 'xlarge', density: 'compact' };
      expect(isAdjusted(own), style).toBe(STYLE_LOOKS[style].variantOf !== undefined);
      expect(isAdjusted({ ...own, radius: 3 }), style).toBe(true);
    }
  });

  it('have a pattern, or none, until another look or the way back', () => {
    for (const pattern of THEME_PATTERNS) {
      const own: ThemeFile = { ...themeBase('glaze'), pattern };
      expect(tidyTheme(own)).toEqual(own);
      expect(isAdjusted(own)).toBe(true);
      expect(withStyle(own, 'glaze')).toEqual(themeBase('glaze'));
      expect(withStyle(own, 'day')).not.toHaveProperty('pattern');
    }
    expect(tidyTheme({ ...themeBase('glaze'), pattern: undefined })).not.toHaveProperty('pattern');
  });

  it('are written tidily, whatever is chosen together', () => {
    for (const style of THEME_STYLES) {
      for (const variant of [undefined, ...variantsOf(lookStyle({ style }))]) {
        for (const today of ['headline', 'card'] as const) {
          for (const chat of ['bar', 'float'] as const) {
            const theme = withLayout(withVariant(themeBase(style), variant), { today, chat });
            expect(tidyTheme(theme), JSON.stringify(theme)).toEqual(theme);
          }
        }
      }
    }
  });

  it('make a board one whose look somebody has chosen', () => {
    const standard: ThemeFile = { ...DEFAULT_THEME, mode: 'auto', fontSize: 'large' };
    expect(isStandardLook(standard)).toBe(true);
    expect(isStandardLook(day)).toBe(false);
    for (const own of [{ variant: 'paper' }, { paints: { of: { todo: 3 } } }, { today: 'card' }, { chat: 'float' }, { pattern: 'none' }] as const) expect(isStandardLook({ ...standard, ...own })).toBe(false);
  });
});

describe('a look of the person\'s own', () => {
  const { light, dark, radius, font } = presetOf({ style: 'paper' });
  const own = (base: OwnLook['base']): OwnLook => ({ name: 'cookbook', title: 'Old cookbook', base, wears: { light, dark, accent: { light: light.fg, dark: dark.fg }, radius, font } });
  const plain: ThemeFile = { ...day, background: { kind: 'none' } };

  it('is chosen as a variant is: what was adjusted goes, and the layout stays where it is laid over the same look', () => {
    const { wears } = own('day');
    const cookbook = { look: 'cookbook', wears };
    expect(withLook({ ...day, accent: '#1d5a3b', variant: 'neon', radius: 3 }, own('day'))).toEqual({ ...plain, ...cookbook });
    expect(withLook(withLayout(day, { today: 'card', chat: 'float' }), own('day'))).toEqual({ ...plain, today: 'card', chat: 'float', ...cookbook });
    // From a style of before the looks, and from another look, whose pattern and layout say nothing here.
    expect(withLook(themeBase('paper'), own('day'))).toEqual({ ...themeBase('day'), today: 'card', chat: 'float', ...cookbook });
    expect(withLook({ ...themeBase('glaze'), pattern: 'none' }, own('day'))).toEqual({ ...themeBase('day'), ...cookbook });
    expect(withLook(day, own('lines'))).toEqual({ ...plain, style: 'lines', ...cookbook });
  });

  it('takes the place of a gradient, and leaves the person\'s own picture and how solid the tiles are', () => {
    const picture: ThemeFile = { ...day, background: { kind: 'image', dim: 0.2 }, tileOpacity: 0.8 };
    expect(withLook(picture, own('day'))).toMatchObject({ background: { kind: 'image', dim: 0.2 }, tileOpacity: 0.8 });
    expect(withLook(day, own('day')).background).toEqual({ kind: 'none' });
  });

  it('is there again after "Undo the adjustments", and stays when its layout moves', () => {
    const worn = withLook(day, own('day'));
    expect(isAdjusted(worn)).toBe(false);
    for (const adjusted of [{ ...worn, accent: '#1d5a3b' }, withLayout(worn, { today: 'card' }), withLayout(worn, { chat: 'float' })]) {
      expect(adjusted).toMatchObject({ look: 'cookbook', wears: worn.wears });
      expect(isAdjusted(adjusted)).toBe(true);
      expect(unadjusted(adjusted)).toEqual(worn);
    }
  });

  it('goes with another look or a variant, and leaves the look below it when it is removed', () => {
    const worn = withLook(day, own('day'));
    for (const other of [withStyle(worn, 'day'), withStyle(worn, 'leaf'), withVariant(worn, 'paper'), withoutLook(worn)]) {
      expect(other).not.toHaveProperty('look');
      expect(other).not.toHaveProperty('wears');
    }
    expect(withoutLook({ ...worn, accent: '#1d5a3b' })).toEqual({ ...plain, accent: '#1d5a3b' });
  });

  it('is sent by its name alone, and makes a board one whose look somebody has chosen', () => {
    expect(sentTheme(withLook(day, own('day')))).toEqual({ ...plain, look: 'cookbook' });
    expect(isStandardLook({ ...DEFAULT_THEME, look: 'cookbook' })).toBe(false);
  });
});
