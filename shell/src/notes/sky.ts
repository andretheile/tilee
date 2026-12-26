// All pages in one picture: where each stands, worked out and not drawn (Everything.tsx draws it), by a rule as in
// around.ts.

import type { AccountUser } from '../server/index.ts';
import { byWeight, type KnownPage, type Pages } from './pages.ts';

/** Dots in the picture of everything, and how many of them carry their name: all of a few, the most linked of many. */
export const SKY_MOST = 300;
export const SKY_NAMED = 12;
export const SKY_FEW = 20;
/** Every dot is as large to a finger as any button. */
const TOUCH = 44;
/** The room of a name under its dot, in pixels from the dot's middle. */
const NAME = { side: 62, below: 46 };

interface Star {
  page: KnownPage;
  /** Pixels from the picture's top left. */
  x: number;
  y: number;
  named: boolean;
}

export interface Sky {
  stars: Star[];
  height: number;
  /** Pages past SKY_MOST. */
  more: number;
}

/** The pages from the most linked one along their links, so that what belongs together comes one after the other. */
function alongLinks(pages: Pages, chosen: readonly KnownPage[]): KnownPage[] {
  const wanted = new Set(chosen.map((page) => page.key));
  const out: KnownPage[] = [];
  for (const start of chosen) {
    if (!wanted.delete(start.key)) continue;
    const queue = [start];
    for (let page = queue.shift(); page; page = queue.shift()) {
      out.push(page);
      for (const { to } of page.links) if (wanted.delete(to)) queue.push(pages.get(to)!);
    }
  }
  return out;
}

/**
 * All pages in a picture `width` pixels wide and at least `height` high. The places are those of a
 * honeycomb whose cells a finger can hit; each page takes the free one nearest to the pages it is linked
 * with that stand already, the first ones the middle. The most linked pages come first, each with room
 * for its name. More pages make the picture higher.
 */
export function sky(pages: Pages, width: number, height: number): Sky {
  const chosen = [...pages.values()].sort(byWeight).slice(0, SKY_MOST);
  const named = chosen.length <= SKY_FEW ? chosen : chosen.slice(0, SKY_NAMED);
  // Wider apart while there is room, never closer than a finger needs.
  const room = Math.sqrt((width * height) / Math.max(1, chosen.length + named.length * 3));
  const grid = (step: number): Omit<Grid, 'split'> => {
    const columns = Math.max(1, Math.floor((width - step / 2) / step));
    const between = width / (columns + 0.5);
    const line = Math.max(TOUCH, between * 0.87);
    return { columns, between, line, rows: Math.max(1, Math.floor(height / line), Math.ceil((chosen.length + named.length * 4) / columns)) };
  };
  // On a narrow screen a name in the middle has room for none beside it: where they do not all fit like
  // that, the middle stays free of them, and there are two columns, on a grid as fine as it may be.
  const grids: Grid[] = [{ ...grid(Math.max(TOUCH, Math.min(92, room))), split: false }, { ...grid(TOUCH), split: true }];
  for (;;) {
    for (const each of grids) {
      const stars = placed(pages, chosen, named, each);
      if (stars) return { ...inTheMiddle(chosen.map((page) => stars.get(page.key)!), height, each.line), more: [...pages.values()].filter((page) => page.kind !== 'tile').length - chosen.filter((page) => page.kind !== 'tile').length };
      each.rows += 2;
    }
  }
}

/** Another graph in the picture of everything: where its field begins and ends, in pixels. */
export interface SkyField {
  of: AccountUser;
  y: number;
  height: number;
}

/** Round about a field, above it, and for the name at its top, in pixels; and how high it is at least. */
const FIELD = { side: 8, above: 14, name: 34, least: 110 };

