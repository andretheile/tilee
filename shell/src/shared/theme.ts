// Theme data (theme.json) and the tokens derived from it. The hub, the shell and the widget SDK all
// use the same tokens, so a widget looks like it belongs to the board it sits on. The values of the styles are in
// theme/presets.ts, the arithmetic with colours in theme/colour.ts.
//
// A style preset sets the palette for light and dark, the accent, the corner
// radius, the font, the tile shadow and, for `neon`, a glow. A colour plate, when theme.json names
// one, replaces the style's palette with one of a fixed list (COLOR_PLATES); no colour of it comes
// from the file. A variant (STYLE_VARIANTS) is another whole preset for the same look, and so is a look
// of the person's own (`wears`), whose values the hub read from their file. `clean` is a plainer look for a board that names it.
//
// Every other preset keeps text at WCAG AA (4.5:1; `day`, `calm` and `contrast` at AAA, 7:1) in light and dark with
// any accent: the accent's shade is moved in OKLCH lightness, keeping its hue, until it reads as text
// on the tile and the page, and `accentFg` is whichever of white and ink reads on it. When tiles are
// translucent over a background, the text colours are also checked against the darkest (light mode)
// or lightest (dark mode) colour a tile can take: the shell compresses what is behind a tile into a
// known band with its backdrop filter (TILE_BACKDROP), so that colour is known. shell/test/theme.test.ts
// checks all of this for every preset, both modes and a spread of accents.

import type { ThemeDensity, ThemeFile, ThemeFont, ThemeFontSize, ThemeStyle, ThemeVariant } from './theme-file.ts';
import { STYLE_LOOKS, wornTheme } from './looks.ts';
import { partsOpacity, partsOver, type LookParts } from './parts.ts';
import { painted, paintedAccent, paintedPalette, paintOf, STANDARD_MIX, type Painted } from './theme/paints.ts';
import { accentForeground, contrastRatio, ensureContrast, hexToRgb, normalizeHexColor, over, withAlpha } from './theme/colour.ts';
import { COLOR_PLATES, own, presetOf, STYLE_PRESETS, STYLE_VARIANTS } from './theme/presets.ts';

export { accentForeground, contrastRatio, ensureContrast, hexToRgb, normalizeHexColor, rgbToHex, withAlpha } from './theme/colour.ts';
export { ownPaint, PAINT_COUNT, painted, paintOf, STANDARD_MIX } from './theme/paints.ts';
export { COLOR_PLATES, presetOf, STYLE_PRESETS, STYLE_VARIANTS, variantsOf } from './theme/presets.ts';

/**
 * The standard look: the `tilee` style in light, with the style's own mix of colours.
 * It is what shows where no theme was chosen (the pages before a board, Explore, a board whose
 * theme.json is missing or names no style, a public page whose board has none), what "Back to the
 * defaults" writes, and the theme.json of a new board, written out as the settings write it.
 */
export const DEFAULT_THEME: ThemeFile = {
  version: 1,
  mode: 'light',
  style: 'tilee',
  fontSize: 'medium',
  density: 'comfortable',
  background: { kind: 'none' },
  tileOpacity: 1,
};

/**
 * What a theme.json's own fields are laid over. A file that names a style keeps that style's look:
 * for what it leaves out it gets mode `auto`, no background, medium text, comfortable spacing, solid
 * tiles, and the style's own palette, accent, radius and font. A file that names no style (or none
 * that exists) gets the standard look, DEFAULT_THEME, as a whole.
 */
export function themeBase(style: unknown): ThemeFile {
  if (!own(STYLE_PRESETS, style)) return { ...DEFAULT_THEME, background: { ...DEFAULT_THEME.background } };
  return {
    version: 1,
    mode: 'auto',
    style: style as ThemeStyle,
    fontSize: 'medium',
    density: 'comfortable',
    background: { kind: 'none' },
    tileOpacity: 1,
  };
}

