// The picture of what an assistant knows, worked out and not drawn (components/Memory.tsx draws it):
// which pages there are and what each is linked with, where a page stands, and what the tile says at
// rest.
//
// - Places follow a rule and nothing is simulated: the same notes give the same picture every time.
// - A tile that notes come from, or name, is a dot too, while the person has it on their board: a link to
//   one that is gone, or no longer shared with them, leads nowhere and is left out.
// - Whatever order a picture has, the list beside it has too: most linked first, then newest.
// - At rest the tile stands on a board that others may see over a shoulder. So nothing about somebody's
//   health is said there, nor anything that somebody else wrote; opened, the tile says all of it.
// It knows nothing of the page, so the hub's tests can ask it.

import { tileIn, type NoteFactShown, type NotePageShown, type NotesOutline, type PageKind } from '@tilee/hub/shared';
import { aboutHealth } from './health-words.ts';

/** Whose notes: the key of a tile or a folder, or null for the board's assistant. */
export type SetKey = string | null;

export interface PageLink {
  /** The other page's key. */
  to: string;
  /** Why, in the assistant's words, each once; those of the other page's facts too. */
  why: string[];
  /** This page depends on the other one, the other one on this, or both. */
  needs: 'it' | 'this' | 'both' | null;
  /** Of a page and a tile: how many notes of the page come from it. */
  facts?: number;
}

/** A tile that a page has to do with. */
export interface TileLink {
  tile: string;
  why: string[];
  /** The page depends on it. */
  needs: boolean;
  /** How many of the page's notes come from it. */
  facts: number;
}

export interface KnownPage {
  /** Its set and its file: a page is one of its set, also where another set has one of the same name. A tile is one for all sets. */
  key: string;
  set: SetKey;
  /** Its file; a tile's name, or `@owner/name`. */
  path: string;
  title: string;
  kind: PageKind | 'tile';
  about: string;
  facts: number;
  others: number;
  newest: string | null;
  /** Each linked page once, in the picture's order. */
  links: PageLink[];
  /** The tiles it has to do with, whether the person has them or not (`withTiles`). */
  tiles: TileLink[];
}

export type Pages = ReadonlyMap<string, KnownPage>;

export const pageKey = (set: SetKey, path: string): string => `${set ?? ''}\n${path}`;
/** The same tile for every assistant; no page's file has such a name. */
export const tileKey = (tile: string): string => pageKey(null, `tile:${tile}`);

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Most linked first, then newest, then by name: the order of every picture, and of the list beside it. */
export function byWeight(a: KnownPage, b: KnownPage): number {
  return b.links.length - a.links.length || compare(b.newest ?? '', a.newest ?? '') || compare(a.title, b.title) || compare(a.key, b.key);
}

/** The pages of these sets with their links, which lead both ways. Older notes, which are no pages, are not among them. */
export function knownPages(outlines: ReadonlyMap<SetKey, NotesOutline>): Pages {
  const pages = new Map<string, KnownPage>();
  for (const [set, outline] of outlines) {
    for (const { path, page, title, kind, about, facts, others, newest } of outline.entries) {
      if (page) pages.set(pageKey(set, path), { key: pageKey(set, path), set, path, title, kind, about, facts, others, newest, links: [], tiles: [] });
    }
  }
  const link = (from: KnownPage, to: KnownPage, why: string, needs: 'it' | 'this' | null) => {
    let one = from.links.find((each) => each.to === to.key);
    if (!one) from.links.push((one = { to: to.key, why: [], needs: null }));
    if (why && !one.why.includes(why)) one.why.push(why);
    if (needs) one.needs = one.needs === null || one.needs === needs ? needs : 'both';
  };
  for (const [set, outline] of outlines) {
    for (const entry of outline.entries) {
      const from = pages.get(pageKey(set, entry.path));
      if (!from) continue;
      const tileOf = (tile: string): TileLink => {
        let one = from.tiles.find((each) => each.tile === tile);
        if (!one) from.tiles.push((one = { tile, why: [], needs: false, facts: 0 }));
        return one;
      };
      for (const { tile, facts } of entry.tiles ?? []) tileOf(tile).facts += facts;
      for (const { to: name, page, why, needs } of entry.links) {
        const tile = page === null ? tileIn(name) : null;
        if (tile) {
          const one = tileOf(tile.tile);
          if (why && !one.why.includes(why)) one.why.push(why);
          one.needs ||= needs;
          continue;
        }
        const to = page === null ? undefined : pages.get(pageKey(set, page));
        if (!to || to === from) continue;
        link(from, to, why, needs ? 'it' : null);
        link(to, from, why, needs ? 'this' : null);
      }
    }
  }
  inOrder(pages);
  return pages;
}

