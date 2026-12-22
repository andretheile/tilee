// The gallery's "Starter" badge is text in a tint of the accent on a pill tinted
// with the accent. Its colours are CSS mixes of the theme's tokens, so they are checked here from the
// stylesheet's own numbers: in every style, light and dark, with the style's own accent and every accent
// the Look settings offer, the badge's text keeps WCAG AA (4.5:1), and AAA (7:1) in the contrast style,
// which promises AAA for text. Colour plates, where the page has them, are walked too.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as theme from '../src/shared/theme.ts';
import { contrastRatio, presetOf, resolveTheme, themeBase, variantsOf } from '../src/shared/theme.ts';
import { THEME_STYLES, type ThemeFile } from '../src/shared/types.ts';

const SHELL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../shell/src');
const css = fs.readFileSync(path.join(SHELL, 'styles.css'), 'utf8');
const settings = fs.readFileSync(path.join(SHELL, 'components/Settings.tsx'), 'utf8');

/** The badge's rule in the stylesheet, and the accent's share in its background and in its text. */
function badgeShares(): { background: number; text: number } {
  const rule = /\.gallery-card\[data-starter\] \.gallery-by \{([^}]*)\}/.exec(css)?.[1];
  expect(rule, 'the Starter badge has its rule in styles.css').toBeDefined();
  const background = /background: color-mix\(in srgb, var\(--board-accent\) (\d+(?:\.\d+)?)%, transparent\);/.exec(rule!)?.[1];
  const text = /\bcolor: color-mix\(in srgb, var\(--board-accent\) (\d+(?:\.\d+)?)%, var\(--board-fg\)\);/.exec(rule!)?.[1];
  expect(background, 'the badge is the accent, mixed with transparent, over the card').toBeDefined();
  expect(text, 'the badge text is the accent mixed with the text colour').toBeDefined();
  return { background: Number(background) / 100, text: Number(text) / 100 };
}

/** The accents the Look settings offer as swatches. */
function offeredAccents(): string[] {
  const list = /const ACCENTS = \[([^\]]*)\]/.exec(settings)?.[1] ?? '';
  return [...list.matchAll(/'(#[0-9a-fA-F]{6})'/g)].map((m) => m[1]!.toLowerCase());
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hex = (v: number[]) => `#${v.map((x) => Math.round(Math.min(255, Math.max(0, x))).toString(16).padStart(2, '0')).join('')}`;
/** color-mix(in srgb, a p, b), which mixes the sRGB channels as they are written. */
const mix = (a: string, p: number, b: string) => hex(rgb(a).map((x, i) => p * x + (1 - p) * rgb(b)[i]!));

// Plates come with the Atelier look; without them the list is the style's own palette only.
const plates: (string | undefined)[] = [undefined, ...Object.keys((theme as { COLOR_PLATES?: Record<string, unknown> }).COLOR_PLATES ?? {})];

describe('the Starter badge in the gallery', () => {
  it('reads its numbers from the stylesheet and the accents from the Look settings', () => {
    const shares = badgeShares();
    expect(shares.background).toBeGreaterThan(0);
    expect(shares.text).toBeGreaterThan(0);
    expect(offeredAccents().length).toBeGreaterThanOrEqual(6);
  });

  it('keeps AA in every style and variant, light and dark, with every offered accent (AAA in the contrast style)', () => {
    const shares = badgeShares();
    const failures: string[] = [];
    let cases = 0;
    for (const { style, variant } of THEME_STYLES.flatMap((of) => [undefined, ...variantsOf(of)].map((name) => ({ style: of, variant: name })))) {
      const min = presetOf({ style, variant }).minContrast === 7 ? 7 : 4.5;
      for (const dark of [false, true]) {
        for (const accent of [undefined, ...offeredAccents()]) {
          for (const palette of plates) {
            const file = { ...themeBase(style), variant, mode: dark ? 'dark' : 'light', ...(accent ? { accent } : {}), ...(palette ? { palette } : {}) } as ThemeFile;
            const tokens = resolveTheme(file, dark);
            // The card is the shell's solid surface; the pill is the accent at its share over it.
            const ground = mix(tokens.accent, shares.background, tokens.surface);
            const text = mix(tokens.accent, shares.text, tokens.fg);
            const ratio = contrastRatio(text, ground);
            cases++;
            if (ratio < min) failures.push(`${style}${variant ? ` ${variant}` : ''} ${tokens.mode} accent ${accent ?? 'own'}${palette ? ` plate ${palette}` : ''}: ${ratio.toFixed(2)} < ${min}`);
          }
        }
      }
    }
    expect(cases).toBeGreaterThan(THEME_STYLES.length * 2 * 6);
    expect(failures).toEqual([]);
  });
});
