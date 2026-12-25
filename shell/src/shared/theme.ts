// Theme data (theme.json) and the tokens derived from it. The hub, the shell and the widget SDK all
// use the same tokens, so a widget looks like it belongs to the board it sits on.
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

import type {
  Palette,
  ThemeDensity,
  ThemeFile,
  ThemeFont,
  ThemeFontSize,
  ThemePalette,
  ThemeStyle,
  ThemeVariant,
} from './types.ts';
import { STYLE_LOOKS, wornTheme } from './looks.ts';

/**
 * The standard look: the `day` style in light, on the mist gradient, with the style's own accent.
 * It is what shows where no theme was chosen (the pages before a board, Explore, a board whose
 * theme.json is missing or names no style, a public page whose board has none), what "Back to the
 * defaults" writes, and the theme.json of a new board, written out as the settings write it.
 */
export const DEFAULT_THEME: ThemeFile = {
  version: 1,
  mode: 'light',
  style: 'day',
  fontSize: 'medium',
  density: 'comfortable',
  background: { kind: 'gradient', preset: 'mist' },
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
 * account's, gets exactly these fields. A colour plate is not among them: its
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
  /** How solid tiles are: below 1 only while there is a background behind them. */
  tileOpacity: number;
}

/** Both colour schemes for one theme.json, so a document can pick before the shell answers. */
export interface ThemeTokenSet {
  mode: ThemeFile['mode'];
  light: ThemeTokens;
  dark: ThemeTokens;
}

interface StylePreset {
  light: Palette;
  dark: Palette;
  accent: string;
  /** The accent in dark, where a lighter shade of `accent` would not do. */
  accentDark?: string;
  radius: number;
  font: ThemeFont;
  /** The contrast every text colour keeps: AA (4.5) or AAA (7). Null for `clean`, which keeps its look. */
  minContrast: number | null;
  glow: boolean;
  /** `auto` means dark for this style. */
  darkFirst: boolean;
}

/**
 * Adjustable material colour plates (light & dark), selectable in Settings independently of the
 * style preset, accent, radii and background. Every colour is checked against WCAG AA/AAA in OKLCH.
 */
