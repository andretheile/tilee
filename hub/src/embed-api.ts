// The two searches, by meaning when the embedding service
// answers in time and by words otherwise:
//
// - `POST /api/widgets/search`, the builder's: the asker's own widgets and the library's entries and
//   starters together, at most 3, the best first, an own widget before an entry of the same score;
//   an entry is left out when a widget the asker took from it is among the matches.
// - `GET /api/library?q=`, the gallery's search field: entries and starters only, at most 24
//   (library-api.ts answers it with `libraryMatches` below).
//
// Only a session and the run token of a builder run may ask (auth.ts, runTokenMay); a workspace
// token is refused. A search reads the asker's own published widgets and vectors, the entries and
// starters everyone may see, and the fixed reference set (embed-reference.ts), and nothing else, so
// nothing about another account's widgets that were not offered can change its answer, its scores
// or how long it takes. The two paths count together toward the limit of 30 searches a minute of an
// account. The request is kept nowhere and logged nowhere.

import type { Hono } from 'hono';
import { z } from 'zod';
import type { Env } from './auth.ts';
import type { HubContext, ServerParts } from './context.ts';
import { MAX_MATCHES, ruleFor, type EmbedIndex } from './embed.ts';
import { apiError, readBody, bodyMax } from './http.ts';
import { RateLimiter } from './limiter.ts';
import type { Language } from '../../gallery/render.mjs';
import { manifestTitle, type LibraryEntry, type SearchMatch, type SearchResponse } from './shared/types.ts';
import type { WidgetSnapshot } from './workspace.ts';

/** Searches per account and minute, both paths together. */
export const SEARCHES_PER_MINUTE = 30;
export const SEARCH_MAX_LENGTH = 500;

/** The limiter of both searches: one per hub. */
export function searchLimiter(): RateLimiter {
  return new RateLimiter(SEARCHES_PER_MINUTE, 60_000, Date.now, 100_000);
}

const searchSchema = z.object(
  {
    q: z
      .string({ error: 'q is required: what the user asked for, in a few words' })
      .min(1, { error: 'q must not be empty' })
      .max(SEARCH_MAX_LENGTH, { error: `q may have at most ${SEARCH_MAX_LENGTH} characters` })
      .refine((q) => q.trim().length > 0, { error: 'q must not be empty' }),
  },
  { error: 'expected { "q": "<what the user asked for>" }' },
);

/** One entry or starter a search may find: how it is shown, and its words in every language it has. */
export interface Findable {
  view: LibraryEntry;
  /** title, description and tags, per language: a starter has two. */
  words: { head: string; all: string }[];
}

/**
 * What a search finds of the library for an asker (library-api.ts makes it): every visible entry and
 * starter, or those of some ids (the matches by meaning); and a view with its preview's address for
 * the asker's session, which only what is answered gets. A run token gets none.
 */
export interface LibraryFinder {
  all(asker: string, lang: Language): Findable[];
  some(asker: string, lang: Language, ids: readonly string[]): Findable[];
  preview(view: LibraryEntry, asker: string, lang: Language, session: string | undefined): LibraryEntry;
}

/** How a matched entry is shown: with its preview's address for a session. */
type Show = (view: LibraryEntry) => LibraryEntry;

export function registerEmbedRoutes(app: Hono<Env>, ctx: HubContext, finder: LibraryFinder): void {
  const server = ctx.server;
  if (!server) return;

  app.post('/api/widgets/search', bodyMax(8 * 1024, 'the body may have at most 8 KB'), async (c) => {
    // A workspace token passes the sign-in check for its own paths only; this one is the asker's.
    if (c.get('auth') === 'token') return apiError(c, 403, 'token_not_allowed', 'a workspace token may not search: only a person, and the builder in a run, may');
    const user = c.get('user');
    const body = await readBody(c, searchSchema);
    if (body instanceof Response) return body;
    if (!server.searchLimiter.take(user)) {
      return apiError(c, 429, 'rate_limited', `at most ${SEARCHES_PER_MINUTE} searches a minute; wait a little`);
    }
    const loaded = await server.snapshots.get(user, 'published');
    const widgets = loaded?.snapshot.widgets ?? {};
    const lang = server.accounts.language(user) ?? 'en';
    const session = c.get('auth') === 'session' ? c.get('session') : undefined;
    const show: Show = (view) => finder.preview(view, user, lang, session);
    const answer = (await byMeaning(server.embed, user, body.q, widgets, (ids) => finder.some(user, lang, ids), show)) ?? byWords(body.q, widgets, finder.all(user, lang), show);
    // An own tile by its title in the language of the one searching.
    const matches = answer.matches.map((m) => (m.kind === 'own' && widgets[m.widget] ? { ...m, title: manifestTitle(widgets[m.widget]!.manifest, lang) } : m));
    return c.json({ ...answer, matches } satisfies SearchResponse);
  });
}

