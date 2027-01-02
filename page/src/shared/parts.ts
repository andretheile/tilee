// The parts of a look beyond its colours: how an edge, a title, a button, a window and the page itself are drawn. The hub
// read them (crates/rules/src/theme/parts.rs) and decides the same for a tile's document before the page is there; the
// cases in docs/test-vectors/theme.json keep the two alike.
//
// A text that is written on a part always reads there, at 7:1: it is moved until it does, and a fill on which neither black
// nor white reads is moved first. So no part can be wrong in what it shows.

import { contrastRatio, ensureContrast, hexToRgb, normalizeHexColor, rgbToHex, withAlpha } from './theme/colour.ts';
import type { ThemeTokens } from './theme.ts';

/** `#c0c0c0`, one of the look's own colours, or a shade of one: `bg-12` is darker, `accent+30` lighter. */
type Shade = string;
export type LookPaint = Shade | { light: Shade; dark: Shade };
export type LookFill =
  | LookPaint
  /** `angle` in degrees; 180 is from the top down. */
  | { gradient: LookPaint[]; angle?: number }
  /** Rows of digits, which say the colour of each dot. The first colour is also behind them all. */
  | { pixels: string[]; colours: LookPaint[]; size?: number };
/** A line in one colour; or a bevel, which is lit from the upper left. */
export interface LookRing {
  width: number;
  colour?: LookPaint;
  lit?: LookPaint;
  shade?: LookPaint;
}
export interface LookShadow {
  x?: number;
  y?: number;
  blur?: number;
  spread?: number;
  colour: LookPaint;
  /** Per cent. */
  strength?: number;
}
/** One for all, or four: upper left, upper right, lower right, lower left. */
type Corners = number | number[];

/** A part that holds others, each with a colour of its own. */
export interface LookFrame {
  /** From outside to inside. */
  edge?: LookRing[];
  corners?: Corners;
  shadow?: LookShadow[];
  /** Per cent: how solid a tile is over the page's own fill. */
  opacity?: number;
}

/** A part with one text on it. */
export interface LookShape {
  fill?: LookFill;
  text?: LookPaint;
  edge?: LookRing[];
  corners?: Corners;
  shadow?: LookShadow[];
}

export interface LookTitle {
  fill?: LookFill;
  text?: LookPaint;
  line?: { width: number; colour: LookPaint };
  align?: 'left' | 'center';
  weight?: number;
  caps?: boolean;
  height?: number;
  menu?: 'left' | 'right';
  signs?: 'lines' | 'triangles';
}

export interface LookParts {
  page?: { fill?: LookFill };
  tile?: LookFrame;
  title?: LookTitle;
  titleButtons?: LookShape;
  button?: LookShape;
  main?: LookShape;
  field?: LookShape;
  tick?: LookShape;
  meter?: LookShape;
  window?: LookFrame;
  top?: LookShape;
  full?: { corners?: number; margin?: number; edge?: boolean };
  gap?: number;
}

/** CSS of the person's own, for the board's page and for the inside of their own tiles. */
export interface LookCss {
  page?: string;
  tiles?: string;
}

const CONTRAST = 7;
const BLACK = '#000000';
const WHITE = '#ffffff';
const NAMES = ['bg', 'surface', 'fg', 'muted', 'border', 'accent'] as const;
type Inks = Pick<ThemeTokens, (typeof NAMES)[number] | 'mode'>;

/** Parts over others: what these say of a part takes the place of what the others say of the same. */
export function partsOver(over: LookParts | undefined, under: LookParts | undefined): LookParts | undefined {
  if (!over || !under) return over ?? under;
  const all: Record<string, unknown> = { ...under };
  for (const [name, part] of Object.entries(over)) {
    const below = all[name];
    all[name] = typeof part === 'object' && typeof below === 'object' ? { ...below, ...part } : part;
  }
  return all as LookParts;
}

/** How solid the tiles are, from 0 to 1, where the page has a fill that can be seen through them. */
export const partsOpacity = (parts: LookParts | undefined): number => (parts?.page?.fill === undefined ? 1 : Math.max(0.6, (parts.tile?.opacity ?? 100) / 100));