function inOrder(pages: Pages): void {
  for (const page of pages.values()) page.links.sort((a, b) => byWeight(pages.get(a.to)!, pages.get(b.to)!));
}

/** The pages with the tiles they have to do with, each a dot as well. `titles`: the tiles that may be shown, by their names. */
export function withTiles(pages: Pages, titles: ReadonlyMap<string, string>): Pages {
  const all = new Map<string, KnownPage>();
  const tiles = new Map<string, KnownPage>();
  for (const page of pages.values()) {
    const links = [...page.links];
    for (const { tile, why, needs, facts } of page.tiles) {
      const title = titles.get(tile);
      if (title === undefined) continue;
      const key = tileKey(tile);
      const dot = tiles.get(key) ?? { key, set: null, path: tile, title, kind: 'tile', about: '', facts: 0, others: 0, newest: null, links: [], tiles: [] };
      tiles.set(key, dot);
      dot.links.push({ to: page.key, why, needs: needs ? 'this' : null, facts });
      links.push({ to: key, why, needs: needs ? 'it' : null, facts });
    }
    all.set(page.key, { ...page, links });
  }
  if (tiles.size === 0) return pages;
  for (const tile of tiles.values()) all.set(tile.key, tile);
  inOrder(all);
  return all;
}

/** The pages without one that was just deleted, until they are read again. */
export function withoutPage(pages: Pages, key: string): Pages {
  const left = new Map<string, KnownPage>();
  for (const page of pages.values()) if (page.key !== key) left.set(page.key, { ...page, links: page.links.filter((link) => link.to !== key) });
  return left;
}

/** The page that changed last, where the picture begins, of pages without tiles (`withTiles`); of several of one day the most linked. */
export function newestPage(pages: Pages): KnownPage | null {
  let newest: KnownPage | null = null;
  for (const page of pages.values()) {
    if (!newest || compare(newest.newest ?? '', page.newest ?? '') < 0 || (newest.newest === page.newest && byWeight(page, newest) < 0)) newest = page;
  }
  return newest;
}

// --- one page and what it is linked with ------------------------------------------------------

/** A place in the picture, in hundredths of its width and its height. */
export interface Spot {
  x: number;
  y: number;
}

export interface Neighbour extends Spot {
  page: KnownPage;
  link: PageLink;
  /** Its name stands above it, in the upper half, so that no line runs through it. */
  above: boolean;
  /** Small dots further out: it is linked with pages that are not in the picture. */
  behind: Spot[];
}

export interface Around {
  centre: KnownPage;
  neighbours: Neighbour[];
  /** Lines between neighbours that are linked with each other too. */
  sides: [Spot, Spot][];
  /** How many more it is linked with. */
  more: number;
}

export const CENTRE: Spot = { x: 50, y: 49 };
const REACH = { x: 33, y: 33 };
/** How much further out the small dots stand, and how far apart, in degrees. */
const BEHIND = { reach: 1.42, apart: 9, most: 3 };

/** The place at `degrees` (0: to the right, clockwise) on the ring, `out` times as far out as a neighbour. */
function onRing(degrees: number, out = 1): Spot {
  const angle = (degrees * Math.PI) / 180;
  // Two decimals are finer than a pixel, and the same on every machine.
  const round = (n: number) => Math.round(n * 100) / 100;
  return { x: round(CENTRE.x + REACH.x * out * Math.cos(angle)), y: round(CENTRE.y + REACH.y * out * Math.sin(angle)) };
}

/** Where `count` neighbours stand: evenly around, the first at the top, or beside it where their number is even. */
export function ring(count: number): number[] {
  const step = 360 / Math.max(1, count);
  const first = -90 + (count % 2 === 0 ? step / 2 : 0);
  return Array.from({ length: count }, (_, index) => first + index * step);
}

export function around(pages: Pages, centre: KnownPage, most: number): Around {
  const shown = centre.links.slice(0, most);
  const inside = new Set([centre.key, ...shown.map((link) => link.to)]);
  const angles = ring(shown.length);
  const neighbours = shown.map((link, index): Neighbour => {
    const page = pages.get(link.to)!;
    const angle = angles[index]!;
    // A tile is opened by a press, and never in the middle.
    const dots = page.kind === 'tile' ? 0 : Math.min(BEHIND.most, page.links.filter((each) => !inside.has(each.to)).length);
    const spot = onRing(angle);
    return { page, link, ...spot, above: spot.y < CENTRE.y - 1, behind: Array.from({ length: dots }, (_, dot) => onRing(angle + (dot - (dots - 1) / 2) * BEHIND.apart, BEHIND.reach)) };
  });
  const sides: [Spot, Spot][] = [];
  neighbours.forEach((one, index) => {
    for (const other of neighbours.slice(index + 1)) if (one.page.links.some((link) => link.to === other.page.key)) sides.push([{ x: one.x, y: one.y }, { x: other.x, y: other.y }]);
  });
  return { centre, neighbours, sides, more: centre.links.length - shown.length };
}