export const COLOR_PLATES: Record<ThemePalette, { light: Palette; dark: Palette }> = {
  // Warm stone and porcelain (atelier's own plate).
  travertine: {
    light: {
      bg: '#eeebe4',
      surface: '#faf8f3',
      fg: '#1b1917',
      muted: '#655f56',
      border: '#dbd5ca',
      danger: '#b43225',
      warning: '#8c5a12',
      success: '#256c49',
      shadow: '0 1px 0 rgb(27 25 23 / 0.06), 0 4px 14px -6px rgb(27 25 23 / 0.10)',
    },
    dark: {
      bg: '#141311',
      surface: '#1d1b18',
      fg: '#f2ede4',
      muted: '#a49b8f',
      border: '#2f2b25',
      danger: '#f28374',
      warning: '#eab964',
      success: '#6cc494',
      shadow: '0 1px 0 rgb(0 0 0 / 0.45), 0 8px 20px -8px rgb(0 0 0 / 0.55)',
    },
  },
  // Cool gallery mineral white & machined graphite.
  alabaster: {
    light: {
      bg: '#eceef1',
      surface: '#f9fafb',
      fg: '#14171c',
      muted: '#59616d',
      border: '#d6dbe2',
      danger: '#ba2d42',
      warning: '#8c5a12',
      success: '#1c734b',
      shadow: '0 1px 0 rgb(18 22 28 / 0.05), 0 4px 12px -6px rgb(18 22 28 / 0.09)',
    },
    dark: {
      bg: '#101214',
      surface: '#181b1f',
      fg: '#edf0f4',
      muted: '#98a1ae',
      border: '#292e36',
      danger: '#ff7d91',
      warning: '#ebb85e',
      success: '#5ece96',
      shadow: '0 1px 0 rgb(0 0 0 / 0.5), 0 8px 20px -8px rgb(0 0 0 / 0.55)',
    },
  },
  // Unbleached cotton & warm ink.
  linen: {
    light: {
      bg: '#f4f0e6',
      surface: '#fdfbf6',
      fg: '#211d18',
      muted: '#665d50',
      border: '#dfd7c6',
      danger: '#ad3227',
      warning: '#875710',
      success: '#2d6d43',
      shadow: '0 1px 0 rgb(60 46 24 / 0.06), 0 4px 12px -6px rgb(60 46 24 / 0.09)',
    },
    dark: {
      bg: '#171512',
      surface: '#211e1a',
      fg: '#f2ece0',
      muted: '#aba08e',
      border: '#353028',
      danger: '#f28779',
      warning: '#ebbc68',
      success: '#7bc992',
      shadow: '0 1px 0 rgb(0 0 0 / 0.45), 0 8px 20px -8px rgb(0 0 0 / 0.55)',
    },
  },
  // Quiet botanical mineral green & deep moss stone.
  sage: {
    light: {
      bg: '#e9ece6',
      surface: '#f7f8f5',
      fg: '#171e18',
      muted: '#566257',
      border: '#d3d9ce',
      danger: '#b4342d',
      warning: '#865b12',
      success: '#1f6d46',
      shadow: '0 1px 0 rgb(20 32 22 / 0.05), 0 4px 12px -6px rgb(20 32 22 / 0.09)',
    },
    dark: {
      bg: '#111512',
      surface: '#191f1a',
      fg: '#ebf0ea',
      muted: '#95a396',
      border: '#2a332b',
      danger: '#f4857c',
      warning: '#e8bc66',
      success: '#6cc895',
      shadow: '0 1px 0 rgb(0 0 0 / 0.48), 0 8px 20px -8px rgb(0 0 0 / 0.55)',
    },
  },
  // Architectural dusk slate & midnight stone.
  slate: {
    light: {
      bg: '#e8ebf1',
      surface: '#f6f8fb',
      fg: '#151923',
      muted: '#555e70',
      border: '#d2d8e4',
      danger: '#b83049',
      warning: '#8a5912',
      success: '#1d714f',
      shadow: '0 1px 0 rgb(18 24 40 / 0.06), 0 4px 14px -6px rgb(18 24 40 / 0.10)',
    },
    dark: {
      bg: '#0f1218',
      surface: '#171c24',
      fg: '#ecf0f8',
      muted: '#95a0b4',
      border: '#28303e',
      danger: '#ff7d95',
      warning: '#ecbc64',
      success: '#61cb9c',
      shadow: '0 1px 0 rgb(0 0 0 / 0.5), 0 8px 20px -8px rgb(0 0 0 / 0.58)',
    },
  },
  // Warm kiln clay sand & espresso ceramic.
  clay: {
    light: {
      bg: '#efe7e0',
      surface: '#fbf7f3',
      fg: '#231a16',
      muted: '#6b5a52',
      border: '#decec2',
      danger: '#b02e26',
      warning: '#8a5610',
      success: '#296c48',
      shadow: '0 1px 0 rgb(56 34 22 / 0.06), 0 4px 14px -6px rgb(56 34 22 / 0.10)',
    },
    dark: {
      bg: '#181311',
      surface: '#221b18',
      fg: '#f5ece6',
      muted: '#b09d93',
      border: '#382d28',
      danger: '#f58478',
      warning: '#eebc68',
      success: '#73c898',
      shadow: '0 1px 0 rgb(0 0 0 / 0.48), 0 8px 20px -8px rgb(0 0 0 / 0.56)',
    },
  },
};

