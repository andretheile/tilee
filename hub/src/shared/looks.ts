// What a style changes besides its colours, corners and font (theme.ts): the few parts of a look
// that code has to know. Everything else of a look is CSS, `:root[data-style='<key>']` in the
// shell's own file for it (shell/src/looks/) and `tile` here for the tiles.
//
// No component asks for a style by its name: it reads the look's field. A look that puts a part of
// the page somewhere else adds a field here that says so, and the component reads that field.
//
// The styles from before this table have no entry in it beyond their place in the picker, and look
// as they always did (hub/test/theme.test.ts).

import { DAY_TILE } from './looks/day.ts';
import { GLAZE_FONTS, GLAZE_TILE } from './looks/glaze.ts';
import { LEAF_FONTS, LEAF_TILE } from './looks/leaf.ts';
import { LINES_FONTS, LINES_TILE } from './looks/lines.ts';
import { TERMINAL_FONTS, TERMINAL_TILE } from './looks/terminal.ts';
import type { ThemeFile, ThemeStyle } from './types.ts';

/** A setting of theme.json that a look may bring itself. */
export type LookSetting = 'palette' | 'accent' | 'font' | 'radius' | 'density' | 'background';

/** One font file of a look, in shell/src/looks/fonts/. */
export interface LookFont {
  family: string;
  /** The file's name there. */
  file: string;
  /** As `@font-face` takes it: `400`, or `200 800` for a variable font or one that has no other weight. */
  weight: string;
}

export interface StyleLook {
  /** In the picker under "Earlier styles". */
  earlier?: true;
  /** The font stack of its text, where the person chose no font. Its first name is one of `fonts`. */
  font?: string;
  /** The fonts it brings: the page loads each file once, for itself and for its tiles. */
  fonts?: readonly LookFont[];
  /**
   * What it brings itself: the settings do not offer it, and what theme.json holds of it does not
   * show while the look does (wornTheme). It stays in the file and shows again after the look.
   */
  own?: readonly LookSetting[];
  /**
   * CSS for its tiles, after the SDK's base in the same lowest layer (`board`), so that a tile's own
   * rules win over it as they win over the base. It styles the SDK's own parts (`t-` classes) and
   * the body, and uses the `--board-*` variables.
   */
  tile?: string;
  /**
   * How Today stands on the board. Left out: on a card above the tiles. `headline`: without a card,
   * the assistant's note as the board's headline (the date where there is none), and a foot under the
   * lines that holds "Show all" and whose order the tiles stand in. `titled`: the same parts under the
   * title "Today", and without a note the lines alone, for a look whose bar always shows the date.
   */
  today?: 'headline' | 'titled';
  /**
   * The day is the grid's first tile, at the top left and this many columns wide (all of them below
   * 1000 pixels); what it covers moves down (shell/src/layout.ts, besideDay). Only for showing: the
   * places in board.json stay, and arranging shows them without it.
   */
  dayColumns?: number;
  /** Over the day's lines hangs the leaf of a calendar (CalendarLeaf.tsx), which says the date in the headline's place. */
  calendar?: true;
  /**
   * The tiles are a wall without gaps: a pattern made of the board's name fills the middle of the top
   * bar and the grid's free places, a collapsed tile takes a row of the grid, and the tiles whose line
   * in Today is due today are coloured, two at most.
   */
  mosaic?: true;
  /**
   * The board is a list: every tile is one line of it, in the phone's order, and a few that are about
   * today stand open beside it (below 1000 pixels before it), chosen when the board loads and at
   * midnight (shell/src/list.ts). A tile opens beside the list. Arranging orders the list, on a wide
   * screen too. The places in board.json stay as they are.
   */
  list?: true;
  /**
   * Where the button of the chat is. Left out: it floats at the foot of the screen. `bar`: in the top
   * bar wherever that stays in view; on a phone at the foot, smaller, and aside while the page
   * scrolls down. `prompt`: a line across the foot of the screen that says what one can write there;
   * the page ends above it, so it never gives way to a tile.
   */
  chat?: 'bar' | 'prompt';
  /** Pixels between its tiles (`--grid-gap` on the page), where it is not the tiles' own `--board-gap`. */
  gap?: number;
}

/** Pixels between two tiles in a look that sets no `gap`: `--board-gap` at comfortable spacing. */
export const GRID_GAP = 16;

export const STYLE_LOOKS: Record<ThemeStyle, StyleLook> = {
  day: { tile: DAY_TILE, today: 'headline', chat: 'bar' },
  glaze: {
    font: '"Familjen Grotesk", "Familjen Grotesk Ext", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    fonts: GLAZE_FONTS,
    own: ['palette', 'font', 'radius', 'density', 'background'],
    tile: GLAZE_TILE,
    today: 'headline',
    dayColumns: 6,
    mosaic: true,
    chat: 'bar',
    gap: 3,
  },
  leaf: {
    font: '"Libre Franklin Tilee", "Libre Franklin Tilee Ext", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    fonts: LEAF_FONTS,
    own: ['palette', 'accent', 'font', 'radius', 'density', 'background'],
    tile: LEAF_TILE,
    today: 'headline',
    dayColumns: 3,
    calendar: true,
    chat: 'bar',
    gap: 32,
  },
  lines: {
    font: '"Atkinson Tilee", "Atkinson Tilee Ext", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    fonts: LINES_FONTS,
    own: ['palette', 'accent', 'font', 'radius', 'density', 'background'],
    tile: LINES_TILE,
    today: 'headline',
    list: true,
    chat: 'bar',
  },
  terminal: {
    font: '"Iosevka Tilee", ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
    fonts: TERMINAL_FONTS,
    own: ['palette', 'font', 'radius', 'density', 'background'],
    tile: TERMINAL_TILE,
    today: 'titled',
    chat: 'prompt',
    gap: 14,
  },
  calm: { earlier: true },
  contrast: {},
  atelier: { earlier: true },
  clean: { earlier: true },
  paper: { earlier: true },
  soft: { earlier: true },
  neon: { earlier: true },
};

/** The CSS a tile gets for the board's style; empty for a style that has none. */
export function tileLook(style: ThemeStyle): string {
  return STYLE_LOOKS[style].tile ?? '';
}

/** `theme` as its style shows it: without what the look brings itself. The same object where it brings nothing. */
export function wornTheme(theme: ThemeFile): ThemeFile {
  const own = STYLE_LOOKS[theme.style].own;
  if (!own?.length) return theme;
  const worn = { ...theme };
  for (const setting of own) {
    if (setting === 'background') {
      worn.background = { kind: 'none' };
      worn.tileOpacity = 1;
    } else if (setting === 'density') worn.density = 'comfortable';
    else delete worn[setting];
  }
  return worn;
}
