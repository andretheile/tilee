// What an assistant's notes look like once they are read (note-pages.ts): the limits of a set, a page
// with its facts and links, what the runner answers their owner, and what they may ask to change. Apart
// from the reading itself, so that a page in the browser can know these too: it imports nothing.

/** What a set of notes may hold and still be shown and written; more is left out, and said. */
export const NOTE_LIMITS = {
  /** Files in one set, bytes of one, bytes of all, folders deep below the set's own. */
  files: 500,
  fileBytes: 64 * 1024,
  bytes: 2 * 1024 * 1024,
  depth: 2,
  /** Characters of a title, of the words above the facts, of a fact, of the words why. */
  title: 80,
  about: 300,
  fact: 1000,
  why: 80,
  /** Links of one fact. */
  links: 12,
  /** Suggestions kept for one set, the characters of the words why, and how many the person is shown at once. */
  marks: 300,
  says: 200,
  checks: 200,
} as const;

/** Characters of a file's path in its set: three names of 255 bytes, with the two between them. */
export const NOTE_PATH_MAX = 767;

export const PAGE_KINDS = ['person', 'place', 'plan', 'habit', 'topic'] as const;
export type PageKind = (typeof PAGE_KINDS)[number];

export interface NoteLink {
  /** A page's file name without `.md`, a page's or fact's id, `@handle/<id>`, or `tile:<name>`. */
  to: string;
  why: string;
  /** The fact depends on it. */
  needs: boolean;
}

export interface NoteFact {
  /** Null when the line has no mark, or one that a line further up has too. */
  id: string | null;
  date: string | null;
  /** Its words, without date, links and mark; a link inside them stands as its words. */
  text: string;
  links: NoteLink[];
  source: string | null;
  /** The first characters of the run that wrote it. */
  run: string | null;
  /** The mark says that somebody else wrote it. */
  other: boolean;
  /** The person said that these words, which somebody else wrote, are right. Left out: they did not. */
  confirmed?: true;
  /** Its lines in the file, exactly, without the last line break. */
  raw: string;
}

export type NotePart = { fact: NoteFact } | { text: string };

export interface NotePage {
  /** It has the head or a mark of a page; a file without either is an older note. */
  isPage: boolean;
  id: string | null;
  title: string | null;
  kind: PageKind;
  /** Lines of the head that are none of the three. */
  more: string[];
  /** Everything below the head, in its order: facts, and the text between them. */
  parts: NotePart[];
}

/** Which fact a change is about: its line as it was read, by its hash, and its id where it had one. */
export interface FactRef {
  id: string | null;
  sha: string;
}

// --- what the runner answers about them ----------------------------------------------------------
// Lists of entries, never files: whoever answers can leave one out, and then nothing says that it did.

/** A link as its owner sees it: the page it leads to, by its file, or null when there is none to reach. */
export interface NoteLinkShown extends NoteLink {
  page: string | null;
  title: string | null;
}

/** A page, or an older note, in the outline of a set. */
export interface NoteEntry {
  /** Its file in the set's folder: what a question or a change names it by. */
  path: string;
  page: boolean;
  id: string | null;
  title: string;
  kind: PageKind;
  about: string;
  facts: number;
  /** How many of them somebody else wrote. */
  others: number;
  /** The day of its newest fact. */
  newest: string | null;
  links: { fact: string | null; to: string; page: string | null; why: string; needs: boolean }[];
  /** The tiles its facts come from, with how many of them. Answered only when it was asked for (`tiles` in the question): a hub from before does not know it. */
  tiles?: { tile: string; facts: number }[];
}

/** Why a file of the notes is not shown: a link, a folder too deep, no `.md` or `.txt`, too large, past the limits, no text, not to be opened. */
export const NOTE_LEFT = ['link', 'folder', 'kind', 'size', 'many', 'text', 'closed'] as const;
export interface NoteLeft {
  path: string;
  why: (typeof NOTE_LEFT)[number];
}

/**
 * What only the person can decide about their notes: two that disagree, one that seems to be over, two
 * pages that seem to be the same thing (all three marked by an assistant, `bin/board notes clash`, `over`
 * and `same`), and one that somebody else wrote and the person has not confirmed.
 */
export const CHECK_REASONS = ['clash', 'over', 'same', 'other'] as const;
export type CheckReason = (typeof CHECK_REASONS)[number];

/** A fact, or a page as a whole, that a question is about. */
export interface CheckedNote {
  path: string;
  title: string;
  kind: PageKind;
  /** The hash of the fact's line, or of the page's file: a change names it. */
  sha: string;
  fact: { id: string | null; text: string; date: string | null; source: string | null } | null;
}

export interface NoteCheck {
  why: CheckReason;
  /** The assistant's mark; null for what somebody else wrote. */
  id: string | null;
  notes: CheckedNote[];
  /** Why, in the assistant's words. */
  says: string;
}

/** Answered only when it was asked for (`check` in the question): a hub from before does not know it. */
export interface NoteChecks {
  items: NoteCheck[];
  /** How many more there are. */
  more: number;
  /** The person does not want to be offered that an assistant tidies up (the board's set says it for all). */
  noOffer: boolean;
}

/** One set of notes: every entry, and what cannot be shown; for the board's set the other sets there are, with how many files each has. */
export interface NotesOutline {
  entries: NoteEntry[];
  left: NoteLeft[];
  /** How many more cannot be shown. */
  more: number;
  sets: { key: string; files: number }[] | null;
  /** Left out by a workspace from before there were suggestions. */
  check?: NoteChecks;
}

export interface NoteFactShown extends Omit<NoteFact, 'raw' | 'links'> {
  /** The hash of its line: a change names it. */
  sha: string;
  links: NoteLinkShown[];
}

/** One page or older note, whole. */
export interface NotePageShown extends Omit<NoteEntry, 'links' | 'facts'> {
  /** The hash of the file, and the file. */
  sha: string;
  text: string;
  parts: ({ fact: NoteFactShown } | { text: string })[];
  /** The links that lead here: the first 500, should there ever be more. */
  from: { page: string; title: string; why: string; needs: boolean }[];
}

/**
 * What the person does with their notes: another text for a fact, a fact deleted, another text for a
 * file (`sha` null: one that is not there, to put back what was deleted), a file deleted (`sha` null:
 * one that cannot be shown), or everything of the set deleted. And what they answer to a question about
 * them: what somebody else wrote is right (`confirm`), a suggestion is not followed (`keep`, or is open
 * again), and nobody is to offer that an assistant tidies up (`no-offer`). And of a fact from a tile that
 * says something else by now: the fact is right all the same (`still`), with what the tile holds now as
 * its stamp, or null when the thing is no longer in the tile (note-tiles.ts).
 */
export type NoteChange =
  | { do: 'change'; path: string; fact: FactRef; text: string }
  | { do: 'drop'; path: string; fact: FactRef }
  | { do: 'text'; path: string; sha: string | null; text: string }
  | { do: 'delete'; path: string; sha: string | null }
  | { do: 'clear' }
  | { do: 'confirm'; path: string; fact: FactRef }
  | { do: 'keep'; id: string; kept: boolean }
  | { do: 'no-offer' }
  | { do: 'still'; path: string; fact: FactRef; stamp: string | null };

/** Why a question or a change got nothing: an assistant is working, it is another one now, not there, not valid, past a limit, some of it not to be deleted, not to be read. */
export const NOTE_REFUSALS = ['working', 'changed', 'gone', 'invalid', 'limit', 'kept', 'unavailable'] as const;
export type NoteRefusal = (typeof NOTE_REFUSALS)[number];
