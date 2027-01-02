// What the tile says at rest. It stands on a board that others may see over a shoulder: so nothing about somebody's health
// is said there, nor anything that somebody else wrote. Opened, the tile says all of it.

import { aboutHealth } from '../words/health-words.ts';
import type { NoteFactShown, NotePageShown } from '../server/index.ts';
import { byWeight, compare, type KnownPage, type Pages } from './pages.ts';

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