/**
 * Resolved theme, as handed to widgets in `board.theme`: every widget, one's own and another
 * account's, gets exactly these fields, but for the last two (looks.ts, `lookForTile`). A colour plate is not among them: its
 * colours are already in `bg`, `surface` and the rest, so its name never reaches a frame.
 */
export interface ThemeTokens {
  /** The colour scheme in effect. `auto` in theme.json is resolved against the viewer's system. */
  mode: 'light' | 'dark';
  style: ThemeStyle;
  /** The style's variant, where the board has one. */
  variant?: ThemeVariant;
  bg: string;
  /** The tile colour, always solid here; `--board-surface` is transparent while tiles are translucent. */
  surface: string;
  fg: string;
  muted: string;
  border: string;
  /** The accent as it is used for text and fills, in a shade that reads on `surface` and `bg`. */
  accent: string;
  accentFg: string;
  danger: string;
  warning: string;
  success: string;
  /** Corner radius in pixels. */
  radius: number;
  /** CSS font-family stack. */
  font: string;
  /** Space between tiles in pixels. */
  gap: number;
  density: ThemeDensity;
  fontSize: ThemeFontSize;
  /** The factor the SDK applies to a widget's root element for `fontSize`. */
  zoom: number;
  /** The preset's tile shadow, or `none`. */
  shadow: string;
  /** A glow in the accent colour (`neon`), or `none`. */
  glow: string;
  /** How solid tiles are: below 1 while there is a background behind them, and 0 where the page paints a tile of another account. */
  tileOpacity: number;
  /** The colours of the tiles, in a look that gives each its own. A tile is given the colours of its own and none of this. */
  paints?: TilePaints;
  /** How the look draws its parts. A tile is given those inside it as CSS (looks.ts, `tileLook`). */
  parts?: LookParts;
  /** CSS of the person's own, for the inside of their own tiles. */
  tileCss?: string;
}

/** The seven colours that show, and which of them the person chose for which tile. */
export interface TilePaints {
  mix: readonly string[];
  of?: Record<string, number>;
}

/** Both colour schemes for one theme.json, so a document can pick before the shell answers. */
export interface ThemeTokenSet {
  mode: ThemeFile['mode'];
  light: ThemeTokens;
  dark: ThemeTokens;
}

export const FONT_STACKS: Record<ThemeFont, string> = {
  // The page loads Plus Jakarta Sans for its own chrome. A widget's frame cannot load it (the widget
  // policy allows fonts only as data: addresses), so in a tile this stack falls to the system font
  // unless the viewer has Plus Jakarta Sans installed.
  atelier:
    '"Plus Jakarta Sans", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  system:
    'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  // Paper and a theme that names `serif` or `mono` keep these stacks unchanged (a named style
  // is never changed by the product); the bundled Newsreader and JetBrains Mono are atelier's chrome only.
  serif: 'ui-serif, "New York", "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif',
  mono: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
  // Local fonts only: nothing is ever loaded from another site.
  rounded:
    'ui-rounded, "SF Pro Rounded", "Hiragino Maru Gothic ProN", Quicksand, Comfortaa, Manjari, "Arial Rounded MT", "Arial Rounded MT Bold", Calibri, source-sans-pro, sans-serif',
  plain: '"MS Sans Serif", "Microsoft Sans Serif", Arial, "Liberation Sans", Helvetica, sans-serif',
};

/** `fontSize` as the zoom factor the SDK applies to a widget's root element. */
const FONT_ZOOM: Record<ThemeFontSize, number> = { small: 0.9, medium: 1, large: 1.12, xlarge: 1.25 };

const GAPS: Record<ThemeDensity, number> = { comfortable: 16, compact: 10 };

