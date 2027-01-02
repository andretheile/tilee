// The pages of what an assistant knows, and what each is linked with: worked out from the outlines that the workspace
// gives, with the tiles, what others show, and the person's own notes (notebook.ts). Where a page stands in the picture
// is in around.ts and sky.ts, and what the tile says at rest in at-rest.ts.
//
// - A tile that notes come from, or name, is a dot too, while the person has it on their board: a link to
//   one that is gone, or no longer shared with them, leads nowhere and is left out.
// - Pages that others show the person are dots too, in a field of their own: two graphs side by side, which
//   touch where somebody drew a line, and are never made one. A link to a page that is not shown is left
//   out, and nothing says so. They are nowhere at rest.
// - Whatever order a picture has, the list beside it has too: most linked first, then newest.
// It knows nothing of the page, so the tests can ask it.

import { tileIn } from '../rules/note-tiles.ts';
import type { AccountUser, NotesFromOthers, NotesOutline, PageKind } from '../server/index.ts';

/** Whose notes: the key of a tile or a folder, or null for the board's assistant. */
export type SetKey = string | null;

/** The outline of a set that holds nothing. */
export const EMPTY_OUTLINE: NotesOutline = { entries: [], left: [], more: 0, sets: null, check: { items: [], more: 0, noOffer: false } };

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

/**
 * Somebody else's page or fact as a link names it (`@handle/p-…`), or null for anything else. Whether the
 * person sees it is another question, and the hub's alone.
 */
export function farIn(to: string): { owner: string; entry: string } | null {
  const [, owner, entry] = /^@([a-z0-9][a-z0-9_-]{0,39})\/([pf]-[a-z0-9]{4,32})$/.exec(to) ?? [];
  return owner !== undefined && entry !== undefined ? { owner, entry } : null;
}

export const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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
export function withOthers(pages: Pages, from: NotesFromOthers['from']): Pages {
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
