// A part's page in its sections, and the search over all of them.

import { fold, searchWords } from '../rules/fold.ts';
import { HELP_PARTS, type HelpPartId } from '../i18n/help/parts.ts';
import type { HelpText } from '../i18n/help/writing.ts';

/** A piece of a part's page under a heading of its own; what stands before the first heading has none. */
export interface HelpSection {
  /** Its address on the page (`/help/tiles#files`). */
  id: string | null;
  title: string | null;
  body: string;
}

const HEADING = /^# (.+) \{#([a-z-]+)\}$/;

/** A part's page in its sections. */
export function sections(body: string): HelpSection[] {
  const found: HelpSection[] = [{ id: null, title: null, body: '' }];
  for (const block of body.split('\n\n')) {
    const heading = HEADING.exec(block);
    const last = found.at(-1)!;
    if (heading) found.push({ id: heading[2]!, title: heading[1]!, body: '' });
    else last.body = last.body ? `${last.body}\n\n${block}` : block;
  }
  return found.filter((section) => section.body !== '');
}

/** A section as the search reads it: its words without Markdown's marks, and each text folded for comparing. */
export interface HelpPlace {
  part: HelpPartId;
  id: string | null;
  topic: string;
  title: string | null;
  text: string;
  /** The first section of its page, which a search for the part's name finds. */
  first: boolean;
  folded: { topic: string; title: string; text: string };
}

/** Every section of every part's page, in the page's order. */
export function helpPlaces(text: HelpText): HelpPlace[] {
  return HELP_PARTS.flatMap((part) => {
    const topic = text.parts[part].title;
    return sections(text.parts[part].body).map(({ id, title, body }, index) => {
      const words = body
        .replace(/^- /gm, '')
        .replace(/\*\*|`/g, '')
        .replace(/\\([\\`*_[\]<>#|~])/g, '$1')
        .replace(/\s+/g, ' ');
      return { part, id, topic, title, text: words, first: index === 0, folded: { topic: fold(topic), title: fold(title ?? ''), text: fold(words) } };
    });
  });
}

/** What a search found: a section, and the piece of its text around the first word found there (`match` empty when only its name has it). */
export interface HelpFound {
  place: HelpPlace;
  before: string;
  match: string;
  after: string;
}

/** The most a search shows. */
const MOST_FOUND = 8;

/**
 * The sections a search finds, the best first: those with every word, one in a part's name or a
 * heading before one in the text; where none has them all ("how do I change the font"), those with
 * the most of its longer words, as in the settings.
 */
export function searchHelp(places: readonly HelpPlace[], query: string): HelpFound[] {
  const words = searchWords(query);
  if (words.length === 0) return [];
  const worth = ({ first, folded }: HelpPlace, word: string) =>
    (first && folded.topic.includes(word) ? 8 : 0) + (folded.title.includes(word) ? 4 : 0) + (folded.text.includes(word) ? 1 : 0);
  // The part's name counts for a word of several ("delete account"), but never makes every section of its page a hit.
  const has = (place: HelpPlace, word: string) => worth(place, word) > 0 || place.folded.topic.includes(word);
  const own = places.filter((place) => words.some((word) => worth(place, word) > 0));
  let hits = own.filter((place) => words.every((word) => has(place, word)));
  if (hits.length === 0) {
    const longer = words.filter((word) => word.length > 3);
    const counts = own.map((place) => longer.filter((word) => has(place, word)).length);
    const most = Math.max(0, ...counts);
    hits = most === 0 ? [] : own.filter((_, index) => counts[index] === most);
  }
  const score = (place: HelpPlace) => words.reduce((sum, word) => sum + worth(place, word), 0);
  return hits
    .map((place) => ({ place, score: score(place) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, MOST_FOUND)
    .map(({ place }) => ({ place, ...excerpt(place.text, words) }));
}

/** The piece of `text` around the first of `words` in it, cut between words. */
function excerpt(text: string, words: readonly string[]): { before: string; match: string; after: string } {
  // Where each folded letter stands in the text: folding drops marks and hyphens and doubles "ß".
  let folded = '';
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const letters = fold(text[i]!);
    folded += letters;
    for (let n = 0; n < letters.length; n++) at.push(i);
  }
  const [hit] = words
    .map((word) => ({ from: folded.indexOf(word), length: word.length }))
    .filter(({ from }) => from >= 0)
    .sort((a, b) => a.from - b.from);
  const from = hit ? at[hit.from]! : 0;
  const to = hit ? at[hit.from + hit.length - 1]! + 1 : 0;
  const start = from <= 40 ? 0 : Math.min(from, text.indexOf(' ', from - 40) + 1);
  const end = text.length <= to + 80 ? text.length : Math.max(to, text.lastIndexOf(' ', to + 80));
  return { before: `${start > 0 ? '…\u00a0' : ''}${text.slice(start, from)}`, match: text.slice(from, to), after: `${text.slice(to, end)}${end < text.length ? '\u00a0…' : ''}` };
}