/**
 * What the shell puts behind a translucent tile: a blur, and a squeeze of the colours behind it into
 * a band (per channel, 0 to 1, in sRGB) near the page's own lightness. CSS filter functions work in
 * sRGB: contrast(c) maps v to (v - 0.5) c + 0.5, brightness(b) multiplies, and each step is clamped.
 * Saturation is raised first, so the band still holds after it. Light: (v - 0.5) 0.42 + 0.5 in
 * 0.29..0.71, times 1.4 in 0.406..0.994. Dark: times 0.6 in 0.174..0.426. The darkest (light mode) or
 * lightest (dark mode) end is what text must read on. shell/test/theme.test.ts checks the arithmetic,
 * and an end-to-end test measures it in the browser.
 */
export const TILE_BACKDROP = {
  light: { filter: 'blur(18px) saturate(1.8) contrast(0.42) brightness(1.4)', low: 0.406, high: 0.994 },
  dark: { filter: 'blur(18px) saturate(1.8) contrast(0.42) brightness(0.6)', low: 0.174, high: 0.426 },
} as const;

/**
 * The colour a translucent tile shows at worst for dark text (light mode: the darkest end of the
 * backdrop band) or for light text (dark mode: the lightest end).
 */
export function worstTileColour(surface: string, tileOpacity: number, mode: 'light' | 'dark'): string {
  const band = TILE_BACKDROP[mode];
  const v = mode === 'light' ? band.low : band.high;
  return over(surface, tileOpacity, [v, v, v]);
}

const WHITE = '#ffffff';
const INK = '#0b0b10';
/** So much of the ink is in the thin tints of the page and the tiles that text stands on too: behind a figure, a tag, a row. */
const TINT = 0.08;

/** The light or dark scheme a theme shows on a system that prefers `systemPrefersDark`. */
export function themeScheme(theme: Pick<ThemeFile, 'mode' | 'style' | 'variant' | 'wears'>, systemPrefersDark: boolean): 'light' | 'dark' {
  if (theme.mode !== 'auto') return theme.mode;
  if (own(STYLE_PRESETS, theme.style) && presetOf(theme).darkFirst) return 'dark';
  return systemPrefersDark ? 'dark' : 'light';
}

/** Whether tiles are translucent: below 1, and only over a background. */
export function effectiveTileOpacity(theme: Pick<ThemeFile, 'background' | 'tileOpacity'>): number {
  if (!theme.background || theme.background.kind === 'none') return 1;
  const value = theme.tileOpacity;
  return typeof value === 'number' && value >= 0.6 && value < 1 ? value : 1;
}

/** The own accent of a style, of its variant, or of the person's own look, in light or dark. */
export function presetAccent(theme: Pick<ThemeFile, 'style' | 'variant' | 'wears'>, mode: 'light' | 'dark'): string {
  const preset = presetOf(theme);
  return (mode === 'dark' ? preset.accentDark : undefined) ?? preset.accent;
}

