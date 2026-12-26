// The pattern of a look with `mosaic` (looks.ts): square tiles with quarter circles, leaves and
// corners, laid out from the board's name, or in one of the fixed ways the person can choose instead.
// The same name always gives the same pattern, and every place in the grid its own piece of it, so that
// two free places beside each other fit together.

import type { StyleLook, ThemePattern } from '../shared/index.ts';

/** One laid tile: its motif (null: the ground alone), its three colours by number, and how it is turned. */
export interface OrnamentTile {
  motif: number | null;
  colours: readonly [number, number, number];
  turn: 0 | 90 | 180 | 270;
  mirrorX: boolean;
  mirrorY: boolean;
}

/**
 * What lies on a tile's ground, on a field of 100 by 100, in the tile's second and third colour. The
 * ground is the first.
 */
export const MOTIFS: readonly { second: string; third?: string }[] = [
  // An arch: a quarter circle, and a smaller one in it.
  { second: 'M0 0H100A100 100 0 0 1 0 100Z', third: 'M0 0H50A50 50 0 0 1 0 50Z' },
  // A leaf from corner to corner.
  { second: 'M0 0A100 100 0 0 1 100 100A100 100 0 0 1 0 0Z' },
  // Two corners that face each other.
  { second: 'M0 0H50A50 50 0 0 1 0 50ZM100 100H50A50 50 0 0 1 100 50Z' },
  // A quarter circle.
  { second: 'M0 0H100A100 100 0 0 1 0 100Z' },
  // A tile cut in two.
  { second: 'M0 0H100L0 100Z' },
];

/** The colours by number: the glaze, half of it, and the tile's own white. */
const GROUNDS: readonly OrnamentTile['colours'][] = [
  [0, 1, 2],
  [2, 1, 0],
  [0, 2, 1],
  [2, 0, 1],
  [1, 0, 2],
  [0, 1, 2],
];

/** A row of numbers from 0 to 1 that a text begins (mulberry32 over an FNV hash). */
function numbersFrom(text: string): () => number {
  let state = 2166136261;
  for (let i = 0; i < text.length; i++) state = Math.imul(state ^ text.charCodeAt(i), 16777619);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let n = Math.imul(state ^ (state >>> 15), 1 | state);
    n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n;
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}

/** The pattern of a name: which tile lies at column `x` of row `y`, both also below zero. */
export function ornament(name: string): (x: number, y: number) => OrnamentTile {
  const next = numbersFrom(name.trim());
  const from = (count: number) => Math.floor(next() * count);
  // Two rows of two, each time another motif than its neighbour's; laid on mirrored, so that it reads as a pattern.
  const first = from(MOTIFS.length);
  const motifs = [first, (first + 1 + from(MOTIFS.length - 1)) % MOTIFS.length];
  const repeat = [motifs[0]!, motifs[1]!, motifs[1]!, from(2) ? motifs[0]! : from(MOTIFS.length)].map((motif) => ({
    motif,
    colours: GROUNDS[from(GROUNDS.length)]!,
    turn: (from(4) * 90) as OrnamentTile['turn'],
  }));
  const mod = (value: number, by: number) => ((value % by) + by) % by;
  return (x, y) => ({ ...repeat[mod(y, 2) * 2 + mod(x, 2)]!, mirrorX: mod(x, 4) > 1, mirrorY: mod(y, 4) > 1 });
}

const AS_DRAWN = { mirrorX: false, mirrorY: false };

/**
 * The patterns to choose from, by column and row, each of them also good as the one row of the top bar.
 * `odd` is every second tile of a row and of a column, as on a chessboard.
 */
const LAID: Record<Exclude<ThemePattern, 'none'>, (x: number, y: number, odd: boolean) => OrnamentTile> = {
  // Two tiles are one arch; beside it and above it stands one in the other colours.
  arches: (x, y) => ({ motif: 0, colours: ((x >> 1) + y) & 1 ? [0, 1, 2] : [2, 0, 1], turn: x & 1 ? 270 : 180, ...AS_DRAWN }),
  // Four leaves meet in a flower.
  leaves: (_x, _y, odd) => ({ motif: 1, colours: odd ? [2, 0, 1] : [0, 2, 1], turn: odd ? 90 : 0, ...AS_DRAWN }),
  // Four halves are a square on its corner; in one row they are a zigzag.
  diamonds: (x, y) => ({ motif: 4, colours: ((x >> 1) + (y >> 1)) & 1 ? [1, 2, 0] : [0, 2, 1], turn: y & 1 ? (x & 1 ? 180 : 270) : x & 1 ? 90 : 0, ...AS_DRAWN }),
  checks: (_x, _y, odd) => ({ motif: null, colours: odd ? [2, 1, 0] : [0, 1, 2], turn: 0, ...AS_DRAWN }),
};

/** The pattern a look shows (looks.ts, `mosaic`) on a board with this name; null for none. */
export function patternOf(mosaic: StyleLook['mosaic'], name: string): ((x: number, y: number) => OrnamentTile) | null {
  if (mosaic === undefined || mosaic === 'none') return null;
  if (mosaic === 'name') return ornament(name);
  const laid = LAID[mosaic];
  // One further, because the piece in the top bar begins at the fourth column: there two tiles that belong together are both in it.
  return (x, y) => laid(x + 1, y, ((x + y) & 1) === 1);
}
