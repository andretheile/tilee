// What a style changes besides its colours, corners and font (theme.ts): the few parts of a look
// that code has to know. Everything else of a look is CSS, `:root[data-style='<key>']` in the
// shell's own file for it (shell/src/looks/) and `tile` here for the tiles.
//
// No component asks for a style by its name: it reads the look's field. A look that puts a part of
// the page somewhere else adds a field here that says so, and the component reads that field.
//
// The styles from before this table have no entry in it beyond their place in the picker, and look
// as they always did (shell/test/theme.test.ts).

import { DAY_TILE } from './looks/day.ts';
import { GLAZE_FONTS, GLAZE_TILE } from './looks/glaze.ts';
import { LEAF_FONTS, LEAF_TILE } from './looks/leaf.ts';
import { LINES_FONTS, LINES_TILE } from './looks/lines.ts';
import { TERMINAL_FONTS, TERMINAL_TILE } from './looks/terminal.ts';
import { TILEE_FONTS, TILEE_TILE } from './looks/tilee.ts';
import { tilePartsCss } from './parts.ts';
import type { ThemeTokens } from './theme.ts';
import { STANDARD_MIX } from './theme/paints.ts';
import type { ThemeFile, ThemePattern, ThemeStyle } from './theme-file.ts';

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
  /**
   * A style from before the looks. In the settings it is the variant of this name of the look given
   * here, with Today on a card and the chat floating (shell/src/look/theme-file.ts); a board that names it
   * is drawn as it always was.
   */
  variantOf?: ThemeStyle;
  /** What of its layout the person can choose besides (theme.json `today`, `chat`; lookOf). */
  adjusts?: readonly ('today' | 'chat')[];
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
   * 1000 pixels); what it covers moves down (shell/src/board/stack.ts, besideDay). Only for showing: the
   * places in board.json stay, and arranging shows them without it.
   */
  dayColumns?: number;
  /** Over the day's lines hangs the leaf of a calendar (CalendarLeaf.tsx), which says the date in the headline's place. */
  calendar?: true;
  /**
   * The tiles are a wall without gaps: a pattern fills the middle of the top bar and the grid's free
   * places, a collapsed tile takes a row of the grid, and the tiles whose line in Today is due today are
   * coloured, two at most. `name`: the pattern is made of the board's name, until the person chooses
   * another one or none (theme.json `pattern`; lookOf).
   */
  mosaic?: 'name' | ThemePattern;
  /**
   * The board is a list: every tile is one line of it, in the phone's order, and a few that are about
   * today stand open beside it (below 1000 pixels before it), chosen when the board loads and at
   * midnight (shell/src/board/list.ts). A tile opens beside the list. Arranging orders the list, on a wide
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
  /**
   * Its accent is the ink until the person chooses one, which is then the second colour of the print:
   * what is about today, in the page and in the tiles (`--t-second` in `tile`).
   */
  print?: true;
  /** Each tile has a colour of its own, from this mix until the person makes another (theme.json `paints`, theme/paints.ts). */
  paints?: readonly string[];
  /** Pixels between its tiles (`--grid-gap` on the page), where it is not the tiles' own `--board-gap`. */
  gap?: number;
}

/** Pixels between two tiles in a look that sets no `gap`: `--board-gap` at comfortable spacing. */
export const GRID_GAP = 16;

export const STYLE_LOOKS: Record<ThemeStyle, StyleLook> = {
  tilee: {
    font: '"Rubik Tilee", "Rubik Tilee Ext", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    fonts: TILEE_FONTS,
    own: ['palette', 'accent', 'radius', 'background'],
    tile: TILEE_TILE,
    paints: STANDARD_MIX,
    today: 'headline',
    chat: 'bar',
    adjusts: ['today', 'chat'],
    gap: 6,
  },
  day: { tile: DAY_TILE, today: 'headline', chat: 'bar', adjusts: ['today', 'chat'] },
  glaze: {
    font: '"Familjen Grotesk", "Familjen Grotesk Ext", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    fonts: GLAZE_FONTS,
    own: ['palette', 'radius', 'background'],
    tile: GLAZE_TILE,
    today: 'headline',
    dayColumns: 6,
    mosaic: 'name',
    chat: 'bar',
    gap: 3,
  },
  leaf: {
    font: '"Libre Franklin Tilee", "Libre Franklin Tilee Ext", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    fonts: LEAF_FONTS,
    own: ['palette', 'radius', 'background'],
    tile: LEAF_TILE,
    today: 'headline',
    dayColumns: 3,
    calendar: true,
    print: true,
    chat: 'bar',
    gap: 32,
  },
  lines: {
    font: '"Atkinson Tilee", "Atkinson Tilee Ext", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    fonts: LINES_FONTS,
    own: ['palette', 'accent', 'radius', 'density', 'background'],
    tile: LINES_TILE,
    today: 'headline',
    list: true,
    chat: 'bar',
  },
  terminal: {
    font: '"Iosevka Tilee", ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
    fonts: TERMINAL_FONTS,
    own: ['palette', 'font', 'radius', 'background'],
    tile: TERMINAL_TILE,
    today: 'titled',
    chat: 'prompt',
    gap: 14,
  },
  calm: { variantOf: 'day', adjusts: ['chat'] },
  contrast: {},
  atelier: { variantOf: 'day', adjusts: ['chat'] },
  clean: { variantOf: 'day', adjusts: ['chat'] },
  paper: { variantOf: 'day', adjusts: ['chat'] },
  soft: { variantOf: 'day', adjusts: ['chat'] },
  neon: { variantOf: 'day', adjusts: ['chat'] },
};

/** The look of a theme: its style's, with what the person chose of its layout and its pattern. The same object where nothing is chosen. */
export function lookOf(theme: Pick<ThemeFile, 'style' | 'today' | 'chat' | 'pattern'>): StyleLook {
  const look = STYLE_LOOKS[theme.style];
  const { today, chat, pattern } = theme;
  if (look.mosaic && pattern) return { ...look, mosaic: pattern };
  const own = { today: look.today === undefined ? 'card' : 'headline', chat: look.chat ?? 'float' };
  const turned = (part: 'today' | 'chat', chosen: string | undefined) => chosen !== undefined && chosen !== own[part] && look.adjusts?.includes(part) === true;
  if (!turned('today', today) && !turned('chat', chat)) return look;
  const out = { ...look };
  if (turned('today', today)) {
    if (today === 'card') delete out.today;
    else out.today = 'headline';
  }
  if (turned('chat', chat)) {
    if (chat === 'float') delete out.chat;
    else out.chat = 'bar';
  }
  return out;
}

/** The CSS a tile gets for the board's look: its style's, that of its parts, and the person's own last, in no layer. Empty for a look that has none. */
export function tileLook(tokens: ThemeTokens): string {
  const { style, accent, fg, tileCss } = tokens;
  // The colour a look prints today in (`--t-second`): its own, until the person chose an accent.
  const second = STYLE_LOOKS[style].print && accent !== fg ? '\n@layer board { :root { --t-second: var(--board-accent); } }' : '';
  return `${STYLE_LOOKS[style].tile ?? ''}${second}${tilePartsCss(tokens)}${tileCss ? `\n${tileCss}` : ''}`;
}

/** What a tile is told of the look: the tokens that it may read, and the CSS that it is drawn with. */
export function lookForTile(tokens: ThemeTokens): { theme: ThemeTokens; look: string } {
  const theme = { ...tokens };
  delete theme.paints;
  delete theme.parts;
  delete theme.tileCss;
  return { theme, look: tileLook(tokens) };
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
