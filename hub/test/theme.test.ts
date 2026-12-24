// The theme: every style keeps its text readable with any accent, in light and dark, on solid and
// translucent tiles; `clean` keeps its own fixed look; and every field of theme.json is validated.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STYLE_LOOKS, tileLook } from '../src/shared/looks.ts';
import {
  COLOR_PLATES,
  contrastRatio,
  DEFAULT_THEME,
  effectiveTileOpacity,
  FONT_STACKS,
  presetOf,
  resolveTheme,
  STYLE_PRESETS,
  STYLE_VARIANTS,
  themeCssVariables,
  themeBase,
  themeForAnotherAccount,
  themeTokenSet,
  themeWithoutBackground,
  TILE_BACKDROP,
  tokensForAnotherAccount,
  variantsOf,
  worstTileColour,
  type ThemeTokens,
} from '../src/shared/theme.ts';
import { THEME_PALETTES, THEME_PATTERNS, THEME_STYLES, THEME_VARIANTS, type Problem, type ThemeFile, type ThemePalette, type ThemeStyle, type ThemeVariant } from '../src/shared/types.ts';
import { checkThemeBody, validateTheme } from '../src/validate.ts';

/** Accents people pick, and the hard ones: pure yellow, pure blue, white, black, grey. */
const NAMED = ['#ffff00', '#0000ff', '#ff0000', '#00ff00', '#00ffff', '#ff00ff', '#ffffff', '#000000', '#808080', '#4f7cff', '#c44628', '#ff8800', '#7f00ff', '#ffd400', '#00a86b'];

/** And a spread over the whole colour cube, the same every run. */
function spread(count: number): string[] {
  let seed = 20261125;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  return Array.from({ length: count }, () => `#${[next(), next(), next()].map((c) => Math.floor(c * 256).toString(16).padStart(2, '0')).join('')}`);
}

const ACCENTS: (string | undefined)[] = [undefined, ...NAMED, ...spread(60)];
const OPACITIES = [1, 0.9, 0.75, 0.6];

function theme(style: ThemeStyle, mode: 'light' | 'dark', accent: string | undefined, tileOpacity: number, palette?: ThemePalette, variant?: ThemeVariant): ThemeFile {
  return {
    ...themeBase(style),
    ...(variant ? { variant } : {}),
    mode,
    ...(palette ? { palette } : {}),
    ...(accent ? { accent } : {}),
    background: tileOpacity < 1 ? { kind: 'gradient', preset: 'travertine' } : { kind: 'none' },
    tileOpacity,
  };
}

/** Every colour text is drawn on: the tile, the page, and the worst a translucent tile can be. */
function grounds(tokens: ThemeTokens): string[] {
  const out = [tokens.surface, tokens.bg];
  if (tokens.tileOpacity < 1) out.push(worstTileColour(tokens.surface, tokens.tileOpacity, tokens.mode));
  return out;
}

function lowest(text: string, on: readonly string[]): number {
  return Math.min(...on.map((ground) => contrastRatio(text, ground)));
}

/** Every style, and every variant of one. */
const DRAWN: { style: ThemeStyle; variant?: ThemeVariant }[] = THEME_STYLES.flatMap((style) => [{ style }, ...variantsOf(style).map((variant) => ({ style, variant }))]);