/** The palettes. Values are design decisions; the contrast test guards what they must keep. */
export const STYLE_PRESETS: Record<ThemeStyle, StylePreset> = {
  // The updated original, "Calm" in the settings: calm's 7:1 text with a cool ink for an accent, and
  // tiles that stand above the page in dark too. Its second text level and its lines keep their
  // measure on the mist gradient, where Today sets its text without a plate.
  day: {
    light: {
      bg: '#f4f5f7',
      surface: '#ffffff',
      fg: '#000000',
      muted: '#494949',
      border: '#dcdfe4',
      danger: '#a3001b',
      warning: '#5e3c00',
      success: '#00592c',
      shadow: '0 0 0 1px rgb(17 24 39 / 0.07), 0 1px 2px rgb(17 24 39 / 0.05), 0 8px 20px -12px rgb(17 24 39 / 0.18)',
    },
    dark: {
      bg: '#0c0d10',
      surface: '#17191d',
      fg: '#ffffff',
      muted: '#b9bdc4',
      border: '#2c3037',
      danger: '#ff9aa8',
      warning: '#ffd27a',
      success: '#6ff0ae',
      shadow: 'inset 0 1px 0 rgb(255 255 255 / 0.05), 0 0 0 1px rgb(255 255 255 / 0.06), 0 8px 20px -10px rgb(0 0 0 / 0.6)',
    },
    accent: '#26303d',
    accentDark: '#e6e9ef',
    radius: 16,
    font: 'system',
    minContrast: 7,
    glow: false,
    darkFirst: false,
  },
  // White tiles with a line of grout between them. The accent is the glaze: the page mixes the day, the
  // folders and the grout from it (looks/tones.ts), so these greys have hardly a hue of their own.
  glaze: {
    light: {
      bg: '#f3f5f3',
      surface: '#ffffff',
      fg: '#131b18',
      muted: '#3b4743',
      border: '#c9d1cd',
      danger: '#8f1028',
      warning: '#6b3d00',
      success: '#0c5233',
      shadow: 'none',
    },
    dark: {
      bg: '#0e1412',
      surface: '#17201d',
      fg: '#f1f5f2',
      muted: '#b8c4be',
      border: '#37443f',
      danger: '#ffa8b0',
      warning: '#f3c468',
      success: '#8fdcb4',
      shadow: 'none',
    },
    accent: '#0b4f3c',
    accentDark: '#8fd3b4',
    radius: 3,
    font: 'system',
    minContrast: 7,
    glow: false,
    darkFirst: false,
  },
  // Printed in black on white, or the other way round, with one red (`danger`), for today and for what
  // is overdue. A warning is a word in the ink, so amber and green are left to the page's small marks.
  leaf: {
    light: {
      bg: '#ffffff',
      surface: '#ffffff',
      fg: '#111111',
      muted: '#4a4a4a',
      border: '#bdbdbd',
      danger: '#9c0c17',
      warning: '#5e3c00',
      success: '#00561d',
      shadow: 'none',
    },
    dark: {
      bg: '#131313',
      surface: '#131313',
      fg: '#f3f3f0',
      muted: '#b8b8b4',
      border: '#4c4c4a',
      danger: '#ff9d94',
      warning: '#f3c468',
      success: '#8fe39a',
      shadow: 'none',
    },
    accent: '#111111',
    accentDark: '#f3f3f0',
    radius: 0,
    font: 'system',
    minContrast: 7,
    glow: false,
    darkFirst: false,
  },
  // Two colours, blotting paper and ink, which change places in the dark. The list stands on `bg`, what
  // is open on the paler `surface`. No third colour says a state: a word does.
  lines: {
    light: {
      bg: '#f7cdc6',
      surface: '#fdeeeb',
      fg: '#1b1d52',
      muted: '#33355e',
      border: '#cfa3a6',
      danger: '#1b1d52',
      warning: '#1b1d52',
      success: '#1b1d52',
      shadow: 'none',
    },
    dark: {
      bg: '#171a3d',
      surface: '#0f1130',
      fg: '#f7cdc6',
      muted: '#d9b3b4',
      border: '#54557f',
      danger: '#f7cdc6',
      warning: '#f7cdc6',
      success: '#f7cdc6',
      shadow: 'none',
    },
    accent: '#1b1d52',
    accentDark: '#f7cdc6',
    radius: 0,
    font: 'system',
    minContrast: 7,
    glow: false,
    darkFirst: false,
  },
  // One ink on one paper, black on white or the other way round. Colour says only a state; the accent
  // is the ink itself until the person chooses one, which then shows in links and in what is chosen.
  terminal: {
    light: {
      bg: '#ffffff',
      surface: '#ffffff',
      fg: '#111111',
      muted: '#444444',
      border: '#8a8a8a',
      danger: '#a30000',
      warning: '#5e3c00',
      success: '#00561d',
      shadow: 'none',
    },
    dark: {
      bg: '#0a0a0a',
      surface: '#0a0a0a',
      fg: '#e6e6e6',
      muted: '#b2b2b2',
      border: '#6e6e6e',
      danger: '#ff9c9c',
      warning: '#ffd75f',
      success: '#8fe39a',
      shadow: 'none',
    },
    accent: '#111111',
    accentDark: '#e6e6e6',
    radius: 0,
    font: 'mono',
    minContrast: 7,
    glow: false,
    darkFirst: false,
  },
  // The standard before `day`: contrast's pure page colours and 7:1 text (WCAG AAA), with a second text level
  // that reads as second, quiet hairlines and one soft shadow. The second level keeps 7:1 also on
  // the mist gradient itself (light: #e7e2ef at its darkest, dark: #1e2633 at its lightest), where
  // the pages around the board set text without a plate.
  calm: {
    light: {
      bg: '#ffffff',
      surface: '#ffffff',
      fg: '#000000',
      muted: '#494949',
      border: '#cccccc',
      danger: '#a3001b',
      warning: '#5e3c00',
      success: '#00592c',
      shadow: '0 1px 2px rgb(0 0 0 / 0.06), 0 4px 16px rgb(0 0 0 / 0.05)',
    },
    dark: {
      bg: '#000000',
      surface: '#000000',
      fg: '#ffffff',
      muted: '#b3b3b3',
      border: '#3d3d3d',
      danger: '#ff9aa8',
      warning: '#ffd27a',
      success: '#6ff0ae',
      shadow: '0 1px 2px rgb(0 0 0 / 0.5), 0 4px 16px rgb(0 0 0 / 0.4)',
    },
    accent: '#57534e',
    radius: 12,
    font: 'system',
    minContrast: 7,
    glow: false,
    darkFirst: false,
  },
  // atelier: travertine stone, porcelain tiles, a terracotta accent.
  atelier: {
    light: COLOR_PLATES.travertine.light,
    dark: COLOR_PLATES.travertine.dark,
    accent: '#c44628',
    radius: 10,
    font: 'atelier',
    minContrast: 4.5,
    glow: false,
    darkFirst: false,
  },
  // A plainer look. Do not change a value here: a board that names it must keep its look.
  clean: {
    light: {
      bg: '#f5f5f2',
      surface: '#ffffff',
      fg: '#1c1c1e',
      muted: '#6b6b70',
      border: '#e4e4df',
      danger: '#d1435b',
      warning: '#b7791f',
      success: '#1f9d61',
      shadow: '0 1px 2px rgb(20 20 24 / 0.04), 0 2px 6px -2px rgb(20 20 24 / 0.05)',
    },
    dark: {
      bg: '#0f0f11',
      surface: '#1a1a1d',
      fg: '#ececef',
      muted: '#9a9aa3',
      border: '#2a2a2f',
      danger: '#ff6b81',
      warning: '#e3a944',
      success: '#3ccf8e',
      shadow: 'none',
    },
    accent: '#4f7cff',
    radius: 14,
    font: 'system',
    minContrast: null,
    glow: false,
    darkFirst: false,
  },
  // Pastel and calm: a lavender page, borderless tiles that float on soft shadows, large radii.
  soft: {
    light: {
      bg: '#f3f1f8',
      surface: '#fdfcff',
      fg: '#29253a',
      muted: '#625c76',
      border: '#e8e4f2',
      danger: '#b8304d',
      warning: '#8a5a12',
      success: '#1b7a4f',
      shadow: '0 1px 2px rgb(60 48 110 / 0.05), 0 12px 32px -14px rgb(60 48 110 / 0.22)',
    },
    dark: {
      bg: '#17151f',
      surface: '#221f2d',
      fg: '#eeebf7',
      muted: '#aaa4bf',
      border: '#332f42',
      danger: '#ff8fa3',
      warning: '#f2c070',
      success: '#6fd9a5',
      shadow: '0 1px 2px rgb(0 0 0 / 0.25), 0 14px 34px -14px rgb(0 0 0 / 0.65)',
    },
    accent: '#8b7cf6',
    radius: 22,
    font: 'system',
    minContrast: 4.5,
    glow: false,
    darkFirst: false,
  },
  // Dark first: near-black blue, thin lines, and the accent glows.
  neon: {
    light: {
      bg: '#f1f2fb',
      surface: '#ffffff',
      fg: '#0e0f24',
      muted: '#535773',
      border: '#d9dbee',
      danger: '#c8124a',
      warning: '#8a5300',
      success: '#00764a',
      shadow: '0 1px 2px rgb(14 15 60 / 0.06), 0 10px 28px -14px rgb(14 15 60 / 0.25)',
    },
    dark: {
      bg: '#07080f',
      surface: '#0e1020',
      fg: '#f1f3ff',
      muted: '#9ea4c9',
      border: '#232744',
      danger: '#ff5c8d',
      warning: '#ffcb52',
      success: '#3df0a6',
      shadow: 'none',
    },
    accent: '#24e1f0',
    radius: 12,
    font: 'system',
    minContrast: 4.5,
    glow: true,
    darkFirst: true,
  },
  // Warm paper and ink, small radii, the serif font unless theme.json names another.
  paper: {
    light: {
      bg: '#f3ede2',
      surface: '#fbf8f1',
      fg: '#2a241e',
      muted: '#6c5f51',
      border: '#e2d9c8',
      danger: '#ab3128',
      warning: '#83570e',
      success: '#3b6e35',
      shadow: '0 1px 0 rgb(80 60 30 / 0.07), 0 4px 12px -8px rgb(80 60 30 / 0.25)',
    },
    dark: {
      bg: '#1a1713',
      surface: '#24201a',
      fg: '#efe6d6',
      muted: '#b6a891',
      border: '#3b342a',
      danger: '#f2907f',
      warning: '#e9bb6a',
      success: '#a3cf91',
      shadow: '0 1px 0 rgb(0 0 0 / 0.3), 0 6px 16px -10px rgb(0 0 0 / 0.6)',
    },
    accent: '#b4532a',
    radius: 6,
    font: 'serif',
    minContrast: 4.5,
    glow: false,
    darkFirst: false,
  },
  // For reading: pure page colours, strong lines, every text colour at 7:1 or more (WCAG AAA).
  contrast: {
    light: {
      bg: '#ffffff',
      surface: '#ffffff',
      fg: '#000000',
      muted: '#333333',
      border: '#6b6b6b',
      danger: '#a3001b',
      warning: '#5e3c00',
      success: '#00592c',
      shadow: 'none',
    },
    dark: {
      bg: '#000000',
      surface: '#000000',
      fg: '#ffffff',
      muted: '#d4d4d4',
      border: '#a3a3a3',
      danger: '#ff9aa8',
      warning: '#ffd27a',
      success: '#6ff0ae',
      shadow: 'none',
    },
    accent: '#1f4fd8',
    radius: 8,
    font: 'system',
    minContrast: 7,
    glow: false,
    darkFirst: false,
  },
};