/** A colour of a part as it is shown, `#rrggbb`. */
export function colourOf(paint: LookPaint, inks: Inks): string {
  const shade = typeof paint === 'string' ? paint : paint[inks.mode];
  const [, name, by = '0'] = /^([a-z]+)([+-]\d+)?$/.exec(shade) ?? [];
  const own = NAMES.find((known) => known === name);
  if (!own) return normalizeHexColor(shade) ?? inks.fg;
  const share = Number(by);
  const end = hexToRgb(share < 0 ? BLACK : WHITE);
  const below = hexToRgb(inks[own]);
  return rgbToHex(below.map((c, i) => (Math.abs(share) / 100) * end[i]! + (1 - Math.abs(share) / 100) * c) as [number, number, number]);
}

const paintsOf = (fill: LookFill): LookPaint[] => (typeof fill === 'object' && 'gradient' in fill ? fill.gradient : typeof fill === 'object' && 'pixels' in fill ? fill.colours : [fill]);

/** A fill with its colours as they are shown. */
function fillCss(fill: LookFill, colours: string[]): string {
  const first = colours[0]!;
  if (typeof fill === 'object' && 'gradient' in fill) return `linear-gradient(${fill.angle ?? 180}deg, ${colours.join(', ')}) ${first}`;
  if (typeof fill === 'object' && 'pixels' in fill) {
    const [width, height, size] = [fill.pixels[0]!.length, fill.pixels.length, fill.size ?? 2];
    const dot = (digit: string, x: number, y: number) => (digit === '0' ? '' : `%3Crect x='${x}' y='${y}' width='1' height='1' fill='%23${colours[Number(digit)]!.slice(1)}'/%3E`);
    const dots = fill.pixels.flatMap((row, y) => [...row].map((digit, x) => dot(digit, x, y))).join('');
    const [wide, high] = [width * size, height * size];
    const svg = `%3Csvg xmlns='http://www.w3.org/2000/svg' width='${wide}' height='${high}' viewBox='0 0 ${width} ${height}' shape-rendering='crispEdges'%3E${dots}%3C/svg%3E`;
    return `url("data:image/svg+xml,${svg}") 0 0 / ${wide}px ${high}px ${first}`;
  }
  return first;
}

/** What is behind the board where the look fills the page, and the colour it begins in; null where it does not. */
export function pageFill(tokens: ThemeTokens): { css: string; edge: string } | null {
  const fill = tokens.parts?.page?.fill;
  if (fill === undefined) return null;
  const colours = paintsOf(fill).map((paint) => colourOf(paint, tokens));
  return { css: fillCss(fill, colours), edge: colours[0]! };
}

/** The colours of a shape: its fills, and the text that reads on all of them. `ground`: what it is on where it has no fill. */
function drawn(shape: LookShape, ground: string, inks: Inks): { fills: string[]; text: string } {
  const chosen = shape.fill === undefined ? [] : paintsOf(shape.fill).map((paint) => colourOf(paint, inks));
  const wanted = shape.text === undefined ? undefined : colourOf(shape.text, inks);
  const first = chosen[0] ?? ground;
  // Of two colours the lighter one has more contrast with black.
  const isLight = wanted === undefined ? contrastRatio(WHITE, first) > contrastRatio(BLACK, first) : contrastRatio(wanted, BLACK) > contrastRatio(first, BLACK);
  const end = isLight ? WHITE : BLACK;
  const fills = chosen.map((colour) => ensureContrast(colour, [end], CONTRAST, isLight ? 'darker' : 'lighter'));
  const grounds = fills.length > 0 ? fills : [ground];
  const reads = (colour: string) => grounds.every((below) => contrastRatio(colour, below) >= CONTRAST);
  return { fills, text: ensureContrast(wanted ?? (reads(inks.fg) ? inks.fg : end), grounds, CONTRAST, isLight ? 'lighter' : 'darker') };
}

/** The ring further out is drawn above, so each has its whole reach from the edge. Pressed, a bevel turns round. */
function rings(edge: LookRing[], inks: Inks, isPressed = false): string[] {
  let to = 0;
  return edge.flatMap(({ width, colour, lit, shade }) => {
    to += width;
    if (colour !== undefined) return [`inset 0 0 0 ${to}px ${colourOf(colour, inks)}`];
    if (lit === undefined || shade === undefined) return [];
    const [above, below] = (isPressed ? [shade, lit] : [lit, shade]).map((paint) => colourOf(paint, inks));
    return [`inset ${to}px ${to}px 0 0 ${above}`, `inset -${to}px -${to}px 0 0 ${below}`];
  });
}

const shadowCss = ({ x = 0, y = 0, blur = 0, spread = 0, colour, strength }: LookShadow, inks: Inks): string => {
  const own = colourOf(colour, inks);
  return `${x}px ${y}px ${blur}px ${spread}px ${strength === undefined ? own : withAlpha(own, strength / 100)}`;
};

