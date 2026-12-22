// The connection's status in the header ("Live", "Reconnecting…", "Offline") is text in
// --board-muted on the page, or on its plate while there is a background. It keeps what each style
// promises for text: WCAG AA (4.5:1), AAA (7:1) in the contrast style, in every style, light and dark,
// with every colour plate and with translucent tiles. No rule of the page's stylesheets may fade it
// (at 0.55 opacity "Live" falls to 2.2:1 to 3.2:1).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { COLOR_PLATES, contrastRatio, presetOf, resolveTheme, themeBase, variantsOf, worstTileColour } from '../src/shared/theme.ts';
import { STYLE_LOOKS } from '../src/shared/looks.ts';
import { THEME_PALETTES, THEME_STYLES, type ThemeFile, type ThemePalette } from '../src/shared/types.ts';

const SHELL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../shell/src');
const sheets = fs.readdirSync(SHELL).filter((f) => f.endsWith('.css'));

/** Every rule of the page's stylesheets as [selector, declarations], at-rules' insides included. */
function rules(css: string): [string, string][] {
  const out: [string, string][] = [];
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) out.push([m[1]!.trim(), m[2]!]);
  return out;
}

describe('the connection status in the header', () => {
  it('is never faded by a rule of the page (opacity or a filter on .conn or its label)', () => {
    expect(sheets).toEqual(expect.arrayContaining(['styles.css']));
    const fading: string[] = [];
    for (const sheet of sheets) {
      for (const [selector, declarations] of rules(fs.readFileSync(path.join(SHELL, sheet), 'utf8'))) {
        // The status and its label; the dot (.conn-dot) is no text and may pulse.
        const hits = selector.split(',').some((s) => /\.conn(?![-\w])|\.conn-label\b/.test(s) && !/\.conn-dot\b/.test(s.trim().split(/\s+/).at(-1) ?? ''));
        if (hits && /(^|;|\s)(opacity|filter)\s*:/.test(declarations)) fading.push(`${sheet}: ${selector}`);
      }
    }
    expect(fading).toEqual([]);
  });

  it('keeps AA in every style and variant, light and dark, with every colour plate and translucent tiles (AAA in contrast)', () => {
    const failures: string[] = [];
    let cases = 0;
    const drawn = THEME_STYLES.flatMap((style) => [undefined, ...variantsOf(style)].map((variant) => ({ style, variant })));
    for (const { style, variant } of drawn) {
      // clean promises its neutral text 4.5:1 (hub/test/theme.test.ts), and so does every plate.
      const min = presetOf({ style, variant }).minContrast ?? 4.5;
      for (const dark of [false, true]) {
        for (const palette of [undefined, ...THEME_PALETTES] as (ThemePalette | undefined)[]) {
          for (const tileOpacity of [1, 0.6]) {
            const file: ThemeFile = {
              ...themeBase(style),
              ...(variant ? { variant } : {}),
              mode: dark ? 'dark' : 'light',
              ...(palette ? { palette } : {}),
              background: tileOpacity < 1 ? { kind: 'gradient', preset: 'travertine' } : { kind: 'none' },
              tileOpacity,
            };
            const tokens = resolveTheme(file, dark);
            // A look that brings its own colours keeps them whatever plate is stored.
            const plate = palette && !STYLE_LOOKS[style].own?.includes('palette') ? COLOR_PLATES[palette] : presetOf({ style, variant });
            expect(tokens.bg).toBe(plate[tokens.mode].bg);
            // Without a background it is on the page; with one, on a plate like a tile's (styles.css).
            const ground = tokens.tileOpacity < 1 ? worstTileColour(tokens.surface, tokens.tileOpacity, tokens.mode) : tokens.bg;
            const ratio = contrastRatio(tokens.muted, ground);
            cases++;
            if (ratio < min) failures.push(`${style}${variant ? ` ${variant}` : ''} ${tokens.mode}${palette ? ` plate ${palette}` : ''} opacity ${tileOpacity}: ${ratio.toFixed(2)} < ${min}`);
          }
        }
      }
    }
    expect(cases).toBe(drawn.length * 2 * (THEME_PALETTES.length + 1) * 2);
    expect(failures).toEqual([]);
  });
});
