// An assistant's notes as linked pages: how a page is written in its file, how it is read, and how one
// fact of it is changed. The runner reads and changes pages by these rules when their owner looks at
// them (runner/src/notes.ts), and bin/board has them repeated for the assistant (`bin/board notes`);
// runner/test/board-notes.test.ts holds the two equal.
//
// A page is one Markdown file, in the folder of the notes it belongs to:
//
//   ---
//   id: p-7k2m9xq4
//   title: Emil
//   kind: person
//   ---
//   Your son, five years old.
//
//   - 2026-12-10: Swims on Thursdays at 15:30. [[swimming-course|his course]] <!-- f-3c8q1dzt you Ab3dEf90 -->
//
// - The file's name never changes, the title may. Links name the file's name, or an id.
// - A line that starts with `- ` is a fact. The mark at its end holds the fact's lasting id, where it
//   comes from, the first characters of the run that wrote it, and `other` when somebody else wrote it.
// - `[[page|why]]` links a fact with a page, and `needs [[page|why]]` says that it depends on it. The
//   link belongs to the fact and goes with it. `[[@handle/p-…|why]]` names somebody else's page.
//
// The reader takes whatever it finds: a file without a head, a line without a mark and a link to
// nowhere are shown, never lost. `repaired` puts a page right, at its next change. An id is random,
// never made of a title or a place, and never used twice.

import { createHash, randomBytes } from 'node:crypto';
import { CONTROL_OR_BIDI } from './text.ts';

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
} as const;

export const PAGE_KINDS = ['person', 'place', 'plan', 'habit', 'topic'] as const;
export type PageKind = (typeof PAGE_KINDS)[number];

/** The name of a page the command makes, without `.md`; one that is there already may have another. */
export const PAGE_NAME = /^[a-z0-9][a-z0-9-]{0,59}$/;

/** Where a fact comes from: an address, or null when the line does not say. */
const SOURCE = /^(?:you|corrected|mail|calendar|web|tile:(?:@[a-z0-9][a-z0-9_-]{0,39}\/)?[a-z0-9][a-z0-9-]{0,39}|table:[A-Za-z_][A-Za-z0-9_.]{0,127}|file:[^\s<>]{1,300}|service:[a-z0-9][a-z0-9-]{0,39})$/;

export function isSource(value: string): boolean {
  return SOURCE.test(value);
}

/**
 * Whether what comes from there was written by somebody else, whoever may change the person's own
 * tiles apart: a mail, an entry of a calendar, a web page, a connected service, a tile of another person.
 */
export function fromOthers(source: string | null): boolean {
  return source !== null && /^(?:mail|calendar|web|service:.*|tile:@.*)$/.test(source);
}