const widthOf = (edge: LookRing[] | undefined): number => (edge ?? []).reduce((sum, ring) => sum + ring.width, 0);
const oneShadow = (all: string[]): string => all.join(', ') || 'none';
const cornersCss = (corners: Corners): string => (Array.isArray(corners) ? corners : [corners]).map((corner) => `${corner}px`).join(' ');

/** What a part without a fill is on. */
const groundOf = (name: string, inks: Inks): string => (name === 'main' ? inks.accent : name === 'top' ? inks.bg : inks.surface);

/** What a part is drawn with, as variables that begin with its name, for what it says. The rest stays as the style has it. */
function shapeVariables(name: string, shape: LookShape, inks: Inks): [string, string][] {
  const { fill, text, edge, corners, shadow } = shape;
  const own = drawn(shape, groundOf(name, inks), inks);
  const all: Record<string, string> = {};
  if (fill !== undefined) all.fill = fillCss(fill, own.fills);
  if (fill !== undefined || text !== undefined) all.text = own.text;
  if (edge) Object.assign(all, { border: '0', edge: `${widthOf(edge)}px` });
  if (edge || shadow) {
    all.drawn = oneShadow([...rings(edge ?? [], inks), ...(shadow ?? []).map((one) => shadowCss(one, inks))]);
    all.pressed = oneShadow(rings(edge ?? [], inks, true));
  }
  if (corners !== undefined) all.corners = cornersCss(corners);
  return Object.entries(all).map(([what, value]) => [`--look-${name}-${what}`, value]);
}

/** The part that stands out is as the others are where the look does not say more of it, and a tick as a field. */
const shapesOf = ({ button, main = button, field, tick = field }: LookParts) => ({ button, main, field, tick });

/**
 * What the page draws the parts with: variables for its root, and the names of the parts that there are, which mark it, so
 * that a part the look leaves alone stays as the style has it (looks/parts.css).
 */
export function pageParts(tokens: ThemeTokens): { variables: Record<string, string>; marks: string } {
  const { parts } = tokens;
  if (!parts) return { variables: {}, marks: '' };
  const { page, tile, title, titleButtons, meter, window = tile, top, full, gap } = parts;
  const shapes = { ...shapesOf(parts), title, 'title-buttons': titleButtons, top };
  // The page hands a part's text on to what stands in it, so it is there also where the look says nothing of it.
  const withText = (name: string, shape: LookShape) => [[`--look-${name}-text`, drawn(shape, groundOf(name, tokens), tokens).text], ...shapeVariables(name, shape, tokens)];
  const variables = Object.fromEntries(Object.entries(shapes).flatMap(([name, shape]) => (shape ? withText(name, shape) : []))) as Record<string, string>;
  const marks = Object.entries({ ...shapes, page: page?.fill, tile, window, full }).flatMap(([name, part]) => (part ? [name] : []));
  for (const [name, frame] of Object.entries({ tile, window })) {
    if (!frame) continue;
    const { edge, shadow, corners } = frame;
    // A frame keeps the style's own shadow beside its rings until the look has another one.
    const outside = shadow?.map((one) => shadowCss(one, tokens)) ?? (tokens.shadow === 'none' ? [] : [tokens.shadow]);
    if (edge) Object.assign(variables, { [`--look-${name}-border`]: '0', [`--look-${name}-edge`]: `${widthOf(edge)}px` });
    if (edge || shadow) variables[`--look-${name}-drawn`] = oneShadow([...rings(edge ?? [], tokens), ...outside]);
    if (corners === undefined) continue;
    variables[`--look-${name}-corners`] = cornersCss(corners);
    variables[`--look-${name}-corner`] = `${Math.max(...(Array.isArray(corners) ? corners : [corners]))}px`;
  }
  if (title) {
    const { line, align = 'left', weight = 600, caps = false, height, menu, signs } = title;
    variables['--look-title-ground'] = drawn(title, tokens.surface, tokens).fills[0] ?? tokens.surface;
    variables['--look-title-align'] = align;
    variables['--look-title-weight'] = String(weight);
    variables['--look-title-case'] = caps ? 'uppercase' : 'none';
    variables['--look-title-spacing'] = caps ? '0.08em' : '0';
    variables['--look-title-line'] = `${line?.width ?? 0}px`;
    if (line) variables['--look-title-line-colour'] = colourOf(line.colour, tokens);
    if (height !== undefined) variables['--look-title-height'] = `${height}px`;
    if (menu === 'left') marks.push('menu-left');
    if (signs === 'triangles') marks.push('triangles');
  }
  if (full) {
    variables['--look-full-corners'] = `${full.corners ?? 0}px`;
    variables['--look-full-margin'] = `${full.margin ?? 0}px`;
    if (full.edge && window) marks.push('full-edge');
  }
  if (gap !== undefined) variables['--grid-gap'] = `${gap}px`;
  const behind = pageFill(tokens);
  if (behind) variables['--look-page-fill'] = behind.css;
  if (meter) marks.push('meter');
  return { variables, marks: marks.join(' ') };
}

