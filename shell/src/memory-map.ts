// The picture of what an assistant knows, worked out and not drawn (components/Memory.tsx draws it):
// which pages there are and what each is linked with, where a page stands, and what the tile says at
// rest.
//
// - Places follow a rule and nothing is simulated: the same notes give the same picture every time.
// - A tile that notes come from, or name, is a dot too, while the person has it on their board: a link to
//   one that is gone, or no longer shared with them, leads nowhere and is left out.
// - Pages that others show the person are dots too, in a field of their own: two graphs side by side, which
//   touch where somebody drew a line, and are never made one. A link to a page that is not shown is left
//   out, and nothing says so. They are nowhere at rest.
// - Whatever order a picture has, the list beside it has too: most linked first, then newest.
// - At rest the tile stands on a board that others may see over a shoulder. So nothing about somebody's
//   health is said there, nor anything that somebody else wrote; opened, the tile says all of it.
// It knows nothing of the page, so the hub's tests can ask it.

import { farIn, tileIn, type AccountUser, type NoteFactShown, type NotePageShown, type NotesFromOthersResponse, type NotesOutline, type PageKind } from './shared/index.ts';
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
interface TileLink {
  tile: string;
  why: string[];
  /** The page depends on it. */
  needs: boolean;
  /** How many of the page's notes come from it. */
  facts: number;
}

/** A link of the person's own page to a page, or a note, of somebody else's. */
interface FarLink {
  /** `@handle/p-…` or `@handle/f-…`. */
  to: string;
  why: string;
  needs: boolean;
}

/** A note of the person's own, out of a tile's data (notebook.ts). */
export interface OwnNote {
  id: string;
  title: string;
  /** Markdown, as the person wrote it. */
  text: string;
  /** The day it was changed last, as `2026-12-22`. */
  day: string | null;
  /** The folder it is in, and that folder's sign, an emoji. */
  subject: string | null;
  icon: string | null;
}

export interface KnownPage {
  /** Its set and its file: a page is one of its set, also where another set has one of the same name. A tile is one for all sets. */
  key: string;
  set: SetKey;
  /** Its file; a tile's name, or `@owner/name`; the id of a note of the person's own. */
  path: string;
  title: string;
  kind: PageKind | 'tile' | 'note';
  about: string;
  facts: number;
  others: number;
  newest: string | null;
  /** Each linked page once, in the picture's order. */
  links: PageLink[];
  /** The tiles it has to do with, whether the person has them or not (`withTiles`). */
  tiles: TileLink[];
  /** The notes of others it is linked with, whether the person still sees them or not (`withOthers`). */
  far?: FarLink[];
  /** Whose it is, for a page that somebody shows the person. */
  of?: AccountUser;
  /** The person's own note of that title: with `kind` "note" all there is, else beside the assistant's page. */
  note?: OwnNote;
}

export type Pages = ReadonlyMap<string, KnownPage>;

export const pageKey = (set: SetKey, path: string): string => `${set ?? ''}\n${path}`;
/** The same tile for every assistant; no page's file has such a name. */
export const tileKey = (tile: string): string => pageKey(null, `tile:${tile}`);