/**
 * The ready-made variants of a look (`variant` in theme.json), each a preset in the place of the
 * style's own. Those of `day` are the styles from before it: a board can have their colours, corners,
 * font and shadow with the day as its headline. A look without variants is not in the table.
 */
export const STYLE_VARIANTS: Partial<Record<ThemeStyle, Partial<Record<ThemeVariant, StylePreset>>>> = {
  day: {
    calm: STYLE_PRESETS.calm,
    atelier: STYLE_PRESETS.atelier,
    clean: STYLE_PRESETS.clean,
    paper: STYLE_PRESETS.paper,
    soft: STYLE_PRESETS.soft,
    neon: STYLE_PRESETS.neon,
  },
  // Other pairs of paper and ink, which change places in the dark as the look's own do.
  lines: {
    // Mint and forest.
    mint: {
      ...STYLE_PRESETS.lines,
      light: { bg: '#cfe6d6', surface: '#eef7f0', fg: '#0f3b2e', muted: '#27493d', border: '#9dbfac', danger: '#0f3b2e', warning: '#0f3b2e', success: '#0f3b2e', shadow: 'none' },
      dark: { bg: '#0e2f24', surface: '#09211a', fg: '#cfe6d6', muted: '#b0cdbc', border: '#4b6f61', danger: '#cfe6d6', warning: '#cfe6d6', success: '#cfe6d6', shadow: 'none' },
      accent: '#0f3b2e',
      accentDark: '#cfe6d6',
    },
    // Butter and plum.
    butter: {
      ...STYLE_PRESETS.lines,
      light: { bg: '#f6e1a6', surface: '#fdf5df', fg: '#4a1d2c', muted: '#5a3340', border: '#d0b985', danger: '#4a1d2c', warning: '#4a1d2c', success: '#4a1d2c', shadow: 'none' },
      dark: { bg: '#3b1623', surface: '#2a0f19', fg: '#f6e1a6', muted: '#dcc38f', border: '#7b5059', danger: '#f6e1a6', warning: '#f6e1a6', success: '#f6e1a6', shadow: 'none' },
      accent: '#4a1d2c',
      accentDark: '#f6e1a6',
    },
    // Sky and oxblood.
    sky: {
      ...STYLE_PRESETS.lines,
      light: { bg: '#cbdff0', surface: '#edf4fa', fg: '#5b1616', muted: '#692c2c', border: '#a6bccd', danger: '#5b1616', warning: '#5b1616', success: '#5b1616', shadow: 'none' },
      dark: { bg: '#451212', surface: '#310c0c', fg: '#cbdff0', muted: '#b5c8da', border: '#815050', danger: '#cbdff0', warning: '#cbdff0', success: '#cbdff0', shadow: 'none' },
      accent: '#5b1616',
      accentDark: '#cbdff0',
    },
    // Stone and black.
    stone: {
      ...STYLE_PRESETS.lines,
      light: { bg: '#e4e2dc', surface: '#f6f5f2', fg: '#1c1c1a', muted: '#3d3c38', border: '#bebbb2', danger: '#1c1c1a', warning: '#1c1c1a', success: '#1c1c1a', shadow: 'none' },
      dark: { bg: '#20201e', surface: '#161614', fg: '#e4e2dc', muted: '#c4c1b9', border: '#5d5c57', danger: '#e4e2dc', warning: '#e4e2dc', success: '#e4e2dc', shadow: 'none' },
      accent: '#1c1c1a',
      accentDark: '#e4e2dc',
    },
  },
  // Other inks on their paper.
  terminal: {
    // Green phosphor; in light, green ink.
    green: {
      ...STYLE_PRESETS.terminal,
      light: { bg: '#f5faf5', surface: '#f5faf5', fg: '#0b3d1c', muted: '#2a5437', border: '#86a890', danger: '#a30000', warning: '#5e3c00', success: '#00561d', shadow: 'none' },
      dark: { bg: '#07100a', surface: '#07100a', fg: '#8cf5a4', muted: '#74c98a', border: '#33704a', danger: '#ff9c9c', warning: '#ffd75f', success: '#8fe39a', shadow: 'none' },
      accent: '#0b3d1c',
      accentDark: '#8cf5a4',
    },
    // Amber phosphor; in light, brown ink.
    amber: {
      ...STYLE_PRESETS.terminal,
      light: { bg: '#fffaf0', surface: '#fffaf0', fg: '#4a2c00', muted: '#5f420f', border: '#b59a6b', danger: '#a30000', warning: '#5e3c00', success: '#00561d', shadow: 'none' },
      dark: { bg: '#120c04', surface: '#120c04', fg: '#ffc04d', muted: '#d6a04a', border: '#7d5d28', danger: '#ff9c9c', warning: '#ffd75f', success: '#8fe39a', shadow: 'none' },
      accent: '#4a2c00',
      accentDark: '#ffc04d',
    },
    // White on blue; in light, blue ink.
    blue: {
      ...STYLE_PRESETS.terminal,
      light: { bg: '#f3f5ff', surface: '#f3f5ff', fg: '#14237a', muted: '#36428a', border: '#8f9acb', danger: '#960000', warning: '#5e3c00', success: '#00561d', shadow: 'none' },
      dark: { bg: '#0b1a5e', surface: '#0b1a5e', fg: '#f0f2ff', muted: '#c3cbf2', border: '#6372c4', danger: '#ffa8a8', warning: '#ffd75f', success: '#8fe39a', shadow: 'none' },
      accent: '#14237a',
      accentDark: '#f0f2ff',
    },
  },
};