/** The CSS of the parts that are inside a tile. Empty where none is. */
export function tilePartsCss(tokens: Inks & Pick<ThemeTokens, 'parts'>): string {
  const { parts } = tokens;
  if (!parts) return '';
  const inside = Object.entries({ ...shapesOf(parts), meter: parts.meter }).filter((entry): entry is [keyof typeof RULES, LookShape] => entry[1] !== undefined);
  const rules = [...inside.map(([name]) => RULES[name]), ...(parts.title ? [RULES.title] : [])].join('');
  if (!rules) return '';
  const variables = inside.flatMap(([name, shape]) => shapeVariables(name, shape, tokens)).map(([name, value]) => ` ${name}: ${value};`).join('');
  return `\n@layer board {\n${variables && `  :root {${variables} }\n`}${rules}}`;
}

// What each of them draws in a tile, over the SDK's base and the style's own rules, in the same layer. The hub has the same text.
const RULES = {
  title: `  @media (min-height: 101px) { :root[data-view='cover'] { --t-top: 12px; } }
`,
  button: `  :root { --t-pill: var(--look-button-corners, 999px); --t-radius: min(7px, var(--look-button-corners, 7px)); }
  .t-button, .t-button:hover { border-width: var(--look-button-border, 1px); padding: calc(5px + var(--look-button-edge, 0px)) calc(12px + var(--look-button-edge, 0px)); background: var(--look-button-fill, var(--board-surface)); box-shadow: var(--look-button-drawn, none); color: var(--look-button-text, var(--board-fg)); }
  .t-button:active { box-shadow: var(--look-button-pressed, none); }
`,
  main: `  .t-primary, .t-primary:hover { border-width: var(--look-main-border, 1px); padding: calc(5px + var(--look-main-edge, 0px)) calc(12px + var(--look-main-edge, 0px)); border-radius: var(--look-main-corners, var(--t-pill)); background: var(--look-main-fill, var(--board-accent)); box-shadow: var(--look-main-drawn, none); color: var(--look-main-text, var(--board-accent-fg)); }
  .t-primary:active { box-shadow: var(--look-main-pressed, none); }
`,
  field: `  .t-field, .t-field:focus { border-width: var(--look-field-border, 1px); padding: calc(6px + var(--look-field-edge, 0px)) calc(8px + var(--look-field-edge, 0px)); border-radius: var(--look-field-corners, var(--t-radius)); background: var(--look-field-fill, var(--board-surface)); box-shadow: var(--look-field-drawn, none); color: var(--look-field-text, var(--board-fg)); }
  .t-field:focus { outline: 2px solid var(--board-fg); outline-offset: 1px; }
  .t-field::placeholder { color: var(--look-field-text, var(--board-muted)); }
`,
  tick: `  .t-check:not(:disabled) { border-width: var(--look-tick-border, 1.5px); border-radius: var(--look-tick-corners, 5px); background: var(--look-tick-fill, none); box-shadow: var(--look-tick-drawn, none); color: var(--look-tick-text, var(--board-accent-fg)); }
  :is([aria-checked='true'], [aria-pressed='true']):not(:disabled) > .t-check, .t-check:is([aria-checked='true'], [aria-pressed='true']):not(:disabled) { background: var(--look-tick-fill, var(--board-accent)); }
`,
  meter: `  .t-meter { height: calc(6px + 2 * var(--look-meter-edge, 0px)); padding: var(--look-meter-edge, 0px); border-radius: var(--look-meter-corners, 99px); background: var(--look-meter-fill, color-mix(in srgb, var(--board-fg) 10%, var(--board-surface))); box-shadow: var(--look-meter-drawn, none); }
  .t-meter > * { border-radius: inherit; }
`,
};