export function resolveTheme(file: ThemeFile, systemPrefersDark: boolean): ThemeTokens {
  // A style that is missing or unknown is the standard look's; validateTheme never leaves one out.
  const style: ThemeStyle = own(STYLE_PRESETS, file.style) ? file.style : DEFAULT_THEME.style;
  const look = STYLE_LOOKS[style];
  const theme = wornTheme({ ...file, style });
  // A variant that is none of this style's says nothing.
  const { wears } = theme;
  const variant = !wears && own(STYLE_VARIANTS[style] ?? {}, theme.variant) ? theme.variant : undefined;
  const preset = presetOf({ style, variant, wears });
  const mode = themeScheme({ mode: theme.mode, style, variant, wears }, systemPrefersDark);
  const plate = own(COLOR_PLATES, theme.palette);
  const paints = look.paints && { ...theme.paints, mix: theme.paints?.mix ?? look.paints };
  const palette = paints ? paintedPalette(paints.mix, mode, preset[mode]) : plate ? plate[mode] : preset[mode];
  const customPalette = plate !== undefined;
  // A style that is drawn in its own way has no other parts.
  const parts = look.own?.length ? undefined : partsOver(theme.parts, wears?.parts);
  const tileOpacity = theme.background.kind === 'none' ? partsOpacity(parts) : effectiveTileOpacity(theme);
  const tileCss = (theme.css ?? wears?.css)?.tiles;
  const chosen = paints ? paintedAccent(paints.mix, mode) : (normalizeHexColor(theme.accent ?? '') ?? presetAccent({ style, variant, wears }, mode));
  const direction = mode === 'light' ? 'darker' : 'lighter';

  // Where text sits: tiles and the page, and while tiles are translucent the worst a tile can be.
  let grounds = [palette.surface, palette.bg];
  if (tileOpacity < 1) grounds.push(worstTileColour(palette.surface, tileOpacity, mode));

  let colours: Pick<ThemeTokens, 'fg' | 'muted' | 'accent' | 'accentFg' | 'danger' | 'warning' | 'success'>;
  if (preset.minContrast === null && !customPalette) {
    // clean with its own palette: unchanged to the pixel. Over a translucent tile neutral text keeps 4.5:1.
    const keep = (c: string) => (tileOpacity < 1 ? ensureContrast(c, grounds, 4.5, direction) : c);
    colours = {
      fg: keep(palette.fg),
      muted: keep(palette.muted),
      accent: chosen,
      accentFg: accentForeground(chosen),
      danger: palette.danger,
      warning: palette.warning,
      success: palette.success,
    };
  } else {
    const min = preset.minContrast ?? 4.5;
    let fg = palette.fg;
    if (wears) {
      // Colours that nobody at Tilee chose also have to read on the thin tints of all that, which come
      // from the ink: it is moved first, and then everything is measured on what it gives. Another ink
      // makes other tints; it moves one way only, so this comes to an end.
      const plain = grounds;
      const tinted = (ink: string) => [...plain, ...plain.map((ground) => over(ink, TINT, hexToRgb(ground)))];
      fg = ensureContrast(fg, plain, min, direction);
      for (let before = ''; before !== fg; ) {
        before = fg;
        grounds = tinted(fg);
        fg = ensureContrast(fg, grounds, min, direction);
      }
    }
    const text = (c: string) => ensureContrast(c, grounds, min, direction);
    let accent = text(chosen);
    const accentFg = contrastRatio(WHITE, accent) >= contrastRatio(INK, accent) ? WHITE : INK;
    accent = ensureContrast(accent, [accentFg], min, accentFg === WHITE ? 'darker' : 'lighter');
    colours = {
      fg: text(fg),
      muted: text(palette.muted),
      accent,
      accentFg,
      danger: text(palette.danger),
      warning: text(palette.warning),
      success: text(palette.success),
    };
  }

  const glow = !preset.glow
    ? 'none'
    : mode === 'dark'
      ? `0 0 0 1px ${withAlpha(colours.accent, 0.32)}, 0 0 24px -6px ${withAlpha(colours.accent, 0.55)}`
      : `0 0 0 1px ${withAlpha(colours.accent, 0.22)}, 0 10px 26px -12px ${withAlpha(colours.accent, 0.5)}`;
  const fontSize = theme.fontSize ?? 'medium';
  return {
    mode,
    style,
    ...(variant ? { variant } : {}),
    bg: palette.bg,
    surface: palette.surface,
    ...colours,
    border: palette.border,
    radius: theme.radius ?? preset.radius,
    font: (theme.font === undefined ? look.font : undefined) ?? own(FONT_STACKS, theme.font ?? preset.font) ?? FONT_STACKS.system,
    gap: own(GAPS, theme.density) ?? GAPS.comfortable,
    density: theme.density,
    fontSize,
    zoom: own(FONT_ZOOM, fontSize) ?? 1,
    shadow: palette.shadow,
    glow,
    tileOpacity,
    ...(paints ? { paints } : {}),
    ...(parts ? { parts } : {}),
    ...(tileCss ? { tileCss } : {}),
  };
}

