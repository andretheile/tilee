// What the settings offer for the parts of a look (shared/parts.ts): a few ways to draw each, every one made from a colour or
// two that the person can change. A look can say more than these do; one that does shows none of them as chosen.

import { t } from '../i18n/index.ts';
import type { LookFill, LookPaint, LookParts, LookRing, LookShadow, ThemeFile } from '../shared/index.ts';
import { tidyTheme } from './theme-file.ts';

/** A way to draw something. */
export interface Way<T> {
  name: string;
  label: () => string;
  make: (colours: readonly LookPaint[], strength: number) => T;
  /** What it is made from while nobody chose others. Empty: nothing in it has a colour. */
  colours: readonly LookPaint[];
  strength?: number;
}

/** What is chosen, as it can be read from what the theme holds. */
export interface Chosen {
  /** `null`: drawn in no way that is offered here. Undefined: as the look has it. */
  name: string | null | undefined;
  colours: readonly LookPaint[];
  strength: number;
}

const same = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);

/** Which of the ways made `now`. `read` finds the colours and the strength in it, where it has them in their places. */
export function chosenWay<T>(ways: readonly Way<T>[], now: T | undefined, read: (now: T) => Partial<Pick<Chosen, 'colours' | 'strength'>>): Chosen {
  const { colours = [], strength = 0 } = now === undefined ? {} : read(now);
  const made = (way: Way<T>) => same(way.make(way.colours.map((own, i) => colours[i] ?? own), strength || (way.strength ?? 0)), now);
  return { name: now === undefined ? undefined : (ways.find(made)?.name ?? null), colours, strength };
}

const BLACK = '#000000';

export const EDGES: readonly Way<LookRing[]>[] = [
  { name: 'none', label: () => t('None#edge'), make: () => [], colours: [] },
  { name: 'line', label: () => t('A line'), make: ([colour]) => [{ width: 1, colour: colour! }], colours: ['border-30'] },
  { name: 'strong', label: () => t('Strong'), make: ([colour]) => [{ width: 3, colour: colour! }], colours: ['fg'] },
  { name: 'double', label: () => t('Double'), make: ([colour]) => [{ width: 1, colour: colour! }, { width: 3, colour: 'bg' }, { width: 1, colour: colour! }], colours: ['fg'] },
  { name: 'raised', label: () => t('Raised'), make: ([colour]) => [{ width: 2, lit: 'surface+60', shade: colour! }], colours: ['border-30'] },
];
export const edgeColours = (edge: LookRing[]) => ({ colours: [edge[0]?.colour ?? edge[0]?.shade].filter((colour) => colour !== undefined) });

export const SHADOWS: readonly Way<LookShadow[]>[] = [
  { name: 'none', label: () => t('None#shadow'), make: () => [], colours: [] },
  { name: 'soft', label: () => t('Soft#shadow'), make: ([colour], strength) => [{ y: 10, blur: 28, spread: -8, colour: colour!, strength }], colours: [BLACK], strength: 35 },
  { name: 'hard', label: () => t('Hard'), make: ([colour], strength) => [{ x: 5, y: 5, colour: colour!, strength }], colours: [BLACK], strength: 100 },
  { name: 'glow', label: () => t('Glow'), make: ([colour], strength) => [{ blur: 26, colour: colour!, strength }], colours: ['accent'], strength: 60 },
];
export const shadowColours = (shadow: LookShadow[]) => ({ colours: shadow.slice(0, 1).map(({ colour }) => colour), strength: shadow[0]?.strength });

const colourFill: Way<LookFill> = { name: 'colour', label: () => t('One colour'), make: ([colour]) => colour!, colours: ['accent'] };
const gradientFill = (angle: number, colours: LookPaint[]): Way<LookFill> => ({ name: 'gradient', label: () => t('A gradient'), make: ([one, other]) => ({ gradient: [one!, other!], angle }), colours });
/** The colours of a fill, in the order in which they were given. */
export const fillColours = (fill: LookFill) => ({ colours: typeof fill === 'string' || !('gradient' in fill || 'pixels' in fill) ? [fill] : 'gradient' in fill ? fill.gradient : fill.colours });

export const TITLES: readonly Way<LookFill>[] = [{ name: 'quiet', label: () => t('Quiet'), make: () => 'surface', colours: [] }, colourFill, gradientFill(90, ['accent', 'accent+30'])];

const QUIET_MARK: LookPaint = { light: 'bg-10', dark: 'bg+12' };
const pattern = (name: string, label: () => string, pixels: string[], size: number): Way<LookFill> => ({ name, label, make: ([ground, mark]) => ({ pixels, colours: [ground!, mark!], size }), colours: ['bg', QUIET_MARK] });
export const PAGES: readonly Way<LookFill>[] = [
  { ...colourFill, colours: ['bg'] },
  gradientFill(160, ['bg', { light: 'accent+75', dark: 'accent-75' }]),
  pattern('dots', () => t('Dots'), ['0000', '0100', '0000', '0000'], 4),
  pattern('checks', () => t('Checks'), ['01', '10'], 1),
  pattern('stripes', () => t('Stripes'), ['0001', '0010', '0100', '1000'], 4),
  pattern('grid', () => t('Squares'), ['11111111', '10000000', '10000000', '10000000', '10000000', '10000000', '10000000', '10000000'], 3),
];

type Buttons = Pick<LookParts, 'button' | 'main'>;
const bevel = (fill: LookPaint, lit: LookPaint, shade: LookPaint) => ({ fill, corners: 3, edge: [{ width: 1, colour: 'fg' }, { width: 2, lit, shade }] });
export const BUTTONS: readonly Way<Buttons>[] = [
  { name: 'round', label: () => t('Round'), make: () => ({ button: { corners: 99 } }), colours: [] },
  { name: 'square', label: () => t('Square'), make: () => ({ button: { corners: 0 } }), colours: [] },
  { name: 'raised', label: () => t('Raised'), make: () => ({ button: bevel('surface-8', 'surface+60', 'surface-40'), main: bevel('accent', 'accent+45', 'accent-45') }), colours: [] },
];

export const FULL_SCREENS: readonly Way<NonNullable<LookParts['full']>>[] = [
  { name: 'edge', label: () => t('To the edge'), make: () => ({ corners: 0, margin: 0, edge: false }), colours: [] },
  { name: 'framed', label: () => t('With edges and corners'), make: () => ({ corners: 16, margin: 12, edge: true }), colours: [] },
];

/** A theme with other parts. What is undefined in them is as the look has it again. */
export function withParts(theme: ThemeFile, change: LookParts): ThemeFile {
  const parts = Object.entries({ ...theme.parts, ...change }).flatMap(([name, part]) => {
    const said = typeof part === 'object' ? Object.fromEntries(Object.entries(part).filter(([, value]) => value !== undefined)) : part;
    return said === undefined || (typeof said === 'object' && Object.keys(said).length === 0) ? [] : [[name, said]];
  });
  return tidyTheme({ ...theme, parts: parts.length > 0 ? (Object.fromEntries(parts) as LookParts) : undefined });
}
