// The values of every style: its colours in light and dark, its accent, corners, font and shadow, the colour plates that
// stand beside the styles, and the variants a style has.

import type { Palette, ThemeFile, ThemeFont, ThemePalette, ThemeStyle, ThemeVariant } from '../theme-file.ts';

export interface StylePreset {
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
  // The standard look: tiles in colours of their own, without a shadow or a line around them. The page, its lines and the
  // accent are made from the mix (paints.ts); here they are those of the standard one. `surface` is what the page's own
  // cards and windows stand on.
  tilee: {
    light: {
      bg: '#e4e8eb',
      surface: '#ffffff',
      fg: '#171d26',
      muted: '#2f3743',
      border: '#c8cfd4',
      danger: '#8f1028',
      warning: '#5e3c00',
      success: '#0c5233',
      shadow: 'none',
    },
    dark: {
      bg: '#0f1418',
      surface: '#1f2429',
      fg: '#ffffff',
      muted: '#d5dae1',
      border: '#3c434a',
      danger: '#ffb9b0',
      warning: '#f3cf62',
      success: '#a5e3bf',
      shadow: 'none',
    },
    accent: '#3b5570',
    accentDark: '#dbe4ed',
    radius: 8,
    font: 'system',
    minContrast: 7,
    glow: false,
    darkFirst: false,
  },
  // The standard before it, "Calm" in the settings: calm's 7:1 text with a cool ink for an accent, and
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

/**
 * A table's own entry for `key`, never one that every object has (`constructor`, `__proto__`,
 * `toString`): every path validates theme.json first, and this keeps a value that was not validated
 * from reaching past the tables all the same.
 */
export function own<T>(table: Readonly<Record<string, T>>, key: unknown): T | undefined {
  return typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined;
}
