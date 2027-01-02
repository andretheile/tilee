// The colours of the tiles, in a look that gives each tile a colour of its own (looks.ts, `paints`): a mix of seven, of
// which the person may change each one, and which tile has which. The colour of the page, the accent and the whole of the
// dark come from the mix, so that nobody has to choose those. The hub does the same arithmetic in
// crates/rules/src/theme/paints.rs, and docs/test-vectors/theme.json holds both to it.

import type { Palette, ThemePaints } from '../theme-file.ts';
import { contrastRatio, ensureContrast, fromOklch, hexToRgb, over, toOklch } from './colour.ts';

/** How many colours a mix has. */
export const PAINT_COUNT = 7;

/** The mix of the standard look: dove blue, white, deep blue, sage, old rose, linen and a dark red. The first one leads, and the third is the accent. */
export const STANDARD_MIX: readonly string[] = ['#a4bacd', '#ffffff', '#3b5570', '#9db3a2', '#d9b8b4', '#e2d6c3', '#8c3f3d'];
const LEAD = 0;
const DEEP = 2;

const WHITE = '#ffffff';
/** What is written on a light colour, and the quieter of it; on a deep one white, and the quieter of that. */
const INK = '#171d26';
const QUIET_INK = '#2f3743';
const QUIET_WHITE = '#d5dae1';
const READS = 7;

/** The colours of the tiles that everybody knows by their names, by number from 1. */
const KNOWN: Readonly<Record<string, number>> = {
  weather: 1, chores: 1, 'who-does-what': 1,
  todo: 2, calendar: 2, papers: 2, paperwork: 2, contracts: 2, warranties: 2, photos: 2, 'reading-list': 2,
  countdown: 3,
  budget: 4, 'family-month': 4, owes: 4,
  habits: 5, vocab: 5, 'packing-list': 5,
  shopping: 6, meters: 6, notebook: 6, 'shared-notebook': 6,
  birthdays: 7,
};
/** For all others, in turn by their names: mostly the light ones. The red is for who chooses it. */
const OTHERS = [1, 2, 4, 6, 5, 2, 3, 1, 2, 6] as const;
/** Folders hold tiles of every colour. */
const FOLDER = 2;

/** FNV-1a over the letters of a tile's name, which are all ASCII. */
function hashOf(name: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) hash = Math.imul(hash ^ name.charCodeAt(i), 0x01000193) >>> 0;
  return hash;
}

/** The colour a tile or a folder has by itself, from 1: by its name, without its owner's and without the number of a second one. */
export function ownPaint(ref: string): number {
  if (ref.startsWith('folder:')) return FOLDER;
  const name = ref.slice(ref.lastIndexOf('/') + 1).replace(/-\d+$/, '');
  return (Object.hasOwn(KNOWN, name) ? KNOWN[name] : undefined) ?? OTHERS[hashOf(name) % OTHERS.length]!;
}

/** The number of a tile's or a folder's colour: the one the person chose, or its own. */
export function paintOf(ref: string, paints: Pick<ThemePaints, 'of'> | undefined): number {
  const chosen = paints?.of;
  return (chosen && Object.hasOwn(chosen, ref) ? chosen[ref] : undefined) ?? ownPaint(ref);
}

/** A colour of the mix in the dark: the same hue, deep enough for white to read on it. The white one is the page's own surface. */
function inTheDark(colour: string, lead: string): string {
  const [l, c, h] = toOklch(colour);
  if (l > 0.95) return surfaceOf(lead, 'dark');
  // A grey has no hue to keep.
  const chroma = c < 0.004 ? 0 : c;
  return l < 0.5 ? fromOklch(0.335, chroma * 0.82, h) : fromOklch(0.385, chroma === 0 ? 0 : Math.min(chroma * 1.05 + 0.004, 0.09), h);
}

/** A shade of the colour that leads, with a share of its chroma and never more than `most`. */
function shadeOf(lead: string, lightness: number, share: number, most: number): string {
  const [, c, h] = toOklch(lead);
  return fromOklch(lightness, c < 0.004 ? 0 : Math.min(c * share, most), h);
}

/** What the page's own cards, windows and menus stand on. */
function surfaceOf(lead: string, mode: 'light' | 'dark'): string {
  return mode === 'light' ? WHITE : shadeOf(lead, 0.258, 0.34, 0.014);
}

/** The page's colours for a mix: a pale ground in the hue of the one that leads, in the dark nearly black. */
export function paintedPalette(mix: readonly string[], mode: 'light' | 'dark', under: Palette): Palette {
  const lead = mix[LEAD]!;
  const light = mode === 'light';
  return {
    ...under,
    bg: light ? shadeOf(lead, 0.928, 0.15, 0.02) : shadeOf(lead, 0.187, 0.3, 0.012),
    surface: surfaceOf(lead, mode),
    border: light ? shadeOf(lead, 0.85, 0.3, 0.03) : shadeOf(lead, 0.38, 0.4, 0.03),
  };
}

/** The accent of a mix, before it is moved to where it reads: the deep one, and in the dark a pale shade of the one that leads. */
export function paintedAccent(mix: readonly string[], mode: 'light' | 'dark'): string {
  return mode === 'light' ? mix[DEEP]! : shadeOf(mix[LEAD]!, 0.915, 0.42, 0.04);
}

/** What a tile is drawn in: its colour, and what is written on it. */
export interface Painted {
  /** Whether it is written on in white. */
  deep: boolean;
  surface: string;
  fg: string;
  muted: string;
  border: string;
}

/** The colour itself where ink or white reads on it, else the nearest shade where one of them does. */
function readable(surface: string, deep: boolean): Painted {
  const fg = deep ? WHITE : INK;
  return {
    deep,
    surface,
    fg,
    muted: ensureContrast(deep ? QUIET_WHITE : QUIET_INK, [surface], READS, deep ? 'lighter' : 'darker'),
    border: over(fg, deep ? 0.24 : 0.2, hexToRgb(surface)),
  };
}

/** The colour `number` of a mix, from 1, as a tile has it in light or in dark. */
export function painted(mix: readonly string[], number: number, mode: 'light' | 'dark'): Painted {
  const colour = mix[number - 1] ?? WHITE;
  if (mode === 'dark') return readable(ensureContrast(inTheDark(colour, mix[LEAD]!), [WHITE], READS, 'darker'), true);
  const deep = contrastRatio(colour, WHITE) > contrastRatio(colour, INK);
  return readable(ensureContrast(colour, [deep ? WHITE : INK], READS, deep ? 'darker' : 'lighter'), deep);
}