/** The names of a style's variants, in the order the settings offer them. */
export function variantsOf(style: ThemeStyle): ThemeVariant[] {
  return Object.keys(STYLE_VARIANTS[style] ?? {}) as ThemeVariant[];
}

/** The preset a theme starts from: that of the person's own look, else its variant's, where its style has that one, else the style's own. */
export function presetOf({ style, variant, wears }: Pick<ThemeFile, 'style' | 'variant' | 'wears'>): StylePreset {
  if (wears) return { ...wears, accent: wears.accent.light, accentDark: wears.accent.dark, minContrast: 7, glow: false, darkFirst: false };
  return own(STYLE_VARIANTS[style] ?? {}, variant) ?? STYLE_PRESETS[style];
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

// --- colour arithmetic ------------------------------------------------------------------------

/** Expands `#abc` to `#aabbcc` and lower-cases. Returns null for anything that is not a hex colour. */
export function normalizeHexColor(value: string): string | null {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value);
  if (short) {
    const [, r, g, b] = short;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : null;
}

type Rgb = [number, number, number];

/** 0..1 per channel. */
export function hexToRgb(hex: string): Rgb {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Rgb;
}

export function rgbToHex(rgb: Rgb): string {
  return `#${rgb.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('')}`;
}

/** WCAG 2 relative luminance. */
function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2 contrast ratio of two hex colours, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLinear = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

/** sRGB hex to OKLCH (L 0..1, C, h in radians). */
function toOklch(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgb(hex).map(toLinear) as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), Math.atan2(B, A)];
}