/** A page of somebody else; `path` is its id. No set has an `@` in its key, and no page's file such a name. */
export const othersKey = (owner: string, id: string): string => `@${owner}\n${id}`;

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
  for (const [set, outline] of outlines) {
    for (const entry of outline.entries) {
      const from = pages.get(pageKey(set, entry.path));
      if (!from) continue;
      const tileOf = (tile: string): TileLink => {
        let one = from.tiles.find((each) => each.tile === tile);
        if (!one) from.tiles.push((one = { tile, why: [], needs: false, facts: 0 }));
        return one;
      };
      for (const { tile, facts } of entry.tiles) tileOf(tile).facts += facts;
      for (const { to: name, page, why, needs } of entry.links) {
        const tile = page === null ? tileIn(name) : null;
        if (tile) {
          const one = tileOf(tile.tile);
          if (why && !one.why.includes(why)) one.why.push(why);
          one.needs ||= needs;
          continue;
        }
        if (page === null && farIn(name)) {
          (from.far ??= []).push({ to: name, why, needs });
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

/** One more reason for `from` to be linked with `to`; `needs`: which of the two depends on the other. */
export function link(from: KnownPage, to: KnownPage, why: string, needs: 'it' | 'this' | null): void {
  let one = from.links.find((each) => each.to === to.key);
  if (!one) from.links.push((one = { to: to.key, why: [], needs: null }));
  if (why && !one.why.includes(why)) one.why.push(why);
  if (needs) one.needs = one.needs === null || one.needs === needs ? needs : 'both';
}

/** Each page's links in the picture's order. */
export function inOrder(pages: Pages): void {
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

/**
 * The person's pages with those that others show them, `from` the hub: linked among each other as their
 * owner linked them, and with the person's own as the person did, with a page or a note on it. What such a
 * link leads to is there or is not; where it is not, there is no link.
 */
export function withOthers(pages: Pages, from: NotesFromOthersResponse['from']): Pages {
  if (from.length === 0) return pages;
  const all = new Map([...pages].map(([key, page]) => [key, { ...page, links: [...page.links] }]));
  /** Every entry's page by the address a link has. */
  const at = new Map<string, KnownPage>();
  for (const { owner, pages: theirs } of from) {
    for (const { id, title, kind, about, facts } of theirs) {
      const newest = facts.reduce<string | null>((day, { date }) => (date !== null && (day === null || date > day) ? date : day), null);
      const page: KnownPage = { key: othersKey(owner.handle, id), set: null, path: id, title, kind, about, facts: facts.length, others: 0, newest, links: [], tiles: [], of: owner };
      all.set(page.key, page);
      for (const entry of [id, ...facts.map((fact) => fact.id)]) at.set(`@${owner.handle}/${entry}`, page);
    }
  }
  const both = (one: KnownPage, other: KnownPage | undefined, why: string, needs: boolean) => {
    if (!other || other === one) return;
    link(one, other, why, needs ? 'it' : null);
    link(other, one, why, needs ? 'this' : null);
  };
  for (const { owner, pages: theirs } of from) for (const { id, facts } of theirs) for (const { to, why, needs } of facts.flatMap((fact) => fact.links)) both(all.get(othersKey(owner.handle, id))!, at.get(`@${owner.handle}/${to}`), why, needs);
  for (const page of pages.values()) for (const { to, why, needs } of page.far ?? []) both(all.get(page.key)!, at.get(to), why, needs);
  inOrder(all);
  return all;
}

/** Links of a page into one graph: its own, or, with `of`, somebody else's; null is the person's own, seen from another's page. */
export interface LinksInto {
  of: AccountUser | null;
  /** The page's own graph. */
  same: boolean;
  links: PageLink[];
}

/** What a page is linked with, its own graph first and then each other one: the order of its list, and of its picture. */
export function linksByGraph(pages: Pages, page: KnownPage): LinksInto[] {
  const graphs: LinksInto[] = [{ of: page.of ?? null, same: true, links: [] }];
  for (const link of page.links) {
    const of = pages.get(link.to)!.of ?? null;
    let graph = graphs.find((one) => one.of?.handle === of?.handle);
    if (!graph) graphs.push((graph = { of, same: false, links: [] }));
    graph.links.push(link);
  }
  return graphs;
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

interface Neighbour extends Spot {
  page: KnownPage;
  link: PageLink;
  /** Its name stands above it, in the upper half, so that no line runs through it. */
  above: boolean;
  /** Small dots further out: it is linked with pages that are not in the picture. */
  behind: Spot[];
}

/** A part of the picture, in hundredths of its width and its height. */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Another graph in the picture of a page, in a field of its own, with some of its pages; those without `link` have nothing to do with the page. */
interface Field extends Box {
  of: AccountUser | null;
  neighbours: (Spot & { page: KnownPage; link: PageLink | null })[];
}

export interface Around extends Spot {
  centre: KnownPage;
  neighbours: Neighbour[];
  fields: Field[];
  /** Where the page and its neighbours stand, when they are somebody else's. */
  frame: Box | null;
  /** Lines between others in the picture that are linked with each other too; `far`: from one graph to another. */
  sides: { from: Spot; to: Spot; far: boolean }[];
  /** How many more it is linked with, and the place of the first of them in its list. */
  more: number;
  next: number;
}

const CENTRE: Spot = { x: 50, y: 49 };
const REACH = { x: 33, y: 33 };
/** How much further out the small dots stand, and how far apart, in degrees. */
const BEHIND = { reach: 1.42, apart: 9, most: 3 };

/** Two decimals are finer than a pixel, and the same on every machine. */
const round = (n: number): number => Math.round(n * 100) / 100;

/** The page's own place, how far around it the others stand, and the arc without any, in degrees, through which lines lead to another graph. */
interface Ring {
  at: Spot;
  reach: Spot;
  gap: { at: number; half: number } | null;
}
const ALONE: Ring = { at: CENTRE, reach: REACH, gap: null };
/** Somebody else's page: whose it is stands in the frame's first line, and under that the name of the uppermost page has its two lines. */
const ALONE_FRAMED = { ring: { at: { x: 50, y: 52 }, reach: { x: 33, y: 28 }, gap: null } as Ring, frame: { left: 1, top: 1, width: 98, height: 97 } } as const;

/** The place at `degrees` (0: to the right, clockwise) on the ring, `out` times as far out as a neighbour. */
function onRing({ at, reach }: Ring, degrees: number, out = 1): Spot {
  const angle = (degrees * Math.PI) / 180;
  return { x: round(at.x + reach.x * out * Math.cos(angle)), y: round(at.y + reach.y * out * Math.sin(angle)) };
}

/** Where `count` neighbours stand: evenly around, the first at the top, or beside it where their number is even. With a gap: evenly on the rest of the ring. */
export function ring(count: number, gap: Ring['gap'] = null): number[] {
  if (gap) {
    const step = (360 - 2 * gap.half) / Math.max(1, count);
    const angles = Array.from({ length: count }, (_, index) => ((((gap.at + gap.half + (index + 0.5) * step + 90) % 360) + 360) % 360) - 90);
    // The first is the first from the top on, clockwise.
    return angles.sort((a, b) => a - b);
  }
  const step = 360 / Math.max(1, count);
  const first = -90 + (count % 2 === 0 ? step / 2 : 0);
  return Array.from({ length: count }, (_, index) => first + index * step);
}

/**
 * Where another graph stands beside the page's own: to the right of it, or in a narrow picture under it.
 * One of them has room for several pages, two share it, and a third is not in the picture. `framed`: the
 * ring where the page is somebody else's, with room for a line above it.
 */
const BESIDE = {
  wide: { ring: { at: { x: 32, y: 49 }, reach: { x: 22.5, y: 33 }, gap: { at: 0, half: 34 } }, framed: { at: { x: 32, y: 51 }, reach: { x: 22.5, y: 31 }, gap: { at: 0, half: 34 } }, frame: { left: 1, top: 2, width: 62, height: 95 }, field: { left: 66, top: 2, width: 32.5, height: 95 }, most: [4, 2] },
  narrow: { ring: { at: { x: 50, y: 32.5 }, reach: { x: 33, y: 21.5 }, gap: { at: 90, half: 30 } }, framed: { at: { x: 50, y: 37 }, reach: { x: 33, y: 20 }, gap: { at: 90, half: 30 } }, frame: { left: 2, top: 0, width: 96, height: 66 }, field: { left: 2, top: 68.5, width: 96, height: 30 }, most: [3, 1] },
} as const;
/** Between two fields. */
const APART = 2.5;

/** The fields of other graphs: those that the page is linked with, and in a wide picture of an own page also what else others show. */
function fieldsOf(pages: Pages, centre: KnownPage, graphs: readonly LinksInto[], shape: 'wide' | 'narrow'): Field[] {
  const linked = graphs.filter((graph) => !graph.same);
  const others = new Map<string, { of: AccountUser | null; pages: { page: KnownPage; link: PageLink | null }[] }>(linked.map(({ of, links }) => [of?.handle ?? '', { of, pages: links.map((link) => ({ page: pages.get(link.to)!, link })) }]));
  if (shape === 'wide' && !centre.of) {
    for (const page of [...pages.values()].sort(byWeight)) {
      if (!page.of) continue;
      const graph = others.get(page.of.handle) ?? { of: page.of, pages: [] };
      others.set(page.of.handle, graph);
      if (!graph.pages.some((one) => one.page === page)) graph.pages.push({ page, link: null });
    }
  }
  const { field, most } = BESIDE[shape];
  const shown = [...others.values()].slice(0, most.length);
  const wide = shape === 'wide';
  return shown.map((graph, index): Field => {
    const part = ((wide ? field.height : field.width) - APART * (shown.length - 1)) / shown.length;
    const box: Box = wide ? { ...field, top: round(field.top + index * (part + APART)), height: round(part) } : { ...field, left: round(field.left + index * (part + APART)), width: round(part) };
    const dots = graph.pages.slice(0, most[shown.length - 1]);
    return {
      of: graph.of,
      ...box,
      neighbours: dots.map(({ page, link }, at) => {
        const along = (at + 0.5) / dots.length;
        // Under the name of the field, one below the other, three and more to the left and the right in turn, so
        // that a line between two does not run through a third; in a narrow picture one beside the other.
        const across = dots.length < 3 ? 0.5 : at % 2 === 0 ? 0.36 : 0.64;
        return { page, link, ...(wide ? { x: round(box.left + box.width * across), y: round(box.top + 5 + (box.height - 10) * along) } : { x: round(box.left + box.width * along), y: round(box.top + box.height * 0.42) }) };
      }),
    };
  });
}

/** How far a place is from the line through two others, in hundredths. */
const besideLine = (at: Spot, from: Spot, to: Spot): number => Math.abs((to.x - from.x) * (from.y - at.y) - (from.x - at.x) * (to.y - from.y)) / Math.hypot(to.x - from.x, to.y - from.y);

/** A page and what it is linked with. `shape`: the picture has room for other graphs beside the page's own, and in which form; left out where it has none to show. */
export function around(pages: Pages, centre: KnownPage, most: number, shape: 'wide' | 'narrow' | null = null): Around {
  const graphs = linksByGraph(pages, centre);
  const fields = shape ? fieldsOf(pages, centre, graphs, shape) : [];
  const room = shape && fields.length > 0 ? BESIDE[shape] : null;
  const place: Ring = centre.of ? (room?.framed ?? ALONE_FRAMED.ring) : (room?.ring ?? ALONE);
  const own = graphs[0]!.links;
  const shown = own.slice(0, most);
  const inside = new Set([centre.key, ...shown.map((link) => link.to), ...fields.flatMap((field) => field.neighbours.map(({ page }) => page.key))]);
  const angles = ring(shown.length, place.gap);
  const neighbours = shown.map((link, index): Neighbour => {
    const page = pages.get(link.to)!;
    const angle = angles[index]!;
    // A tile is opened by a press, and never in the middle.
    const dots = page.kind === 'tile' ? 0 : Math.min(BEHIND.most, page.links.filter((each) => !inside.has(each.to)).length);
    const spot = onRing(place, angle);
    return { page, link, ...spot, above: spot.y < place.at.y - 1, behind: Array.from({ length: dots }, (_, dot) => onRing(place, angle + (dot - (dots - 1) / 2) * BEHIND.apart, BEHIND.reach)) };
  });
  const all = [...neighbours, ...fields.flatMap((field) => field.neighbours)];
  const sides: Around['sides'] = [];
  all.forEach((one, index) => {
    for (const other of all.slice(index + 1)) {
      if (!one.page.links.some((link) => link.to === other.page.key)) continue;
      const far = one.page.of?.handle !== other.page.of?.handle;
      // To another graph through the page in the middle: it would lie on that page's own line there, and read as one of its.
      if (!far || besideLine(place.at, one, other) > 6) sides.push({ from: { x: one.x, y: one.y }, to: { x: other.x, y: other.y }, far });
    }
  });
  const list = graphs.flatMap((graph) => graph.links);
  const next = list.findIndex((link) => !inside.has(link.to));
  return {
    centre,
    ...place.at,
    neighbours,
    fields,
    frame: centre.of ? (room ?? ALONE_FRAMED).frame : null,
    sides,
    more: list.filter((link) => !inside.has(link.to)).length,
    next: next === -1 ? list.length : next,
  };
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
