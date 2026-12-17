// Arriving: which ready-made tiles the First steps card suggests from a person's two answers
// (components/SuggestTiles.tsx). A fixed table from the answers to tag words, never to tile names, so
// that an installation without some starters, or with a gallery of its own, suggests whatever of its
// entries carry these words (gallery/README.md, "Tags that arriving reads"). Pure, without a DOM, so
// that hub/test/arriving.test.ts tests it on its own: what it imports (gallery.ts, and through it the
// catalog of i18n/index.ts) touches no browser when loaded.

import type { Language, LibraryEntry } from '@tilee/hub/shared';
import { needsTakeStep } from './gallery.ts';

/** Who uses the board (question 1); null: not answered. */
export type Who = 'me' | 'family' | 'flatshare';

/** What it should help with (question 2). */
export type Topic = 'everyday' | 'money' | 'dates' | 'habits';

export const WHO: readonly Who[] = ['me', 'family', 'flatshare'];
export const TOPICS: readonly Topic[] = ['everyday', 'money', 'dates', 'habits'];

export interface Answers {
  who: Who | null;
  /** Any number; none counts as all four. */
  topics: readonly Topic[];
}

/**
 * The table. For question 1, the tags an entry should have (`wanted`) and those that leave it out
 * (`unwanted`); for each topic of question 2, the tags that meet it.
 */
export const ANSWERS: {
  who: Record<Who, { wanted: readonly string[]; unwanted: readonly string[] }>;
  topics: Record<Topic, readonly string[]>;
} = {
  who: {
    me: { wanted: [], unwanted: ['flatshare', 'people'] },
    family: { wanted: ['family'], unwanted: [] },
    flatshare: { wanted: ['flatshare'], unwanted: [] },
  },
  topics: {
    everyday: ['tasks', 'shopping', 'groceries', 'household', 'chores', 'weather'],
    money: ['money', 'budget', 'expenses', 'energy'],
    dates: ['deadlines', 'birthdays', 'countdown', 'calendar', 'dates', 'trip'],
    habits: ['habits', 'learning', 'language', 'routine', 'reading'],
  },
};

/** At most this many suggestions are shown; the first TICKED of them are ticked. */
export const SHOWN = 4;
export const TICKED = 3;

/**
 * Whether the press alone takes the entry, with no question after it: a starter or an idea of a
 * followed gallery (never a person's own offer here) that the gallery's own take adds without its
 * step (needsTakeStep, the gallery's rule: another person's idea first says who wrote its page, so in
 * practice only starters); no project, no instructions for the assistant, no secret; a script only in
 * a starter, and only once the workspace is ready; and not on the board already.
 */
export function suggestable(entry: LibraryEntry, workspaceReady: boolean): boolean {
  if (!entry.starter && !entry.gallery) return false;
  if (needsTakeStep(entry)) return false;
  if (entry.project || entry.playbook || entry.wantsSecrets.length > 0) return false;
  if (entry.hasScript && !(entry.starter && workspaceReady)) return false;
  return !entry.onBoard || entry.onBoard.length === 0;
}

/**
 * The suggestions for `answers`, best first, at most SHOWN. Score: 2 for each chosen topic whose tags
 * meet the entry's, and 1 more when a tag question 1 wants matches; only entries with a topic hit.
 * Order: score, then starters before ideas, then the most taken, then the title in `lang`.
 */
export function suggest(entries: readonly LibraryEntry[], answers: Answers, { workspaceReady, lang }: { workspaceReady: boolean; lang: Language }): LibraryEntry[] {
  const topics = answers.topics.length > 0 ? answers.topics : TOPICS;
  const who = answers.who ? ANSWERS.who[answers.who] : { wanted: [], unwanted: [] };
  const scored: { entry: LibraryEntry; score: number }[] = [];
  for (const entry of entries) {
    if (!suggestable(entry, workspaceReady)) continue;
    const tags = new Set(entry.tags.map((tag) => tag.toLowerCase()));
    if (who.unwanted.some((tag) => tags.has(tag))) continue;
    const hits = topics.filter((topic) => ANSWERS.topics[topic].some((tag) => tags.has(tag))).length;
    if (hits === 0) continue;
    scored.push({ entry, score: 2 * hits + (who.wanted.some((tag) => tags.has(tag)) ? 1 : 0) });
  }
  const collator = new Intl.Collator(lang);
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      Number(b.entry.starter) - Number(a.entry.starter) ||
      b.entry.taken - a.entry.taken ||
      collator.compare(a.entry.title, b.entry.title),
  );
  return scored.slice(0, SHOWN).map((s) => s.entry);
}