/** OKLCH to linear sRGB, which may be outside 0..1. */
function oklchToLinear(L: number, C: number, h: number): Rgb {
  const A = C * Math.cos(h);
  const B = C * Math.sin(h);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** The colour at lightness L with hue h, with as much of chroma C as fits in sRGB. */
function fromOklch(L: number, C: number, h: number): string {
  const inGamut = (rgb: Rgb) => rgb.every((c) => c >= -1e-6 && c <= 1 + 1e-6);
  let chroma = C;
  if (!inGamut(oklchToLinear(L, chroma, h))) {
    let lo = 0;
    let hi = C;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(oklchToLinear(L, mid, h))) lo = mid;
      else hi = mid;
    }
    chroma = lo;
  }
  return rgbToHex(oklchToLinear(L, chroma, h).map((c) => fromLinear(Math.min(1, Math.max(0, c)))) as Rgb);
}

/**
 * `color`, or the nearest shade of it (same hue, lighter or darker in OKLCH) that has at least `min`
 * contrast with every colour in `against`. Text colours move darker in light mode, lighter in dark.
 */
export function ensureContrast(color: string, against: readonly string[], min: number, direction: 'darker' | 'lighter'): string {
  const passes = (c: string) => against.every((bg) => contrastRatio(c, bg) >= min);
  if (passes(color)) return color;
  const [L, C, h] = toOklch(color);
  let near = L;
  let far = direction === 'darker' ? 0 : 1;
  if (!passes(fromOklch(far, C, h))) return direction === 'darker' ? '#000000' : '#ffffff';
  for (let i = 0; i < 30; i++) {
    const mid = (near + far) / 2;
    if (passes(fromOklch(mid, C, h))) far = mid;
    else near = mid;
  }
  return fromOklch(far, C, h);
}