/** Everything at once: the person's own pages as `sky` puts them, and below them each other graph in a field of its own. */
export function skies(pages: Pages, width: number, height: number): Sky & { fields: SkyField[] } {
  const graphs = new Map<string, Map<string, KnownPage>>([['', new Map()]]);
  for (const page of pages.values()) {
    const whose = page.of?.handle ?? '';
    if (!graphs.has(whose)) graphs.set(whose, new Map());
    graphs.get(whose)!.set(page.key, page);
  }
  const [own, ...others] = [...graphs.values()] as [Map<string, KnownPage>, ...Map<string, KnownPage>[]];
  // One who has no pages yet sees the others' at the top.
  const first = own.size > 0 ? sky(own, width, others.length > 0 ? height * 0.6 : height) : { stars: [], height: 0, more: 0 };
  const fields: SkyField[] = [];
  const all: Sky = { ...first, stars: [...first.stars] };
  for (const graph of others) {
    const theirs = sky(graph, width - 2 * FIELD.side, FIELD.least);
    const y = all.height + FIELD.above;
    fields.push({ of: [...graph.values()][0]!.of!, y, height: theirs.height + FIELD.name });
    all.stars.push(...theirs.stars.map((star) => ({ ...star, x: star.x + FIELD.side, y: star.y + y + FIELD.name })));
    all.height = y + FIELD.name + theirs.height;
    all.more += theirs.more;
  }
  return { ...all, fields };
}

/** The rows nobody stands in, above and below, are left out; the rest is in the middle of `height`, or makes it higher. */
function inTheMiddle(stars: Star[], height: number, line: number): Pick<Sky, 'stars' | 'height'> {
  if (stars.length === 0) return { stars, height };
  const top = Math.min(...stars.map((star) => star.y)) - line / 2;
  const used = Math.max(...stars.map((star) => star.y + (star.named ? Math.max(NAME.below, line / 2) : line / 2))) - top;
  const high = Math.max(height, Math.ceil(used));
  const by = (high - used) / 2 - top;
  return { stars: stars.map((star) => ({ ...star, y: Math.round((star.y + by) * 10) / 10 })), height: high };
}

/** The places a picture has: `columns` in each of `rows`, every other row half a place further. */
interface Grid {
  columns: number;
  rows: number;
  between: number;
  line: number;
  /** No name in the middle, so that two have room beside each other. */
  split: boolean;
}

function placed(pages: Pages, chosen: readonly KnownPage[], named: readonly KnownPage[], { columns, rows, between, line, split }: Grid): Map<string, Star> | null {
  const middle = { x: (columns * between + between / 2) / 2, y: (rows * line) / 2 };
  const free = new Map<number, { x: number; y: number }>();
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) free.set(row * columns + column, { x: between * (column + 0.5 + (row % 2) / 2), y: line * (row + 0.5) });
  const stars = new Map<string, Star>();
  const put = (page: KnownPage, isNamed: boolean, apart: number): boolean => {
    const there = page.links.flatMap(({ to }) => stars.get(to) ?? []);
    const x = there.length > 0 ? there.reduce((sum, star) => sum + star.x, 0) / there.length : middle.x;
    const y = there.length > 0 ? there.reduce((sum, star) => sum + star.y, 0) / there.length : middle.y;
    let best: number | null = null;
    let least = Infinity;
    for (const [cell, at] of free) {
      if (isNamed) {
        // A name keeps inside the picture and off the other names.
        if (at.x < NAME.side || at.x > (columns + 0.5) * between - NAME.side || at.y > rows * line - NAME.below) continue;
        if (split && Math.abs(at.x - middle.x) < NAME.side / 2) continue;
        if ([...stars.values()].some((star) => Math.abs(star.x - at.x) < NAME.side * 2 && Math.abs(star.y - at.y) < NAME.below + TOUCH / 2)) continue;
        if ([...stars.values()].some((star) => Math.hypot(star.x - at.x, star.y - at.y) < apart)) continue;
      }
      // Of two equally near, the one nearer to the middle, then the earlier one.
      const far = Math.hypot(at.x - x, at.y - y) + Math.hypot(at.x - middle.x, at.y - middle.y) / 1000;
      if (far < least - 1e-6) [least, best] = [far, cell];
    }
    if (best === null) return false;
    const at = free.get(best)!;
    free.delete(best);
    if (isNamed) for (const [cell, other] of free) if (Math.abs(other.x - at.x) < NAME.side && other.y > at.y && other.y - at.y < NAME.below) free.delete(cell);
    stars.set(page.key, { page, x: Math.round(at.x * 10) / 10, y: Math.round(at.y * 10) / 10, named: isNamed });
    return true;
  };
  // Those with a name first, so far apart that what is linked with each finds a place around it.
  const spread = Math.min(columns * between, rows * line) / 4.5;
  for (const page of alongLinks(pages, named)) if (![1, 0.6, 0].some((share) => put(page, true, spread * share))) return null;
  for (const page of alongLinks(pages, chosen)) if (!stars.has(page.key) && !put(page, false, 0)) return null;
  return stars;
}
