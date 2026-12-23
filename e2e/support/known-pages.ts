// Pages of what an assistant knows, made up for the browser tests: a small family's, a coach's, and as
// many as a test asks for. Their days count back from today, because the tile says what is new this week.
// And what an assistant suggests about them, for the person to decide.

import { factsOf, MARKS_FILE, marksText, noteHash, parsePage, type NoteMark, type NoteRef } from '../../rules/note-pages.ts';

/** The day `ago` days before today, as notes write it. */
export function day(ago: number): string {
  const date = new Date(Date.now() - ago * 86_400_000);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

interface Note {
  text: string;
  /** Days before today. */
  ago: number;
  /** Where it is from: `you`, `calendar`, `mail` … */
  from?: string;
}

export function notedPage(id: string, title: string, kind: string, about: string, notes: readonly Note[]): string {
  const lines = notes.map((note, n) => `- ${day(note.ago)}: ${note.text} <!-- f-${id}${String(n).padStart(2, '0')} ${note.from ?? 'you'} - -->`);
  return `---\nid: p-${id}\ntitle: ${title}\nkind: ${kind}\n---\n${about}\n\n${lines.join('\n')}\n`;
}

/** What the board's assistant noted: ten pages, Emil linked with most of them. */
export const family = (): Record<string, string> => ({
  'memory/board/emil.md': notedPage('emil00', 'Emil', 'person', 'Your son, five years old.', [
    { text: 'Starts school next summer. [[school|starts there next summer]]', ago: 9 },
    { text: 'Goes to the Kindergarten on Lindenweg until three. [[kindergarten|goes there until three]]', ago: 20 },
    { text: 'Has a sister. [[nora|his sister]]', ago: 60 },
  ]),
  'memory/board/swimming.md': notedPage('swim00', 'Swimming', 'habit', 'Emil’s lessons at the pool.', [
    { text: 'Swimming is on Thursdays now. [[emil|his lessons]]', ago: 0 },
    { text: 'Somebody has to be back from Lindau by then. needs [[lindau|the train back]]', ago: 3 },
  ]),
  'memory/board/nora.md': notedPage('nora00', 'Nora', 'person', 'Your daughter, nine years old.', [
    { text: 'Sings in the choir on Mondays. [[choir|sings there]]', ago: 2 },
    { text: 'The parents’ evening is on the 14th. [[school|third year]]', ago: 4, from: 'mail' },
  ]),
  'memory/board/kindergarten.md': notedPage('kind00', 'Kindergarten', 'place', 'On Lindenweg, open until four.', [{ text: 'Closed between the years.', ago: 12 }]),
  'memory/board/lindau.md': notedPage('lind00', 'Lindau', 'place', 'Where the grandparents live.', [
    { text: 'The train at 15:04 is the last one without a change.', ago: 31 },
    { text: 'Ruth and Otto live there. [[ruth|lives there]]', ago: 80 },
  ]),
  'memory/board/ruth.md': notedPage('ruth00', 'Grandma Ruth', 'person', 'Emil’s and Nora’s grandmother.', [
    { text: 'Picks Emil up on Wednesdays. [[emil|picks him up on Wednesdays]]', ago: 15 },
    { text: 'Bakes for the summer party. [[party|bakes for it]]', ago: 18 },
  ]),
  'memory/board/school.md': notedPage('schl00', 'School', 'place', 'The primary school by the park.', [{ text: 'Starts at ten past eight.', ago: 40 }]),
  'memory/board/choir.md': notedPage('chor00', 'Choir', 'habit', 'Mondays at five.', [{ text: 'Meets in the hall of the school. [[school|in its hall]]', ago: 41 }]),
  'memory/board/party.md': notedPage('part00', 'Summer party', 'plan', 'In the garden, on the last Saturday of June.', [
    { text: 'Is outside, so the weather decides. [[emil|he wants to invite his group]]', ago: 25 },
    { text: 'The tables come from the choir. needs [[choir|lends the tables]]', ago: 26 },
  ]),
  'memory/board/recycling.md': notedPage('recy00', 'Recycling', 'topic', 'Paper every second Tuesday.', [{ text: 'The blue bin goes out the evening before.', ago: 50 }]),
});

/** What a coach's assistant noted: three pages of its own. */
export const training = (): Record<string, string> => ({
  'memory/tiles/coach/long-run.md': notedPage('lrun00', 'The long run', 'habit', 'On Sundays, along the river.', [{ text: 'Fifteen kilometres by March.', ago: 1 }]),
  'memory/tiles/coach/half.md': notedPage('half00', 'Half marathon in April', 'plan', 'Your aim for the spring.', [{ text: 'Under two hours. needs [[long-run|fifteen kilometres by March]]', ago: 22 }]),
  'memory/tiles/coach/shoes.md': notedPage('shoe00', 'Running shoes', 'topic', 'Size 43.', [{ text: 'New ones in February. [[long-run|for the long ones]]', ago: 33 }]),
});

const KINDS = ['person', 'place', 'plan', 'habit', 'topic'];

/** `count` pages, the first linked with every third of them, the others with one before them. */
export function many(count: number, title = (n: number) => `Page ${n}`): Record<string, string> {
  return Object.fromEntries(
    Array.from({ length: count }, (_, n) => {
      const links = n === 0 ? [] : [n % 3 === 1 ? 0 : Math.floor(n / 4)];
      const notes = [{ text: ['A made-up note.', ...links.map((to) => `[[page-${to}|goes with it]]`)].join(' '), ago: 10 + (n % 50) }];
      return [`memory/board/page-${n}.md`, notedPage(`n${String(n).padStart(5, '0')}`, title(n), KINDS[n % KINDS.length]!, 'Made up.', notes)];
    }),
  );
}

type Suggested = readonly [why: NoteMark['why'], of: readonly string[], says?: string];
/** These notes with an assistant's suggestions about one set of them: `of` names facts by their ids, and pages by their files. */
export function suggested(notes: Record<string, string>, set: string, all: readonly Suggested[]): Record<string, string> {
  const files = Object.entries(notes).filter(([file]) => file.startsWith(`${set}/`));
  const refOf = (name: string): NoteRef => {
    if (!name.startsWith('f-')) return { page: name, sha: null };
    const fact = files.flatMap(([, text]) => factsOf(parsePage(text))).find(({ id }) => id === name);
    if (!fact) throw new Error(`no fact ${name}`);
    return { fact: name, sha: noteHash(fact.raw) };
  };
  const marks = all.map(([why, of, says = ''], n): NoteMark => ({ id: `c-made${String(n).padStart(4, '0')}`, why, of: of.map(refOf), says, kept: false }));
  return { ...notes, [`${set}/${MARKS_FILE}`]: marksText({ marks, noOffer: false }) };
}