/** A scored candidate of either kind, before the matches are chosen. */
type Candidate = { kind: 'own'; name: string; widget: WidgetSnapshot; score: number } | { kind: 'entry'; found: Findable; score: number };

const tieOrder = (a: Candidate, b: Candidate): number => {
  // An own widget before an entry of the same score; then by name or id, for a stable answer.
  if (a.kind !== b.kind) return a.kind === 'own' ? -1 : 1;
  const ka = a.kind === 'own' ? a.name : a.found.view.id;
  const kb = b.kind === 'own' ? b.name : b.found.view.id;
  return ka < kb ? -1 : ka > kb ? 1 : 0;
};

/**
 * The best matches of both kinds, at most MAX_MATCHES: an entry is left out when an own widget that
 * was taken from it (its widget.json's `from`) is among the matches.
 */
function choose(candidates: Candidate[], round: (score: number) => number | null, show: Show): SearchMatch[] {
  candidates.sort((a, b) => b.score - a.score || tieOrder(a, b));
  const takenFrom = new Set(candidates.flatMap((c) => (c.kind === 'own' && c.widget.manifest.from ? [c.widget.manifest.from.entry] : [])));
  const out: SearchMatch[] = [];
  for (const c of candidates) {
    if (out.length >= MAX_MATCHES) break;
    if (c.kind === 'own') out.push(ownMatch(c.name, c.widget, round(c.score)));
    else if (!takenFrom.has(c.found.view.id)) out.push({ kind: 'entry', entry: { ...show(c.found.view), score: round(c.score) }, score: round(c.score) });
  }
  return out;
}

const rounded = (score: number): number => Math.round(score * 1000) / 1000;

/**
 * The scores by meaning of a request against the asker's own widgets and against the library, or
 * null when a search by meaning cannot be made: no service, the service not ready or not answering
 * within 2.5 seconds, a widget of the asker's or an entry or starter without a vector of the current
 * model yet (a search by meaning would miss it, and words do not).
 */
async function meaning(
  index: EmbedIndex | null,
  user: string,
  q: string,
  widgets: Record<string, WidgetSnapshot>,
  withOwn: boolean,
): Promise<{ own: Map<string, number>; library: Map<string, number>; pass: (score: number) => boolean } | null> {
  if (!index || !index.model) return null;
  if (!index.libraryReady()) return null;
  const query = await index.embedQuery(q);
  if (!query) return null;
  const rule = ruleFor(query.model);
  // Compared in a worker: the library's entries come back only when they match.
  const compared = await index.compare(user, query.vector, withOwn, rule);
  if (!compared) return null;
  const { own, library, rest } = compared;
  if (withOwn && Object.keys(widgets).some((name) => !own.has(name) && !index.refusedNow(user, name))) return null;
  const { floor, margin } = rule;
  return { own, library, pass: (score) => score >= floor && score - rest >= margin };
}

/**
 * The best `needed` of the library's matches that everyone may see, best first: the matches by
 * score (and id, as both searches order them), looked up in pieces until there are enough. Every
 * entry could match a request; only the few that can be answered are read and shown (what grows
 * with the library stays off the main loop).
 */
function visibleBest(scores: ReadonlyMap<string, number>, needed: number, some: (ids: readonly string[]) => Findable[]): Findable[] {
  const ranked = [...scores].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([id]) => id);
  const out: Findable[] = [];
  for (let at = 0; at < ranked.length && out.length < needed; ) {
    const piece = ranked.slice(at, at + Math.max(needed * 2, 16));
    at += piece.length;
    const byId = new Map(some(piece).map((f) => [f.view.id, f]));
    for (const id of piece) {
      const f = byId.get(id);
      if (f && out.length < needed) out.push(f);
    }
  }
  return out;
}

/**
 * The builder's search by meaning, or null (see `meaning`). Of the library only the best matches are
 * looked up (`some`): as many as can be answered, and one more for each entry an own match was taken
 * from, which is left out; only those that are visible count.
 */
async function byMeaning(
  index: EmbedIndex | null,
  user: string,
  q: string,
  widgets: Record<string, WidgetSnapshot>,
  some: (ids: readonly string[]) => Findable[],
  show: Show,
): Promise<SearchResponse | null> {
  const scores = await meaning(index, user, q, widgets, true);
  if (!scores) return null;
  const candidates: Candidate[] = [];
  for (const [name, score] of scores.own) if (Object.hasOwn(widgets, name) && scores.pass(score)) candidates.push({ kind: 'own', name, widget: widgets[name]!, score });
  const takenFrom = new Set(candidates.flatMap((c) => (c.kind === 'own' && c.widget.manifest.from ? [c.widget.manifest.from.entry] : [])));
  for (const f of visibleBest(scores.library, MAX_MATCHES + takenFrom.size, some)) {
    const score = scores.library.get(f.view.id);
    if (score !== undefined && scores.pass(score)) candidates.push({ kind: 'entry', found: f, score });
  }
  return { by: 'meaning', matches: choose(candidates, rounded, show) };
}