/** A solid colour mixed over another, as `rgb(... / alpha)` over `under` paints it. */
function over(top: string, alpha: number, under: Rgb): string {
  const rgb = hexToRgb(top);
  return rgbToHex(rgb.map((c, i) => alpha * c + (1 - alpha) * (under[i] ?? 0)) as Rgb);
}

/**
 * The colour a translucent tile shows at worst for dark text (light mode: the darkest end of the
 * backdrop band) or for light text (dark mode: the lightest end).
 */
export function worstTileColour(surface: string, tileOpacity: number, mode: 'light' | 'dark'): string {
  const band = TILE_BACKDROP[mode];
  const v = mode === 'light' ? band.low : band.high;
  return over(surface, tileOpacity, [v, v, v]);
}

/** `rgb(r g b / alpha)` for a hex colour. */
export function withAlpha(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex).map((c) => Math.round(c * 255));
  return `rgb(${r} ${g} ${b} / ${alpha})`;
}

const WHITE = '#ffffff';
const INK = '#0b0b10';
/** So much of the ink is in the thin tints of the page and the tiles that text stands on too: behind a figure, a tag, a row. */
const TINT = 0.08;

/**
 * Text colour on the accent, as `clean` has always chosen it: white while it keeps a 3:1 contrast
 * (what people expect on saturated colours), dark on light accents such as yellow.
 */