export function themeTokenSet(theme: ThemeFile): ThemeTokenSet {
  // A dark-first style shows dark for `auto`, before the shell answers too.
  const mode = theme.mode === 'auto' && own(STYLE_PRESETS, theme.style) && presetOf(theme).darkFirst ? 'dark' : theme.mode;
  return { mode, light: resolveTheme(theme, false), dark: resolveTheme(theme, true) };
}

/**
 * What a tile of another account gets of the viewer's own theme: light or dark, the style preset or
 * its variant, and the text size, which the person may need to read it, and of everything else the preset's own
 * (its palette, accent, radius and font, comfortable spacing, solid tiles). The tile reads its theme,
 * and can send what it reads to its owner in a query or a write: the free values (an accent colour, a
 * radius, the tiles' opacity) and the rest of the person's choices together would tell viewers apart,
 * and the same viewer in every tile.
 */
export function themeForAnotherAccount(theme: Pick<ThemeFile, 'mode' | 'style' | 'variant' | 'fontSize'>): ThemeFile {
  return { version: 1, mode: theme.mode, style: theme.style, ...(theme.variant ? { variant: theme.variant } : {}), fontSize: theme.fontSize, density: 'comfortable', background: { kind: 'none' }, tileOpacity: 1 };
}

/**
 * The same for the page, from the viewer's resolved tokens: what the hub put into the tile's document, in the scheme in effect.
 * In a look whose tiles have colours of their own, the tile `ref` is told no colour: its page lets through what the board paints
 * behind it, and learns only whether it is written on that in ink or in white.
 */
export function tokensForAnotherAccount(tokens: ThemeTokens, ref: string): ThemeTokens {
  const plain = resolveTheme(themeForAnotherAccount(tokens), tokens.mode === 'dark');
  if (!tokens.paints) return plain;
  const { mode, paints } = tokens;
  const deep = mode === 'light' && painted(paints.mix, paintOf(ref, paints), mode).deep;
  // What reads on the colour that is hardest to write on, the sage or the red, reads on the others too.
  const { surface } = painted(STANDARD_MIX, deep ? 3 : 2, mode);
  return { ...inPaint(plain, painted(STANDARD_MIX, deep ? 7 : 4, mode)), bg: surface, surface, accentFg: surface, tileOpacity: 0 };
}

/** `tokens` on a colour of its own, each that is written with moved to where it reads there. */
export function inPaint(tokens: ThemeTokens, { deep, surface, fg, muted, border }: Painted): ThemeTokens {
  const mode = deep ? 'dark' : 'light';
  const { danger, warning, success } = STYLE_PRESETS[tokens.style][mode];
  const reads = (colour: string) => ensureContrast(colour, [surface], 7, deep ? 'lighter' : 'darker');
  return { ...tokens, mode, bg: surface, surface, fg, muted, border, accent: fg, accentFg: surface, danger: reads(danger), warning: reads(warning), success: reads(success) };
}

/** The tokens of a tile or a folder of the board, in its own colour where the look gives it one. */
export function tileTokens(tokens: ThemeTokens, ref: string): ThemeTokens {
  const { paints, mode } = tokens;
  return paints ? inPaint(tokens, painted(paints.mix, paintOf(ref, paints), mode)) : tokens;
}

/**
 * The CSS variables a widget gets from the board's theme. The widget SDK has its own copy of this mapping.
 * While tiles are translucent, `--board-surface` is transparent for widgets: the tile paints the
 * translucent colour itself, so a widget that paints its surface does not paint it twice.
 */
export function themeCssVariables(tokens: ThemeTokens): Record<string, string> {
  return {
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
    '--board-radius': `${tokens.radius}px`,
    '--board-font': tokens.font,
    '--board-gap': `${tokens.gap}px`,
    '--board-shadow': tokens.shadow,
    '--board-glow': tokens.glow,
  };
}