/** Fewer neighbours than this make no picture. */
const FEW = 3;

/**
 * The small picture for a page: the page in the middle, or, where it is linked with few, the most linked
 * one of those with the page beside it. So the picture says what the page belongs to.
 */
export function smallAround(pages: Pages, page: KnownPage, most: number): Around {
  let centre = page;
  if (page.links.length < FEW) for (const { to } of page.links) if (pages.get(to)!.kind !== 'tile' && pages.get(to)!.links.length > centre.links.length) centre = pages.get(to)!;
  if (centre !== page) centre = { ...centre, links: [...centre.links].sort((a, b) => Number(b.to === page.key) - Number(a.to === page.key)) };
  return around(pages, centre, most);
}

// --- everything at once -----------------------------------------------------------------------

/** Dots in the picture of everything, and how many of them carry their name: all of a few, the most linked of many. */
export const SKY_MOST = 300;
export const SKY_NAMED = 12;
export const SKY_FEW = 20;
/** Every dot is as large to a finger as any button. */
const TOUCH = 44;
/** The room of a name under its dot, in pixels from the dot's middle. */
const NAME = { side: 62, below: 46 };

export interface Star {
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
  const step = Math.max(TOUCH, Math.min(92, room));
  const columns = Math.max(1, Math.floor((width - step / 2) / step));
  const between = width / (columns + 0.5);
  const line = Math.max(TOUCH, between * 0.87);
  let rows = Math.max(1, Math.floor(height / line), Math.ceil((chosen.length + named.length * 4) / columns));
  for (;;) {
    const stars = placed(pages, chosen, named, { columns, rows, between, line });
    if (stars) return { ...inTheMiddle(chosen.map((page) => stars.get(page.key)!), height, line), more: [...pages.values()].filter((page) => page.kind !== 'tile').length - chosen.filter((page) => page.kind !== 'tile').length };
    rows += 2;
  }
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

function placed(pages: Pages, chosen: readonly KnownPage[], named: readonly KnownPage[], grid: { columns: number; rows: number; between: number; line: number }): Map<string, Star> | null {
  const { columns, rows, between, line } = grid;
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

// --- at rest ----------------------------------------------------------------------------------

/** What may stand on the board at rest: not about health, and not all of it somebody else's words. */
export const showsAtRest = (page: KnownPage): boolean => !aboutHealth(`${page.title} ${page.about}`) && (page.others === 0 || page.others < page.facts);

/** The newest note of a page that may stand on the board, or null when it has none. */
export function lineOf(page: Pick<NotePageShown, 'parts'>): string | null {
  let newest: NoteFactShown | null = null;
  for (const part of page.parts) {
    if (!('fact' in part) || part.fact.other || !part.fact.text.trim() || aboutHealth(part.fact.text)) continue;
    if (!newest || compare(newest.date ?? '', part.fact.date ?? '') < 0) newest = part.fact;
  }
  return newest?.text.trim() ?? null;
}

export interface Rest {
  /** The pages it may show and name, with only the links between them. */
  pages: Pages;
  /** Pages with something new in the last seven days: all of them, and the names it may say. */
  fresh: number;
  names: string[];
}

const DAY_MS = 86_400_000;

/** What the tile says at rest. `today`: the day it is for the person, as `2026-12-22`. */
export function atRest(pages: Pages, today: string): Rest {
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - 6 * DAY_MS).toISOString().slice(0, 10);
  const fresh = [...pages.values()].filter((page) => page.newest !== null && page.newest >= since);
  const shown = new Map<string, KnownPage>();
  for (const page of pages.values()) if (showsAtRest(page)) shown.set(page.key, page);
  for (const page of shown.values()) shown.set(page.key, { ...page, links: page.links.filter((link) => shown.has(link.to)) });
  return {
    pages: shown,
    fresh: fresh.length,
    names: fresh.filter((page) => shown.has(page.key)).sort((a, b) => compare(b.newest!, a.newest!) || byWeight(a, b)).map((page) => page.title),
  };
}