/**
 * Words that say nothing about a widget, so that "build me a weather widget" looks for "weather"
 * (a search by words asks for every word of the request; these are not counted as words).
 */
const FILLER = new Set(
  (
    'a an and the for of to in on my me i you please can could would build make create want need show widget tile board some something new ' +
    'ein eine einen einem einer der die das den dem des und für fur mit mein meine meinen mir mich ich du bitte bau baue bauen mach mache machen ' +
    'zeig zeige brauche möchte will hätte gern etwas was neues neu kannst'
  ).split(' '),
);

/** The counted words of a request. */
export function wordsOf(q: string): string[] {
  return [...new Set((q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 1 && !FILLER.has(w)))];
}

/**
 * How well an entry's words hold every counted word of the request: null when one is missing, else
 * how many are in its title (which count before words in the description or a tag only).
 */
function entryWords(words: readonly string[], f: Findable): number | null {
  let best: number | null = null;
  for (const text of f.words) {
    if (!words.every((w) => text.all.includes(w))) continue;
    const head = words.filter((w) => text.head.includes(w)).length;
    if (best === null || head > best) best = head;
  }
  return best;
}

/**
 * The builder's search by words: own widgets whose name, title or description holds every word of
 * the request, and entries whose title, description or a tag holds every word.
 */
function byWords(q: string, widgets: Record<string, WidgetSnapshot>, found: readonly Findable[] = [], show: Show = (view) => view): SearchResponse {
  const words = wordsOf(q);
  if (words.length === 0) return { by: 'words', matches: [] };
  const candidates: Candidate[] = [];
  for (const [name, widget] of Object.entries(widgets)) {
    // Found by its title in either language, as a starter is.
    const head = `${name} ${widget.manifest.title} ${widget.manifest.en?.title ?? ''} ${widget.manifest.de?.title ?? ''}`.toLowerCase();
    const all = `${head} ${widget.manifest.description ?? ''}`.toLowerCase();
    if (!words.every((w) => all.includes(w))) continue;
    // Words in the name or the title count before words only in the description.
    candidates.push({ kind: 'own', name, widget, score: words.filter((w) => head.includes(w)).length });
  }
  for (const f of found) {
    const head = entryWords(words, f);
    if (head !== null) candidates.push({ kind: 'entry', found: f, score: head });
  }
  return { by: 'words', matches: choose(candidates, () => null, show) };
}

/**
 * The gallery's search (`GET /api/library?q=`): entries and starters only, the matching
 * ones best first, at most `limit`, by meaning when it can be made, by words otherwise.
 */
export async function libraryMatches(
  server: ServerParts,
  user: string,
  q: string,
  finder: LibraryFinder,
  lang: Language,
  limit: number,
  show: Show,
): Promise<{ by: 'meaning' | 'words'; entries: LibraryEntry[] }> {
  const scores = await meaning(server.embed, user, q, {}, false);
  if (scores) {
    const scored = visibleBest(scores.library, limit, (ids) => finder.some(user, lang, ids))
      .map((f) => ({ f, score: scores.library.get(f.view.id) }))
      .filter((x): x is { f: Findable; score: number } => x.score !== undefined && scores.pass(x.score))
      .sort((a, b) => b.score - a.score || (a.f.view.id < b.f.view.id ? -1 : 1))
      .slice(0, limit);
    return { by: 'meaning', entries: scored.map(({ f, score }) => ({ ...show(f.view), score: rounded(score) })) };
  }
  const words = wordsOf(q);
  if (words.length === 0) return { by: 'words', entries: [] };
  const matched = finder
    .all(user, lang)
    .map((f) => ({ f, head: entryWords(words, f) }))
    .filter((x): x is { f: Findable; head: number } => x.head !== null)
    .sort((a, b) => b.head - a.head || (a.f.view.id < b.f.view.id ? -1 : 1))
    .slice(0, limit);
  return { by: 'words', entries: matched.map(({ f }) => ({ ...show(f.view), score: null })) };
}

function ownMatch(name: string, widget: WidgetSnapshot, score: number | null): SearchMatch {
  return { kind: 'own', widget: name, title: widget.manifest.title, description: widget.manifest.description ?? '', score };
}