export function accentForeground(accent: string): string {
  const onWhite = 1.05 / (relativeLuminance(accent) + 0.05);
  return onWhite >= 3 ? '#ffffff' : '#111113';
}

// --- resolving --------------------------------------------------------------------------------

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

/**
 * A table's own entry for `key`, never one that every object has (`constructor`, `__proto__`,
 * `toString`): every path validates theme.json first, and this keeps a value that was not validated
 * from reaching past the tables all the same.
 */
function own<T>(table: Readonly<Record<string, T>>, key: unknown): T | undefined {
  return typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined;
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
  const palette = plate ? plate[mode] : preset[mode];
  const customPalette = plate !== undefined;
  const tileOpacity = effectiveTileOpacity(theme);
  const chosen = normalizeHexColor(theme.accent ?? '') ?? presetAccent({ style, variant, wears }, mode);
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
  };
}

export function themeTokenSet(theme: ThemeFile): ThemeTokenSet {
  // A dark-first style shows dark for `auto`, before the shell answers too.
  const mode = theme.mode === 'auto' && own(STYLE_PRESETS, theme.style) && presetOf(theme).darkFirst ? 'dark' : theme.mode;
  return { mode, light: resolveTheme(theme, false), dark: resolveTheme(theme, true) };
}

/**
 * What a public page and other viewers get of a theme: everything but the
 * background, which never leaves the owner's board.
 */
export function themeWithoutBackground(theme: ThemeFile): ThemeFile {
  return { ...theme, background: { kind: 'none' }, tileOpacity: 1 };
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

/** The same for the page, from the viewer's resolved tokens: what the hub put into the tile's document, in the scheme in effect. */
export function tokensForAnotherAccount(tokens: ThemeTokens): ThemeTokens {
  return resolveTheme(themeForAnotherAccount(tokens), tokens.mode === 'dark');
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
