// What the Look settings write into theme.json (shell/src/theme-file.ts): a look, one of its variants,
// where Today and the chat are, and the way back. A board with a style from before the looks shows as
// a variant of Calm there and keeps its style until the person changes something.

import { describe, expect, it } from 'vitest';
import { chosenVariant, isAdjusted, isStandardLook, layoutOf, lookStyle, tidyTheme, withLayout, withStyle, withVariant } from '../../shell/src/theme-file.ts';
import { lookOf, STYLE_LOOKS } from '../src/shared/looks.ts';
import { DEFAULT_THEME, resolveTheme, themeBase, variantsOf } from '../src/shared/theme.ts';
import { THEME_PATTERNS, THEME_STYLES, type ThemeFile } from '../src/shared/types.ts';
import { checkThemeBody } from '../src/validate.ts';

const day: ThemeFile = { ...DEFAULT_THEME, mode: 'auto', fontSize: 'large' };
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

  it('are a file the hub takes as it is', () => {
    for (const style of THEME_STYLES) {
      for (const variant of [undefined, ...variantsOf(lookStyle({ style }))]) {
        for (const today of ['headline', 'card'] as const) {
          for (const chat of ['bar', 'float'] as const) {
            const theme = withLayout(withVariant(themeBase(style), variant), { today, chat });
            expect(checkThemeBody(JSON.parse(JSON.stringify(theme))), JSON.stringify(theme)).toEqual({ ok: true, theme });
            expect(tidyTheme(theme)).toEqual(theme);
          }
        }
      }
    }
  });

  it('make a board one whose look somebody has chosen', () => {
    expect(isStandardLook(day)).toBe(true);
    for (const own of [{ variant: 'paper' }, { today: 'card' }, { chat: 'float' }, { pattern: 'none' }] as const) expect(isStandardLook({ ...day, ...own })).toBe(false);
  });
});
