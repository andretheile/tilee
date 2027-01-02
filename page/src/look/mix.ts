// The mixes to choose from for the tiles' colours, what a theme says once one of them, a colour of it or the colour of a
// tile is chosen, and giving all the tiles other colours at once.

import { paintOf, PAINT_COUNT, STANDARD_MIX, type ThemeFile, type ThemePaints } from '../shared/index.ts';
import { tidyTheme } from './theme-file.ts';

/** A mix is made alike, whatever its colours: the one that leads, white, a deep one for the buttons, a second and a warm one, sand, and a dark one for few. */
export const READY_MIXES = {
  dove: STANDARD_MIX,
  moss: ['#a9b79a', '#ffffff', '#3d5244', '#b4c3cc', '#dfcfa8', '#e6dece', '#6b3f4f'],
  rose: ['#d8b5b2', '#ffffff', '#6a3a48', '#b2bfa8', '#b7c3d3', '#eadfcf', '#3f5064'],
  linen: ['#dccfb8', '#ffffff', '#4b4a3c', '#a8b5a4', '#cdaea6', '#bccad2', '#70413c'],
  stone: ['#c2c6c9', '#ffffff', '#2f3a44', '#a1adb4', '#d5c8bf', '#e4e2dc', '#5c3e48'],
  bright: ['#8fc0dc', '#ffffff', '#1d4e73', '#efd66a', '#eda9b8', '#a6d4b8', '#982c49'],
} as const satisfies Record<string, readonly string[]>;

export type ReadyMix = keyof typeof READY_MIXES;
export const READY = Object.keys(READY_MIXES) as ReadyMix[];

const same = (a: readonly string[], b: readonly string[]): boolean => a.every((colour, i) => colour === b[i]);

/** The mix a theme has now: the person's, or the one that the look comes with. */
export const mixOf = ({ paints }: Pick<ThemeFile, 'paints'>): readonly string[] => paints?.mix ?? STANDARD_MIX;

/** The ready-made mix a theme has; none once one of its colours was changed. */
export const readyMix = (theme: Pick<ThemeFile, 'paints'>): ReadyMix | undefined => READY.find((name) => same(READY_MIXES[name], mixOf(theme)));

/** The theme with these of its tiles' colours changed; what says nothing is left out. */
function withPaints(theme: ThemeFile, change: ThemePaints): ThemeFile {
  const { mix, of } = { ...theme.paints, ...change };
  const paints: ThemePaints = {};
  if (mix && !same(mix, STANDARD_MIX)) paints.mix = mix;
  if (of && Object.keys(of).length > 0) paints.of = of;
  return tidyTheme({ ...theme, paints: Object.keys(paints).length > 0 ? paints : undefined });
}

/** Another mix. Which tile has which of its colours stays. */
export const withMix = (theme: ThemeFile, mix: readonly string[]): ThemeFile => withPaints(theme, { mix: [...mix] });

/** One colour of the mix, by its number from 1. */
export const withColour = (theme: ThemeFile, number: number, colour: string): ThemeFile =>
  withMix(
    theme,
    mixOf(theme).map((now, at) => (at === number - 1 ? colour : now)),
  );

/** The colour of a tile or a folder, by its number in the mix from 1. */
export const withPaint = (theme: ThemeFile, ref: string, number: number): ThemeFile => withPaints(theme, { of: { ...theme.paints?.of, [ref]: number } });

/** Every tile has the colour that it has by itself. */
export const withoutPaint = (theme: ThemeFile): ThemeFile => withPaints(theme, { of: undefined });

/** A tile or a folder as the settings list it, and where it stands on the board or in its folder. */
export interface PaintedPlace {
  ref: string;
  title: string;
  /** The folder it is in, as the board names it: `folder:<key>`. */
  within?: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** How much of a board each colour takes, from the first on: mostly the light ones, the dark one seldom. */
const SHARES = [3, 3, 1.4, 2, 2, 2.4, 0.7] as const;

const touch = (a: PaintedPlace, b: PaintedPlace): boolean => a.within === b.within && a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;

/** The theme with other colours for all these tiles, no two alike side by side where that can be helped, nor one below the other on a phone. */
export function mixedAnew(theme: ThemeFile, places: readonly PaintedPlace[], random: () => number = Math.random): ThemeFile {
  const given = new Map<PaintedPlace, number>();
  const uses = SHARES.map(() => 0);
  const inOrder = places.toSorted((a, b) => (a.within ?? '').localeCompare(b.within ?? '') || a.y - b.y || a.x - b.x);
  for (const [at, place] of inOrder.entries()) {
    const near = new Set(inOrder.filter((other, i) => given.has(other) && (touch(place, other) || i === at - 1)).map((other) => given.get(other)));
    const before = paintOf(place.ref, theme.paints);
    const score = (number: number) => (near.has(number) ? 100 : 0) + (number === before ? 1 : 0) + (uses[number - 1]! + 1) / SHARES[number - 1]! + random() * 1.2;
    const scores = Array.from({ length: PAINT_COUNT }, (_, i) => score(i + 1));
    const number = scores.indexOf(Math.min(...scores)) + 1;
    given.set(place, number);
    uses[number - 1]! += 1;
  }
  // What is not on the board now keeps what it was given.
  return withPaints(theme, { of: { ...theme.paints?.of, ...Object.fromEntries([...given].map(([{ ref }, number]) => [ref, number])) } });
}
