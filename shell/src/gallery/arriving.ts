// Arriving: which ready-made tiles the First steps card suggests from a person's two answers
// (SuggestTiles.tsx). Only starters are suggested. The notebook stands first for everybody
// (FIRST). The others come from a fixed table from the answers to tag words, never to tile names, so that
// an installation without some starters suggests whatever of its starters carry these words
// (gallery/README.md, "Tags that arriving reads"). Pure, without a DOM, so that
// shell/test/arriving.test.ts tests it on its own.

import type { LibraryEntry } from '../server/index.ts';
import type { Language } from '../shared/index.ts';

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

/** The starter that stands first whatever was answered: every board has something to write down, with an AI or without. */
export const FIRST = 'st_notebook';

/** At most this many suggestions are shown; the first TICKED of them are ticked. */
export const SHOWN = 4;
export const TICKED = 3;

/**
 * Whether the entry may be suggested: a starter and nothing else (no idea of a gallery, no offer of
 * a person here), which the press alone takes; no project, no instructions for the assistant, no
 * secret; a script only once the workspace is ready; and not on the board already.
 */
export function suggestable(entry: LibraryEntry, workspaceReady: boolean): boolean {
  if (!entry.starter) return false;
  if (entry.project || entry.playbook || entry.wantsSecrets.length > 0) return false;
  if (entry.hasScript && !workspaceReady) return false;
  return !entry.onBoard || entry.onBoard.length === 0;
}

/**
 * The suggestions for `answers`, best first, at most SHOWN. Score: 2 for each chosen topic whose tags
 * meet the entry's, and 1 more when a tag question 1 wants matches; only entries with a topic hit.
 * Order: score, then the most taken, then the title in `lang`; before them all FIRST.
 */
export function suggest(entries: readonly LibraryEntry[], answers: Answers, { workspaceReady, lang }: { workspaceReady: boolean; lang: Language }): LibraryEntry[] {
  const topics = answers.topics.length > 0 ? answers.topics : TOPICS;
  const who = answers.who ? ANSWERS.who[answers.who] : { wanted: [], unwanted: [] };
  const scored: { entry: LibraryEntry; score: number }[] = [];
  const first = entries.filter((entry) => entry.id === FIRST && suggestable(entry, workspaceReady));
  for (const entry of entries) {
    if (first.includes(entry) || !suggestable(entry, workspaceReady)) continue;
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
      b.entry.taken - a.entry.taken ||
      collator.compare(a.entry.title, b.entry.title),
  );
  return [...first, ...scored.map((s) => s.entry)].slice(0, SHOWN);
}