export interface NoteLink {
  /** A page's file name without `.md`, a page's or fact's id, or `@handle/<id>`. */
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

const HEAD_LINE = /^([A-Za-z][A-Za-z0-9_-]*):[ \t]*(.*)$/;
const PAGE_ID = /^p-[a-z0-9]{4,32}$/;
const FACT_ID = /^f-[a-z0-9]{4,32}$/;
const RUN = /^[A-Za-z0-9_-]{4,64}$/;
/** A fact's mark, at the end of one of its lines: the last one counts, any before it is text. */
const MARK = /[ \t]*<!--[ \t]*(f-[a-z0-9]{4,32})((?:[ \t]+[^\s<>]+){0,3})[ \t]*-->[ \t]*$/gm;
const DATE = /^(\d{4}-\d{2}-\d{2})(?::[ \t]*|[ \t]+|$)/;
/** One link, with the word that says a dependency before it. */
const LINK = /(?:\b(needs)[ \t]+)?\[\[([^[\]|\n]{1,160})(?:\|([^[\]\n]{0,400}))?\]\]/g;
/** What stands between and after the links at the end of a fact. */
const TRAILING = new RegExp(`(?:[ \\t]*[,;]?[ \\t]*${LINK.source})+[ \\t]*[,;]?[ \\t]*$`);

const IDS = '0123456789abcdefghjkmnpqrstvwxyz';

/** A new id: `p-` for a page, `f-` for a fact, and eight random characters. */
export function newNoteId(of: 'p' | 'f'): string {
  return `${of}-${[...randomBytes(8)].map((byte) => IDS[byte % 32]).join('')}`;
}

/** The hash a change names the line, or the file, by that it was made from. */
export function noteHash(text: string | Uint8Array): string {
  return createHash('sha256').update(text).digest('hex');
}

const HIDDEN = new RegExp(`${CONTROL_OR_BIDI.source}+`, 'g');

/** `text` as one line, at most `max` characters: what a title, a fact and the words of a link are. */
export function noteLine(text: string, max: number): string {
  return [...text.replace(HIDDEN, ' ').replace(/ {2,}/g, ' ').trim()].slice(0, max).join('').trimEnd();
}

function realDate(date: string): boolean {
  const at = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(date);
}

const kindOf = (value: string): PageKind => PAGE_KINDS.find((kind) => kind === value.trim().toLowerCase()) ?? 'topic';
const unquoted = (value: string): string => /^(["'])(.*)\1$/.exec(value.trim())?.[2] ?? value.trim();

function linksOf(text: string): NoteLink[] {
  const links: NoteLink[] = [];
  for (const [, needs, to, why] of text.matchAll(LINK)) {
    const link = { to: to!.trim().replace(/\.md$/, ''), why: noteLine(why ?? '', NOTE_LIMITS.why), needs: needs !== undefined };
    if (link.to && links.length < NOTE_LIMITS.links && !links.some((l) => l.to === link.to && l.needs === link.needs)) links.push(link);
  }
  return links;
}

function factOf(raw: string): NoteFact {
  let text = raw.replace(/^[-*][ \t]+/, '');
  const fact: NoteFact = { id: null, date: null, text: '', links: [], source: null, run: null, other: false, raw };
  const mark = [...text.matchAll(MARK)].at(-1);
  if (mark) {
    text = text.slice(0, mark.index) + text.slice(mark.index + mark[0].length);
    const words = mark[2]!.trim().split(/[ \t]+/).filter(Boolean);
    fact.id = mark[1]!;
    if (words.at(-1) === 'other') fact.other = words.pop() !== undefined;
    const [source, run] = words;
    if (source !== undefined && isSource(source)) fact.source = source;
    if (run !== undefined && RUN.test(run)) fact.run = run;
  }
  const date = DATE.exec(text);
  if (date && realDate(date[1]!)) {
    fact.date = date[1]!;
    text = text.slice(date[0].length);
  }
  fact.links = linksOf(text);
  fact.text = text
    .replace(TRAILING, '')
    .replace(LINK, (_, needs: string | undefined, to: string, why: string | undefined) => `${needs ? 'needs ' : ''}${why?.trim() || to.trim()}`)
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim();
  return fact;
}

/** Reads a file of notes, whatever is in it. */
export function parsePage(file: string): NotePage {
  const lines = file.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').split('\n');
  const page: NotePage = { isPage: false, id: null, title: null, kind: 'topic', more: [], parts: [] };
  let at = 0;
  const end = lines[0]?.trimEnd() === '---' ? lines.findIndex((line, i) => i > 0 && line.trimEnd() === '---') : -1;
  const head = end > 0 ? lines.slice(1, end) : [];
  // Between two rules there may be text as well: a head is lines of `key: value` only.
  if (end > 0 && head.every((line) => line.trim() === '' || HEAD_LINE.test(line))) {
    at = end + 1;
    page.isPage = true;
    for (const line of head) {
      const [, key, value] = HEAD_LINE.exec(line) ?? [];
      if (key === 'id' && page.id === null && PAGE_ID.test(unquoted(value!))) page.id = unquoted(value!);
      else if (key === 'title' && page.title === null) page.title = noteLine(unquoted(value!), NOTE_LIMITS.title) || null;
      else if (key === 'kind') page.kind = kindOf(unquoted(value!));
      else if (key !== undefined && key !== 'id' && key !== 'title') page.more.push(line.trimEnd());
    }
  }
  const seen = new Set<string>();
  let text: string[] = [];
  const flush = () => {
    if (text.some((line) => line.trim() !== '')) page.parts.push({ text: text.join('\n').replace(/^\n+|\n+$/g, '') });
    text = [];
  };
  while (at < lines.length) {
    const line = lines[at]!;
    if (!/^[-*][ \t]+\S/.test(line)) {
      text.push(line);
      at += 1;
      continue;
    }
    flush();
    // What is indented below a fact belongs to it.
    let last = at + 1;
    while (last < lines.length && /^[ \t]+\S/.test(lines[last]!)) last += 1;
    const fact = factOf(lines.slice(at, last).join('\n').trimEnd());
    if (fact.id !== null) {
      page.isPage = true;
      if (seen.has(fact.id)) fact.id = null;
      else seen.add(fact.id);
    }
    page.parts.push({ fact });
    at = last;
  }
  flush();
  return page;
}

export const factsOf = (page: NotePage): NoteFact[] => page.parts.flatMap((part) => ('fact' in part ? [part.fact] : []));

/** The words above the first fact, as one line; empty when there are none. */
export function aboutOf(page: NotePage): string {
  const first = page.parts[0];
  if (!first || !('text' in first)) return '';
  const lines = first.text.split('\n').map((line) => line.trim());
  // A heading is a title, not a sentence.
  const start = lines.findIndex((line) => line !== '' && !/^#{1,6} /.test(line));
  if (start < 0) return '';
  const end = lines.indexOf('', start);
  return noteLine(lines.slice(start, end < 0 ? undefined : end).join(' '), NOTE_LIMITS.about);
}

/** What a page is called: its title, or its first heading, or its file's name. */
export function titleOf(page: NotePage, name: string): string {
  if (page.title) return page.title;
  const first = page.parts[0];
  const heading = first && 'text' in first ? /^#{1,6} +(.+)$/m.exec(first.text)?.[1] : undefined;
  return noteLine(heading ?? '', NOTE_LIMITS.title) || noteLine(name.split('/').at(-1)!.replace(/\.txt$/, '').replace(/[-_]+/g, ' ').replace(/^./u, (c) => c.toUpperCase()), NOTE_LIMITS.title);
}

/** A fact as the line that is written for it. */
export function factLine(fact: Omit<NoteFact, 'raw'> & { id: string }): string {
  const links = fact.links.map(({ to, why, needs }) => `${needs ? 'needs ' : ''}[[${to}${why ? `|${why}` : ''}]]`);
  const mark = [fact.id, fact.source ?? (fact.run || fact.other ? '-' : null), fact.run ?? (fact.other && fact.source ? '-' : null), fact.other ? 'other' : null].filter(Boolean);
  return ['-', fact.date ? `${fact.date}:` : null, noteLine(fact.text, NOTE_LIMITS.fact), ...links, `<!-- ${mark.join(' ')} -->`].filter(Boolean).join(' ');
}

/** The page as its file, each fact's line and each text as they are in it. */
export function pageText(page: NotePage): string {
  const head = page.isPage ? ['---', ...(page.id ? [`id: ${page.id}`] : []), ...(page.title ? [`title: ${page.title}`] : []), `kind: ${page.kind}`, ...page.more, '---'] : [];
  const body: string[] = [];
  page.parts.forEach((part, i) => {
    const before = page.parts[i - 1];
    // Facts stand line under line; an empty line sets text apart.
    if (before && !('fact' in part && 'fact' in before)) body.push('');
    body.push('fact' in part ? part.fact.raw : part.text);
  });
  return `${[...head, ...body].join('\n')}\n`;
}

/** The page with everything a page has: id, title and a mark at every fact. Lines that have theirs stay as they are. */
export function repaired(page: NotePage, name: string): NotePage {
  return {
    ...page,
    isPage: true,
    id: page.id ?? newNoteId('p'),
    title: titleOf(page, name),
    parts: page.parts.map((part) => {
      if (!('fact' in part) || part.fact.id !== null) return part;
      const fact = { ...part.fact, id: newNoteId('f') };
      return { fact: { ...fact, raw: factLine(fact) } };
    }),
  };
}

/** The page with a new fact at its end. */
export function withFact(page: NotePage, fact: Omit<NoteFact, 'raw' | 'id'>): { page: NotePage; id: string } {
  const added = { ...fact, id: newNoteId('f') };
  let last = page.parts.length;
  while (last > 0 && !('fact' in page.parts[last - 1]!)) last -= 1;
  // Below the last fact; on a page without one, below its text.
  if (last === 0) last = page.parts.length;
  const parts: NotePart[] = [...page.parts.slice(0, last), { fact: { ...added, raw: factLine(added) } }, ...page.parts.slice(last)];
  return { page: { ...page, parts }, id: added.id };
}

/** Which fact a change is about: its line as it was read, by its hash, and its id where it had one. */
export interface FactRef {
  id: string | null;
  sha: string;
}

/** Where the fact stands on the page; `changed` when its line is another one now, `gone` when it is not there. */
export function findFact(page: NotePage, ref: FactRef): { at: number } | 'changed' | 'gone' {
  const at = page.parts.findIndex((part) => 'fact' in part && part.fact.id === ref.id && noteHash(part.fact.raw) === ref.sha);
  if (at >= 0) return { at };
  return ref.id !== null && page.parts.some((part) => 'fact' in part && part.fact.id === ref.id) ? 'changed' : 'gone';
}

/** The page with the fact at `at` changed; its links stay, and an older note keeps its form. */
export function withChange(page: NotePage, at: number, change: Partial<Pick<NoteFact, 'text' | 'date' | 'source' | 'run' | 'other' | 'links'>>): NotePage {
  const part = page.parts[at];
  if (!part || !('fact' in part)) return page;
  const fact = { ...part.fact, ...change };
  const raw = page.isPage
    ? factLine({ ...fact, id: fact.id ?? newNoteId('f') })
    : factLine({ ...fact, id: 'f-none' }).replace(/ <!-- [^<>]* -->$/, '');
  return { ...page, parts: page.parts.map((other, i) => (i === at ? { fact: { ...fact, raw } } : other)) };
}

/** The page without the fact at `at`. */
export function withoutFact(page: NotePage, at: number): NotePage {
  return { ...page, parts: page.parts.filter((_, i) => i !== at) };
}

/** Whether a link leads to somebody else's notes. */
export const isFar = (to: string): boolean => to.startsWith('@');

/** The page a link of this set leads to: by its file's name, by its id, or by the id of one of its facts. */
export function linkedPage<T extends { name: string; id: string | null; facts: readonly { id: string | null }[] }>(pages: readonly T[], to: string): T | null {
  if (isFar(to)) return null;
  if (PAGE_ID.test(to)) return pages.find((page) => page.id === to) ?? null;
  if (FACT_ID.test(to)) return pages.find((page) => page.facts.some((fact) => fact.id === to)) ?? null;
  return pages.find((page) => page.name === to) ?? null;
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
}

/** Why a file of the notes is not shown: a link, a folder too deep, no `.md` or `.txt`, too large, past the limits, no text, not to be opened. */
export const NOTE_LEFT = ['link', 'folder', 'kind', 'size', 'many', 'text', 'closed'] as const;
export interface NoteLeft {
  path: string;
  why: (typeof NOTE_LEFT)[number];
}

/** One set of notes: every entry, and what cannot be shown; for the board's set the other sets there are, with how many files each has. */
export interface NotesOutline {
  entries: NoteEntry[];
  left: NoteLeft[];
  /** How many more cannot be shown. */
  more: number;
  sets: { key: string; files: number }[] | null;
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
  /** The links that lead here. */
  from: { page: string; title: string; why: string; needs: boolean }[];
}

/**
 * What the person does with their notes: another text for a fact, a fact deleted, another text for a
 * file (`sha` null: one that is not there, to put back what was deleted), a file deleted (`sha` null:
 * one that cannot be shown), or everything of the set deleted.
 */
export type NoteChange =
  | { do: 'change'; path: string; fact: FactRef; text: string }
  | { do: 'drop'; path: string; fact: FactRef }
  | { do: 'text'; path: string; sha: string | null; text: string }
  | { do: 'delete'; path: string; sha: string | null }
  | { do: 'clear' };

/** Why a question or a change got nothing: an assistant is working, it is another one now, not there, not valid, past a limit, not to be read. */
export const NOTE_REFUSALS = ['working', 'changed', 'gone', 'invalid', 'limit', 'unavailable'] as const;
export type NoteRefusal = (typeof NOTE_REFUSALS)[number];

/** A file of the notes as a question or a change may name it: plain names, at most two folders deep. */
export function isNotePath(path: unknown): path is string {
  if (typeof path !== 'string' || path.length > 600 || HIDDEN_IN_PATH.test(path)) return false;
  const parts = path.split('/');
  return parts.length <= NOTE_LIMITS.depth + 2 && parts.every((part) => part !== '' && part !== '.' && part !== '..' && part.length <= 255);
}
const HIDDEN_IN_PATH = /[\u0000-\u001f\u007f\ud800-\udfff]/u;
