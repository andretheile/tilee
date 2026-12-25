// One page in the middle and what it is linked with around it: where each stands, worked out and not drawn (Picture.tsx
// and SmallPicture.tsx draw it). Places follow a rule and nothing is simulated: the same notes give the same picture every
// time.

import type { AccountUser } from '../server/index.ts';
import { byWeight, linksByGraph, type KnownPage, type LinksInto, type PageLink, type Pages } from './pages.ts';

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
