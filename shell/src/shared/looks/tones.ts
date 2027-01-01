// Colours a look draws the page with besides the board's own (theme.ts): made of the tokens in effect,
// so that they follow the person's accent and light or dark, each at the contrast the look keeps. The
// page sets them as variables on the root (shell/src/parts/hooks.ts), next to the `--board-*` ones.

import { ensureContrast, hexToRgb, painted, rgbToHex, STYLE_PRESETS, themeCssVariables, type ThemeTokens } from '../theme.ts';
import type { ThemeStyle } from '../theme-file.ts';
import { GLOW, ON_GLOW } from './glaze.ts';
import { ON_SUN, SUN } from './tilee.ts';

const WHITE = '#ffffff';
const BLACK = '#000000';

/** `share` of `top` in `under`, 0 to 1. */
function mixed(top: string, share: number, under: string): string {
  const below = hexToRgb(under);
  return rgbToHex(hexToRgb(top).map((c, i) => share * c + (1 - share) * below[i]!) as [number, number, number]);
}

/** `glaze`: the accent is the glaze. The day has it in full, folders thinned, the grout as a tint. */
function glazeTones({ mode, accent, surface, muted }: ThemeTokens): Record<string, string> {
  const light = mode === 'light';
  // In the dark the accent is a light shade, to be read as text: the day takes the deep one of its hue.
  const day = light ? accent : ensureContrast(accent, [WHITE], 7.4, 'darker');
  const pale = light ? mixed(day, 0.14, surface) : mixed(accent, 0.13, surface);
  return {
    '--day': day,
    '--day-fg': WHITE,
    '--day-second': ensureContrast(mixed(WHITE, 0.86, day), [day], 7, 'lighter'),
    '--day-line': mixed(WHITE, 0.26, day),
    '--pale': pale,
    '--pale-second': ensureContrast(muted, [pale], 7, light ? 'darker' : 'lighter'),
    // The wall's own tiles, where the board has none: dimmer than a tile that holds something.
    '--plain': light ? mixed(day, 0.07, WHITE) : mixed(surface, 0.62, BLACK),
    '--grout': light ? mixed(day, 0.24, WHITE) : mixed(day, 0.12, BLACK),
    // The pattern's three glazes: the day's, a thin one and the white.
    '--glaze-half': light ? mixed(day, 0.36, WHITE) : mixed(accent, 0.5, day),
    '--glaze-white': light ? WHITE : mixed(WHITE, 0.8, day),
    '--glow': GLOW,
    '--glow-fg': ON_GLOW,
  };
}

/** Every colour of `tokens` that is written with, at 7:1 on `surface` and on the thin plates tiles put on it. */
function readable(tokens: ThemeTokens, surface: string): ThemeTokens {
  const way = tokens.mode === 'light' ? 'darker' : 'lighter';
  const on = (colour: string) => ensureContrast(colour, [surface, mixed(tokens.fg, 0.08, surface)], 7, way);
  return { ...tokens, bg: surface, surface, muted: on(tokens.muted), accent: on(tokens.accent), danger: on(tokens.danger), warning: on(tokens.warning), success: on(tokens.success) };
}

/** `glaze`: a tile that is about today, in one ink on the yellow, in light and dark. */
function glazeDue(tokens: ThemeTokens): ThemeTokens {
  const { danger, warning, success } = STYLE_PRESETS[tokens.style].light;
  return readable({ ...tokens, mode: 'light', fg: ON_GLOW, muted: ON_GLOW, border: mixed(ON_GLOW, 0.45, GLOW), accent: ON_GLOW, accentFg: GLOW, danger, warning, success }, GLOW);
}

/** `leaf`: the red of the print, which is read, and the block's binding, which is not; both in the accent once the person chose one. */
function leafTones({ mode, accent, fg, danger }: ThemeTokens): Record<string, string> {
  if (accent === fg) return { '--red': danger, '--binding': mode === 'light' ? danger : '#c42a34' };
  return { '--red': accent, '--binding': mode === 'light' ? accent : ensureContrast(accent, [WHITE], 5, 'darker') };
}

/**
 * `tilee`: the yellow of today, and the page's own colours once more under names that a tile does not take for itself: a
 * window that opens in a tile stands on the page's surface and not on the tile's colour.
 */
function tileeTones(tokens: ThemeTokens): Record<string, string> {
  const { paints, mode } = tokens;
  const page = Object.entries(themeCssVariables(tokens)).map(([name, value]) => [name.replace('--board-', '--page-'), value]);
  const mix = paints?.mix.flatMap((_, i) => {
    const { surface, fg } = painted(paints.mix, i + 1, mode);
    return [[`--paint-${i + 1}`, surface], [`--on-paint-${i + 1}`, fg]];
  }) ?? [];
  return { ...Object.fromEntries([...page, ...mix]), '--sun': SUN, '--sun-fg': ON_SUN };
}

interface Tones {
  page: (tokens: ThemeTokens) => Record<string, string>;
  /** Left out: a folder's cover has the board's colours. */
  folder?: (tokens: ThemeTokens) => ThemeTokens;
  /** The tokens inside a tile that says something due today; the page marks the tile itself. Left out: the look marks none. */
  due?: (tokens: ThemeTokens) => ThemeTokens;
}

const TONES: Partial<Record<ThemeStyle, Tones>> = {
  tilee: { page: tileeTones },
  glaze: { page: glazeTones, folder: (tokens) => readable(tokens, glazeTones(tokens)['--pale']!), due: glazeDue },
  // The rule over the tile and its title turn red; what it says stays in the ink.
  leaf: { page: leafTones, due: (tokens) => tokens },
};

/**
 * The tokens of a tile that is one line of the list (looks.ts, `list`): on the page's own colour, and
 * without room at its sides, which the line has.
 */
export function lineTokens(tokens: ThemeTokens): ThemeTokens {
  return { ...tokens, surface: tokens.bg, gap: 0 };
}

/** The look's own variables for the page; none for a look that has only the board's colours. */
export function lookTones(tokens: ThemeTokens): Record<string, string> {
  return TONES[tokens.style]?.page(tokens) ?? {};
}

/** The tokens of the tiles on a folder's cover, which has a colour of its own in some looks. */
export function folderTokens(tokens: ThemeTokens): ThemeTokens {
  return TONES[tokens.style]?.folder?.(tokens) ?? tokens;
}

/** The tokens of a tile coloured whole because it says something due today; null in a look that colours none. */
export function dueTokens(tokens: ThemeTokens): ThemeTokens | null {
  return TONES[tokens.style]?.due?.(tokens) ?? null;
}