describe('contrast of every style, variant and colour plate', () => {
  for (const { style, variant } of DRAWN.filter((drawn) => drawn.style !== 'clean' && drawn.variant !== 'clean')) {
    const min = presetOf({ style, variant }).minContrast ?? 0;
    for (const mode of ['light', 'dark'] as const) {
      it(`${style}${variant ? `, variant ${variant}` : ''}, ${mode}: all text at ${min}:1 or more, with ${ACCENTS.length} accents and translucent tiles`, () => {
        const failures: string[] = [];
        for (const accent of ACCENTS) {
          for (const opacity of OPACITIES) {
            const tokens = resolveTheme(theme(style, mode, accent, opacity, undefined, variant), mode === 'dark');
            expect(tokens.mode).toBe(mode);
            expect(tokens.variant).toBe(variant);
            const on = grounds(tokens);
            const texts = { fg: tokens.fg, muted: tokens.muted, accent: tokens.accent, danger: tokens.danger, warning: tokens.warning, success: tokens.success };
            for (const [name, colour] of Object.entries(texts)) {
              const ratio = lowest(colour, on);
              if (ratio < min) failures.push(`${name} ${colour} at ${ratio.toFixed(2)} (accent ${accent ?? 'own'}, opacity ${opacity})`);
            }
            const onAccent = contrastRatio(tokens.accentFg, tokens.accent);
            if (onAccent < min) failures.push(`accentFg on accent at ${onAccent.toFixed(2)} (accent ${accent ?? 'own'})`);
          }
        }
        expect(failures).toEqual([]);
      });
    }
  }

  for (const palette of THEME_PALETTES) {
    for (const mode of ['light', 'dark'] as const) {
      it(`colour plate ${palette}, ${mode}: keeps AA (4.5:1) in every style, AAA (7:1) in calm and contrast, with every accent`, () => {
        const failures: string[] = [];
        for (const style of THEME_STYLES) {
          // With a plate, clean is held to AA as well: a plate is not clean's own fixed look.
          const min = STYLE_PRESETS[style].minContrast ?? 4.5;
          for (const accent of ACCENTS) {
            for (const opacity of [1, 0.6]) {
              const tokens = resolveTheme(theme(style, mode, accent, opacity, palette), mode === 'dark');
              // A look that brings its own colours keeps them under every plate.
              const own = STYLE_LOOKS[style].own?.includes('palette');
              expect(tokens.bg).toBe(own ? resolveTheme(theme(style, mode, accent, opacity), mode === 'dark').bg : COLOR_PLATES[palette][tokens.mode].bg);
              const on = grounds(tokens);
              const texts = { fg: tokens.fg, muted: tokens.muted, accent: tokens.accent, danger: tokens.danger, warning: tokens.warning, success: tokens.success };
              for (const [name, colour] of Object.entries(texts)) {
                const ratio = lowest(colour, on);
                if (ratio < min) failures.push(`${style} ${name} ${colour} at ${ratio.toFixed(2)} (accent ${accent ?? 'own'}, opacity ${opacity})`);
              }
              const onAccent = contrastRatio(tokens.accentFg, tokens.accent);
              if (onAccent < min) failures.push(`${style} accentFg on accent at ${onAccent.toFixed(2)} (accent ${accent ?? 'own'})`);
            }
          }
        }
        expect(failures).toEqual([]);
      });
    }
  }

  it('day, glaze, leaf, lines, terminal, calm and contrast meet AAA (7:1) and every other style AA (4.5:1)', () => {
    expect(STYLE_PRESETS.day.minContrast).toBe(7);
    expect(STYLE_PRESETS.glaze.minContrast).toBe(7);
    expect(STYLE_PRESETS.leaf.minContrast).toBe(7);
    expect(STYLE_PRESETS.lines.minContrast).toBe(7);
    expect(STYLE_PRESETS.terminal.minContrast).toBe(7);
    expect(STYLE_PRESETS.calm.minContrast).toBe(7);
    expect(STYLE_PRESETS.contrast.minContrast).toBe(7);
    for (const style of ['atelier', 'soft', 'neon', 'paper'] as const) expect(STYLE_PRESETS[style].minContrast).toBe(4.5);
    // A variant keeps what its look keeps; those of `day` keep what the styles they come from keep.
    for (const variant of [...variantsOf('lines'), ...variantsOf('terminal')]) {
      const { minContrast } = presetOf({ style: variantsOf('lines').includes(variant) ? 'lines' : 'terminal', variant });
      expect(minContrast, variant).toBe(7);
    }
  });

  it('day and calm keep their text at 7:1 on every colour of the mist gradient, where the page sets text without a plate', () => {
    const source = fs.readFileSync(new URL('../../shell/src/components/Backdrop.tsx', import.meta.url), 'utf8');
    const mist = /mist: \{\s*light:\s*'([^']+)',\s*dark:\s*'([^']+)'/.exec(source);
    expect(mist).not.toBeNull();
    for (const [mode, css] of [['light', mist![1]!], ['dark', mist![2]!]] as const) {
      const stops = css.match(/#[0-9a-f]{6}/g) ?? [];
      expect(stops.length).toBeGreaterThan(2);
      for (const style of ['day', 'calm'] as const) {
        const tokens = resolveTheme({ ...DEFAULT_THEME, style, mode }, mode === 'dark');
        for (const text of [tokens.fg, tokens.muted]) expect(lowest(text, stops), style).toBeGreaterThanOrEqual(7);
      }
    }
  });

  it('keeps the hue of an accent it has to darken or lighten', () => {
    // Pure yellow cannot be text on white; its shade for text is a dark yellow, not grey or brown.
    const yellow = resolveTheme(theme('soft', 'light', '#ffff00', 1), false).accent;
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(yellow.slice(i, i + 2), 16));
    expect(r).toBeGreaterThan(80);
    expect(Math.abs(r! - g!)).toBeLessThan(12);
    expect(b).toBeLessThan(20);
    // An accent that already reads stays as it is.
    expect(resolveTheme(theme('neon', 'dark', '#ff8800', 1), true).accent).toBe('#ff8800');
  });
});

/**
 * A theme.json that is missing, is no object or names no style shows the standard look, with the
 * file's own fields laid over it; a file that names a style, `clean` included, keeps that style's
 * look exactly, whatever the standard is.
 */
describe('a board that names no style shows the standard look; a named style is kept', () => {
  const before = {
    light: { bg: '#f5f5f2', surface: '#ffffff', fg: '#1c1c1e', muted: '#6b6b70', border: '#e4e4df', danger: '#d1435b', warning: '#b7791f', success: '#1f9d61' },
    dark: { bg: '#0f0f11', surface: '#1a1a1d', fg: '#ececef', muted: '#9a9aa3', border: '#2a2a2f', danger: '#ff6b81', warning: '#e3a944', success: '#3ccf8e' },
  };
  // A theme.json with an accent, corners and a font but no style, as some workspaces hold it.
  const unstyled = { version: 1, mode: 'auto', accent: '#4f7cff', radius: 14, font: 'system', density: 'comfortable' };
  const atelierStack = FONT_STACKS.atelier;
  const systemStack = FONT_STACKS.system;

  it('is day in light on the mist gradient, wherever no theme was chosen', () => {
    expect(DEFAULT_THEME).toEqual({
      version: 1,
      mode: 'light',
      style: 'day',
      fontSize: 'medium',
      density: 'comfortable',
      background: { kind: 'gradient', preset: 'mist' },
      tileOpacity: 1,
    });
    const standard = {
      mode: 'light', style: 'day', bg: '#f4f5f7', surface: '#ffffff', fg: '#000000', muted: '#494949', accent: '#26303d', accentFg: '#ffffff',
      danger: '#a3001b', warning: '#5e3c00', success: '#00592c', border: '#dcdfe4', radius: 16, font: systemStack, gap: 16, density: 'comfortable',
      fontSize: 'medium', zoom: 1, shadow: STYLE_PRESETS.day.light.shadow, glow: 'none', tileOpacity: 1,
    };
    // Light on every system, before a board, for a file that is missing, no object, empty or names no style that exists.
    for (const dark of [false, true]) expect(resolveTheme(DEFAULT_THEME, dark)).toEqual(standard);
    expect(themeTokenSet(DEFAULT_THEME)).toEqual({ mode: 'light', light: standard, dark: standard });
    for (const raw of ['nope', null, [], { version: 1 }, { version: 1, style: 'glitter' }]) {
      expect(validateTheme(raw, [])).toEqual(DEFAULT_THEME);
    }
    expect(themeBase(undefined)).toEqual(DEFAULT_THEME);
  });

  it('lays the fields of a file that names no style over the standard look', () => {
    const problems: Problem[] = [];
    const validated = validateTheme(unstyled, problems);
    expect(problems).toEqual([]);
    expect(validated).toEqual({ ...DEFAULT_THEME, mode: 'auto', accent: '#4f7cff', radius: 14, font: 'system' });
    expect(themeTokenSet(validated)).toEqual({
      mode: 'auto',
      light: {
        mode: 'light', style: 'day', bg: '#f4f5f7', surface: '#ffffff', fg: '#000000', muted: '#494949', accent: '#2445c5', accentFg: '#ffffff',
        danger: '#a3001b', warning: '#5e3c00', success: '#00592c', border: '#dcdfe4', radius: 14, font: systemStack, gap: 16, density: 'comfortable',
        fontSize: 'medium', zoom: 1, shadow: STYLE_PRESETS.day.light.shadow, glow: 'none', tileOpacity: 1,
      },
      dark: {
        mode: 'dark', style: 'day', bg: '#0c0d10', surface: '#17191d', fg: '#ffffff', muted: '#b9bdc4', accent: '#7ba1ff', accentFg: '#0b0b10',
        danger: '#ff9aa8', warning: '#ffd27a', success: '#6ff0ae', border: '#2c3037', radius: 14, font: systemStack, gap: 16, density: 'comfortable',
        fontSize: 'medium', zoom: 1, shadow: STYLE_PRESETS.day.dark.shadow, glow: 'none', tileOpacity: 1,
      },
    });
  });

  // Files that name a style, as workspaces hold them, and the tokens they resolve to: these never move.
  const atelierLight = {
    mode: 'light', style: 'atelier', bg: '#eeebe4', surface: '#faf8f3', fg: '#1b1917', muted: '#655f56', accent: '#bd4021', accentFg: '#ffffff',
    danger: '#b43225', warning: '#8c5a12', success: '#256c49', border: '#dbd5ca', radius: 10, font: atelierStack, gap: 16, density: 'comfortable',
    fontSize: 'medium', zoom: 1, shadow: '0 1px 0 rgb(27 25 23 / 0.06), 0 4px 14px -6px rgb(27 25 23 / 0.10)', glow: 'none', tileOpacity: 1,
  };
  const atelierDark = {
    mode: 'dark', style: 'atelier', bg: '#141311', surface: '#1d1b18', fg: '#f2ede4', muted: '#a49b8f', accent: '#da5a3c', accentFg: '#0b0b10',
    danger: '#f28374', warning: '#eab964', success: '#6cc494', border: '#2f2b25', radius: 10, font: atelierStack, gap: 16, density: 'comfortable',
    fontSize: 'medium', zoom: 1, shadow: '0 1px 0 rgb(0 0 0 / 0.45), 0 8px 20px -8px rgb(0 0 0 / 0.55)', glow: 'none', tileOpacity: 1,
  };
  const pinned: [string, Record<string, unknown>, ThemeFile, ReturnType<typeof themeTokenSet>][] = [
    [
      "the template's that names atelier",
      { version: 1, mode: 'auto', style: 'atelier', density: 'comfortable' },
      { version: 1, mode: 'auto', style: 'atelier', fontSize: 'medium', density: 'comfortable', background: { kind: 'none' }, tileOpacity: 1 },
      { mode: 'auto', light: atelierLight, dark: atelierDark } as ReturnType<typeof themeTokenSet>,
    ],
    [
      'one the settings wrote for atelier',
      { version: 1, mode: 'auto', style: 'atelier', fontSize: 'medium', density: 'comfortable', background: { kind: 'none' }, tileOpacity: 1 },
      { version: 1, mode: 'auto', style: 'atelier', fontSize: 'medium', density: 'comfortable', background: { kind: 'none' }, tileOpacity: 1 },
      { mode: 'auto', light: atelierLight, dark: atelierDark } as ReturnType<typeof themeTokenSet>,
    ],
    (() => {
      const full = {
        version: 1, mode: 'dark', style: 'paper', fontSize: 'large', density: 'compact', background: { kind: 'gradient', preset: 'dusk', dim: 0.2 },
        tileOpacity: 0.8, palette: 'sage', accent: '#2f9e44', radius: 4, font: 'rounded',
      };
      const tokens = {
        mode: 'dark', style: 'paper', bg: '#111512', surface: '#191f1a', fg: '#ebf0ea', muted: '#95a396', accent: '#3ca94e', accentFg: '#0b0b10',
        danger: '#f4857c', warning: '#e8bc66', success: '#6cc895', border: '#2a332b', radius: 4, font: FONT_STACKS.rounded, gap: 10, density: 'compact',
        fontSize: 'large', zoom: 1.12, shadow: '0 1px 0 rgb(0 0 0 / 0.48), 0 8px 20px -8px rgb(0 0 0 / 0.55)', glow: 'none', tileOpacity: 0.8,
      };
      return ['one the settings wrote with every field', full, full as ThemeFile, { mode: 'dark', light: tokens, dark: tokens } as ReturnType<typeof themeTokenSet>];
    })(),
  ];
  for (const [name, raw, file, tokens] of pinned) {
    it(`keeps the look of ${name}`, () => {
      const problems: Problem[] = [];
      const validated = validateTheme(raw, problems);
      expect(problems).toEqual([]);
      expect(validated).toEqual(file);
      expect(themeTokenSet(validated)).toEqual(tokens);
    });
  }

  it('keeps every named style, whatever the standard is', () => {
    for (const style of THEME_STYLES) {
      const problems: Problem[] = [];
      const validated = validateTheme({ version: 1, style }, problems);
      expect(problems).toEqual([]);
      expect(validated).toEqual(themeBase(style));
      expect(validated).toMatchObject({ mode: 'auto', background: { kind: 'none' }, tileOpacity: 1 });
      expect(validated.accent).toBeUndefined();
      for (const dark of [false, true]) {
        const tokens = resolveTheme(validated, dark);
        expect(tokens.style).toBe(style);
        expect(tokens.radius).toBe(STYLE_PRESETS[style].radius);
      }
    }
    expect(STYLE_PRESETS.atelier.accent).toBe('#c44628');
  });

  it('resolves a theme.json that names clean to clean\'s own fixed tokens and variables', () => {
    const clean = { ...unstyled, style: 'clean' };
    const problems: Problem[] = [];
    const validated = validateTheme(clean, problems);
    expect(problems).toEqual([]);
    for (const dark of [false, true]) {
      const tokens = resolveTheme(validated, dark);
      expect(tokens).toMatchObject({
        ...before[dark ? 'dark' : 'light'],
        mode: dark ? 'dark' : 'light',
        accent: '#4f7cff',
        accentFg: '#ffffff',
        radius: 14,
        font: FONT_STACKS.system,
        gap: 16,
        zoom: 1,
        glow: 'none',
        tileOpacity: 1,
      });
      // Without accent, radius or font in the file, clean sets the same values.
      expect(resolveTheme(themeBase('clean'), dark)).toEqual(tokens);
    }
    const vars = themeCssVariables(resolveTheme(validated, false));
    expect(vars['--board-shadow']).toBe('0 1px 2px rgb(20 20 24 / 0.04), 0 2px 6px -2px rgb(20 20 24 / 0.05)');
    expect(themeCssVariables(resolveTheme(validated, true))['--board-shadow']).toBe('none');
  });

  it('keeps clean\'s rule for text on the accent: white from 3:1, dark on light accents', () => {
    for (const accent of ACCENTS) {
      for (const dark of [false, true]) {
        const tokens = resolveTheme(theme('clean', dark ? 'dark' : 'light', accent, 1), dark);
        expect(contrastRatio(tokens.accentFg, tokens.accent)).toBeGreaterThanOrEqual(3);
      }
    }
    expect(resolveTheme({ ...themeBase('clean'), accent: '#ffff00' }, false).accentFg).toBe('#111113');
  });

  it('keeps its neutral text at 4.5:1 on solid and on translucent tiles', () => {
    for (const mode of ['light', 'dark'] as const) {
      for (const opacity of OPACITIES) {
        const tokens = resolveTheme(theme('clean', mode, undefined, opacity), mode === 'dark');
        for (const text of [tokens.fg, tokens.muted]) expect(lowest(text, grounds(tokens))).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe('the backdrop band behind translucent tiles', () => {
  it('is what its CSS filter does to the darkest and lightest colours', () => {
    for (const mode of ['light', 'dark'] as const) {
      const { filter, low, high } = TILE_BACKDROP[mode];
      const contrast = Number(/contrast\(([\d.]+)\)/.exec(filter)?.[1]);
      const brightness = Number(/brightness\(([\d.]+)\)/.exec(filter)?.[1]);
      // Saturation first: every later step works on each channel alone.
      expect(filter.indexOf('saturate')).toBeLessThan(filter.indexOf('contrast'));
      const squeeze = (v: number) => Math.min(1, Math.max(0, ((v - 0.5) * contrast + 0.5) * brightness));
      expect(squeeze(0)).toBeCloseTo(low, 6);
      expect(squeeze(1)).toBeCloseTo(high, 6);
    }
  });

  it('only applies over a background', () => {
    expect(effectiveTileOpacity({ background: { kind: 'none' }, tileOpacity: 0.6 })).toBe(1);
    expect(effectiveTileOpacity({ background: { kind: 'image' }, tileOpacity: 0.6 })).toBe(0.6);
    expect(resolveTheme({ ...themeBase('atelier'), tileOpacity: 0.6 }, false).tileOpacity).toBe(1);
  });
});

describe('styles, colour plates, fonts and sizes', () => {
  it('gives atelier travertine stone, 10 px radii and kiln terracotta', () => {
    const light = resolveTheme(themeBase('atelier'), false);
    expect(light.style).toBe('atelier');
    expect(light.bg).toBe(COLOR_PLATES.travertine.light.bg);
    expect(light.surface).toBe(COLOR_PLATES.travertine.light.surface);
    expect(light.radius).toBe(10);
    expect(light.font).toBe(FONT_STACKS.atelier);
    expect(light.glow).toBe('none');
  });

  it('lets an explicit colour plate, accent, radius and font win over the style', () => {
    const own = resolveTheme({ ...themeBase('paper'), mode: 'light' }, false);
    expect(own.radius).toBe(6);
    expect(own.font).toBe(FONT_STACKS.serif);
    const chosen = resolveTheme({ ...themeBase('paper'), mode: 'light', palette: 'sage', radius: 20, font: 'rounded', accent: '#000000' }, false);
    expect(chosen).toMatchObject({ bg: COLOR_PLATES.sage.light.bg, surface: COLOR_PLATES.sage.light.surface, radius: 20, font: FONT_STACKS.rounded, accent: '#000000' });
  });

  it('gives neon its glow and shows it dark for auto', () => {
    const neon = themeBase('neon');
    expect(resolveTheme(neon, false).mode).toBe('dark');
    expect(themeTokenSet(neon).mode).toBe('dark');
    expect(resolveTheme({ ...neon, mode: 'light' }, true).mode).toBe('light');
    expect(resolveTheme(neon, false).glow).toMatch(/^0 0 0 1px rgb\(/);
    expect(resolveTheme(themeBase('soft'), false).glow).toBe('none');
  });

  it('turns fontSize into the page\'s zoom', () => {
    const zooms = (['small', 'medium', 'large', 'xlarge'] as const).map((fontSize) => resolveTheme({ ...DEFAULT_THEME, fontSize }, false).zoom);
    expect(zooms).toEqual([0.9, 1, 1.12, 1.25]);
  });

  it('local font stacks only', () => {
    for (const stack of Object.values(FONT_STACKS)) expect(stack).not.toMatch(/url\(|https?:|@import/);
  });

  it('never gives a public page the background', () => {
    const withImage: ThemeFile = { ...DEFAULT_THEME, style: 'atelier', palette: 'clay', background: { kind: 'image', dim: 0.3 }, tileOpacity: 0.7 };
    expect(themeWithoutBackground(withImage)).toEqual({ ...withImage, background: { kind: 'none' }, tileOpacity: 1 });
  });

  it('gives a tile of another account the viewer\'s light or dark, style and text size, and of everything else the style\'s own, from the hub and from the page alike', () => {
    for (const style of THEME_STYLES) {
      for (const mode of ['auto', 'light', 'dark'] as const) {
        // Two people who chose the same three and differ in every other choice: the tile cannot tell them apart.
        const plain: ThemeFile = { ...themeBase(style), mode, fontSize: 'large' };
        const own: ThemeFile = {
          ...plain,
          palette: 'sage',
          accent: '#12ab34',
          radius: 3,
          font: 'mono',
          density: 'compact',
          background: { kind: 'image', dim: 0.2 },
          tileOpacity: 0.7,
        };
        const given = themeTokenSet(themeForAnotherAccount(own));
        expect(given).toEqual(themeTokenSet(themeForAnotherAccount(plain)));
        // What the style has of its own; the three that pass do.
        expect(given).toEqual(themeTokenSet(plain));
        for (const tokens of [given.light, given.dark]) {
          expect(tokens).toMatchObject({ style, fontSize: 'large', radius: STYLE_PRESETS[style].radius, font: STYLE_LOOKS[style].font ?? FONT_STACKS[STYLE_PRESETS[style].font], density: 'comfortable', tileOpacity: 1 });
          expect(JSON.stringify(tokens)).not.toContain('12ab34');
        }
        // The page gives the frame the same, in the scheme in effect, from the person's own tokens.
        for (const dark of [false, true]) {
          const shown = resolveTheme(own, dark);
          expect(tokensForAnotherAccount(shown)).toEqual(shown.mode === 'dark' ? given.dark : given.light);
        }
      }
    }
    // Light or dark, the style and its variant, and the text size do pass.
    const base: ThemeFile = { ...themeBase('soft'), mode: 'light' };
    const one = themeTokenSet(themeForAnotherAccount(base));
    expect(themeTokenSet(themeForAnotherAccount({ ...base, mode: 'dark' }))).not.toEqual(one);
    expect(themeTokenSet(themeForAnotherAccount({ ...base, style: 'paper' }))).not.toEqual(one);
    expect(themeTokenSet(themeForAnotherAccount({ ...base, fontSize: 'xlarge' }))).not.toEqual(one);
    for (const { style, variant } of DRAWN.filter((drawn) => drawn.variant)) {
      const own: ThemeFile = { ...themeBase(style), variant, accent: '#12ab34', font: 'mono', today: 'card', chat: 'float' };
      const given = themeTokenSet(themeForAnotherAccount(own));
      expect(given).toEqual(themeTokenSet({ ...themeBase(style), variant }));
      expect(given.light).toMatchObject({ style, variant, radius: presetOf({ style, variant }).radius });
    }
  });

  it('gives a widget, one\'s own or another account\'s, its fixed set of fields and never the name of a colour plate', () => {
    // The fields a frame gets in board:init, board:theme and the theme set the hub writes into a
    // widget's document; a colour plate adds none.
    const fields = ['mode', 'style', 'bg', 'surface', 'fg', 'muted', 'border', 'accent', 'accentFg', 'danger', 'warning', 'success', 'radius', 'font', 'gap', 'density', 'fontSize', 'zoom', 'shadow', 'glow', 'tileOpacity'];
    for (const palette of [undefined, ...THEME_PALETTES]) {
      const file: ThemeFile = { ...DEFAULT_THEME, ...(palette ? { palette } : {}) };
      for (const dark of [false, true]) expect(Object.keys(resolveTheme(file, dark)).sort()).toEqual([...fields].sort());
      const set = themeTokenSet(file);
      expect(JSON.stringify(set)).not.toContain('palette');
      if (palette) expect(JSON.stringify(set)).not.toContain(`"${palette}"`);
    }
    // The name of a variant is one more, where the board has one; where Today and the chat are is none, nor is the pattern.
    const adjusted: ThemeFile = { ...DEFAULT_THEME, variant: 'paper', today: 'card', chat: 'float', pattern: 'none' };
    expect(Object.keys(resolveTheme(adjusted, false)).sort()).toEqual([...fields, 'variant'].sort());
  });

  it('never reads past its own tables, even for a theme that was not validated', () => {
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
      const unchecked = { ...DEFAULT_THEME, style: name, variant: name, palette: name, font: name, fontSize: name, density: name } as unknown as ThemeFile;
      for (const dark of [false, true]) {
        const tokens = resolveTheme(unchecked, dark);
        expect(tokens.style).toBe(DEFAULT_THEME.style);
        expect(tokens.variant).toBeUndefined();
        expect(tokens.bg).toBe(resolveTheme(DEFAULT_THEME, dark).bg);
        expect(tokens.font).toBe(FONT_STACKS.system);
        expect(tokens.gap).toBe(16);
        expect(tokens.zoom).toBe(1);
      }
      expect(() => themeTokenSet(unchecked)).not.toThrow();
    }
  });
});

describe('theme.json and its fields', () => {
  const validate = (raw: unknown) => {
    const problems: Problem[] = [];
    return { theme: validateTheme(raw, problems), messages: problems.map((p) => `${p.level}: ${p.message}`) };
  };

  it('accepts a full theme with a colour plate', () => {
    const full = {
      version: 1,
      mode: 'auto',
      style: 'atelier',
      palette: 'sage',
      accent: '#c44628',
      radius: 14,
      font: 'atelier',
      fontSize: 'large',
      density: 'comfortable',
      background: { kind: 'gradient', preset: 'travertine', dim: 0.2, blur: 0 },
      tileOpacity: 0.8,
    };
    const { theme: validated, messages } = validate(full);
    expect(messages).toEqual([]);
    expect(validated).toEqual(full);
    expect(checkThemeBody(full)).toEqual({ ok: true, theme: full });
    expect(validate({ background: { kind: 'image' } }).theme.background).toEqual({ kind: 'image' });
  });

  it('falls back per field, and says why', () => {
    const { theme: validated, messages } = validate({
      style: 'glitter',
      palette: 'marble',
      font: 'comic',
      fontSize: 'huge',
      background: { kind: 'gradient', preset: 'rainbow' },
      tileOpacity: 0.2,
    });
    expect(validated).toEqual(DEFAULT_THEME);
    expect(messages).toEqual([
      'error: style must be "day", "glaze", "leaf", "lines", "terminal", "calm", "atelier", "clean", "paper", "contrast", "soft" or "neon"; using "day"',
      'error: palette must be "travertine", "alabaster", "linen", "sage", "slate" or "clay"; using the style\'s own',
      'error: font must be "atelier", "system", "serif", "mono" or "rounded"; using the style\'s own, "system"',
      'error: fontSize must be "small", "medium", "large" or "xlarge"; using "medium"',
      'error: background.preset must be "travertine", "terracotta", "moss", "mist", "ember", "meadow", "dusk" or "aurora"; using {"kind":"gradient","preset":"mist"}',
      'error: tileOpacity must be from 0.6 to 1; using 1',
    ]);
    // A file that names a style falls back to that style's own; one that names none, to the standard look's.
    expect(validate({ style: 'atelier', accent: 'blue', radius: 40 }).messages).toEqual([
      'error: accent must be a hex colour such as "#4f7cff"; using the style\'s own, "#c44628"',
      'error: radius must be from 0 to 24; using the style\'s own, 10',
    ]);
    expect(validate({ accent: 'blue', radius: 40 }).messages).toEqual([
      'error: accent must be a hex colour such as "#4f7cff"; using the style\'s own, "#26303d"',
      'error: radius must be from 0 to 24; using the style\'s own, 16',
    ]);
  });

  it('refuses dim and blur out of range, a picture with fields it does not have, and CSS', () => {
    expect(validate({ style: 'atelier', background: { kind: 'image', dim: 0.9 } }).theme.background).toEqual({ kind: 'none' });
    expect(validate({ background: { kind: 'gradient', preset: 'dusk', blur: 30 } }).theme.background).toEqual(DEFAULT_THEME.background);
    expect(validate({ background: { kind: 'image', url: 'https://example.com/a.png' } }).messages[0]).toMatch(/^error: background/);
    expect(validate({ background: { kind: 'css', value: 'url(x)' } }).messages[0]).toMatch(/^error: background.kind must be/);
    expect(checkThemeBody({ ...DEFAULT_THEME, css: 'body{}' })).toEqual({ ok: false, message: 'css is not a known field and is ignored' });
    expect(checkThemeBody({ ...DEFAULT_THEME, accent: 'red' })).toMatchObject({ ok: false, message: 'accent must be a hex colour such as "#4f7cff"' });
  });
});

/**
 * What shows before the page's script applies a theme, and while a board loads: the stylesheet's
 * root values and the theme-color of index.html. They are a copy of the standard look's tokens in
 * the system's light or dark, by necessity (CSS before any script); this keeps the copy from drifting.
 */
describe('the first paint', () => {
  const shell = new URL('../../shell/', import.meta.url);
  const css = fs.readFileSync(new URL('src/atelier.css', shell), 'utf8');
  const html = fs.readFileSync(new URL('index.html', shell), 'utf8');
  const variables = (block: string) => Object.fromEntries([...block.matchAll(/(--board-[a-z-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value!.trim()]));
  const first = (pattern: RegExp) => {
    const found = pattern.exec(css);
    expect(found, String(pattern)).not.toBeNull();
    return variables(found![1]!);
  };
  const waiting = themeTokenSet({ ...DEFAULT_THEME, mode: 'auto' });
  const expected = (tokens: ThemeTokens) => ({
    '--board-bg': tokens.bg,
    '--board-surface': tokens.surface,
    '--board-fg': tokens.fg,
    '--board-muted': tokens.muted,
    '--board-border': tokens.border,
    '--board-accent': tokens.accent,
    '--board-accent-fg': tokens.accentFg,
    '--board-danger': tokens.danger,
    '--board-warning': tokens.warning,
    '--board-success': tokens.success,
  });

  it('is the standard look in the system\'s light or dark, in the stylesheet and in the theme-color', () => {
    const light = first(/^:root \{([^}]*)\}/m);
    expect(light).toMatchObject({ ...expected(waiting.light), '--board-radius': `${waiting.light.radius}px`, '--board-font': waiting.light.font });
    const dark = first(/@media \(prefers-color-scheme: dark\) \{\s*:root:not\(\[data-mode\]\) \{([^}]*)\}/);
    expect(dark).toEqual(expected(waiting.dark));
    expect(html).toContain(`<meta name="theme-color" content="${waiting.light.bg}" media="(prefers-color-scheme: light)" />`);
    expect(html).toContain(`<meta name="theme-color" content="${waiting.dark.bg}" media="(prefers-color-scheme: dark)" />`);
  });
});

describe('the variants of a look', () => {
  it('are the styles from before the looks for day, whose names are the variants\'; each is offered by one look', () => {
    expect(variantsOf('day')).toEqual(THEME_STYLES.filter((style) => STYLE_LOOKS[style].variantOf === 'day'));
    for (const variant of variantsOf('day')) expect(presetOf({ style: 'day', variant }), variant).toBe(STYLE_PRESETS[variant as ThemeStyle]);
    expect(Object.values(STYLE_VARIANTS).flatMap((of) => Object.keys(of)).sort()).toEqual([...THEME_VARIANTS].sort());
  });

  it('are a whole preset in the place of the look\'s own, light and dark, under the look\'s name', () => {
    const day = resolveTheme({ ...themeBase('day'), variant: 'paper' }, false);
    const paper = resolveTheme(themeBase('paper'), false);
    expect(day).toEqual({ ...paper, style: 'day', variant: 'paper' });
    // Neon is dark first, as a variant too; light or dark is the person's.
    expect(resolveTheme({ ...themeBase('day'), variant: 'neon' }, false).mode).toBe('dark');
    expect(themeTokenSet({ ...themeBase('day'), variant: 'neon' }).mode).toBe('dark');
    expect(resolveTheme({ ...themeBase('day'), variant: 'neon', mode: 'light' }, true).mode).toBe('light');
    // Another accent, plate, corners and font go over a variant as over a style.
    expect(resolveTheme({ ...themeBase('day'), variant: 'paper', palette: 'sage', radius: 3, font: 'mono' }, false)).toMatchObject({ bg: COLOR_PLATES.sage.light.bg, radius: 3, font: FONT_STACKS.mono });
  });

  it('say nothing in a look that does not have them', () => {
    for (const style of THEME_STYLES) {
      for (const variant of THEME_VARIANTS.filter((name) => !variantsOf(style).includes(name))) {
        expect(resolveTheme({ ...themeBase(style), variant }, false), `${style} ${variant}`).toEqual(resolveTheme(themeBase(style), false));
      }
    }
  });

  it('are checked with their look; the places of Today and the chat are two names each, the pattern is one of five', () => {
    const read = (raw: unknown) => {
      const problems: Problem[] = [];
      return { theme: validateTheme(raw, problems), problems: problems.map((p) => p.message) };
    };
    expect(read({ style: 'day', variant: 'paper', today: 'card', chat: 'float' })).toEqual({ theme: { ...themeBase('day'), variant: 'paper', today: 'card', chat: 'float' }, problems: [] });
    // In whatever order the file has them.
    expect(read({ variant: 'amber', style: 'terminal' })).toEqual({ theme: { ...themeBase('terminal'), variant: 'amber' }, problems: [] });
    expect(read({ style: 'lines', variant: 'paper' })).toEqual({ theme: themeBase('lines'), problems: ['variant is "paper", which "lines" does not have (it has "mint", "butter", "sky" or "stone"); using the style\'s own'] });
    expect(read({ style: 'glaze', variant: 'paper' }).problems).toEqual(['variant is "paper", which "glaze" does not have; using the style\'s own']);
    expect(read({ style: 'day', variant: '#ff0000' }).problems.join()).toMatch(/^variant must be "calm", .* or "blue"; using the style's own$/);
    expect(read({ today: 'left' }).problems).toEqual(['today must be "headline" or "card"; using the style\'s own']);
    expect(read({ chat: 'top' }).problems).toEqual(['chat must be "bar" or "float"; using the style\'s own']);
    for (const pattern of THEME_PATTERNS) expect(read({ style: 'glaze', pattern })).toEqual({ theme: { ...themeBase('glaze'), pattern }, problems: [] });
    expect(read({ style: 'glaze', pattern: 'stripes' })).toEqual({ theme: themeBase('glaze'), problems: ['pattern must be "arches", "leaves", "diamonds", "checks" or "none"; using the style\'s own'] });
    // The board page's own change is refused as a whole.
    expect(checkThemeBody({ ...themeBase('glaze'), pattern: 'name' })).toMatchObject({ ok: false });
    expect(checkThemeBody({ ...DEFAULT_THEME, variant: 'paper', today: 'card' })).toEqual({ ok: true, theme: { ...DEFAULT_THEME, variant: 'paper', today: 'card' } });
    expect(checkThemeBody({ ...DEFAULT_THEME, variant: 'mint' })).toMatchObject({ ok: false });
  });
});

/** What serves the tiles decides the same in Rust (crates/rules/src/theme), and is held to these cases as well. */
describe('what a tile is given', () => {
  const cases = JSON.parse(fs.readFileSync(new URL('../../docs/test-vectors/theme.json', import.meta.url), 'utf8')) as {
    tokens: { file: unknown; tokens: unknown; css: string }[];
    wrong: { file: unknown; theme: unknown; problems: string[] }[];
  };

  it.each(cases.tokens)('of $file', ({ file, tokens, css }) => {
    const problems: Problem[] = [];
    const given = themeTokenSet(validateTheme(file, problems));
    expect(problems).toEqual([]);
    expect(given).toEqual(tokens);
    expect(createHash('sha256').update(tileLook(given.light)).digest('hex')).toBe(css);
  });

  it.each(cases.wrong)('says what is wrong with $file', ({ file, theme: read, problems }) => {
    const said: Problem[] = [];
    expect(validateTheme(file, said)).toEqual(read);
    expect(said.map((p) => p.message)).toEqual(problems);
  });
});
